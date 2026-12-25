import prisma from '../prisma/client';
import { campaignMeta, increments, setBudget, setCpcBid, ymd } from './ads';
import { activeExperiment, tickExperiments } from './adsExperiment';
import { ozon, ozonConfigured } from './ozon';

// Биддер кампании «оплата за клик».
// Цель (одна): цена корзины с поправкой на конверсию корзины в заказ (по умолчанию), цена заказа, ДРР или раскрутка (см. runBoost).
// Модификаторы (сочетаются с ценой корзины / заказа / ДРР): часы, темп бюджета, остатки, отклик показов, органика, рост бюджета.
// Ограничители действуют всегда. Решения — каждые 30 минут после снимка статистики.

const DAY = 86_400_000, MSK = 3 * 3600_000;
const ACTOR = { email: 'Биддер' };

export const DEFAULT_MODS = { hours: true, pace: true, stock: true, elastic: true, organic: false, budgetUp: true };
// Решение по цене корзины — когда после прошлого изменения набралось minCarts корзин или minClicks кликов, но не раньше cooldownMin.
// Защитные реакции (стоп, темп бюджета, склад, часы, откат) — на каждом замере, без этих условий и без лимита в сутки.
export const DEFAULT_LIMITS = { minBid: 5, maxBid: 60, maxStepPct: 15, cooldownMin: 30, minClicks: 50, minCarts: 15, maxChangesPerDay: 16, stopLossRub: 3000, hourFrom: 0, hourTo: 24 };
type Mods = typeof DEFAULT_MODS;
type Limits = typeof DEFAULT_LIMITS;

// Профиль спроса по часам МСК (реальные заказы Lowtex за обычный день) — пока не накопились свои данные по часам
const DEMAND = [4, 1, 1, 3, 4, 0, 5, 4, 7, 8, 11, 11, 10, 9, 8, 17, 7, 10, 6, 12, 9, 8, 7, 4].map((v) => v + 2);
const DEMAND_SUM = DEMAND.reduce((t, v) => t + v, 0);
// Доля дневного спроса, пришедшаяся на интервал [h1, h2) (часы могут быть дробными)
function demandShare(h1: number, h2: number): number {
  let s = 0;
  for (let h = Math.floor(h1); h < Math.ceil(h2); h++) {
    const a = Math.max(h1, h), b = Math.min(h2, h + 1);
    if (b > a) s += DEMAND[((h % 24) + 24) % 24] * (b - a);
  }
  return s / DEMAND_SUM;
}

const round = (v: number, k = 2) => Math.round(v * 10 ** k) / 10 ** k;
const roundBid = (v: number) => Math.round(v * 2) / 2; // шаг 0,5 ₽
const fmt = (v: number) => v.toLocaleString('ru-RU', { maximumFractionDigits: 1 });

interface State {
  baseBid?: number; lastChangeAt?: string; lastBudgetAt?: string;
  lastM?: number; lastHm?: number; // lastHm — множитель часов на прошлом запуске (смена часа — защитная правка) // фактическая ставка ÷ базовая после прошлого запуска — база выводится из ставки в Ozon, не копит расхождение
  floor?: { bid: number; at: string; tried: number }; // Ozon не принял ставку ниже — держим не ниже bid 3 дня
  day?: string; changes?: number;
  pending?: { at: string; prevBid: number; prevBase: number; viewsBefore: number; shareBefore: number; clicksBefore?: number; cartsBefore?: number; prevM?: number };
  ceiling?: { bid: number; until: string; why: string }; // потолок ставки: повышения не дали прироста — выше не поднимаем до until
  flatUps?: number; // повышений подряд без прироста кликов и корзин
  lastLogAt?: string; lastReason?: string;
  boost?: BoostState;
}

export interface Decision {
  campaignId: string; action: string; from?: number; to?: number; reasons: string[]; metrics: Record<string, unknown>; applied: boolean;
}

const FLOOR_MS = 3 * DAY;
const floorOf = (st: State, now: Date) => (st.floor && now.getTime() - new Date(st.floor.at).getTime() < FLOOR_MS ? st.floor.bid : null);

/** Ставка не ниже той, которую Ozon последний раз отказался снижать */
function applyFloor(st: State, now: Date, target: number, reasons: string[]) {
  const fl = floorOf(st, now);
  if (fl != null && target < fl) { reasons.push(`ниже ${fmt(fl)} ₽ Ozon ставку не принимает — держу ${fmt(fl)} ₽ (проверю снова через 3 дня после отказа)`); return fl; }
  return target;
}

/** Применить ставку ко всем товарам кампании. Ozon отклонил («не входит в диапазон») — запоминаем порог, false. */
async function applyBid(campaignId: string, c: { products: { sku: string; bid: number }[] }, curBid: number, target: number, st: State, now: Date, reasons: string[]): Promise<boolean> {
  try {
    for (const p of c.products) await setCpcBid(campaignId, p.sku, roundBid(p.bid * target / curBid), ACTOR);
    return true;
  } catch (e) {
    const msg = (e as Error).message;
    if (!/диапазон/.test(msg)) throw e;
    if (target < curBid) st.floor = { bid: curBid, at: now.toISOString(), tried: target };
    reasons.push(`Ozon не принял ставку ${fmt(target)} ₽ (вне допустимого диапазона) — оставляю ${fmt(curBid)} ₽${target < curBid ? ', ниже не опускаю 3 дня' : ''}`);
    return false;
  }
}

// Остатки на складах Ozon (FBO) по SKU — кэш на час
let stockCache: { at: number; by: Map<string, number> } | null = null;
async function fboStock(skus: string[]): Promise<Map<string, number>> {
  if (stockCache && Date.now() - stockCache.at < 3600_000 && skus.every((s) => stockCache!.by.has(s))) return stockCache.by;
  const by = new Map<string, number>(stockCache?.by ?? []);
  if (ozonConfigured()) {
    const r = await ozon<{ items?: any[] }>('/v1/analytics/stocks', { skus });
    for (const s of skus) by.set(s, 0);
    for (const it of r.items ?? []) by.set(String(it.sku), (by.get(String(it.sku)) ?? 0) + (it.available_stock_count ?? 0));
  }
  stockCache = { at: Date.now(), by };
  return by;
}

// На сколько дней хватит остатков на складах Ozon по самому дефицитному SKU (по заказам за 3 дня); null — продаж нет
async function stockDays(skus: string[], msk: Date, today: string): Promise<number | null> {
  const stocks = await fboStock(skus);
  const days = await Promise.all(skus.map(async (sku) => {
    const sales = await prisma.adDaySku.findMany({ where: { sku, date: { gte: new Date(ymd(new Date(msk.getTime() - 3 * DAY)) + 'T00:00:00Z'), lt: new Date(today + 'T00:00:00Z') } } });
    const perDay = sales.reduce((t, x) => t + x.orders, 0) / 3;
    return perDay > 0 ? (stocks.get(sku) ?? 0) / perDay : null;
  }));
  const min = Math.min(...days.filter((x): x is number => x != null));
  return isFinite(min) ? min : null;
}

