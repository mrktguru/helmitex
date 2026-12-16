// Формулы юнит-экономики. Чистые функции — без базы и сети.

export type TaxMode = 'usn6' | 'usn15' | 'usnvat' | 'osno';
export interface TaxPeriod { from: string; mode: TaxMode; rate: number; vat: number; profitTax: number }
export type MarginMode = 'price' | 'payout' | 'roi';
export interface MarginCfg { mode: MarginMode; afterTax: boolean; target: number }

export const DEFAULT_TAX: TaxPeriod[] = [{ from: '2020-01-01', mode: 'usn6', rate: 6, vat: 0, profitTax: 25 }];
// Маржа по умолчанию (решение 03.12.2026): чистая прибыль после всех расходов и налога ÷ себестоимость.
// Себестоимость 100 ₽, после всех расходов Ozon, рекламы и налога остаётся 130 ₽ → маржа 30%.
export const DEFAULT_MARGIN: MarginCfg = { mode: 'roi', afterTax: true, target: 30 };

export function taxFor(periods: TaxPeriod[], date: string): TaxPeriod {
  const p = [...periods].sort((a, b) => a.from.localeCompare(b.from)).filter((x) => x.from <= date).pop();
  return p ?? periods[0] ?? DEFAULT_TAX[0];
}

/** Налог. base — налоговая база: сколько заплатил покупатель (sale_price), БЕЗ баллов за скидки и прочих доплат Ozon
 *  (решение 03.12.2026 для всего сервиса). pre — прибыль до налога, services — услуги Ozon и реклама (с НДС, к вычету на ОСНО) */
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

/** Деньги одной корзины (день, неделя, период, артикул) — все суммы положительные, ₽ */
export interface Money {
  units: number; rev: number; // выкуплено шт, выручка по цене продажи
  comm: number; logi: number; acq: number; fees: number; ret: number; // Ozon
  ads: number; adsClick: number; adsOrder: number; // реклама (ads — всего, включая adsAll)
  adsAll: number; // оплата за заказ кампаний «все товары» — без разбивки по товарам, только на уровне магазина
  shop: number; // подписки и прочие расходы магазина — только на уровне магазина (фактом), в юнит-экономику не входят
  xdock: number; // кросс-докинг по товарам — оценка (литраж × тариф); на уровне магазина вместо неё факт в shop
  nb: number; // невыкупы на проданные шт: реклама за невыкупленные заказы + логистика туда-обратно (только юнит-экономика)
  cost: number; // себестоимость
  bonus: number; // компенсация скидки Ozon, ожидается отдельно (уже учтена в payout)
  taxBase: number; // налоговая база: оплачено покупателем, ₽ (меньше rev на баллы за скидки)
}
export const zeroMoney = (): Money => ({ units: 0, rev: 0, comm: 0, logi: 0, acq: 0, fees: 0, ret: 0, ads: 0, adsClick: 0, adsOrder: 0, adsAll: 0, shop: 0, xdock: 0, nb: 0, cost: 0, bonus: 0, taxBase: 0 });
export function addMoney(a: Money, b: Money, k = 1): Money {
  const o = { ...a };
  for (const key of Object.keys(o) as (keyof Money)[]) o[key] += b[key] * k;
  return o;
}

export interface Result extends Money {
  payout: number; // к выплате от Ozon = выручка − комиссия − логистика − эквайринг − сборы − возвраты − кросс-докинг
  gross: number; // прибыль до рекламы и налога
  pre: number; // прибыль до налога
  tax: number; net: number; // налог, чистая прибыль
  profit: number; // прибыль по настройке (до/после налога)
  margin: number | null; perUnit: number | null;
}
export function finish(m: Money, tax: TaxPeriod, mc: MarginCfg): Result {
  const payout = m.rev - m.comm - m.logi - m.acq - m.fees - m.ret - m.xdock;
  const gross = payout - m.shop - m.cost;
  const pre = gross - m.ads - m.nb;
  const t = taxOf(tax, m.taxBase, pre, m.comm + m.logi + m.acq + m.fees + m.ret + m.xdock + m.ads + m.nb + m.shop);
  const net = pre - t;
  const profit = mc.afterTax ? net : pre;
  const base = mc.mode === 'price' ? m.rev : mc.mode === 'payout' ? payout : m.cost;
  return { ...m, payout, gross, pre, tax: t, net, profit, margin: base > 0 ? profit / base : null, perUnit: m.units > 0 ? profit / m.units : null };
}

