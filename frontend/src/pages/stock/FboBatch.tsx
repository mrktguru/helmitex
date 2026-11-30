import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { api, downloadFile } from '../../api/client';
import { FBO_STATUS, btnPrimary, btnSecondary } from './common';
import OzonPlacePicker, { Place } from './OzonPlacePicker';

// Отправка FBO: слоты для всех кластеров на одном экране → бронь → грузоместа и стикеры автопилотом → один PDF

type Slot = { from: string; to: string };
type Slots = { timezone: string | null; fetchedAt?: string; week: number; weeks: number; from: string; to: string; days: { date: string; slots: Slot[] }[] };

const hm = (s: string) => s.slice(11, 16);
const dayLabel = (d: string) => new Date(d.slice(0, 10) + 'T12:00:00').toLocaleDateString('ru-RU', { weekday: 'short', day: '2-digit', month: '2-digit' });
const slotLabel = (x: Slot) => `${dayLabel(x.from)} ${hm(x.from)}–${hm(x.to)}`;
const UNBOOKED = ['DRAFT', 'OZON_DRAFT'];
const STEP_IDX: Record<string, number> = { DRAFT: 0, OZON_DRAFT: 1, BOOKED: 2, CARGOES_SET: 3, LABELS_READY: 4, SHIPPED: 4, COMPLETED: 4 };
const RUN_TEXT = ['Создаю черновик…', 'Бронирую слот…', 'Передаю грузоместа…', 'Получаю стикеры…'];
const DOTS = ['#dc2626', '#ea580c', '#7c3aed', '#d97706', '#0891b2', '#16a34a', '#db2777', '#4f46e5', '#0d9488', '#65a30d'];

const plural = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;

function Spin() {
  return <svg className="animate-spin inline-block" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path d="M12 3a9 9 0 109 9" strokeLinecap="round" /></svg>;
}

// Шаги поставки: черновик → заявка → грузоместа → стикеры
function Steps({ s }: { s: any }) {
  const idx = STEP_IDX[s.status] ?? 0;
  const err = !!s.lastError && !s.autoPrepare && !s.autoDraft && idx < 4;
  const names = ['Черновик', 'Заявка', 'Грузоместа', 'Стикеры'];
  return (
    <div className="flex items-center gap-1">
      {names.map((n, i) => {
        const st = i < idx ? 'ok' : i === idx && (s.autoPrepare || s.autoDraft) ? 'run' : i === idx && err ? 'err' : 'wait';
        return (
          <span key={n} className="flex items-center gap-1" title={n}>
            <span className={clsx('w-[22px] h-[22px] rounded-full inline-flex items-center justify-center text-[11px] font-bold',
              st === 'ok' && 'bg-brand-500 text-white', st === 'run' && 'border-2 border-brand-500 text-brand-700 bg-white',
              st === 'err' && 'bg-red-600 text-white', st === 'wait' && 'bg-slate-200 text-slate-400')}>
              {st === 'ok' ? '✓' : st === 'run' ? <Spin /> : st === 'err' ? '!' : i + 1}
            </span>
            {i < 3 && <span className={clsx('h-0.5 w-2.5', st === 'ok' ? 'bg-brand-500' : 'bg-slate-200')} />}
          </span>
        );
      })}
    </div>
  );
}

