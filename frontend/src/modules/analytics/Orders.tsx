// Лента заказов: прибыль каждого отправления, почему заказ в минусе и расходы вне заказов.
// Строка — отправление × товар; клик открывает панель справа (таблица остаётся видна, ↑ ↓ — соседний заказ, Esc — закрыть).
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import type { AnalyticsApi, Scheme } from './api';
import { PeriodPicker, Switch, addDays, dm, fmt, pc, rub, useNarrow } from './ui';

type Col = 'rev' | 'ret' | 'comm' | 'logi' | 'rlogi' | 'partner' | 'fine' | 'ads' | 'tax' | 'cost';
const COLS: { k: Col; l: string; full: string; h: string; g: string }[] = [
  { k: 'rev', l: 'Выручка', full: 'Выручка', h: 'реализация + баллы за скидки + программы партнёров', g: 'Продажа' },
  { k: 'ret', l: 'Возврат', full: 'Возврат', h: 'сторно выручки, если товар вернули', g: 'Продажа' },
  { k: 'comm', l: 'Комиссия', full: 'Комиссия Ozon', h: 'вознаграждение Ozon и его возврат', g: 'Ozon' },
  { k: 'logi', l: 'Логистика', full: 'Логистика и доставка', h: 'логистика и доставка до места выдачи', g: 'Ozon' },
  { k: 'rlogi', l: 'Обр. логист.', full: 'Обратная логистика', h: 'возвраты и невыкупы', g: 'Ozon' },
  { k: 'partner', l: 'Партнёры', full: 'Услуги партнёров', h: 'эквайринг, ПВЗ, drop-off, обработка возвратов', g: 'Ozon' },
  { k: 'fine', l: 'Штрафы', full: 'Штрафы и сборы', h: 'штрафы Ozon по этому отправлению', g: 'Ozon' },
  { k: 'ads', l: 'Реклама', full: 'Реклама', h: 'оплата за заказ — точно; клики — оценка: цена заказа × ставка товара (расход по РК ÷ выручка всех заказов товара за окно)', g: 'Реклама' },
  { k: 'tax', l: 'Налог', full: 'Налог', h: 'с оплаты покупателя', g: 'Налог и себест.' },
  { k: 'cost', l: 'Себест.', full: 'Себестоимость', h: 'себестоимость проданных штук', g: 'Налог и себест.' },
];
const WHY: [string, string][] = [['fine', 'Штраф'], ['promo', 'Акция'], ['ret', 'Возврат'], ['nopick', 'Невыкуп'], ['ads', 'Реклама > прибыли'], ['logi', 'Дальняя логистика']];
const TAG: Record<string, string> = {
  fine: 'bg-amber-100 text-amber-900', promo: 'bg-pink-100 text-pink-900', ret: 'bg-red-100 text-red-900', nopick: 'bg-orange-100 text-orange-900',
  cancel: 'bg-slate-100 text-slate-600', ads: 'bg-brand-100 text-brand-800', logi: 'bg-indigo-100 text-indigo-900', wait: 'bg-slate-100 text-slate-600',
};
const STATUS: Record<string, string> = { done: 'доставлен', return: 'возврат', nopick: 'невыкуп', cancel: 'отмена', wait: 'в пути' };

const Chev = ({ dir = 'right' }: { dir?: 'right' | 'left' }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={dir === 'left' ? { transform: 'rotate(180deg)' } : undefined}><path d="m9 6 6 6-6 6" /></svg>
);
const Cross = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>;
const Search = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>;

// строка ленты приходит компактной (см. service.orders) — разворачиваем в привычный вид
const expand = (x: any, skus: Record<string, { name: string; offer: string | null }>) => ({
  posting: x.p, orderNo: x.o, sku: x.s, name: skus[x.s]?.name ?? x.s, offer: skus[x.s]?.offer ?? null, day: x.d, scheme: x.sc, outcome: x.oc, qty: x.q, price: x.pr, ref: x.rf,
  actions: x.a ? [x.a] : [], col: Object.fromEntries(COLS.map((c, i) => [c.k, x.c[i]])), profit: x.pf, est: !!x.e, src: { cpo: !!x.src[0], ad: x.src[1], all: x.src[2] }, reasons: x.r,
});
const sgn = (v: number | null | undefined) => (v != null && v > 0.5 ? '+' : '') + rub(v);
const ctl = 'h-8 border border-slate-300 rounded-lg bg-white text-sm px-2.5 focus:outline-none focus:ring-2 focus:ring-brand-500/40 focus:border-brand-500';
const seg = 'inline-flex bg-slate-100 rounded-lg p-0.5 max-w-full overflow-x-auto';
const segB = (on: boolean) => clsx('h-7 px-2.5 rounded-md text-[12.5px] whitespace-nowrap transition-colors', on ? 'bg-white text-slate-900 font-semibold shadow-sm' : 'text-slate-600 hover:text-slate-900');

type Src = 'all' | 'ad' | 'organic' | 'unknown';
// источник: «оплата за заказ» — точно; клики Ozon по заказам не раскладывает, но если в этот день у товара
// все заказы рекламные (или ни одного) — источник тоже известен точно
const srcOf = (r: any): Exclude<Src, 'all'> => (r.src.cpo || (r.src.all > 0 && r.src.ad >= r.src.all) ? 'ad' : r.src.ad === 0 ? 'organic' : 'unknown');

const HATCH = { backgroundImage: 'repeating-linear-gradient(135deg, rgba(23,138,130,.35) 0 3px, transparent 3px 6px)' };
// части шкалы закрытия: исходы заказа
const PARTS: { k: string; l: string; of: (r: any) => boolean; cls: string; style?: object }[] = [
  { k: 'done', l: 'выкуплено', of: (r) => r.outcome === 'done', cls: 'bg-brand-500' },
  { k: 'lost', l: 'возвраты и невыкупы', of: (r) => r.outcome === 'return' || r.outcome === 'nopick', cls: 'bg-orange-300' },
  { k: 'cancel', l: 'отмены', of: (r) => r.outcome === 'cancel', cls: 'bg-slate-300' },
  { k: 'wait', l: 'в пути', of: (r) => r.est, cls: '', style: HATCH },
];