async function dailyAgg(campaignId: string, fromDay: string, toDayExcl: string) {
  const rows = await prisma.adDayCampaign.findMany({ where: { campaignId, date: { gte: new Date(fromDay + 'T00:00:00Z'), lt: new Date(toDayExcl + 'T00:00:00Z') } } });
  const s = (k: 'views' | 'clicks' | 'toCart' | 'orders' | 'ordersMoney' | 'spend') => rows.reduce((t, r) => t + r[k], 0);
  return { clicks: s('clicks'), carts: s('toCart'), orders: s('orders'), ordersMoney: s('ordersMoney'), spend: s('spend') };
}

async function writeLog(d: Decision) {
  await prisma.adBidderLog.create({ data: { campaignId: d.campaignId, action: d.action, fromValue: d.from ?? null, toValue: d.to ?? null, reason: d.reasons.join(' · '), metrics: d.metrics as any } });
}

export async function getBidder(campaignId: string) {
  const cfg = await prisma.adBidder.findUnique({ where: { campaignId } });
  const logs = await prisma.adBidderLog.findMany({ where: { campaignId }, orderBy: { at: 'desc' }, take: 60 });
  const { boost, ...mods } = (cfg?.mods as any) ?? {};
  return {
    campaignId, enabled: cfg?.enabled ?? false, goal: cfg?.goal ?? 'CART', targetCpo: cfg?.targetCpo ?? 220, targetDrr: cfg?.targetDrr ?? 0.25,
    mods: { ...DEFAULT_MODS, ...mods }, boost: { ...DEFAULT_BOOST, ...boost }, limits: { ...DEFAULT_LIMITS, ...(cfg?.limits as object ?? {}) },
    state: cfg?.state ?? null, updatedAt: cfg?.updatedAt ?? null, updatedBy: cfg?.updatedBy ?? null, logs,
  };
}

export async function saveBidder(campaignId: string, data: { enabled: boolean; goal: string; targetCpo: number; targetDrr: number; mods: Partial<Mods>; limits: Partial<Limits>; boost?: Partial<BoostCfg> }, email: string | null) {
  const prev = await prisma.adBidder.findUnique({ where: { campaignId } });
  // настройки раскрутки хранятся в mods.boost
  const prevBoost = (prev?.mods as any)?.boost ?? {};
  const mods = { ...DEFAULT_MODS, ...data.mods, boost: { ...DEFAULT_BOOST, ...prevBoost, ...data.boost } }, limits = { ...DEFAULT_LIMITS, ...data.limits };
  // при включении или смене цели базовая ставка = текущая; состояние обнуляется (раскрутка начинает с волны 1)
  const resetState = (!prev?.enabled && data.enabled) || (!!prev && prev.goal !== data.goal);
  await prisma.adBidder.upsert({
    where: { campaignId },
    create: { campaignId, enabled: data.enabled, goal: data.goal, targetCpo: data.targetCpo, targetDrr: data.targetDrr, mods, limits, state: {}, updatedBy: email },
    update: { enabled: data.enabled, goal: data.goal, targetCpo: data.targetCpo, targetDrr: data.targetDrr, mods, limits, updatedBy: email, ...(resetState ? { state: {} } : {}) },
  });
  if (prev?.enabled !== data.enabled) {
    await prisma.adBidderLog.create({ data: { campaignId, action: data.enabled ? 'ON' : 'OFF', reason: `Биддер ${data.enabled ? 'включён' : 'выключен'}${email ? ` · ${email}` : ''}` } });
    const meta = await campaignMeta();
    const c = meta.cpcAll.find((x) => x.id === campaignId);
    for (const p of c?.products ?? []) {
      await prisma.adJournal.create({ data: { sku: p.sku, campaignId, kind: 'NOTE', source: 'AUTO', at: new Date(), userEmail: email, text: `РК ${campaignId}: биддер ${data.enabled ? `включён — цель ${data.goal === 'BOOST' ? `раскрутка, бюджет ${fmt(mods.boost.weeklyBudget)} ₽/нед` : `${data.goal === 'CART' ? 'цена корзины' : data.goal === 'ORDER' ? 'цена заказа' : 'ДРР'}, заказ ≤ ${fmt(data.targetCpo)} ₽`}` : 'выключен'}` } });
    }
  }
  return getBidder(campaignId);
}

