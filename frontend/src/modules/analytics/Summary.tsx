import { Fragment, ReactNode, useEffect, useId, useRef, useState } from 'react';
import clsx from 'clsx';
import type { AnalyticsApi, Basis, Scheme } from './api';
import { HeatTable, SHOP_METRICS, derive } from './heat';
import { Legend, MultiPanel } from './charts';
import { C, Panel, PeriodPicker, ProductImg, Seg, dm, fmt, kr, pc, rub } from './ui';
import SkuPicker, { type PickProduct } from './SkuPicker';

type Gran = 'day' | 'week' | 'month';

// sku/onSku — выбор одного артикула (тест: вкладка sum2); без onSku — сводка магазина как раньше
export default function Summary({ api, from, to, basis, scheme, onPeriod, onScheme, onBasis, sku = null, products = [], onSku, onOpenCard }: { api: AnalyticsApi; from: string; to: string; basis: Basis; scheme: Scheme; onPeriod: (from: string, to: string) => void; onScheme: (s: Scheme) => void; onBasis: (b: Basis) => void; sku?: string | null; products?: PickProduct[]; onSku?: (sku: string | null) => void; onOpenCard?: (sku: string) => void }) {
  const [gran, setGran] = useState<Gran>('day');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // раскрытые строки «Куда уходят деньги»
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  // окно ставки рекламы — общее с «Заказами» и Карточкой (нужно только «по заказам»)
  const [win, setWinS] = useState(() => { const v = Number(localStorage.getItem('analytics.orders.win')); return [7, 14, 30].includes(v) ? v : 14; });
  const setWin = (w: number) => { localStorage.setItem('analytics.orders.win', String(w)); setWinS(w); };
  useEffect(() => {
    let live = true; setBusy(true); setErr('');
    api.summary({ from, to, gran, basis, scheme, win, sku: onSku ? sku : null }).then((d) => live && setData(d)).catch((e) => live && setErr(e.message)).finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [from, to, gran, basis, scheme, win, sku]);

  const prod = onSku && sku ? products.find((x) => x.sku === sku) ?? { sku, name: `SKU ${sku}` } : null;
  if (!data) return <Panel><p className="text-sm text-slate-500">{err ? <span className="text-red-700">{err}</span> : 'Считаю… Первый раз модуль загружает начисления Ozon за 4 месяца — это может занять пару минут.'}</p></Panel>;
  const M = derive(data.month.cur), P = derive(data.month.prev);
  const split = data.month.adsSplit as null | { win: number; alloc: number; click: number; resid: number };
  const d = (k: string, up: 1 | -1 | 0) => {
    const c = M[k], p = P[k]; if (c == null || p == null || !p) return null;
    const norm = M.days !== P.days ? [c / M.days, p / P.days] : [c, p];
    const x = (norm[0] - norm[1]) / Math.abs(norm[1]);
    return { t: `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}%`, good: up === 0 ? null : (x > 0) === (up > 0) };
  };
  const tiles: [string, string, string, 1 | -1 | 0, ReactNode][] = [
    ['Заказы', 'orders', fmt(M.orders), 1, `органика ${pc(M.orgShare, 0)}`],
    ['Выручка', 'rev', kr(M.rev), 1, `${fmt(M.units)} шт ${basis === 'accr' ? 'начислено' : 'выкуп (прогноз)'}`],
    ['К выплате от Ozon', 'payout', kr(M.payout), 1, `${pc(M.payout / M.rev, 0)} от выручки`],
    ['Реклама', 'ads', kr(M.ads), -1, split ? <span title={`Клики: на заказы периода по ставке товара за ${split.win} дн. и разница по времени — клики периода, не отнесённые к его заказам`}>клики на заказы {kr(split.alloc)} · разница {kr(split.resid)}</span> : `ДРР ${pc(M.drr)}`],
    ['Налоги', 'tax', kr(M.tax), 0, `с оплаты покупателей ${kr(M.taxBase)}`],
    ['Чистая прибыль', 'net', kr(M.net), 1, <>маржа <MarginHint m={M} cfg={data.marginCfg} split={split} /> {pc(M.margin)}</>],
  ];
  // «Куда уходят деньги» — группы статей как в отчёте Ozon (сервер: month.ozon)
  const oz = data.month.ozon;
  const base = oz?.revNet || M.rev || 1;
  type Row = { key: string; label: string; amount: number; kind: 'group' | 'sub' | 'total'; lines?: { key: string; label: string; amount: number; note?: string }[] };
  const ozRows: Row[] = oz ? [
    ...oz.groups.filter((g: any) => g.key === 'rev' || g.key === 'ret').map((g: any) => ({ ...g, kind: 'group' as const })),
    { key: 'revNet', label: 'Выручка за вычетом возвратов', amount: oz.revNet, kind: 'sub' },
    ...oz.groups.filter((g: any) => g.key !== 'rev' && g.key !== 'ret').map((g: any) => ({ ...g, kind: 'group' as const })),
    { key: 'toPay', label: 'К перечислению от Ozon', amount: oz.toPay, kind: 'sub' },
    { key: 'cost', label: 'Себестоимость проданного', amount: -oz.cost, kind: 'group' },
    { key: 'pre', label: 'Прибыль (до налога)', amount: oz.pre, kind: 'sub' },
    { key: 'tax', label: oz.taxLabel, amount: -oz.tax, kind: 'group' },
    { key: 'net', label: 'Чистая прибыль', amount: oz.net, kind: 'total' },
  ] : [];
  const allKeys = ozRows.filter((r) => r.lines?.length).map((r) => r.key);

  const daily = data.daily.map(derive);
  const rows = data.buckets.map(derive);
  // у артикула нет расходов магазина и «оплаты за заказ: все товары» — эти строки не показываем
  const metrics = (basis === 'accr' ? SHOP_METRICS : SHOP_METRICS.filter((m) => m.k !== 'bonus')).filter((m) => !prod || (m.k !== 'shop' && m.k !== 'adsAll'));
  const subs = data.shopFees.filter((f: any) => f.cat === 'subscription');

  return (
    <div className={clsx('space-y-4 transition-opacity', busy && 'opacity-60')}>
      {err && <p className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-xl px-4 py-3">{err}</p>}
      <Panel>
        {/* схема, база и период — внутри итога; один период управляет итогом, графиком и таблицей */}
        <div className="flex flex-wrap items-center gap-2 pb-3 mb-4 border-b border-slate-100">
          <h2 className="font-semibold text-[17px] mr-2 w-full sm:w-auto">Итог за период</h2>
          {onSku && <SkuPicker products={products} value={sku} onChange={onSku} />}
          <Seg value={scheme} options={[['all', 'FBO + FBS'], ['FBO', 'FBO'], ['FBS', 'FBS']]} onChange={onScheme} label="Схема" />
          <span title="По заказам — сразу: заказы × выкуп. По начислениям — факт Ozon по дате начисления, приходит с задержкой."><Seg value={basis} options={[['orders', 'По заказам'], ['accr', 'По начислениям']]} onChange={onBasis} label="База" /></span>
          {basis === 'orders' && <span className="inline-flex items-center gap-1.5 text-xs text-slate-500" title="Клики за день = выручка заказов дня × ставка товара за окно (расход на рекламу товара ÷ выручка всех его заказов). Общее с «Заказами» и Карточкой">окно рекламы
            <Seg value={String(win)} options={[['7', '7 дн.'], ['14', '14 дн.'], ['30', '30 дн.']]} onChange={(v) => setWin(Number(v))} label="Окно ставки рекламы" /></span>}
          <span className="hidden sm:block w-px h-6 bg-slate-200 mx-1" aria-hidden="true" />
          <PeriodPicker from={from} to={to} onChange={onPeriod} />
          {data.month.prevFrom && <span className="sm:ml-auto text-xs text-slate-500">к прошлому периоду: {dm(data.month.prevFrom)} — {dm(data.month.prevTo)}{M.days !== P.days ? ' · по среднему в день' : ''}</span>}
        </div>
        {prod && <div className="flex items-center gap-3 mb-4 -mt-1">
          <ProductImg src={prod.image} className="w-12 h-12" />
          <div className="min-w-0 flex-1"><div className="font-semibold leading-tight truncate" title={prod.name}>{prod.name}</div>
            <div className="text-xs text-slate-500 font-mono">{prod.offerId ? `${prod.offerId} · ` : ''}SKU {prod.sku}</div></div>
          {onOpenCard && <button type="button" onClick={() => onOpenCard(prod.sku)} className="shrink-0 text-sm text-brand-700 hover:text-brand-800 hover:underline">Карточка артикула →</button>}
        </div>}
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          {tiles.map(([l, k, v, up, h], i) => { const x = d(k, up); return (
            <div key={k} className={clsx('rounded-lg border p-3', i === 5 ? 'border-brand-300 bg-brand-50/40' : 'border-slate-200')}>
              <div className="text-xs text-slate-500">{l}</div>
              <div className={clsx('font-mono tabular-nums text-lg sm:text-xl font-semibold mt-1 whitespace-nowrap', i === 5 && M.net < 0 && 'text-red-700')}>{v}</div>
              <div className="flex flex-wrap sm:flex-nowrap justify-between gap-x-2 mt-0.5 text-[11.5px]"><span className="text-slate-500">{h}</span><span className={clsx('font-mono', !x || x.good == null ? 'text-slate-400' : x.good ? 'text-green-700' : 'text-orange-700')}>{x?.t ?? ''}</span></div>
            </div>); })}
        </div>
        <div className="grid lg:grid-cols-[1fr_300px] gap-6 mt-5">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-2"><h3 className="text-sm font-semibold">Куда уходят деньги</h3>
              <span className="flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
                <button type="button" className="hover:text-slate-900 underline decoration-dotted" onClick={() => setOpen(open.size ? new Set() : new Set(allKeys))}>{open.size ? 'Свернуть все' : 'Раскрыть все'}</button>
                <span>% от выручки за вычетом возвратов</span></span></div>
            <div className="rounded-lg border border-slate-200 overflow-hidden">{ozRows.map((r) => {
              const lines = r.lines ?? []; const can = lines.length > 0; const isOpen = can && open.has(r.key);
              return (
                <Fragment key={r.key}>
                  <div className={clsx('grid grid-cols-[minmax(0,1fr)_auto_50px] sm:grid-cols-[minmax(0,1fr)_minmax(60px,160px)_118px_64px] items-center gap-2 sm:gap-3 px-2.5 sm:px-3 text-sm border-t border-slate-100 first:border-t-0',
                    r.kind === 'sub' && 'bg-slate-50 font-semibold py-2', r.kind === 'total' && 'bg-brand-50/60 font-semibold py-2.5', r.kind === 'group' && 'py-1.5')}>
                    {can ? <button type="button" onClick={() => toggle(r.key)} aria-expanded={isOpen} className="text-left flex items-center gap-1.5 hover:text-brand-700 min-w-0">
                      <span className={clsx('inline-block w-3 shrink-0 text-slate-400 transition-transform', isOpen && 'rotate-90')}>▸</span><span className="min-w-0 sm:truncate" title={r.label}>{r.label}</span></button>
                      : <span className={clsx('min-w-0 sm:truncate', r.kind === 'group' && 'pl-[18px]')} title={r.label}>{r.label}</span>}
                    <div className="hidden sm:block h-2.5 bg-slate-100 rounded"><div className={clsx('h-2.5 rounded', r.kind === 'total' ? (r.amount < 0 ? 'bg-red-500' : 'bg-brand-600') : r.kind === 'sub' ? 'bg-slate-300' : r.amount < 0 ? 'bg-red-200' : 'bg-slate-300')} style={{ width: `${Math.min(100, Math.abs(r.amount) / base * 100)}%` }} /></div>
                    <span className={clsx('font-mono tabular-nums text-right whitespace-nowrap', r.amount < 0 && 'text-red-700')}>{rub(r.amount)}</span>
                    <span className="font-mono tabular-nums text-right text-slate-400 text-[11.5px] sm:text-sm">{pc(r.amount / base)}</span>
                  </div>
                  {isOpen && lines.map((l) => (
                    <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_auto_50px] sm:grid-cols-[minmax(0,1fr)_minmax(60px,160px)_118px_64px] items-center gap-2 sm:gap-3 px-2.5 sm:px-3 py-1 text-[13px] text-slate-600">
                      <div className="pl-[30px] min-w-0"><div className="sm:truncate" title={l.label}>{l.label}</div>{l.note && <div className="text-[11px] text-slate-400 sm:truncate">{l.note}</div>}</div>
                      <div className="hidden sm:block" />
                      <span className={clsx('font-mono tabular-nums text-right whitespace-nowrap', l.amount < 0 && 'text-red-700/80')}>{rub(l.amount)}</span>
                      <span className="font-mono tabular-nums text-right text-slate-400 text-[11px] sm:text-[13px]">{pc(l.amount / base)}</span>
                    </div>))}
                </Fragment>);
            })}</div>
            {prod && <p className="text-xs text-slate-500 mt-2">Только этот артикул: подписки, штрафы, размещение и кампании «оплата за заказ: все товары» по товарам не делятся — они в сводке магазина («Все товары»).</p>}
            {basis === 'orders' && <p className="text-xs text-slate-500 mt-2">По заказам статьи Ozon по товару — оценка по начислениям за 28 дней; детализация как в отчёте Ozon — в режиме «По начислениям».</p>}
            {basis === 'accr' && M.bonus > 0 && <p className="text-xs text-slate-500 mt-2">В «К выплате» учтена компенсация скидки Ozon {rub(M.bonus)} — с 01.12 Ozon начисляет её отдельно от продажи.</p>}
          </div>
          <div className="space-y-4">
            {data.month.schemes && <div><h3 className="text-sm font-semibold mb-2">По схемам</h3>
              <table className="w-full text-sm"><thead><tr className="text-xs text-slate-500"><th className="text-left font-medium" /><th className="text-right font-medium">Шт</th><th className="text-right font-medium">Прибыль</th><th className="text-right font-medium">Маржа</th></tr></thead>
                <tbody>{(['FBO', 'FBS'] as const).map((s) => { const x = data.month.schemes[s]; return <tr key={s} className="border-t border-slate-100"><td className="py-1.5">{s}</td><td className="text-right font-mono">{fmt(x.units)}</td><td className={clsx('text-right font-mono', x.net < 0 && 'text-red-700')}>{kr(x.net)}</td><td className="text-right font-mono">{pc(x.margin)}</td></tr>; })}</tbody></table>
              <p className="text-[11px] text-slate-500 mt-1">Реклама делится по доле схемы в продажах артикула.</p></div>}
            {subs.length > 0 && <div><h3 className="text-sm font-semibold mb-1">Подписки за месяц</h3>
              {subs.map((f: any) => <div key={f.key} className="flex justify-between text-sm"><span>{f.label}</span><span className="font-mono">{rub(f.amount)}</span></div>)}
              <p className="text-[11px] text-slate-500 mt-1">Из начислений Ozon; списание делится на 30 дней вперёд.</p></div>}
          </div>
        </div>
      </Panel>

      <Panel title={<>Прибыль по дням <span className="font-normal text-sm text-slate-500">· {basis === 'accr' ? 'по начислениям' : 'по заказам'} · вчера слева</span></>} right={<Legend items={[[C.pos, 'чистая прибыль'], [C.neg, 'убыток'], [C.ad, 'реклама']]} />}>
        <MultiPanel series={daily} panels={[
          { t: 'Чистая прибыль, ₽', h: 150, stack: [{ v: (r) => r.net, c: (v) => (v < 0 ? C.neg : C.pos) }], f: (v) => rub(v) },
          { t: 'Заказы, шт · реклама + органика', h: 110, stack: [{ v: (r) => r.adOrders, c: C.ad }, { v: (r) => r.org, c: C.org }] },
          { t: split ? `Реклама по ставке ${split.win} дн., ₽ (столбцы) · ДРР, % (линия)` : 'Реклама, ₽ (столбцы) · ДРР, % (линия)', h: 100, lines: [{ v: (r) => { const a = r.adsRate ?? r.ads; return r.ordRev ? a / r.ordRev * 100 : null; }, c: C.fg }], zero: false, f: (v) => `${fmt(v, 1)}%`, right: { v: (r) => r.adsRate ?? r.ads, c: C.ad, op: 0.3, f: (v) => rub(v) } },
        ]} tip={(r) => (
          <div className="px-3.5 py-2.5 grid grid-cols-[1fr_auto] gap-y-0.5">
            <span className="col-span-2 font-semibold mb-1">{dm(r.key)}</span>
            {[['Заказы', fmt(r.orders)], ['Выручка', rub(r.rev)], ['К выплате', rub(r.payout)], ...(r.adsRate != null ? [['Реклама по ставке', rub(r.adsRate)], ['Реклама списано', rub(r.ads)]] : [['Реклама', rub(r.ads)]]), ['Себестоимость', rub(r.cost)], ['Налоги', rub(r.tax)], ['Чистая прибыль', rub(r.net)], ['Маржа', pc(r.margin)]].map(([l, v]) => <Fragment key={l}><span className="text-slate-500">{l}</span><span className="font-mono text-right">{v}</span></Fragment>)}
          </div>
        )} />
      </Panel>

      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><h2 className="font-semibold">{prod ? 'Вся статистика артикула' : 'Вся статистика магазина'}</h2><Seg value={gran} options={[['day', 'Дни'], ['week', 'Недели'], ['month', 'Месяцы']]} onChange={setGran} label="Детализация" /></div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500"><span className="flex items-center gap-1.5"><i className="w-3.5 h-3 rounded-sm" style={{ background: 'rgba(21,128,61,.18)' }} />лучше</span><span className="flex items-center gap-1.5"><i className="w-3.5 h-3 rounded-sm" style={{ background: 'rgba(234,88,12,.18)' }} />хуже</span><span>к предыдущему периоду · неполные — по среднему в день</span></div>
        </div>
        <HeatTable rows={rows} metrics={metrics} gran={gran} />
      </section>
      <p className="text-[11px] text-slate-500">Период таблицы и графика: {dm(from)}–{dm(to)}. {basis === 'orders' ? 'По заказам — прогноз: заказы × выкуп × затраты на 1 шт по начислениям последних 28 дней.' : 'По начислениям — факт Ozon по дате начисления (доставка ≈ через 3 дня после заказа).'} {basis === 'orders' ? ` Клики — за заказами дня: выручка заказов × ставка товара за ${win} дн.; прибыль по дням не прыгает от дня списания. Сумма прибыли по дням отличается от итога на «разницу по времени»${split ? ` (${rub(split.resid)})` : ''}. Метрики рекламы в таблице — по факту списаний.` : ' Реклама — по дате расхода.'}</p>
    </div>
  );
}

// «Маржа (?)»: при наведении или фокусе — расчёт построчно, от выручки до прибыли и базы маржи из настроек
function MarginHint({ m, cfg, split }: { m: any; cfg?: { mode: 'roi' | 'price' | 'payout'; afterTax: boolean }; split?: { win: number; alloc: number; resid: number } | null }) {
  const id = useId();
  // на телефоне наведения нет — открывается касанием, закрывается касанием вне подсказки
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', off); return () => window.removeEventListener('pointerdown', off);
  }, [open]);
  const mode = cfg?.mode ?? 'roi', afterTax = cfg?.afterTax ?? true;
  const profit = afterTax ? m.net : m.pre;
  const base = mode === 'price' ? m.rev : mode === 'payout' ? m.payout : m.cost;
  const baseL = mode === 'price' ? 'выручка' : mode === 'payout' ? 'к выплате от Ozon' : 'себестоимость';
  const L: [string, number, 'line' | 'sum' | 'total'][] = [
    ['Выручка', m.rev, 'line'], ['Комиссия Ozon', -m.comm, 'line'], ['Логистика и доставка', -m.logi, 'line'], ['Эквайринг', -m.acq, 'line'], ['Сборы Ozon по товарам', -m.fees, 'line'], ['Возвраты и невыкупы', -m.ret, 'line'], ...(m.xdock ? [['Кросс-докинг (оценка по товарам)', -m.xdock, 'line']] as [string, number, 'line'][] : []),
    ['= К выплате от Ozon', m.payout, 'sum'], ['Подписки и расходы магазина', -m.shop, 'line'], ['Себестоимость', -m.cost, 'line'],
    ['= Прибыль до рекламы', m.gross, 'sum'],
    ...(split ? [[`Клики — на заказы (ставка ${split.win} дн.)`, -split.alloc, 'line'], ['Оплата за заказ и прочая реклама', -(m.ads - m.adsClick), 'line'], ['= Прибыль заказов периода', m.gross - split.alloc - (m.ads - m.adsClick), 'sum'], ['Клики — разница по времени', split.resid, 'line']] as [string, number, 'line' | 'sum' | 'total'][]
      : [[`Реклама${m.adsClick || m.adsOrder || m.adsAll ? ` (клики ${rub(m.adsClick)}, за заказ ${rub(m.adsOrder + m.adsAll)})` : ''}`, -m.ads, 'line']] as [string, number, 'line' | 'sum' | 'total'][]),
    ['= Прибыль до налога', m.pre, 'sum'], ['Налог', -m.tax, 'line'], ['= Чистая прибыль', m.net, 'total'],
  ];
  return (
    <span ref={box} className="relative inline-flex group align-middle">
      <button type="button" aria-describedby={id} aria-label="Как считается маржа" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="w-4 h-4 rounded-full border border-slate-300 text-[10px] leading-none text-slate-500 hover:border-brand-500 hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40">?</button>
      <span id={id} role="tooltip"
        className={clsx('transition-opacity duration-150 absolute right-0 top-[calc(100%+6px)] z-40 w-[380px] max-w-[calc(100vw-2rem)] max-sm:fixed max-sm:inset-x-3 max-sm:top-auto max-sm:bottom-3 max-sm:w-auto max-sm:max-w-none max-sm:max-h-[80vh] max-sm:overflow-auto max-sm:shadow-2xl bg-white border border-slate-200 rounded-lg shadow-lg p-3 text-left text-[12.5px] text-slate-700 font-sans normal-case',
          open ? 'visible opacity-100' : 'invisible opacity-0 sm:group-hover:visible sm:group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100')}>
        <span className="block font-semibold text-slate-900 mb-1.5">Как считается маржа</span>
        {L.filter(([, v, k]) => k !== 'line' || Math.abs(v) >= 0.5).map(([l, v, k]) => (
          <span key={l} className={clsx('flex justify-between gap-3 py-[2px]', k !== 'line' && 'border-t border-slate-100 mt-0.5 pt-1 font-semibold', k === 'total' && 'text-slate-900')}>
            <span className={clsx(k === 'line' && 'pl-3 text-slate-600')}>{k === 'line' && v < 0 ? '− ' : k === 'line' && v > 0 && l.startsWith('Клики — разница') ? '+ ' : ''}{l}</span>
            <span className={clsx('font-mono whitespace-nowrap', v < 0 && 'text-red-700')}>{rub(k === 'line' ? Math.abs(v) : v)}</span></span>))}
        <span className="block mt-2 pt-2 border-t-2 border-slate-200">
          <span className="flex justify-between gap-3 font-semibold text-slate-900"><span>Маржа = {afterTax ? 'чистая прибыль' : 'прибыль до налога'} ÷ {baseL}</span><span className="font-mono">{pc(base > 0 ? profit / base : null)}</span></span>
          <span className="flex justify-between gap-3 text-slate-500 font-mono text-[12px]"><span>{rub(profit)} ÷ {rub(base)}</span></span>
          <span className="block text-[11.5px] text-slate-500 mt-1.5">Для сравнения: от выручки {pc(m.rev > 0 ? profit / m.rev : null)}, от себестоимости {pc(m.cost > 0 ? profit / m.cost : null)}. База маржи меняется в Настройках.</span>
        </span>
      </span>
    </span>
  );
}
