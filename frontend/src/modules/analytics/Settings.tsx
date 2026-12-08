import { useEffect, useState } from 'react';
import clsx from 'clsx';
import type { AnalyticsApi } from './api';
import { Panel, ProductImg, Switch, btnP, btnS, fmt, numIn, parse, rub, todayMsk, addDays, useNarrow } from './ui';

const MODES: [string, string][] = [['usn6', 'УСН «Доходы»'], ['usn15', 'УСН «Доходы − расходы»'], ['usnvat', 'УСН «Доходы» + НДС 5% / 7% (без вычетов)'], ['osno', 'ОСНО: НДС + налог на прибыль']];
const CATS: [string, string][] = [['acq', 'Эквайринг'], ['fees', 'Хранение и сборы по товару'], ['subscription', 'Подписка (делится на 30 дней)'], ['shop', 'Прочий расход магазина'], ['ads', 'Реклама (уже учтена по SKU)'], ['ignore', 'Не учитывать']];

export default function Settings({ api }: { api: AnalyticsApi }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [ver, setVer] = useState(0);
  const [msg, setMsg] = useState('');
  useEffect(() => { api.settings().then(setD).catch((e) => setErr(e.message)); }, [ver]);
  const reload = () => setVer((v) => v + 1);
  if (!d) return <Panel><p className="text-sm text-slate-500">{err || 'Загружаю…'}</p></Panel>;
  const s = d.settings;
  async function save(patch: Record<string, unknown>, ok = 'Сохранено') { setMsg(''); try { await api.saveSettings(patch); setMsg(ok); reload(); } catch (e: any) { setMsg(e.message); } }

  return (
    <div className="space-y-4">
      {msg && <p className={clsx('text-sm rounded-xl px-4 py-2.5 border', msg === 'Сохранено' ? 'bg-emerald-50 border-emerald-200' : 'bg-red-50 border-red-100 text-red-700')}>{msg}</p>}
      <div className="grid lg:grid-cols-2 gap-4 items-start">
        <Panel title="Себестоимость и плановая реклама" className="lg:row-span-3">
          <p className="text-xs text-slate-500 mb-3">Себестоимость вводится вручную и действует с указанной даты — прошлые периоды считаются по действовавшей тогда. Без неё в расчётах берётся себестоимость из Ozon. Плановый % рекламы — для минимальной цены и максимального ДРР.</p>
          <div className="divide-y divide-slate-100">{d.products.map((p: any) => <CostRow key={p.sku} p={p} api={api} reload={reload} defAds={s.defaults.adsPlan} />)}</div>
        </Panel>
        <TaxPanel tax={s.tax} save={save} />
        <Panel title="Маржинальность">
          <MarginForm m={s.margin} defaults={s.defaults} save={save} />
        </Panel>
        <Panel title="Кросс-докинг" right={<span className="text-xs text-slate-500">тарифы Ozon от {d.xdockTariffsDate?.split('-').reverse().join('.')}</span>}>
          <XdockForm x={s.xdock} zones={d.xdockZones ?? []} save={save} />
        </Panel>
      </div>
      <Panel title="Типы начислений Ozon" right={<span className="text-xs text-slate-500">за 60 дней · названия — из справочника Ozon, категорию можно поменять</span>}>
        <FeeTypes list={d.feeTypes} current={s.feeTypes} save={save} />
      </Panel>
      <Panel title="Данные">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-slate-600">Перезагрузить начисления и оплату за заказ за 30 дней (если Ozon пересчитал задним числом):</span>
          <button className={btnS} onClick={async () => { await api.resync(addDays(todayMsk(), -30), todayMsk()); setMsg('Сохранено'); }}>Перезагрузить</button>
        </div>
      </Panel>
    </div>
  );
}