// Одно решение по кампании. dry — посчитать, ничего не меняя
export async function runBidder(campaignId: string, { dry = false } = {}): Promise<Decision | null> {
  const saved = await prisma.adBidder.findUnique({ where: { campaignId } });
  // предпросмотр работает и без сохранённых настроек — с настройками по умолчанию
  const cfg = saved ?? (dry ? { campaignId, enabled: false, goal: 'CART', targetCpo: 220, targetDrr: 0.25, mods: {}, limits: {}, state: {} } : null);
  if (!cfg || (!cfg.enabled && !dry)) return null;
  const mods: Mods = { ...DEFAULT_MODS, ...(cfg.mods as object) };
  const L: Limits = { ...DEFAULT_LIMITS, ...(cfg.limits as object) };
  const st: State = { ...(cfg.state as State ?? {}) };
  const now = new Date();
  const msk = new Date(now.getTime() + MSK);
  const today = ymd(msk);
  const hour = msk.getUTCHours() + msk.getUTCMinutes() / 60;
  const reasons: string[] = [];
  const metrics: Record<string, unknown> = { hour: round(hour, 1) };
  const done = async (action: string, extra: Partial<Decision> = {}): Promise<Decision> => {
    const d: Decision = { campaignId, action, reasons, metrics, applied: false, ...extra };
    if (!dry) {
      // «без изменений» пишем не чаще раза в 3 часа или при смене причины
      const reason = reasons.join(' · ');
      const quiet = action === 'HOLD' && st.lastReason === reason && st.lastLogAt && now.getTime() - new Date(st.lastLogAt).getTime() < 3 * 3600_000;
      if (!quiet) { await writeLog(d); st.lastLogAt = now.toISOString(); st.lastReason = reason; }
      await prisma.adBidder.update({ where: { campaignId }, data: { state: st as any } });
    }
    return d;
  };

  // эксперимент «включено / выключено»: ставку не трогаем, иначе результат не сравнить
  const exp = await activeExperiment(campaignId);
  if (exp) { reasons.push(`эксперимент ${exp.title}: ставка заморожена${exp.bid != null ? ` на ${fmt(exp.bid)} ₽` : ''}, кампанию включает и выключает расписание`); return done('HOLD'); }

  const meta = await campaignMeta();
  const c = meta.cpcAll.find((x) => x.id === campaignId);
  if (!c) { reasons.push('кампания не найдена в Ozon'); return done('ERROR'); }
  if (!['CAMPAIGN_STATE_RUNNING', 'CAMPAIGN_STATE_STOPPED'].includes(c.state)) { reasons.push('кампания выключена — биддер ждёт'); return done('HOLD'); }
  if (!c.products.length) { reasons.push('в кампании нет товаров'); return done('HOLD'); }
  if (hour < L.hourFrom || hour >= L.hourTo) { reasons.push(`вне рабочих часов ${L.hourFrom}:00–${L.hourTo}:00`); return done('HOLD'); }

  const curBid = c.products.reduce((t, p) => t + p.bid, 0) / c.products.length;
  // база = фактическая ставка без модификаторов прошлого запуска (ручные изменения в кабинете подхватываются сами)
  // lastM вне разумного (испорченное состояние, например 1e42 после долгого удержания на пороге) — база = текущая ставка
  const lastM = st.lastM && Number.isFinite(st.lastM) && st.lastM >= 0.05 && st.lastM <= 20 ? st.lastM : 1;
  const base = curBid / lastM;
  metrics.bid = round(curBid);
  if (cfg.goal === 'BOOST') {
    const B: BoostCfg = { ...DEFAULT_BOOST, ...(cfg.mods as any)?.boost };
    return runBoost({ campaignId, B, L, c, curBid, st, now, msk, today, hour, reasons, metrics, done, dry });
  }

  // 1. Калибровка по дням: конверсия корзины в заказ за 28 и за 3 последних полных дня
  const d28 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 28 * DAY)), today);
  const d3 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 3 * DAY)), today);
  const d2 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 2 * DAY)), today);
  const conv28 = d28.carts >= 60 ? d28.orders / d28.carts : null;
  // цель по корзине — по конверсии за 14 дней (28 дней захватывают акции и всплески трафика с другой конверсией)
  const d14 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 14 * DAY)), today);
  const conv14 = d14.carts >= 60 ? d14.orders / d14.carts : null;
  const convT = conv14 ?? conv28;
  const conv3 = d3.carts >= 30 ? d3.orders / d3.carts : null;
  const drift = conv28 && conv3 != null ? conv3 / conv28 : null;
  const freeze = drift != null && drift < 0.67;
  Object.assign(metrics, { conv28: conv28 && round(conv28, 3), conv14: conv14 && round(conv14, 3), conv3: conv3 != null ? round(conv3, 3) : null, drift: drift && round(drift, 2), freeze });

  // 2. Окно внутри дня: 6 ч, при малом числе корзин — 12 или 24 ч
  const rows = await prisma.adIntraday.findMany({ where: { campaignId, at: { gte: new Date(now.getTime() - 50 * 3600_000) } }, orderBy: { at: 'asc' } });
  const inc = increments(rows);
  const win = (h: number, toMs = now.getTime()) => inc.filter((x) => x.at.getTime() > toMs - h * 3600_000 && x.at.getTime() <= toMs)
    .reduce((t, x) => ({ views: t.views + x.views, clicks: t.clicks + x.clicks, carts: t.carts + x.toCart, orders: t.orders + x.orders, spend: t.spend + x.spend }), { views: 0, clicks: 0, carts: 0, orders: 0, spend: 0 });
  // данные после прошлого изменения ставки — по ним судим о новой ставке, если их достаточно
  const changedAt = st.lastChangeAt ? new Date(st.lastChangeAt).getTime() : 0;
  const since = changedAt ? win((now.getTime() - changedAt) / 3600_000) : null;
  const enough = !since || since.carts >= L.minCarts || since.clicks >= L.minClicks;
  let W = 6, w = win(6), wLabel = '6 ч';
  if (since && since.carts >= L.minCarts) { w = since; W = round((now.getTime() - changedAt) / 3600_000, 1); wLabel = `${fmt(W)} ч после изменения`; }
  else {
    if (w.carts < 25) { W = 12; w = win(12); wLabel = '12 ч'; }
    if (w.carts < 25) { W = 24; w = win(24); wLabel = '24 ч'; }
  }
  Object.assign(metrics, { window: W, views: w.views, clicks: w.clicks, carts: w.carts, spend: round(w.spend), sinceCarts: since?.carts ?? null, sinceClicks: since?.clicks ?? null });

  // 3. Отклонение от цели (r > 1 — дорого, r < 1 — дёшево)
  let r: number | null = null;
  const tCart = cfg.targetCpo * (convT ?? 0.4);
  if (cfg.goal === 'CART' && !freeze) {
    if (w.carts >= 10) { r = (w.spend / w.carts) / tCart; reasons.push(`корзина ${fmt(w.spend / w.carts)} ₽ за ${wLabel} при цели ${fmt(tCart)} ₽ (заказ ${fmt(cfg.targetCpo)} ₽ × конверсия ${fmt((convT ?? 0.4) * 100)}% за ${conv14 != null ? 14 : 28} дн.)`); }
  } else if (cfg.goal === 'DRR') {
    if (d2.ordersMoney > 0) { r = (d2.spend / d2.ordersMoney) / cfg.targetDrr; reasons.push(`ДРР ${fmt(d2.spend / d2.ordersMoney * 100)}% за 2 дня при цели ${fmt(cfg.targetDrr * 100)}%`); }
  } else {
    if (d2.orders >= 5) { r = (d2.spend / d2.orders) / cfg.targetCpo; reasons.push(`${freeze ? 'перестраховка: ' : ''}заказ ${fmt(d2.spend / d2.orders)} ₽ за 2 дня при цели ${fmt(cfg.targetCpo)} ₽`); }
  }
  if (freeze) reasons.unshift(`конверсия корзины в заказ упала: ${fmt(conv3! * 100)}% против ${fmt(conv28! * 100)}% нормы — ставку не повышаю, сужу по заказам`);
  if (r == null) reasons.push('мало данных для решения');
  metrics.r = r != null ? round(r, 2) : null;

  let adj = 0;
  if (r != null) {
    if (r > 1.15) adj = -Math.min(L.maxStepPct / 100, (r - 1) * 0.5);
    else if (r < 0.85 && !freeze) adj = Math.min(L.maxStepPct / 100, (1 - r) * 0.5);
  }
  // стоп-лосс: 3 часа тратим без корзин
  const w3 = win(3);
  const stopLoss = w3.spend >= L.stopLossRub && w3.carts === 0;
  if (stopLoss) { adj = -L.maxStepPct / 100; reasons.push(`стоп: ${fmt(w3.spend)} ₽ за 3 ч без корзин`); }

  // после изменения: решение по цене корзины — когда набралось достаточно данных (корзин или кликов), но не раньше паузы
  const coolLeft = changedAt ? L.cooldownMin - (now.getTime() - changedAt) / 60_000 : 0;
  const waitTxt = coolLeft > 0 ? `пауза после изменения: ещё ${Math.ceil(coolLeft)} мин`
    : `набираю данные после изменения: ${since?.carts ?? 0} из ${L.minCarts} корзин или ${since?.clicks ?? 0} из ${L.minClicks} кликов`;
  const gated = coolLeft > 0 || !enough;
  if (adj !== 0 && !stopLoss && gated) { reasons.push(waitTxt); adj = 0; }
  // ночью (до 7:00) данных мало — по цене корзины не решаем, только защитные правки
  if (adj !== 0 && !stopLoss && hour < 7) { reasons.push('ночь: решения по цене корзины — с 7:00'); adj = 0; }
  let urgent = stopLoss; // защитные правки — без ожидания данных и лимита в сутки
  let hourSwitch = false;
  let paceBrake = false; let revertTo: number | null = null; let revertM: number | null = null;
  let newBase = base * (1 + adj);

  // 4. Проверка отклика показов на прошлое повышение
  if (mods.elastic && st.pending && now.getTime() - new Date(st.pending.at).getTime() >= 2 * 3600_000) {
    const p = st.pending; const pAt = new Date(p.at).getTime();
    const after = win((now.getTime() - pAt) / 3600_000);
    const hAt = new Date(pAt + MSK).getUTCHours() + new Date(pAt + MSK).getUTCMinutes() / 60;
    const shareAfter = demandShare(hAt, hAt + (now.getTime() - pAt) / 3600_000);
    const per = (v: number, sh: number) => v / Math.max(sh, 1e-6);
    const g = (before: number | undefined, nowV: number) => (before != null && before > 0 ? per(nowV, shareAfter) / per(before, p.shareBefore) - 1 : null);
    const gain = g(p.viewsBefore, after.views);
    const gClicks = g(p.clicksBefore, after.clicks);
    const gCarts = g(p.cartsBefore, after.carts);
    Object.assign(metrics, { elasticGain: gain != null ? round(gain, 3) : null, clicksGain: gClicks != null ? round(gClicks, 3) : null, cartsGain: gCarts != null ? round(gCarts, 3) : null });
    const pc = (x: number | null) => (x == null ? '—' : `${x >= 0 ? '+' : ''}${fmt(x * 100)}%`);
    const until = new Date(now.getTime() + DAY).toISOString();
    if (gain != null && gain < 0.03 && (gClicks == null || gClicks < 0.05)) {
      // повышение не дало ни показов, ни кликов — возвращаем прежнюю ставку и не поднимаем выше неё сутки
      revertTo = p.prevBid; revertM = p.prevM ?? null;
      st.ceiling = { bid: p.prevBid, until, why: `повышение ${fmt(p.prevBid)} → выше не дало показов (${pc(gain)}) и кликов (${pc(gClicks)})` };
      st.flatUps = 0;
      reasons.push(`после повышения с ${fmt(p.prevBid)} ₽ показы ${pc(gain)}, клики ${pc(gClicks)} (с поправкой на время суток) — возвращаю ${fmt(p.prevBid)} ₽, выше не поднимаю сутки`);
      urgent = true;
    } else if (gain != null) {
      const paid = (gClicks != null && gClicks >= 0.05) || (gCarts != null && gCarts >= 0.05);
      st.flatUps = paid ? 0 : (st.flatUps ?? 0) + 1;
      reasons.push(`повышение: показы ${pc(gain)}, клики ${pc(gClicks)}, корзины ${pc(gCarts)} — ${paid ? 'оставляю' : `прироста кликов и корзин нет (${st.flatUps} подряд)`}`);
      if (!paid && (st.flatUps ?? 0) >= 2) {
        st.ceiling = { bid: curBid, until, why: 'два повышения подряд без прироста кликов и корзин' };
        st.flatUps = 0;
        reasons.push(`потолок ${fmt(curBid)} ₽ на сутки: два повышения подряд без прироста`);
      }
    }
    st.pending = undefined;
  }

  // 5. Модификаторы
  let m = 1;
  if (mods.hours) {
    const hm = hour < 7 ? 0.75 : hour >= 17 && hour < 23 ? 1.1 : 1;
    if (st.lastHm != null && st.lastHm !== hm) { urgent = true; hourSwitch = true; } // смена часового режима
    st.lastHm = hm;
    if (hm !== 1) { m *= hm; reasons.push(`часы: ×${hm.toLocaleString('ru-RU')}`); }
  }
  let paceRatio: number | null = null;
  const dayBudget = c.dailyBudget || (c.weeklyBudget ? c.weeklyBudget / 7 : 0);
  if (dayBudget > 0) {
    const spentToday = rows.filter((x) => ymd(x.day) === today).pop()?.spend ?? 0; // снимок хранит накопленное за день
    const expected = dayBudget * demandShare(0, hour);
    paceRatio = hour >= 2 && expected > 0 ? spentToday / expected : null;
    Object.assign(metrics, { dayBudget: round(dayBudget), spentToday: round(spentToday), pace: paceRatio && round(paceRatio, 2) });
    if (mods.pace && paceRatio != null) {
      if (paceRatio > 1.15) { m *= 0.9; urgent = true; paceBrake = true; reasons.push(`темп: потрачено ${fmt(spentToday)} ₽ при плане ${fmt(expected)} ₽ — притормаживаю`); }
      // недотрата — не защитная правка: ждёт данных после изменения, паузы и входит в лимит изменений в сутки
      else if (paceRatio < 0.8 && (r == null || r < 1)) { m *= 1.05; reasons.push(`темп: бюджет недотрачен (${fmt(paceRatio * 100)}% плана)`); }
    }
  }
  if (mods.stock) {
    try {
      const minDays = await stockDays(c.products.map((p) => p.sku), msk, today);
      if (minDays != null) {
        metrics.stockDays = round(minDays, 1);
        if (minDays < 2) { m *= 0.7; urgent = true; reasons.push(`склад Ozon: запаса на ${fmt(minDays)} дн. — ставка ×0,7 (заказы уходят на FBS)`); }
        else if (minDays < 5) { m *= 0.85; urgent = true; reasons.push(`склад Ozon: запаса на ${fmt(minDays)} дн. — ставка ×0,85`); }
      }
    } catch (e) { metrics.stockError = (e as Error).message.slice(0, 120); }
  }
  if (mods.organic) {
    const skus = c.products.map((p) => p.sku);
    const days = await prisma.adDaySku.findMany({ where: { sku: { in: skus }, date: { gte: new Date(ymd(new Date(msk.getTime() - 9 * DAY)) + 'T00:00:00Z'), lt: new Date(today + 'T00:00:00Z') } } });
    const ad = await prisma.adDayCampaign.findMany({ where: { sku: { in: skus }, date: { gte: new Date(ymd(new Date(msk.getTime() - 9 * DAY)) + 'T00:00:00Z'), lt: new Date(today + 'T00:00:00Z') } } });
    const org = (from: number, to: number) => {
      const a = ymd(new Date(msk.getTime() - from * DAY)), b = ymd(new Date(msk.getTime() - to * DAY));
      const o = days.filter((x) => ymd(x.date) >= a && ymd(x.date) < b).reduce((t, x) => t + x.orders, 0);
      const adO = ad.filter((x) => ymd(x.date) >= a && ymd(x.date) < b).reduce((t, x) => t + x.orders, 0);
      return Math.max(0, o - adO) / Math.max(1, from - to);
    };
    const recent = org(2, 0), before = org(9, 2);
    if (before > 0 && recent / before > 1.5) { m *= 0.8; reasons.push(`органика: ${fmt(recent)} заказов в день против ${fmt(before)} — ставка ×0,8`); }
  }

  // 6. Итоговая ставка с ограничителями
  let target = newBase * m;
  target = Math.min(L.maxBid, Math.max(L.minBid, target));
  const maxStep = curBid * L.maxStepPct / 100;
  target = Math.min(curBid + maxStep, Math.max(curBid - maxStep, target));
  target = roundBid(target);
  // не идти против сигнала: корзина дороже цели или бюджет уходит быстрее плана — не повышаем (смена часового режима тоже)
  if (adj < 0 && target >= curBid) {
    // база выше фактической ставки (её придерживали модификаторы) — снижаем от фактической и переносим базу
    target = roundBid(Math.max(L.minBid, curBid * (1 + adj)));
    newBase = target / m; st.baseBid = newBase;
    reasons.push(`снижаю от текущей ставки на ${fmt(-adj * 100)}%`);
  } else if (target > curBid && ((r != null && r > 1) || paceBrake || stopLoss)) {
    reasons.push(r != null && r > 1 ? 'корзина дороже цели — не повышаю' : 'бюджет тратится быстрее плана — не повышаю');
    target = curBid;
  }
  // откат повышения — сразу к прежней ставке (без ограничения шага)
  if (revertTo != null) {
    const rv = revertTo * (revertM ? m / revertM : 1); // с поправкой на смену модификаторов (часы, темп) с момента повышения
    if (target > rv) { target = roundBid(Math.max(L.minBid, rv)); newBase = target / m; }
  }
  // потолок после повышений без отдачи
  const ceil = st.ceiling && now.getTime() < new Date(st.ceiling.until).getTime() ? st.ceiling : null;
  if (!ceil) st.ceiling = undefined;
  metrics.ceiling = ceil?.bid ?? null;
  if (ceil && target > curBid && target > ceil.bid) {
    target = Math.max(curBid, ceil.bid);
    reasons.push(`потолок ${fmt(ceil.bid)} ₽ до ${new Date(new Date(ceil.until).getTime() + MSK).toISOString().slice(11, 16)} (${ceil.why})`);
  }
  target = applyFloor(st, now, target, reasons);
  metrics.target = target;

  if (st.day !== today) { st.day = today; st.changes = 0; }
  // база не уходит от фактически выставленной ставки дальше одного шага: иначе, пока ставку держат порог Ozon,
  // потолок или тормоз «не повышаю», база сдвигается каждые 30 минут и копится геометрически (Unitex: 1e-42)
  {
    const anchor = target / m, step = L.maxStepPct / 100;
    if (m > 0 && target > 0) newBase = Math.min(anchor * (1 + step), Math.max(anchor * (1 - step), newBase));
  }
  metrics.base = round(newBase);
  st.baseBid = newBase;
  st.lastM = curBid / newBase; // пока ставка не изменена

  // 7. Рост бюджета: показатели отличные, а бюджет упирается
  let budgetAction: Decision | null = null;
  if (mods.budgetUp && !freeze && r != null && r < 0.75 && w.carts >= 40 && c.weeklyBudget > 0) {
    const limited = c.state === 'CAMPAIGN_STATE_STOPPED' || (paceRatio != null && paceRatio > 1 && hour < 20);
    const cool = !st.lastBudgetAt || now.getTime() - new Date(st.lastBudgetAt).getTime() > DAY;
    if (limited && cool) {
      const nb = Math.ceil(c.weeklyBudget * 1.25 / 1000) * 1000;
      reasons.push(`корзина дешевле цели на ${fmt((1 - r) * 100)}%, а бюджет ${c.state === 'CAMPAIGN_STATE_STOPPED' ? 'кончился' : 'кончится раньше вечера'} — бюджет ${fmt(c.weeklyBudget)} → ${fmt(nb)} ₽/нед`);
      if (!dry) { await setBudget(campaignId, { weeklyBudget: nb }, ACTOR); st.lastBudgetAt = now.toISOString(); }
      budgetAction = { campaignId, action: 'BUDGET_UP', from: c.weeklyBudget, to: nb, reasons: [...reasons], metrics, applied: !dry };
    }
  }

  const minDelta = Math.max(0.5, curBid * 0.02);
  metrics.urgent = urgent;
  // обычная правка ждёт данных после прошлого изменения; защитная (стоп, темп, склад, часы, откат) — нет
  if (Math.abs(target - curBid) >= minDelta && gated && !urgent) {
    if (!reasons.includes(waitTxt)) reasons.push(`${waitTxt} — следующий шаг к ${fmt(target)} ₽ после этого`);
    if (budgetAction) return done('BUDGET_UP', { from: budgetAction.from, to: budgetAction.to, applied: budgetAction.applied });
    return done('HOLD', { from: curBid, to: curBid });
  }
  if (Math.abs(target - curBid) >= minDelta && (urgent || (st.changes ?? 0) < L.maxChangesPerDay)) {
    const up = target > curBid;
    // новое повышение — только после проверки отклика на прошлое (иначе проверка перезаписывается и ставка разгоняется лесенкой)
    if (up && mods.elastic && st.pending && !hourSwitch) {
      const left = Math.ceil((2 * 3600_000 - (now.getTime() - new Date(st.pending.at).getTime())) / 60_000);
      reasons.push(`жду проверки отклика на прошлое повышение с ${fmt(st.pending.prevBid)} ₽ (ещё ${left} мин) — следующий шаг к ${fmt(target)} ₽ после неё`);
      if (budgetAction) return done('BUDGET_UP', { from: budgetAction.from, to: budgetAction.to, applied: budgetAction.applied });
      return done('HOLD', { from: curBid, to: curBid });
    }
    if (up && freeze) { reasons.push('повышение заблокировано перестраховкой'); return done(budgetAction ? 'BUDGET_UP' : 'HOLD', budgetAction ? { from: budgetAction.from, to: budgetAction.to, applied: budgetAction.applied } : {}); }
    if (!dry) {
      if (!(await applyBid(campaignId, c, curBid, target, st, now, reasons))) return done('HOLD', { from: curBid, to: curBid });
      st.lastM = target / newBase;
      st.lastChangeAt = now.toISOString(); st.changes = (st.changes ?? 0) + 1;
      if (up && mods.elastic && !st.pending) {
        const hb = win(2);
        st.pending = { at: now.toISOString(), prevBid: curBid, prevBase: base, viewsBefore: hb.views, clicksBefore: hb.clicks, cartsBefore: hb.carts, prevM: m, shareBefore: demandShare(hour - 2, hour) };
      }
    }
    return done(up ? 'BID_UP' : 'BID_DOWN', { from: curBid, to: target, applied: !dry });
  }
  if ((st.changes ?? 0) >= L.maxChangesPerDay) reasons.push(`лимит ${L.maxChangesPerDay} изменений в сутки`);
  if (budgetAction) return done('BUDGET_UP', { from: budgetAction.from, to: budgetAction.to, applied: budgetAction.applied });
  return done('HOLD', { from: curBid, to: curBid });
}

