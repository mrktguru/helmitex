// Загрузка из Ozon того, что нужно только аналитике: начисления по дням (с разбором по статьям) и «оплата за заказ» по SKU.
import type { AnalyticsHost } from './types';

export const DAY = 86_400_000;
export const dt = (s: string) => new Date(s + 'T00:00:00Z');
export const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, k: number) => ymd(new Date(dt(s).getTime() + k * DAY));
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export function todayMsk(): string { return ymd(new Date(Date.now() + 3 * 3600_000)); }
const num = (v: any) => (v == null || v === '' ? 0 : Number(typeof v === 'object' ? v.amount : String(v).replace(',', '.')) || 0);
const round = (x: number) => Math.round(x * 100) / 100;

export function createSync(host: AnalyticsHost) {
  const db = host.prisma;
  const running = new Set<string>();
  const status: Record<string, { at: string | null; error: string | null; running: boolean }> = {};

  async function once(kind: string, fn: () => Promise<void>) {
    if (running.has(kind)) return;
    running.add(kind); status[kind] = { ...(status[kind] ?? { at: null, error: null }), running: true };
    try { await fn(); status[kind] = { at: new Date().toISOString(), error: null, running: false }; } catch (e) {
      status[kind] = { at: status[kind]?.at ?? null, error: (e as Error).message, running: false };
      console.warn(`[analytics] ${kind}`, (e as Error).message);
    } finally { running.delete(kind); }
  }
  async function missing(kind: string, days: string[], refreshLast: number): Promise<string[]> {
    if (!days.length) return [];
    const have = await db.ueSyncDay.findMany({ where: { kind, date: { gte: dt(days[0]), lte: dt(days[days.length - 1]) } } });
    const got = new Set(have.map((h) => ymd(h.date)));
    const edge = addDays(todayMsk(), -refreshLast);
    return days.filter((d) => !got.has(d) || d >= edge);
  }
  async function mark(kind: string, days: string[]) {
    for (const d of days) await db.ueSyncDay.upsert({ where: { kind_date: { kind, date: dt(d) } }, create: { kind, date: dt(d) }, update: { fetchedAt: new Date() } });
  }

  // ── Начисления: один день за запрос (с пагинацией) ──
  async function accrualDay(date: string) {
    const acc = new Map<string, { amount: number; qty: number }>();
    // строки по отправлению или заказу — для ленты заказов
    const lines = new Map<string, { scheme: string; amount: number; qty: number }>();
    let unit = '';
    const put = (sku: string, scheme: string, field: string, amount: number, qty = 0) => {
      const k = `${sku}|${scheme}|${field}`; const a = acc.get(k) ?? { amount: 0, qty: 0 }; a.amount += amount; a.qty += qty; acc.set(k, a);
      if (!unit || ['seller', 'buyer', 'sale', 'commission', 'bonus', 'coinvest'].includes(field) || field === 'bonusExtra' || field.startsWith('ret:') || field.startsWith('svc:') || field === 'logistics' || field === 'retLogistics') return;
      line(sku, scheme, field, amount, qty);
    };
    const line = (sku: string, scheme: string, field: string, amount: number, qty = 0) => {
      const k = `${unit}|${sku}|${field}`; const a = lines.get(k) ?? { scheme, amount: 0, qty: 0 }; a.amount += amount; a.qty += qty; lines.set(k, a);
    };
    let last = '';
    do {
      const j = await host.seller<any>('/v1/finance/accrual/by-day', last ? { date, last_id: last } : { date });
      for (const a of j.accruals ?? []) {
        unit = String(a.unit_number ?? a.posting?.posting_number ?? '');
        if (a.accrued_category === 'POSTING') {
          const scheme = String(a.posting?.delivery_schema ?? '').toUpperCase().replace('RFBS', 'FBS') || 'FBO';
          for (const p of a.posting?.products ?? []) {
            const sku = String(p.sku); const c = p.commission; const qty = p.quantity ?? 1;
            const sale = num(c?.sale_amount); const sign = sale < 0 ? -1 : 1;
            if (c) {
              const seller = num(c.seller_price) * qty; // seller_price — за 1 шт, sale_amount и sale_price — за всю строку
              put(sku, scheme, 'seller', seller, sign * qty);
              put(sku, scheme, 'buyer', num(c.sale_price));
              put(sku, scheme, 'sale', sale);
              put(sku, scheme, 'commission', num(c.commission));
              put(sku, scheme, 'bonus', num(c.bonus));
              put(sku, scheme, 'coinvest', num(c.coinvestment));
              // С 01.12.2026 компенсация скидки (bonus) не входит в sale_amount — придёт отдельно
              if (Math.abs(seller - sale) > 1) put(sku, scheme, 'bonusExtra', num(c.bonus));
              // возвраты отдельно — для раскладки «как в отчёте Ozon»: выручка и возвраты, вознаграждение и его возврат
              if (sign < 0) {
                put(sku, scheme, 'ret:buyer', num(c.sale_price)); put(sku, scheme, 'ret:bonus', num(c.bonus));
                put(sku, scheme, 'ret:coinvest', num(c.coinvestment)); put(sku, scheme, 'ret:commission', num(c.commission));
              }
              if (unit) {
                const pre = sign < 0 ? 'ret:' : '';
                line(sku, scheme, pre + 'seller', seller, sign * qty); line(sku, scheme, pre + 'buyer', num(c.sale_price)); line(sku, scheme, pre + 'sale', sale);
                line(sku, scheme, pre + 'commission', num(c.commission)); line(sku, scheme, pre + 'bonus', num(c.bonus)); line(sku, scheme, pre + 'coinvest', num(c.coinvestment));
                if (Math.abs(seller - sale) > 1) line(sku, scheme, pre + 'bonusExtra', num(c.bonus));
              }
            }
            const deliv = num(p.delivery?.total_accrued);
            if (deliv) put(sku, scheme, sign < 0 ? 'retLogistics' : 'logistics', deliv, sign < 0 ? qty : 0);
            // услуги доставки по типам (логистика, обратная логистика, доставка до ПВЗ, drop-off…) — их сумма = total_accrued
            for (const sv of p.delivery?.services ?? []) if (num(sv.accrued)) { put(sku, scheme, `svc:${sv.type_id}`, num(sv.accrued)); if (unit) line(sku, scheme, `svc:${sv.type_id}`, num(sv.accrued)); }
            // логистика без разбивки по услугам — одной строкой
            if (unit && deliv && !(p.delivery?.services ?? []).length) line(sku, scheme, sign < 0 ? 'svc:59' : 'svc:32', deliv);
          }
        } else if (a.accrued_category === 'ITEM') {
          for (const f of a.item_fees?.fees ?? []) for (const x of f.fees ?? []) put(String(f.sku), '', `item:${x.type_id}`, num(x.accrued));
        } else if (a.non_item_fee) {
          put('', '', `shop:${a.non_item_fee.type_id}`, num(a.non_item_fee.accrued ?? a.total_amount));
          // «оплата за заказ» — ещё и по кампании (unit_number): списания кампаний «все товары» не делятся по товарам
          if (a.non_item_fee.type_id === 54 && a.unit_number) put('', '', `cpo:${a.unit_number}`, num(a.non_item_fee.accrued ?? a.total_amount));
        }
      }
      last = j.last_id ?? '';
    } while (last);
    await db.$transaction(async (tx) => {
      await tx.ueAccLine.deleteMany({ where: { date: dt(date) } });
      if (lines.size) await tx.ueAccLine.createMany({ data: [...lines].map(([k, v]) => { const [u, sku, field] = k.split('|'); return { date: dt(date), unit: u, sku, scheme: v.scheme, field, amount: round(v.amount), qty: v.qty }; }), skipDuplicates: true });
      await tx.ueAccrual.deleteMany({ where: { date: dt(date) } });
      if (acc.size) await tx.ueAccrual.createMany({ data: [...acc].map(([k, v]) => { const [sku, scheme, field] = k.split('|'); return { date: dt(date), sku, scheme, field, amount: round(v.amount), qty: v.qty }; }), skipDuplicates: true });
    }, { timeout: 60_000 });
  }
  async function syncAccruals(from: string, to: string, refreshLast = 10) {
    const days = await missing('accruals', dateRange(from, to), refreshLast);
    for (const d of days) { await accrualDay(d); await mark('accruals', [d]); }
  }

  // ── Оплата за заказ по SKU: отчёт Performance, кусками по 30 дней ──
  async function syncAdOrders(from: string, to: string, refreshLast = 10) {
    if (!host.perfReport) return;
    const days = await missing('adOrders', dateRange(from, to), refreshLast);
    if (!days.length) return;
    for (let i = 0; i < days.length;) {
      const a = days[i]; let b = a; let j = i;
      while (j + 1 < days.length && days[j + 1] === addDays(days[j], 1) && j + 1 - i < 30) { j++; b = days[j]; }
      const rep = await host.perfReport<any>('/api/client/statistic/orders/generate/json', { from: `${a}T00:00:00Z`, to: `${b}T23:59:59Z` });
      const by = new Map<string, { amount: number; orders: number }>();
      const per = new Map<string, { date: string; amount: number; qty: number }>(); // заказ|sku
      for (const r of rep.rows ?? rep.report?.rows ?? []) {
        const [dd, mm, yy] = String(r.date).split('.'); const d = `${yy}-${mm}-${dd}`;
        const k = `${d}|${r.sku}`; const x = by.get(k) ?? { amount: 0, orders: 0 };
        x.amount += num(r.moneySpent); x.orders += num(r.quantity) || 1; by.set(k, x);
        if (r.orderNumber) { const pk = `${r.orderNumber}|${r.sku}`; const y = per.get(pk) ?? { date: d, amount: 0, qty: 0 }; y.amount += num(r.moneySpent); y.qty += num(r.quantity) || 1; per.set(pk, y); }
      }
      const span = days.slice(i, j + 1);
      await db.$transaction(async (tx) => {
        await tx.ueAdOrder.deleteMany({ where: { date: { gte: dt(a), lte: dt(b) } } });
        const rows = [...by].filter(([k]) => span.includes(k.slice(0, 10))).map(([k, v]) => ({ date: dt(k.slice(0, 10)), sku: k.slice(11), amount: round(v.amount), orders: v.orders }));
        if (rows.length) await tx.ueAdOrder.createMany({ data: rows, skipDuplicates: true });
        await tx.ueCpoOrder.deleteMany({ where: { date: { gte: dt(a), lte: dt(b) } } });
        const po = [...per].filter(([, v]) => span.includes(v.date)).map(([k, v]) => { const [orderNo, sku] = k.split('|'); return { orderNo, sku, date: dt(v.date), amount: round(v.amount), qty: v.qty }; });
        if (po.length) await tx.ueCpoOrder.createMany({ data: po, skipDuplicates: true });
      });
      await mark('adOrders', span);
      i = j + 1;
    }
  }

  // ── Отправления FBO и FBS: цена, акции, кластеры, статус — по дням заказа (по Москве) ──
  const mskDay = (iso: string) => ymd(new Date(Date.parse(iso) + 3 * 3600_000));
  async function syncOrders(from: string, to: string, refreshLast = 21) {
    const days = await missing('orders', dateRange(from, to), refreshLast);
    if (!days.length) return;
    for (let i = 0; i < days.length;) {
      const a = days[i]; let b = a; let j = i;
      while (j + 1 < days.length && days[j + 1] === addDays(days[j], 1) && j + 1 - i < 30) { j++; b = days[j]; }
      const since = new Date(dt(a).getTime() - 3 * 3600_000).toISOString(), until = new Date(dt(b).getTime() + DAY - 3 * 3600_000 - 1000).toISOString();
      const rows = new Map<string, any>();
      for (const [scheme, path] of [['FBO', '/v3/posting/fbo/list'], ['FBS', '/v4/posting/fbs/list']] as const) {
        let cursor = '';
        for (let page = 0; page < 2000; page++) {
          const r = await host.seller<any>(path, { dir: 'ASC', filter: { since, to: until }, limit: 100, ...(cursor ? { cursor } : {}), with: { analytics_data: true, financial_data: true } });
          const list: any[] = r.postings ?? r.result?.postings ?? [];
          for (const p of list) {
            const at = p.in_process_at || p.created_at; if (!at) continue;
            const fin = p.financial_data ?? {};
            for (const pr of p.products ?? []) {
              const fp = (fin.products ?? []).find((x: any) => String(x.product_id) === String(pr.sku)) ?? {};
              rows.set(`${p.posting_number}|${pr.sku}`, {
                posting: String(p.posting_number), sku: String(pr.sku), orderNo: String(p.order_number ?? String(p.posting_number).replace(/-\d+$/, '')), scheme,
                day: dt(mskDay(at)), at: new Date(at), status: String(p.status ?? ''), qty: Number(pr.quantity) || 1,
                price: num(fp.price) || num(pr.price), actions: (fp.actions ?? []) as string[],
                clusterFrom: fin.cluster_from || null, clusterTo: fin.cluster_to || null,
                warehouse: p.analytics_data?.warehouse_name ?? p.analytics_data?.warehouse ?? p.delivery_method?.warehouse ?? null, shipLate: false,
                cancel: p.cancellation && (p.cancellation.cancel_reason || p.cancellation.cancellation_initiator) ? [p.cancellation.cancel_reason, p.cancellation.cancellation_initiator].filter(Boolean).join(' · ') : null,
              });
            }
          }
          cursor = r.cursor ?? r.result?.cursor ?? '';
          if (!(r.has_next ?? r.result?.has_next) || !cursor || !list.length) break;
        }
      }
      const span = days.slice(i, j + 1);
      await db.$transaction(async (tx) => {
        await tx.ueOrder.deleteMany({ where: { day: { gte: dt(a), lte: dt(b) } } });
        const data = [...rows.values()].filter((x) => span.includes(ymd(x.day)));
        for (let k = 0; k < data.length; k += 2000) await tx.ueOrder.createMany({ data: data.slice(k, k + 2000), skipDuplicates: true });
      }, { timeout: 120_000 });
      await mark('orders', span);
      i = j + 1;
    }
  }

  // Есть ли вообще данные за период — иначе первый запрос ждёт загрузку
  async function hasAccruals(from: string, to: string) {
    return (await db.ueSyncDay.count({ where: { kind: 'accruals', date: { gte: dt(from), lte: dt(to) } } })) > 0;
  }
  function ensureBg(from: string, to: string) {
    once('accruals', () => syncAccruals(from, to));
    once('adOrders', () => syncAdOrders(from, to));
    once('orders', () => syncOrders(from, to));
  }
  async function ensure(from: string, to: string) {
    if (!(await hasAccruals(from, to))) { await once('accruals', () => syncAccruals(from, to)); }
    ensureBg(from, to);
  }
  function start() {
    const tick = () => { const to = todayMsk(); ensureBg(addDays(to, -120), to); };
    setTimeout(tick, 20_000);
    setInterval(tick, 3 * 3600_000);
  }
  return { ensure, ensureBg, start, status: () => status, syncAccruals, syncAdOrders, syncOrders };
}
export type Sync = ReturnType<typeof createSync>;
