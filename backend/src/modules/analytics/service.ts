// Расчёты для экранов: сводка магазина, таблица артикулов (на 1 шт), карточка артикула.
import type { AnalyticsHost, FunnelDay } from './types';
import { Money, Result, UnitModel, addMoney, elasticity, finish, maxAds, minPrice, taxFor, taxOf, unitAt, zeroMoney } from './economics';
import { Settings, Store } from './store';
import { DAY, Sync, addDays, dateRange, dt, todayMsk, ymd } from './sync';
import { Catalog, PriceInfo, Product } from './catalog';
import { xdockFixed, xdockRate } from './crossdock';

export type Basis = 'orders' | 'accr';
// Невыкупы по исходам заказов за 90 дней (решение 08.12.2026): выкуп = доставлено ÷ (доставлено + отменено), заказы в пути не считаются
export type NbGroup = 'delivery' | 'price' | 'handover' | 'other';
export interface NbSku {
  b: number; source: 'sku' | 'shop' | 'none'; // выкуп и по чему посчитан (мало заказов — по магазину)
  delivered: number; cancelled: number; afterShip: number; // шт: доставлено, отменено, из отменённых — после отгрузки (логистика туда-обратно)
  fbo: { d: number; c: number }; fbs: { d: number; c: number };
  groups: Record<NbGroup, number>; // отменено шт по группам причин
  clusters: { name: string; d: number; c: number }[]; // FBO по кластеру отгрузки
}
const NB_GROUP = (cancel: string | null): NbGroup =>
  !cancel ? 'other' : /срок доставки|не удалось доставить/i.test(cancel) ? 'delivery' : /дешевле/i.test(cancel) ? 'price' : /вручени|не забрал|отказался/i.test(cancel) ? 'handover' : 'other';
const AFTER_SHIP = (cancel: string | null) => !!cancel && /вручени|не забрал|отказался|не удалось доставить/i.test(cancel);

export interface XdockSku {
  liters: number | null; source: 'manual' | 'ozon' | null; ozon: number | null; // литраж: ручной или из габаритов Ozon
  rate: number | null; fixed: number; perFbo: number | null; // ₽ за 1 л (взвешенный), ₽ на шт за грузоместо, ₽ на 1 FBO-шт
  fboShare: number; perUnit: number; // доля FBO в продажах; ₽ на 1 шт в юнит-экономике (с учётом схемы)
  weights: 'sku' | 'shop' | 'avg'; top: { name: string; q: number }[]; // по чему взвешен тариф, главные кластеры
}
export type Scheme = 'all' | 'FBO' | 'FBS';
const round = (x: number, k = 2) => Math.round(x * 10 ** k) / 10 ** k;
// Даты смены правил начислений Ozon: окно модели затрат не переходит через них (01.12.2026 — отмена баллов за скидки, новая комиссия)
const RULES_FROM = ['2026-12-01'];
const dim = (d: string) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).getUTCDate();

interface AccDay { qty: number; rev: number; buyer: number; sale: number; commission: number; bonusExtra: number; logistics: number; retLogistics: number; retQty: number; items: Record<string, number>; parts: Record<string, number> }
// parts — детализация для раскладки «как в отчёте Ozon»: bonus, coinvest, ret:* (возвраты), svc:<тип> (услуги доставки)
const zeroAcc = (): AccDay => ({ qty: 0, rev: 0, buyer: 0, sale: 0, commission: 0, bonusExtra: 0, logistics: 0, retLogistics: 0, retQty: 0, items: {}, parts: {} });

// Сырые данные за период из базы модуля и хозяина
async function loadRaw(host: AnalyticsHost, skus: string[], from: string, to: string, scheme: Scheme) {
  const db = host.prisma;
  const [acc, ado, funnel] = await Promise.all([
    db.ueAccrual.findMany({ where: { date: { gte: dt(addDays(from, -31)), lte: dt(to) } } }),
    db.ueAdOrder.findMany({ where: { date: { gte: dt(from), lte: dt(to) } } }),
    host.funnel(skus, from, to),
  ]);
  const accBy = new Map<string, AccDay>(); // sku|date
  const shop = new Map<string, Record<string, number>>(); // date → shop:<t> → ₽ (положительные — расход)
  const cpo = new Map<string, Record<string, number>>(); // date → id кампании «оплата за заказ» → ₽ (положительные)
  const schemeQty = new Map<string, { FBO: number; FBS: number }>();
  for (const r of acc) {
    const d = ymd(r.date);
    if (!r.sku && r.field.startsWith('cpo:')) { const m = cpo.get(d) ?? {}; const id = r.field.slice(4); m[id] = (m[id] ?? 0) - r.amount; cpo.set(d, m); continue; }
    if (!r.sku) { const m = shop.get(d) ?? {}; m[r.field] = (m[r.field] ?? 0) - r.amount; shop.set(d, m); continue; }
    if (d < from) continue;
    if (r.field === 'seller' && r.scheme) { const s = schemeQty.get(r.sku) ?? { FBO: 0, FBS: 0 }; if (r.scheme === 'FBS') s.FBS += r.qty; else s.FBO += r.qty; schemeQty.set(r.sku, s); }
    if (scheme !== 'all' && r.scheme && r.scheme !== scheme) continue;
    const k = `${r.sku}|${d}`; const a = accBy.get(k) ?? zeroAcc();
    switch (r.field) {
      case 'seller': a.rev += r.amount; a.qty += r.qty; break;
      case 'buyer': a.buyer += r.amount; break;
      case 'sale': a.sale += r.amount; break;
      case 'commission': a.commission += r.amount; break;
      case 'bonusExtra': a.bonusExtra += r.amount; break;
      case 'logistics': a.logistics += r.amount; break;
      case 'retLogistics': a.retLogistics += r.amount; a.retQty += r.qty; break;
      default:
        if (r.field.startsWith('item:')) a.items[r.field] = (a.items[r.field] ?? 0) + r.amount;
        else if (r.field === 'bonus' || r.field === 'coinvest' || r.field.startsWith('ret:') || r.field.startsWith('svc:')) a.parts[r.field] = (a.parts[r.field] ?? 0) + r.amount;
    }
    accBy.set(k, a);
  }
  const adoBy = new Map(ado.map((r) => [`${r.sku}|${ymd(r.date)}`, r.amount]));
  const adoOrd = new Map(ado.map((r) => [`${r.sku}|${ymd(r.date)}`, r.orders]));
  const funBy = new Map(funnel.map((f) => [`${f.sku}|${f.date}`, f]));
  // рекламные заказы дня — только засчитанные кампаниям за клики. Заказы «оплаты за заказ» не смешиваем: у неё атрибуция
  // 30 дней и после отключения (Lowtex отключён 10.10, а заказы ей засчитываются весь ноябрь)
  const adOrdersOf = (sku: string, d: string) => { const f = funBy.get(`${sku}|${d}`); return Math.min(f?.adOrders ?? 0, f?.orders ?? 0); };
  void adoOrd;
  return { accBy, adoBy, funBy, shop, cpo, schemeQty, funnel, adOrdersOf, filtered: scheme !== 'all' };
}
type Raw = Awaited<ReturnType<typeof loadRaw>>;

// Деньги по начислениям (факт) из свёрнутого дня
function moneyFromAcc(a: AccDay, s: Settings, store: Store): Money {
  const m = zeroMoney();
  m.units = a.qty; m.rev = a.rev; m.taxBase = a.buyer; // налог — с оплаты покупателя
  m.comm = a.rev - a.sale - a.bonusExtra - a.commission; // часть цены, что оставил себе Ozon (с 01.12 — с учётом компенсации)
  m.logi = -a.logistics; m.ret = -a.retLogistics; m.bonus = a.bonusExtra;
  for (const [k, v] of Object.entries(a.items)) {
    const c = store.feeType(s, k).cat;
    if (c === 'acq') m.acq -= v; else if (c !== 'ignore') m.fees -= v;
  }
  return m;
}