export async function runAllBidders() {
  // сначала расписание экспериментов (включить / выключить кампанию по блоку)
  try { await tickExperiments(); } catch (e) { console.warn('[experiments]', (e as Error).message); }
  const list = await prisma.adBidder.findMany({ where: { enabled: true } });
  for (const b of list) {
    // Ozon не принял ставку — не повторять ту же попытку каждые 30 минут: пауза 6 часов (одна запись в журнал вместо сотни)
    const last = await prisma.adBidderLog.findFirst({ where: { campaignId: b.campaignId }, orderBy: { at: 'desc' } });
    if (last?.action === 'ERROR' && /диапазон/.test(last.reason) && Date.now() - last.at.getTime() < 6 * 3600_000) continue;
    try { await runBidder(b.campaignId); } catch (e) {
      const msg = (e as Error).message;
      const reason = /диапазон/.test(msg) ? `${msg.slice(0, 400)} — Ozon не принимает такую ставку; следующая попытка через 6 часов` : msg.slice(0, 500);
      await prisma.adBidderLog.create({ data: { campaignId: b.campaignId, action: 'ERROR', reason } }).catch(() => {});
    }
  }
}

// ───────────── Раскрутка ─────────────
// Цель BOOST: набрать корзины в пределах недельного бюджета. Три механизма включаются отдельно:
//  • волна — разгон → удержание → плановое снижение → поддержка → снова разгон;
//  • предельная цена — повышение проходит, только если дополнительная корзина не дороже потолка (без волны — сама ведёт ставку);
//  • позиция — хуже цели: снижение на паузе, сильно хуже — повторный разгон.
// Порядок: ограничители → запрет повышения по предельной цене → позиция → план волны.