// Кросс-докинг в юнит-экономике: на 1 шт = литраж × тариф за 1 л (кластеры — куда отгружался товар, зоны — по долям) + грузоместо ÷ штук
function XdockForm({ x, zones, save }: { x: any; zones: string[]; save: (p: Record<string, unknown>) => Promise<void> }) {
  const [mode, setMode] = useState<string>(x.mode);
  const [pack, setPack] = useState<string>(x.pack);
  const [zs, setZs] = useState<{ zone: string; share: string }[]>(x.zones.map((z: any) => ({ zone: z.zone, share: String(z.share) })));
  const [fees, setFees] = useState({ placeFee: String(x.placeFee), pvzFee: String(x.pvzFee), perPlace: String(x.perPlace) });
  const sel = 'h-8 border border-slate-300 rounded-md px-2 text-sm bg-white';
  const sum = zs.reduce((a, z) => a + (parse(z.share) ?? 0), 0);
  const submit = () => save({ xdock: {
    mode, pack, zones: zs.filter((z) => z.zone).map((z) => ({ zone: z.zone, share: parse(z.share) ?? 0 })),
    placeFee: parse(fees.placeFee) ?? 0, pvzFee: parse(fees.pvzFee) ?? 0, perPlace: Math.max(1, parse(fees.perPlace) ?? 1),
  } });
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-slate-500">Ozon списывает кросс-докинг на поставку, без товара. В юнит-экономике — оценкой на 1 шт: литраж × средний тариф за 1 л + (приём грузоместа + доставка ПВЗ → СЦ) ÷ штук в грузоместе. Тариф взвешен по кластерам, куда отгружался товар (FBO-заказы за 90 дней), и по долям зон приёма. Фактические списания — в Сводке магазина. Литраж — в карточке товара.</p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-slate-600">Считать</span>
        <select className={sel} value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Считать кросс-докинг">
          <option value="auto">если есть в начислениях</option><option value="on">всегда</option><option value="off">не считать</option>
        </select>
        <span className="text-slate-600 sm:ml-2">Упаковка</span>
        <select className={sel} value={pack} onChange={(e) => setPack(e.target.value)} aria-label="Упаковка"><option value="box">коробка</option><option value="pallet">палета</option></select>
      </div>
      <div>
        <div className="text-[11px] text-slate-500 mb-1">Зоны приёма поставки и доля поставок, %</div>
        {zs.map((z, i) => (
          <div key={i} className="flex items-center gap-2 mb-1.5">
            <select className={clsx(sel, 'flex-1')} value={z.zone} onChange={(e) => setZs(zs.map((y, j) => (j === i ? { ...y, zone: e.target.value } : y)))} aria-label="Зона приёма">
              {zones.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <input className={clsx(numIn, 'w-16')} value={z.share} onChange={(e) => setZs(zs.map((y, j) => (j === i ? { ...y, share: e.target.value } : y)))} aria-label={`Доля ${z.zone}`} />
            <button className="text-slate-400 hover:text-red-600 px-1" onClick={() => setZs(zs.filter((_, j) => j !== i))} aria-label={`Убрать ${z.zone}`}>×</button>
          </div>))}
        <div className="flex items-center gap-3"><button className="text-xs text-brand-700 hover:underline" onClick={() => setZs([...zs, { zone: zones[0] ?? '', share: '0' }])}>+ зона</button>{Math.abs(sum - 100) > 0.5 && sum > 0 && <span className="text-[11px] text-slate-500">сумма {fmt(sum)}% — доли нормируются</span>}</div>
      </div>
      <div className="grid grid-cols-3 gap-2 items-end">
        {([['placeFee', 'Приём грузоместа, ₽'], ['pvzFee', 'Доставка ПВЗ → СЦ, ₽'], ['perPlace', 'Штук в грузоместе']] as const).map(([k, l]) => (
          <label key={k} className="block"><span className="block text-[11px] leading-tight text-slate-500">{l}</span><input className={clsx(numIn, 'w-full mt-0.5')} value={fees[k]} onChange={(e) => setFees({ ...fees, [k]: e.target.value })} /></label>))}
      </div>
      <div className="flex justify-end"><button className={btnP} onClick={submit}>Сохранить</button></div>
    </div>
  );
}

