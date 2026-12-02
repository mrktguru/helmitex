import { Fragment, useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import type { AnalyticsApi, Basis, Scheme } from './api';
import { HeatTable, SHOP_METRICS, derive } from './heat';
import { Legend, MultiPanel } from './charts';
import { C, MONF, Panel, Seg, dm, fmt, kr, pc, rub } from './ui';

type Gran = 'day' | 'week' | 'month';

export default function Summary({ api, from, to, basis, scheme }: { api: AnalyticsApi; from: string; to: string; basis: Basis; scheme: Scheme }) {
  const [gran, setGran] = useState<Gran>('day');
  // меньше недели в месяце — открываем прошлый
  const [month, setMonth] = useState(() => (+to.slice(8, 10) <= 7 ? new Date(Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 2, 1)).toISOString().slice(0, 7) : to.slice(0, 7)));
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // раскрытые строки «Куда уходят деньги»
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  useEffect(() => {
    let live = true; setBusy(true); setErr('');
    api.summary({ from, to, gran, basis, scheme, month }).then((d) => live && setData(d)).catch((e) => live && setErr(e.message)).finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [from, to, gran, basis, scheme, month]);
  const months = useMemo(() => { const out: [string, string][] = []; for (let i = 2; i >= 0; i--) { const d = new Date(Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1 - i, 1)); const k = d.toISOString().slice(0, 7); out.push([k, MONF[d.getUTCMonth()]]); } return out; }, [to]);

  if (!data) return <Panel><p className="text-sm text-slate-500">{err ? <span className="text-red-700">{err}</span> : 'Считаю… Первый раз модуль загружает начисления Ozon за 4 месяца — это может занять пару минут.'}</p></Panel>;
  const M = derive(data.month.cur), P = derive(data.month.prev);
  const d = (k: string, up: 1 | -1 | 0) => {
    const c = M[k], p = P[k]; if (c == null || p == null || !p) return null;
    const norm = M.days !== P.days ? [c / M.days, p / P.days] : [c, p];
    const x = (norm[0] - norm[1]) / Math.abs(norm[1]);
    return { t: `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}%`, good: up === 0 ? null : (x > 0) === (up > 0) };
  };
  const tiles: [string, string, string, 1 | -1 | 0, string][] = [
    ['Заказы', 'orders', fmt(M.orders), 1, `органика ${pc(M.orgShare, 0)}`],
    ['Выручка', 'rev', kr(M.rev), 1, `${fmt(M.units)} шт ${basis === 'accr' ? 'начислено' : 'выкуп (прогноз)'}`],
    ['К выплате от Ozon', 'payout', kr(M.payout), 1, `${pc(M.payout / M.rev, 0)} от выручки`],
    ['Реклама', 'ads', kr(M.ads), -1, `ДРР ${pc(M.drr)}`],
    ['Налоги', 'tax', kr(M.tax), 0, `с оплаты покупателей ${kr(M.taxBase)}`],
    ['Чистая прибыль', 'net', kr(M.net), 1, `маржа ${pc(M.margin)}`],
  ];
  // [подпись, сумма, тип строки, что внутри: поле Money по артикулам | кампании | расходы магазина]
  const wf: [string, number, string | undefined, string | undefined][] = [
    ['Выручка по цене продажи', M.rev, 'start', 'rev'], ['Комиссия Ozon', -M.comm, undefined, 'comm'], ['Логистика', -M.logi, undefined, 'logi'], ['Эквайринг', -M.acq, undefined, 'acq'],
    ['Хранение и сборы', -M.fees, undefined, 'fees'], ['Возвраты', -M.ret, undefined, 'ret'],
    ['= К выплате от Ozon', M.payout, 'sub', undefined], ['Реклама: клики', -M.adsClick, undefined, 'campaigns'], ['Реклама: оплата за заказ', -M.adsOrder, undefined, 'adsOrder'],
    ...(M.adsAll ? [['Реклама: оплата за заказ — все товары', -M.adsAll, undefined, 'adsAll'] as [string, number, string | undefined, string | undefined]] : []),
    ['Подписки и расходы магазина', -M.shop, undefined, 'shop'], ['Себестоимость', -M.cost, undefined, 'cost'], ['Налоги', -M.tax, undefined, undefined], ['= Чистая прибыль', M.net, 'total', undefined],
  ];
  const bd = data.month.breakdown;
  // строки раскрытия: [ключ, подпись, сумма (₽, со знаком строки), подпись под ней]
  const subRows = (kind: string, sign: number): [string, string, number, string | null][] => {
    if (!bd) return [];
    if (kind === 'campaigns') return (bd.campaigns ?? []).map((c: any) => [c.id, c.title, sign * c.spend, `${fmt(c.clicks)} кликов · ${fmt(c.orders)} заказов · ДРР ${pc(c.ordersMoney ? c.spend / c.ordersMoney : null, 0)}${c.state && c.state !== 'CAMPAIGN_STATE_RUNNING' ? ' · не активна' : ''}`]);
    if (kind === 'adsAll') return (bd.cpoAll ?? []).map((c: any) => [c.id, c.title, sign * c.amount, 'по товарам Ozon не делит — только расход магазина']);
    if (kind === 'shop') return bd.shop.map((s: any) => [s.key, s.label, sign * s.amount, s.cat === 'subscription' ? (s.charged ? `подписка · списано в месяце ${rub(s.charged)}, делится на 30 дней` : 'подписка · списана в прошлом месяце, делится на 30 дней') : null]);
    return bd.skus.filter((x: any) => Math.abs(x[kind]) >= 0.5).sort((a: any, b: any) => Math.abs(b[kind]) - Math.abs(a[kind]))
      .map((x: any) => [x.sku, x.name, sign * x[kind], kind === 'rev' ? `${fmt(x.units)} шт` : x.units ? `${rub(x[kind] / x.units, 1)} на шт` : null]);
  };

  const daily = data.daily.map(derive);
  const rows = data.buckets.map(derive);
  const metrics = basis === 'accr' ? SHOP_METRICS : SHOP_METRICS.filter((m) => m.k !== 'bonus');
  const subs = data.shopFees.filter((f: any) => f.cat === 'subscription');

  return (
    <div className={clsx('space-y-4 transition-opacity', busy && 'opacity-60')}>
      {err && <p className="text-sm text-red-700 bg-red-50 border border-red-100 rounded-xl px-4 py-3">{err}</p>}
      <Panel title="Итог за месяц" right={<div className="flex items-center gap-3"><span className="text-xs text-slate-500">{MONF[+month.slice(5) - 1]}{data.month.days < 28 ? ` (${data.month.days} дн., к прошлому — по среднему в день)` : ' к прошлому месяцу'}</span><Seg value={month} options={months} onChange={setMonth} label="Месяц" /></div>}>
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          {tiles.map(([l, k, v, up, h], i) => { const x = d(k, up); return (
            <div key={k} className={clsx('rounded-lg border p-3', i === 5 ? 'border-brand-300 bg-brand-50/40' : 'border-slate-200')}>
              <div className="text-xs text-slate-500">{l}</div>
              <div className={clsx('font-mono tabular-nums text-xl font-semibold mt-1', i === 5 && M.net < 0 && 'text-red-700')}>{v}</div>
              <div className="flex justify-between gap-2 mt-0.5 text-[11.5px]"><span className="text-slate-500">{h}</span><span className={clsx('font-mono', !x || x.good == null ? 'text-slate-400' : x.good ? 'text-green-700' : 'text-orange-700')}>{x?.t ?? ''}</span></div>
            </div>); })}
        </div>
        <div className="grid lg:grid-cols-[1fr_300px] gap-6 mt-5">
          <div>
            <div className="flex items-baseline justify-between mb-2"><h3 className="text-sm font-semibold">Куда уходят деньги</h3><span className="text-xs text-slate-500">% от выручки по цене продажи</span></div>
            <div className="space-y-1.5">{wf.map(([l, v, t, kind]) => {
              const subs = kind && Math.abs(v) >= 0.5 ? subRows(kind, kind === 'rev' ? 1 : -1) : []; // расходы — с минусом, как строка
              const can = subs.length > 0, isOpen = can && open.has(l);
              return (
                <Fragment key={l}>
                  <div className={clsx('grid grid-cols-[minmax(160px,230px)_1fr_120px_56px] items-center gap-3 text-sm', t && 'font-semibold')}>
                    {can ? <button type="button" onClick={() => toggle(l)} aria-expanded={isOpen} className="text-left flex items-center gap-1.5 hover:text-brand-700">
                      <span className={clsx('inline-block w-3 text-slate-400 transition-transform', isOpen && 'rotate-90')}>▸</span>{l}<span className="text-[11px] font-normal text-slate-400">{subs.length}</span></button>
                      : <span className="pl-[18px]">{l}</span>}
                    <div className="h-3.5 bg-slate-100 rounded"><div className={clsx('h-3.5 rounded', t === 'total' ? (v < 0 ? 'bg-red-500' : 'bg-brand-600') : t ? 'bg-slate-300' : 'bg-red-200')} style={{ width: `${Math.min(100, Math.abs(v) / (M.rev || 1) * 100)}%` }} /></div>
                    <span className={clsx('font-mono tabular-nums text-right', v < 0 && 'text-red-700')}>{rub(v)}</span><span className="font-mono tabular-nums text-right text-slate-400">{pc(v / (M.rev || 1))}</span>
                  </div>
                  {isOpen && <div className="ml-[18px] pl-3 border-l-2 border-slate-200 space-y-1 pb-1">
                    {subs.map(([k, name, sv, note]) => (
                      <div key={k} className="grid grid-cols-[minmax(142px,212px)_1fr_120px_56px] items-center gap-3 text-[13px]">
                        <div className="min-w-0"><div className="truncate" title={name}>{name}</div>{note && <div className="text-[11px] text-slate-500 truncate" title={note}>{note}</div>}</div>
                        <div className="h-2.5 bg-slate-50 rounded"><div className={clsx('h-2.5 rounded', sv < 0 ? 'bg-red-200/80' : 'bg-slate-300/80')} style={{ width: `${Math.min(100, Math.abs(sv) / (M.rev || 1) * 100)}%` }} /></div>
                        <span className={clsx('font-mono tabular-nums text-right', sv < 0 && 'text-red-700')}>{rub(sv)}</span>
                        <span className="font-mono tabular-nums text-right text-slate-400" title="доля в строке">{pc(v ? sv / v : null, 0)}</span>
                      </div>))}
                    {kind === 'campaigns' && Math.abs(subs.reduce((a, x) => a + x[2], 0) - v) > 1 && <p className="text-[11px] text-slate-500">Сумма по кампаниям без учёта схемы FBO/FBS — строка выше считает долю выбранной схемы.</p>}
                  </div>}
                </Fragment>);
            })}</div>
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
          { t: 'Реклама, ₽ (столбцы) · ДРР, % (линия)', h: 100, lines: [{ v: (r) => (r.drr != null ? r.drr * 100 : null), c: C.fg }], zero: false, f: (v) => `${fmt(v, 1)}%`, right: { v: (r) => r.ads, c: C.ad, op: 0.3, f: (v) => rub(v) } },
        ]} tip={(r) => (
          <div className="px-3.5 py-2.5 grid grid-cols-[1fr_auto] gap-y-0.5">
            <span className="col-span-2 font-semibold mb-1">{dm(r.key)}</span>
            {[['Заказы', fmt(r.orders)], ['Выручка', rub(r.rev)], ['К выплате', rub(r.payout)], ['Реклама', rub(r.ads)], ['Себестоимость', rub(r.cost)], ['Налоги', rub(r.tax)], ['Чистая прибыль', rub(r.net)], ['Маржа', pc(r.margin)]].map(([l, v]) => <Fragment key={l}><span className="text-slate-500">{l}</span><span className="font-mono text-right">{v}</span></Fragment>)}
          </div>
        )} />
      </Panel>

      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <div className="flex items-center gap-3"><h2 className="font-semibold">Вся статистика магазина</h2><Seg value={gran} options={[['day', 'Дни'], ['week', 'Недели'], ['month', 'Месяцы']]} onChange={setGran} label="Детализация" /></div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500"><span className="flex items-center gap-1.5"><i className="w-3.5 h-3 rounded-sm" style={{ background: 'rgba(21,128,61,.18)' }} />лучше</span><span className="flex items-center gap-1.5"><i className="w-3.5 h-3 rounded-sm" style={{ background: 'rgba(234,88,12,.18)' }} />хуже</span><span>к предыдущему периоду · неполные — по среднему в день</span></div>
        </div>
        <HeatTable rows={rows} metrics={metrics} gran={gran} />
      </section>
      <p className="text-[11px] text-slate-500">Период таблицы и графика: {dm(from)}–{dm(to)}. {basis === 'orders' ? 'По заказам — прогноз: заказы × выкуп × затраты на 1 шт по начислениям последних 28 дней.' : 'По начислениям — факт Ozon по дате начисления (доставка ≈ через 3 дня после заказа).'} Реклама — по дате расхода.</p>
    </div>
  );
}