export const DEFAULT_BOOST = {
  weeklyBudget: 150_000, maxBid: 150, maxCartRub: 800,
  wave: true, rampStepPct: 20, rampEveryMin: 120, satGainPct: 5, holdDays: 6, decayPct: 10, keepOrganicPct: 80, rerampOrganicPct: 70, rerampWeeks: 3,
  marginal: true, maxExtraCartRub: 700,
  position: true, targetPosition: 20, rerampWorsePct: 50,
};
export type BoostCfg = typeof DEFAULT_BOOST;
type Phase = 'RAMP' | 'HOLD' | 'DECAY' | 'SUPPORT';
interface Rate { views: number; clicks: number; carts: number; spend: number; share: number }
interface Level { orgCarts: number; orgOrders: number; adCarts: number; position: number | null; days: number }
interface BoostState {
  phase: Phase; phaseAt: string; wave: number; waveAt: string;
  peakBid?: number; supportBid?: number; hold?: Level;
  // последнее изменение ставки: по нему считаются отклик показов и цена дополнительной корзины
  step?: { at: string; from: number; to: number; before: Rate; checked?: boolean };
  flat?: number; // разгон: шагов подряд без роста показов
  lastGain?: number | null; lastExtraCart?: number | null;
  dayStep?: string; decayFrom?: number; stockCut?: boolean; budgetSet?: number;
}
const PHASE_L: Record<Phase, string> = { RAMP: 'разгон', HOLD: 'удержание', DECAY: 'плановое снижение', SUPPORT: 'поддержка' };
const NO_EXTRA = 99_999; // показы/клики не выросли — дополнительная корзина «бесконечно» дорогая

