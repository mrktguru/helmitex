// Воронка и реклама за клики по SKU и дню — то, что в портале Helmitex загружает раздел «Аналитика рекламы».
// Здесь приложение загружает это само: Seller /v1/analytics/data и Performance /api/client/statistics/json.
import prisma from './prisma';
import { perfConfigured, sellerConfigured } from './credentials';
import { OzonError, perf, perfReport, seller, sleep } from './ozon';

const DAY = 86_400_000;
const dt = (s: string) => new Date(s + 'T00:00:00Z');
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const num = (x: unknown) => Number(String(x ?? 0).replace(',', '.').replace(/\s/g, '')) || 0;
const round = (v: number) => Math.round(v * 100) / 100;
export const todayMsk = () => ymd(new Date(Date.now() + 3 * 3600_000));

function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = dt(from).getTime(); t <= dt(to).getTime(); t += DAY) out.push(ymd(new Date(t)));
  return out;
}
// непрерывные отрезки не длиннее 60 дней (статистика рекламы — не больше 62 дней за запрос)
function spans(dates: string[], maxDays = 60): [string, string][] {
  const out: [string, string][] = [];
  for (const d of [...dates].sort()) {
    const last = out[out.length - 1];
    if (last && dt(d).getTime() - dt(last[1]).getTime() === DAY && (dt(d).getTime() - dt(last[0]).getTime()) / DAY < maxDays) last[1] = d;
    else out.push([d, d]);
  }
  return out;
}

type Kind = 'seller' | 'perf';
// День нужно (пере)загрузить: не загружался; или загружен, пока данные «дозревали» (< 3 дней после даты), и прошло > 2 ч
async function staleDays(kind: Kind, dates: string[], force: boolean): Promise<string[]> {
  const today = todayMsk();
  const want = dates.filter((d) => d <= today);
  if (force) return want;
  const rows = await prisma.anSyncDay.findMany({ where: { kind, date: { in: want.map(dt) } } });
  const got = new Map(rows.map((r) => [ymd(r.date), r.fetchedAt.getTime()]));
  return want.filter((d) => {
    const at = got.get(d);
    if (at == null) return true;
    if (d === today) return Date.now() - at > 15 * 60_000;
    return at - dt(d).getTime() <= 3 * DAY && Date.now() - at > 2 * 3600_000;
  });
}
async function markDays(kind: Kind, dates: string[]) {
  for (const d of dates) await prisma.anSyncDay.upsert({ where: { kind_date: { kind, date: dt(d) } }, create: { kind, date: dt(d) }, update: { fetchedAt: new Date() } });
}

// ───── Seller analytics ─────
// Полный набор метрик требует подписки Premium Plus; без неё Ozon отказывает — тогда берём только заказы и выручку.
const FULL = ['hits_view', 'hits_view_search', 'hits_view_pdp', 'hits_tocart', 'ordered_units', 'revenue', 'position_category'];
const BASIC = ['ordered_units', 'revenue'];
export const funnelState = { limited: false as boolean, error: null as string | null };

// «Нет Premium Plus» помним между перезапусками — иначе до первой загрузки плашки на экранах пропадают
export async function loadFunnelState() {
  const r = await prisma.anState.findUnique({ where: { key: 'funnelLimited' } });
  funnelState.limited = r?.value === true;
}
async function setLimited(v: boolean) {
  funnelState.limited = v;
  await prisma.anState.upsert({ where: { key: 'funnelLimited' }, create: { key: 'funnelLimited', value: v }, update: { value: v } });
}

async function analyticsData(body: Record<string, unknown>): Promise<any> {
  for (let i = 0; ; i++) {
    try { return await seller('/v1/analytics/data', body); } catch (e) {
      // лимит аналитики у Ozon — около запроса в минуту на тяжёлые выборки
      if (i < 3 && /лимит/.test((e as Error).message)) { await sleep(20_000 * (i + 1)); continue; }
      throw e;
    }
  }
}

async function syncSeller(dates: string[]) {
  for (const [from, to] of spans(dates)) {
    const rows = new Map<string, Record<string, number>>();
    for (let offset = 0; ; offset += 1000) {
      let metrics = funnelState.limited ? BASIC : FULL;
      const ask = () => analyticsData({ date_from: from, date_to: to, metrics, dimension: ['sku', 'day'], limit: 1000, offset });
      let r: any;
      try {
        r = await ask();
      } catch (e) {
        const st = (e as any).status as number | undefined;
        if (funnelState.limited || !st || st < 400 || st >= 500 || st === 429) throw e;
        // Ozon отказал в полном наборе — пробуем только заказы и выручку; прошло — значит, нет Premium Plus (а не неверные ключи)
        metrics = BASIC;
        r = await ask();
        console.warn('[funnel] показы и корзины недоступны (нет Premium Plus?) —', (e as Error).message);
        await setLimited(true);
      }
      let data = r.result?.data ?? [];
      // Без Premium Plus Ozon не отказывает, а молча убирает недоступные метрики из ответа: на 7 запрошенных приходят 2.
      // Тогда раскладывать по порядку нельзя — переспрашиваем только заказы и выручку.
      if (!funnelState.limited && data.some((x: any) => (x.metrics?.length ?? 0) !== metrics.length)) {
        console.warn(`[funnel] Ozon вернул ${data[0]?.metrics?.length} метрик из ${metrics.length} — нет Premium Plus, загружаю только заказы и выручку`);
        await setLimited(true);
        metrics = BASIC;
        data = (await ask()).result?.data ?? [];
      }
      for (const x of data) rows.set(`${x.dimensions[1].id}|${x.dimensions[0].id}`, Object.fromEntries(metrics.map((m, i) => [m, num(x.metrics[i])])));
      if (data.length < 1000) break;
    }
    const range = dateRange(from, to);
    await prisma.$transaction(async (tx) => {
      await tx.anDaySku.deleteMany({ where: { date: { in: range.map(dt) } } });
      if (rows.size) await tx.anDaySku.createMany({
        data: [...rows].map(([k, m]) => {
          const [date, sku] = k.split('|');
          return {
            date: dt(date), sku, views: Math.round(m.hits_view ?? 0), searchViews: Math.round(m.hits_view_search ?? 0), pdpViews: Math.round(m.hits_view_pdp ?? 0),
            toCart: Math.round(m.hits_tocart ?? 0), orders: Math.round(m.ordered_units ?? 0), revenue: m.revenue ?? 0, position: m.position_category || null,
          };
        }),
        skipDuplicates: true,
      });
    }, { timeout: 60_000 });
    await markDays('seller', range);
  }
}

