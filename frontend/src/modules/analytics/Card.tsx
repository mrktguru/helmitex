import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import type { AnalyticsApi, Basis } from './api';
import { HeatTable, Metric, derive } from './heat';
import { Clusters, DayTip, Flows, Legend, MultiPanel } from './charts';
import UnitCalc from './calc';
import { unitAt, minPrice as minP, maxAds as maxA, UnitModel } from './econ';
import { C, Modal, Panel, ProductImg, Seg, Switch, addDays, btnP, btnS, dm, fmt, neg, numIn, parse, pc, rub, todayMsk } from './ui';

const n0 = (v: number | null) => fmt(v);
const SKU_METRICS = (basis: Basis): Metric[] => [
  { g: 'Трафик', k: 'views', l: 'Показы', f: n0, kind: 'n', up: 1 },
  { g: 'Трафик', k: 'searchViews', l: 'Показы в поиске', f: n0, kind: 'n', up: 1 },
  { g: 'Трафик', k: 'pdp', l: 'Переходы в карточку', f: n0, kind: 'n', up: 1 },
  { g: 'Трафик', k: 'ctr', l: 'CTR карточки', f: (v) => pc(v, 2), kind: 'r', up: 1 },
  { g: 'Трафик', k: 'position', l: 'Позиция в категории', f: (v) => fmt(v, 1), kind: 'x', up: -1 },
  { g: 'Корзина и заказ', k: 'carts', l: 'Корзины', f: n0, kind: 'n', up: 1 },
  { g: 'Корзина и заказ', k: 'cartConv', l: 'Карточка → корзина', f: (v) => pc(v), kind: 'r', up: 1 },
  { g: 'Корзина и заказ', k: 'orders', l: 'Заказы', f: n0, kind: 'n', up: 1 },
  { g: 'Корзина и заказ', k: 'buyConv', l: 'Корзина → заказ', f: (v) => pc(v), kind: 'r', up: 1 },
  { g: 'Корзина и заказ', k: 'org', l: 'Органические заказы', f: n0, kind: 'n', up: 1 },
  { g: 'Корзина и заказ', k: 'orgShare', l: 'Доля органики', f: (v) => pc(v, 0), kind: 'r', up: 1 },
  { g: 'Корзина и заказ', k: 'ordRev', l: 'Заказано на сумму', f: rub, kind: 'm', up: 1 },
  { g: 'Цена', k: 'avg', l: 'Цена продажи', f: rub, kind: 'a', up: 0 },
  { g: 'Цена', k: 'site', l: 'Цена на сайте', f: rub, kind: 'a', up: 0, hint: 'сколько в среднем заплатил покупатель — из начислений' },
  { g: 'Цена', k: 'disc', l: 'Скидка Ozon', f: (v) => pc(v, 0), kind: 'r', up: 0 },
  { g: 'Реклама', k: 'adClicks', l: 'Клики', f: n0, kind: 'n', up: 1 },
  { g: 'Реклама', k: 'cpc', l: 'Цена клика', f: (v) => rub(v, 1), kind: 'a', up: -1 },
  { g: 'Реклама', k: 'adsClick', l: 'Расход на клики', f: rub, kind: 'm', up: -1 },
  { g: 'Реклама', k: 'adsOrder', l: 'Оплата за заказ', f: rub, kind: 'm', up: -1 },
  { g: 'Реклама', k: 'ads', l: 'Реклама всего', f: rub, kind: 'm', up: -1 },
  { g: 'Реклама', k: 'drr', l: 'ДРР', f: (v) => pc(v), kind: 'r', up: -1 },
  { g: 'Реклама', k: 'cpo', l: 'Реклама на заказ', f: rub, kind: 'a', up: -1 },
  { g: 'Экономика', k: 'units', l: basis === 'accr' ? 'Начислено, шт' : 'Выкуп (прогноз), шт', f: (v) => fmt(v, 1), kind: 'n', up: 1 },
  { g: 'Экономика', k: 'gross', l: 'Прибыль до рекламы', f: rub, kind: 'm', up: 1, hint: 'к выплате от Ozon − подписки − себестоимость' },
  { g: 'Экономика', k: 'adsRate', l: 'Реклама по ставке', f: rub, kind: 'm', up: -1, hint: 'клики: выручка заказов дня × ставка товара за окно; оплата за заказ — по заказам дня' },
  { g: 'Экономика', k: 'profit', l: `Прибыль (${basis === 'accr' ? 'по начислениям' : 'по заказам'})`, f: rub, kind: 'm', up: 1, bold: true, hint: 'прибыль до рекламы − реклама по ставке − налог' },
  { g: 'Экономика', k: 'perUnit', l: 'Прибыль на 1 шт', f: rub, kind: 'a', up: 1, bold: true },
  { g: 'Экономика', k: 'margin', l: 'Маржа', f: (v) => pc(v), kind: 'r', up: 1, bold: true },
];
const VATS: [number, string][] = [[0, 'Не облагается'], [0.05, '5%'], [0.07, '7%'], [0.1, '10%'], [0.2, '20%'], [0.22, '22%']];

export default function Card({ api, sku, from, to, basis, onBack, onSelect, products }: { api: AnalyticsApi; sku: string; from: string; to: string; basis: Basis; onBack: () => void; onSelect: (sku: string) => void; products: { sku: string; name: string }[]; }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [ver, setVer] = useState(0);
  const [gran, setGran] = useState<'day' | 'week'>('day');
  // окно ставки рекламы — общее с вкладкой «Заказы»
  const [win, setWinS] = useState(() => { const v = Number(localStorage.getItem('analytics.orders.win')); return [7, 14, 30].includes(v) ? v : 14; });
  const setWin = (w: number) => { localStorage.setItem('analytics.orders.win', String(w)); setWinS(w); };
  useEffect(() => { let live = true; setErr(''); api.card(sku, { from, to, basis, win }).then((x) => live && setD({ ...x, _loadedAt: Date.now() })).catch((e) => live && setErr(e.message)); return () => { live = false; }; }, [sku, from, to, basis, ver, win]);
  const reload = () => setVer((v) => v + 1);

  if (!d) return <Panel><p className="text-sm text-slate-500">{err ? <span className="text-red-700">{err}</span> : 'Загружаю карточку…'}</p></Panel>;
  return <CardBody key={`${sku}:${d._loadedAt}`} d={d} api={api} sku={sku} basis={basis} gran={gran} setGran={setGran} reload={reload} onBack={onBack} onSelect={onSelect} products={products} win={win} setWin={setWin} />;
}