// Органика по дням: продажи карточки минус продажи с рекламы (всех кампаний), позиция в поиске
async function organicDays(skus: string[], fromDay: string, toDayExcl: string) {
  const date = { gte: new Date(fromDay + 'T00:00:00Z'), lt: new Date(toDayExcl + 'T00:00:00Z') };
  const [all, ad] = await Promise.all([
    prisma.adDaySku.findMany({ where: { sku: { in: skus }, date } }),
    prisma.adDayCampaign.findMany({ where: { sku: { in: skus }, date } }),
  ]);
  const by = new Map<string, { carts: number; orders: number; adCarts: number; adOrders: number; pos: number[] }>();
  for (const r of all) {
    const d = by.get(ymd(r.date)) ?? { carts: 0, orders: 0, adCarts: 0, adOrders: 0, pos: [] };
    d.carts += r.toCart; d.orders += r.orders; if (r.position != null) d.pos.push(r.position);
    by.set(ymd(r.date), d);
  }
  for (const r of ad) { const d = by.get(ymd(r.date)); if (d) { d.adCarts += r.toCart; d.adOrders += r.orders; } }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, d]) => ({
    day, orgCarts: Math.max(0, d.carts - d.adCarts), orgOrders: Math.max(0, d.orders - d.adOrders), adCarts: d.adCarts,
    position: d.pos.length ? d.pos.reduce((t, v) => t + v, 0) / d.pos.length : null,
  }));
}
function level(days: Awaited<ReturnType<typeof organicDays>>): Level | null {
  if (!days.length) return null;
  const avg = (k: 'orgCarts' | 'orgOrders' | 'adCarts') => days.reduce((t, d) => t + d[k], 0) / days.length;
  const pos = days.map((d) => d.position).filter((x): x is number => x != null);
  return { orgCarts: avg('orgCarts'), orgOrders: avg('orgOrders'), adCarts: avg('adCarts'), position: pos.length ? pos.reduce((t, v) => t + v, 0) / pos.length : null, days: days.length };
}
const pct = (v: number) => `${fmt(v * 100)}%`;

interface BoostCtx {
  campaignId: string; B: BoostCfg; L: Limits; c: Awaited<ReturnType<typeof campaignMeta>>['cpcAll'][number]; curBid: number; st: State;
  now: Date; msk: Date; today: string; hour: number; reasons: string[]; metrics: Record<string, unknown>;
  done: (action: string, extra?: Partial<Decision>) => Promise<Decision>; dry: boolean;
}