export default function Orders({ api, from, to, scheme, onPeriod, onScheme }: { api: AnalyticsApi; from: string; to: string; scheme: Scheme; onPeriod: (from: string, to: string) => void; onScheme: (s: Scheme) => void }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [sku, setSku] = useState('');
  const [src, setSrc] = useState<Src>('all');
  const [out, setOut] = useState<'all' | 'plus' | 'minus' | 'wait'>('all');
  const [why, setWhy] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(300);
  const [sel, setSel] = useState<string | null>(null);
  const [shopOpen, setShopOpen] = useState(false);
  // реклама за клики: в заказах или отдельно, окно ставки — запоминаются в браузере
  const [clicks, setClicks] = useState(() => localStorage.getItem('analytics.orders.clicks') !== '0');
  const [win, setWin] = useState(() => { const v = Number(localStorage.getItem('analytics.orders.win')); return [7, 14, 30].includes(v) ? v : 14; });
  const [expl, setExpl] = useState(false);
  const narrow = useNarrow();
  useEffect(() => { localStorage.setItem('analytics.orders.clicks', clicks ? '1' : '0'); localStorage.setItem('analytics.orders.win', String(win)); }, [clicks, win]);
  const adsQ = { win, clicks: (clicks ? 1 : 0) as 0 | 1 };

  useEffect(() => {
    let live = true; setBusy(true); setErr('');
    api.orders({ from, to, ...adsQ }).then((d: any) => live && setData({ ...d, rows: d.rows.map((x: any) => expand(x, d.skus)) })).catch((e: any) => live && setErr(e.message)).finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [from, to, clicks, win]);

  const all: any[] = data?.rows ?? [];
  const skus = useMemo(() => { const m = new Map<string, { name: string; offer: string | null }>(); for (const r of all) m.set(r.sku, { name: r.name, offer: r.offer }); return [...m].sort((a, b) => a[1].name.localeCompare(b[1].name, 'ru')); }, [data]);
  const pass = (r: any, skip?: string) => {
    if (scheme !== 'all' && r.scheme !== scheme) return false;
    if (q && !`${r.posting} ${r.orderNo} ${r.name} ${r.offer ?? ''} ${r.sku}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (skip !== 'sku' && sku && r.sku !== sku) return false;
    if (skip !== 'src' && src !== 'all' && srcOf(r) !== src) return false;
    if (skip !== 'out' && out !== 'all' && !(out === 'wait' ? r.est : out === 'plus' ? !r.est && r.profit >= 0 : !r.est && r.profit < 0)) return false;
    if (skip !== 'why' && why.size && ![...why].every((k) => r.reasons.some((x: any) => x.k === k))) return false;
    return true;
  };
  const rows = useMemo(() => all.filter((r) => pass(r)), [data, q, sku, src, out, why, scheme]);
  const t = useMemo(() => {
    const s = { n: rows.length, wait: 0, profit: 0, mp: 0, mc: 0, parts: PARTS.map((x) => ({ ...x, n: 0, pf: 0 })) };
    for (const r of rows) {
      s.profit += r.profit; if (r.col.cost < -0.5) { s.mp += r.profit; s.mc -= r.col.cost; } if (r.est) s.wait++;
      const pt = s.parts.find((x) => x.of(r)); if (pt) { pt.n++; pt.pf += r.profit; }
    }
    return s;
  }, [rows]);
  const shop: any[] = data?.shop ?? [];
  const shopSum = shop.reduce((a, x) => a + x.amount, 0);
  const filtered = !!(q || sku || src !== 'all' || out !== 'all' || why.size);
  // итог магазина — всегда по всем заказам периода: расходы вне заказов не делятся по фильтрам
  const part = filtered || scheme !== 'all';
  const full = useMemo(() => all.reduce((a, r) => a + r.profit, 0), [data]);
  const anyWait = useMemo(() => all.some((r) => r.est), [data]);
  const reset = () => { setQ(''); setSku(''); setSrc('all'); setOut('all'); setWhy(new Set()); };

  // ↑ ↓ — соседний заказ, Esc — закрыть панель
  const ids = rows.map((r) => r.posting + '|' + r.sku);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!sel) return;
      if (e.key === 'Escape') { setSel(null); return; }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !(e.target as HTMLElement)?.matches?.('input,select,textarea')) {
        e.preventDefault(); const i = ids.indexOf(sel); const n = ids[Math.min(ids.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (n) { setSel(n); document.querySelector(`[data-row="${CSS.escape(n)}"]`)?.scrollIntoView({ block: 'nearest' }); }
      }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [sel, ids.join(',')]);
  const step = (d: number) => { const i = ids.indexOf(sel ?? ''); const n = ids[Math.min(ids.length - 1, Math.max(0, i + d))]; if (n) setSel(n); };

  if (!data) return <div className="bg-white rounded-xl border border-slate-200 p-5 text-sm text-slate-500">{err ? <span className="text-red-700">{err}</span> : 'Собираю заказы… Первый раз модуль загружает отправления Ozon за весь период — это может занять пару минут.'}</div>;

  const selRow = sel ? all.find((r) => r.posting + '|' + r.sku === sel) : null;
  const cnt = (k: string) => all.filter((r) => pass(r, 'why') && r.reasons.some((x: any) => x.k === k)).length;
  const th0 = 'sticky z-10 bg-slate-50 text-slate-500 font-medium text-[11px] px-2 py-1.5 whitespace-nowrap border-b border-slate-200';
  const th = th0 + ' text-right';
  const groups: { g: string; n: number }[] = []; for (const c of COLS) { const g = groups[groups.length - 1]; if (g && g.g === c.g) g.n++; else groups.push({ g: c.g, n: 1 }); }
  const sep = (i: number) => i === 0 || COLS[i - 1].g !== COLS[i].g;

  return (
    <div className={clsx('transition-opacity', busy && 'opacity-60')}>
      <div className="bg-white rounded-xl border border-slate-200 min-w-0">
        {/* фильтры: 1) схема и период, 2) поиск, товар, источник, 3) исход и причины */}
        <div className="p-3 border-b border-slate-200 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className={seg} role="group" aria-label="Схема">
              {([['all', 'FBO + FBS'], ['FBO', 'FBO'], ['FBS', 'FBS']] as [Scheme, string][]).map(([k, l]) => <button key={k} className={segB(scheme === k)} aria-pressed={scheme === k} onClick={() => onScheme(k)}>{l}</button>)}
            </div>
            <span className="hidden sm:block w-px h-6 bg-slate-200 mx-1" aria-hidden="true" />
            <PeriodPicker from={from} to={to} onChange={onPeriod} sm />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative w-full sm:w-auto"><span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"><Search /></span>
              <input className={clsx(ctl, 'pl-8 w-full sm:w-[280px]')} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Отправление, заказ, товар или артикул" aria-label="Поиск по отправлению или товару" /></label>
            <select className={clsx(ctl, 'w-full sm:w-auto sm:max-w-[280px]')} value={sku} onChange={(e) => setSku(e.target.value)} aria-label="Товар">
              <option value="">Все товары</option>{skus.map(([k, v]) => <option key={k} value={k}>{v.name}{v.offer ? ` · ${v.offer}` : ''}</option>)}
            </select>
            <div className={seg} role="group" aria-label="Источник заказа" title="«Оплата за заказ» — точно. Клики Ozon по заказам не раскладывает: «Реклама» и «Органика» — дни, когда все заказы товара были рекламными или ни одного; остальное — «Не определить»">
              {([['all', 'Все'], ['ad', 'Реклама'], ['organic', 'Органика'], ['unknown', 'Не определить']] as [Src, string][]).map(([k, l]) => <button key={k} className={segB(src === k)} aria-pressed={src === k} onClick={() => setSrc(k)}>{l}</button>)}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className={clsx(seg, 'mr-2')} role="group" aria-label="Исход">
              {([['all', 'Все'], ['plus', 'В плюсе'], ['minus', 'В минусе'], ['wait', 'Ждут начислений']] as const).map(([k, l]) => <button key={k} className={segB(out === k)} aria-pressed={out === k} onClick={() => setOut(k)}>{l}</button>)}
            </div>
            <span className="text-[12px] text-slate-500 mr-1">Причина</span>
            {WHY.map(([k, l]) => { const on = why.has(k); return (
              <button key={k} aria-pressed={on} onClick={() => setWhy((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; })}
                className={clsx('h-7 px-2.5 rounded-full border text-[12.5px] inline-flex items-center gap-1.5 transition-colors', on ? 'bg-brand-600 border-brand-600 text-white' : 'bg-white border-slate-300 text-slate-700 hover:border-slate-400')}>
                {l}<span className="font-mono text-[11px] opacity-70">{cnt(k)}</span></button>); })}
            {filtered && <button className="text-[12.5px] text-brand-700 underline decoration-brand-700/30 underline-offset-2 hover:decoration-brand-700 ml-2" onClick={reset}>Сбросить фильтры</button>}
          </div>
        </div>

        {/* шкала закрытия: под каждым отрезком — его заказы и прибыль; справа — итог с прогнозом */}
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-end gap-x-6 gap-y-3">
          <div className="flex-1 min-w-0 w-full sm:w-auto sm:min-w-[320px]">
            <div className="text-[12px] text-slate-500 mb-1.5"><b className="font-mono text-slate-900">{fmt(t.n)}</b> {t.n % 10 === 1 && t.n % 100 !== 11 ? 'заказ' : 'заказов'}{t.wait ? <> · закрыто <b className="font-mono text-slate-900">{fmt(t.n - t.wait)}</b>, прибыль по ним — факт; по заказам в пути — прогноз по выкупу товара</> : ' · все закрыты, прибыль — факт'}</div>
            {narrow ? <>
              <div className="flex gap-[2px]">{t.parts.filter((x) => x.n > 0).map((x) => <div key={x.k} className={clsx('h-2 rounded-sm', x.cls)} style={{ flex: `${x.n} 1 0`, ...x.style }} />)}</div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 mt-2">{t.parts.filter((x) => x.n > 0).map((x) => (
                <div key={x.k} className="min-w-0">
                  <div className="text-[12px] text-slate-500 flex items-center gap-1.5"><i className={clsx('w-2.5 h-2.5 rounded-sm shrink-0', x.cls)} style={x.style} />{x.l} <b className="font-mono text-slate-900">{fmt(x.n)}</b></div>
                  <div className={clsx('font-mono text-[14px] font-semibold whitespace-nowrap', x.pf < -0.5 ? 'text-red-700' : 'text-slate-900')}>{x.k === 'wait' ? '≈ ' : ''}{sgn(x.pf)}</div>
                </div>))}</div>
            </> : <div className="flex gap-[2px]">
              {t.parts.filter((x) => x.n > 0).map((x) => (
                <div key={x.k} style={{ flex: `${x.n} 1 0`, minWidth: 96 }}>
                  <div className={clsx('h-2 rounded-sm', x.cls)} style={x.style} />
                  <div className="mt-1.5 text-[12px] text-slate-500 truncate">{x.l} <b className="font-mono text-slate-900">{fmt(x.n)}</b></div>
                  <div className={clsx('font-mono text-[14px] font-semibold whitespace-nowrap', x.pf < -0.5 ? 'text-red-700' : 'text-slate-900')}>{x.k === 'wait' ? '≈ ' : ''}{sgn(x.pf)}</div>
                </div>))}
            </div>}
          </div>
          <div className="w-full sm:w-auto sm:shrink-0 sm:text-right text-[13px] text-slate-600 sm:border-l border-slate-200 sm:pl-6 space-y-1 max-sm:pt-2 max-sm:border-t">
            <div>прибыль заказов <b className={clsx('font-mono text-[18px]', t.profit < 0 ? 'text-red-700' : 'text-slate-900')}>{t.wait ? '≈ ' : ''}{sgn(t.profit)}</b>{t.mc > 0 && <span title="прибыль заказов с себестоимостью ÷ их себестоимость"> · маржа <b className="font-mono text-slate-900">{pc(t.mp / t.mc, 0)}</b></span>}</div>
            {/* расходы вне заказов к заказам не относятся: с фильтрами (и схемой) итог магазина — по всем заказам периода, отдельно */}
            {part && <div className="text-[12.5px] text-slate-400">с фильтрами — только отобранные заказы</div>}
            <div className={clsx(part && 'text-[12.5px] text-slate-500')}>{part && 'весь магазин за период: '}<span className="relative">вне заказов <button className="font-mono text-brand-700 underline decoration-brand-700/30 underline-offset-2 hover:decoration-brand-700" onClick={() => setShopOpen((v) => !v)} aria-expanded={shopOpen}>{rub(shopSum)}</button>
              {shopOpen && <ShopPop shop={shop} sum={shopSum} onClose={() => setShopOpen(false)} />}</span>
              {' · '}итог магазина <b className={clsx('font-mono', full + shopSum < 0 ? 'text-red-700' : 'text-slate-900')}>{anyWait ? '≈ ' : ''}{sgn(full + shopSum)}</b></div>
            <div className="flex sm:justify-end flex-wrap items-center gap-x-3 gap-y-1.5 pt-1">
              <label className="inline-flex items-center gap-2 text-[12.5px] text-slate-700 cursor-pointer select-none"><Switch on={clicks} onChange={setClicks} label="Клики в заказах" />Клики в заказах</label>
              <span className="inline-flex items-center gap-1.5 text-[12.5px] text-slate-600" title="За сколько дней до заказа считать ставку рекламы товара">окно
                <span className={seg} role="group" aria-label="Окно ставки рекламы">{[7, 14, 30].map((w) => <button key={w} className={clsx(segB(win === w), 'h-6 px-2', !clicks && 'opacity-50 cursor-default')} aria-pressed={win === w} disabled={!clicks} onClick={() => setWin(w)}>{w} дн.</button>)}</span></span>
              <button className="text-[12.5px] text-brand-700 underline decoration-brand-700/30 underline-offset-2 hover:decoration-brand-700" onClick={() => setExpl((v) => !v)} aria-expanded={expl}>{expl ? 'скрыть расчёт' : 'как считается'}</button>
            </div>
          </div>
        </div>
        {expl && data.ads && <AdsCalc ads={data.ads} onClicks={() => setClicks(true)} />}

        {/* лента; на телефоне — список, касание открывает панель заказа */}
        {narrow ? <div>
          <ul className="divide-y divide-slate-100">
            {rows.slice(0, limit).map((r) => { const id = r.posting + '|' + r.sku; const s = srcOf(r); return (
              <li key={id}><button type="button" onClick={() => setSel(id)} className={clsx('w-full text-left px-3 py-2.5 flex gap-3 active:bg-slate-50', sel === id && 'bg-brand-50')}>
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-[13.5px] leading-snug line-clamp-2">{r.name}{r.qty > 1 ? ` ×${r.qty}` : ''}</div>
                  <div className="text-[11.5px] text-slate-500 mt-0.5"><span className="font-mono">{dm(r.day)}</span> · {r.scheme} · {STATUS[r.outcome]}</div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1"><SrcCell r={r} s={s} />{r.reasons.map((x: any) => <span key={x.k} className={clsx('inline-flex items-center h-5 px-1.5 rounded text-[11px] font-medium', TAG[x.k])}>{x.t}</span>)}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className={clsx('font-mono font-semibold text-[14px] whitespace-nowrap', r.profit < 0 ? 'text-red-700' : 'text-green-700')}>{r.est && <span className="text-slate-400 font-normal">≈ </span>}{sgn(r.profit)}</div>
                  <div className="font-mono text-[11.5px] text-slate-500 whitespace-nowrap">{rub(r.price * r.qty)}</div>
                  {r.col.cost < -0.5 && <div className="font-mono text-[11px] text-slate-400 whitespace-nowrap">маржа {pc(r.profit / -r.col.cost, 0)}</div>}
                </div>
              </button></li>); })}
          </ul>
          {rows.length === 0 && <p className="py-10 px-4 text-center text-sm text-slate-500">Под фильтры не попал ни один заказ. {filtered && <button className="text-brand-700 underline underline-offset-2" onClick={reset}>Сбросить фильтры</button>}</p>}
          {rows.length > limit && <div className="p-3 text-center border-t border-slate-100"><button className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-sm" onClick={() => setLimit((l) => l + 300)}>Показать ещё {fmt(Math.min(300, rows.length - limit))} из {fmt(rows.length - limit)}</button></div>}
        </div> : <div className="overflow-auto max-h-[72vh] thin">
          <table className="min-w-full border-separate border-spacing-0 text-[12.5px]">
            <thead>
              <tr>{/* группы колонок */}
                <th className={clsx(th0, 'top-0 left-0 z-30')} style={{ minWidth: 64 }} /><th className={clsx(th0, 'top-0 left-[64px] z-30')} /><th className={clsx(th, 'top-0')} colSpan={3} />
                {groups.map((g) => <th key={g.g} colSpan={g.n} className={clsx(th, 'top-0 text-center text-[10.5px] uppercase tracking-wider font-semibold text-brand-700 border-l border-slate-100')}>{g.g}</th>)}
                <th className={clsx(th, 'top-0 border-l border-slate-100')} colSpan={3} />
              </tr>
              <tr>
                <th className={clsx(th0, 'top-[27px] left-0 z-30 text-left')}>Дата</th>
                <th className={clsx(th0, 'top-[27px] left-[64px] z-30 text-left')} style={{ minWidth: 240 }}>Отправление · товар</th>
                <th className={clsx(th0, 'top-[27px] text-left pl-3.5')}>Схема</th><th className={clsx(th0, 'top-[27px] text-left')}>Источник</th><th className={clsx(th, 'top-[27px]')}>Цена</th>
                {COLS.map((c, i) => <th key={c.k} className={clsx(th, 'top-[27px]', sep(i) && 'border-l border-slate-100')} title={c.h}>{c.l}</th>)}
                <th className={clsx(th, 'top-[27px] border-l border-slate-100')}>Прибыль</th><th className={clsx(th, 'top-[27px]')} title="маржа от себестоимости: прибыль заказа ÷ себестоимость (прибыль = цена − себестоимость − комиссии, логистика, реклама, штрафы Ozon − налог)">Маржа</th><th className={clsx(th0, 'top-[27px] text-left')}>Почему</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => { const id = r.posting + '|' + r.sku; const on = sel === id; const s = srcOf(r); return (
                <tr key={id} data-row={id} tabIndex={0} onClick={() => setSel(on ? null : id)} onKeyDown={(e) => e.key === 'Enter' && setSel(on ? null : id)}
                  className={clsx('group cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400 focus-visible:-outline-offset-2', on ? '[&>td]:bg-brand-50' : '[&>td]:bg-white hover:[&>td]:bg-slate-50')}>
                  <td className="sticky left-0 z-[5] px-2 py-1.5 border-b border-slate-100 font-mono text-slate-500 whitespace-nowrap" style={{ minWidth: 64 }}>{dm(r.day)}</td>
                  <td className="sticky left-[64px] z-[5] px-2 py-1.5 border-b border-slate-100 shadow-[1px_0_0_#f1f5f9]" style={{ minWidth: 240, maxWidth: 240 }}>
                    <div className="truncate font-medium" title={r.name}>{r.name}{r.qty > 1 ? ` ×${r.qty}` : ''}</div>
                    <div className="font-mono text-[11px] text-slate-400 truncate">{r.posting}</div></td>
                  <td className="px-2 pl-3.5 py-1.5 border-b border-slate-100 text-slate-500">{r.scheme}</td>
                  <td className="px-2 py-1.5 border-b border-slate-100 whitespace-nowrap"><SrcCell r={r} s={s} /></td>
                  <td className="px-2 py-1.5 border-b border-slate-100 text-right font-mono whitespace-nowrap">{rub(r.price * r.qty)}{r.ref && r.actions.length > 0 && r.price < r.ref - 0.5 ? <div className="text-[11px] text-slate-400 line-through">{rub(r.ref * r.qty)}</div> : null}</td>
                  {COLS.map((c, i) => { const v = r.col[c.k]; return <td key={c.k} className={clsx('px-2 py-1.5 border-b border-slate-100 text-right font-mono whitespace-nowrap', sep(i) && 'border-l border-l-slate-100', Math.abs(v) < 0.5 ? 'text-slate-300' : v < 0 ? 'text-red-700' : '')}>{Math.abs(v) < 0.5 ? '—' : rub(v)}</td>; })}
                  <td className={clsx('px-2 py-1.5 border-b border-slate-100 border-l border-l-slate-100 text-right font-mono font-semibold whitespace-nowrap', r.profit < 0 ? 'text-red-700' : 'text-green-700')}>{r.est && <span className="text-slate-400 font-normal" title="начислений ещё нет — прогноз">≈ </span>}{sgn(r.profit)}</td>
                  <td className={clsx('px-2 py-1.5 border-b border-slate-100 text-right font-mono whitespace-nowrap', r.col.cost < -0.5 ? (r.profit < 0 ? 'text-red-700' : 'text-slate-700') : 'text-slate-300')}>{r.col.cost < -0.5 ? <>{r.est && <span className="text-slate-400">≈ </span>}{pc(r.profit / -r.col.cost, 0)}</> : '—'}</td>
                  <td className="px-2 py-1.5 border-b border-slate-100"><Tags r={r} /></td>
                </tr>); })}
              {rows.length === 0 && <tr><td colSpan={COLS.length + 8} className="py-10 text-center text-slate-500">Под фильтры не попал ни один заказ. {filtered && <button className="text-brand-700 underline underline-offset-2" onClick={reset}>Сбросить фильтры</button>}</td></tr>}
            </tbody>
          </table>
          {rows.length > limit && <div className="p-3 text-center"><button className="h-8 px-3 rounded-lg border border-slate-300 bg-white hover:border-slate-400 text-sm" onClick={() => setLimit((l) => l + 300)}>Показать ещё {fmt(Math.min(300, rows.length - limit))} из {fmt(rows.length - limit)}</button></div>}
        </div>}
      </div>
      <p className="text-xs text-slate-500 mt-2 leading-5 max-w-5xl">Строка — отправление. Суммы со знаком: «+» пришло, «−» ушло. <b>Реклама:</b> «оплата за заказ» — точно по заказу; клики Ozon по заказам не раскладывает — заказ получает цену × ставку товара за {win} дн. (оценка, подробнее — «как считается»). <b>Вне заказов</b> — то, что Ozon начисляет на магазин или поставку: кросс-докинг, размещение, подписки, отзывы, «оплата за заказ — все товары», а также {clicks ? 'разница между расходом за клики и отнесённым на заказы' : 'весь расход за клики'}. Заказ «в пути» посчитан по прогнозу — начисления придут после доставки.</p>

      <Drawer api={api} row={selRow} adsQ={adsQ} onClose={() => setSel(null)} onStep={step} />
    </div>
  );
}

function SrcCell({ r, s }: { r: any; s: string }) {
  if (r.src.cpo) return <span className="inline-flex items-center gap-1.5 text-[12px] text-slate-700"><i className="w-[7px] h-[7px] rounded-sm bg-[#0A6F67]" />оплата за заказ</span>;
  if (s === 'ad') return <span className="inline-flex items-center gap-1.5 text-[12px] text-slate-700" title="в этот день все заказы товара пришли с рекламы за клики"><i className="w-[7px] h-[7px] rounded-sm bg-[#0A9A8E]" />клики</span>;
  if (s === 'organic') return <span className="inline-flex items-center gap-1.5 text-[12px] text-slate-700" title="в этот день у товара не было рекламных заказов"><i className="w-[7px] h-[7px] rounded-sm bg-[#EB6834]" />органика</span>;
  return <span className="inline-flex items-center gap-1.5 text-[12px] text-slate-500" title={`Ozon не говорит, какой именно заказ рекламный: в этот день у товара ${r.src.ad} рекламных из ${r.src.all}`}><i className="w-[7px] h-[7px] rounded-sm bg-gradient-to-r from-[#0A9A8E] to-[#EB6834]" />{r.src.ad} из {r.src.all} рекл.</span>;
}
function Tags({ r }: { r: any }) {
  if (!r.reasons.length) return <span className="text-[11.5px] text-slate-400">—</span>;
  return <div className="flex gap-1 whitespace-nowrap">{r.reasons.map((x: any) => <span key={x.k} className={clsx('inline-flex items-center h-5 px-1.5 rounded text-[11.5px] font-medium', TAG[x.k])}>{x.t}</span>)}</div>;
}

function ShopPop({ shop, sum, onClose }: { shop: any[]; sum: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const k = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); }; setTimeout(() => window.addEventListener('click', k)); return () => window.removeEventListener('click', k); }, []);
  return (
    <div ref={ref} className="z-40 bg-white border border-slate-200 rounded-xl shadow-lg p-3 text-[12.5px] text-left max-sm:fixed max-sm:inset-x-3 max-sm:bottom-3 max-sm:max-h-[70vh] max-sm:overflow-auto max-sm:shadow-2xl sm:absolute sm:top-6 sm:left-0 sm:w-[400px] sm:max-w-[90vw]">
      <div className="flex justify-between font-semibold mb-1"><span>Расходы вне заказов</span><span className={clsx('font-mono', sum < 0 && 'text-red-700')}>{rub(sum, 2)}</span></div>
      {shop.length ? shop.map((x) => <div key={x.key} className="flex justify-between gap-4 py-0.5"><span className="text-slate-600">{x.label}</span><span className={clsx('font-mono', x.amount < 0 && 'text-red-700')}>{rub(x.amount, 2)}</span></div>) : <p className="text-slate-500">За период таких начислений нет.</p>}
      <p className="text-[11.5px] text-slate-500 mt-2">Ozon начисляет их на магазин или поставку, а не на заказ, — по заказам не распределяем. Период — по дате начисления.</p>
    </div>
  );
}

// «Как считается»: реклама за клики по товарам и дням заказа, сверка с расходом и пример
function AdsCalc({ ads, onClicks }: { ads: any; onClicks: () => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const W = ads.win as number;
  const resid = ads.alloc - ads.spend;
  const tog = (s: string) => setOpen((o) => { const n = new Set(o); if (n.has(s)) n.delete(s); else n.add(s); return n; });
  const th = 'px-2 py-1.5 text-right font-medium text-[11px] text-slate-500 border-b border-slate-200 whitespace-nowrap align-bottom';
  const td = 'px-2 py-1.5 text-right font-mono border-b border-slate-100 whitespace-nowrap';
  if (!ads.clicks) return (
    <div className="px-4 py-3 border-b border-slate-200 text-[12.5px] text-slate-600">
      Клики сейчас не в заказах: весь расход за клики <b className="font-mono text-slate-900">{rub(ads.spend)}</b> стоит во «вне заказов» строкой «Реклама: оплата за клик», прибыль заказов — без него.{' '}
      <button className="text-brand-700 underline decoration-brand-700/30 underline-offset-2 hover:decoration-brand-700" onClick={onClicks}>Включить клики в заказах</button>
    </div>);
  const n = ads.skus.reduce((a: number, s: any) => a + s.n, 0), rev = ads.skus.reduce((a: number, s: any) => a + s.rev, 0);
  return (
    <div className="px-4 py-3 border-b border-slate-200 space-y-3">
      <p className="text-[12.5px] text-slate-600 max-w-4xl">Клики на заказ = цена заказа × <b>ставка товара</b>. Ставка = расход по всем рекламным кампаниям товара за {W} дн. до даты заказа ÷ выручка всех заказов товара (реклама + органика) за те же дни. Нажмите на товар — расчёт по дням.</p>
      <div className="overflow-x-auto thin">
        <table className="min-w-full border-separate border-spacing-0 text-[12px]">
          <thead><tr>
            <th className={clsx(th, 'text-left')}>Товар / день заказа</th><th className={th}>Заказов</th><th className={th}>Выручка заказов</th>
            <th className={th}>Расход по РК<br />за окно</th><th className={th}>Выручка товара<br />за окно</th><th className={th}>Ставка =<br />расход ÷ выручка</th><th className={th}>На заказы =<br />выручка × ставка</th>
          </tr></thead>
          <tbody>
            {ads.skus.map((s: any) => { const o = open.has(s.sku); return (
              <Fragment key={s.sku}>
                <tr tabIndex={0} aria-expanded={o} onClick={() => tog(s.sku)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), tog(s.sku))} className="cursor-pointer hover:[&>td]:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400 focus-visible:-outline-offset-2">
                  <td className="px-2 py-1.5 border-b border-slate-100 text-left"><span className={clsx('inline-block w-3 text-slate-400 transition-transform', o && 'rotate-90')} aria-hidden="true">▸</span> {s.name}</td>
                  <td className={td}>{fmt(s.n)}</td><td className={td}>{rub(s.rev)}</td><td className={clsx(td, 'text-slate-300')}>—</td><td className={clsx(td, 'text-slate-300')}>—</td>
                  <td className={td}>{pc(s.rev ? s.alloc / s.rev : 0, 1)}<span className="text-slate-400 text-[11px]"> ср.</span></td><td className={clsx(td, 'font-semibold')}>{rub(s.alloc)}</td>
                </tr>
                {o && s.days.map((d: any) => (
                  <tr key={d.d} className="[&>td]:bg-slate-50/70 text-slate-600">
                    <td className="px-2 py-1 pl-6 border-b border-slate-100 text-left text-[11.5px]">{dm(d.d)} <span className="text-slate-400">· окно {dm(addDays(d.d, -(d.w - 1)))}–{dm(d.d)}{d.how === 'wide' ? ' (мало заказов — 30 дн.)' : d.how === 'shop' ? ' (ставка магазина)' : ''}</span></td>
                    <td className={td}>{fmt(d.n)}</td><td className={td}>{rub(d.rev)}</td><td className={td}>{rub(d.sp)}</td><td className={td}>{rub(d.r)}</td><td className={td}>{pc(d.t, 1)}</td><td className={td}>{rub(d.alloc)}</td>
                  </tr>))}
              </Fragment>); })}
            <tr className="font-semibold"><td className="px-2 py-1.5 text-left">Итого на заказы</td><td className={clsx(td, 'border-b-0')}>{fmt(n)}</td><td className={clsx(td, 'border-b-0')}>{rub(rev)}</td><td /><td /><td /><td className={clsx(td, 'border-b-0')}>{rub(ads.alloc)}</td></tr>
          </tbody>
        </table>
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-[12.5px] max-w-[480px]">
        <span>Расход за клики за период (статистика РК)</span><b className="font-mono text-right">{rub(ads.spend)}</b>
        <span>Отнесено на заказы</span><b className="font-mono text-right">{rub(ads.alloc)}</b>
        <span className="border-t border-slate-200 pt-1">Разница по времени → «вне заказов»</span><b className={clsx('font-mono text-right border-t border-slate-200 pt-1', resid < -0.5 && 'text-red-700')}>{sgn(resid)}</b>
      </div>
      <p className="text-[11.5px] text-slate-500 max-w-4xl">{resid < -0.5 ? 'Минус: реклама дорожала, ставка за окно ещё помнит дешёвые дни — часть расхода на заказы не легла.' : resid > 0.5 ? 'Плюс: реклама дешевела, ставка за окно ещё помнит дорогие дни — на заказы легло больше, чем потрачено за период.' : 'Расход за период полностью лёг на заказы.'} Отмены и невыкупы тоже получают свою долю.</p>
      <div className="text-[12.5px] text-slate-700 leading-relaxed max-w-4xl">
        <div className="font-semibold text-slate-900 mb-1">Как читать (окно {W} дн.)</div>
        <ul className="list-disc pl-5 space-y-1">
          <li><b>Пример.</b> Заказ на 1 000 ₽. За {W} дн. до него реклама этого товара стоила 20 000 ₽, а все заказы товара — и с рекламы, и органические — принесли 160 000 ₽. Ставка 20 000 ÷ 160 000 = 12,5%. Клики на заказ: 1 000 × 12,5% = <b>125 ₽</b>. Заказ за 500 ₽ того же дня получит 62,5 ₽.</li>
          <li><b>Почему не всем поровну и не только рекламным.</b> Ozon не говорит, какой именно заказ пришёл с клика, поэтому долю получает каждый заказ товара — пропорционально цене. В сумме по товару выходит ровно его расход за окно.</li>
          <li><b>Сверка.</b> Расход за клики за период = на заказах + разница по времени. Разница стоит во «вне заказов», поэтому итог магазина не зависит ни от окна, ни от переключателя — меняется только, где лежит реклама.</li>
          <li><b>Окно.</b> 7 дн. быстрее реагирует на смену ставок, но скачет от разовых всплесков расхода; 30 дн. ровнее, но долго помнит распродажи и старые ставки. Чем ближе разница по времени к нулю, тем точнее окно повторяет реальный расход.</li>
        </ul>
      </div>
    </div>
  );
}

// Панель заказа справа: что произошло, раскладка как в отчёте Ozon, хронология
function Drawer({ api, row, adsQ, onClose, onStep }: { api: AnalyticsApi; row: any; adsQ: { win: number; clicks: 0 | 1 }; onClose: () => void; onStep: (d: number) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!row) return; let live = true; setD(null); setErr('');
    api.order(row.posting, adsQ).then((x: any) => live && setD(x)).catch((e: any) => live && setErr(e.message));
    return () => { live = false; };
  }, [row?.posting, row?.sku, adsQ.win, adsQ.clicks]);
  const x = d && d.sku === row?.sku ? d : null;
  const r = x ?? row;
  return (
    <aside aria-label="Заказ" aria-hidden={!row} className={clsx('fixed top-0 right-0 bottom-0 z-50 w-[min(540px,100vw)] bg-white border-l border-slate-200 shadow-[-12px_0_32px_-12px_rgba(18,26,26,.18)] flex flex-col transition-transform duration-200 ease-out', row ? 'translate-x-0' : 'translate-x-[105%]')}>
      {r && <>
        <div className="flex items-center justify-between gap-3 px-5 h-12 border-b border-slate-200 shrink-0">
          <span className="text-sm font-semibold font-mono truncate">{r.posting}</span>
          <span className="flex items-center gap-1">
            <button className="h-8 w-8 grid place-items-center rounded-md hover:bg-slate-100" onClick={() => onStep(-1)} aria-label="Предыдущий заказ"><Chev dir="left" /></button>
            <button className="h-8 w-8 grid place-items-center rounded-md hover:bg-slate-100" onClick={() => onStep(1)} aria-label="Следующий заказ"><Chev /></button>
            <button className="h-8 w-8 grid place-items-center rounded-md hover:bg-slate-100 ml-1" onClick={onClose} aria-label="Закрыть"><Cross /></button>
          </span>
        </div>
        <div className="overflow-auto thin px-5 py-4 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0"><div className="font-semibold leading-snug">{r.name}{r.qty > 1 ? ` × ${r.qty}` : ''}</div>
              <div className="text-[12px] text-slate-500 mt-0.5">{dm(r.day)} · {r.scheme} · {STATUS[r.outcome]}{r.offer ? ` · арт. ${r.offer}` : ''} · заказ {r.orderNo}</div>
              <div className="text-[12px] text-slate-500">Продано по {rub(r.price)}{r.actions.length ? ` · акции: ${r.actions.join(', ')}` : ''}{r.clusterFrom && r.clusterTo ? ` · ${r.clusterFrom === r.clusterTo ? `кластер ${r.clusterTo}` : `${r.clusterFrom} → ${r.clusterTo}`}` : ''}</div></div>
            <div className="text-right shrink-0"><div className={clsx('font-mono text-xl font-semibold', r.profit < 0 ? 'text-red-700' : 'text-green-700')}>{r.est ? '≈ ' : ''}{sgn(r.profit)}</div><div className="text-[11px] text-slate-500">{r.est ? 'прогноз' : 'прибыль заказа'}</div></div>
          </div>
          <WhyList r={r} />
          {err ? <p className="text-sm text-red-700">{err}</p> : !x ? <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="h-5 rounded bg-slate-100 animate-pulse" style={{ width: `${90 - i * 9}%` }} />)}</div> : <>
            <div className="border border-slate-200 rounded-lg px-4 py-3"><Statement x={x} /></div>
            <div><div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2">Хронология</div>
              <ol className="space-y-1.5">{x.events.map((e: any, i: number) => (
                <li key={i} className="flex items-baseline gap-2.5 text-[12.5px]"><i className={clsx('w-[7px] h-[7px] rounded-full shrink-0 translate-y-[-1px]', e.bad ? 'bg-red-600' : e.date ? 'bg-brand-600' : 'bg-slate-300')} />
                  <span className="font-mono text-slate-400 w-10 shrink-0">{e.date ? dm(e.date) : '··'}</span><span className={e.bad ? 'text-red-700' : 'text-slate-700'}>{e.t}</span></li>))}</ol></div>
          </>}
        </div>
      </>}
    </aside>
  );
}

function WhyList({ r }: { r: any }) {
  const T: Record<string, (x: any) => string> = {
    ret: () => `Покупатель вернул товар: выручка и комиссия сторнированы, а логистика и обработка возврата остались — ${rub(r.profit)}.`,
    nopick: () => (r.cancel ? `Покупатель отказался от заказа после отгрузки (Ozon: ${r.cancel}): выручки нет, а логистика туда и обратно начислена — ${rub(r.profit)}.` : `Покупатель не забрал заказ: выручки нет, а логистика туда и обратно начислена — ${rub(r.profit)}.`),
    cancel: () => `Заказ отменён после отгрузки${r.cancel ? ` (${r.cancel})` : ''}: выручки нет, а Ozon начислил ${rub(r.profit)}.`,
    promo: (x) => `Продано в акции «${r.actions[0]}» по ${rub(r.price)} вместо обычных ${rub(r.ref)}. До прибыли не дошло около ${rub(-x.v)} — часть скидки съели бы комиссия и налог.`,
    fine: () => `Ozon начислил штраф ${rub(r.col.fine)} по этому отправлению. Без него заказ дал бы ${sgn(r.profit - r.col.fine)}.`,
    ads: () => `До рекламы заказ заработал ${rub(r.profit - r.col.ads)}, а на него пришлось ${rub(-r.col.ads)} рекламы${r.src.cpo ? '' : ' (клики — оценка)'}.`,
    logi: () => `Товар ехал из кластера «${r.clusterFrom}» в «${r.clusterTo}» — нелокальная доставка дороже.`,
    wait: () => 'Заказ ещё в пути — начислений нет, прибыль посчитана по средним затратам товара.',
  };
  const items = r.reasons.filter((x: any) => T[x.k]);
  if (!items.length) return <p className="text-[12.5px] text-slate-600">Потерь нет: заказ отработал как задумано.</p>;
  return <ul className="space-y-2">{items.map((x: any) => <li key={x.k} className="flex gap-2.5 items-start"><span className={clsx('inline-flex items-center h-5 px-1.5 rounded text-[11.5px] font-medium shrink-0', TAG[x.k])}>{x.t}</span><span className="text-[12.5px] text-slate-700 leading-snug">{T[x.k](x)}</span></li>)}</ul>;
}

function Statement({ x }: { x: any }) {
  const L: any[] = x.L ?? [];
  return <div>
    {COLS.filter((c) => L.some((l) => l.col === c.k)).map((c) => { const items = L.filter((l) => l.col === c.k); const sum = items.reduce((a, l) => a + l.v, 0); return (
      <Fragment key={c.k}>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 pt-2 mt-1.5 border-t border-slate-100 first:border-t-0 first:mt-0 first:pt-0 text-[12.5px] font-semibold"><span>{c.full}</span><span className={clsx('font-mono', sum < 0 && 'text-red-700')}>{rub(sum, 2)}</span></div>
        {(items.length > 1 || items[0].note) && items.map((l, i) => <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-0.5 text-[12.5px] text-slate-600"><span className="pl-3">{l.label}{l.note && <span className="block text-[11px] text-slate-400">{l.note}</span>}</span><span className={clsx('font-mono text-[12px]', l.v < 0 && 'text-red-700')}>{rub(l.v, 2)}</span></div>)}
      </Fragment>); })}
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 pt-2 mt-2 border-t-2 border-slate-200 text-[13px] font-semibold"><span>= Прибыль заказа</span><span className={clsx('font-mono', x.profit < 0 ? 'text-red-700' : 'text-green-700')}>{rub(x.profit, 2)}</span></div>
    {x.col.cost < -0.5 && <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 text-[12px] text-slate-500 mt-0.5"><span>маржа от себестоимости</span><span className="font-mono">{pc(x.profit / -x.col.cost, 0)}</span></div>}
  </div>;
}