export function createService(host: AnalyticsHost, store: Store, sync: Sync, catalog: Catalog) {
  // Структура затрат на 1 шт по начислениям за окно (если начислений нет — тарифы Ozon)
  // Расходы магазина (подписки, штрафы, размещение, кросс-докинг фактом и пр.) в юнит-экономику не входят — только в Сводку (решение 07.12.2026).
  // Кросс-докинг на 1 шт — оценкой xd (литраж × тариф), см. crossdock.ts
  function unitModels(raw: Raw, s: Settings, skus: string[], from: string, to: string, prices: Map<string, PriceInfo>, offers: Map<string, string | null>, costAt: (sku: string, d: string) => number | null, xd?: Map<string, XdockSku>, nbm?: Map<string, NbSku>) {
    const days = dateRange(from, to);
    const isRetLogi = (k: string) => /ReturnFlowLogistic|PickUpPointReturnAcceptance/.test(store.feeType(s, k).code ?? '');
    const out = new Map<string, UnitModel & { orders: number; adOrders: number; adsClick: number; units: number; site: number | null; ordRev: number; ads: number; hasAcc: boolean; bo: number; accRev: number }>();
    for (const sku of skus) {
      let acc = zeroMoney(), buyer = 0, orders = 0, adOrders = 0, ordRev = 0, ads = 0, adsClick = 0, ordersLag = 0, retLogi = 0;
      for (const d of days) {
        const a = raw.accBy.get(`${sku}|${d}`); if (a) { acc = addMoney(acc, moneyFromAcc(a, s, store)); buyer += a.buyer; for (const [k, v] of Object.entries(a.parts)) if (k.startsWith('svc:') && isRetLogi(k)) retLogi -= v; }
        const f = raw.funBy.get(`${sku}|${d}`); if (f) { orders += f.orders; ordRev += f.revenue; ads += f.spendClick; adsClick += f.spendClick; adOrders += raw.adOrdersOf(sku, d); }
        ads += raw.adoBy.get(`${sku}|${d}`) ?? 0;
        const fl = raw.funBy.get(`${sku}|${addDays(d, -5)}`); if (fl) ordersLag += fl.orders;
      }
      const pr = offers.get(sku) ? prices.get(offers.get(sku)!) : undefined;
      const hasAcc = acc.units > 2 && acc.rev > 0;
      const buyout = hasAcc && ordersLag > 0 ? Math.min(1, Math.max(0.3, acc.units / ordersLag)) : 0.95;
      // невыкупы: на 1 проданную шт — (1 − b) ÷ b невыкупленных заказов; логистика: обратная (факт начислений) + прямая доля отказов после отгрузки
      const nb = nbm?.get(sku); const bo = nb && nb.source !== 'none' ? Math.min(1, Math.max(0.2, nb.b)) : 1;
      const logiUnit = hasAcc ? acc.logi / acc.units : 0, retUnit = hasAcc ? retLogi / acc.units : 0;
      const fwdShare = nb && nb.delivered > 0 ? nb.afterShip / nb.delivered : 0;
      const nbLogi = Math.min(logiUnit, retUnit + Math.max(0, logiUnit - retUnit) * fwdShare);
      out.set(sku, {
        commRate: hasAcc ? Math.max(0, acc.comm / acc.rev) : (pr?.commFbo ?? 0.2),
        logi: hasAcc ? acc.logi / acc.units : (pr ? pr.lastMile + (pr.flowMin + pr.flowMax) / 2 : 0),
        ret: hasAcc ? acc.ret / acc.units : 0,
        fees: hasAcc ? acc.fees / acc.units : 0,
        acqRate: hasAcc ? acc.acq / acc.rev : (pr && pr.sellerPrice ? pr.acquiring / pr.sellerPrice : 0.015),
        shopRate: 0, xdock: xd?.get(sku)?.perUnit ?? 0, cost: costAt(sku, to) ?? 0, buyout,
        nbK: (1 - bo) / bo, nbLogi, bo,
        // доля цены, которую платит покупатель (база налога); нет начислений — с полной цены
        buyerRate: acc.rev > 0 && buyer > 0 ? Math.min(1, buyer / acc.rev) : 1,
        orders, adOrders, adsClick, units: acc.units, site: acc.units > 0 && buyer ? buyer / acc.units : null, ordRev, ads, hasAcc, accRev: acc.rev,
      });
    }
    return out;
  }
  // Подписки (Premium Plus и др.): списание за 30 дней вперёд — поровну на каждый из 30 дней от даты списания
  function subsPerDay(raw: Raw, s: Settings, d: string): number {
    let sum = 0;
    for (let i = 0; i < 30; i++) for (const [k, v] of Object.entries(raw.shop.get(addDays(d, -i)) ?? {})) if (store.feeType(s, k).cat === 'subscription') sum += v;
    return sum / 30;
  }

  // Деньги SKU за день в выбранной базе
  function skuDay(raw: Raw, s: Settings, store_: Store, sku: string, d: string, basis: Basis, um: UnitModel, costAt: (sku: string, d: string) => number | null, schemeShare: number): Money {
    const f = raw.funBy.get(`${sku}|${d}`);
    const adsClick = (f?.spendClick ?? 0) * schemeShare, adsOrder = (raw.adoBy.get(`${sku}|${d}`) ?? 0) * schemeShare;
    let m: Money;
    if (basis === 'accr') {
      const a = raw.accBy.get(`${sku}|${d}`);
      m = a ? moneyFromAcc(a, s, store_) : zeroMoney();
      // начисления уже отфильтрованы по схеме при загрузке; иначе (разбивка «По схемам») — доля схемы в продажах артикула
      if (!raw.filtered && schemeShare !== 1) m = addMoney(zeroMoney(), m, schemeShare);
    } else {
      m = zeroMoney();
      const units = (f?.orders ?? 0) * um.buyout * schemeShare;
      const price = f && f.orders ? f.revenue / f.orders : 0;
      m.units = units; m.rev = units * price; m.comm = m.rev * um.commRate; m.logi = units * um.logi; m.ret = units * um.ret; m.fees = units * um.fees; m.acq = m.rev * um.acqRate;
      m.taxBase = m.rev * um.buyerRate;
    }
    m.cost = m.units * (costAt(sku, d) ?? 0);
    m.adsClick = adsClick; m.adsOrder = adsOrder; m.ads = adsClick + adsOrder;
    m.xdock = m.units * (um.xdock ?? 0);
    return m;
  }

  // Кросс-докинг на 1 шт по товарам: литраж (ручной или из габаритов Ozon) × средний тариф за 1 л + приём и доставка грузоместа ÷ штук в нём.
  // Тариф взвешен по кластерам, куда отгружался товар (FBO-заказы за 90 дней; мало — по магазину), зоны приёма — по долям из настроек.
  async function xdockModel(s: Settings, products: Product[], raw: Raw, to: string, scheme: Scheme) {
    const cfg = s.xdock;
    const hasFact = [...raw.shop.values()].some((m) => Object.keys(m).some((k) => store.feeType(s, k).code === 'CrossDock'));
    const on = cfg.mode === 'on' || (cfg.mode === 'auto' && hasFact);
    const by = new Map<string, XdockSku>();
    if (!on) return { on, hasFact, by };
    const vols = await catalog.volumes.get().catch(() => new Map<string, number>());
    const rows = await host.prisma.ueOrder.groupBy({ by: ['sku', 'scheme', 'clusterFrom'], where: { day: { gte: dt(addDays(to, -89)), lte: dt(to) }, status: { not: 'cancelled' } }, _sum: { qty: true } });
    const W = new Map<string, Map<string, number>>(); const shopW = new Map<string, number>(); const qty = new Map<string, { fbo: number; all: number }>();
    for (const r of rows) {
      const q = r._sum.qty ?? 0; const t = qty.get(r.sku) ?? { fbo: 0, all: 0 }; t.all += q;
      if (r.scheme === 'FBO') {
        t.fbo += q;
        if (r.clusterFrom) { const m = W.get(r.sku) ?? new Map<string, number>(); m.set(r.clusterFrom, (m.get(r.clusterFrom) ?? 0) + q); W.set(r.sku, m); shopW.set(r.clusterFrom, (shopW.get(r.clusterFrom) ?? 0) + q); }
      }
      qty.set(r.sku, t);
    }
    const fixed = xdockFixed(cfg);
    const shopRate = xdockRate(cfg, shopW);
    for (const p of products) {
      const manual = s.volumes[p.sku]; const oz = p.offerId ? vols.get(p.offerId) : undefined;
      const liters = manual ?? oz ?? null;
      const w = W.get(p.sku); const own = w && [...w.values()].reduce((a, b) => a + b, 0) >= 5;
      const rate = own ? xdockRate(cfg, w!) : shopRate;
      const t = qty.get(p.sku); const fboShare = t && t.all > 0 ? t.fbo / t.all : 1;
      const perFbo = liters != null && rate != null ? liters * rate + fixed : null;
      const k = scheme === 'FBS' ? 0 : scheme === 'FBO' ? 1 : fboShare;
      const top = own ? [...w!].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, q]) => ({ name, q })) : [];
      by.set(p.sku, { liters, source: manual != null ? 'manual' : oz != null ? 'ozon' : null, ozon: oz ?? null, rate, fixed, perFbo, fboShare, perUnit: perFbo != null ? perFbo * k : 0, weights: own ? 'sku' : shopW.size ? 'shop' : 'avg', top });
    }
    return { on, hasFact, by };
  }

  // Невыкупы по товарам: исходы заказов за 90 дней до `to` (по схеме, если выбрана); мало заказов (< 10 шт) — выкуп магазина
  async function nbModel(products: Product[], to: string, scheme: Scheme) {
    const rows = await host.prisma.ueOrder.findMany({
      where: { day: { gte: dt(addDays(to, -89)), lte: dt(to) }, status: { in: ['delivered', 'cancelled'] }, ...(scheme !== 'all' ? { scheme } : {}) },
      select: { sku: true, scheme: true, status: true, cancel: true, qty: true, clusterFrom: true },
    });
    const blank = (): NbSku => ({ b: 1, source: 'none', delivered: 0, cancelled: 0, afterShip: 0, fbo: { d: 0, c: 0 }, fbs: { d: 0, c: 0 }, groups: { delivery: 0, price: 0, handover: 0, other: 0 }, clusters: [] });
    const by = new Map<string, NbSku & { cl: Map<string, { d: number; c: number }> }>(); const shop = blank();
    for (const r of rows) {
      const x = by.get(r.sku) ?? { ...blank(), cl: new Map() }; by.set(r.sku, x);
      const q = r.qty || 1, ok = r.status === 'delivered', sc = r.scheme === 'FBS' ? 'fbs' : 'fbo';
      for (const t of [x, shop]) {
        if (ok) { t.delivered += q; t[sc].d += q; } else { t.cancelled += q; t[sc].c += q; t.groups[NB_GROUP(r.cancel)] += q; if (AFTER_SHIP(r.cancel)) t.afterShip += q; }
      }
      if (sc === 'fbo' && r.clusterFrom) { const c = x.cl.get(r.clusterFrom) ?? { d: 0, c: 0 }; if (ok) c.d += q; else c.c += q; x.cl.set(r.clusterFrom, c); }
    }
    const shopB = shop.delivered + shop.cancelled > 0 ? shop.delivered / (shop.delivered + shop.cancelled) : 1;
    const out = new Map<string, NbSku>();
    for (const p of products) {
      const x = by.get(p.sku); const n = x ? x.delivered + x.cancelled : 0;
      const own = n >= 10;
      out.set(p.sku, {
        ...(x ?? blank()), b: own ? x!.delivered / n : shopB, source: own ? 'sku' : shop.delivered + shop.cancelled > 0 ? 'shop' : 'none',
        clusters: x ? [...x.cl].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.d + b.c - a.d - a.c) : [],
      });
      delete (out.get(p.sku) as any).cl;
    }
    return out;
  }

  async function context(from: string, to: string, scheme: Scheme) {
    const [s, products, costs] = await Promise.all([store.settings(), catalog.products.get(), store.costs()]);
    const prices = await catalog.prices.get().catch(() => new Map<string, PriceInfo>());
    const skus = products.map((p) => p.sku);
    const winFrom = addDays(to, -27);
    // данные с запасом: модель затрат месяца — по 28 дням до его конца (см. umAt), поэтому грузим до конца месяца `to` (не позже сегодня)
    const toX = [to, [addDays(to.slice(0, 8) + '01', dim(to) - 1), todayMsk()].sort()[0]].sort()[1];
    const lo = [from, winFrom, addDays(to, -36)].sort()[0];
    await host.ensureFunnel?.(lo, toX).catch(() => {});
    await sync.ensure(lo, toX);
    const raw = await loadRaw(host, skus, lo, toX, scheme);
    // кампании «оплата за заказ: все товары» — их списания идут отдельной строкой рекламы магазина
    const cpoAll = (await host.allSkuCpoCampaigns?.().catch(() => null)) ?? [];
    const offers = new Map(products.map((p) => [p.sku, p.offerId]));
    const ozonCost = (sku: string) => { const o = offers.get(sku); const v = o ? prices.get(o)?.netPrice : 0; return v || null; };
    const costAt = (sku: string, d: string) => costs.at(sku, d) ?? ozonCost(sku);
    const costSource = (sku: string): 'manual' | 'ozon' | null => (costs.history.has(sku) ? 'manual' : ozonCost(sku) ? 'ozon' : null);
    const xd = await xdockModel(s, products, raw, to, scheme);
    const nb = await nbModel(products, to, scheme);
    const um = unitModels(raw, s, skus, winFrom, to, prices, offers, costAt, xd.by, nb);
    // «По заказам»: затраты Ozon на 1 шт — своя модель у каждого календарного месяца: начисления 28 дней до конца месяца
    // (текущий месяц — до сегодня), но не раньше смены правил Ozon (RULES_FROM). Так ноябрь считается одинаково и сам по себе,
    // и в периоде 01.11–08.12, а декабрь — только по декабрьским начислениям (с 01.12 нет баллов за скидки). Решение 08.12.2026.
    const umCache = new Map<string, typeof um>();
    const umAt = (d: string) => {
      const mk = d.slice(0, 7); let x = umCache.get(mk);
      if (!x) {
        const end = [addDays(mk + '-01', dim(d) - 1), todayMsk()].sort()[0];
        const brk = RULES_FROM.filter((b) => b <= end).pop();
        const start = [addDays(end, -27), brk ?? '0000'].sort().reverse()[0];
        x = unitModels(raw, s, skus, start, end, prices, offers, costAt, xd.by, nb); umCache.set(mk, x);
      }
      return x;
    };
    const share = (sku: string) => {
      if (scheme === 'all') return 1;
      const q = raw.schemeQty.get(sku); const t = q ? q.FBO + q.FBS : 0;
      return t > 0 ? (scheme === 'FBO' ? q!.FBO : q!.FBS) / t : scheme === 'FBO' ? 1 : 0;
    };
    return { s, products, costs, prices, skus, raw, costAt, costSource, um, umAt, share, offers, cpoAll, xd, nb };
  }
  type Ctx = Awaited<ReturnType<typeof context>>;

  // Корзина: деньги + воронка; finish — с налогом периода
  interface Bucket extends Result { key: string; days: number; dates: string[]; views: number; pdp: number; carts: number; orders: number; adOrders: number; ordRev: number; buyer: number; searchViews: number; adViews: number; adClicks: number; adCarts: number; posSum: number; posN: number }
  function funnelOf(raw: Raw, skus: string[], d: string, share: (sku: string) => number) {
    const o = { views: 0, pdp: 0, carts: 0, orders: 0, adOrders: 0, ordRev: 0, searchViews: 0, adViews: 0, adClicks: 0, adCarts: 0, posSum: 0, posN: 0, buyer: 0 };
    for (const sku of skus) {
      const f = raw.funBy.get(`${sku}|${d}`); const k = share(sku);
      if (f) {
        o.views += f.views * k; o.pdp += f.pdpViews * k; o.carts += f.toCart * k; o.orders += f.orders * k; o.adOrders += raw.adOrdersOf(sku, d) * k; o.ordRev += f.revenue * k;
        o.searchViews += f.searchViews * k; o.adViews += f.adViews * k; o.adClicks += f.adClicks * k; o.adCarts += f.adCarts * k;
        if (f.position != null) { o.posSum += f.position; o.posN++; }
      }
      const a = raw.accBy.get(`${sku}|${d}`); if (a) o.buyer += a.buyer;
    }
    return o;
  }
  function dayBucket(c: Ctx, d: string, basis: Basis, skus: string[], shopLevel: boolean) {
    let m = zeroMoney();
    for (const sku of skus) m = addMoney(m, skuDay(c.raw, c.s, store, sku, d, basis, c.umAt(d).get(sku)!, c.costAt, c.share(sku)));
    if (shopLevel) {
      // расходы магазина — фактом за день, а не долей
      let fees = subsPerDay(c.raw, c.s, d);
      for (const [k, v] of Object.entries(c.raw.shop.get(d) ?? {})) if (store.feeType(c.s, k).cat === 'shop') fees += v;
      m.shop = fees;
      m.xdock = 0; // кросс-докинг магазина — фактом в shop (оценка по товарам — только в юнит-экономике)
      const day = c.raw.cpo.get(d) ?? {};
      m.adsAll = c.cpoAll.reduce((a, x) => a + (day[x.id] ?? 0), 0);
      m.ads += m.adsAll;
    }
    return { m, f: funnelOf(c.raw, skus, d, c.share) };
  }
  function bucketize(c: Ctx, days: string[], basis: Basis, gran: 'day' | 'week' | 'month', skus: string[], shopLevel: boolean): Bucket[] {
    const map = new Map<string, { m: Money; f: ReturnType<typeof funnelOf>; dates: string[] }>();
    for (const d of days) {
      const k = gran === 'day' ? d : gran === 'month' ? d.slice(0, 7) : addDays(d, -((new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7));
      const x = dayBucket(c, d, basis, skus, shopLevel);
      const b = map.get(k);
      if (!b) map.set(k, { m: x.m, f: x.f, dates: [d] });
      else { b.m = addMoney(b.m, x.m); for (const key of Object.keys(b.f) as (keyof typeof b.f)[]) b.f[key] += x.f[key]; b.dates.push(d); }
    }
    return [...map].map(([key, b]) => {
      const r = finish(b.m, taxFor(c.s.tax, b.dates[0]), c.s.margin);
      return { key, days: b.dates.length, dates: b.dates, ...r, ...b.f };
    });
  }
  const pack = (b: Bucket) => {
    const o: Record<string, unknown> = { key: b.key, days: b.days };
    // доли (маржа, ДРР) — точнее: иначе 10,4% показалось бы как 10,0%
    for (const [k, v] of Object.entries(b)) if (typeof v === 'number') o[k] = k === 'margin' ? round(v, 4) : round(v);
    o.position = b.posN ? round(b.posSum / b.posN, 1) : null;
    return o;
  };

  // Корзина с кликами по ставке товара: прибыль, налог и маржа пересчитываются, метрики рекламы (расход, ДРР, цена клика) — по факту списаний
  const MK = Object.keys(zeroMoney()) as (keyof Money)[];
  function withClicks(c: Ctx, b: Bucket, alloc: number): Bucket {
    const m = Object.fromEntries(MK.map((k) => [k, b[k]])) as unknown as Money; m.ads = m.ads - m.adsClick + alloc;
    const r = finish(m, taxFor(c.s.tax, b.dates[0]), c.s.margin);
    return Object.assign({}, b, { gross: r.gross, pre: r.pre, tax: r.tax, net: r.net, profit: r.profit, margin: r.margin, perUnit: r.perUnit, adsRate: alloc + b.adsOrder + b.adsAll, adsClickRate: alloc });
  }

  // ───────── Сводка магазина ─────────
  async function summary(q: { from: string; to: string; gran: 'day' | 'week' | 'month'; basis: Basis; scheme: Scheme; month?: string; win?: number; sku?: string }) {
    const today = todayMsk();
    // итог — за календарный месяц (month) или за выбранный период; сравнение — с прошлым месяцем
    // (если период — целый месяц или его начало) или с таким же числом дней до периода
    let m0: string, mEnd: string, pm0: string, pmEnd: string;
    const prevMonth0 = (d0: string) => ymd(new Date(Date.UTC(+d0.slice(0, 4), +d0.slice(5, 7) - 2, 1)));
    if (q.month) {
      m0 = q.month + '-01'; mEnd = [addDays(m0, dim(m0) - 1), today].sort()[0];
      pm0 = prevMonth0(m0); pmEnd = addDays(m0, -1);
    } else {
      m0 = q.from; mEnd = [q.to, today].sort()[0];
      const wholeMonth = m0.endsWith('-01') && mEnd.slice(0, 7) === m0.slice(0, 7) && (mEnd === addDays(m0, dim(m0) - 1) || mEnd >= addDays(today, -1));
      pmEnd = addDays(m0, -1);
      pm0 = wholeMonth ? prevMonth0(m0) : addDays(m0, -dateRange(m0, mEnd).length);
    }
    const lo = [q.from, pm0].sort()[0], hi = [q.to, mEnd].sort().reverse()[0];
    const c = await context(lo, hi, q.scheme);
    // sku — сводка одного артикула: расходы магазина (подписки, штрафы, размещение) и «оплата за заказ: все товары»
    // по товарам не делятся — в артикул не входят, как и в юнит-экономике
    if (q.sku) c.skus = c.skus.filter((s) => s === q.sku);
    const shopLvl = !q.sku;
    const all = c.skus;
    const one = (from: string, to: string, basis: Basis, scheme?: Scheme): Bucket => {
      const keep = c.share;
      if (scheme) c.share = (sku: string) => { const qq = c.raw.schemeQty.get(sku); const t = qq ? qq.FBO + qq.FBS : 0; return t > 0 ? (scheme === 'FBO' ? qq!.FBO : qq!.FBS) / t : scheme === 'FBO' ? 1 : 0; };
      // по схеме — расходы магазина долей выручки (иначе каждая схема несла бы их целиком)
      const b = bucketize(c, dateRange(from, to), basis, 'month', all, !scheme && shopLvl);
      c.share = keep;
      // несколько месяцев → одна корзина
      const r = b.length === 1 ? b[0] : mergeBuckets(c, b);
      if (!scheme) return r;
      // по схеме: расходы магазина (фактом, вместе с кросс-докингом) — долей выручки схемы; оценка кросс-докинга по товарам — не нужна
      const full = one(from, to, basis);
      const m = Object.fromEntries(MK.map((k) => [k, r[k]])) as unknown as Money;
      m.shop = full.rev > 0 ? full.shop * r.rev / full.rev : 0; m.xdock = 0;
      return Object.assign({}, r, finish(m, taxFor(c.s.tax, r.dates[0] ?? from), c.s.margin));
    };
    const cur = one(m0, mEnd, q.basis), prev = one(pm0, pmEnd, q.basis);
    const breakdown = q.sku ? null : await monthBreakdown(c, m0, mEnd, q.basis);
    const ozon = ozonGroups(c, m0, mEnd, q.basis, shopLvl);
    const schemes = q.scheme === 'all' ? { FBO: pack(one(m0, mEnd, q.basis, 'FBO')), FBS: pack(one(m0, mEnd, q.basis, 'FBS')) } : null;
    const days = dateRange(q.from, q.to);
    // «По заказам»: клики идут за заказами — выручка заказов дня × ставка товара за окно (как в «Заказах» и Карточке).
    // Итог периода и «Куда уходят деньги» — по-прежнему сколько списано (сверка с Ozon); клики там делятся на «на заказы» и «разницу по времени».
    // «По начислениям» — без изменений: факт по дате списания.
    let rate = (b: Bucket) => b; let adsSplit: { win: number; alloc: number; click: number; resid: number } | null = null;
    if (q.basis === 'orders') {
      const win = q.win ?? ADS_DEF.win;
      const ar = await adRates(all, [q.from, m0].sort()[0], [q.to, mEnd].sort().reverse()[0], win);
      const clickDay = (d: string) => all.reduce((a, s) => a + ar.dayRev(s, d) * ar.rate(s, d).t * c.share(s), 0);
      rate = (b) => withClicks(c, b, b.dates.reduce((a, d) => a + clickDay(d), 0));
      const alloc = dateRange(m0, mEnd).reduce((a, d) => a + clickDay(d), 0);
      adsSplit = { win, alloc: round(alloc), click: round(cur.adsClick), resid: round(alloc - cur.adsClick) };
      const g = ozon?.groups.find((x: any) => x.key === 'ads');
      const i = g ? g.lines.findIndex((l: any) => l.key === 'click') : -1;
      if (g && i >= 0) g.lines.splice(i, 1,
        { key: 'clickRate', label: `Оплата за клик — на заказы периода (ставка ${win} дн.)`, amount: -alloc, note: 'выручка заказов × ставка товара' },
        { key: 'clickTiming', label: 'Оплата за клик — разница по времени', amount: alloc - cur.adsClick, note: 'клики периода, не отнесённые к его заказам' });
    }
    return {
      month: { key: q.month ?? m0.slice(0, 7), from: m0, to: mEnd, prevFrom: pm0, prevTo: pmEnd, days: dateRange(m0, mEnd).length, cur: pack(cur), prev: pack(prev), schemes, breakdown, ozon, adsSplit },
      daily: bucketize(c, days, q.basis, 'day', all, shopLvl).map(rate).map(pack),
      buckets: bucketize(c, days, q.basis, q.gran, all, shopLvl).map(rate).map(pack),
      shopFees: shopLvl ? shopFeeList(c, m0, mEnd) : [], sku: q.sku ?? null,
      sync: sync.status(), perf: !!host.perfReport, marginCfg: c.s.margin, // база маржи — для подсказки «как считается»
    };
  }
  function mergeBuckets(c: Ctx, list: Bucket[]): Bucket {
    let m = zeroMoney(); const f: any = {}; let days = 0; const dates: string[] = [];
    for (const b of list) { m = addMoney(m, b); for (const k of ['views', 'pdp', 'carts', 'orders', 'adOrders', 'ordRev', 'buyer', 'searchViews', 'adViews', 'adClicks', 'adCarts', 'posSum', 'posN']) f[k] = (f[k] ?? 0) + (b as any)[k]; days += b.days; dates.push(...b.dates); }
    return { key: list[0]?.key ?? '', days, dates, ...finish(m, taxFor(c.s.tax, dates[0] ?? todayMsk()), c.s.margin), ...f };
  }
  // ───────── «Куда уходят деньги» как в отчёте Ozon: группы статей ─────────
  // Суммы групп складываются ровно в итоги модуля (выручка, комиссия, логистика, эквайринг, сборы, реклама, расходы магазина):
  // детализация лишь разносит их по статьям Ozon. Чего не удалось разнести — строкой «Прочее» в своей группе.
  type GLine = { key: string; label: string; amount: number; note?: string };
  type Group = { key: string; label: string; amount: number; lines: GLine[] };
  function ozonGroups(c: Ctx, from: string, to: string, basis: Basis, shopLvl = true) {
    const days = dateRange(from, to);
    let M = zeroMoney();
    for (const d of days) M = addMoney(M, dayBucket(c, d, basis, c.skus, shopLvl).m);
    const R = finish(M, taxFor(c.s.tax, from), c.s.margin);
    const name = (key: string) => store.feeType(c.s, key).label.replace(/\s*\(тип \d+\)$/, '');
    const code = (key: string) => store.feeType(c.s, key).code ?? '';
    const G = new Map<string, Group>();
    const LABEL: Record<string, string> = {
      rev: 'Выручка (продажи, баллы за скидки, программы партнёров)', ret: 'Возвраты', comm: 'Комиссия Ozon', logi: 'Логистика и доставка',
      fbo: 'Услуги FBO (склад, кросс-докинг)', partner: 'Услуги партнёров (эквайринг, ПВЗ)', ads: 'Продвижение и реклама',
      fines: 'Штрафы и прочие услуги', subs: 'Подписки', other: 'Прочие начисления',
    };
    // amount — со знаком строки: доход «+», расход «−»
    const add = (g: string, key: string, label: string, amount: number, note?: string) => {
      if (Math.abs(amount) < 0.005) return;
      const grp = G.get(g) ?? { key: g, label: LABEL[g], amount: 0, lines: [] }; G.set(g, grp);
      grp.amount += amount;
      const l = grp.lines.find((x) => x.key === key); if (l) l.amount += amount; else grp.lines.push({ key, label, amount, note });
    };
    const isPartner = (key: string) => /партн/i.test(name(key)) || /Agent|Reinvoice|PickUpPoint|Partner/.test(code(key)) || key.endsWith(':29');
    const isFbo = (key: string) => /CrossDock|Placement|Storage/.test(code(key)) && !/Agent/.test(code(key));
    const isPromo = (key: string) => /Review|Points|Cashback|Bonus|Promotion/.test(code(key));

    if (basis === 'accr') {
      // начисления по артикулам и дням: выручка, возвраты, комиссия, услуги доставки, сборы по товару
      const P: Record<string, number> = {}; let buyer = 0, commission = 0;
      for (const d of days) for (const sku of c.skus) {
        const a = c.raw.accBy.get(`${sku}|${d}`); if (!a) continue;
        const k = c.raw.filtered ? 1 : c.share(sku);
        buyer += a.buyer * k; commission += a.commission * k;
        for (const [f, v] of Object.entries(a.parts)) P[f] = (P[f] ?? 0) + v * k;
        for (const [f, v] of Object.entries(a.items)) P[f] = (P[f] ?? 0) + v * k;
      }
      const rb = P['ret:buyer'] ?? 0, rbo = P['ret:bonus'] ?? 0, rc = P['ret:coinvest'] ?? 0;
      add('rev', 'sale', 'Сумма реализации', buyer - rb); add('rev', 'bonus', 'Баллы за скидки', (P.bonus ?? 0) - rbo); add('rev', 'coinvest', 'Программы партнёров', (P.coinvest ?? 0) - rc);
      add('ret', 'sale', 'Возврат суммы реализации', rb); add('ret', 'bonus', 'Баллы за скидки', rbo); add('ret', 'coinvest', 'Программы партнёров', rc);
      const revParts = buyer + (P.bonus ?? 0) + (P.coinvest ?? 0);
      add('rev', 'rest', 'Прочее (разница с ценой продавца)', M.rev - revParts);
      const rcm = P['ret:commission'] ?? 0;
      add('comm', 'sale', 'Вознаграждение за продажу', commission - rcm); add('comm', 'ret', 'Возврат вознаграждения', rcm);
      add('comm', 'rest', 'Компенсация скидки и прочее', -M.comm - commission);
      // услуги доставки: логистика Ozon или партнёры
      let svc = 0;
      for (const [f, v] of Object.entries(P)) if (f.startsWith('svc:')) { svc += v; add(isPartner(f) ? 'partner' : 'logi', f, name(f), v); }
      add('logi', 'rest', 'Прочее по доставке', -(M.logi + M.ret) - svc);
      // сборы по товару: эквайринг и партнёры, склад, прочее
      let acq = 0, fees = 0;
      for (const [f, v] of Object.entries(P)) {
        if (!f.startsWith('item:')) continue;
        const cat = store.feeType(c.s, f).cat;
        if (cat === 'ignore') continue;
        if (cat === 'acq') { acq += v; add('partner', f, name(f), v); continue; }
        fees += v;
        add(isPartner(f) ? 'partner' : isFbo(f) ? 'fbo' : v > 0 ? 'other' : 'fines', f, name(f), v);
      }
      add('partner', 'acq-rest', 'Эквайринг: прочее', -M.acq - acq);
      add('fines', 'fees-rest', 'Сборы по товару: прочее', -M.fees - fees);
    } else {
      // по заказам — прогноз: статьи Ozon по товару оцениваются по начислениям за 28 дней, без детализации
      add('rev', 'orders', 'Заказы × выкуп по цене продажи', M.rev, 'прогноз по заказам');
      add('comm', 'comm', 'Вознаграждение Ozon (оценка)', -M.comm);
      add('logi', 'logi', 'Логистика и доставка (оценка)', -(M.logi + M.ret));
      add('partner', 'acq', 'Эквайринг (оценка)', -M.acq);
      add('fines', 'fees', 'Сборы по товару (оценка)', -M.fees);
    }
    // реклама — из статистики Performance, как во всех расчётах модуля
    add('ads', 'click', 'Оплата за клик', -M.adsClick); add('ads', 'cpo', 'Оплата за заказ: выбранные товары', -M.adsOrder);
    for (const x of shopLvl ? c.cpoAll : []) { const v = days.reduce((a, d) => a + (c.raw.cpo.get(d)?.[x.id] ?? 0), 0); add('ads', 'cpoAll:' + x.id, /оплат[аы] за заказ/i.test(x.title) ? x.title.replace(' - ', ' — ') : `Оплата за заказ — ${x.title}`, -v, 'по товарам Ozon не делит'); }
    if (shopLvl) add('ads', 'cpo-rest', 'Оплата за заказ — прочее', -(M.adsAll - c.cpoAll.reduce((a, x) => a + days.reduce((s, d) => s + (c.raw.cpo.get(d)?.[x.id] ?? 0), 0), 0)));
    // кросс-докинг: оценка по товарам (литраж × тариф × штуки) — для сравнения с фактом Ozon
    let xdEst = 0;
    if (c.xd.on) for (const d of days) for (const sku of c.skus) xdEst += skuDay(c.raw, c.s, store, sku, d, basis, c.umAt(d).get(sku)!, c.costAt, c.share(sku)).xdock;
    // расходы магазина: фактом за день; подписки — на 30 дней
    let shop = 0;
    for (const d of shopLvl ? days : []) {
      for (const [f, v] of Object.entries(c.raw.shop.get(d) ?? {})) {
        if (store.feeType(c.s, f).cat !== 'shop') continue;
        shop += v;
        add(isFbo(f) ? 'fbo' : isPromo(f) ? 'ads' : 'fines', f, name(f), -v, code(f) === 'CrossDock' && xdEst > 0.5 ? `оценка в юнит-экономике: ${Math.round(xdEst).toLocaleString('ru-RU')} ₽` : undefined);
      }
      for (let i = 0; i < 30; i++) for (const [f, v] of Object.entries(c.raw.shop.get(addDays(d, -i)) ?? {})) {
        if (store.feeType(c.s, f).cat !== 'subscription') continue;
        shop += v / 30; add('subs', f, name(f), -v / 30, 'списание делится на 30 дней');
      }
    }
    add('fines', 'shop-rest', 'Расходы магазина: прочее', -(M.shop - shop));
    // доходы среди расходов («Инвентаризация взаиморасчётов» +704) — в «Прочие начисления»
    for (const g of ['fines', 'fbo'] as const) {
      const grp = G.get(g); if (!grp) continue;
      for (const l of [...grp.lines]) if (l.amount > 0.5 && !l.key.endsWith('rest')) { grp.lines.splice(grp.lines.indexOf(l), 1); grp.amount -= l.amount; add('other', l.key, l.label, l.amount); }
    }
    const order = ['rev', 'ret', 'comm', 'logi', 'fbo', 'partner', 'ads', 'fines', 'subs', 'other'];
    const groups = order.map((k) => G.get(k)).filter((g): g is Group => !!g && (Math.abs(g.amount) >= 0.5 || g.lines.some((l) => Math.abs(l.amount) >= 0.5)))
      .map((g) => ({ ...g, amount: round(g.amount), lines: g.lines.filter((l) => Math.abs(l.amount) >= 0.5).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).map((l) => ({ ...l, amount: round(l.amount) })) }));
    const toPay = R.payout - M.ads - M.shop;
    const t = taxFor(c.s.tax, from);
    return {
      groups, revNet: round(M.rev), toPay: round(toPay), cost: round(M.cost), pre: round(R.pre), tax: round(R.tax), net: round(R.net),
      taxLabel: t.mode === 'usn6' ? `Налог ${t.rate}% от оплаты покупателей (${Math.round(M.taxBase).toLocaleString('ru-RU')} ₽)` : t.mode === 'usn15' ? `Налог ${t.rate}% с прибыли (мин. 1% от оплаты покупателей)` : t.mode === 'usnvat' ? `УСН ${t.rate}% + НДС ${t.vat}% от оплаты покупателей` : `НДС ${t.vat}% и налог на прибыль ${t.profitTax}%`,
    };
  }

  // Что внутри строк «Куда уходят деньги»: по артикулам, по кампаниям, по типам расходов магазина
  async function monthBreakdown(c: Ctx, from: string, to: string, basis: Basis) {
    const days = dateRange(from, to);
    const skus = c.products.map((p) => {
      let m = zeroMoney();
      for (const d of days) m = addMoney(m, skuDay(c.raw, c.s, store, p.sku, d, basis, c.umAt(d).get(p.sku)!, c.costAt, c.share(p.sku)));
      const o: Record<string, unknown> = { sku: p.sku, name: p.name, image: p.image };
      for (const [k, v] of Object.entries(m)) o[k] = round(v);
      return o;
    }).filter((x: any) => x.rev || x.ads || x.cost);
    const campaigns = (await host.campaigns?.(from, to, c.skus).catch(() => null)) ?? null;
    // расходы магазина — так же, как в строке: подписки делятся на 30 дней, прочее — фактом
    const shop = new Map<string, number>();
    for (const d of days) for (let i = 0; i < 30; i++) for (const [k, v] of Object.entries(c.raw.shop.get(addDays(d, -i)) ?? {})) {
      const cat = store.feeType(c.s, k).cat;
      if (cat === 'subscription') shop.set(k, (shop.get(k) ?? 0) + v / 30);
      else if (cat === 'shop' && i === 0) shop.set(k, (shop.get(k) ?? 0) + v);
    }
    const charged = new Map<string, number>();
    for (const d of days) for (const [k, v] of Object.entries(c.raw.shop.get(d) ?? {})) charged.set(k, (charged.get(k) ?? 0) + v);
    // «оплата за заказ: все товары» — по кампаниям
    const cpoAll = c.cpoAll.map((x) => ({ id: x.id, title: x.title, amount: round(days.reduce((a, d) => a + (c.raw.cpo.get(d)?.[x.id] ?? 0), 0)) })).filter((x) => Math.abs(x.amount) >= 0.5);
    return {
      cpoAll,
      skus, campaigns: campaigns?.map((x) => ({ ...x, spend: round(x.spend), ordersMoney: round(x.ordersMoney) })) ?? null,
      shop: [...shop].map(([k, v]) => ({ key: k, ...store.feeType(c.s, k), amount: round(v), charged: round(charged.get(k) ?? 0) })).filter((x) => Math.abs(x.amount) >= 0.5).sort((a, b) => b.amount - a.amount),
    };
  }
  function shopFeeList(c: Ctx, from: string, to: string) {
    const by = new Map<string, number>();
    for (const d of dateRange(from, to)) for (const [k, v] of Object.entries(c.raw.shop.get(d) ?? {})) by.set(k, (by.get(k) ?? 0) + v);
    return [...by].map(([k, v]) => ({ key: k, ...store.feeType(c.s, k), amount: round(v) })).sort((a, b) => b.amount - a.amount);
  }

  // ───────── Модель артикула (решение 08.12.2026) ─────────
  // Экономика одной проданной штуки при нормальной работе: комиссия, логистика до покупателя, эквайринг, кросс-докинг (норматив),
  // реклама, налог, себестоимость. Затраты Ozon — по факту товара, если продано ≥ 30 шт за 28 дней (иначе ≥ 30 шт за 90 дней),
  // иначе по тарифам Ozon для его схемы. Невыкупы, возвраты после покупки, размещение, утилизация, упаковка — НЕ в модели, а фактом рядом.
  type UM = ReturnType<typeof unitModels> extends Map<string, infer V> ? V : never;
  const MODEL_MIN_UNITS = 30;
  function skuModel(pr: PriceInfo | undefined, u28: UM, u90: UM, nb: NbSku | undefined, xdock: number) {
    const fboN = nb ? nb.fbo.d + nb.fbo.c : 0, fbsN = nb ? nb.fbs.d + nb.fbs.c : 0;
    const s = fboN + fbsN > 0 ? fboN / (fboN + fbsN) : 1;
    const tariff = pr ? {
      commRate: s * pr.commFbo + (1 - s) * pr.commFbs,
      logi: s * (pr.lastMile + (pr.flowMin + pr.flowMax) / 2) + (1 - s) * (pr.fbsLastMile + (pr.fbsFlowMin + pr.fbsFlowMax) / 2 + pr.fbsFirstMile),
      ret: s * pr.returnFlow + (1 - s) * (pr.fbsFlowMin + pr.fbsFlowMax) / 2, // обратная логистика: FBO — тариф возврата, FBS — средняя магистраль
      acqRate: pr.sellerPrice > 0 && pr.acquiring > 0 ? pr.acquiring / pr.sellerPrice : 0.01,
      // составляющие — для подсказок «как считается»
      parts: { commFbo: pr.commFbo, commFbs: pr.commFbs, lastMile: pr.lastMile, flowMin: pr.flowMin, flowMax: pr.flowMax, fboRet: pr.returnFlow, fbsLast: pr.fbsLastMile, fbsMin: pr.fbsFlowMin, fbsMax: pr.fbsFlowMax, fbsFirst: pr.fbsFirstMile },
    } : null;
    const f28 = u28.hasAcc && u28.units >= MODEL_MIN_UNITS, f90 = !f28 && u90.hasAcc && u90.units >= MODEL_MIN_UNITS;
    const U = f28 ? u28 : f90 ? u90 : null;
    const src: 'f28' | 'f90' | 'tFBO' | 'tFBS' = f28 ? 'f28' : f90 ? 'f90' : s >= 0.5 ? 'tFBO' : 'tFBS';
    const buyerRate = u28.hasAcc ? u28.buyerRate : u90.hasAcc ? u90.buyerRate : 1;
    const base = U ?? (tariff ? null : u28); // нет тарифа — прежние средние
    const mu: UnitModel = base
      ? { commRate: base.commRate, logi: Math.max(0, base.logi - (base.nbLogi ?? 0)), ret: 0, fees: 0, acqRate: base.acqRate, shopRate: 0, cost: u28.cost, buyout: 1, buyerRate: base.buyerRate, xdock }
      : { commRate: tariff!.commRate, logi: tariff!.logi, ret: 0, fees: 0, acqRate: tariff!.acqRate, shopRate: 0, cost: u28.cost, buyout: 1, buyerRate, xdock };
    // логистика невыкупов на 1 проданную: факт (28 или 90 дней), иначе тариф × доля отказов после отгрузки
    const after = nb && nb.delivered > 0 ? nb.afterShip / nb.delivered : 0;
    const nbLogiF = U ? U.nbLogi : u90.hasAcc ? u90.nbLogi : null;
    const nbLogi = nbLogiF ?? (tariff ? after * (tariff.logi + tariff.ret) : 0);
    const fact90 = u90.hasAcc && u90.units > 0 ? { qty: u90.units, avgPrice: u90.accRev / u90.units, commRate: u90.commRate, logi: Math.max(0, u90.logi - (u90.nbLogi ?? 0)), acqRate: u90.acqRate } : null;
    return {
      mu, src, s, units28: u28.hasAcc ? u28.units : 0, units90: u90.hasAcc ? u90.units : 0, tariff, fact90,
      nb: nb && nb.delivered + nb.cancelled > 0 ? { ...nb, nbLogi: round(nbLogi, 2), perAfter: after > 0 ? round(nbLogi / after, 2) : 0, logiSrc: nbLogiF != null ? 'факт' : 'тариф' } : null,
    };
  }

  // ───────── Таблица артикулов: всё на 1 шт ─────────
  async function skus(q: { window: number; scheme: Scheme; from?: string; to?: string }) {
    const to = q.to ?? todayMsk(), from = q.from ?? addDays(to, -(q.window - 1));
    const from90 = addDays(to, -89);
    const c = await context([from, from90].sort()[0], to, q.scheme); // 90 дней — для модели по факту и расходов вне модели
    const um = unitModels(c.raw, c.s, c.skus, from, to, c.prices, c.offers, c.costAt); // окно таблицы
    const um90 = unitModels(c.raw, c.s, c.skus, from90, to, c.prices, c.offers, c.costAt, c.xd.by, c.nb);
    // вне модели за 90 дней: возвраты после покупки (выручка − возвращённая комиссия) и сборы по товару (размещение, утилизация, упаковка…)
    const outOf = (sku: string) => {
      let returns = 0; const items = new Map<string, number>();
      for (const d of dateRange(from90, to)) {
        const a = c.raw.accBy.get(`${sku}|${d}`); if (!a) continue;
        returns += -((a.parts['ret:buyer'] ?? 0) + (a.parts['ret:bonus'] ?? 0) + (a.parts['ret:coinvest'] ?? 0)) - (a.parts['ret:commission'] ?? 0);
        for (const [k, v] of Object.entries(a.items)) if (store.feeType(c.s, k).cat === 'fees') items.set(k, (items.get(k) ?? 0) - v);
      }
      return { returns, items };
    };
    // реклама — как в карточке и «Заказах»: ставка товара за окно (клики ÷ выручка всех заказов + оплата за заказ), на проданную штуку ÷ выкуп
    const ar = await adRates(c.skus, from, to, q.window);
    const rows = c.products.map((p) => {
      const w = um.get(p.sku)!; const u = { ...c.um.get(p.sku)!, site: w.site, orders: w.orders, adOrders: w.adOrders, adsClick: w.adsClick, ordRev: w.ordRev, ads: w.ads, units: w.units };
      const pr = p.offerId ? c.prices.get(p.offerId) : undefined;
      const plan = c.s.skus[p.sku] ?? {};
      const adsPlan = plan.adsPlan ?? c.s.defaults.adsPlan, target = plan.target ?? c.s.margin.target;
      const price = pr?.sellerPrice || (u.orders ? u.ordRev / u.orders : 0);
      const rt = ar.rate(p.sku, to, q.window), rx = ar.sum(p.sku, to, rt.w);
      let cpo = 0; for (let i = 0; i < rt.w; i++) cpo += c.raw.adoBy.get(`${p.sku}|${addDays(to, -i)}`) ?? 0;
      const drr = rt.t + (rx.r > 0 ? cpo / rx.r : 0);
      const days = dateRange(from, to).length;
      const tax = taxFor(c.s.tax, to);
      const uA = u; // невыкупы — отдельной строкой (nbK, nbLogi), реклама — цена × ДРР
      const noCost = c.costAt(p.sku, to) == null;
      const fact = price ? unitAt(uA, price, drr, tax, c.s.margin) : null, planR = price ? unitAt(uA, price, adsPlan, tax, c.s.margin) : null;
      // органическая продажа — без рекламы; рекламная — весь расход окна на рекламный заказ
      const adPerOrder = u.adOrders > 0 ? u.adsClick / u.adOrders : null;
      const cpoPerUnit = u.orders > 0 ? (u.ads - u.adsClick) / u.orders : 0; // оплата за заказ на 1 заказ — пока не делится между органикой и рекламой
      const org = price ? unitAt(u, price, 0, tax, c.s.margin) : null;
      const adSale = price && adPerOrder != null ? unitAt(u, price, adPerOrder / price, tax, c.s.margin) : null;
      const r = fact;
      const md = skuModel(pr, c.um.get(p.sku)!, um90.get(p.sku)!, c.nb.get(p.sku), c.xd.on ? c.xd.by.get(p.sku)?.perUnit ?? 0 : 0);
      const o = outOf(p.sku), q90 = md.units90;
      const out = q90 > 0 ? { qty: q90, returns: round(o.returns / q90, 2), items: [...o.items].filter(([, v]) => Math.abs(v) >= 0.5).map(([k, v]) => ({ key: k, label: store.feeType(c.s, k).label.replace(/\s*\(тип \d+\)$/, ''), amount: round(v / q90, 2) })) } : null;
      return {
        model: { ...md, mu: { ...md.mu, cost: c.costAt(p.sku, to) ?? 0 } }, out, noCost,
        sku: p.sku, offerId: p.offerId, name: p.name, image: p.image, cost: c.costAt(p.sku, to), costSource: c.costSource(p.sku), netOzon: pr?.netPrice ?? null,
        price, site: u.site, limit: pr?.minPrice ?? null, adsPlan, target, drr, buyout: u.bo, hasAcc: u.hasAcc, nb: c.nb.get(p.sku) ?? null, xd: c.xd.on ? c.xd.by.get(p.sku) ?? null : null,
        perDay: u.orders / days, units: u.units, orgShare: u.orders > 0 ? 1 - u.adOrders / u.orders : null, adOrdersDay: u.adOrders / days,
        unit: r && {
          comm: round(r.comm), commRate: u.commRate, logi: round(r.logi), acq: round(r.acq, 2), fees: round(r.fees), ret: round(r.ret, 2), shop: round(r.shop, 2), xdock: round(r.xdock, 1),
          adsPlan: round(planR!.ads), adsFact: round(fact!.ads), nbPlan: round(planR!.nb), nbFact: round(fact!.nb), tax: round(r.tax), payout: round(r.payout),
          all: round(r.comm + r.logi + r.acq + r.fees + r.ret + r.xdock + r.shop + r.ads + r.nb + r.tax + r.cost),
          profitFact: noCost ? null : round(fact!.profit), profitPlan: noCost ? null : round(planR!.profit), marginFact: noCost ? null : fact!.margin, marginPlan: noCost ? null : planR!.margin,
          roi: u.cost && !noCost ? fact!.profit / u.cost : null,
          profitOrg: noCost ? null : round(org!.profit), marginOrg: noCost ? null : org!.margin, profitAd: adSale && !noCost ? round(adSale.profit) : null, marginAd: noCost ? null : adSale?.margin ?? null, adPerOrder: adPerOrder != null ? round(adPerOrder) : null, cpoPerUnit: round(cpoPerUnit),
          minPrice: noCost ? null : minPrice(uA, adsPlan, target, tax, c.s.margin), breakEven: noCost ? null : minPrice(uA, adsPlan, 0, tax, c.s.margin), maxDrr: noCost ? null : maxAds(uA, price, target, tax, c.s.margin),
        },
        dayProfit: fact && !noCost ? round(fact.profit * (u.orders / days) * u.bo) : null,
      };
    }).sort((a, b) => b.perDay * b.price - a.perDay * a.price);
    return { from, to, rows, xdockOn: c.xd.on, tax: taxFor(c.s.tax, to), margin: c.s.margin, sync: sync.status() };
  }

  // ───────── Карточка артикула ─────────
  async function card(sku: string, q: { from: string; to: string; basis: Basis; win?: number }) {
    const win = q.win ?? ADS_DEF.win;
    const c = await context([q.from, addDays(q.to, -59)].sort()[0], q.to, 'all'); // с запасом под недельный график (60 дней)
    // реклама за клики — по ставке товара за окно (как во вкладке «Заказы»): клики дня = выручка заказов дня × ставка кликов
    const wkFrom = addDays(q.to, -59);
    const ar = await adRates(c.skus, [q.from, wkFrom].sort()[0], q.to, win);
    const clickOf = (d: string) => ar.dayRev(sku, d) * ar.rate(sku, d).t;
    const byRate = (b: Bucket) => withClicks(c, b, b.dates.reduce((a, d) => a + clickOf(d), 0));
    const p = c.products.find((x) => x.sku === sku);
    if (!p) throw new Error(`Товар ${sku} не найден`);
    const pr = p.offerId ? c.prices.get(p.offerId) ?? null : null;
    const u = c.um.get(sku)!;
    const plan = c.s.skus[sku] ?? {};
    const adsPlan = plan.adsPlan ?? c.s.defaults.adsPlan, target = plan.target ?? c.s.margin.target;
    const days = dateRange(q.from, q.to);
    const series = bucketize(c, days, q.basis, 'day', [sku], false).map(byRate).map((b) => {
      const f = c.raw.funBy.get(`${sku}|${b.key}`);
      const ac = c.raw.accBy.get(`${sku}|${b.key}`);
      return { ...pack(b), price: f && f.orders ? round(f.revenue / f.orders) : null, site: ac && ac.qty > 0 && ac.buyer > 0 ? round(ac.buyer / ac.qty) : null, spendClick: round(b.adsClick), spendCpo: round(b.adsOrder) };
    });
    const weeks = bucketize(c, dateRange(wkFrom, q.to), q.basis, 'week', [sku], false).map(byRate).map(pack);
    // эластичность по 90 дням (из базы хозяина)
    const hist = await host.funnel([sku], addDays(q.to, -89), q.to);
    const e = elasticity(hist.map((x) => ({ price: x.orders ? x.revenue / x.orders : 0, orders: x.orders })));
    const last14 = hist.filter((x) => x.date > addDays(q.to, -14));
    const perDay = last14.reduce((t, x) => t + x.orders, 0) / Math.max(1, last14.length);
    const tax = taxFor(c.s.tax, q.to);
    const price = pr?.sellerPrice || (u.orders ? u.ordRev / u.orders : 0);
    // ставка рекламы товара на последний день периода: (клики + оплата за заказ) ÷ выручка всех заказов за окно
    const adsAt = (wn: number) => {
      const r = ar.rate(sku, q.to, wn); const x = ar.sum(sku, q.to, r.w);
      let cpo = 0; for (let i = 0; i < r.w; i++) cpo += c.raw.adoBy.get(`${sku}|${addDays(q.to, -i)}`) ?? 0;
      const cpoRate = x.r > 0 ? cpo / x.r : 0;
      return { w: r.w, how: r.how, orders: x.o, rev: round(x.r), click: round(x.sp), cpo: round(cpo), adRev: round(x.ar), clickRate: r.t, cpoRate, rate: r.t + cpoRate, drrRk: x.ar > 0 ? x.sp / x.ar : null, adShare: x.r > 0 ? x.ar / x.r : null };
    };
    const now = adsAt(win);
    const drr = now.rate;
    const uA = u; // невыкупы — отдельной строкой (nbK, nbLogi)
    let pSpend = 0, pAlloc = 0; for (const d of days) { pSpend += c.raw.funBy.get(`${sku}|${d}`)?.spendClick ?? 0; pAlloc += clickOf(d); }
    const ads = { win, to: q.to, ...now, buyout: u.bo, byWin: Object.fromEntries([7, 14, 30].map((w) => [w, adsAt(w)])), period: { spend: round(pSpend), alloc: round(pAlloc) } };
    const charts = await host.charts?.(sku, q.from, q.to).catch(() => null) ?? null;
    const actions = await catalog.actionsOf(sku).catch(() => []);
    return {
      product: p, price: pr, actions,
      nb: c.nb.get(sku) ?? null,
      xdock: { on: c.xd.on, mode: c.s.xdock.mode, hasFact: c.xd.hasFact, ...(c.xd.by.get(sku) ?? {}) },
      model: { ...u, cost: c.costAt(sku, q.to), costSource: c.costSource(sku), site7: (() => { let b = 0, n = 0; for (const d of dateRange(addDays(q.to, -6), q.to)) { const a = c.raw.accBy.get(`${sku}|${d}`); if (a) { b += a.buyer; n += a.qty; } } return n > 0 && b > 0 ? b / n : null; })() },
      plan: { adsPlan, target, drr, perDay, elasticity: e, elasticityDefault: c.s.defaults.elasticity, sellPrice: price },
      tax, margin: c.s.margin,
      costHistory: (c.costs.history.get(sku) ?? []).slice().reverse(),
      head: { fact: price ? unitAt(uA, price, drr, tax, c.s.margin) : null, minPrice: minPrice(uA, adsPlan, target, tax, c.s.margin) },
      ads,
      series, weeks,
      charts: charts && { local: charts.series.map((x) => ({ date: x.date, local: x.local })), clusters: charts.clusters, shippedFrom: charts.shippedFrom },
      journal: (await host.journal?.(sku, addDays(q.from, -1), q.to).catch(() => [])) ?? [],
      sync: sync.status(),
    };
  }

  // ───────── Лента заказов: прибыль каждого отправления и почему ─────────
  // Начисления — по номеру отправления (продажа, логистика, штрафы) и заказа (эквайринг). «Оплата за заказ» — точно по заказу.
  // Клики Ozon по заказам не раскладывает: расход кампании за день по товару делится на все заказы товара этого дня (оценка).
  type OLine = { col: OCol; label: string; v: number; note?: string };
  type OCol = 'rev' | 'ret' | 'comm' | 'logi' | 'rlogi' | 'partner' | 'fine' | 'ads' | 'tax' | 'cost';
  const OCOLS: OCol[] = ['rev', 'ret', 'comm', 'logi', 'rlogi', 'partner', 'fine', 'ads', 'tax', 'cost'];
  // акции продавца — без системных скидок Ozon
  const isSellerAction = (a: string) => !/^Системная|за сч[её]т Озон|за сч[её]т Ozon|Округление|Товарная скидка на доставку|Сквозная/i.test(a);
  const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

  // Реклама за клики в заказах. Ozon не говорит, какой заказ пришёл с клика, поэтому заказ получает долю по ставке товара:
  // ставка = расход по РК товара за окно до даты заказа ÷ выручка ВСЕХ заказов товара (реклама + органика) за те же дни.
  // Мало заказов в окне (< 5) — окно 30 дней; и там мало — ставка магазина. win — 7 / 14 / 30, clicks=false — клики не в заказах.
  type AdsOpt = { win: number; clicks: boolean };
  const ADS_DEF: AdsOpt = { win: 14, clicks: true };
  type Rate = { t: number; sp: number; r: number; o: number; w: number; how: 'sku' | 'wide' | 'shop' | 'none' };
  async function adRates(skus: string[], from: string, to: string, win: number) {
    const fw = await host.funnel(skus, addDays(from, -29), to);
    const by = new Map<string, { o: number; r: number; sp: number; ar: number }>(); const shop = new Map<string, { r: number; sp: number }>();
    for (const f of fw) {
      by.set(`${f.sku}|${f.date}`, { o: f.orders, r: f.revenue, sp: f.spendClick, ar: f.adRevenue ?? 0 });
      const x = shop.get(f.date) ?? { r: 0, sp: 0 }; x.r += f.revenue; x.sp += f.spendClick; shop.set(f.date, x);
    }
    const sum = (sku: string, d: string, n: number) => { const t = { o: 0, r: 0, sp: 0, ar: 0 }; for (let i = 0; i < n; i++) { const x = by.get(`${sku}|${addDays(d, -i)}`); if (x) { t.o += x.o; t.r += x.r; t.sp += x.sp; t.ar += x.ar; } } return t; };
    const cache = new Map<string, Rate>();
    const rate = (sku: string, d: string, wn = win): Rate => {
      const k = `${sku}|${d}|${wn}`; const hit = cache.get(k); if (hit) return hit;
      let w = wn, x = sum(sku, d, w), how: Rate['how'] = 'sku';
      if (x.o < 5 && w < 30) { w = 30; x = sum(sku, d, w); how = 'wide'; }
      let v: Rate;
      if (x.o >= 5 && x.r > 0) v = { t: x.sp / x.r, sp: x.sp, r: x.r, o: x.o, w, how };
      else if (x.sp < 0.5) v = { t: 0, sp: 0, r: x.r, o: x.o, w, how: 'none' };
      else { let r = 0, sp = 0; for (let i = 0; i < wn; i++) { const y = shop.get(addDays(d, -i)); if (y) { r += y.r; sp += y.sp; } } v = { t: r ? sp / r : 0, sp, r, o: x.o, w: wn, how: 'shop' }; }
      cache.set(k, v); return v;
    };
    // расход за клики за период — для сверки с отнесённым на заказы
    let spend = 0; for (const f of fw) if (f.date >= from && f.date <= to) spend += f.spendClick;
    // выручка всех заказов товара за день и суммы за окно — для карточки
    const dayRev = (sku: string, d: string) => by.get(`${sku}|${d}`)?.r ?? 0;
    return { rate, spend, dayRev, sum };
  }

  async function ordersData(from: string, to: string, only?: string, ao: AdsOpt = ADS_DEF) {
    const db = host.prisma;
    const c = await context(from, to, 'all');
    const ar = await adRates(c.skus, from, to, ao.win);
    if (!(await db.ueSyncDay.count({ where: { kind: 'orders', date: { gte: dt(from), lte: dt(to) } } }))) await sync.syncOrders(from, to).catch((e) => console.warn('[analytics] orders', (e as Error).message));
    const ord = await db.ueOrder.findMany({ where: only ? { posting: only } : { day: { gte: dt(from), lte: dt(to) } } });
    const units = [...new Set(ord.flatMap((o) => [o.posting, o.orderNo]))];
    const lines = (await Promise.all(chunk(units, 5000).map((u) => db.ueAccLine.findMany({ where: { unit: { in: u } } })))).flat();
    const orderNos = [...new Set(ord.map((o) => o.orderNo))];
    const cpo = (await Promise.all(chunk(orderNos, 5000).map((u) => db.ueCpoOrder.findMany({ where: { orderNo: { in: u } } })))).flat();
    const byUnit = new Map<string, typeof lines>(); for (const l of lines) { const a = byUnit.get(l.unit) ?? []; a.push(l); byUnit.set(l.unit, a); }
    const cpoBy = new Map(cpo.map((x) => [`${x.orderNo}|${x.sku}`, x]));
    // заказы товара за день (без отменённых) — на них делится расход на клики
    // для одного отправления: заказы за 30 дней до него — для опорной цены и числа заказов дня
    const all = only ? await db.ueOrder.findMany({ where: { day: { gte: dt(addDays(from, -30)), lte: dt(to) } } }) : ord;
    const cnt = new Map<string, number>(); for (const o of all) if (o.status !== 'cancelled') { const k = `${o.sku}|${ymd(o.day)}`; cnt.set(k, (cnt.get(k) ?? 0) + 1); }
    const fun = new Map(c.raw.funnel.map((f) => [`${f.sku}|${f.date}`, f]));
    const names = new Map(c.products.map((p) => [p.sku, p]));
    const t = taxFor(c.s.tax, to);
    const name = (key: string) => store.feeType(c.s, key).label.replace(/\s*\(тип \d+\)$/, '');
    const code = (key: string) => store.feeType(c.s, key).code ?? '';
    const isPartner = (key: string) => /партн/i.test(name(key)) || /Agent|Reinvoice|PickUpPoint|Partner/.test(code(key)) || key.endsWith(':29');
    const isReturn = (key: string) => /ReturnFlow|Backward|PartialReturn|PreparingToReturn|ReturnStorage/.test(code(key));
    // опорная цена товара — медиана цен без акций продавца: от неё считается скидка в акции
    const refPrice = new Map<string, number>();
    for (const sku of new Set(all.map((o) => o.sku))) {
      const ps = all.filter((o) => o.sku === sku && !(o.actions as string[]).some(isSellerAction)).map((o) => o.price).sort((a, b) => a - b);
      if (ps.length) refPrice.set(sku, ps[Math.floor(ps.length / 2)]);
    }
    const built = [];
    for (const o of ord) {
      const L: OLine[] = []; const add = (col: OCol, label: string, v: number, note?: string) => { if (Math.abs(v) >= 0.005) L.push({ col, label, v: round(v, 2), note }); };
      const own = (byUnit.get(o.posting) ?? []).filter((l) => l.sku === o.sku || l.sku === '');
      const ofOrder = (byUnit.get(o.orderNo) ?? []).filter((l) => l.sku === o.sku);
      const F: Record<string, number> = {}; let qtySold = 0, qtyRet = 0;
      for (const l of own) { F[l.field] = (F[l.field] ?? 0) + l.amount; if (l.field === 'seller') qtySold += l.qty; if (l.field === 'ret:seller') qtyRet += l.qty; }
      const g = (f: string) => F[f] ?? 0;
      const hasSale = Math.abs(g('seller')) > 0.5, hasRet = Math.abs(g('ret:seller')) > 0.5;
      const hasSvc = own.some((l) => l.field.startsWith('svc:'));
      // без продажи, но с логистикой: невыкуп (у FBO приходит отменой) или отмена после отгрузки — по причине отмены
      const byBuyer = /покупател|клиент|customer|client|не забрал|невыкуп|not.?picked/i.test(o.cancel ?? '');
      const outcome = hasSale && hasRet ? 'return' : hasSale ? 'done' : hasSvc ? (o.status === 'cancelled' && o.cancel && !byBuyer ? 'cancel' : 'nopick') : o.status === 'cancelled' ? 'cancel' : 'wait';
      if (outcome === 'cancel' && !own.length && !ofOrder.length) continue; // отмена без начислений — не заказ
      const u = c.um.get(o.sku);
      const est = outcome === 'wait';
      if (est) {
        // начислений ещё нет — прогноз по начислениям товара за 28 дней
        // как в Сводке «по заказам»: ожидаемые штуки = заказ × выкуп товара; логистика и потери на невыкупах/возвратах — средние на выкупленную штуку за 28 дней
        const bo = u?.buyout ?? 1, eq = o.qty * bo, rev = o.price * eq;
        add('rev', bo < 1 ? `Цена × выкуп ${Math.round(bo * 100)}% (прогноз)` : 'Цена продажи (прогноз)', rev, 'начислений ещё нет');
        if (u) {
          add('comm', `Комиссия ≈ ${Math.round(u.commRate * 100)}%`, -rev * u.commRate); add('logi', 'Логистика (средняя по товару)', -u.logi * eq);
          if (u.ret) add('rlogi', 'Невыкупы и возвраты (средние)', -u.ret * eq);
          add('partner', 'Эквайринг (оценка)', -rev * u.acqRate); if (u.fees) add('partner', 'Сборы по товару (средние)', -u.fees * eq);
        }
      } else {
        const sales = g('buyer') + g('bonus') + g('coinvest');
        add('rev', 'Сумма реализации', g('buyer'), 'оплатил покупатель'); add('rev', 'Баллы за скидки', g('bonus'), 'доплата Ozon'); add('rev', 'Программы партнёров', g('coinvest'));
        add('rev', 'Прочее (разница с ценой продавца)', g('seller') - sales);
        const rsales = g('ret:buyer') + g('ret:bonus') + g('ret:coinvest');
        add('ret', 'Возврат суммы реализации', g('ret:buyer')); add('ret', 'Баллы за скидки', g('ret:bonus')); add('ret', 'Программы партнёров', g('ret:coinvest'));
        add('ret', 'Прочее', g('ret:seller') - rsales);
        add('comm', 'Вознаграждение за продажу', g('commission')); add('comm', 'Возврат вознаграждения', g('ret:commission'));
        add('comm', 'Компенсация скидки и прочее', (g('sale') + g('bonusExtra') - g('seller')) + (g('ret:sale') + g('ret:bonusExtra') - g('ret:seller')));
        for (const [f, v] of Object.entries(F)) {
          if (f.startsWith('svc:')) add(isPartner(f) ? 'partner' : isReturn(f) ? 'rlogi' : 'logi', name(f), v);
          else if (f.startsWith('shop:')) add('fine', name(f), v);
        }
        for (const l of ofOrder) if (l.field.startsWith('item:')) { const cat = store.feeType(c.s, l.field).cat; if (cat !== 'ignore') add(cat === 'acq' || isPartner(l.field) ? 'partner' : 'fine', name(l.field), l.amount); }
      }
      // реклама
      const cp = cpoBy.get(`${o.orderNo}|${o.sku}`);
      if (cp) add('ads', 'Оплата за заказ', -cp.amount, 'точно по заказу');
      const day = ymd(o.day); const f = fun.get(`${o.sku}|${day}`); const n = cnt.get(`${o.sku}|${day}`) ?? 0;
      // клики — по ставке товара за окно; отмены и невыкупы тоже получают долю: клики за них оплачены
      const rt = ar.rate(o.sku, day); const ck = ao.clicks ? -o.price * o.qty * rt.t : 0;
      if (ck) add('ads', 'Клики — оценка', ck, rt.how === 'shop' ? `${pct1(rt.t)} — ставка магазина за ${rt.w} дн.: у товара мало заказов` : `${rub0(o.price * o.qty)} × ${pct1(rt.t)} — ставка товара за ${rt.w} дн.: расход ${rub0(rt.sp)} ÷ выручка ${rub0(rt.r)}`);
      // налог и себестоимость
      const eq = est ? o.qty * (u?.buyout ?? 1) : 0;
      const base = est ? o.price * eq * (u?.buyerRate ?? 1) : g('buyer') + g('ret:buyer');
      const netQty = est ? eq : qtySold + qtyRet;
      const costU = c.costAt(o.sku, day) ?? 0;
      if (netQty > 0 && costU) add('cost', `Себестоимость ${netQty.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} × ${rub0(costU)}`, -costU * netQty);
      const preTax = L.reduce((a, l) => a + l.v, 0);
      const svcSum = -L.filter((l) => l.col !== 'rev' && l.col !== 'ret' && l.col !== 'cost').reduce((a, l) => a + l.v, 0);
      if (base > 0) add('tax', t.mode === 'usn6' ? `Налог ${t.rate}% от оплаты покупателя ${rub0(base)}` : 'Налог по режиму из настроек', -taxOf(t, base, preTax, svcSum));
      const col = Object.fromEntries(OCOLS.map((k) => [k, round(L.filter((l) => l.col === k).reduce((a, l) => a + l.v, 0), 2)])) as Record<OCol, number>;
      const profit = round(L.reduce((a, l) => a + l.v, 0), 2);
      // причины
      const R: { k: string; t: string; v: number | null }[] = [];
      if (est) R.push({ k: 'wait', t: 'ждёт начислений', v: null });
      if (outcome === 'return') R.push({ k: 'ret', t: 'возврат', v: profit });
      if (outcome === 'nopick') R.push({ k: 'nopick', t: 'невыкуп', v: profit });
      if (outcome === 'cancel') R.push({ k: 'cancel', t: 'отмена', v: profit });
      if (col.fine < -0.5) R.push({ k: 'fine', t: `штраф ${rub0(col.fine)}`, v: col.fine });
      const acts = (o.actions as string[]).filter(isSellerAction);
      const ref = refPrice.get(o.sku);
      if (acts.length && ref && o.price < ref * 0.97 && outcome !== 'nopick' && outcome !== 'cancel') {
        const disc = (ref - o.price) * o.qty; const keep = 1 - (u?.commRate ?? 0.5) - (u?.acqRate ?? 0) - (t.mode === 'usn6' ? t.rate / 100 * (u?.buyerRate ?? 1) : 0);
        const short = (acts[0].match(/[«"“]([^»"”]+)[»"”]/)?.[1] ?? acts[0].replace(/^Акция селлеров\s*/i, '')).replace(/\s*Россия.*$/, '').trim();
        R.push({ k: 'promo', t: `${short.length > 34 ? short.slice(0, 33) + '…' : short} −${Math.round((1 - o.price / ref) * 100)}%`, v: round(-disc * keep, 2) });
      }
      const before = profit - col.ads;
      if (col.ads < -0.5 && before > 0 && -col.ads > before) R.push({ k: 'ads', t: 'реклама > прибыли', v: round(col.ads + before, 2) });
      if (o.clusterFrom && o.clusterTo && o.clusterFrom !== o.clusterTo && outcome !== 'cancel') R.push({ k: 'logi', t: 'дальняя логистика', v: null });
      const p = names.get(o.sku);
      built.push({
        posting: o.posting, orderNo: o.orderNo, sku: o.sku, name: p?.name ?? o.sku, offer: p?.offerId ?? null, image: p?.image ?? null,
        day, at: o.at.toISOString(), scheme: o.scheme, status: o.status, outcome, qty: o.qty, price: o.price, ref: ref ?? null, actions: acts,
        clusterFrom: o.clusterFrom, clusterTo: o.clusterTo, warehouse: o.warehouse, cancel: o.cancel,
        src: { cpo: !!cp, ad: f ? Math.min(f.adOrders, n) : 0, all: n }, col, profit, est, reasons: R, ck,
        L, lines: only ? own.concat(ofOrder).map((l) => ({ date: ymd(l.date), field: l.field, amount: l.amount })) : undefined,
      });
    }
    built.sort((a, b) => (a.at < b.at ? 1 : -1));
    return { c, built, ord, ar };
  }
  const rub0 = (v: number) => `${Math.round(v).toLocaleString('ru-RU')} ₽`;
  const pct1 = (v: number) => `${(v * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`;

  async function orders(q: { from: string; to: string } & Partial<AdsOpt>) {
    const ao: AdsOpt = { win: q.win ?? ADS_DEF.win, clicks: q.clicks ?? ADS_DEF.clicks };
    const { c, built, ar } = await ordersData(q.from, q.to, undefined, ao);
    const db = host.prisma;
    // расходы вне заказов за период (по дате начисления): начисления без товара, не привязанные к отправлениям ленты
    const nonItem = await db.ueAccLine.findMany({ where: { sku: '', date: { gte: dt(q.from), lte: dt(q.to) } } });
    const linked = new Set((await Promise.all(chunk([...new Set(nonItem.map((l) => l.unit))], 5000).map((u) => db.ueOrder.findMany({ where: { posting: { in: u } }, select: { posting: true } })))).flat().map((x) => x.posting));
    const cpoAll = new Set(c.cpoAll.map((x) => x.id));
    const shop = new Map<string, { label: string; amount: number }>();
    const addShop = (key: string, label: string, v: number) => { const x = shop.get(key) ?? { label, amount: 0 }; x.amount += v; shop.set(key, x); };
    for (const l of nonItem) {
      if (linked.has(l.unit)) continue;
      if (l.field === 'shop:41' || !l.field.startsWith('shop:')) continue; // клики — по заказам (оценка); cpo:<кампания> — служебные строки
      if (l.field === 'shop:54' && !cpoAll.has(l.unit)) continue; // оплата за заказ «выбранные товары» — точно по заказам
      const cat = store.feeType(c.s, l.field).cat; if (cat === 'ignore') continue;
      addShop(l.field === 'shop:54' ? 'cpoAll' : l.field, l.field === 'shop:54' ? 'Оплата за заказ — все товары' : store.feeType(c.s, l.field).label.replace(/\s*\(тип \d+\)$/, ''), l.amount);
    }
    // реклама за клики: в заказах — во «вне заказов» только разница (расход периода − отнесено на заказы); не в заказах — весь расход
    const alloc = -built.reduce((a, x) => a + x.ck, 0);
    if (ao.clicks) addShop('clicksTiming', 'Реклама: разница по времени', alloc - ar.spend);
    else addShop('clicks', 'Реклама: оплата за клик', -ar.spend);
    // «как считается»: по товарам и дням заказа — ставка, заказы, выручка, отнесено
    const per = new Map<string, { n: number; rev: number; a: number; days: Map<string, { n: number; rev: number; a: number }> }>();
    if (ao.clicks) for (const x of built) {
      if (!x.ck) continue;
      const p = per.get(x.sku) ?? { n: 0, rev: 0, a: 0, days: new Map() }; per.set(x.sku, p);
      const d = p.days.get(x.day) ?? { n: 0, rev: 0, a: 0 }; p.days.set(x.day, d);
      for (const t of [p, d]) { t.n++; t.rev += x.price * x.qty; t.a -= x.ck; }
    }
    const names = new Map(c.products.map((p) => [p.sku, p.name]));
    const ads = {
      win: ao.win, clicks: ao.clicks, spend: round(ar.spend, 2), alloc: round(alloc, 2),
      skus: [...per].map(([sku, p]) => ({ sku, name: names.get(sku) ?? sku, n: p.n, rev: round(p.rev), alloc: round(p.a),
        days: [...p.days].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, x]) => { const r = ar.rate(sku, d); return { d, n: x.n, rev: round(x.rev), alloc: round(x.a), t: r.t, sp: round(r.sp), r: round(r.r), w: r.w, how: r.how }; }) }))
        .sort((a, b) => b.alloc - a.alloc),
    };
    // компактно: за месяц у большого магазина — десятки тысяч строк; товары — справочником, колонки — массивом
    const skus: Record<string, { name: string; offer: string | null }> = {};
    for (const r of built) skus[r.sku] ??= { name: r.name, offer: r.offer };
    return {
      from: q.from, to: q.to, skus,
      rows: built.map((r) => ({ p: r.posting, o: r.orderNo, s: r.sku, d: r.day, sc: r.scheme, oc: r.outcome, q: r.qty, pr: r.price, rf: r.ref, a: r.actions[0] ?? null,
        c: OCOLS.map((k) => Math.round(r.col[k] * 100) / 100), pf: r.profit, e: r.est ? 1 : 0, src: [r.src.cpo ? 1 : 0, r.src.ad, r.src.all], r: r.reasons })),
      shop: [...shop].map(([key, x]) => ({ key, label: x.label, amount: round(x.amount, 2) })).filter((x) => Math.abs(x.amount) >= 0.5).sort((a, b) => a.amount - b.amount),
      ads,
      sync: sync.status(),
    };
  }

  async function order(posting: string, q: Partial<AdsOpt> = {}) {
    const o = await host.prisma.ueOrder.findFirst({ where: { posting } });
    if (!o) return null;
    const d = ymd(o.day);
    const { built } = await ordersData(d, d, posting, { win: q.win ?? ADS_DEF.win, clicks: q.clicks ?? ADS_DEF.clicks });
    const x = built[0]; if (!x) return null;
    // хронология: день заказа и дни начислений по статьям
    const ev: { date: string; t: string; bad?: boolean }[] = [{ date: x.day, t: `Заказ · ${x.scheme}${x.warehouse ? ` · склад ${x.warehouse}` : ''}` }];
    const byDate = new Map<string, Set<string>>();
    for (const l of x.lines ?? []) { const s = byDate.get(l.date) ?? new Set(); s.add(l.field); byDate.set(l.date, s); }
    for (const [date, fs] of [...byDate].sort()) {
      const has = (p: string) => [...fs].some((f) => f.startsWith(p));
      if (has('seller')) ev.push({ date, t: 'Доставлен · начислена продажа' });
      if (has('ret:')) ev.push({ date, t: 'Возврат: продажа сторнирована', bad: true });
      if (!has('seller') && !has('ret:') && has('svc:')) ev.push({ date, t: 'Начислена логистика', bad: x.outcome !== 'done' });
      if (has('shop:')) ev.push({ date, t: 'Штраф или сбор Ozon', bad: true });
      if (has('item:') && !has('seller')) ev.push({ date, t: 'Эквайринг и сборы' });
    }
    if (x.est) ev.push({ date: '', t: 'Ждём доставку — начислений ещё нет' });
    return { ...x, lines: undefined, events: ev };
  }

  return { summary, skus, card, orders, order };
}
export type Service = ReturnType<typeof createService>;
export { DAY };
