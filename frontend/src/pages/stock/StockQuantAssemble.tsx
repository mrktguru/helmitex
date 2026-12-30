import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { api } from '../../api/client';
import { STATE_LABEL, btnPrimary, fmtDate, fmtQty, inputCls } from './common';
import { normalizeGs, scanKeyDown } from '../../lib/scanner';

// Разбор кодов из текста: по одному в строке; пустые строки — разделители квантов (необязательно)
function parseCodes(text: string, perQuant: number): { quants: string[][]; total: number } {
  const all = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .map(normalizeGs);
  const quants: string[][] = [];
  for (let i = 0; i < all.length; i += perQuant) quants.push(all.slice(i, i + perQuant));
  return { quants, total: all.length };
}

export default function StockQuantAssemble() {
  const [params] = useSearchParams();
  const imported = params.get('import') === '1';
  const navigate = useNavigate();

  const [types, setTypes] = useState<any[]>([]);
  const [balances, setBalances] = useState<any[]>([]);
  const [typeId, setTypeId] = useState('');
  const [lotKey, setLotKey] = useState('');
  const [count, setCount] = useState('1');
  const [perQuant, setPerQuant] = useState('');
  const [codesText, setCodesText] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { api.getQuantTypes().then((t) => setTypes(t.filter((x: any) => !x.archived))); }, []);

  const qt = types.find((t) => t.id === typeId);
  useEffect(() => {
    setLotKey('');
    setPerQuant(qt ? String(qt.unitsPerQuant) : '');
    if (qt) api.getBalances({ itemId: qt.productItemId }).then(setBalances);
  }, [typeId]);

  // Источник: «без ЧЗ» для сборки, «с ЧЗ» — для ввода существующих или досборки из россыпи
  const lots = balances.filter((b) => (imported ? b.state === 'LABELED' : b.state === 'UNLABELED' || b.state === 'LABELED') && b.qty > 0)
    .sort((a, b) => (a.lot.expiresAt ? Date.parse(a.lot.expiresAt) : Infinity) - (b.lot.expiresAt ? Date.parse(b.lot.expiresAt) : Infinity));
  // Срок на этикетке — месяц и год, поэтому партии одного месяца (и одного состояния) можно собирать вместе
  const monthOf = (b: any) => (b.lot.expiresAt ? String(b.lot.expiresAt).slice(0, 7) : null);
  const groups = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const b of lots) {
      const mo = monthOf(b);
      if (!mo) continue;
      const key = `m|${mo}|${b.state}`;
      m.set(key, [...(m.get(key) ?? []), b]);
    }
    return [...m].filter(([, list]) => list.length > 1).map(([key, list]) => {
      const [, mo, state] = key.split('|');
      // основная партия (за ней числится квант) — с наибольшим остатком
      const main = list.reduce((a, b) => (b.qty > a.qty ? b : a));
      return { key, month: mo, state, list, main, qty: list.reduce((s, b) => s + b.qty, 0) };
    });
  }, [lots]);
  const group = groups.find((g) => g.key === lotKey);
  const src = group
    ? { lotId: group.main.lotId, state: group.state, qty: group.qty, extraLotIds: group.list.filter((b) => b !== group.main).map((b) => b.lotId) }
    : lots.find((b) => `${b.lotId}|${b.state}` === lotKey);
  const n = Number(perQuant) || 0;
  const customN = !!qt && n > 0 && n !== qt.unitsPerQuant;
  const k = Number(count) || 0;
  const parsed = useMemo(() => (imported && qt?.trackCz ? parseCodes(codesText, Math.max(n, 1)) : null), [codesText, n, imported, qt]);
  const effK = parsed ? parsed.quants.length : k;

  const maxByStock = src && n ? Math.floor(src.qty / n) : null;
  // новые коды ЧЗ нужны только для «без ЧЗ»; у «с ЧЗ» коды уже на банках
  const needCodes = !imported && !!qt?.trackCz && src?.state !== 'LABELED';
  const maxByCodes = needCodes && qt.freeCodes != null ? Math.floor(qt.freeCodes / n) : null;

  async function submit() {
    setError('');
    if (!qt || !src) { setError('Выберите вариант кванта и партию'); return; }
    if (n < 1) { setError('Укажите, сколько штук в кванте'); return; }
    if (parsed) {
      if (parsed.total % n !== 0) { setError(`Кодов ${parsed.total} — не делится на ${n} (единиц в кванте)`); return; }
      if (parsed.quants.length === 0) { setError('Вставьте коды ЧЗ'); return; }
    } else if (k < 1) { setError('Укажите количество квантов'); return; }
    setBusy(true);
    try {
      const doc = await api.assembleQuants({
        quantTypeId: qt.id, sourceLotId: src.lotId, extraLotIds: src.extraLotIds, sourceState: src.state, quantCount: effK, unitsPerQuant: customN ? n : undefined,
        comment: comment || null, imported, codes: parsed?.quants,
      });
      navigate(`/stock/quant/${doc.id}`, { replace: true });
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  return (
    <div className="space-y-4 max-w-4xl">
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/stock/quants" className="text-slate-500 hover:text-slate-900 text-sm">← Кванты</Link>
        <h2 className="text-xl font-semibold">{imported ? 'Ввод существующих квантов' : 'Сборка квантов'}</h2>
      </div>

      {imported && (
        <p className="text-sm text-slate-600 bg-brand-50 border border-brand-100 rounded-lg px-3 py-2">
          Для квантов, собранных до запуска учёта. Единицы берутся из партии в состоянии «с ЧЗ» (внесите их начальными остатками),
          коды ЧЗ вставляются списком. Короба и материалы не списываются, этикетки не печатаются.
        </p>
      )}

      <div className="bg-white rounded-xl border p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-xs text-slate-500">Вариант кванта
          <select value={typeId} onChange={(e) => setTypeId(e.target.value)} className={inputCls}>
            <option value="">— выберите —</option>
            {types.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.unitsPerQuant} шт</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">Партия
          <select disabled={!qt} value={lotKey} onChange={(e) => setLotKey(e.target.value)} className={inputCls}>
            <option value="">{qt && lots.length === 0 ? '— нет остатков —' : '— выберите —'}</option>
            {(['LABELED', 'UNLABELED'] as const).map((st) => {
              const inGroup = new Set(groups.filter((g) => g.state === st).flatMap((g) => g.list.map((b: any) => b.lotId)));
              const single = lots.filter((b) => b.state === st && !inGroup.has(b.lotId));
              const gs = groups.filter((g) => g.state === st);
              if (!gs.length && !single.length) return null;
              // по сроку: группы месяца и одиночные партии вперемешку, раньше истекающие — выше
              const rows = [
                ...gs.map((g) => ({ at: g.month, el: (
                  <option key={g.key} value={g.key}>
                    Срок {g.month.slice(5)}.{g.month.slice(0, 4)} · {fmtQty(g.qty)} шт · {g.list.length} парт.
                  </option>) })),
                ...single.map((b) => ({ at: b.lot.expiresAt ? String(b.lot.expiresAt).slice(0, 7) : '9999', el: (
                  <option key={b.lotId + b.state} value={`${b.lotId}|${b.state}`}>
                    {b.lot.expiresAt ? `Срок ${fmtDate(b.lot.expiresAt).slice(3)} · ` : ''}{fmtQty(b.qty)} шт · {b.lot.number}
                  </option>) })),
              ].sort((a, b) => a.at.localeCompare(b.at));
              return <optgroup key={st} label={st === 'LABELED' ? 'С ЧЗ' : 'Без ЧЗ'}>{rows.map((r) => r.el)}</optgroup>;
            })}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">Штук в кванте
          <input disabled={!qt} value={perQuant} inputMode="numeric"
            onFocus={() => { if (qt && perQuant === String(qt.unitsPerQuant)) setPerQuant(''); }}
            onBlur={() => { if (qt && !perQuant) setPerQuant(String(qt.unitsPerQuant)); }}
            onChange={(e) => setPerQuant(e.target.value.replace(/\D/g, '').slice(0, 4))} className={inputCls + ' text-right'} />
          {customN && <span className="text-amber-700">не как в варианте ({qt.unitsPerQuant} шт)</span>}
        </label>
        {!parsed && (
          <label className="flex flex-col gap-1 text-xs text-slate-500">Количество квантов
            <input value={count} inputMode="numeric"
              onFocus={() => { if (count === '1') setCount(''); }}
              onBlur={() => { if (!count) setCount('1'); }}
              onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} className={inputCls + ' text-right'} />
          </label>
        )}
        <label className={clsx('flex flex-col gap-1 text-xs text-slate-500', parsed && 'sm:col-span-2')}>Комментарий
          <input value={comment} onChange={(e) => setComment(e.target.value)} className={inputCls} />
        </label>
      </div>

      {parsed && (
        <div className="bg-white rounded-xl border p-4 space-y-2">
          <label className="flex flex-col gap-1 text-xs text-slate-500">
            Коды ЧЗ — по одному в строке, подряд по квантам ({n} кодов = 1 квант). Можно вставить из сканера или CSV-столбца.
            <textarea value={codesText} onChange={(e) => setCodesText(e.target.value)} onKeyDown={(e) => scanKeyDown(e, setCodesText)} rows={10} className={inputCls + ' font-mono text-xs'} />
          </label>
          <p className={clsx('text-sm', parsed.total % n !== 0 ? 'text-red-600' : 'text-slate-600')}>
            Кодов: {parsed.total} → квантов: {Math.floor(parsed.total / n)}{parsed.total % n !== 0 && `, лишних ${parsed.total % n}`}
          </p>
        </div>
      )}

      {group && (
        <p className="text-sm text-slate-600 bg-brand-50 border border-brand-100 rounded-lg px-3 py-2">
          Сначала добираются мелкие остатки: {[...group.list].sort((a, b) => a.qty - b.qty).map((b) => `${b.lot.number} (${fmtQty(b.qty)})`).join(', ')}.
          {' '}Квант числится за партией, из которой в нём больше всего штук.
        </p>
      )}
      {qt && src && (
        <div className="bg-white rounded-xl border p-4 text-sm grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div><div className="text-xs text-slate-500">Единиц</div>{effK * n} из {fmtQty(src.qty)}</div>
          <div><div className="text-xs text-slate-500">Хватит на квантов</div>{maxByStock}</div>
          {maxByCodes != null && <div><div className="text-xs text-slate-500">Свободных кодов ЧЗ</div>{qt.freeCodes} (на {maxByCodes} кв.)</div>}
          {!imported && <div><div className="text-xs text-slate-500">Короб</div>{qt.boxItem ? `${qt.boxItem.name} × ${effK}` : '—'}</div>}
          {!imported && qt.materials.length > 0 && (
            <div className="col-span-2 lg:col-span-4 text-xs text-slate-600">
              Спишется: {qt.materials.map((m: any) => `${m.item.name} × ${fmtQty(m.qtyPerQuant * effK)}`).join(', ')}
            </div>
          )}
        </div>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}
      <button disabled={busy || !src || n < 1 || effK < 1 || (maxByStock != null && effK > maxByStock) || (maxByCodes != null && effK > maxByCodes)}
        onClick={submit} className={btnPrimary}>
        {busy ? 'Формирую…' : imported ? `Внести ${effK} кв.` : needCodes ? `Собрать ${effK} кв. и выдать коды ЧЗ` : `Собрать ${effK} кв.`}
      </button>
      {!imported && qt?.trackCz && (
        <p className="text-xs text-slate-500">На каждый квант выдаётся {n} кодов ЧЗ из проекта «{qt.project?.name}». После проведения появятся PDF: этикетки ЧЗ по квантам подряд и этикетки квантов.</p>
      )}
    </div>
  );
}
