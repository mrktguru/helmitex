import clsx from 'clsx';
import { dayLabel, div, fmt, pc, rub } from './ui';
import { PREMIUM_KEYS, PremiumPlate, fakeValue, usePremium } from './premium';
const fakeNum = (k: string, i: number) => fakeValue(k, i) * (k.endsWith('Conv') || k === 'ctr' ? 0.1 : 40);

// Строки — показатели, столбцы — периоды (свежие слева); значение и разница с прошлым периодом друг под другом
export interface Metric { g: string; k: string; l: string; f: (v: number | null) => string; kind: 'n' | 'm' | 'r' | 'a' | 'x'; up: 1 | -1 | 0; bold?: boolean; hint?: string }
export type Row = Record<string, any> & { key: string; days: number };

// Производные показатели корзины из полей сервера
export function derive(b: Row): Row {
  const org = Math.max(0, b.orders - b.adOrders);
  return {
    ...b, org, ctr: div(b.pdp, b.views), cartConv: div(b.carts, b.pdp), buyConv: div(b.orders, b.carts), orgShare: div(org, b.orders),
    avg: div(b.ordRev, b.orders), drr: div(b.ads, b.ordRev), cpo: div(b.ads, b.orders), cpc: div(b.adsClick, b.adClicks),
    site: b.site ?? (b.buyer && b.units > 0 ? b.buyer / b.units : null), costAll: b.comm + b.logi + b.acq + b.fees + b.ret + (b.xdock ?? 0),
  };
}
const n0 = (v: number | null) => fmt(v);
export const SHOP_METRICS: Metric[] = [
  { g: 'Трафик', k: 'views', l: 'Показы', f: n0, kind: 'n', up: 1 },
  { g: 'Трафик', k: 'pdp', l: 'Переходы в карточку', f: n0, kind: 'n', up: 1 },
  { g: 'Трафик', k: 'ctr', l: 'CTR карточки', f: (v) => pc(v, 2), kind: 'r', up: 1 },
  { g: 'Корзина и заказ', k: 'carts', l: 'Корзины', f: n0, kind: 'n', up: 1 },
  { g: 'Корзина и заказ', k: 'cartConv', l: 'Карточка → корзина', f: (v) => pc(v), kind: 'r', up: 1 },
  { g: 'Корзина и заказ', k: 'orders', l: 'Заказы', f: n0, kind: 'n', up: 1 },
  { g: 'Корзина и заказ', k: 'buyConv', l: 'Корзина → заказ', f: (v) => pc(v), kind: 'r', up: 1 },
  { g: 'Корзина и заказ', k: 'org', l: 'Органические заказы', f: n0, kind: 'n', up: 1 },
  { g: 'Корзина и заказ', k: 'adOrders', l: 'Рекламные заказы', f: n0, kind: 'n', up: 1 },
  { g: 'Корзина и заказ', k: 'orgShare', l: 'Доля органики', f: (v) => pc(v, 0), kind: 'r', up: 1 },
  { g: 'Корзина и заказ', k: 'ordRev', l: 'Заказано на сумму', f: rub, kind: 'm', up: 1 },
  { g: 'Корзина и заказ', k: 'avg', l: 'Средний чек', f: rub, kind: 'a', up: 1 },
  { g: 'Реклама', k: 'adsClick', l: 'Расход на клики', f: rub, kind: 'm', up: -1 },
  { g: 'Реклама', k: 'adsOrder', l: 'Оплата за заказ', f: rub, kind: 'm', up: -1 },
  { g: 'Реклама', k: 'adsAll', l: 'Оплата за заказ — все товары', f: rub, kind: 'm', up: -1, hint: 'кампании «Оплата за заказ: все товары»: Ozon не делит их по товарам — только в итогах магазина' },
  { g: 'Реклама', k: 'ads', l: 'Реклама всего', f: rub, kind: 'm', up: -1 },
  { g: 'Реклама', k: 'drr', l: 'ДРР', f: (v) => pc(v), kind: 'r', up: -1, hint: 'реклама ÷ заказано на сумму' },
  { g: 'Реклама', k: 'cpo', l: 'Реклама на заказ', f: rub, kind: 'a', up: -1 },
  { g: 'Деньги', k: 'units', l: 'Выкуплено, шт', f: n0, kind: 'n', up: 1 },
  { g: 'Деньги', k: 'rev', l: 'Выручка (цена продажи)', f: rub, kind: 'm', up: 1 },
  { g: 'Деньги', k: 'payout', l: 'К выплате от Ozon', f: rub, kind: 'm', up: 1, hint: 'выручка − комиссия − логистика − эквайринг − сборы − возвраты' },
  { g: 'Деньги', k: 'bonus', l: 'из них компенсация скидки Ozon', f: rub, kind: 'm', up: 0, hint: 'с 01.12 часть скидки Ozon компенсирует отдельно — ожидается к выплате' },
  { g: 'Деньги', k: 'shop', l: 'Подписки и расходы магазина', f: rub, kind: 'm', up: -1 },
  { g: 'Деньги', k: 'cost', l: 'Себестоимость', f: rub, kind: 'm', up: -1 },
  { g: 'Деньги', k: 'tax', l: 'Налоги', f: rub, kind: 'm', up: 0 },
  { g: 'Деньги', k: 'net', l: 'Чистая прибыль', f: rub, kind: 'm', up: 1, bold: true },
  { g: 'Деньги', k: 'margin', l: 'Маржа', f: (v) => pc(v), kind: 'r', up: 1, bold: true },
];

