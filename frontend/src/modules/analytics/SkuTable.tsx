import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import type { AnalyticsApi, Scheme } from './api';
import { unitAt, minPrice, maxAds, type UnitModel, type TaxPeriod, type MarginCfg } from './econ';
import { Seg, fmt, neg, parse, pc, rub, todayMsk, ProductImg, useNarrow } from './ui';

// «Артикулы» — модель артикула и факт (вариант 4, решение 08.12.2026).
// Слева модель одной проданной штуки для решений о цене и рекламе: Ozon (комиссия, логистика до покупателя, эквайринг, кросс-докинг), реклама, налог, себестоимость.
// Затраты Ozon — по факту товара при ≥ 30 продажах за 28 дней (иначе за 90 дней), иначе по тарифам Ozon.
// Справа факт за 90 дней: невыкупы, расходы вне модели (возвраты после покупки, размещение, утилизация, упаковка), прибыль с их учётом, потери в месяц.

// Значение, которое можно поправить прямо в таблице (пунктир)
function Editable({ value, suffix = '', onSave, label }: { value: number | null; suffix?: string; onSave: (v: number) => Promise<void>; label: string }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  if (!edit) return (
    <button type="button" aria-label={`Изменить: ${label}`} onClick={(e) => { e.stopPropagation(); setV(value != null ? String(value) : ''); setEdit(true); }}
      className="font-mono tabular-nums border-b border-dashed border-brand-300 hover:bg-brand-50 rounded-sm px-0.5">{value != null ? fmt(value, 2) : '—'}{suffix}</button>
  );
  const save = async () => { if (saving.current) return; const n = parse(v); if (n == null || n === value) { setEdit(false); return; } saving.current = true; setBusy(true); try { await onSave(n); setEdit(false); } catch (e: any) { alert(e.message); } saving.current = false; setBusy(false); };
  return <input autoFocus disabled={busy} value={v} onChange={(e) => setV(e.target.value)} onClick={(e) => e.stopPropagation()} onBlur={save}
    onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEdit(false); }} aria-label={label}
    className="w-20 h-7 text-right border border-brand-400 rounded px-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-brand-300" />;
}
const Two = ({ a, b, cls }: { a: React.ReactNode; b?: React.ReactNode; cls?: string }) => (
  <div className="flex flex-col items-end leading-tight"><span className={clsx('font-mono tabular-nums', cls)}>{a}</span>{b != null && b !== '' && <small className="font-mono text-[11px] text-slate-500">{b}</small>}</div>
);
const minus = (v: number | null | undefined) => (v == null ? '—' : v === 0 ? '0 ₽' : rub(-Math.abs(v)));

