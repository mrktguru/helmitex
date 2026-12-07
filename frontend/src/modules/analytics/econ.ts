// Те же формулы, что на сервере (backend/src/modules/analytics/economics.ts) — для калькулятора и сценариев без запроса.
export type TaxMode = 'usn6' | 'usn15' | 'usnvat' | 'osno';
export interface TaxPeriod { from: string; mode: TaxMode; rate: number; vat: number; profitTax: number }
export interface MarginCfg { mode: 'price' | 'payout' | 'roi'; afterTax: boolean; target: number }
// buyerRate — оплачено покупателем ÷ цена продажи: налог берётся с оплаты покупателя, баллы за скидки в базу не входят
// adsBo — выкуп для рекламы: реклама на проданную штуку = цена × ДРР ÷ выкуп (как на сервере)
// xdock — кросс-докинг на 1 шт (оценка: литраж × тариф), ₽; shopRate — с 07.12.2026 всегда 0 (расходы магазина только в Сводке)
export interface UnitModel { commRate: number; logi: number; ret: number; fees: number; acqRate: number; shopRate: number; cost: number; buyout: number; buyerRate?: number; adsBo?: number; xdock?: number; nbK?: number; nbLogi?: number; bo?: number }

export function taxOf(t: TaxPeriod, base: number, pre: number, services: number): number {
  const rev = base;
  if (rev <= 0 && pre <= 0) return 0;
  switch (t.mode) {
    case 'usn6': return rev * t.rate / 100;
    case 'usn15': return Math.max(pre * t.rate / 100, rev * 0.01);
    case 'usnvat': { const vat = rev * t.vat / (100 + t.vat); return vat + (rev - vat) * t.rate / 100; }
    case 'osno': { const k = t.vat / (100 + t.vat); const vat = (rev - services) * k; return vat + Math.max(pre - vat, 0) * t.profitTax / 100; }
  }
}
export interface Unit { price: number; comm: number; logi: number; acq: number; fees: number; ret: number; xdock: number; shop: number; ads: number; nb: number; cost: number; payout: number; tax: number; pre: number; net: number; profit: number; margin: number | null }
export function unitAt(u: UnitModel, price: number, ads: number, t: TaxPeriod, mc: MarginCfg): Unit {
  const comm = price * u.commRate, acq = price * u.acqRate, shop = price * u.shopRate, adsR = price * ads / (u.adsBo || 1);
  const xdock = u.xdock ?? 0;
  // невыкупы (как на сервере): реклама за невыкупленные заказы (nbK на проданную шт) + их логистика туда-обратно (вынута из логистики)
  const logi = u.logi - (u.nbLogi ?? 0), nb = price * ads * (u.nbK ?? 0) + (u.nbLogi ?? 0);
  const payout = price - comm - logi - acq - u.fees - u.ret - xdock;
  const pre = payout - shop - u.cost - adsR - nb;
  const tax = taxOf(t, price * (u.buyerRate ?? 1), pre, comm + logi + acq + u.fees + u.ret + xdock + adsR + nb + shop);
  const net = pre - tax, profit = mc.afterTax ? net : pre;
  const base = mc.mode === 'price' ? price : mc.mode === 'payout' ? payout : u.cost;
  return { price, comm, logi, acq, fees: u.fees, ret: u.ret, xdock, shop, ads: adsR, nb, cost: u.cost, payout, tax, pre, net, profit, margin: base > 0 ? profit / base : null };
}
export function minPrice(u: UnitModel, ads: number, target: number, t: TaxPeriod, mc: MarginCfg): number | null {
  const ok = (p: number) => (unitAt(u, p, ads, t, mc).margin ?? -1) >= target / 100;
  let hi = Math.max(100, u.cost * 3);
  while (!ok(hi)) { hi *= 2; if (hi > 1e6) return null; }
  let lo = 1;
  while (hi - lo > 1) { const m = Math.floor((lo + hi) / 2); if (ok(m)) hi = m; else lo = m; }
  return hi;
}
/** Максимальная доля рекламы в цене, при которой маржа ≥ target % (null — недостижимо и без рекламы) */
export function maxAds(u: UnitModel, price: number, target: number, t: TaxPeriod, mc: MarginCfg): number | null {
  const ok = (a: number) => (unitAt(u, price, a, t, mc).margin ?? -1) >= target / 100;
  if (!ok(0)) return null;
  if (ok(1)) return 1;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
  return lo;
}