function CostRow({ p, api, reload, defAds }: { p: any; api: AnalyticsApi; reload: () => void; defAds: number }) {
  const last = p.costs[p.costs.length - 1];
  const [cost, setCost] = useState(last ? String(last.cost) : '');
  const [from, setFrom] = useState(todayMsk());
  const [ads, setAds] = useState(String(Math.round((p.plan.adsPlan ?? defAds) * 1000) / 10));
  const [toOzon, setToOzon] = useState(true);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const c = parse(cost); if (c != null && (!last || c !== last.cost)) await api.setCost(p.sku, { from, cost: c, toOzon });
      const a = parse(ads); if (a != null && Math.abs(a / 100 - (p.plan.adsPlan ?? defAds)) > 1e-6) await api.plan(p.sku, { adsPlan: a / 100 });
      reload();
    } catch (e: any) { alert(e.message); }
    setBusy(false);
  }
  return (
    <div className="py-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-3 min-w-0 w-full sm:w-auto sm:flex-1">
          <ProductImg src={p.image} className="w-9 h-9" />
          <div className="min-w-0 flex-1"><div className="text-sm font-medium line-clamp-2 sm:truncate leading-tight sm:leading-normal" title={p.name}>{p.name}</div><div className="text-xs text-slate-400 font-mono">{p.sku}</div></div>
        </div>
        <div className="grid grid-cols-[1fr_1.5fr_0.8fr] gap-2 w-full sm:w-auto sm:flex sm:items-center sm:gap-3">
          <label className="text-[11px] text-slate-500 min-w-0">Себест., ₽<input className={clsx(numIn, 'block mt-0.5 max-sm:w-full')} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="—" /></label>
          <label className="text-[11px] text-slate-500 min-w-0">С даты<input type="date" className="block mt-0.5 h-8 border border-slate-300 rounded-md px-1.5 text-sm max-sm:w-full bg-white" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-[11px] text-slate-500 min-w-0">Реклама, %<input className={clsx(numIn, 'block mt-0.5 w-16 max-sm:w-full')} value={ads} onChange={(e) => setAds(e.target.value)} /></label>
          <button className={clsx(btnP, 'h-8 self-end hidden sm:block')} disabled={busy} onClick={save}>Сохранить</button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 sm:mt-1 sm:ml-12 text-[12px]">
        <label className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" className="accent-brand-600" checked={toOzon} onChange={(e) => setToOzon(e.target.checked)} />обновить и в Ozon</label>
        {p.costs.length > 0 && <button className="text-brand-700 hover:underline" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} история ({p.costs.length})</button>}
        <button className={clsx(btnP, 'h-8 ml-auto sm:hidden')} disabled={busy} onClick={save}>Сохранить</button>
      </div>
      {open && <ul className="sm:ml-12 mt-1 space-y-0.5 text-xs font-mono text-slate-600">{[...p.costs].reverse().map((c: any) => (
        <li key={c.from} className="flex items-center gap-3">с {c.from.split('-').reverse().join('.')} — {rub(c.cost, 2)}<button className="text-red-600 hover:underline font-ui" onClick={async () => { if (confirm('Удалить запись?')) { await api.deleteCost(p.sku, c.from); reload(); } }}>удалить</button></li>))}</ul>}
    </div>
  );
}