export function delta(m: Metric, b?: Row, p?: Row) {
  const c = b?.[m.k], pv = p?.[m.k];
  if (c == null || pv == null || !Number.isFinite(c) || !Number.isFinite(pv) || !b || !p) return null;
  const norm = (m.kind === 'n' || m.kind === 'm') && b.days !== p.days;
  const cv = norm ? c / b.days : c, ppv = norm ? pv / p.days : pv;
  let d: number, t: string;
  if (m.kind === 'r') { d = (cv - ppv) * 100; if (Math.abs(d) < 0.05) return null; t = `${d > 0 ? '+' : '−'}${fmt(Math.abs(d), 1)} п.п.`; }
  else if (m.kind === 'x') { d = cv - ppv; if (Math.abs(d) < 0.05) return null; t = `${d > 0 ? '+' : '−'}${fmt(Math.abs(d), 1)}`; }
  else { if (!ppv) return null; d = (cv - ppv) / Math.abs(ppv); if (Math.abs(d) < 0.005) return null; t = d >= 4 ? `×${fmt(1 + d, 1)}` : `${d > 0 ? '+' : '−'}${Math.round(Math.abs(d) * 100)}%`; }
  return { d, t, good: m.up === 0 ? null : (d > 0) === (m.up > 0) };
}
function bg(m: Metric, x: ReturnType<typeof delta>) {
  if (!x || x.good == null) return undefined;
  const a = m.kind === 'r' || m.kind === 'x' ? Math.min(1, Math.abs(x.d) / 8) : Math.min(1, Math.abs(x.d) / 0.6);
  return { background: `rgba(${x.good ? '21,128,61' : '234,88,12'},${(0.04 + a * 0.18).toFixed(3)})` };
}