function CardBody({ d, api, sku, basis, gran, setGran, reload, onBack, onSelect, products, win, setWin }: any) {
  const pr = d.price; const m = d.model;
  const sell = d.plan.sellPrice as number;
  const [f, setF] = useState({ price: String(pr?.price ?? ''), old: String(pr?.oldPrice ?? ''), limit: String(pr?.minPrice ?? ''), vat: pr?.vat ?? 0, cost: String(m.cost ?? ''), costToOzon: true, adsPlan: String(Math.round(d.plan.adsPlan * 1000) / 10), target: String(d.plan.target) });
  const [own, setOwn] = useState(String(Math.round(sell * 0.95)));
  const [confirm, setConfirm] = useState<null | { title: string; lines: [string, string][]; run: () => Promise<void> }>(null);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');

  // реклама на проданную штуку = цена × ДРР ÷ выкуп — во всех расчётах карточки
  const um: UnitModel = { ...m, cost: parse(f.cost) ?? m.cost ?? 0 };
  const bo: number = m.bo ?? 1; // выкуп по исходам заказов за 90 дней
  const adsPlan = (parse(f.adsPlan) ?? 0) / 100, target = parse(f.target) ?? d.plan.target;
  const t = d.tax, mc = d.margin;
  const e = d.plan.elasticity ?? d.plan.elasticityDefault;
  const demand = (p: number) => d.plan.perDay * Math.pow(p / (sell || p), e);
  const actOn = (d.actions as any[]).filter((a) => a.on && a.price);
  const scen: [string, number | null, string][] = [
    ['Сейчас', sell, 'текущая цена продажи'], [`Мин. для ${target}%`, minP(um, adsPlan, target, t, mc), 'плановая реклама'], ['Безубыточность', minP(um, adsPlan, 0, t, mc), 'прибыль 0'],
    ...(actOn.length ? [[`В акции`, actOn[actOn.length - 1].price, actOn[actOn.length - 1].title] as [string, number, string]] : []), ['Своя', parse(own), 'введите цену'],
  ];
  const fact = d.head.fact;

  // что уйдёт в Ozon по «Обновить»
  function changes(): [string, string][] {
    const out: [string, string][] = [];
    const ch = (l: string, a: number | null | undefined, b: number | null) => { if (b != null && b !== a) out.push([l, `${rub(a)} → ${rub(b)}`]); };
    ch('Цена', pr?.price, parse(f.price)); ch('Зачёркнутая', pr?.oldPrice, parse(f.old)); ch('Ограничение для акций и стратегий', pr?.minPrice, parse(f.limit));
    if (pr && f.vat !== pr.vat) out.push(['НДС', VATS.find((v) => v[0] === f.vat)?.[1] ?? String(f.vat)]);
    const c = parse(f.cost); if (c != null && c !== m.cost) out.push(['Себестоимость', `${rub(m.cost)} → ${rub(c)}${f.costToOzon ? ' (и в Ozon)' : ' (только в портале)'}`]);
    else if (c != null && f.costToOzon && pr && c !== pr.netPrice) out.push(['Себестоимость в Ozon', `${rub(pr.netPrice)} → ${rub(c)}`]);
    if (Math.abs(adsPlan - d.plan.adsPlan) > 1e-6) out.push(['Плановый ДРР (в портале)', pc(adsPlan)]);
    if (target !== d.plan.target) out.push(['Целевая маржа (в аналитике)', `${target}%`]);
    return out;
  }
  async function run(fn: () => Promise<void>, ok: string) { setBusy(true); setMsg(''); try { await fn(); setMsg(ok); setConfirm(null); setTimeout(reload, 600); } catch (x: any) { setMsg(x.message); } setBusy(false); }
  function update() {
    const lines = changes(); if (!lines.length) { setMsg('Ничего не изменилось'); return; }
    const c = parse(f.cost);
    setConfirm({ title: 'Обновить', lines, run: () => run(async () => {
      await api.update(sku, {
        price: parse(f.price) !== pr?.price ? parse(f.price) ?? undefined : undefined, oldPrice: parse(f.old) !== pr?.oldPrice ? parse(f.old) ?? undefined : undefined,
        minPrice: parse(f.limit) !== pr?.minPrice ? parse(f.limit) ?? undefined : undefined, vat: pr && f.vat !== pr.vat ? f.vat : undefined,
        cost: c != null && (c !== m.cost || (f.costToOzon && c !== pr?.netPrice)) ? c : undefined, costFrom: todayMsk(), costToOzon: f.costToOzon,
        adsPlan: Math.abs(adsPlan - d.plan.adsPlan) > 1e-6 ? adsPlan : undefined, target: target !== d.plan.target ? target : undefined,
      });
    }, 'Обновлено. Ozon применяет цену в течение нескольких минут.') });
  }

  const series = useMemo(() => (d.series as any[]).map((r) => { const x = derive(r); return { ...x, avg: r.price ?? x.avg, disc: r.site && (r.price ?? x.avg) ? 1 - r.site / (r.price ?? x.avg) : null }; }), [d]);
  const weeks = useMemo(() => (d.weeks as any[]).map((r) => { const x = derive(r); return { ...x, disc: x.site && x.avg ? 1 - x.site / x.avg : null }; }), [d]);
  const localBy = new Map((d.charts?.local ?? []).map((x: any) => [x.date, x.local]));
  const stockNow = d.charts ? d.charts.clusters.reduce((a: number, c: any) => a + (c.days[c.days.length - 1]?.stock ?? 0), 0) : null;
  const jBy = new Map<string, string[]>(); for (const j of d.journal as any[]) { const k = new Date(new Date(j.at).getTime() + 3 * 3600_000).toISOString().slice(0, 10); jBy.set(k, [...(jBy.get(k) ?? []), j.text]); }
  const perDay = d.plan.perDay;
  const orgShare = (() => { const o = series.reduce((a: number, r: any) => a + r.orders, 0); return o ? series.reduce((a: number, r: any) => a + r.org, 0) / o : null; })();

  // первый столбец таблиц со сценариями — закреплён при прокрутке вбок на телефоне
  const stick = 'sticky left-0 z-[1] bg-white max-sm:min-w-[128px] max-sm:max-w-[150px] max-sm:text-[13px] max-sm:leading-tight max-sm:shadow-[1px_0_0_#f1f5f9]';
  const inRow = (label: string, hint: string, key: keyof typeof f, extra?: React.ReactNode) => (
    <div className="py-2 border-t border-slate-100 first:border-t-0">
      <div className="flex items-center justify-between gap-3"><div className="min-w-0"><div className="text-sm">{label}</div><div className="text-[11px] text-slate-500">{hint}</div></div>
        <input className={numIn} value={f[key] as string} inputMode="decimal" aria-label={label} onChange={(e) => setF({ ...f, [key]: e.target.value })} /></div>{extra}
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 sm:gap-3">
        <button className={clsx(btnS, 'shrink-0')} onClick={onBack}>←<span className="hidden sm:inline"> Артикулы</span></button>
        <select value={sku} onChange={(e) => onSelect(e.target.value)}
          className="border border-slate-300 rounded-lg h-9 px-2.5 text-sm bg-white min-w-0 flex-1 sm:flex-none sm:max-w-[560px]" aria-label="Артикул">
          {products.map((p: any) => <option key={p.sku} value={p.sku}>{p.name} · {p.sku}</option>)}
        </select>
      </div>

      {/* Шапка */}
      <section className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center gap-x-5 gap-y-4">
        <ProductImg src={d.product.image} className="w-12 h-12 sm:w-14 sm:h-14" />
        <div className="min-w-0 flex-1 sm:flex-none sm:min-w-[220px]"><div className="font-semibold text-base sm:text-lg leading-tight">{d.product.name}</div><div className="text-xs text-slate-500 font-mono">SKU {d.product.sku} · арт. {d.product.offerId ?? '—'}</div></div>
        <div className="basis-full sm:basis-auto flex-1 grid grid-cols-3 lg:grid-cols-6 gap-x-3 gap-y-4 sm:gap-4">
          {[
            ['Цена продажи', rub(sell), (m.site7 ?? m.site) ? `на сайте ${rub(m.site7 ?? m.site)} · −${pc(1 - (m.site7 ?? m.site) / sell, 0)} (7 дн.)` : 'на сайте —'],
            ['Прибыль на 1 шт', rub(fact?.profit), `реклама ${pc(d.plan.drr, 1)} · ставка ${d.ads.w} дн. · выкуп ${pc(bo, 0)}`, neg(fact?.profit)],
            ['Маржа', pc(fact?.margin), `цель ${target}%`, fact?.margin != null && fact.margin * 100 < target ? 'text-red-700' : ''],
            ['Мин. цена', rub(minP(um, adsPlan, target, t, mc)), `маржа ${target}%, реклама ${pc(adsPlan, 0)} · выкуп ${pc(bo, 0)}`],
            ['Заказов в день', fmt(perDay, perDay < 10 ? 1 : 0), orgShare != null ? `органика ${pc(orgShare, 0)}` : ''],
            ['Остаток FBO', stockNow != null ? `${fmt(stockNow)} шт` : '—', stockNow != null && perDay ? `на ${fmt(stockNow / perDay, 1)} дн.` : ''],
          ].map(([l, v, h, c]) => <div key={l}><div className="text-[11px] text-slate-500">{l}</div><div className={clsx('font-mono tabular-nums font-semibold text-lg', c)}>{v}</div><div className="text-[11px] text-slate-500">{h}</div></div>)}
        </div>
      </section>
      <AdsPanel a={d.ads} um={um} sell={sell} t={t} mc={mc} target={target} win={win} setWin={setWin} />
      {d.nb && <NbPanel nb={d.nb} um={um} sell={sell} drr={d.plan.drr ?? 0} />}
      {m.costSource !== 'manual' && <p className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-2.5">{m.costSource === 'ozon' ? `Себестоимость не введена — в расчётах взята из Ozon (${rub(m.cost)}). Введите свою в блоке «Цена и параметры».` : 'Себестоимость не задана — прибыль завышена. Введите её в блоке «Цена и параметры».'}</p>}

      {/* Решение: параметры + сценарии */}
      <div className="grid lg:grid-cols-[360px_minmax(0,1fr)] gap-4 items-start">
        <Panel title="Цена и параметры">
          <div className="text-[11px] uppercase tracking-wider text-brand-700 font-semibold">В Ozon</div>
          {inRow('Цена', 'базовая, до акций продавца', 'price')}
          {inRow('Зачёркнутая цена', 'должна быть выше цены', 'old')}
          {inRow('Ограничение для акций и стратегий', 'ниже Ozon не опустит цену', 'limit')}
          <div className="py-2 border-t border-slate-100 flex items-center justify-between gap-3"><div><div className="text-sm">НДС</div><div className="text-[11px] text-slate-500">ставка в карточке Ozon</div></div>
            <select value={f.vat} onChange={(e) => setF({ ...f, vat: Number(e.target.value) })} className="border border-slate-300 rounded-md h-8 px-2 text-sm bg-white">{VATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          {inRow('Себестоимость', 'для всех расчётов · история — в настройках', 'cost',
            <label className="flex items-center gap-2 mt-1.5 text-[12px] cursor-pointer"><input type="checkbox" checked={f.costToOzon} onChange={(e) => setF({ ...f, costToOzon: e.target.checked })} className="accent-brand-600 w-3.5 h-3.5" />обновить и в Ozon<span className="text-slate-500">· сейчас там {rub(pr?.netPrice)}</span></label>)}
          <div className="text-[11px] uppercase tracking-wider text-brand-700 font-semibold pt-3">Для расчёта</div>
          {inRow('Плановый ДРР, %', 'для мин. цены и макс. ставки', 'adsPlan')}
          {inRow('Целевая маржа, %', mc.mode === 'price' ? 'от цены продажи' : mc.mode === 'payout' ? 'от выплаты Ozon' : 'от себестоимости (ROI)', 'target')}
          <div className="flex items-center justify-between gap-3 pt-3 mt-1 border-t border-slate-100">
            <span className={clsx('text-xs', msg && !msg.startsWith('Обновлено') ? 'text-red-700' : 'text-slate-500')}>{msg || 'Изменения уходят в Ozon и пишутся в журнал'}</span>
            <button className={btnP} disabled={busy} onClick={update}>Обновить</button>
          </div>
        </Panel>

        <Panel title="Сценарии цены" right={<span className="text-xs text-slate-500">экономика 1 шт и прогноз на день</span>}>
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr><th className={stick} />{scen.map(([l, p, h], i) => (
              <th key={l} className={clsx('text-right px-3 pb-2 align-bottom', i === 0 && 'bg-slate-50 rounded-t-lg')}><div className="font-semibold whitespace-nowrap">{l}</div><div className="text-[11px] text-slate-500 font-normal whitespace-nowrap max-w-[140px] truncate ml-auto" title={h}>{h}</div>
                {l === 'Своя' ? <input className={clsx(numIn, 'mt-1')} value={own} onChange={(e) => setOwn(e.target.value)} aria-label="Своя цена" /> : <div className="font-mono text-base mt-1">{rub(p)}</div>}</th>))}</tr></thead>
            <tbody>
              {([
                ['Цена продажи', (u: any) => u.price, 1], ['Цена на сайте (прогноз)', (u: any) => ((m.site7 ?? m.site) && sell ? u.price * (m.site7 ?? m.site) / sell : null)], [`Комиссия ${pc(m.commRate, 0)}`, (u: any) => -u.comm], ['Логистика', (u: any) => -u.logi],
                ['Эквайринг', (u: any) => -u.acq], ['Хранение и сборы', (u: any) => -(u.fees + u.ret)], ['Кросс-докинг (оценка)', (u: any) => -u.xdock], ['К выплате от Ozon', (u: any) => u.payout, 1], [`Реклама (план ${pc(adsPlan, 0)} от цены)`, (u: any) => -u.ads], [`Невыкупы (выкуп ${pc(bo, 0)})`, (u: any) => -u.nb],
                ['Налог', (u: any) => -u.tax], ['Себестоимость', (u: any) => -u.cost], ['Прибыль / шт · план', (u: any) => u.profit, 1],
              ] as [string, (u: any) => number | null, number?][]).map(([l, fn, b]) => (
                <tr key={l} className={clsx('border-t border-slate-100', b && 'font-semibold')}><td className={clsx(stick, 'py-1.5 pr-4 sm:whitespace-nowrap')}>{l}</td>
                  {scen.map(([k, p], i) => { const u = p ? unitAt(um, p, adsPlan, t, mc) : null; const v = u ? fn(u) : null; return <td key={k} className={clsx('text-right px-3 font-mono tabular-nums', i === 0 && 'bg-slate-50', neg(v))}>{rub(v, v != null && Math.abs(v) < 20 ? 1 : 0)}</td>; })}</tr>))}
              <tr className="border-t border-slate-100 font-semibold"><td className={clsx(stick, 'py-1.5 pr-4')}>{`Прибыль / шт · факт: ставка ${pc(d.plan.drr, 1)} (${d.ads.w} дн.)`}</td>{scen.map(([k, p], i) => { const v = p ? unitAt(um, p, d.plan.drr, t, mc).profit : null; return <td key={k} className={clsx('text-right px-3 font-mono', i === 0 && 'bg-slate-50', neg(v))}>{rub(v)}</td>; })}</tr>
              <tr className="border-t border-slate-100"><td className={clsx(stick, 'py-1.5 pr-4')}>Маржа · план</td>{scen.map(([k, p], i) => { const v = p ? unitAt(um, p, adsPlan, t, mc).margin : null; return <td key={k} className={clsx('text-right px-3 font-mono', i === 0 && 'bg-slate-50', v != null && v * 100 < target && 'text-red-700')}>{pc(v)}</td>; })}</tr>
              <tr className="border-t-2 border-slate-200"><td className={clsx(stick, 'py-1.5 pr-4')}>Заказов в день (прогноз)</td>{scen.map(([k, p], i) => <td key={k} className={clsx('text-right px-3 font-mono', i === 0 && 'bg-slate-50')}>{p ? fmt(demand(p), perDay < 10 ? 1 : 0) : '—'}</td>)}</tr>
              <tr className="border-t border-slate-100 font-semibold"><td className={clsx(stick, 'py-1.5 pr-4')}>Прибыль в день (план)</td>{scen.map(([k, p], i) => { const v = p ? demand(p) * bo * unitAt(um, p, adsPlan, t, mc).profit : null; return <td key={k} className={clsx('text-right px-3 font-mono', i === 0 && 'bg-slate-50 rounded-b-lg', neg(v))}>{rub(v)}</td>; })}</tr>
              <tr><td className={stick} />{scen.map(([k, p], i) => <td key={k} className="text-right px-3 pt-3">{i > 0 && p ? <button className={clsx(btnS, 'h-8')} onClick={() => setF({ ...f, price: String(p) })}>В цену</button> : null}</td>)}</tr>
            </tbody></table></div>
          <p className="text-xs text-slate-500 mt-2">«В цену» подставляет значение в «Цена и параметры» — в Ozon уйдёт по «Обновить». Прогноз заказов: эластичность {fmt(e, 2)} {d.plan.elasticity != null ? '(по истории цен товара за 90 дней)' : '(по умолчанию из настроек — цена товара почти не менялась)'}. Затраты на 1 шт — по начислениям за 28 дней.</p>
        </Panel>
      </div>

      {/* Калькулятор на 1 шт: два из трёх — цена, ДРР, маржа */}
      <UnitCalc key={sku} um={um} t={t} mc={mc} price0={sell} drr0={d.plan.drr ?? adsPlan} target0={target} onPrice={(p) => setF({ ...f, price: String(p) })} />

      {/* Условия */}
      <div className="grid lg:grid-cols-[1.4fr_1fr_1fr] gap-4 items-start">
        <Panel title="Акции продавца" right={<span className="text-xs text-slate-500">прибыль при цене акции</span>}>
          {d.actions.length === 0 ? <p className="text-sm text-slate-500">Товар не участвует в акциях и нет доступных.</p> : (
            <div className="grid sm:grid-cols-2 gap-2">{(d.actions as any[]).map((a) => <ActionBox key={a.id} a={a} um={um} adsPlan={adsPlan} t={t} mc={mc} target={target}
              onToggle={(on, price) => setConfirm({ title: on ? 'Добавить в акцию' : 'Вывести из акции', lines: [['Акция', a.title], ...(on ? [['Цена в акции', rub(price)] as [string, string]] : [])], run: () => run(() => api.action(sku, { actionId: a.id, on, price }), 'Готово') })}
              onPrice={(price) => setConfirm({ title: 'Цена в акции', lines: [['Акция', a.title], ['Цена', `${rub(a.price)} → ${rub(price)}`]], run: () => run(() => api.action(sku, { actionId: a.id, on: true, price }), 'Цена в акции обновлена') })} />)}</div>)}
          {pr?.ozonPromo?.length > 0 && <p className="text-[11px] text-slate-500 mt-2">Программы Ozon (на вашу цену не влияют): {pr.ozonPromo.slice(0, 8).join(' · ')}</p>}
        </Panel>
        <Panel title="Автоматика Ozon">
          {pr ? <>
            {([['Автоприменение акций', 'Ozon сам добавит товар в подходящие акции', 'autoAction'], ['Автодобавление в список акций', 'товар появится в кандидатах новых акций', 'autoAdd']] as const).map(([l, h, k]) => (
              <div key={k} className="flex items-center justify-between gap-3 py-2 border-t border-slate-100 first:border-t-0"><div><div className="text-sm">{l}</div><div className="text-[11px] text-slate-500">{h}</div></div>
                <Switch on={pr[k]} label={l} onChange={(v) => setConfirm({ title: l, lines: [[l, v ? 'включить' : 'выключить']], run: () => run(() => api.update(sku, { [k]: v }), 'Готово') })} /></div>))}
            <div className="flex items-center justify-between gap-3 py-2 border-t border-slate-100"><div><div className="text-sm">Алгоритмическая цена для покупателя</div><div className="text-[11px] text-slate-500">с 01.12 включена по умолчанию; отключается только запросом в кабинете Ozon</div></div><span className="text-xs bg-slate-100 rounded-full px-2.5 py-1 whitespace-nowrap">в кабинете</span></div>
          </> : <p className="text-sm text-slate-500">Нет данных Ozon по цене.</p>}
        </Panel>
        <Panel title="Рынок и тарифы">
          {pr ? <div className="space-y-1.5 text-sm">
            {([
              ['Индекс цены', pr.index.color ?? '—'], ['Мин. цена у конкурентов на Ozon', rub(pr.index.ozonMin)], ['Мин. цена на других площадках', rub(pr.index.extMin)],
              ['Комиссия FBO / FBS', `${pc(pr.commFbo, 1)} / ${pc(pr.commFbs, 1)}`], ['Логистика FBO (магистраль)', `${rub(pr.flowMin)}–${rub(pr.flowMax)}`],
              ['Последняя миля / обратная', `${rub(pr.lastMile)} / ${rub(pr.returnFlow)}`], ['Эквайринг (оценка Ozon)', rub(pr.acquiring, 2)],
              ['Факт за 28 дн.: комиссия', pc(m.commRate, 1)], ['Факт за 28 дн.: логистика на шт', rub(m.logi)], ['Выкуп (исходы заказов за 90 дн.)', pc(bo, 0)],
            ] as [string, string][]).map(([l, v]) => <div key={l} className="flex justify-between gap-3"><span>{l}</span><span className="font-mono text-right">{v}</span></div>)}
          </div> : <p className="text-sm text-slate-500">Нет данных Ozon.</p>}
          <XdockBox key={sku} x={d.xdock} api={api} sku={sku} reload={reload} />
        </Panel>
      </div>

      {/* Анализ */}
      <h2 className="text-lg font-semibold pt-2">Анализ</h2>
      <Panel title={<>Динамика по дням <span className="font-normal text-sm text-slate-500">· вчера слева · {series.length} дн.</span></>} right={<Legend items={[[C.org, 'органика'], [C.ad, 'реклама'], [C.pos, 'прибыль'], [C.neg, 'убыток']]} />}>
        <MultiPanel series={series.map((r: any) => ({ ...r, local: localBy.get(r.key) ?? null }))} tip={(r) => <DayTip r={r} basis={basis} target={target} />} panels={[
          { t: 'Заказы, шт · реклама + органика', h: 150, stack: [{ v: (r) => r.adOrders, c: C.ad }, { v: (r) => r.org, c: C.org }] },
          { t: `Прибыль за день, ₽ · ${basis === 'accr' ? 'по начислениям' : 'по заказам'}`, h: 140, stack: [{ v: (r) => r.profit, c: (v) => (v < 0 ? C.neg : C.pos) }], f: (v) => rub(v) },
          { t: `Маржа, % · цель ${target}%`, h: 90, lines: [{ v: (r) => (r.margin != null ? r.margin * 100 : null), c: C.fg }, { v: () => target, c: '#0D6B66', dash: '5 4', w: 1.2 }], zero: false, f: (v) => `${fmt(v, 1)}%` },
          { t: 'Показы органические, шт', h: 90, lines: [{ v: (r) => r.views - r.adViews, c: C.org }], premium: true },
          { t: 'Корзины органические, шт', h: 80, stack: [{ v: (r) => r.carts - r.adCarts, c: C.org }], premium: true },
          { t: 'Показы по рекламе, шт', h: 90, lines: [{ v: (r) => r.adViews, c: C.ad }] },
          { t: 'Корзины по рекламе, шт', h: 80, stack: [{ v: (r) => r.adCarts, c: C.ad }] },
          { t: 'Цена клика, ₽ (линия) · расход на рекламу, ₽ (столбцы)', h: 110, lines: [{ v: (r) => r.cpc, c: C.fg }], zero: false, f: (v) => rub(v, 1), right: { v: (r) => r.ads, c: C.ad, op: 0.25, f: (v) => rub(v) } },
          { t: 'Скидка Ozon, % (линия) · цена для покупателя, ₽ (столбцы)', h: 100, lines: [{ v: (r) => (r.disc != null ? r.disc * 100 : null), c: C.fg }], zero: false, f: (v) => `${fmt(v, 1)}%`, right: { v: (r) => r.site, c: C.fbo, op: 0.25, f: (v) => rub(v) } },
          ...(d.charts ? [{ t: 'Локальные заказы, % (5 дней)', h: 70, lines: [{ v: (r: any) => r.local, c: C.fbo }], zero: false, f: (v: number) => `${fmt(v)}%` }] : []),
        ]} />
        <p className="text-[11px] text-slate-500 mt-1">Органика = всего − реклама. <b>Прибыль за день</b> = {basis === 'accr' ? 'начисленные шт' : `заказы × выкуп ${pc(m.buyout, 0)}`} × прибыль на 1 шт до рекламы − реклама по ставке − налог. Клики за день = выручка заказов дня × ставка товара за {d.ads.win} дн., поэтому прибыль не прыгает от того, в какой день списался расход; оплата за заказ — по заказам дня. Та же цифра, что строка «Прибыль» в таблице ниже.
          {Math.abs(d.ads.period.alloc - d.ads.period.spend) >= 1 && <> За период клики по ставке — {rub(d.ads.period.alloc)}, фактически списано {rub(d.ads.period.spend)}: разница <b className={neg(d.ads.period.alloc - d.ads.period.spend)}>{rub(d.ads.period.alloc - d.ads.period.spend)}</b> — время между кликом и заказом ({d.ads.period.alloc < d.ads.period.spend ? 'реклама дорожала или в окно попали дни с большой выручкой' : 'реклама дешевела'}). В итоге магазина она во «вне заказов» на вкладке «Заказы».</>}</p>
      </Panel>
      {d.charts && <div className="grid lg:grid-cols-2 gap-4">
        <Panel title="Кластеры: заказы и остаток FBO" right={<Legend items={[[C.fbo, 'свой кластер'], [C.fbs, 'из другого'], [C.stock, 'остаток'], [C.sup, 'поставка']]} />}><Clusters clusters={d.charts.clusters} dates={(d.series as any[]).map((x) => x.key)} /></Panel>
        <Panel title="Куда и откуда отгружали"><Flows clusters={d.charts.clusters} shippedFrom={d.charts.shippedFrom} /></Panel>
      </div>}
      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <div className="flex items-center gap-3"><h2 className="font-semibold">Таблица по дням</h2><Seg value={gran} options={[['day', 'Дни'], ['week', 'Недели']]} onChange={setGran} label="Детализация" /></div>
          <span className="text-[11px] text-slate-500">к предыдущему периоду · цифра над днём — записи журнала</span>
        </div>
        <HeatTable rows={gran === 'day' ? series : weeks} metrics={SKU_METRICS(basis)} gran={gran} notes={(r) => (gran === 'day' ? jBy.get(r.key) ?? [] : [])} maxHeight="65vh" />
      </section>

      {confirm && <Modal title={confirm.title} onClose={() => setConfirm(null)}>
        <div className="text-sm space-y-1.5"><div className="font-medium">{d.product.name}</div>
          {confirm.lines.map(([l, v]) => <div key={l} className="flex justify-between gap-3"><span>{l}</span><span className="font-mono text-right">{v}</span></div>)}
          {msg && !msg.startsWith('Обновлено') && msg !== 'Готово' && <p className="text-red-700">{msg}</p>}
          <p className="text-xs text-slate-500">Изменения уходят в Ozon сразу и пишутся в журнал.</p></div>
        <div className="flex justify-end gap-2 pt-2"><button className={btnS} onClick={() => setConfirm(null)}>Отмена</button><button className={btnP} disabled={busy} onClick={() => confirm.run()}>{busy ? 'Отправляю…' : 'Подтвердить'}</button></div>
      </Modal>}
    </div>
  );
}

// Невыкупы: выкуп по исходам заказов за 90 дней, во что обходятся на 1 проданную шт, причины (срок/кластер, цена, отказ при получении) и выкуп по кластерам FBO
const NB_LABEL: Record<string, [string, string]> = {
  delivery: ['Срок доставки, кластеры', 'не устроил срок, не удалось доставить — товара нет рядом с покупателем'],
  price: ['Цена', '«нашёл дешевле»'],
  handover: ['Отказ при получении', 'не подошёл, не забрал — платится логистика туда и обратно'],
  other: ['Прочие отмены', 'покупатель отменил без причины, отмены продавцом и Ozon'],
};
function NbPanel({ nb, um, sell, drr }: { nb: any; um: UnitModel; sell: number; drr: number }) {
  const b = nb.b as number, n = nb.delivered + nb.cancelled;
  const adsPart = sell * drr * (um.nbK ?? 0), logiPart = um.nbLogi ?? 0;
  const perAfter = nb.afterShip > 0 ? logiPart * nb.delivered / nb.afterShip : 0; // логистика одного отказа после отгрузки
  const perOrderAds = sell * drr;
  const bx = (x: { d: number; c: number }) => (x.d + x.c > 0 ? x.d / (x.d + x.c) : null);
  const cap = 'text-[11px] uppercase tracking-wider text-brand-700 font-semibold mb-1';
  const row = (l: string, v: string, h?: string, bold?: boolean) => (
    <div className={clsx('flex justify-between gap-4 py-1', bold && 'font-semibold border-t border-slate-200 mt-1 pt-1.5')}><span>{l}{h && <span className="block text-[11px] text-slate-400 font-normal">{h}</span>}</span><span className="font-mono tabular-nums text-right whitespace-nowrap">{v}</span></div>);
  const clusters = (nb.clusters as any[]).filter((c) => c.d + c.c >= 3).slice(0, 8);
  return (
    <Panel title="Невыкупы" right={<span className="text-xs text-slate-500">исходы заказов за 90 дней{nb.source === 'shop' ? ' · мало заказов — выкуп магазина' : ''}</span>}>
      <div className="grid lg:grid-cols-3 gap-6 text-[13px]">
        <div>
          <div className={cap}>Выкуп</div>
          {row('Выкуп', pc(b, 0), `${fmt(nb.delivered)} доставлено из ${fmt(n)} · в пути не считаются`, true)}
          {nb.fbo.d + nb.fbo.c > 0 && row('FBO', pc(bx(nb.fbo), 0), `${fmt(nb.fbo.d)} из ${fmt(nb.fbo.d + nb.fbo.c)}`)}
          {nb.fbs.d + nb.fbs.c > 0 && row('FBS', pc(bx(nb.fbs), 0), `${fmt(nb.fbs.d)} из ${fmt(nb.fbs.d + nb.fbs.c)}`)}
          <div className={clsx(cap, 'mt-3')}>На 1 проданную шт при цене {rub(sell)}</div>
          {row('Реклама за невыкупленные', rub(adsPart), `${rub(perOrderAds)} на заказ × ${fmt(um.nbK ?? 0, 2)} невыкупа на продажу`)}
          {row('Логистика туда-обратно', rub(logiPart), nb.afterShip ? `${fmt(nb.afterShip)} отказов после отгрузки · ≈ ${rub(perAfter)} каждый` : 'отказов после отгрузки нет')}
          {row('Невыкупы на 1 шт', rub(adsPart + logiPart), undefined, true)}
        </div>
        <div>
          <div className={cap}>Причины отмен · {fmt(nb.cancelled)} шт</div>
          <table className="w-full"><tbody>{(['delivery', 'price', 'handover', 'other'] as const).map((g) => { const q = nb.groups[g] ?? 0; const loss = q * perOrderAds + (g === 'handover' ? q * perAfter : 0); return (
            <tr key={g} className="border-t border-slate-100 first:border-t-0"><td className="py-1 pr-2"><div>{NB_LABEL[g][0]}</div><div className="text-[11px] text-slate-400">{NB_LABEL[g][1]}</div></td>
              <td className="text-right font-mono whitespace-nowrap px-2">{fmt(q)} шт<div className="text-[11px] text-slate-400">{pc(n ? q / n : null, 0)} заказов</div></td>
              <td className="text-right font-mono whitespace-nowrap">≈ {rub(loss * 30 / 90)}<div className="text-[11px] text-slate-400">в месяц</div></td></tr>); })}</tbody></table>
          <p className="text-[11px] text-slate-500 mt-1.5">Потери — реклама за отменённые заказы при текущих цене и ставке, у отказов при получении — ещё логистика туда и обратно.</p>
        </div>
        <div>
          <div className={cap}>Выкуп FBO по кластерам отгрузки</div>
          {clusters.length === 0 ? <p className="text-slate-500">Мало FBO-заказов.</p> : <table className="w-full"><tbody>{clusters.map((c) => { const x = bx(c)!; return (
            <tr key={c.name} className="border-t border-slate-100 first:border-t-0"><td className="py-1 pr-2">{c.name}</td><td className="text-right font-mono text-slate-500 px-2">{fmt(c.d)} из {fmt(c.d + c.c)}</td>
              <td className={clsx('text-right font-mono', x < b - 0.05 && 'text-red-700 font-semibold')}>{pc(x, 0)}</td></tr>); })}</tbody></table>}
          <p className="text-[11px] text-slate-500 mt-1.5">Красным — заметно ниже среднего: часто это долгая доставка, когда товара нет в кластере покупателя.</p>
        </div>
      </div>
    </Panel>
  );
}

// Реклама товара: ставка за окно (общее с «Заказами»), из чего сложилась, сколько на 1 заказ и на 1 продажу, сколько можно тратить
function AdsPanel({ a, um, sell, t, mc, target, win, setWin }: { a: any; um: UnitModel; sell: number; t: any; mc: any; target: number; win: number; setWin: (w: number) => void }) {
  const bo = 1 / (1 + (um.nbK ?? 0)); // выкуп по заказам
  const max = sell ? maxA(um, sell, target, t, mc) : null;
  const perOrder = sell * a.rate;
  const row = (l: string, v: string, h?: string, b?: boolean) => (
    <div className={clsx('flex justify-between gap-4 py-1', b && 'font-semibold border-t border-slate-200 mt-1 pt-1.5')}><span>{l}{h && <span className="block text-[11px] text-slate-400 font-normal">{h}</span>}</span><span className="font-mono tabular-nums text-right whitespace-nowrap">{v}</span></div>);
  const cap = 'text-[11px] uppercase tracking-wider text-brand-700 font-semibold mb-1';
  return (
    <Panel title="Реклама товара" right={<span className="inline-flex items-center gap-2 text-xs text-slate-500" title="За сколько дней до последнего дня периода считать ставку. Общее с вкладкой «Заказы»">окно
      <Seg value={String(win)} options={[['7', '7 дн.'], ['14', '14 дн.'], ['30', '30 дн.']]} onChange={(v) => setWin(Number(v))} label="Окно ставки рекламы" /></span>}>
      <div className="grid lg:grid-cols-3 gap-6 text-[13px]">
        <div>
          <div className={cap}>Ставка за {a.w} дн. · {dm(addDays(a.to, -(a.w - 1)))}–{dm(a.to)}{a.how === 'wide' ? ' (мало заказов — 30 дн.)' : a.how === 'shop' ? ' (ставка магазина)' : ''}</div>
          {row('Выручка всех заказов', rub(a.rev), `${fmt(a.orders)} заказов: реклама + органика`)}
          {row('Клики', rub(a.click), `ставка ${rub(a.click)} ÷ ${rub(a.rev)} = ${pc(a.clickRate, 1)}`)}
          {row('Оплата за заказ', rub(a.cpo), `ставка ${pc(a.cpoRate, 1)} · точно по заказам`)}
          {row('Ставка рекламы товара', pc(a.rate, 1), 'от цены каждого заказа', true)}
        </div>
        <div>
          <div className={cap}>На 1 штуку при цене {rub(sell)}</div>
          {row('На 1 заказ', rub(perOrder), `${rub(sell)} × ${pc(a.rate, 1)}`)}
          {row('Выкуп', pc(bo, 0), bo < 0.995 ? 'реклама за невыкупленные заказы — в строке «Невыкупы»' : 'почти всё выкупается')}
          {row('На 1 продажу', rub(perOrder / bo), bo < 0.995 ? `${rub(perOrder)} ÷ ${pc(bo, 0)}` : 'то же, что на заказ', true)}
          {row(`Можно тратить при марже ${target}%`, max == null ? 'недостижимо' : pc(max, 1), max == null ? 'маржа не набирается даже без рекламы' : `${max >= a.rate ? 'запас' : 'перерасход'} ${pc(Math.abs(max - a.rate), 1)} к текущей ставке`)}
        </div>
        <div>
          <div className={cap}>Справочно: сама реклама</div>
          {row('ДРР по РК', pc(a.drrRk, 1), 'клики ÷ выручка рекламных заказов')}
          {row('Доля рекламной выручки', pc(a.adShare, 0), a.adShare != null ? `органика ${pc(1 - a.adShare, 0)}` : '')}
          {row('Ставка по кликам', pc(a.clickRate, 1), a.drrRk != null && a.adShare != null ? `= ${pc(a.drrRk, 1)} × ${pc(a.adShare, 0)}` : '')}
        </div>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="text-[12.5px] min-w-[620px]">
          <thead><tr className="text-[11px] text-slate-500">{['Окно', 'Клики', 'Оплата за заказ', 'Ставка', 'Реклама на 1 продажу', 'Прибыль на 1 шт'].map((h, i) => <th key={h} className={clsx('font-medium px-3 py-1', i ? 'text-right' : 'text-left pl-0')}>{h}</th>)}</tr></thead>
          <tbody>{[7, 14, 30].map((w) => { const x = a.byWin[w]; const u = sell ? unitAt(um, sell, x.rate, t, mc) : null; return (
            <tr key={w} className={clsx('border-t border-slate-100', w === win && 'font-semibold bg-slate-50')}>
              <td className="px-3 pl-0 py-1">{w} дн.{x.how === 'wide' ? <span className="text-[11px] text-slate-400 font-normal"> (мало заказов → 30)</span> : null}</td>
              <td className="px-3 text-right font-mono">{pc(x.clickRate, 1)}</td><td className="px-3 text-right font-mono">{pc(x.cpoRate, 1)}</td><td className="px-3 text-right font-mono">{pc(x.rate, 1)}</td>
              <td className="px-3 text-right font-mono">{rub(sell * x.rate / bo)}</td><td className={clsx('px-3 text-right font-mono', neg(u?.profit))}>{rub(u?.profit)}</td></tr>); })}</tbody>
        </table>
        <p className="text-[11px] text-slate-500 mt-1.5">Ставка = расход на рекламу товара за окно ÷ выручка всех его заказов (и рекламных, и органических) — так каждый заказ получает долю рекламы пропорционально цене. 7 дн. быстро реагирует на смену ставок, 30 дн. дольше помнит распродажи и старые ставки.</p>
      </div>
    </Panel>
  );
}
// Кросс-докинг на 1 шт: литраж (из габаритов Ozon, можно поправить) × взвешенный тариф + грузоместо ÷ штук
function XdockBox({ x, api, sku, reload }: { x: any; api: AnalyticsApi; sku: string; reload: () => void }) {
  const [v, setV] = useState(x?.liters != null ? String(x.liters) : '');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  if (!x) return null;
  const box = 'mt-3 pt-3 border-t border-slate-100 text-sm';
  if (!x.on) return <div className={box}><div className="font-medium">Кросс-докинг</div><p className="text-xs text-slate-500 mt-0.5">Не считается: {x.mode === 'off' ? 'выключен в настройках' : 'в начислениях магазина его нет'}.</p></div>;
  const save = async (liters: number | null) => { setBusy(true); setErr(''); try { await api.setVolume(sku, liters); reload(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  const how = x.weights === 'sku' ? 'по кластерам, куда отгружался товар' : x.weights === 'shop' ? 'по кластерам магазина (у товара мало FBO-заказов)' : 'среднее по кластерам';
  const n = parse(v);
  return (
    <div className={box}>
      <div className="flex items-baseline justify-between gap-2"><span className="font-medium">Кросс-докинг</span><span className="font-mono font-semibold">{x.perFbo != null ? `${rub(x.perFbo, 1)} / шт` : '—'}</span></div>
      <div className="flex items-center gap-1.5 mt-2">
        <span className="text-slate-600 mr-auto">Литраж</span>
        <input className="w-20 h-7 text-right border border-slate-300 rounded px-1.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-brand-300" value={v} inputMode="decimal" onChange={(e) => setV(e.target.value)} aria-label="Литраж товара, л" />
        <span className="text-slate-500">л</span>
        <button className="h-7 px-2 rounded border border-slate-300 text-xs hover:bg-slate-50 disabled:opacity-50" disabled={busy || n == null || n <= 0 || n === x.liters} onClick={() => save(n)}>Сохранить</button>
      </div>
      <p className="text-[11px] text-slate-500 mt-1">{x.source === 'manual' ? <>указан вручную{x.ozon != null && <> · по габаритам Ozon {fmt(x.ozon, 1)} л — <button className="underline hover:text-brand-700" disabled={busy} onClick={() => { setV(String(x.ozon)); save(null); }}>вернуть</button></>}</> : x.source === 'ozon' ? 'по габаритам товара в Ozon' : <span className="text-amber-700">нет габаритов в Ozon — укажите литраж</span>}</p>
      {err && <p className="text-xs text-red-700 mt-1">{err}</p>}
      <div className="space-y-1 mt-2 text-[13px]">
        <div className="flex justify-between gap-3"><span title={how}>Тариф за 1 л <span className="text-slate-400">· {how}</span></span><span className="font-mono">{x.rate != null ? rub(x.rate, 2) : '—'}</span></div>
        <div className="flex justify-between gap-3"><span>Приём и доставка грузоместа на 1 шт</span><span className="font-mono">{rub(x.fixed, 1)}</span></div>
        {x.fboShare < 0.995 && <div className="flex justify-between gap-3"><span>Доля FBO в продажах <span className="text-slate-400">· FBS без кросс-докинга</span></span><span className="font-mono">{pc(x.fboShare, 0)}</span></div>}
        {x.top?.length > 0 && <p className="text-[11px] text-slate-500">Кластеры: {x.top.map((c: any) => `${c.name} ${fmt(c.q)}`).join(' · ')} шт за 90 дн.</p>}
      </div>
    </div>
  );
}
function ActionBox({ a, um, adsPlan, t, mc, target, onToggle, onPrice }: { a: any; um: UnitModel; adsPlan: number; t: any; mc: any; target: number; onToggle: (on: boolean, price: number | null) => void; onPrice: (p: number) => void }) {
  const [v, setV] = useState(String(a.price ?? a.max ?? ''));
  const p = parse(v); const u = p ? unitAt(um, p, adsPlan, t, mc) : null;
  return (
    <div className={clsx('border rounded-lg px-3 py-2', a.on ? 'border-brand-200 bg-brand-50/40' : 'border-slate-200')}>
      <div className="flex items-center justify-between gap-2"><div className="min-w-0"><div className="text-sm font-medium leading-snug">{a.title}</div>
        <div className="text-[11px] text-slate-500">{a.on ? 'участвует' : 'можно добавить'}{a.dateEnd ? ` · до ${dm(a.dateEnd.slice(0, 10))}` : ''}{a.max ? ` · макс. ${rub(a.max)}` : ''}</div></div>
        <Switch on={a.on} label={`Участие: ${a.title}`} onChange={(on) => onToggle(on, p)} /></div>
      <div className="flex items-center justify-between gap-2 mt-2">
        <div className="flex items-center gap-1.5"><input className={numIn} value={v} onChange={(e) => setV(e.target.value)} aria-label="Цена в акции" />
          {a.on && p && p !== a.price && <button className={clsx(btnS, 'h-8 px-2')} onClick={() => onPrice(p)}>OK</button>}</div>
        <div className="text-right text-xs"><div className={clsx('font-mono', neg(u?.profit))}>{rub(u?.profit)} / шт</div><div className={clsx('font-mono', u?.margin != null && u.margin * 100 < target ? 'text-red-700' : 'text-slate-400')}>маржа {pc(u?.margin, 0)}</div></div>
      </div>
    </div>
  );
}