function TaxPanel({ tax, save }: { tax: any[]; save: (p: Record<string, unknown>) => Promise<void> }) {
  const [rows, setRows] = useState<any[]>(tax);
  const set = (i: number, patch: any) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return (
    <Panel title="Налогообложение">
      <p className="text-xs text-slate-500 mb-2">Режим действует с даты; отчёт за период на стыке посчитается по обоим. База налога — сумма, которую заплатил покупатель (без баллов за скидки и других доплат Ozon).</p>
      <div className="space-y-3">{rows.map((r, i) => (
        <div key={i} className="grid grid-cols-2 sm:grid-cols-[130px_1fr] gap-2 items-end border-t border-slate-100 pt-3 first:border-0 first:pt-0">
          <label className="text-[11px] text-slate-500">С даты<input type="date" className="block w-full mt-0.5 h-8 border border-slate-300 rounded-md px-1.5 text-sm" value={r.from} onChange={(e) => set(i, { from: e.target.value })} /></label>
          <label className="text-[11px] text-slate-500">Режим<select className="block w-full mt-0.5 h-8 border border-slate-300 rounded-md px-1.5 text-sm bg-white" value={r.mode} onChange={(e) => set(i, { mode: e.target.value, rate: e.target.value === 'usn15' ? 15 : e.target.value === 'osno' ? 0 : 6, vat: e.target.value === 'osno' ? 22 : e.target.value === 'usnvat' ? 5 : 0 })}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <div className="col-span-2 flex flex-wrap gap-3">
            {r.mode !== 'osno' && <label className="text-[11px] text-slate-500">Ставка УСН, %<input className={clsx(numIn, 'block mt-0.5 w-16')} value={r.rate} onChange={(e) => set(i, { rate: parse(e.target.value) ?? 0 })} /></label>}
            {(r.mode === 'usnvat' || r.mode === 'osno') && <label className="text-[11px] text-slate-500">НДС, %<input className={clsx(numIn, 'block mt-0.5 w-16')} value={r.vat} onChange={(e) => set(i, { vat: parse(e.target.value) ?? 0 })} /></label>}
            {r.mode === 'osno' && <label className="text-[11px] text-slate-500">Налог на прибыль, %<input className={clsx(numIn, 'block mt-0.5 w-16')} value={r.profitTax} onChange={(e) => set(i, { profitTax: parse(e.target.value) ?? 0 })} /></label>}
            {rows.length > 1 && <button className="text-xs text-red-600 hover:underline self-end pb-2" onClick={() => setRows(rows.filter((_, k) => k !== i))}>удалить период</button>}
          </div>
        </div>))}</div>
      <div className="flex items-center justify-between mt-3">
        <button className="text-sm text-brand-700 hover:underline" onClick={() => setRows([...rows, { from: '2027-01-01', mode: 'osno', rate: 0, vat: 22, profitTax: 25 }])}>+ Добавить период</button>
        <button className={btnP} onClick={() => save({ tax: rows })}>Сохранить</button>
      </div>
    </Panel>
  );
}

function MarginForm({ m, defaults, save }: { m: any; defaults: any; save: (p: Record<string, unknown>) => Promise<void> }) {
  const [v, setV] = useState({ ...m }); const [df, setDf] = useState({ ...defaults, adsPlan: String(Math.round(defaults.adsPlan * 1000) / 10), elasticity: String(defaults.elasticity) });
  return (
    <div className="space-y-3">
      <label className="block text-[11px] text-slate-500">Считать маржу как<select className="block w-full mt-0.5 h-9 border border-slate-300 rounded-md px-2 text-sm bg-white" value={v.mode} onChange={(e) => setV({ ...v, mode: e.target.value })}>
        <option value="price">Прибыль / цена продажи</option><option value="payout">Прибыль / выплата Ozon за продажу</option><option value="roi">Прибыль / себестоимость (ROI)</option></select></label>
      <div className="flex items-center gap-2 text-sm"><Switch on={v.afterTax} onChange={(x) => setV({ ...v, afterTax: x })} label="Прибыль после налогов" />Прибыль после налогов</div>
      <div className="flex flex-wrap gap-3">
        <label className="text-[11px] text-slate-500">Целевая маржа, %<input className={clsx(numIn, 'block mt-0.5')} value={v.target} onChange={(e) => setV({ ...v, target: parse(e.target.value) ?? 0 })} /></label>
        <label className="text-[11px] text-slate-500">Плановая реклама по умолч., %<input className={clsx(numIn, 'block mt-0.5')} value={df.adsPlan} onChange={(e) => setDf({ ...df, adsPlan: e.target.value })} /></label>
        <label className="text-[11px] text-slate-500" title="на сколько % меняются заказы при изменении цены на 1%, если по истории товара не посчитать">Эластичность по умолч.<input className={clsx(numIn, 'block mt-0.5')} value={df.elasticity} onChange={(e) => setDf({ ...df, elasticity: e.target.value })} /></label>
      </div>
      <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2">По умолчанию: <b>прибыль = выплата Ozon за продажу − реклама − подписки и расходы магазина − налоги − себестоимость</b>, <b>маржа = прибыль ÷ себестоимость</b>: себестоимость 100 ₽, после всех расходов и налога остаётся 130 ₽ → маржа 30%. Минимальная цена — с плановой рекламой, отчёты — с фактической.</p>
      <div className="flex justify-end"><button className={btnP} onClick={() => save({ margin: v, defaults: { ...defaults, adsPlan: (parse(df.adsPlan) ?? 15) / 100, elasticity: Math.min(0, parse(df.elasticity) ?? -1.5) } })}>Сохранить</button></div>
    </div>
  );
}