// ───── Кампании за клики (Performance) ─────
export interface Campaign { id: string; title: string; state: string; updatedAt: string | null }
let meta: { at: number; list: Campaign[] } | null = null;
/** Сменился магазин — забыть кэш кампаний и режим «без Premium» */
export async function resetFunnel() { meta = null; funnelState.error = null; await setLimited(false); }
export async function campaigns(): Promise<Campaign[]> {
  if (!perfConfigured()) return [];
  if (meta && Date.now() - meta.at < 10 * 60_000) return meta.list;
  try {
    const list = (await perf<{ list: any[] }>('GET', '/api/client/campaign')).list ?? [];
    meta = { at: Date.now(), list: list.filter((c) => c.advObjectType === 'SKU').map((c) => ({ id: String(c.id), title: c.title || `Кампания ${c.id}`, state: c.state, updatedAt: c.updatedAt ?? null })) };
  } catch (e) {
    if (!meta) throw e;
    console.warn('[funnel] кампании:', (e as Error).message);
  }
  return meta!.list;
}

async function syncPerf(dates: string[]) {
  const first = [...dates].sort()[0] ?? '';
  const ids = (await campaigns()).filter((c) => c.state !== 'CAMPAIGN_STATE_ARCHIVED' || (c.updatedAt && c.updatedAt.slice(0, 10) >= first)).map((c) => c.id);
  for (const [from, to] of spans(dates)) {
    const range = dateRange(from, to);
    const acc = new Map<string, { views: number; clicks: number; toCart: number; orders: number; ordersMoney: number; spend: number }>();
    for (let i = 0; i < ids.length; i += 10) {
      const rep = await perfReport<Record<string, any>>('/api/client/statistics/json', { campaigns: ids.slice(i, i + 10), dateFrom: from, dateTo: to, groupBy: 'DATE' });
      for (const [cid, v] of Object.entries(rep)) {
        for (const r of v?.report?.rows ?? []) {
          if (!r.sku || !r.date) continue;
          const key = `${String(r.date).split('.').reverse().join('-')}|${cid}|${r.sku}`;
          const a = acc.get(key) ?? { views: 0, clicks: 0, toCart: 0, orders: 0, ordersMoney: 0, spend: 0 };
          a.views += num(r.views); a.clicks += num(r.clicks); a.toCart += num(r.toCart);
          a.orders += num(r.orders); a.ordersMoney += num(r.ordersMoney); a.spend += num(r.moneySpent);
          acc.set(key, a);
        }
      }
    }
    await prisma.$transaction(async (tx) => {
      await tx.anDayCampaign.deleteMany({ where: { date: { in: range.map(dt) } } });
      if (acc.size) await tx.anDayCampaign.createMany({
        data: [...acc].map(([k, a]) => { const [date, campaignId, sku] = k.split('|'); return { date: dt(date), campaignId, sku, ...a, ordersMoney: round(a.ordersMoney), spend: round(a.spend) }; }),
        skipDuplicates: true,
      });
    }, { timeout: 60_000 });
    await markDays('perf', range);
  }
}

// ───── Загрузка: одна за раз; страница ждёт, только если за период нет ничего ─────
let running: Promise<void> | null = null;
export async function ensureFunnel(from: string, to: string, force = false): Promise<void> {
  while (running) await running.catch(() => {});
  if (!sellerConfigured()) return;
  const dates = dateRange(from, to);
  running = (async () => {
    try {
      const s = await staleDays('seller', dates, force);
      if (s.length) await syncSeller(s);
      if (perfConfigured()) {
        const p = await staleDays('perf', dates, force);
        if (p.length) await syncPerf(p);
      }
      funnelState.error = null;
    } catch (e) {
      funnelState.error = (e as Error).message;
      if (!(e instanceof OzonError)) throw e;
      console.warn('[funnel]', (e as Error).message);
    }
  })();
  try { await running; } finally { running = null; }
}

export async function ensureFunnelBg(from: string, to: string): Promise<void> {
  if (!sellerConfigured()) return;
  const have = await prisma.anSyncDay.count({ where: { kind: 'seller', date: { gte: dt(from), lte: dt(to) } } });
  const job = ensureFunnel(from, to).catch((e) => console.warn('[funnel]', (e as Error).message));
  if (have === 0) await job;
}