/** Структура затрат на 1 шт — для калькулятора, мин. цены и сценариев */
export interface UnitModel {
  commRate: number; // комиссия, доля цены продажи
  logi: number; ret: number; fees: number; // ₽ на шт
  acqRate: number; // эквайринг, доля цены продажи
  shopRate: number; // подписки и прочее, доля выручки — с 07.12.2026 всегда 0: расходы магазина только в Сводке
  xdock?: number; // кросс-докинг на 1 шт (оценка), ₽
  cost: number; buyout: number;
  buyerRate: number; // оплачено покупателем ÷ цена продажи — доля цены, с которой берётся налог
  adsBo?: number; // устарело (до 08.12.2026: реклама ÷ выкуп); теперь невыкупы — отдельной строкой через nbK/nbLogi
  // Невыкупы (решение 08.12.2026): выкуп b — по исходам заказов за 90 дней; на 1 проданную шт:
  //   nbK = (1 − b) ÷ b — сколько невыкупленных заказов приходится на одну проданную (за каждый оплачена реклама: цена × ДРР);
  //   nbLogi — логистика туда-обратно невыкупов, ₽ на проданную шт (входит в logi — в юнит-экономике выносится в «Невыкупы»)
  nbK?: number; nbLogi?: number;
}
export function unitAt(u: UnitModel, price: number, adsShare: number, tax: TaxPeriod, mc: MarginCfg): Result {
  const m: Money = {
    units: 1, rev: price, comm: price * u.commRate, logi: u.logi - (u.nbLogi ?? 0), acq: price * u.acqRate, fees: u.fees, ret: u.ret,
    ads: price * adsShare / (u.adsBo || 1), adsClick: 0, adsOrder: 0, adsAll: 0, shop: price * u.shopRate, xdock: u.xdock ?? 0,
    nb: price * adsShare * (u.nbK ?? 0) + (u.nbLogi ?? 0), cost: u.cost, bonus: 0, taxBase: price * u.buyerRate,
  };
  return finish(m, tax, mc);
}
/** Минимальная цена, при которой маржа ≥ target % (null — недостижимо) */
export function minPrice(u: UnitModel, adsShare: number, target: number, tax: TaxPeriod, mc: MarginCfg): number | null {
  const ok = (p: number) => (unitAt(u, p, adsShare, tax, mc).margin ?? -1) >= target / 100;
  // себестоимость NaN (битые данные) давала hi = NaN: «NaN > 1e6» всегда false → вечный цикл, весь API зависал (15.12.2026)
  let hi = Math.max(100, Number.isFinite(u.cost) ? u.cost * 3 : 0);
  for (let i = 0; !ok(hi); i++) { hi *= 2; if (hi > 1e6 || i > 30) return null; }
  let lo = 1;
  for (let i = 0; hi - lo > 1 && i < 60; i++) { const mid = Math.floor((lo + hi) / 2); if (ok(mid)) hi = mid; else lo = mid; }
  return hi;
}
/** Максимальная доля рекламы в цене, при которой маржа ≥ target % */
export function maxAds(u: UnitModel, price: number, target: number, tax: TaxPeriod, mc: MarginCfg): number | null {
  const ok = (a: number) => (unitAt(u, price, a, tax, mc).margin ?? -1) >= target / 100;
  if (!ok(0)) return null;
  let lo = 0, hi = 1;
  if (ok(hi)) return 1;
  for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
  return lo;
}

/** Эластичность спроса по цене: наклон ln(заказы) от ln(цены) по дням. Мало вариации цены — null */
export function elasticity(days: { price: number; orders: number }[]): number | null {
  const pts = days.filter((d) => d.price > 0 && d.orders > 0).map((d) => [Math.log(d.price), Math.log(d.orders)]);
  if (pts.length < 14) return null;
  const xs = pts.map((p) => p[0]);
  if (Math.exp(Math.max(...xs) - Math.min(...xs)) < 1.04) return null; // цена менялась меньше чем на 4%
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  let num = 0, den = 0;
  for (const [x, y] of pts) { num += (x - mx) * (y - my); den += (x - mx) ** 2; }
  if (!den) return null;
  const e = num / den;
  return e < -0.2 ? Math.max(-4, e) : null; // положительная или около нуля — данные не про цену
}