function FeeTypes({ list, current, save }: { list: any[]; current: Record<string, any>; save: (p: Record<string, unknown>) => Promise<void> }) {
  const [v, setV] = useState<Record<string, { label: string; cat: string }>>(() => Object.fromEntries(list.map((x) => [x.key, { label: x.label, cat: x.cat }])));
  const narrow = useNarrow();
  return (
    <div>
      {narrow ? <div className="divide-y divide-slate-100">{list.map((x) => (
        <div key={x.key} className="py-2.5 space-y-1.5">
          <div className="flex justify-between gap-3 text-xs"><span className="font-mono text-slate-500 truncate" title={x.code}>{x.key.startsWith('item') ? 'по товару' : 'магазин'} · {x.key.split(':')[1]}</span><span className="font-mono text-slate-700 shrink-0">{rub(x.amount)}</span></div>
          <input className="w-full h-8 border border-slate-300 rounded-md px-2 text-sm" aria-label="Название" value={v[x.key]?.label ?? ''} onChange={(e) => setV({ ...v, [x.key]: { ...v[x.key], label: e.target.value } })} />
          <select className="w-full h-8 border border-slate-300 rounded-md px-1.5 text-sm bg-white" aria-label="Категория" value={v[x.key]?.cat} onChange={(e) => setV({ ...v, [x.key]: { ...v[x.key], cat: e.target.value } })}>{CATS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select>
        </div>))}</div>
      : <table className="w-full text-sm"><thead><tr className="text-xs text-slate-500"><th className="text-left font-medium py-1">Тип</th><th className="text-left font-medium">Название</th><th className="text-left font-medium">Категория</th><th className="text-right font-medium">Сумма за 60 дн.</th></tr></thead>
        <tbody>{list.map((x) => (
          <tr key={x.key} className="border-t border-slate-100">
            <td className="py-1.5 font-mono text-xs text-slate-500 whitespace-nowrap" title={x.code}>{x.key.startsWith('item') ? 'по товару' : 'магазин'} · {x.key.split(':')[1]}</td>
            <td><input className="w-full max-w-[280px] h-8 border border-slate-300 rounded-md px-2 text-sm" value={v[x.key]?.label ?? ''} onChange={(e) => setV({ ...v, [x.key]: { ...v[x.key], label: e.target.value } })} /></td>
            <td><select className="h-8 border border-slate-300 rounded-md px-1.5 text-sm bg-white" value={v[x.key]?.cat} onChange={(e) => setV({ ...v, [x.key]: { ...v[x.key], cat: e.target.value } })}>{CATS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select></td>
            <td className="text-right font-mono">{rub(x.amount)}</td>
          </tr>))}</tbody></table>}
      <div className="flex justify-end mt-3"><button className={btnP} onClick={() => { const changed = Object.fromEntries(Object.entries(v).filter(([k, x]) => { const o = list.find((y) => y.key === k); return !o || o.label !== x.label || o.cat !== x.cat; })); save({ feeTypes: { ...current, ...changed } }); }}>Сохранить</button></div>
      <p className="text-[11px] text-slate-500 mt-1">{fmt(list.length)} типов. Подписки (Premium Plus и др.) делятся на 30 дней от даты списания; реклама по SKU берётся из Performance API, поэтому строки «Реклама» не учитываются второй раз.</p>
    </div>
  );
}