type Src = 'f28' | 'f90' | 'tFBO' | 'tFBS';
const SRC_CLS: Record<Src, string> = { f28: 'bg-emerald-100 text-emerald-800', f90: 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-300', tFBO: 'bg-indigo-100 text-indigo-800', tFBS: 'bg-indigo-100 text-indigo-800' };
const SRC_TXT: Record<Src, string> = { f28: 'факт 28 дн.', f90: 'факт 90 дн.', tFBO: 'тариф FBO', tFBS: 'тариф FBS' };
const Badge = ({ cls, children }: { cls: string; children: React.ReactNode }) => <span className={clsx('inline-block text-[11px] leading-5 rounded-full px-2 whitespace-nowrap', cls)}>{children}</span>;
const NBG: [string, string, string, string][] = [
  ['delivery', 'Срок доставки, кластеры', 'не устроил срок, не удалось доставить', '#257de0'],
  ['price', 'Цена', '«нашёл дешевле»', '#f47230'],
  ['handover', 'Отказ при получении', 'не подошёл, не забрал: логистика туда и обратно', '#00b894'],
  ['other', 'Прочие отмены', 'без причины, отмены продавцом и Ozon', '#94a3b8'],
];

// ── Подсказки «из чего складывается и как считается»: одна плавающая панель (position: fixed — не обрезается прокруткой таблицы)
type TipRow = { l: string; v: string; s?: string; b?: boolean };
type TipC = { title: string; rows: TipRow[]; note?: string };
const TipCtx = createContext<(c: (() => TipC) | null, el?: HTMLElement) => void>(() => {});
function Hint({ tip, children }: { tip: () => TipC; children: React.ReactNode }) {
  const show = useContext(TipCtx);
  return <span className="cursor-help" onMouseEnter={(e) => show(tip, e.currentTarget)} onMouseLeave={() => show(null)}>{children}</span>;
}
// Телефон: показатель в карточке товара — кнопка, касание открывает ту же подсказку
function TapHint({ tip, children, className }: { tip: () => TipC; children: React.ReactNode; className?: string }) {
  const show = useContext(TipCtx);
  return <button type="button" className={clsx('text-left min-w-0 self-start flex flex-col', className)} onClick={(e) => { e.stopPropagation(); show(tip, e.currentTarget); }}>{children}</button>;
}
function TipPanel({ c, rect }: { c: TipC; rect: DOMRect }) {
  const W = Math.min(340, window.innerWidth - 16), below = window.innerHeight - rect.bottom > 300;
  const left = Math.min(window.innerWidth - W / 2 - 8, Math.max(W / 2 + 8, rect.left + rect.width / 2));
  return (
    <div role="tooltip" className="fixed z-50 pointer-events-none bg-slate-900 text-slate-50 rounded-lg shadow-lg shadow-slate-900/20 px-3.5 py-2.5 text-[12px] leading-snug animate-[tipin_140ms_cubic-bezier(0.23,1,0.32,1)]"
      style={{ width: W, left, top: below ? rect.bottom + 6 : rect.top - 6, transform: `translate(-50%, ${below ? '0' : '-100%'})` }}>
      <div className="font-semibold mb-1.5">{c.title}</div>
      <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
        {c.rows.map((r, i) => [
          <span key={i + 'l'} className={clsx(r.b ? 'font-semibold border-t border-slate-700 pt-1' : 'text-slate-300')}>{r.l}{r.s && <span className="block text-[11px] text-slate-400">{r.s}</span>}</span>,
          <span key={i + 'v'} className={clsx('font-mono text-right whitespace-nowrap', r.b && 'font-semibold border-t border-slate-700 pt-1')}>{r.v}</span>])}
      </div>
      {c.note && <p className="text-[11px] text-slate-400 mt-2">{c.note}</p>}
    </div>
  );
}

// Расчёт строки: модель (реклама — факт или план) + невыкупы и вне модели по факту
function calc(r: any, adm: 'fact' | 'plan', tax: TaxPeriod, mc: MarginCfg) {
  const md = r.model; if (!md || !r.price) return null;
  const mu: UnitModel = md.mu;
  const drr: number = adm === 'fact' ? r.drr : r.adsPlan;
  const u = unitAt(mu, r.price, drr, tax, mc);
  const ozon = u.comm + u.logi + u.acq + u.xdock;
  const N = md.nb;
  let nb: null | { b: number; adsSold: number; logiSold: number; sold: number; month: number } = null;
  if (N) {
    const k = N.b > 0 ? (1 - N.b) / N.b : 0, perOrder = r.price * drr;
    const adsSold = perOrder * k, logiSold = N.nbLogi;
    nb = { b: N.b, adsSold, logiSold, sold: adsSold + logiSold, month: N.cancelled / 3 * perOrder + N.afterShip / 3 * N.perAfter };
  }
  const out = r.out ? r.out.returns + r.out.items.reduce((a: number, x: any) => a + x.amount, 0) : null;
  const profit = r.noCost ? null : u.profit;
  const profitFact = profit != null ? profit - (nb?.sold ?? 0) - (out ?? 0) : null;
  const lossMonth = (nb?.month ?? 0) + (out != null && r.out ? out * r.out.qty / 3 : 0);
  return { r, md, mu, drr, u, ozon, nb, out, profit, profitFact, lossMonth, margin: r.noCost ? null : u.margin };
}
type Row = NonNullable<ReturnType<typeof calc>>;
const topReason = (N: any) => {
  if (!N?.cancelled) return '';
  const e = NBG.filter(([k]) => k !== 'other').map(([k, l]) => [l, N.groups[k]] as [string, number]).sort((a, b) => b[1] - a[1])[0];
  return e && e[1] ? `${e[0].toLowerCase()} ${Math.round(e[1] / N.cancelled * 100)}%` : '';
};
const srcHint = (md: any) => (md.src === 'f28' ? `${fmt(md.units28)} шт за 28 дн.` : md.src === 'f90' ? `${fmt(md.units90)} шт за 90 дн.` : md.units28 ? `${fmt(md.units28)} шт за 28 дн.` : md.units90 ? `${fmt(md.units90)} шт за 90 дн.` : 'нет продаж');

// Подсказки по ячейкам строки: состав суммы и формула на цифрах этой строки
function tipsOf(x: Row, ctx: { adm: 'fact' | 'plan'; win: string; tax: TaxPeriod; mc: MarginCfg }) {
  const r = x.r, md = x.md, u = x.u, N = md.nb, P = r.price as number, T = md.tariff, tp = T?.parts;
  const fact = md.src === 'f28' || md.src === 'f90';
  const srcTxt = md.src === 'f28' ? `факт: средняя по начислениям товара за 28 дн. (${fmt(md.units28)} шт)` : md.src === 'f90' ? `факт: средняя по начислениям товара за 90 дн. (${fmt(md.units90)} шт)` : `тариф Ozon: продаж мало (${srcHint(md)})`;
  const s = md.s as number; const mix = s > 0.005 && s < 0.995;
  const fboL = tp ? tp.lastMile + (tp.flowMin + tp.flowMax) / 2 : 0, fbsL = tp ? tp.fbsLast + (tp.fbsMin + tp.fbsMax) / 2 + tp.fbsFirst : 0;
  const logiHow = fact ? 'доставка до покупателя на 1 проданную по начислениям, без логистики невыкупов'
    : !tp ? 'по начислениям за 28 дн.'
    : [s > 0.005 ? `FBO${mix ? ` ${pc(s, 0)}` : ''}: миля ${rub(tp.lastMile)} + магистраль ср. ${rub(tp.flowMin)}…${rub(tp.flowMax)} = ${rub(fboL)}` : '', s < 0.995 ? `FBS${mix ? ` ${pc(1 - s, 0)}` : ''}: миля ${rub(tp.fbsLast)} + магистраль ср. ${rub(tp.fbsMin)}…${rub(tp.fbsMax)} + первая миля ${rub(tp.fbsFirst)} = ${rub(fbsL)}` : ''].filter(Boolean).join('; ');
  const commHow = fact ? 'фактическая доля комиссии в цене (с 01.12 вместе с компенсацией скидки Ozon)' : tp ? (mix ? `тариф FBO ${pc(tp.commFbo, 0)} × ${pc(s, 0)} + FBS ${pc(tp.commFbs, 0)} × ${pc(1 - s, 0)}` : `тариф ${s >= 0.5 ? 'FBO' : 'FBS'} ${pc(s >= 0.5 ? tp.commFbo : tp.commFbs, 0)}`) : '';
  const xd = r.xd;
  const br = md.mu.buyerRate ?? 1;
  const taxHow = ctx.tax.mode === 'usn6' ? `${ctx.tax.rate}% × оплата покупателя ${rub(P * br)} (${pc(br, 0)} цены)` : ctx.tax.mode === 'usn15' ? `${ctx.tax.rate}% с прибыли, не меньше 1% оплаты покупателя` : ctx.tax.mode === 'usnvat' ? `УСН ${ctx.tax.rate}% + НДС ${ctx.tax.vat}% с оплаты покупателя` : `НДС ${ctx.tax.vat}% и налог на прибыль ${ctx.tax.profitTax}%`;
  const base = ctx.mc.mode === 'price' ? ['цена', P] : ctx.mc.mode === 'payout' ? ['к выплате от Ozon', u.payout] : ['себестоимость', u.cost];
  const k = N && N.b > 0 ? (1 - N.b) / N.b : 0, perOrder = P * x.drr;
  const n = N ? N.delivered + N.cancelled : 0;
  const outRows: TipRow[] = r.out ? [{ l: 'Возвраты после покупки', v: rub(r.out.returns, 1), s: 'выручка минус возвращённая комиссия' }, ...r.out.items.map((i: any) => ({ l: i.label, v: rub(i.amount, 1) }))] : [];
  return {
    price: (): TipC => ({ title: 'Цена продажи', rows: [
      { l: 'Ваша цена после акций продавца', v: rub(P) }, ...(r.site ? [{ l: 'Платит покупатель на сайте', v: rub(r.site), s: `скидка Ozon ${pc(1 - r.site / P, 0)}, по начислениям` }] : []),
      ...(r.limit ? [{ l: 'Ограничение для акций', v: rub(r.limit) }] : [])], note: 'От этой цены считаются комиссия, эквайринг, реклама и налог. Нажмите на цену, чтобы изменить её в Ozon.' }),
    ozon: (): TipC => ({ title: 'Ozon на 1 проданную шт', rows: [
      { l: `Комиссия ${pc(md.mu.commRate, 1)}`, v: rub(u.comm), s: commHow },
      { l: 'Логистика до покупателя', v: rub(u.logi), s: logiHow },
      { l: `Эквайринг ${pc(md.mu.acqRate, 1)}`, v: rub(u.acq), s: fact ? 'по начислениям' : 'оценка Ozon' },
      { l: 'Кросс-докинг', v: rub(u.xdock), s: xd && xd.liters != null ? `${fmt(xd.liters, 1)} л × ${rub(xd.rate, 2)}/л + ${rub(xd.fixed, 1)} грузоместо${xd.fboShare < 0.995 ? ` × FBO ${pc(xd.fboShare, 0)}` : ''} (норматив)` : 'не считается' },
      { l: 'Итого Ozon', v: rub(x.ozon), b: true, s: `${pc(x.ozon / P, 0)} цены` }], note: `Источник: ${srcTxt}. Невыкупы, возвраты, размещение и штрафы сюда не входят.` }),
    ads: (): TipC => ({ title: 'Реклама на 1 шт', rows: [
      { l: 'Цена', v: rub(P) }, { l: ctx.adm === 'fact' ? `× ДРР факт за ${ctx.win} дн.` : '× плановый ДРР', v: pc(x.drr, 1) }, { l: 'Реклама', v: rub(u.ads), b: true },
      { l: ctx.adm === 'fact' ? 'Плановый ДРР' : 'Фактический ДРР', v: pc(ctx.adm === 'fact' ? r.adsPlan : r.drr, 1), s: rub(P * (ctx.adm === 'fact' ? r.adsPlan : r.drr)) }],
      note: ctx.adm === 'fact' ? `ДРР факт = расход на клики ÷ выручка всех заказов товара (реклама + органика) за ${ctx.win} дн. + оплата за заказ. Реклама за невыкупленные заказы — в «Невыкупах».` : 'Плановый ДРР задаётся в подробностях строки. Реклама за невыкупленные заказы — в «Невыкупах».' }),
    taxCost: (): TipC => ({ title: 'Налог и себестоимость', rows: [
      { l: 'Налог', v: rub(u.tax), s: taxHow }, { l: 'Себестоимость', v: r.noCost ? 'не задана' : rub(u.cost), s: r.costSource === 'manual' ? 'ручная, действует с даты ввода' : r.costSource === 'ozon' ? 'из Ozon (net_price), ручной нет' : '' },
      { l: 'Итого', v: rub(u.tax + u.cost), b: true }], note: 'База налога — сколько заплатил покупатель (без баллов и доплат Ozon).' }),
    profit: (): TipC => ({ title: 'Прибыль на 1 шт (модель)', rows: [
      { l: 'Цена', v: rub(P) }, { l: '− Ozon', v: rub(-x.ozon) }, { l: '− Реклама', v: rub(-u.ads) }, { l: '− Налог', v: rub(-u.tax) }, { l: '− Себестоимость', v: rub(-u.cost) },
      { l: 'Прибыль', v: x.profit != null ? rub(x.profit) : '—', b: true }], note: 'Экономика одной проданной штуки при нормальной работе. Невыкупы и разовые расходы — справа, в факте.' }),
    margin: (): TipC => ({ title: 'Маржа', rows: [
      { l: ctx.mc.afterTax ? 'Прибыль после налога' : 'Прибыль до налога', v: x.profit != null ? rub(x.profit) : '—' }, { l: `÷ ${base[0]}`, v: rub(base[1] as number) },
      { l: 'Маржа', v: pc(x.margin), b: true }, { l: 'Цель', v: `${r.target}%` }], note: 'База маржи — в настройках «Аналитики».' }),
    src: (): TipC => ({ title: 'Откуда затраты Ozon', rows: [
      { l: 'Продано за 28 дн.', v: `${fmt(md.units28)} шт` }, { l: 'Продано за 90 дн.', v: `${fmt(md.units90)} шт` }, { l: 'Сейчас', v: SRC_TXT[md.src as Src], b: true }],
      note: '≥ 30 шт за 28 дн. → факт товара за 28 дн.; иначе ≥ 30 шт за 90 дн. → факт за 90 дн.; иначе тарифы Ozon для схемы товара (FBO/FBS).' }),
    buyout: (): TipC => !N ? { title: 'Выкуп', rows: [{ l: 'Заказов за 90 дн. нет', v: '' }] } : ({ title: 'Выкуп за 90 дней', rows: [
      { l: 'Доставлено', v: `${fmt(N.delivered)} шт` }, { l: 'Отменено', v: `${fmt(N.cancelled)} шт` }, { l: 'Выкуп', v: pc(N.b, 0), b: true },
      ...(N.fbo.d + N.fbo.c ? [{ l: 'FBO', v: pc(N.fbo.d / (N.fbo.d + N.fbo.c), 0), s: `${N.fbo.d} из ${N.fbo.d + N.fbo.c}` }] : []),
      ...(N.fbs.d + N.fbs.c ? [{ l: 'FBS', v: pc(N.fbs.d / (N.fbs.d + N.fbs.c), 0), s: `${N.fbs.d} из ${N.fbs.d + N.fbs.c}` }] : []),
      ...NBG.filter(([g]) => N.groups[g]).map(([g, l]) => ({ l: `· ${l}`, v: `${N.groups[g]} шт` }))],
      note: `Выкуп = доставлено ÷ (доставлено + отменено), заказы в пути не считаются.${N.source === 'shop' ? ' У товара меньше 10 заказов — взят выкуп магазина.' : ''}` }),
    nb: (): TipC => !x.nb ? { title: 'Невыкупы', rows: [{ l: 'Заказов за 90 дн. нет', v: '' }] } : ({ title: 'Невыкупы на 1 проданную шт', rows: [
      { l: 'Невыкупов на 1 продажу', v: fmt(k, 2), s: `(1 − ${pc(N.b, 0)}) ÷ ${pc(N.b, 0)}` },
      { l: 'Реклама за невыкупленные', v: rub(x.nb.adsSold), s: `${rub(perOrder)} на заказ × ${fmt(k, 2)}` },
      { l: 'Логистика туда и обратно', v: rub(x.nb.logiSold), s: N.afterShip ? `${N.afterShip} отказов после отгрузки из ${fmt(n)} заказов, ≈ ${rub(N.perAfter)} каждый (${N.logiSrc})` : 'отказов после отгрузки нет' },
      { l: 'Невыкупы', v: rub(x.nb.sold), b: true }], note: 'Факт за 90 дней. В модель не входит: показывает, сколько стоят отмены и отказы на каждую продажу.' }),
    out: (): TipC => !r.out ? { title: 'Вне модели', rows: [{ l: 'Продаж за 90 дн. нет', v: '' }] } : ({ title: 'Вне модели на 1 проданную шт', rows: [...outRows, { l: 'Итого', v: rub(x.out, 1), b: true }],
      note: `За 90 дней ÷ ${fmt(r.out.qty)} проданных шт. Штрафы, хранение, подписки и кросс-докинг фактом — в Сводке магазина.` }),
    profitFact: (): TipC => ({ title: 'Прибыль с невыкупами и вне модели', rows: [
      { l: 'Модель', v: x.profit != null ? rub(x.profit) : '—' }, { l: '− Невыкупы', v: rub(-(x.nb?.sold ?? 0)) }, { l: '− Вне модели', v: rub(-(x.out ?? 0)) },
      { l: 'Итого на 1 шт', v: x.profitFact != null ? rub(x.profitFact) : '—', b: true }], note: 'Сколько в среднем остаётся с продажи с учётом того, что реально случилось за 90 дней.' }),
    loss: (): TipC => ({ title: 'Потери в месяц', rows: [
      ...(N ? [{ l: 'Реклама за отменённые', v: rub(N.cancelled / 3 * perOrder), s: `${fmt(N.cancelled)} отмен за 90 дн. ÷ 3 × ${rub(perOrder)}` },
        { l: 'Логистика отказов', v: rub(N.afterShip / 3 * N.perAfter), s: `${N.afterShip} отказов ÷ 3 × ${rub(N.perAfter)}` }] : []),
      ...(r.out ? [{ l: 'Вне модели', v: rub((x.out ?? 0) * r.out.qty / 3), s: `${rub(x.out, 1)} × ${fmt(r.out.qty / 3, 1)} продаж в месяц` }] : []),
      { l: 'Итого в месяц', v: rub(x.lossMonth), b: true }], note: 'Средний месяц по последним 90 дням, при текущих цене и ДРР.' }),
  };
}

export default function SkuTable({ api, scheme, onOpen }: { api: AnalyticsApi; scheme: Scheme; onOpen: (sku: string) => void }) {
  const [win, setWin] = useState<'7' | '14' | '30'>('30');
  const [adm, setAdm] = useState<'fact' | 'plan'>('fact');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [tip, setTip] = useState<{ c: TipC; rect: DOMRect } | null>(null);
  const tipTimer = useRef<number | null>(null); const tipShownAt = useRef(0);
  // первая подсказка — через 150 мс (не мигает при проходе мышью), соседние — сразу
  const showTip = (c: (() => TipC) | null, el?: HTMLElement) => {
    if (tipTimer.current) { clearTimeout(tipTimer.current); tipTimer.current = null; }
    if (!c || !el) { if (tip) tipShownAt.current = Date.now(); setTip(null); return; }
    const go = () => setTip({ c: c(), rect: el.getBoundingClientRect() });
    if (tip || Date.now() - tipShownAt.current < 400) go(); else tipTimer.current = window.setTimeout(go, 150);
  };
  const narrow = useNarrow();
  // на телефоне подсказка открывается касанием — закрываем касанием в любом другом месте
  useEffect(() => {
    if (!tip || !narrow) return;
    const off = () => setTip(null);
    window.addEventListener('pointerdown', off); return () => window.removeEventListener('pointerdown', off);
  }, [tip, narrow]);
  const [ver, setVer] = useState(0);
  useEffect(() => { let live = true; setErr(''); api.skus({ window: +win, scheme }).then((d) => live && setData(d)).catch((e) => live && setErr(e.message)); return () => { live = false; }; }, [win, scheme, ver]);
  const reload = () => setVer((v) => v + 1);
  useEffect(() => { const hide = () => setTip(null); window.addEventListener('scroll', hide, { passive: true, capture: true }); return () => window.removeEventListener('scroll', hide, { capture: true }); }, []);

  const rows: Row[] = useMemo(() => {
    if (!data) return [];
    const s = q.trim().toLowerCase();
    return (data.rows as any[]).filter((r) => !s || r.name.toLowerCase().includes(s) || r.sku.includes(s)).map((r) => calc(r, adm, data.tax, data.margin)).filter(Boolean) as Row[];
  }, [data, adm, q]);
  const noPrice = data ? (data.rows as any[]).filter((r) => !r.price || !r.model) : [];
  const lossTotal = rows.reduce((a, x) => a + x.lossMonth, 0);

  const th = 'bg-slate-50 font-medium text-slate-500 text-[11px] px-2.5 py-1.5 text-right whitespace-nowrap border-b border-slate-200 sticky top-[29px] z-10';
  const fth = 'bg-[#f8f5ee] text-[#78603a]';
  const td = 'px-2.5 py-2 text-right whitespace-nowrap border-b border-slate-100 align-middle';
  const ftd = 'bg-[#fdfbf7] group-hover:bg-[#f8f5ee]';

  return (
    <TipCtx.Provider value={showTip}>
    <style>{'@keyframes tipin{from{opacity:0}to{opacity:1}}'}</style>
    {tip && <TipPanel c={tip.c} rect={tip.rect} />}
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="inline-flex items-center gap-2"><span className="text-sm text-slate-600">Реклама в модели</span><Seg value={adm} options={[['fact', 'факт'], ['plan', 'план']]} onChange={setAdm} label="Реклама в модели" /></span>
        <span className="inline-flex items-center gap-2 sm:ml-2"><span className="text-sm text-slate-600">Ставка рекламы за</span><Seg value={win} options={[['7', '7 дней'], ['14', '14 дней'], ['30', '30 дней']]} onChange={setWin} label="Окно ставки рекламы" /></span>
        <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder="Поиск по названию или SKU" aria-label="Поиск товара"
          className="h-8 w-full sm:w-56 border border-slate-300 rounded-lg px-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-300" />
        {data && <span className="text-xs text-slate-500 sm:ml-auto">Потери на невыкупах и вне модели: <b className="font-mono text-slate-700">{rub(lossTotal)}</b> в месяц · {narrow ? 'нажмите на товар — подробности, на цифру — как считается' : 'клик по строке — подробности'}</span>}
      </div>
      {err && <p className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-xl px-4 py-3">{err}</p>}
      {!data ? <div className="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-500">Считаю…</div> : narrow ? (
        <div className="space-y-2.5">
          {rows.map((x) => <SkuCard key={x.r.sku} x={x} T={tipsOf(x, { adm, win, tax: data.tax, mc: data.margin })} open={open === x.r.sku} onToggle={() => setOpen(open === x.r.sku ? null : x.r.sku)}
            api={api} reload={reload} onOpen={onOpen} tax={data.tax} mc={data.margin} />)}
          {noPrice.length > 0 && <p className="text-xs text-slate-500 px-1">Без цены в Ozon: {noPrice.length} товар(ов) — не показаны.</p>}
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 overflow-auto max-h-[78vh]" onScroll={() => setTip(null)}>
          <table className="min-w-full border-separate border-spacing-0 text-[13px]">
            <thead>
              <tr>
                <th colSpan={8} className="bg-brand-50 text-brand-700 text-xs font-semibold px-2.5 py-1.5 text-left border-b border-slate-200 sticky top-0 z-10">Модель на 1 шт: для решений о цене и рекламе</th>
                <th className="bg-white w-2.5 p-0 sticky top-0 z-10" />
                <th colSpan={5} className={clsx(fth, 'text-xs font-semibold px-2.5 py-1.5 text-center border-b border-slate-200 sticky top-0 z-10')}>Факт за 90 дней: что случилось на самом деле</th>
              </tr>
              <tr>
                <th className={clsx(th, 'text-left left-0 z-30')}>Товар</th><th className={th}>Цена</th><th className={th}>Ozon</th><th className={th}>Реклама</th><th className={th}>Налог<br />и себест.</th>
                <th className={th}>Прибыль<br />на 1 шт</th><th className={th}>Маржа</th><th className={clsx(th, 'text-left')}>Источник</th>
                <th className="bg-white w-2.5 p-0 sticky top-[29px] z-10" />
                <th className={clsx(th, fth)}>Выкуп</th><th className={clsx(th, fth)}>Невыкупы<br />на 1 шт</th><th className={clsx(th, fth)}>Вне модели<br />на 1 шт</th><th className={clsx(th, fth)}>Прибыль<br />с невыкупами</th><th className={clsx(th, fth)}>Потери<br />в месяц</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => { const r = x.r, md = x.md, N = md.nb, isOpen = open === r.sku; const T = tipsOf(x, { adm, win, tax: data.tax, mc: data.margin });
                return [
                  <tr key={r.sku} className={clsx('group cursor-pointer', isOpen ? 'bg-brand-50/60' : 'hover:bg-slate-50/70')} onClick={() => setOpen(isOpen ? null : r.sku)}
                    tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(isOpen ? null : r.sku); } }} aria-expanded={isOpen}>
                    <td className={clsx(td, 'text-left sticky left-0 z-[5]', isOpen ? 'bg-brand-50' : 'bg-white group-hover:bg-slate-50')}>
                      <div className="flex items-center gap-3 min-w-[230px]"><ProductImg src={r.image} /><div className="min-w-0"><div className="font-medium leading-tight truncate max-w-[220px]" title={r.name}>{r.name}</div><div className="text-xs text-slate-400 font-mono">{r.sku}</div></div></div>
                    </td>
                    <td className={td}><Hint tip={T.price}><Two a={<Editable value={r.price} suffix=" ₽" label={`цена ${r.name}`} onSave={async (v) => { await api.update(r.sku, { price: v }); reload(); }} />} b={r.limit && r.price < r.limit ? <span className="text-red-600">ниже огранич.</span> : undefined} /></Hint></td>
                    <td className={td}><Hint tip={T.ozon}><Two a={rub(x.ozon)} b={pc(x.ozon / r.price, 0)} /></Hint></td>
                    <td className={td}><Hint tip={T.ads}><Two a={rub(x.u.ads)} b={pc(x.drr, 1)} /></Hint></td>
                    <td className={td}><Hint tip={T.taxCost}><Two a={r.noCost ? <span className="text-amber-700">нет себест.</span> : rub(x.u.tax + x.u.cost)} b={r.noCost ? undefined : `себест. ${rub(x.u.cost)}`} /></Hint></td>
                    <td className={td}><Hint tip={T.profit}><Two a={x.profit != null ? rub(x.profit) : '—'} cls={clsx('font-semibold', neg(x.profit))} /></Hint></td>
                    <td className={td}><Hint tip={T.margin}><Two a={pc(x.margin)} b={`цель ${r.target}%`} cls={x.margin != null && x.margin * 100 < r.target ? 'text-red-700' : ''} /></Hint></td>
                    <td className={clsx(td, 'text-left')}><Hint tip={T.src}><Badge cls={SRC_CLS[md.src as Src]}>{SRC_TXT[md.src as Src]}</Badge><div className="text-[11px] text-slate-500">{srcHint(md)}</div></Hint></td>
                    <td className="w-2.5 p-0 bg-white border-b-0" />
                    <td className={clsx(td, ftd)}><Hint tip={T.buyout}><Two a={N ? pc(N.b, 0) : '—'} b={N ? `${fmt(N.cancelled)} отмен` : 'нет заказов'} cls={N && N.b < 0.7 ? 'text-red-700 font-semibold' : ''} /></Hint></td>
                    <td className={clsx(td, ftd)}><Hint tip={T.nb}><Two a={x.nb ? rub(x.nb.sold) : '—'} b={topReason(N)} /></Hint></td>
                    <td className={clsx(td, ftd)}><Hint tip={T.out}><Two a={x.out != null ? rub(x.out, x.out < 10 ? 1 : 0) : '—'} /></Hint></td>
                    <td className={clsx(td, ftd)}><Hint tip={T.profitFact}><Two a={x.profitFact != null ? rub(x.profitFact) : '—'} cls={clsx('font-semibold', neg(x.profitFact))} /></Hint></td>
                    <td className={clsx(td, ftd)}><Hint tip={T.loss}><Two a={x.lossMonth ? rub(x.lossMonth) : '—'} /></Hint></td>
                  </tr>,
                  isOpen && <tr key={r.sku + ':d'}><td colSpan={14} className="border-b-2 border-slate-200 bg-slate-50/40 px-4 py-4"><Detail x={x} api={api} reload={reload} onOpen={onOpen} tax={data.tax} mc={data.margin} /></td></tr>,
                ];
              })}
            </tbody>
          </table>
          {noPrice.length > 0 && <p className="text-xs text-slate-500 px-3 py-2 border-t border-slate-100">Без цены в Ozon: {noPrice.length} товар(ов) — не показаны.</p>}
        </div>
      )}
      <p className="text-xs text-slate-500 leading-5 max-w-6xl">
        <b>Модель</b> — экономика одной проданной штуки при нормальной работе: цена − Ozon (комиссия, логистика до покупателя, эквайринг, кросс-докинг по нормативу) − реклама (цена × ДРР) − налог − себестоимость.
        Затраты Ozon — <b>по факту</b> товара, если продано ≥ 30 шт за 28 дней (иначе ≥ 30 шт за 90 дней), иначе <b>по тарифам Ozon</b> для его схемы. Невыкупы и разовые расходы в модель не входят.
        <b> Факт за 90 дней:</b> невыкупы — реклама за невыкупленные заказы и логистика туда-обратно по отказам после отгрузки, на 1 проданную; вне модели — возвраты после покупки, временное размещение, утилизация, упаковка. Штрафы, хранение, подписки, кросс-докинг фактом — в Сводке.
      </p>
    </div>
    </TipCtx.Provider>
  );
}

