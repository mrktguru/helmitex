import { Fragment, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { api } from '../../api/client';
import { PageHeader } from './StockLayout';
import { FBO_STATUS, btnPrimary, btnSecondary, fmtDate, inputCls } from './common';
import OzonPlacePicker, { Place } from './OzonPlacePicker';
import FboPlan from './FboPlan';

export default function StockFboList() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'plan';
  const navigate = useNavigate();
  const [list, setList] = useState<any[] | null>(null);
  const [types, setTypes] = useState<any[]>([]);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [comment, setComment] = useState('');
  const [settings, setSettings] = useState<{ configured: boolean; defaults: any } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    const [l, t, st] = await Promise.all([api.getFboList(), api.getQuantTypes(), api.getOzonSettings()]);
    setList(l); setTypes(t.filter((x: any) => !x.archived && x.inStock > 0)); setSettings(st);
  }
  useEffect(() => { load(); }, []);

  // Статусы активных поставок из Ozon; отправленные Ozon-ом отгружаются автоматически
  const [syncing, setSyncing] = useState(false);
  async function refresh() {
    setSyncing(true); setError('');
    try { await api.syncFboAll(); } catch (e: any) { setError(e.message); }
    await load();
    setSyncing(false);
  }

  // Список: фильтры и группировка по дню отгрузки
  const [filter, setFilter] = useState<'active' | 'ready' | 'action' | 'all'>('active');
  const [showManual, setShowManual] = useState(false);
  const isActive = (s: any) => !['CANCELLED', 'COMPLETED', 'SHIPPED'].includes(s.status) && !(s.status === 'REJECTED' && s.returnedAt);
  const needsAction = (s: any) => isActive(s) && (s.status === 'REJECTED' || (!s.autoPrepare && !s.autoDraft && (!!s.lastError || ['DRAFT', 'OZON_DRAFT'].includes(s.status))));
  const pass: Record<string, (s: any) => boolean> = {
    active: isActive, ready: (s) => s.status === 'LABELS_READY', action: needsAction, all: () => true,
  };
  const counts2: Record<string, number> = Object.fromEntries(Object.entries(pass).map(([k, f]) => [k, k === 'all' ? 0 : (list ?? []).filter(f).length]));
  const shown = (list ?? []).filter(pass[filter]);
  const dayOf = (s: any) => s.timeslotFrom
    ? new Date(s.timeslotFrom.slice(0, 10) + 'T12:00:00').toLocaleDateString('ru-RU', { weekday: 'short', day: '2-digit', month: '2-digit' })
    : isActive(s) ? 'Без слота' : `Создана ${fmtDate(s.createdAt)}`;
  const sorted = [...shown].sort((x, y) => (filter === 'all' || filter === 'active'
    ? (x.timeslotFrom ?? '9').localeCompare(y.timeslotFrom ?? '9') : 0) || y.createdAt.localeCompare(x.createdAt));
  if (filter === 'all') sorted.sort((x, y) => (y.timeslotFrom ?? y.createdAt).localeCompare(x.timeslotFrom ?? x.createdAt));
  const byDay: [string, any[]][] = [];
  for (const s of sorted) { const d = dayOf(s); const last = byDay[byDay.length - 1]; if (last && last[0] === d) last[1].push(s); else byDay.push([d, [s]]); }
  const FILTERS: ['active' | 'ready' | 'action' | 'all', string][] = [['active', 'Активные'], ['ready', 'Ждут отгрузки'], ['action', 'Требуют действия'], ['all', 'Все']];

  const total = Object.values(counts).reduce((s, v) => s + (Number(v) || 0), 0);

  async function create() {
    setError(''); setBusy(true);
    try {
      const s = await api.createFbo({
        picks: Object.entries(counts).map(([quantTypeId, v]) => ({ quantTypeId, count: Number(v) || 0 })).filter((p) => p.count > 0),
        comment: comment || null,
      });
      navigate(`/stock/fbo/${s.id}`);
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  async function saveSettings(p: Place) {
    await api.saveOzonSettings(p);
    setSettings((s) => (s ? { ...s, defaults: p } : s));
    setShowSettings(false);
  }

  const d = settings?.defaults;

  return (
    <div className="space-y-4">
      <PageHeader title="Отгрузки FBO" hint="План по потребности Ozon → поставки по кластерам → черновик, слот, грузоместа, стикеры → отгрузка." />
      <div className="flex gap-1 border-b border-slate-200">
        {[['plan', 'План поставок'], ['list', 'Поставки']].map(([k, l]) => (
          <button key={k} onClick={() => setParams(k === 'plan' ? {} : { tab: k })}
            className={clsx('px-3 py-2 text-sm font-medium border-b-2 -mb-px', tab === k ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}>
            {l}{k === 'list' && list && list.filter((s) => !['CANCELLED', 'COMPLETED'].includes(s.status)).length > 0 && <span className="ml-1.5 text-xs bg-brand-100 text-brand-800 rounded-full px-1.5">{list.filter((s) => !['CANCELLED', 'COMPLETED'].includes(s.status)).length}</span>}
          </button>
        ))}
      </div>
      {tab === 'plan' && <FboPlan />}
      {tab === 'list' && <>
      {settings && !settings.configured && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">Ozon API не настроен на сервере (OZON_CLIENT_ID / OZON_API_KEY).</p>
      )}

      <div className="flex md:flex-wrap items-center gap-2 overflow-x-auto -mx-1 px-1 pb-0.5">
        {FILTERS.map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)}
            className={clsx('flex-none px-3 py-1 rounded-full text-[13px] font-semibold border', filter === k ? 'bg-brand-600 text-white border-brand-600' : k === 'action' && counts2.action ? 'border-red-300 text-red-700 bg-white' : 'border-slate-300 text-slate-700 bg-white')}>
            {l}{counts2[k] ? <span className="opacity-70"> · {counts2[k]}</span> : null}
          </button>
        ))}
        <div className="flex-1" />
        <button disabled={syncing} onClick={refresh} className={btnSecondary + ' flex-none'}>{syncing ? 'Обновляю…' : '↻ Статусы Ozon'}</button>
        <button onClick={() => setShowManual((v) => !v)} className={btnSecondary + ' flex-none'}>{showManual ? 'Скрыть ручную' : '+ Поставка вручную'}</button>
      </div>
      {showManual && <div className="bg-white rounded-xl border p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Новая поставка вручную</h3>
          <div className="text-sm text-slate-600">
            По умолчанию: {d?.clusterName ? <>{d.supplyType === 'CROSSDOCK' ? 'кросс-докинг' : 'прямая'} · {d.clusterName}{d.dropOffName && ` · через ${d.dropOffName}`}</> : 'не задано'}
            <button onClick={() => setShowSettings((v) => !v)} className="ml-3 text-brand-600 hover:underline">{showSettings ? 'Скрыть' : 'Настроить'}</button>
          </div>
        </div>
        {showSettings && settings && (
          <div className="border rounded-lg p-3 bg-slate-50">
            <OzonPlacePicker initial={d} onSave={saveSettings} saveLabel="Сохранить по умолчанию" />
          </div>
        )}
        {types.length === 0 ? (
          <p className="text-sm text-slate-500">Нет собранных квантов на складе. <Link to="/stock/quant/new" className="text-brand-600 hover:underline">Собрать кванты</Link></p>
        ) : (
          <>
            <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-500 border-b">
                  <th className="py-2 font-medium">Вариант кванта</th>
                  <th className="py-2 font-medium">Артикул Ozon</th>
                  <th className="py-2 font-medium text-right">На складе</th>
                  <th className="py-2 font-medium text-right w-32">В поставку, кв.</th>
                  <th className="py-2 font-medium text-right">Единиц</th>
                </tr>
              </thead>
              <tbody>
                {types.map((t) => {
                  const offer = t.productItem.spec?.ozonOfferId;
                  const ok = !!t.productItem.spec?.ozonSku;
                  return (
                    <tr key={t.id} className="border-b last:border-0">
                      <td className="py-1.5">{t.name}</td>
                      <td className="py-1.5 font-mono text-xs">{ok ? offer : <Link to={`/stock/catalog/${t.productItemId}`} className="text-red-600 hover:underline font-sans">не задан</Link>}</td>
                      <td className="py-1.5 text-right">{t.inStock}</td>
                      <td className="py-1.5 text-right">
                        <input disabled={!ok} value={counts[t.id] ?? ''} placeholder="0"
                          onChange={(e) => setCounts({ ...counts, [t.id]: String(Math.min(Number(e.target.value.replace(/\D/g, '')) || 0, t.inStock) || '') })}
                          className={inputCls + ' w-20 text-right'} />
                      </td>
                      <td className="py-1.5 text-right">{(Number(counts[t.id]) || 0) * t.unitsPerQuant || ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs text-slate-500 flex-1 min-w-[200px]">Комментарий
                <input value={comment} onChange={(e) => setComment(e.target.value)} className={inputCls} />
              </label>
              <button disabled={busy || total === 0 || total > 30} onClick={create} className={btnPrimary}>Подобрать {total || ''} кв. и продолжить</button>
            </div>
            {total > 30 && <p className="text-sm text-red-600">Ozon принимает не больше 30 коробок в одной поставке.</p>}
            <p className="text-xs text-slate-500">Кванты подбираются по FEFO и резервируются. 1 квант = 1 коробка = 1 грузоместо со своим стикером Ozon.</p>
          </>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>}

      {/* телефон: карточки по дням отгрузки */}
      <div className="md:hidden space-y-3">
        {!list ? <p className="p-4 text-slate-500">Загрузка…</p> : shown.length === 0 ? <p className="p-4 text-slate-500">Поставок нет.</p> : byDay.map(([day, rows]) => (
          <div key={day}>
            <div className="flex items-baseline gap-2 mb-1.5 px-1">
              <b className="text-[11px] uppercase tracking-wider text-slate-500">{day}</b>
              <span className="text-[11px] text-slate-400">{rows.reduce((t, x) => t + x.boxes, 0)} кор.</span>
            </div>
            <div className="space-y-2">
              {rows.map((s) => {
                const act = needsAction(s);
                return (
                  <button key={s.id} onClick={() => navigate(`/stock/fbo/${s.id}`)} className={clsx('w-full text-left bg-white border rounded-xl p-3 flex items-center gap-3', act ? 'border-red-200' : 'border-slate-200')}>
                    <i className={clsx('w-1.5 self-stretch rounded', s.status === 'LABELS_READY' ? 'bg-indigo-400' : act ? 'bg-red-400' : isActive(s) ? 'bg-brand-400' : 'bg-slate-200')} />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold truncate">{s.clusterName ?? '—'}{s.timeslotFrom && ` · ${s.timeslotFrom.slice(11, 16)}`}</div>
                      <div className={clsx('text-[11.5px] truncate', act ? 'text-red-600' : 'text-slate-500')}>
                        {s.boxes} кор. · {act ? (s.status === 'REJECTED' ? 'отказ в приёмке — верните кванты на склад' : s.lastError ?? 'нужен слот') : (s.autoPrepare || s.autoDraft) ? 'автопилот…' : s.ozonStateLabel ?? s.number}
                      </div>
                    </div>
                    <span className={clsx('text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap', FBO_STATUS[s.status].cls)}>{FBO_STATUS[s.status].label}</span>
                  </button>
                );
              })}
            </div>
            {rows[0]?.batch && rows.every((x) => x.batch?.id === rows[0].batch.id) && (
              <Link to={`/stock/fbo/batch/${rows[0].batch.id}`} className="block text-[12px] text-brand-700 px-1 mt-1">отправка {rows[0].batch.number} — слоты и все стикеры →</Link>
            )}
          </div>
        ))}
      </div>
      <div className="hidden md:block bg-white rounded-xl border overflow-x-auto">
        {!list ? <p className="p-6 text-slate-500">Загрузка…</p> : shown.length === 0 ? <p className="p-6 text-slate-500">Поставок нет.</p> : (
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-500 border-b">
                <th className="px-3 py-2 font-medium">Поставка</th>
                <th className="px-3 py-2 font-medium">Куда</th>
                <th className="px-3 py-2 font-medium">Время</th>
                <th className="px-3 py-2 font-medium text-right">Коробок / ед.</th>
                <th className="px-3 py-2 font-medium">Статус</th>
                <th className="px-3 py-2 font-medium">Заявка Ozon</th>
              </tr>
            </thead>
            <tbody>
              {byDay.map(([day, rows]) => (
                <Fragment key={day}>
                  <tr className="bg-slate-50 border-b">
                    <td colSpan={6} className="px-3 py-1.5">
                      <b className="text-xs uppercase tracking-wider text-slate-600">{day}</b>
                      <span className="text-xs text-slate-500"> · {rows.reduce((t, s) => t + s.boxes, 0)} кор.</span>
                    </td>
                  </tr>
                  {rows.map((s) => (
                    <tr key={s.id} onClick={() => navigate(`/stock/fbo/${s.id}`)} className="border-b last:border-0 cursor-pointer hover:bg-brand-50/40">
                      <td className="px-3 py-2">
                        <span className="font-mono text-xs">{s.number}</span>
                        {s.batch && <Link to={`/stock/fbo/batch/${s.batch.id}`} onClick={(e) => e.stopPropagation()} className="block text-xs text-brand-700 hover:underline">отправка {s.batch.number}</Link>}
                      </td>
                      <td className="px-3 py-2">{s.clusterName ?? '—'}{s.dropOffName && <div className="text-xs text-slate-500">через {s.dropOffName}</div>}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{s.timeslotFrom ? s.timeslotFrom.slice(11, 16) : '—'}</td>
                      <td className="px-3 py-2 text-right">{s.boxes} / {s.units}</td>
                      <td className="px-3 py-2">
                        <span className={clsx('text-xs font-medium px-2 py-0.5 rounded-full', FBO_STATUS[s.status].cls)}>{FBO_STATUS[s.status].label}</span>
                        {(s.autoPrepare || s.autoDraft) && <span className="ml-1.5 text-xs text-brand-700">автопилот…</span>}
                        {needsAction(s) && <div className="text-xs text-red-600 truncate max-w-[260px]" title={s.lastError ?? ''}>{s.lastError ?? 'нужен слот'}</div>}
                      </td>
                      <td className="px-3 py-2 text-slate-600"><span className="font-mono text-xs">{s.ozonOrderNumber ?? '—'}</span>{s.ozonStateLabel && <div className="text-xs">{s.ozonStateLabel}</div>}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
      </>}
    </div>
  );
}