export function HeatTable({ rows, metrics, gran, notes, maxHeight = '70vh' }: { rows: Row[]; metrics: Metric[]; gran: 'day' | 'week' | 'month'; notes?: (r: Row) => string[]; maxHeight?: string }) {
  const premium = usePremium();
  if (!rows.length) return <p className="px-4 py-6 text-sm text-slate-500">Нет данных за период</p>;
  const cols = [...rows].reverse();
  const locked = (k: string) => !premium && PREMIUM_KEYS.has(k);
  const lab = (r: Row) => {
    if (gran === 'day') return dayLabel(r.key);
    if (gran === 'week') { const d = dayLabel(r.key); return { a: d.a, b: r.days < 7 ? `${r.days} дн.` : 'неделя', we: false }; }
    return { a: ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'][+r.key.slice(5, 7) - 1], b: `${r.days} дн.`, we: false };
  };
  let last = '';
  return (
    <div className="overflow-auto" style={{ maxHeight }}>
      <table className="border-separate border-spacing-0 text-sm">
        <thead><tr>
          <th className="sticky top-0 left-0 z-30 bg-white px-3 py-2 text-left align-bottom border-b border-slate-200 text-[11px] font-medium text-slate-500 min-w-[128px] sm:min-w-[210px]">Показатель</th>
          {cols.map((r) => { const L = lab(r); const n = notes?.(r) ?? []; return (
            <th key={r.key} className="sticky top-0 z-20 bg-white px-2 sm:px-2.5 pt-2 pb-1.5 text-right align-bottom border-b border-slate-200 whitespace-nowrap">
              <div className="flex items-center justify-end gap-1.5">
                {n.length > 0 && <span className="w-[18px] h-[18px] rounded-full bg-slate-800 text-white text-[10px] font-semibold flex items-center justify-center" title={n.join('\n')}>{n.length}</span>}
                <span className={clsx('font-mono tabular-nums text-[12.5px] font-semibold', L.we && 'text-slate-500')}>{L.a}</span>
              </div>
              <div className="text-[10.5px] text-slate-400 font-normal">{L.b}</div>
            </th>); })}
        </tr></thead>
        <tbody>
          {metrics.map((m, mi) => {
            const head = m.g !== last; last = m.g;
            const lock = locked(m.k);
            // плашка — одна на подряд идущие закрытые строки
            const plate = lock && (mi === 0 || !locked(metrics[mi - 1].k) || head);
            return [
              head && <tr key={'g' + m.g}><td className="sticky left-0 z-10 bg-white px-2.5 sm:px-3 pt-3 pb-1 text-[11px] font-semibold text-brand-700 whitespace-nowrap">{m.g}</td><td colSpan={cols.length} /></tr>,
              <tr key={m.k} className="group">
                <td className={clsx('sticky left-0 z-10 bg-white px-2.5 sm:px-3 py-1.5 text-[12px] sm:text-[13px] leading-tight sm:leading-normal border-b border-slate-100 group-hover:bg-slate-50 max-w-[136px] sm:max-w-none sm:whitespace-nowrap shadow-[1px_0_0_#f1f5f9] sm:shadow-none', lock ? 'text-slate-400' : 'text-slate-700', m.bold && 'font-semibold')} title={lock ? 'Ozon отдаёт этот показатель только с подпиской Premium Plus' : m.hint}>
                  {m.l}{!lock && m.hint && <span className="text-slate-400 cursor-help"> ⓘ</span>}
                </td>
                {lock ? (
                  <td colSpan={cols.length} className="relative p-0 border-b border-white">
                    <div className="flex blur-[4px] opacity-50 select-none pointer-events-none" aria-hidden="true">
                      {cols.map((r, i) => <span key={r.key} className="px-2.5 py-1.5 min-w-[105px] text-right font-mono text-[12.5px] leading-[30px]">{fmt(Math.round(fakeNum(m.k, i)))}</span>)}
                    </div>
                    {plate && <div className="absolute inset-0 flex items-center"><PremiumPlate className="sticky left-[146px] sm:left-[230px] ml-4" /></div>}
                  </td>
                ) : cols.map((r) => { const x = delta(m, r, rows[rows.indexOf(r) - 1]); const v = r[m.k]; return (
                  <td key={r.key} className="px-2 sm:px-2.5 py-1.5 border-b border-white" style={bg(m, x)}>
                    <div className="flex flex-col items-end min-w-[72px] sm:min-w-[84px] leading-tight">
                      <span className={clsx('font-mono tabular-nums text-[12.5px]', m.bold && 'font-semibold', m.bold && v < 0 && 'text-red-700')}>{m.f(v)}</span>
                      <span className={clsx('font-mono tabular-nums text-[10.5px] mt-0.5 h-[13px]', !x || x.good == null ? 'text-slate-400' : x.good ? 'text-green-700' : 'text-orange-700')}>{x ? x.t : ''}</span>
                    </div>
                  </td>); })}
              </tr>,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