// Выбор слота: на телефоне — дни лентой и время плиткой, на десктопе — сетка «время × день»
function SlotPicker({ data, loading, week, sel, onSel, onWeek, onRefresh, disabled }: {
  data: Slots | null | undefined; loading: boolean; week: number; sel: Slot | null;
  onSel: (x: Slot) => void; onWeek: (w: number) => void; onRefresh: () => void; disabled?: boolean;
}) {
  const days = data?.days ?? [];
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => {
    const has = (d: string | null) => !!d && days.some((x) => x.date === d);
    if (sel && days.some((x) => x.slots.some((y) => y.from === sel.from))) setDay(days.find((x) => x.slots.some((y) => y.from === sel.from))!.date);
    else if (!has(day)) setDay(days[0]?.date ?? null);
  }, [data, sel?.from]);
  const times = [...new Set(days.flatMap((d) => d.slots.map((x) => hm(x.from))))].sort();
  const cols: string[] = [];
  if (data) for (let t = Date.parse(data.from + 'T12:00:00'); t <= Date.parse(data.to + 'T12:00:00'); t += 86400_000) cols.push(new Date(t).toISOString().slice(0, 10));
  const cur = days.find((d) => d.date === day);
  const btn = (x: Slot, label: string) => (
    <button key={x.from} disabled={disabled} onClick={() => onSel(x)}
      className={clsx('border rounded-lg px-1.5 py-1.5 text-[12.5px] font-semibold tabular-nums whitespace-nowrap',
        sel?.from === x.from ? 'bg-brand-600 border-brand-600 text-white' : 'bg-white border-slate-300 hover:border-brand-500 hover:bg-brand-50')}>
      {label}
    </button>
  );

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button disabled={loading || week === 0} onClick={() => onWeek(week - 1)} className={btnSecondary + ' !py-1 !px-2.5'}>←</button>
        <span className="tabular-nums text-slate-700 min-w-[10rem] text-center">{data ? `${dayLabel(data.from)} — ${dayLabel(data.to)}` : 'Загружаю…'}</span>
        <button disabled={loading || week >= (data?.weeks ?? 4) - 1} onClick={() => onWeek(week + 1)} className={btnSecondary + ' !py-1 !px-2.5'}>→</button>
        <span className="hidden sm:inline text-xs text-slate-500">неделя {week + 1} из {data?.weeks ?? 4}</span>
        <span className="flex-1" />
        <button disabled={loading} onClick={onRefresh} className="text-xs text-brand-700 hover:underline">{loading ? <Spin /> : '↻ обновить'}</button>
      </div>
      {loading && !data ? <p className="text-sm text-slate-500"><Spin /> Загружаю слоты Ozon…</p>
        : !days.length ? <p className="text-sm text-amber-700">На эту неделю свободных слотов нет — посмотрите следующую.</p> : (
        <>
          {/* телефон */}
          <div className="md:hidden space-y-2">
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {days.map((d) => (
                <button key={d.date} onClick={() => setDay(d.date)}
                  className={clsx('flex-none border rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold', d.date === day ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-slate-300 bg-white')}>
                  {dayLabel(d.date)}<div className="text-[10px] font-normal text-slate-500">{d.slots.length} {plural(d.slots.length, 'слот', 'слота', 'слотов')}</div>
                </button>
              ))}
            </div>
            <div className="grid grid-cols-4 gap-1.5">{cur?.slots.map((x) => btn(x, hm(x.from)))}</div>
          </div>
          {/* десктоп */}
          <div className="hidden md:block overflow-x-auto">
            <div className="grid gap-1.5 min-w-[560px]" style={{ gridTemplateColumns: `52px repeat(${cols.length}, minmax(0,1fr))` }}>
              <div />
              {cols.map((c) => <div key={c} className="text-[12px] text-slate-600 text-center font-medium">{dayLabel(c)}</div>)}
              {times.map((t) => (
                <div key={t} className="contents">
                  <div className="text-[12px] text-slate-500 text-right pr-1 self-center tabular-nums">{t}</div>
                  {cols.map((c) => {
                    const x = days.find((d) => d.date.slice(0, 10) === c)?.slots.find((y) => hm(y.from) === t);
                    return x ? btn(x, `${hm(x.from)}–${hm(x.to)}`) : <div key={c} className="rounded-lg border border-dashed border-slate-200 text-center text-slate-300 text-xs py-1.5">—</div>;
                  })}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
      {data && <p className="text-[11px] text-slate-500">
        {data.timezone && <>Время местное для пункта отгрузки ({data.timezone}). </>}
        {data.fetchedAt && <>Слоты от Ozon на {new Date(data.fetchedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}, обновляются каждые 2 мин.</>}
      </p>}
    </div>
  );
}

export default function FboBatch() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const failed: { clusterName: string; error: string }[] = (location.state as any)?.failed ?? [];
  const [b, setB] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [active, setActive] = useState<string | null>(null);
  const [slots, setSlots] = useState<Record<string, Slots | null>>({});
  const [weeks, setWeeks] = useState<Record<string, number>>({});
  const [loadingSlots, setLoadingSlots] = useState<Record<string, boolean>>({});
  const [sel, setSel] = useState<Record<string, Slot | null>>({});
  const [storage, setStorage] = useState<Record<string, { id: string; name: string } | null>>({});
  const [editPlace, setEditPlace] = useState(false);
  const [quickMsg, setQuickMsg] = useState('');
  const loadingRef = useRef(new Set<string>());

  async function load() {
    try { setB(await api.getFboBatch(id!)); } catch (e: any) { setError(e.message); }
  }
  useEffect(() => { load(); }, [id]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const list: any[] = b?.shipments ?? [];
  const live = list.filter((s) => s.status !== 'CANCELLED');
  const auto = live.some((s) => s.autoDraft || s.autoPrepare);
  // Пока работает автопилот — обновляем каждые 3 с
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [auto, id]);

  const dot = useMemo(() => {
    const ids = [...new Set(list.map((s) => s.clusterId))];
    return (cid: string) => DOTS[ids.indexOf(cid) % DOTS.length];
  }, [b]);

  // Кластеры, где ещё нужен слот: поставки не забронированы и автопилот брони не запущен
  const groups = useMemo(() => {
    const m = new Map<string, { key: string; name: string; ships: any[] }>();
    for (const s of live) {
      if (!UNBOOKED.includes(s.status) || s.autoPrepare) continue;
      const g = m.get(s.clusterId) ?? { key: s.clusterId as string, name: s.clusterName as string, ships: [] as any[] };
      g.ships.push(s); m.set(s.clusterId, g);
    }
    return [...m.values()].map((g) => {
      const lead = g.ships.find((s) => s.status === 'OZON_DRAFT') ?? null;
      const drafting = g.ships.some((s) => s.autoDraft);
      const expires = Math.min(...g.ships.filter((s) => s.status === 'OZON_DRAFT' && s.draftExpiresAt).map((s) => Date.parse(s.draftExpiresAt)));
      const expired = !!lead && Number.isFinite(expires) && expires < now;
      const bookable = g.ships.filter((s) => !s.limit && !(s.status === 'DRAFT' && s.lastError));
      return {
        ...g, lead, drafting, expires, expired, bookable,
        boxes: g.ships.reduce((t: number, s: any) => t + s.boxes, 0),
        units: g.ships.reduce((t: number, s: any) => t + s.units, 0),
        direct: lead?.supplyType === 'DIRECT',
      };
    });
  }, [b, now]);
  const progress = live.filter((s) => !UNBOOKED.includes(s.status) || s.autoPrepare);
  const cancelled = list.length - live.length;
  const progSorted = [...progress].sort((x, y) => (x.timeslotFrom ?? x.autoSlot?.from ?? '').localeCompare(y.timeslotFrom ?? y.autoSlot?.from ?? '') || x.number.localeCompare(y.number));
  // «Москва №1 / №2» — когда в кластере несколько поставок
  const nInCluster = (s: any) => { const same = progSorted.filter((x) => x.clusterId === s.clusterId); return same.length > 1 ? `№${same.indexOf(s) + 1} · ` : ''; };

  useEffect(() => { if (!active || !groups.some((g) => g.key === active)) setActive(groups.find((g) => g.lead)?.key ?? groups[0]?.key ?? null); }, [groups.map((g) => g.key).join()]);

  async function loadSlots(g: typeof groups[number], wk = weeks[g.key] ?? 0, quiet = false, storageId?: string) {
    if (!g.lead || g.expired) return;
    const sid = g.direct ? storageId ?? storage[g.key]?.id : undefined;
    if (g.direct && !sid) return;
    if (loadingRef.current.has(g.key)) return;
    loadingRef.current.add(g.key);
    setLoadingSlots((m) => ({ ...m, [g.key]: true }));
    setWeeks((m) => ({ ...m, [g.key]: wk }));
    try {
      const r = await api.fboTimeslots(g.lead.id, sid, wk);
      setSlots((m) => ({ ...m, [g.key]: r }));
    } catch (e: any) {
      if (!quiet) setError(`${g.name}: ${e.message}`);
      setSlots((m) => ({ ...m, [g.key]: null }));
    }
    loadingRef.current.delete(g.key);
    setLoadingSlots((m) => ({ ...m, [g.key]: false }));
  }
  // Слоты первой недели — для всех готовых кластеров по очереди (нужны для «самые ранние» / «один день»)
  useEffect(() => {
    (async () => {
      for (const g of groups) if (g.lead && !g.expired && !g.direct && slots[g.key] === undefined) await loadSlots(g, 0, true);
    })();
  }, [groups.map((g) => `${g.key}:${g.lead?.id}:${g.lead?.draftExpiresAt}`).join()]);
  // Активный кластер — обновлять каждые 2 мин (слоты разбирают)
  useEffect(() => {
    const g = groups.find((x) => x.key === active);
    if (!g?.lead || g.expired) return;
    const t = setInterval(() => loadSlots(g, weeks[g.key] ?? 0, true), 120_000);
    return () => clearInterval(t);
  }, [active, groups.find((x) => x.key === active)?.lead?.id, weeks[active ?? '']]);

  async function run(name: string, fn: () => Promise<any>) {
    setBusy(name); setError('');
    try { const r = await fn(); if (r?.shipments) setB(r); else await load(); } catch (e: any) { setError(e.message); await load(); }
    setBusy(null);
  }

  // Быстрый выбор
  function earliest() {
    const next: Record<string, Slot | null> = { ...sel };
    let n = 0;
    for (const g of groups) { const x = slots[g.key]?.days[0]?.slots[0]; if (x && (weeks[g.key] ?? 0) === 0) { next[g.key] = x; n++; } }
    setSel(next);
    setQuickMsg(n < groups.length ? `Выбрано в ${n} из ${groups.length} кластеров — у остальных слоты ещё не загружены или нет на этой неделе` : '');
  }
  function oneDay() {
    const ready = groups.filter((g) => slots[g.key]?.days.length && (weeks[g.key] ?? 0) === 0);
    if (!ready.length) return;
    const dates = ready.map((g) => new Set(slots[g.key]!.days.map((d) => d.date.slice(0, 10))));
    const common = [...dates[0]].filter((d) => dates.every((s) => s.has(d))).sort();
    if (!common.length) { setQuickMsg('На этой неделе нет дня, свободного во всех кластерах — выберите вручную'); return; }
    const next: Record<string, Slot | null> = { ...sel };
    for (const g of ready) next[g.key] = slots[g.key]!.days.find((d) => d.date.slice(0, 10) === common[0])!.slots[0];
    setSel(next);
    setQuickMsg(`${dayLabel(common[0])}: свободно во всех ${ready.length < groups.length ? `${ready.length} загруженных ` : ''}кластерах`);
  }

  const chosen = groups.filter((g) => sel[g.key] && g.bookable.length && (!g.direct || storage[g.key]));
  const chosenShips = chosen.reduce((t, g) => t + g.bookable.length, 0);
  const chosenBoxes = chosen.reduce((t, g) => t + g.bookable.reduce((a: number, s: any) => a + s.boxes, 0), 0);
  function bookAll() {
    const items = chosen.flatMap((g) => g.bookable.map((s: any) => ({
      shipmentId: s.id, from: sel[g.key]!.from, to: sel[g.key]!.to,
      storageWarehouseId: storage[g.key]?.id ?? null, storageName: storage[g.key]?.name ?? null,
    })));
    run('book', () => api.fboBatchBook(id!, items));
  }

  async function dl(path: string) {
    setError('');
    try { await downloadFile(path, 'file'); } catch (e: any) { setError(e.message); }
  }

  if (error && !b) return <p className="text-red-600">{error}</p>;
  if (!b) return <p className="text-slate-500">Загрузка…</p>;

  const ready = live.filter((s) => s.labelS3Key && s.status !== 'CANCELLED');
  const readyBoxes = ready.reduce((t, s) => t + s.boxes, 0);
  const step = groups.length ? 1 : live.some((s) => (STEP_IDX[s.status] ?? 0) < 4) ? 2 : 3;
  const minExp = Math.min(...groups.filter((g) => g.lead && !g.expired).map((g) => g.expires));
  const left = Number.isFinite(minExp) ? Math.max(0, Math.round((minExp - now) / 1000)) : null;
  const place = b.place ?? {};

  const groupCard = (g: typeof groups[number], withPicker: boolean) => {
    const on = g.key === active;
    const s0 = g.ships[0];
    return (
      <div key={g.key} className={clsx('bg-white border rounded-xl p-3 space-y-2', on ? 'border-brand-500 ring-2 ring-brand-500' : 'border-slate-200')}>
        <button onClick={() => setActive(g.key)} className="w-full text-left space-y-1">
          <div className="flex items-center gap-2">
            <i className="w-2.5 h-2.5 rounded-full flex-none" style={{ background: dot(g.key) }} />
            <b className="text-sm flex-1 truncate">{g.name}</b>
            <span className="text-xs tabular-nums text-slate-500">{g.boxes} кор.<span className="hidden sm:inline"> · {g.units} шт</span></span>
          </div>
          <div className="text-[11.5px] text-slate-500">
            {g.drafting ? (() => {
              const waitAt = Math.max(...g.ships.filter((s: any) => s.autoDraft && s.autoNextAt).map((s: any) => Date.parse(s.autoNextAt)));
              return waitAt > now
                ? <span className="text-amber-700"><Spin /> лимит Ozon — повтор через {Math.ceil((waitAt - now) / 1000)} с</span>
                : <span className="text-brand-700"><Spin /> черновик в очереди к Ozon…</span>;
            })()
              : g.lead ? <span className="text-emerald-700">✓ черновик</span>
              : s0.lastError ? <span className="text-red-600">черновик не создан</span> : <span>ждёт черновика</span>}
            {g.lead && <span className="hidden lg:inline"> · {g.direct ? 'прямая' : 'кросс-докинг'}{g.lead.dropOffName ? ` · ${g.lead.dropOffName}` : ''}</span>}
          </div>
          {g.ships.length > 1 && <div className="text-[11.5px] text-slate-600">→ {g.ships.length} поставки: {g.ships.map((s: any) => s.boxes).join(' + ')} кор., один слот на все</div>}
        </button>
        {g.ships.map((s: any) => s.limit ? (
          <div key={s.id} className="text-[12.5px] bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-2.5 py-2 space-y-1.5">
            <div>Ozon примет не всё{g.ships.length > 1 ? ` (${s.number})` : ''}: {s.limit.items.map((x: any) => `${x.name} — ${x.accepted} из ${x.requested} шт`).join('; ')}.</div>
            {s.limit.keepBoxes > 0
              ? <button disabled={!!busy} onClick={() => run('trim' + s.id, () => api.fboAction(s.id, 'trim'))} className="font-semibold underline">
                  {busy === 'trim' + s.id ? 'Урезаю…' : `Урезать до ${s.limit.keepBoxes} кор. (${s.limit.dropBoxes} вернутся на склад)`}
                </button>
              : <span>Ни одна целая коробка в лимит не помещается — уберите кластер.</span>}
          </div>
        ) : s.status === 'DRAFT' && s.lastError && !s.autoDraft ? (
          <div key={s.id} className="text-[12.5px] bg-red-50 border border-red-200 text-red-800 rounded-lg px-2.5 py-2 space-y-1">
            <div>{s.lastError}</div>
            <button disabled={!!busy} onClick={() => run('redraft', () => api.fboBatchDrafts(id!, [s.id]))} className="font-semibold underline">Создать черновик заново</button>
          </div>
        ) : s.status === 'OZON_DRAFT' && s.lastError ? (
          <div key={s.id} className="text-[12.5px] text-red-700">{s.lastError}</div>
        ) : null)}
        {g.expired && (
          <div className="text-[12.5px] bg-slate-50 border rounded-lg px-2.5 py-2 flex flex-wrap items-center gap-2">
            <span className="flex-1">Черновик устарел — для выбора слота обновите его{sel[g.key] ? '. Выбранный слот забронировать можно и так.' : '.'}</span>
            <button disabled={!!busy} onClick={() => { setSlots((m) => { const n = { ...m }; delete n[g.key]; return n; }); run('redraft', () => api.fboBatchDrafts(id!, g.ships.map((s: any) => s.id))); }} className="font-semibold text-brand-700 underline">Обновить черновик</button>
          </div>
        )}
        {g.direct && g.lead && (
          <div className="flex flex-wrap gap-1.5">
            {g.lead.storages.map((w: any) => (
              <button key={w.id} disabled={!w.ok} onClick={() => { setStorage((m) => ({ ...m, [g.key]: { id: w.id, name: w.name } })); setActive(g.key); setSel((m) => ({ ...m, [g.key]: null })); loadSlots(g, 0, false, w.id); }}
                className={clsx('border rounded-lg px-2.5 py-1.5 text-left text-[12.5px]', storage[g.key]?.id === w.id ? 'border-brand-500 bg-brand-50' : 'hover:bg-slate-50', !w.ok && 'opacity-40')}>
                {w.name}<div className="text-[11px] text-slate-500">{w.ok ? 'доступен' : w.reason ?? 'примет не всё'}</div>
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center text-[13px] gap-2">
          <button onClick={() => setActive(g.key)} className="flex-1 flex items-center gap-2 text-left">
            <span className="text-slate-500 flex-1">Слот</span>
            {sel[g.key] ? <b className="text-brand-700">{slotLabel(sel[g.key]!)}</b> : <span className="text-amber-700 font-medium">{on ? 'не выбран' : 'выбрать'}</span>}
            {!on && <span className="lg:hidden text-slate-400">▾</span>}
          </button>
          {sel[g.key] && <button onClick={() => setSel((m) => ({ ...m, [g.key]: null }))} className={clsx('text-slate-400 hover:text-slate-700', !on && 'hidden lg:inline')} title="Снять выбор">✕</button>}
        </div>
        {withPicker && on && g.lead && !g.expired && (!g.direct || storage[g.key]) && (
          <div className="lg:hidden border-t pt-2.5">
            <SlotPicker data={slots[g.key]} loading={!!loadingSlots[g.key]} week={weeks[g.key] ?? 0} sel={sel[g.key] ?? null}
              onSel={(x) => setSel((m) => ({ ...m, [g.key]: x }))} onWeek={(w) => loadSlots(g, w)} onRefresh={() => loadSlots(g, weeks[g.key] ?? 0)} />
          </div>
        )}
        <div className={clsx('justify-end', on ? 'flex' : 'hidden lg:flex')}>
          <button disabled={!!busy} onClick={() => {
            if (confirm(`Убрать «${g.name}» из отправки? ${g.ships.length > 1 ? 'Поставки будут отменены' : 'Поставка будет отменена'}, ${g.boxes} кв. вернутся на склад.`)) {
              run('cancel', async () => { for (const s of g.ships) await api.fboAction(s.id, 'cancel'); });
            }
          }} className="text-xs text-slate-400 hover:text-red-600">Убрать кластер</button>
        </div>
      </div>
    );
  };
  const activeGroup = groups.find((g) => g.key === active);

  return (
    <div className="space-y-4 pb-24 lg:pb-4">
      {/* Шапка: телефон — как экран приложения: заголовок шага и таймер */}
      <div className="md:hidden flex items-center gap-2 -mt-1">
        <Link to="/stock/fbo?tab=list" className="text-slate-500 text-xl leading-none px-1" aria-label="Назад">‹</Link>
        <div className="flex-1 min-w-0">
          <div className="font-bold text-[16px] leading-tight truncate">
            {step === 1 ? `Слоты · ${groups.length} ${plural(groups.length, 'кластер', 'кластера', 'кластеров')}` : step === 2 ? 'Бронирую и готовлю' : `Отправка ${b.number}`}
          </div>
          <div className="text-[11.5px] text-slate-500 truncate">
            {step === 1 ? (groups.some((g) => g.drafting) ? 'Создаю черновики Ozon…' : 'Черновики Ozon готовы')
              : step === 2 ? `${ready.length} из ${progress.length} готовы`
              : `${progress.length} ${plural(progress.length, 'поставка', 'поставки', 'поставок')} · ${readyBoxes} кор. · ${new Set(progress.map((x) => x.clusterId)).size} ${plural(new Set(progress.map((x) => x.clusterId)).size, 'кластер', 'кластера', 'кластеров')}`}
          </div>
        </div>
        {left != null && groups.length > 0 && (
          <span className={clsx('text-[11px] font-semibold px-2 py-1 rounded-full border font-mono', left < 300 ? 'bg-red-50 text-red-700 border-red-200' : 'bg-amber-50 text-amber-800 border-amber-200')}>
            ⏱ {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          </span>
        )}
      </div>
      <div className="hidden md:flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link to="/stock/fbo?tab=list" className="text-slate-500 hover:text-slate-900 text-sm">← Отгрузки FBO</Link>
        <h2 className="text-xl font-semibold">Отправка <span className="font-mono text-base text-slate-500">{b.number}</span></h2>
        <div className="hidden md:flex items-center gap-2 text-sm">
          {['План', 'Слоты', 'Бронь и подготовка', 'Стикеры'].map((t, i) => (
            <span key={t} className="flex items-center gap-2">
              <span className={clsx('w-[22px] h-[22px] rounded-full inline-flex items-center justify-center text-[11px] font-bold',
                i < step || (i === 3 && step === 3) ? 'bg-brand-500 text-white' : i === step ? 'border-2 border-brand-500 text-brand-700' : 'bg-slate-200 text-slate-400')}>
                {i < step || (i === 3 && step === 3) ? '✓' : i + 1}
              </span>
              <span className={i === step ? 'text-brand-700 font-semibold' : i < step ? 'text-slate-600' : 'text-slate-400'}>{t}</span>
              {i < 3 && <span className="w-6 h-px bg-slate-300" />}
            </span>
          ))}
        </div>
        <div className="flex-1" />
        {left != null && groups.length > 0 && (
          <span className={clsx('text-xs font-semibold px-2.5 py-1 rounded-full border font-mono', left < 300 ? 'bg-red-50 text-red-700 border-red-200' : 'bg-amber-50 text-amber-800 border-amber-200')}>
            ⏱ черновики Ozon ещё {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          </span>
        )}
      </div>

      {failed.length > 0 && (
        <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">Не создано: {failed.map((f) => `${f.clusterName} — ${f.error}`).join('; ')}</div>
      )}
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}

      {/* Откуда везём */}
      {groups.length > 0 && (
        <div className="md:bg-white md:border border-slate-200 rounded-xl px-1 md:px-4 md:py-2.5 text-[12.5px] md:text-sm space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-slate-500">Откуда:</span>
            <b>{place.supplyType === 'DIRECT' ? 'прямая поставка на склад Ozon' : `кросс-докинг через ${place.dropOffName ?? '—'}`}</b>
            <button onClick={() => setEditPlace((v) => !v)} className="text-brand-700 hover:underline text-sm">{editPlace ? 'отмена' : 'изменить'}</button>
          </div>
          {editPlace && (
            <OzonPlacePicker noCluster initial={place} busy={!!busy} saveLabel="Сохранить и пересоздать черновики"
              onSave={(p: Place) => { setEditPlace(false); setSlots({}); setSel({}); return run('place', () => api.fboBatchPlace(id!, { supplyType: p.supplyType, dropOffWarehouseId: p.dropOffWarehouseId, dropOffName: p.dropOffName, dropOffType: p.dropOffType })); }} />
          )}
        </div>
      )}

      {/* ── Слоты ── */}
      {groups.length > 0 && (
        <section className="space-y-3">
          {groups.some((g) => g.drafting) && (() => {
            const total = groups.length, done = groups.filter((g) => !g.drafting).length, waiting = total - done;
            return (
              <div className="text-[12.5px] md:text-sm bg-brand-50 border border-brand-200 text-brand-900 rounded-xl px-3 py-2.5">
                <b>Черновики Ozon: готово {done} из {total}.</b> Ozon создаёт не больше ~2 черновиков в минуту, поэтому остальные идут по очереди —
                ещё около {Math.max(1, Math.ceil(waiting / 2))} мин. Слоты готовых кластеров уже можно выбирать и бронировать.
              </div>
            );
          })()}
          <div className="md:hidden bg-white border border-slate-200 rounded-xl p-2.5 space-y-1.5">
            <div className="flex items-center gap-2 text-[13px]">
              <span className="text-brand-700">⚡</span>
              <span className="flex-1">Поставить <b>самые ранние</b> слоты везде</span>
              <button onClick={earliest} className={btnSecondary + ' !py-1.5 !px-2.5 !text-xs'}>Применить</button>
            </div>
            <div className="flex items-center gap-2 text-[12px] text-slate-500 pl-5">
              <span className="flex-1">{quickMsg || 'или один день для всех — одной машиной'}</span>
              <button onClick={oneDay} className="text-brand-700 font-semibold">Один день</button>
            </div>
          </div>
          <div className="hidden md:flex bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex-wrap items-center gap-2 text-sm">
            <span className="text-brand-700">⚡</span><span>Быстрый выбор:</span>
            <button onClick={earliest} className={btnSecondary + ' !py-1 !text-[13px]'}>Самые ранние везде</button>
            <button onClick={oneDay} className={btnSecondary + ' !py-1 !text-[13px]'}>Один день для всех</button>
            <span className="text-xs text-slate-500">{quickMsg || 'потом можно поправить по каждому кластеру'}</span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-[380px_minmax(0,1fr)] gap-4 items-start">
            <div className="space-y-2.5">{groups.map((g) => groupCard(g, true))}</div>
            <div className="hidden lg:block bg-white border border-slate-200 rounded-xl p-4 space-y-3 lg:sticky lg:top-4">
              {activeGroup ? (
                <>
                  <div className="flex items-center gap-2">
                    <i className="w-2.5 h-2.5 rounded-full" style={{ background: dot(activeGroup.key) }} />
                    <b>{activeGroup.name}</b>
                    <span className="text-sm text-slate-500">· {activeGroup.boxes} кор. · {activeGroup.units} шт</span>
                  </div>
                  {!activeGroup.lead ? <p className="text-sm text-slate-500">{activeGroup.drafting ? <><Spin /> Ozon создаёт черновик — слоты появятся через несколько секунд (при лимите Ozon — до пары минут).</> : 'Черновик не создан — см. слева.'}</p>
                    : activeGroup.expired ? <p className="text-sm text-slate-500">Черновик устарел — обновите его слева, чтобы увидеть слоты.</p>
                    : activeGroup.direct && !storage[activeGroup.key] ? <p className="text-sm text-slate-500">Выберите склад размещения слева.</p>
                    : <SlotPicker data={slots[activeGroup.key]} loading={!!loadingSlots[activeGroup.key]} week={weeks[activeGroup.key] ?? 0} sel={sel[activeGroup.key] ?? null}
                        onSel={(x) => setSel((m) => ({ ...m, [activeGroup.key]: x }))} onWeek={(w) => loadSlots(activeGroup, w)} onRefresh={() => loadSlots(activeGroup, weeks[activeGroup.key] ?? 0)} />}
                </>
              ) : <p className="text-sm text-slate-500">Выберите кластер слева.</p>}
            </div>
          </div>
          <div className="fixed lg:static inset-x-0 bottom-0 z-30 bg-white border-t lg:border lg:rounded-xl border-slate-200 px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] lg:py-3 flex flex-wrap items-center gap-x-4 gap-y-2 shadow-[0_-8px_24px_-12px_rgba(15,23,42,.25)] lg:shadow-none">
            <div className="hidden lg:block text-sm flex-1 min-w-[200px]">
              <b>{chosenShips} {plural(chosenShips, 'поставка', 'поставки', 'поставок')} · {chosenBoxes} кор.</b>
              <span className="text-slate-500"> · слот выбран в {chosen.length} из {groups.length} {plural(groups.length, 'кластера', 'кластеров', 'кластеров')}</span>
              <div className="text-xs text-slate-500">После брони грузоместа и стикеры готовятся автоматически. Кластеры без слота останутся здесь.</div>
            </div>
            <button disabled={!chosenShips || !!busy} onClick={bookAll} className={btnPrimary + ' hidden lg:inline-flex'}>
              {busy === 'book' ? 'Запускаю…' : `Забронировать и подготовить${chosenShips ? ` (${chosenShips})` : ''}`}
            </button>
            <div className="lg:hidden w-full space-y-1.5">
              <button disabled={!chosenShips || !!busy} onClick={bookAll} className={btnPrimary + ' w-full !py-3 !text-[15px]'}>
                {busy === 'book' ? 'Запускаю…' : chosenShips ? `Забронировать ${chosenShips} ${plural(chosenShips, 'поставку', 'поставки', 'поставок')}` : 'Выберите слоты'}
              </button>
              <div className="text-[11px] text-center text-slate-500">
                {chosen.length < groups.length && chosenShips ? `слот выбран в ${chosen.length} из ${groups.length} · ` : ''}после брони сразу передаются грузоместа и выпускаются стикеры
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ── Бронь, подготовка, стикеры ── */}
      {progress.length > 0 && (
        <section className="space-y-3">
          {/* телефон */}
          {ready.length === progress.length ? (
            <div className="md:hidden rounded-2xl bg-brand-600 text-white p-4 space-y-3">
              <div className="text-sm opacity-80">Все стикеры готовы</div>
              <div className="text-2xl font-bold tabular-nums">{readyBoxes} {plural(readyBoxes, 'стикер', 'стикера', 'стикеров')}</div>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => dl(`/stock/fbo/batches/${id}/labels.pdf`)} className="rounded-xl py-2.5 bg-white text-brand-700 font-semibold text-sm">⬇ PDF всех</button>
                <button onClick={() => dl(`/stock/fbo/batches/${id}/labels.pdf`)} className="rounded-xl py-2.5 bg-brand-700 text-white font-semibold text-sm">Поделиться</button>
              </div>
            </div>
          ) : (
            <div className="md:hidden"><div className="h-2 rounded bg-slate-200 overflow-hidden"><i className="block h-full bg-brand-500 transition-all" style={{ width: `${(ready.length / progress.length) * 100}%` }} /></div></div>
          )}
          <div className="md:hidden space-y-2">
            {progSorted.map((s) => {
              const idx = STEP_IDX[s.status] ?? 0;
              const err = !!s.lastError && !s.autoPrepare && idx < 4;
              const slotFrom = s.timeslotFrom ?? s.autoSlot?.from;
              const done = idx >= 4;
              return (
                <div key={s.id} className={clsx('bg-white border rounded-xl p-3', err ? 'border-red-200 bg-red-50/40' : 'border-slate-200')}>
                  <div className="flex items-center gap-2">
                    <i className="w-2.5 h-2.5 rounded-full flex-none" style={{ background: dot(s.clusterId) }} />
                    <Link to={`/stock/fbo/${s.id}`} className="text-sm flex-1 min-w-0 truncate"><b>{s.clusterName}</b>{nInCluster(s) && <span className="text-slate-500"> {nInCluster(s).replace(' · ', '')}</span>}</Link>
                    {!done && <Steps s={s} />}
                    {done && s.status !== 'LABELS_READY' && <span className={clsx('text-[11px] font-medium px-2 py-0.5 rounded-full', FBO_STATUS[s.status].cls)}>{FBO_STATUS[s.status].label}</span>}
                  </div>
                  <div className="flex items-center gap-2 mt-1.5 text-[12px] min-h-[32px]">
                    <span className={clsx('flex-1 min-w-0', err ? 'text-red-700' : done ? 'text-slate-500' : 'text-slate-500')}>
                      {s.autoPrepare ? <><Spin /> {RUN_TEXT[Math.min(idx, 3)]}{s.autoTries > 0 && <span className="text-amber-700"> · повтор {s.autoTries}</span>}</>
                        : err ? <>{s.boxes} кор. · {s.lastError}</>
                        : <>{slotFrom ? `${dayLabel(slotFrom)} ${hm(slotFrom)}` : '—'} · <b className="text-slate-700">{s.boxes} кор.</b>{s.ozonOrderNumber && <span className="font-mono"> · {s.ozonOrderNumber}</span>}</>}
                    </span>
                    {err && idx >= 2 && <button disabled={!!busy} onClick={() => run('auto', () => api.fboAuto(s.id))} className={btnPrimary + ' !py-1 !px-2.5 !text-xs'}>Повторить</button>}
                    {!err && !s.autoPrepare && (idx === 2 || idx === 3) && <button disabled={!!busy} onClick={() => run('auto', () => api.fboAuto(s.id))} className={btnSecondary + ' !py-1 !px-2.5 !text-xs'}>Продолжить</button>}
                    {s.labelS3Key && <button onClick={() => dl(`/stock/fbo/${s.id}/labels.pdf`)} className="w-9 h-9 grid place-items-center rounded-xl bg-slate-100 text-slate-700" aria-label="Стикеры поставки">⬇</button>}
                    {s.status === 'LABELS_READY' && (
                      <button disabled={!!busy} onClick={() => { if (confirm(`Отгрузить ${s.boxes} ${plural(s.boxes, 'коробку', 'коробки', 'коробок')} в ${s.clusterName}? Кванты будут списаны со склада.`)) run('ship', () => api.fboAction(s.id, 'ship')); }}
                        className="w-9 h-9 grid place-items-center rounded-xl bg-emerald-50 text-emerald-700 font-bold" aria-label="Отгружено">✓</button>
                    )}
                    {!['SHIPPED', 'COMPLETED'].includes(s.status) && (
                      <button disabled={!!busy} onClick={() => { if (confirm(`Отменить поставку ${s.number} (${s.clusterName})?${s.ozonOrderId ? ' Заявка будет отменена в Ozon,' : ''} ${s.boxes} кв. вернутся на склад.`)) run('cancel', () => api.fboAction(s.id, 'cancel')); }}
                        className="w-9 h-9 grid place-items-center rounded-xl text-slate-400" aria-label="Отменить поставку">⋯</button>
                    )}
                  </div>
                </div>
              );
            })}
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => dl(`/stock/quant-labels.pdf?fboBatch=${id}`)} className={btnSecondary + ' !text-xs'}>Этикетки квантов</button>
              <button onClick={() => dl(`/stock/quant-codes.csv?fboBatch=${id}`)} className={btnSecondary + ' !text-xs'}>Коды ЧЗ (CSV)</button>
            </div>
            {ready.length < progress.length && !groups.length && (
              <div className="fixed inset-x-0 bottom-0 z-30 bg-white border-t border-slate-200 px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
                <button disabled={!ready.length} onClick={() => dl(`/stock/fbo/batches/${id}/labels.pdf`)} className={btnSecondary + ' w-full !py-3'}>
                  ⬇ Скачать стикеры ({ready.length} из {progress.length} готовы)
                </button>
              </div>
            )}
          </div>

          {/* десктоп */}
          <div className={clsx('hidden md:flex rounded-2xl p-4 flex-wrap items-center gap-3', ready.length === progress.length ? 'bg-brand-600 text-white' : 'bg-white border border-slate-200')}>
            <div className="flex-1 min-w-[220px]">
              <div className={clsx('text-sm', ready.length === progress.length ? 'opacity-80' : 'text-slate-500')}>
                {ready.length === progress.length ? 'Все стикеры готовы' : `Готово ${ready.length} из ${progress.length} ${plural(progress.length, 'поставки', 'поставок', 'поставок')}`}
              </div>
              <div className="text-2xl font-bold tabular-nums">{readyBoxes} {plural(readyBoxes, 'стикер', 'стикера', 'стикеров')}</div>
              {ready.length < progress.length && <div className="h-2 rounded bg-slate-100 mt-2 overflow-hidden"><i className="block h-full bg-brand-500 transition-all" style={{ width: `${(ready.length / progress.length) * 100}%` }} /></div>}
            </div>
            <div className="flex flex-wrap gap-2 w-full sm:w-auto">
              <button disabled={!ready.length} onClick={() => dl(`/stock/fbo/batches/${id}/labels.pdf`)}
                className={clsx('rounded-lg px-4 py-2.5 text-sm font-semibold flex-1 sm:flex-none disabled:opacity-40', ready.length === progress.length ? 'bg-white text-brand-700' : 'bg-brand-600 text-white')}>
                ⬇ Все стикеры одним PDF
              </button>
              <button onClick={() => dl(`/stock/quant-labels.pdf?fboBatch=${id}`)} className={clsx('rounded-lg px-3 py-2.5 text-sm font-medium', ready.length === progress.length ? 'bg-brand-700 text-white' : 'border border-slate-300')}>Этикетки квантов</button>
              <button onClick={() => dl(`/stock/quant-codes.csv?fboBatch=${id}`)} className={clsx('rounded-lg px-3 py-2.5 text-sm font-medium', ready.length === progress.length ? 'bg-brand-700 text-white' : 'border border-slate-300')}>Коды ЧЗ (CSV)</button>
            </div>
          </div>

          <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100">
            {progSorted.map((s) => {
              const idx = STEP_IDX[s.status] ?? 0;
              const err = !!s.lastError && !s.autoPrepare && idx < 4;
              const slotFrom = s.timeslotFrom ?? s.autoSlot?.from;
              const slotTo = s.timeslotTo ?? s.autoSlot?.to;
              const state = s.autoPrepare
                ? <span className="text-slate-600"><Spin /> {RUN_TEXT[Math.min(idx, 3)]}{s.autoTries > 0 && <span className="text-amber-700"> · повтор {s.autoTries}</span>}</span>
                : err ? <span className="text-red-700">{s.lastError}</span>
                : idx >= 4 ? <span className={clsx('text-xs font-medium px-2 py-0.5 rounded-full', FBO_STATUS[s.status].cls)}>{FBO_STATUS[s.status].label}</span>
                : <span className="text-slate-500">{FBO_STATUS[s.status].label}</span>;
              return (
                <div key={s.id} className={clsx('px-4 py-3 grid gap-x-4 gap-y-2 items-center grid-cols-[1fr_auto] md:grid-cols-[110px_minmax(150px,1.2fr)_150px_70px_auto_minmax(160px,1.4fr)_auto]', err && 'bg-red-50/50')}>
                  <Link to={`/stock/fbo/${s.id}`} className="font-mono text-xs text-brand-700 hover:underline order-1">{s.number}</Link>
                  <div className="flex items-center gap-2 min-w-0 order-3 md:order-2 col-span-2 md:col-span-1">
                    <i className="w-2.5 h-2.5 rounded-full flex-none" style={{ background: dot(s.clusterId) }} />
                    <span className="truncate font-medium text-sm">{s.clusterName}</span>
                    {s.ozonOrderNumber && <span className="font-mono text-[11px] text-slate-400 truncate">· {s.ozonOrderNumber}</span>}
                  </div>
                  <div className="text-sm tabular-nums order-4 md:order-3">{slotFrom ? `${dayLabel(slotFrom)} ${hm(slotFrom)}–${slotTo ? hm(slotTo) : ''}` : '—'}</div>
                  <div className="text-sm font-semibold tabular-nums md:text-right order-5 md:order-4">{s.boxes} кор.</div>
                  <div className="order-2 md:order-5 justify-self-end md:justify-self-start"><Steps s={s} /></div>
                  <div className="text-[13px] order-6 col-span-2 md:col-span-1 min-w-0">{state}</div>
                  <div className="flex flex-wrap gap-1.5 justify-end order-7 col-span-2 md:col-span-1">
                    {err && idx >= 2 && <button disabled={!!busy} onClick={() => run('auto', () => api.fboAuto(s.id))} className={btnPrimary + ' !py-1 !px-2.5 !text-xs'}>Повторить</button>}
                    {!err && !s.autoPrepare && (idx === 2 || idx === 3) && <button disabled={!!busy} onClick={() => run('auto', () => api.fboAuto(s.id))} className={btnSecondary + ' !py-1 !px-2.5 !text-xs'}>Продолжить</button>}
                    {s.labelS3Key && <button onClick={() => dl(`/stock/fbo/${s.id}/labels.pdf`)} className={btnSecondary + ' !py-1 !px-2.5 !text-xs'}>⬇ Стикеры</button>}
                    {s.status === 'LABELS_READY' && (
                      <button disabled={!!busy} onClick={() => { if (confirm(`Отгрузить ${s.boxes} ${plural(s.boxes, 'коробку', 'коробки', 'коробок')} в ${s.clusterName}? Кванты будут списаны со склада.`)) run('ship', () => api.fboAction(s.id, 'ship')); }}
                        className={btnSecondary + ' !py-1 !px-2.5 !text-xs text-emerald-700'}>✓ Отгружено</button>
                    )}
                    {!['SHIPPED', 'COMPLETED'].includes(s.status) && (
                      <button disabled={!!busy} onClick={() => { if (confirm(`Отменить поставку ${s.number} (${s.clusterName})?${s.ozonOrderId ? ' Заявка будет отменена в Ozon,' : ''} ${s.boxes} кв. вернутся на склад.`)) run('cancel', () => api.fboAction(s.id, 'cancel')); }}
                        className="text-xs text-slate-400 hover:text-red-600 px-1">Отменить</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="text-[11px] md:text-xs text-slate-500 px-1">
            Всё выполняется на сервере — страницу можно закрыть. Временные сбои Ozon (лимит запросов, номер поставки ещё не выдан) повторяются сами.
            В общем PDF поставки идут по порядку слотов, перед каждой — страница-разделитель с кластером, слотом и номером заявки.
          </p>
        </section>
      )}
      {cancelled > 0 && <p className="text-xs text-slate-400">Отменено поставок в этой отправке: {cancelled}</p>}
    </div>
  );
}