// Телефон: товар — карточка; сверху модель на 1 шт, снизу факт за 90 дней; касание шапки раскрывает подробности
function SkuCard({ x, T, open, onToggle, api, reload, onOpen, tax, mc }: { x: Row; T: ReturnType<typeof tipsOf>; open: boolean; onToggle: () => void; api: AnalyticsApi; reload: () => void; onOpen: (sku: string) => void; tax: TaxPeriod; mc: MarginCfg }) {
  const r = x.r, md = x.md, N = md.nb;
  const cell = (tip: () => TipC, l: string, a: React.ReactNode, b?: React.ReactNode, cls?: string) => (
    <TapHint tip={tip} className="py-1.5 active:bg-slate-100 rounded-md -mx-1 px-1">
      <div className="text-[11px] text-slate-500 leading-tight">{l}</div>
      <div className={clsx('font-mono tabular-nums text-[14px] leading-snug whitespace-nowrap', cls)}>{a}</div>
      {b != null && b !== '' && <div className="font-mono text-[11px] text-slate-500 leading-tight truncate">{b}</div>}
    </TapHint>);
  return (
    <div className={clsx('bg-white rounded-xl border', open ? 'border-brand-300' : 'border-slate-200')}>
      <button type="button" className="w-full flex items-center gap-3 px-3 pt-3 pb-1 text-left" onClick={onToggle} aria-expanded={open}>
        <ProductImg src={r.image} />
        <div className="min-w-0 flex-1"><div className="font-medium leading-tight line-clamp-2">{r.name}</div>
          <div className="flex items-center gap-2 mt-0.5"><span className="text-xs text-slate-400 font-mono">{r.sku}</span><Badge cls={SRC_CLS[md.src as Src]}>{SRC_TXT[md.src as Src]}</Badge></div></div>
        <span className={clsx('text-slate-400 transition-transform', open && 'rotate-90')} aria-hidden="true">▸</span>
      </button>
      <div className="grid grid-cols-3 gap-x-3 px-3 pb-1.5">
        <div className="py-1.5"><div className="text-[11px] text-slate-500 leading-tight">Цена</div>
          <div className="text-[14px] leading-snug"><Editable value={r.price} suffix=" ₽" label={`цена ${r.name}`} onSave={async (v) => { await api.update(r.sku, { price: v }); reload(); }} /></div>
          {r.limit && r.price < r.limit ? <div className="text-[11px] text-red-600 leading-tight">ниже огранич.</div> : null}</div>
        {cell(T.profit, 'Прибыль на 1 шт', x.profit != null ? rub(x.profit) : '—', undefined, clsx('font-semibold', neg(x.profit)))}
        {cell(T.margin, 'Маржа', pc(x.margin), `цель ${r.target}%`, x.margin != null && x.margin * 100 < r.target ? 'text-red-700 font-semibold' : 'font-semibold')}
        {cell(T.ozon, 'Ozon', rub(x.ozon), pc(x.ozon / r.price, 0))}
        {cell(T.ads, 'Реклама', rub(x.u.ads), `ДРР ${pc(x.drr, 1)}`)}
        {cell(T.taxCost, 'Налог и себест.', r.noCost ? <span className="text-amber-700 text-[13px]">нет себест.</span> : rub(x.u.tax + x.u.cost), r.noCost ? undefined : `себест. ${rub(x.u.cost)}`)}
      </div>
      <div className="bg-[#fdfbf7] border-t border-[#efe7d6] rounded-b-xl px-3 pt-2 pb-2">
        <div className="text-[11px] font-semibold text-[#78603a]">Факт за 90 дней</div>
        <div className="grid grid-cols-3 gap-x-3">
          {cell(T.buyout, 'Выкуп', N ? pc(N.b, 0) : '—', N ? `${fmt(N.cancelled)} отмен` : 'нет заказов', N && N.b < 0.7 ? 'text-red-700 font-semibold' : '')}
          {cell(T.nb, 'Невыкупы на 1 шт', x.nb ? rub(x.nb.sold) : '—', topReason(N))}
          {cell(T.out, 'Вне модели', x.out != null ? rub(x.out, x.out < 10 ? 1 : 0) : '—')}
          {cell(T.profitFact, 'С невыкупами', x.profitFact != null ? rub(x.profitFact) : '—', undefined, clsx('font-semibold', neg(x.profitFact)))}
          {cell(T.loss, 'Потери в месяц', x.lossMonth ? rub(x.lossMonth) : '—')}
        </div>
      </div>
      {open && <div className="border-t border-slate-200 bg-slate-50/40 px-3 py-3 rounded-b-xl"><Detail x={x} api={api} reload={reload} onOpen={onOpen} tax={tax} mc={mc} /></div>}
    </div>
  );
}