async function runBoost(x: BoostCtx): Promise<Decision> {
  const { campaignId, B, L, c, curBid, st, now, msk, today, hour, reasons, metrics, done, dry } = x;
  const t = now.getTime();
  const bs: BoostState = st.boost ?? { phase: B.wave ? 'RAMP' : 'SUPPORT', phaseAt: now.toISOString(), wave: 1, waveAt: now.toISOString() };
  if (!st.boost) reasons.push(B.wave ? `раскрутка: старт волны 1 со ставки ${fmt(curBid)} ₽` : 'раскрутка: ровный режим');
  st.boost = bs;
  if (!B.wave && bs.phase !== 'SUPPORT') { bs.phase = 'SUPPORT'; bs.phaseAt = now.toISOString(); }
  const label = () => (B.wave ? `Волна ${bs.wave} · ${PHASE_L[bs.phase]}` : 'Ровный режим');
  let phaseChanged = false, rampNow = false;
  const setPhase = (p: Phase, why: string) => {
    reasons.push(`${label()} → ${PHASE_L[p]}: ${why}`);
    bs.phase = p; bs.phaseAt = now.toISOString(); bs.flat = 0; phaseChanged = true;
  };
  const startWave = (why: string) => {
    bs.wave += 1; bs.waveAt = now.toISOString(); bs.peakBid = undefined; bs.hold = undefined; bs.supportBid = undefined;
    setPhase('RAMP', `волна ${bs.wave}: ${why}`); rampNow = true;
  };

  // Бюджет кампании в Ozon = недельный бюджет раскрутки: его Ozon соблюдает сам
  if (c.weeklyBudget !== B.weeklyBudget && bs.budgetSet !== B.weeklyBudget) {
    if (!dry) await setBudget(campaignId, { weeklyBudget: B.weeklyBudget }, ACTOR);
    bs.budgetSet = B.weeklyBudget;
    reasons.push(`бюджет кампании ${fmt(c.weeklyBudget)} → ${fmt(B.weeklyBudget)} ₽/нед`);
  }

  // ── Данные: снимки каждые 30 минут (реклама), дни (органика и позиция)
  const rows = await prisma.adIntraday.findMany({ where: { campaignId, at: { gte: new Date(t - 74 * 3600_000) } }, orderBy: { at: 'asc' } });
  const inc = increments(rows);
  const hOf = (ms: number) => ((ms + MSK) % DAY) / 3600_000;
  const rate = (from: number, to: number): Rate => ({
    ...inc.filter((i) => i.at.getTime() > from && i.at.getTime() <= to)
      .reduce((s, i) => ({ views: s.views + i.views, clicks: s.clicks + i.clicks, carts: s.carts + i.toCart, spend: s.spend + i.spend }), { views: 0, clicks: 0, carts: 0, spend: 0 }),
    share: demandShare(hOf(from), hOf(from) + (to - from) / 3600_000),
  });
  // показатель за «средний день» с поправкой на время суток
  const per = (r: Rate, k: 'views' | 'clicks' | 'spend') => (r.share > 0 ? r[k] / r.share : 0);

  const d7 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 7 * DAY)), today);
  const cvr = d7.carts >= 20 && d7.clicks > 0 ? d7.carts / d7.clicks : 0.075;
  const d28 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 28 * DAY)), today);
  const d3 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 3 * DAY)), today);
  const conv28 = d28.carts >= 60 ? d28.orders / d28.carts : null;
  const conv3 = d3.carts >= 30 ? d3.orders / d3.carts : null;
  const freeze = conv28 != null && conv3 != null && conv3 / conv28 < 0.67;

  const day24 = rate(t - 24 * 3600_000, t);
  const cart24 = day24.carts ? day24.spend / day24.carts : null;
  // судим о цене корзины, когда за сутки потрачено хотя бы три потолка — иначе одна случайная корзина решает всё
  const cartOver = day24.spend >= B.maxCartRub * 3 && day24.spend > B.maxCartRub * Math.max(1, day24.carts);
  const spentToday = rows.filter((r) => ymd(r.day) === today).pop()?.spend ?? 0;
  const dayPlan = B.weeklyBudget / 7;
  const pace = hour >= 2 ? spentToday / Math.max(1, dayPlan * demandShare(0, hour)) : null;
  const d6 = await dailyAgg(campaignId, ymd(new Date(msk.getTime() - 6 * DAY)), today);
  const weekSpent = d6.spend + spentToday;
  const budgetHit = weekSpent >= B.weeklyBudget * 0.98 || c.state === 'CAMPAIGN_STATE_STOPPED';
  const w3 = rate(t - 3 * 3600_000, t);
  const stopLoss = w3.spend >= L.stopLossRub && w3.carts === 0;

  const skus = c.products.map((p) => p.sku);
  const org = await organicDays(skus, ymd(new Date(msk.getTime() - 45 * DAY)), today);
  const now2 = level(org.slice(-2)), now3 = level(org.slice(-3));
  const pos = now2?.position ?? null;
  const posWorse = B.position && pos != null && pos > B.targetPosition;
  const posBad = B.position && pos != null && pos > B.targetPosition * (1 + B.rerampWorsePct / 100);
  const posGood = B.position && pos != null && pos <= B.targetPosition * 0.6;

  let stock: number | null = null;
  try { stock = await stockDays(skus, msk, today); } catch (e) { metrics.stockError = (e as Error).message.slice(0, 120); }

  // ── Отклик на последнее изменение ставки: показы и цена дополнительной корзины
  const stepAt = bs.step ? new Date(bs.step.at).getTime() : 0;
  const cooling = !!bs.step && t - stepAt < B.rampEveryMin * 60_000;
  let fresh = false; // отклик посчитан в этот запуск
  if (bs.step && !cooling && !bs.step.checked) {
    const before = bs.step.before, after = rate(Math.max(stepAt, t - 24 * 3600_000), t);
    bs.lastGain = per(before, 'views') > 0 ? per(after, 'views') / per(before, 'views') - 1 : null;
    if (bs.step.to > bs.step.from) {
      const dClicks = per(after, 'clicks') - per(before, 'clicks'), dSpend = per(after, 'spend') - per(before, 'spend');
      bs.lastExtraCart = dClicks > 0 ? Math.max(0, dSpend / dClicks / cvr) : dSpend > 0 ? NO_EXTRA : null;
    }
    bs.step.checked = true; fresh = true;
  }
  const extraTxt = bs.lastExtraCart == null ? null : bs.lastExtraCart >= NO_EXTRA ? 'клики не выросли' : `доп. корзина ≈ ${fmt(bs.lastExtraCart)} ₽`;
  const margBlock = B.marginal && bs.lastExtraCart != null && bs.lastExtraCart > B.maxExtraCartRub;

  // ── Ограничители: что запрещает повышать
  const noRaise: string[] = [];
  if (freeze) noRaise.push(`конверсия корзины в заказ упала: ${pct(conv3!)} против ${pct(conv28!)}`);
  if (stock != null && stock < 5) noRaise.push(`склад Ozon: запаса на ${fmt(stock)} дн.`);
  if (pace != null && pace > 1.25) noRaise.push(`темп: потрачено ${fmt(spentToday)} ₽ — выше плана дня (${pct(pace)})`);
  if (budgetHit) noRaise.push(`бюджет недели выбран (${fmt(weekSpent)} из ${fmt(B.weeklyBudget)} ₽)`);
  if (cartOver) noRaise.push(`корзина за сутки ${cart24 != null ? `${fmt(cart24)} ₽` : 'без корзин'} — дороже потолка ${fmt(B.maxCartRub)} ₽`);
  if (margBlock) noRaise.push(`${extraTxt} — дороже ${fmt(B.maxExtraCartRub)} ₽`);

  let target = curBid;
  const raise = (k: number, why: string) => {
    if (noRaise.length) { reasons.push(`${why} — не повышаю: ${noRaise.join('; ')}`); return; }
    target = curBid * (1 + k); reasons.push(why);
  };

  // ── Фазы
  if (bs.phase === 'RAMP') {
    if (fresh && bs.step && bs.step.to > bs.step.from) {
      bs.flat = bs.lastGain != null && bs.lastGain < B.satGainPct / 100 ? (bs.flat ?? 0) + 1 : 0;
      reasons.push(`шаг ${fmt(bs.step.from)} → ${fmt(bs.step.to)} ₽: показы ${bs.lastGain != null ? `${bs.lastGain >= 0 ? '+' : ''}${pct(bs.lastGain)}` : '—'}${extraTxt ? `, ${extraTxt}` : ''}`);
    }
    const sat = (bs.flat ?? 0) >= 2, dear = margBlock || cartOver;
    if (cooling) reasons.push(`${label()}: жду отклика на шаг — ещё ${Math.ceil(B.rampEveryMin - (t - stepAt) / 60_000)} мин`);
    else if (sat || dear || curBid >= B.maxBid || budgetHit) {
      // дорого — шаг назад, на последнюю ставку, которая ещё окупалась
      const peak = dear && bs.step && bs.step.to > bs.step.from ? bs.step.from : curBid;
      bs.peakBid = peak; target = peak;
      setPhase('HOLD', `${sat ? 'показы перестали расти' : dear ? noRaise.filter((r) => /потолка|дороже/.test(r)).join('; ') : curBid >= B.maxBid ? `потолок ставки ${fmt(B.maxBid)} ₽` : 'бюджет недели выбран'} — пиковая ставка ${fmt(peak)} ₽`);
    } else raise(B.rampStepPct / 100, `${label()}: +${B.rampStepPct}%`);
  } else if (bs.phase === 'HOLD') {
    target = bs.peakBid ?? curBid;
    const daysIn = (t - new Date(bs.phaseAt).getTime()) / DAY;
    if (daysIn >= B.holdDays) {
      const from = ymd(new Date(new Date(bs.phaseAt).getTime() + MSK + DAY)); // полные дни удержания
      bs.hold = level(org.filter((d) => d.day >= from)) ?? level(org.slice(-B.holdDays)) ?? undefined;
      bs.dayStep = today;
      setPhase('DECAY', bs.hold ? `уровень удержания — органика ${fmt(bs.hold.orgCarts)} корзин и ${fmt(bs.hold.orgOrders)} заказов в день${bs.hold.position != null ? `, позиция ${fmt(bs.hold.position)}` : ''}` : 'нет данных по органике');
    } else reasons.push(`${label()}: держу пиковую ставку ${fmt(target)} ₽, день ${Math.ceil(daysIn)} из ${B.holdDays}`);
  } else if (bs.phase === 'DECAY') {
    const keep = bs.hold && now2 && bs.hold.orgCarts > 0 ? now2.orgCarts / bs.hold.orgCarts : null;
    if (posBad) startWave(`позиция ${fmt(pos!)} при цели ${B.targetPosition}`);
    else if (bs.dayStep === today || hour < 10) reasons.push(`${label()}: следующий шаг — ${bs.dayStep === today ? 'завтра' : 'сегодня'} после 10:00, когда придут данные за вчера`);
    else {
      bs.dayStep = today;
      if (keep != null && keep < B.keepOrganicPct / 100) {
        bs.supportBid = bs.decayFrom ?? curBid; target = bs.supportBid;
        setPhase('SUPPORT', `органика ${pct(keep)} уровня удержания — ставка на шаг выше, поддерживающая ${fmt(bs.supportBid)} ₽`);
      } else if (posWorse) {
        // снижать дальше нельзя (позиция хуже цели) — снижение закончено: поддержка с плановой новой волной и реакцией на органику/позицию
        bs.supportBid = curBid; target = curBid;
        setPhase('SUPPORT', `позиция ${fmt(pos!)} хуже цели ${B.targetPosition} — снижение закончено, поддерживающая ставка ${fmt(curBid)} ₽`);
      }
      else if (curBid <= L.minBid) { bs.supportBid = curBid; setPhase('SUPPORT', `дошли до минимальной ставки ${fmt(L.minBid)} ₽, органика держится`); }
      else {
        const k = (B.decayPct / 100) * (posGood ? 1.5 : 1);
        bs.decayFrom = curBid; target = curBid * (1 - k);
        reasons.push(`${label()}: органика ${keep != null ? `${pct(keep)} уровня удержания` : '— нет данных'}${posGood ? `, позиция ${fmt(pos!)} с запасом` : ''} — снижаю на ${fmt(k * 100)}%`);
      }
    }
  } else if (B.wave) {
    // поддержка между волнами
    target = bs.supportBid ?? curBid;
    const k3 = bs.hold && now3 && bs.hold.orgCarts > 0 ? now3.orgCarts / bs.hold.orgCarts : null;
    const weeks = (t - new Date(bs.waveAt).getTime()) / (7 * DAY);
    if (k3 != null && k3 < B.rerampOrganicPct / 100) startWave(`органика ${pct(k3)} уровня удержания`);
    else if (posBad) startWave(`позиция ${fmt(pos!)} при цели ${B.targetPosition}`);
    else if (weeks >= B.rerampWeeks) startWave(`по расписанию — прошло ${fmt(weeks)} нед.`);
    else if (posWorse && hour >= 10 && bs.dayStep !== today && !cooling) {
      bs.dayStep = today; raise(0.1, `${label()}: позиция ${fmt(pos!)} хуже цели ${B.targetPosition} — +10%`);
      if (target > curBid) bs.supportBid = target;
    } else reasons.push(`${label()}: держу ${fmt(target)} ₽${k3 != null ? ` · органика ${pct(k3)} уровня удержания` : ''}${pos != null ? ` · позиция ${fmt(pos)}` : ''}`);
  } else {
    // ровный режим: ставку ведут предельная цена и позиция
    if (cooling) reasons.push(`жду отклика на изменение — ещё ${Math.ceil(B.rampEveryMin - (t - stepAt) / 60_000)} мин`);
    else if (B.marginal) {
      if (margBlock) { target = curBid * 0.9; reasons.push(`${extraTxt} — дороже ${fmt(B.maxExtraCartRub)} ₽, −10%`); }
      else raise(0.1, `${extraTxt ?? 'проверяю, сколько стоит дополнительная корзина'} — +10%`);
    } else if (B.position && pos != null) {
      if (posWorse) raise(0.1, `позиция ${fmt(pos)} хуже цели ${B.targetPosition} — +10%`);
      else if (posGood) { target = curBid * 0.9; reasons.push(`позиция ${fmt(pos)} с запасом — −10%`); }
      else reasons.push(`позиция ${fmt(pos)} в пределах цели`);
    } else reasons.push('включите волну, предельную цену или позицию');
  }
  // новая волна: первый шаг разгона — сразу, от текущей ставки
  if (rampNow) { target = curBid; raise(B.rampStepPct / 100, `${label()}: +${B.rampStepPct}%`); }

  // ── Ограничители, которые снижают
  if (stopLoss && !(cooling && bs.step && bs.step.to < bs.step.from)) { target = Math.min(target, curBid * 0.85); reasons.push(`стоп: ${fmt(w3.spend)} ₽ за 3 ч без корзин — −15%`); }
  if (stock != null && stock < 2 && !bs.stockCut) { target = Math.min(target, curBid * 0.7); bs.stockCut = true; reasons.push(`склад Ozon: запаса на ${fmt(stock)} дн. — ставка ×0,7`); }
  if (stock == null || stock >= 5) bs.stockCut = false;
  if (noRaise.length) target = Math.min(target, curBid);
  target = roundBid(Math.min(B.maxBid, Math.max(L.minBid, target)));
  target = applyFloor(st, now, target, reasons);

  Object.assign(metrics, {
    phase: bs.phase, wave: bs.wave, peakBid: bs.peakBid ?? null, supportBid: bs.supportBid ?? null, target,
    gain: bs.lastGain != null ? round(bs.lastGain, 3) : null, extraCart: bs.lastExtraCart != null && bs.lastExtraCart < NO_EXTRA ? round(bs.lastExtraCart) : bs.lastExtraCart,
    cart24: cart24 && round(cart24), carts24: day24.carts, spend24: round(day24.spend), spentToday: round(spentToday), weekSpent: round(weekSpent), pace: pace && round(pace, 2),
    cvr: round(cvr, 3), position: pos && round(pos, 1), orgNow: now2 && round(now2.orgCarts, 1), orgHold: bs.hold ? round(bs.hold.orgCarts, 1) : null, stockDays: stock && round(stock, 1),
  });

  const minDelta = Math.max(0.5, curBid * 0.02);
  if (Math.abs(target - curBid) >= minDelta) {
    if (!dry) {
      if (!(await applyBid(campaignId, c, curBid, target, st, now, reasons))) return done('HOLD', { from: curBid, to: curBid });
      bs.step = { at: now.toISOString(), from: curBid, to: target, before: rate(t - 4 * 3600_000, t) };
      st.lastChangeAt = now.toISOString();
    }
    return done(target > curBid ? 'BID_UP' : 'BID_DOWN', { from: curBid, to: target, applied: !dry });
  }
  return done(phaseChanged ? 'PHASE' : 'HOLD', { from: curBid, to: curBid });
}