function Detail({ x, api, reload, onOpen, tax, mc }: { x: Row; api: AnalyticsApi; reload: () => void; onOpen: (sku: string) => void; tax: TaxPeriod; mc: MarginCfg }) {
  const r = x.r, md = x.md, u = x.u, T = md.tariff, F = md.fact90, N = md.nb;
  const tl = 'text-left'; const cell = 'py-1 px-1.5 border-b border-slate-100';
  const srcB = <Badge cls={SRC_CLS[md.src as Src]}>{SRC_TXT[md.src as Src]}</Badge>;
  const plain = (t: string) => <Badge cls="bg-slate-100 text-slate-600">{t}</Badge>;
  const line = (l: React.ReactNode, v: React.ReactNode, src: React.ReactNode, tv?: React.ReactNode, fv?: React.ReactNode, cls = '') => (
    <tr className={cls}><td className={clsx(cell, tl, 'pl-0')}>{l}</td><td className={clsx(cell, 'text-right font-mono bg-brand-50/70')}>{v}</td><td className={clsx(cell, tl)}>{src}</td><td className={clsx(cell, 'text-right font-mono text-slate-600')}>{tv}</td><td className={clsx(cell, 'text-right font-mono text-slate-600')}>{fv}</td></tr>);
  const mp = r.noCost ? null : minPrice(md.mu, r.adsPlan, r.target, tax, mc), be = r.noCost ? null : minPrice(md.mu, r.adsPlan, 0, tax, mc), mx = r.noCost ? null : maxAds(md.mu, r.price, r.target, tax, mc);
  const logiWarn = F && md.src.startsWith('t') && u.logi > 0 && Math.abs(F.logi - u.logi) / u.logi > 0.2;
  const nbMax = N ? Math.max(1, ...NBG.map(([k]) => N.groups[k] ?? 0)) : 1;
  const cl = (N?.clusters ?? []).filter((c: any) => c.d + c.c >= 3).slice(0, 6);
  const n = N ? N.delivered + N.cancelled : 0;
  const h3 = 'text-sm font-semibold mb-2';
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] xl:grid-cols-[1.3fr_1fr_0.75fr] gap-6 items-start text-[13px] cursor-default" onClick={(e) => e.stopPropagation()}>
      <div>
        <h3 className={h3}>Модель на 1 проданную шт</h3>
        <div className="overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0"><table className="w-full min-w-[460px] sm:min-w-0">
          <thead><tr className="text-[11px] text-slate-500"><th className={clsx(tl, 'font-medium pb-1')}>Статья</th><th className="text-right font-medium pb-1 px-1.5">Модель</th><th className={clsx(tl, 'font-medium pb-1 px-1.5')}>Источник</th><th className="text-right font-medium pb-1 px-1.5">Тариф</th><th className="text-right font-medium pb-1 px-1.5">Факт 90 дн.{F ? `, ${fmt(F.qty)} шт` : ''}</th></tr></thead>
          <tbody>
            {line('Цена продажи', rub(r.price), plain('цена'), '', F ? rub(F.avgPrice) : '')}
            {line('Комиссия', <>{minus(u.comm)} <span className="text-[11px] text-slate-500">{pc(md.mu.commRate, 1)}</span></>, srcB, T ? pc(T.commRate, 1) : '', F ? pc(F.commRate, 1) : '')}
            {line('Логистика до покупателя', minus(u.logi), srcB, T ? rub(T.logi) : '', F ? rub(F.logi) : '')}
            {line('Эквайринг', minus(u.acq), srcB, T ? rub(T.acqRate * r.price) : '', F ? rub(F.acqRate * r.price) : '')}
            {line('Кросс-докинг', minus(u.xdock), plain('норматив'))}
            {line('К выплате от Ozon', rub(u.payout), '', '', '', 'font-semibold')}
            {line(<>Реклама <span className="text-[11px] text-slate-500">ДРР {pc(x.drr, 1)}</span></>, minus(u.ads), <span className="inline-flex items-center gap-1.5">план <Editable value={Math.round(r.adsPlan * 1000) / 10} suffix="%" label={`плановый ДРР ${r.name}`} onSave={async (v) => { await api.plan(r.sku, { adsPlan: v / 100 }); reload(); }} /></span>)}
            {line('Налог', minus(u.tax), plain(`${tax.mode.startsWith('usn') ? 'УСН' : 'ОСНО'} ${tax.rate}%`))}
            {line('Себестоимость', r.noCost ? <span className="text-amber-700">не задана</span> : minus(u.cost), <Editable value={r.cost} suffix=" ₽" label={`себестоимость ${r.name}`} onSave={async (v) => { await api.setCost(r.sku, { from: todayMsk(), cost: v }); reload(); }} />)}
            {line(<b>Прибыль на 1 шт</b>, <b className={neg(x.profit)}>{x.profit != null ? rub(x.profit) : '—'}</b>, <span className="text-slate-600">маржа {pc(x.margin)}</span>, '', '', 'border-t-2 border-slate-200')}
          </tbody>
        </table></div>
        <div className="grid grid-cols-3 gap-2 sm:gap-3 mt-3">
          {[[`Мин. цена для ${r.target}%`, rub(mp), mp != null && mp > r.price ? 'выше текущей' : 'при плановом ДРР'], ['Безубыточность', rub(be), 'прибыль 0'], [`Макс. ДРР для ${r.target}%`, mx == null ? 'недостижимо' : pc(mx, 1), mx != null ? (mx < x.drr ? 'факт выше' : `запас ${pc(mx - x.drr, 1)}`) : '']].map(([l, v, h]) => (
            <div key={l} className="bg-white border border-slate-200 rounded-lg px-2 sm:px-3 py-2"><div className="text-[11px] text-slate-500 leading-tight">{l}</div><div className="font-mono font-semibold">{v}</div><div className="text-[11px] text-slate-500">{h}</div></div>))}
        </div>
        <p className="text-xs text-slate-500 mt-2">Заказов в день {fmt(r.perDay, r.perDay < 10 ? 1 : 0)}. {md.src.startsWith('t') ? `Продаж мало (${srcHint(md)}) — затраты Ozon по тарифу ${md.s >= 0.5 ? 'FBO' : 'FBS'}.` : `Затраты Ozon по факту: ${srcHint(md)}.`}</p>
        {logiWarn && <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">Логистика по факту {rub(F.logi)}, в модели по тарифу {rub(u.logi)}. Когда продаж станет ≥ 30 шт, модель перейдёт на факт.</p>}
      </div>

      <div>
        <h3 className={h3}>Невыкупы <span className="font-normal text-xs text-slate-500">факт за 90 дней</span></h3>
        {!N ? <p className="text-slate-500">Заказов за 90 дней нет.</p> : <>
          <table className="w-full">
            <tbody>
              <tr className="font-semibold"><td className={clsx(cell, tl, 'pl-0')}>Выкуп{N.source === 'shop' && <span className="block text-[11px] font-normal text-slate-500">мало заказов — выкуп магазина</span>}</td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{pc(N.b, 0)}</td><td className={clsx(cell, 'text-right text-[11px] text-slate-500 font-mono')}>{fmt(N.delivered)} из {fmt(n)}</td></tr>
              {N.fbo.d + N.fbo.c > 0 && <tr><td className={clsx(cell, tl, 'pl-0')}>FBO</td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{pc(N.fbo.d / (N.fbo.d + N.fbo.c), 0)}</td><td className={clsx(cell, 'text-right text-[11px] text-slate-500 font-mono')}>{N.fbo.d} из {N.fbo.d + N.fbo.c}</td></tr>}
              {N.fbs.d + N.fbs.c > 0 && <tr><td className={clsx(cell, tl, 'pl-0')}>FBS</td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{pc(N.fbs.d / (N.fbs.d + N.fbs.c), 0)}</td><td className={clsx(cell, 'text-right text-[11px] text-slate-500 font-mono')}>{N.fbs.d} из {N.fbs.d + N.fbs.c}</td></tr>}
              <tr><td className={clsx(cell, tl, 'pl-0')}>Реклама за невыкупленные заказы</td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{rub(x.nb!.adsSold)}</td><td className={clsx(cell, 'text-right text-[11px] text-slate-500')}>на 1 проданную</td></tr>
              <tr><td className={clsx(cell, tl, 'pl-0')}>Логистика туда и обратно<span className="block text-[11px] text-slate-500">{N.afterShip} отказов после отгрузки, {N.logiSrc}</span></td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{rub(x.nb!.logiSold)}</td><td className={clsx(cell, 'text-right text-[11px] text-slate-500')}>на 1 проданную</td></tr>
              <tr className="font-semibold"><td className={clsx(cell, tl, 'pl-0')}>Невыкупы на 1 проданную</td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{rub(x.nb!.sold)}</td><td className={clsx(cell, 'text-right text-[11px] text-slate-500 font-mono')}>≈ {rub(x.nb!.month)} в мес.</td></tr>
            </tbody>
          </table>
          <div className="text-xs font-semibold mt-4 mb-1.5">Причины отмен <span className="font-normal text-slate-500">{fmt(N.cancelled)} шт</span></div>
          <div className="grid grid-cols-[minmax(120px,1.2fr)_2fr_auto] gap-x-2.5 gap-y-1.5 items-center text-xs">
            {NBG.map(([k, l, h, c]) => { const v = N.groups[k] ?? 0; return [
              <span key={k + 'l'} title={h}>{l}</span>,
              <span key={k + 'b'} className="relative h-3" title={`${l}: ${v} шт за 90 дн., ${pc(n ? v / n : 0, 0)} всех заказов`}><i className="absolute inset-y-0 left-0 rounded-r min-w-[2px]" style={{ width: `${v / nbMax * 100}%`, background: c }} /></span>,
              <span key={k + 'v'} className="font-mono text-right whitespace-nowrap">{v} шт <span className="text-slate-500">{pc(n ? v / n : 0, 0)}</span></span>]; })}
          </div>
          {cl.length > 0 && <>
            <div className="text-xs font-semibold mt-4 mb-1.5">Выкуп FBO по кластерам</div>
            <div className="grid grid-cols-[minmax(120px,1.2fr)_2fr_auto] gap-x-2.5 gap-y-1.5 items-center text-xs">
              {cl.map((c: any) => { const b = c.d / (c.d + c.c), low = b < N.b - 0.05; return [
                <span key={c.name + 'l'}>{c.name}</span>,
                <span key={c.name + 'b'} className="relative h-3" title={`${c.name}: выкуп ${pc(b, 0)}, ${c.d} из ${c.d + c.c} заказов FBO${low ? ' — ниже среднего' : ''}`}>
                  <i className="absolute inset-y-0 left-0 rounded-r min-w-[2px]" style={{ width: `${b * 100}%`, background: low ? '#b91c1c' : '#0D6B66' }} />
                  <i className="absolute -inset-y-0.5 w-0.5 bg-slate-700 rounded" style={{ left: `calc(${N.b * 100}% - 1px)` }} /></span>,
                <span key={c.name + 'v'} className={clsx('font-mono text-right whitespace-nowrap', low && 'text-red-700 font-semibold')}>{pc(b, 0)} <span className="text-slate-500 font-normal">{c.d}/{c.d + c.c}</span></span>]; })}
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">Черта — средний выкуп товара {pc(N.b, 0)}; красным — ниже среднего больше чем на 5 п.п.</p>
          </>}
        </>}
      </div>

      <div>
        <h3 className={h3}>Вне модели <span className="font-normal text-xs text-slate-500">факт за 90 дней</span></h3>
        {!r.out ? <p className="text-slate-500">Продаж за 90 дней нет.</p> : <>
          <table className="w-full"><tbody>
            <tr><td className={clsx(cell, tl, 'pl-0')}>Возвраты после покупки<span className="block text-[11px] text-slate-500">выручка минус возвращённая комиссия</span></td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{rub(r.out.returns, r.out.returns < 10 ? 1 : 0)}</td></tr>
            {r.out.items.map((i: any) => <tr key={i.key}><td className={clsx(cell, tl, 'pl-0')}>{i.label}</td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{rub(i.amount, i.amount < 10 ? 1 : 0)}</td></tr>)}
            <tr className="font-semibold"><td className={clsx(cell, tl, 'pl-0')}>Итого на 1 проданную</td><td className={clsx(cell, 'text-right font-mono whitespace-nowrap')}>{rub(x.out, (x.out ?? 0) < 10 ? 1 : 0)}</td></tr>
          </tbody></table>
          <p className="text-[11px] text-slate-500 mt-1.5">За 90 дней, {fmt(r.out.qty)} проданных шт. В прибыль модели не входит.</p>
        </>}
        <div className="mt-4 bg-white border border-slate-200 rounded-lg px-3 py-2">
          <div className="text-[11px] text-slate-500">Прибыль на 1 шт с невыкупами и вне модели</div>
          <div className={clsx('font-mono font-semibold text-base', neg(x.profitFact))}>{x.profitFact != null ? rub(x.profitFact) : '—'}</div>
          <div className="text-[11px] text-slate-500">модель {x.profit != null ? rub(x.profit) : '—'}{x.nb ? ` − невыкупы ${rub(x.nb.sold)}` : ''}{x.out != null ? ` − вне модели ${rub(x.out)}` : ''}</div>
        </div>
        <button className="mt-3 text-sm text-brand-700 hover:underline" onClick={() => onOpen(r.sku)}>Открыть карточку товара →</button>
      </div>
    </div>
  );
}
