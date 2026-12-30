import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { PageHeader, Section } from './StockLayout';
import { api } from '../../api/client';

// Тестовая вкладка сканера Mindeo (2D, база-подставка 433 МГц).
// Режим «клавиатура» (USB HID, по умолчанию): сканер «печатает» код и жмёт Enter.
// Символы собираются по физической клавише (e.code), а не по e.key — поэтому русская раскладка не портит код.
// Разделитель GS (0x1D) сканер в HID шлёт как Ctrl+] или Alt+0029 — ловим оба.
// Режим «COM-порт» (USB CDC / виртуальный COM): читаем байты через Web Serial — GS приходит как есть.

const GS = '\x1d';

interface Scan {
  id: number;
  at: Date;
  source: 'HID' | 'COM' | 'Ввод';
  raw: string;
  msPerChar: number | null;
  lookup?: any;
  lookupError?: string;
  keys?: string[]; // журнал «необычных» клавиш во время скана (HID) — чтобы увидеть, чем сканер шлёт GS
}

// ---------- разбор ----------

const SHIFT_DIGITS: Record<string, string> = { '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')' };
const PUNCT: Record<string, [string, string]> = {
  Minus: ['-', '_'], Equal: ['=', '+'], BracketLeft: ['[', '{'], BracketRight: [']', '}'], Backslash: ['\\', '|'],
  Semicolon: [';', ':'], Quote: ["'", '"'], Comma: [',', '<'], Period: ['.', '>'], Slash: ['/', '?'], Backquote: ['`', '~'],
  Space: [' ', ' '], IntlBackslash: ['\\', '|'],
};

// Символ по физической клавише (US-раскладка) — не зависит от того, какая раскладка включена в системе
function charFromEvent(e: KeyboardEvent): string | null {
  const c = e.code;
  if (e.key && e.key.length === 1 && e.key.charCodeAt(0) < 128 && e.key.charCodeAt(0) >= 32) return e.key;
  if (e.key && e.key.length === 1 && e.key.charCodeAt(0) === 29) return GS;
  const caps = e.getModifierState?.('CapsLock');
  if (/^Key[A-Z]$/.test(c)) {
    const ch = c.slice(3);
    return (e.shiftKey !== !!caps) ? ch : ch.toLowerCase();
  }
  if (/^Digit\d$/.test(c)) return e.shiftKey ? SHIFT_DIGITS[c[5]] : c[5];
  if (/^Numpad\d$/.test(c)) return c[6];
  if (PUNCT[c]) return PUNCT[c][e.shiftKey ? 1 : 0];
  return null;
}

function gtinValid(g: string) {
  const d = g.split('').map(Number);
  const check = d.pop()!;
  const sum = d.reverse().reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

interface Ai { ai: string; name: string; value: string }
const AI_NAMES: Record<string, string> = {
  '01': 'GTIN', '21': 'Серийный номер', '91': 'Ключ проверки', '92': 'Код проверки (криптохвост)', '93': 'Код проверки (короткий)',
  '17': 'Годен до', '10': 'Партия', '11': 'Дата производства', '8005': 'Цена', '3103': 'Вес нетто, кг',
};
const FIXED: Record<string, number> = { '01': 14, '17': 6, '11': 6, '3103': 6 };

// Разбор GS1: фиксированные AI — по длине, переменные — до GS
function parseGs1(raw: string): Ai[] | null {
  let s = raw.replace(/^\][A-Za-z]\d/, '').replace(/^\x1d/, '');
  if (!/^01\d{14}/.test(s)) return null;
  const out: Ai[] = [];
  while (s.length) {
    if (s[0] === GS) { s = s.slice(1); continue; }
    const ai = ['3103', '8005'].find((a) => s.startsWith(a)) ?? s.slice(0, 2);
    s = s.slice(ai.length);
    let value: string;
    if (FIXED[ai]) { value = s.slice(0, FIXED[ai]); s = s.slice(FIXED[ai]); }
    else { const i = s.indexOf(GS); value = i < 0 ? s : s.slice(0, i); s = i < 0 ? '' : s.slice(i + 1); }
    out.push({ ai, name: AI_NAMES[ai] ?? '?', value });
  }
  return out;
}

type Kind = 'cz' | 'gs1' | 'ean13' | 'quant' | 'other';
function detect(raw: string): { kind: Kind; label: string } {
  const s = raw.replace(/^\][A-Za-z]\d/, '');
  if (/^[КK]-\d{6}-\d+$/i.test(s)) return { kind: 'quant', label: 'Номер кванта (Code128)' };
  if (/^\d{13}$/.test(s)) return { kind: 'ean13', label: 'EAN-13 (штрихкод товара)' };
  if (/^\x1d?01\d{14}21/.test(s)) return /(\x1d|^)(91|92|93)/.test(s) || s.includes(GS) ? { kind: 'cz', label: 'Код маркировки ЧЗ (DataMatrix GS1)' } : { kind: 'cz', label: 'Похоже на код ЧЗ, но без разделителей GS' };
  if (/^\x1d?01\d{14}/.test(s)) return { kind: 'gs1', label: 'GS1 (без серийного номера)' };
  return { kind: 'other', label: 'Другой код' };
}

// Проверки для кода ЧЗ: что должно быть, чтобы Честный знак его принял
function czChecks(raw: string) {
  const s = raw.replace(/^\][A-Za-z]\d/, '').replace(/^\x1d/, '');
  const ais = parseGs1(s) ?? [];
  const gtin = ais.find((a) => a.ai === '01')?.value ?? '';
  const serial = ais.find((a) => a.ai === '21')?.value ?? '';
  const hasGs = s.includes(GS);
  return [
    { ok: /^01\d{14}21/.test(s), text: 'Начинается с 01 + GTIN(14) + 21' },
    { ok: gtin.length === 14 && gtinValid(gtin), text: `Контрольная цифра GTIN ${gtin ? 'верна' : '—'}` },
    { ok: hasGs, text: hasGs ? `Разделители GS на месте (${s.split(GS).length - 1})` : 'Нет разделителя GS — сканер его не передал (см. настройку ниже)' },
    { ok: !!serial && serial.length <= 20 && serial.length >= 6, text: `Серийный номер: ${serial.length} симв.` },
    { ok: ais.some((a) => a.ai === '91' || a.ai === '93'), text: 'Есть ключ / код проверки (91, 92 или 93)' },
    { ok: !/[А-Яа-яЁё]/.test(s), text: 'Нет кириллицы (раскладка не испортила код)' },
  ];
}

// GS и другие управляющие символы — видимыми
function Visual({ raw }: { raw: string }) {
  const parts: React.ReactNode[] = [];
  let buf = '';
  const flush = () => { if (buf) { parts.push(buf); buf = ''; } };
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) {
      flush();
      parts.push(<span key={parts.length} className={clsx('px-1 mx-px rounded text-[10px] font-bold align-middle', code === 29 ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800')}>{code === 29 ? 'GS' : `\\x${code.toString(16).padStart(2, '0')}`}</span>);
    } else if (/[А-Яа-яЁё]/.test(ch)) {
      flush();
      parts.push(<span key={parts.length} className="bg-rose-200 text-rose-900 rounded">{ch}</span>);
    } else buf += ch;
  }
  flush();
  return <span className="font-mono text-sm break-all">{parts}</span>;
}

// ---------- страница ----------

export default function ScannerTest() {
  const [scans, setScans] = useState<Scan[]>([]);
  const [listening, setListening] = useState(true);
  const [live, setLive] = useState('');
  const [manual, setManual] = useState('');
  const [port, setPort] = useState<any>(null);
  const [baud, setBaud] = useState(9600);
  const [serialError, setSerialError] = useState('');
  const idRef = useRef(1);
  const hasSerial = typeof navigator !== 'undefined' && 'serial' in navigator;

  function addScan(raw: string, source: Scan['source'], msPerChar: number | null, keys?: string[]) {
    if (!raw) return;
    const id = idRef.current++;
    setScans((s) => [{ id, at: new Date(), source, raw, msPerChar, keys }, ...s].slice(0, 50));
    api.scannerLookup(raw)
      .then((lookup) => setScans((s) => s.map((x) => (x.id === id ? { ...x, lookup } : x))))
      .catch((e) => setScans((s) => s.map((x) => (x.id === id ? { ...x, lookupError: String(e?.message ?? e) } : x))));
  }

  // HID: глобальный слушатель клавиатуры, пока открыта вкладка
  useEffect(() => {
    if (!listening) return;
    let buf = '';
    let times: number[] = [];
    let altCode = '';
    let timer: number | undefined;
    let keys: string[] = [];
    // Всё, что не стало обычным символом: модификаторы, сочетания, keypress, Unidentified — с позицией в коде
    const log = (e: KeyboardEvent) => {
      if (keys.length > 200) return;
      const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta'].filter(Boolean).join('+');
      const k = e.key.length === 1 ? `0x${e.key.charCodeAt(0).toString(16).padStart(2, '0')}${e.key.charCodeAt(0) >= 32 ? ` «${e.key}»` : ''}` : e.key;
      keys.push(`поз.${buf.length} ${e.type} key=${k} code=${e.code || '—'} keyCode=${e.keyCode}${(e as any).charCode ? ` charCode=${(e as any).charCode}` : ''}${mods ? ' ' + mods : ''}`);
    };

    const finish = () => {
      window.clearTimeout(timer);
      if (buf.length >= 3) {
        const gaps = times.slice(1).map((t, i) => t - times[i]);
        const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null;
        addScan(buf, 'HID', avg, keys.length ? keys : undefined);
      }
      buf = ''; times = []; keys = []; setLive('');
    };
    const push = (ch: string) => {
      buf += ch; times.push(performance.now()); setLive(buf);
      window.clearTimeout(timer);
      // Сканер без суффикса Enter: код закончился, если 150 мс нет символов
      timer = window.setTimeout(finish, 150);
    };

    const onDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === 'Enter' || e.key === 'Tab') { if (buf) { e.preventDefault(); finish(); } return; }
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey && charFromEvent(e);
      if (!plain || plain === GS) log(e);
      // GS как управляющий символ напрямую (keyCode 29 / key = \x1d)
      if (e.key === GS || (e.key === 'Unidentified' && e.keyCode === 29)) { e.preventDefault(); push(GS); return; }
      // Mindeo в HID по умолчанию шлёт GS клавишей F12 — внутри скана (буфер не пуст) это разделитель, а не DevTools
      if (e.key === 'F12' && buf && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) { e.preventDefault(); push(GS); return; }
      // GS: Ctrl+] (стандарт HID) или Ctrl+5 / Ctrl+Shift+] у некоторых раскладок
      if (e.ctrlKey && (e.code === 'BracketRight' || e.key === ']')) { e.preventDefault(); push(GS); return; }
      // Alt + цифры на NumPad (Alt+0029)
      if (e.altKey && /^Numpad\d$/.test(e.code)) { e.preventDefault(); altCode += e.code[6]; return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const ch = charFromEvent(e);
      if (ch == null) return;
      e.preventDefault();
      push(ch);
    };
    // keypress приходит только для того, что не перехвачено в keydown — например, символ из Alt+0029 в Windows
    const onPress = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      log(e);
      const cc = (e as any).charCode || (e.key.length === 1 ? e.key.charCodeAt(0) : 0);
      if (cc === 29) { e.preventDefault(); altCode = ''; push(GS); }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.key === 'Control' || e.key === 'Alt') log(e);
      if ((e.key === 'Alt' || e.code.startsWith('Alt')) && altCode) {
        const n = parseInt(altCode, 10);
        altCode = '';
        if (n > 0 && n < 256) push(String.fromCharCode(n));
      }
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    window.addEventListener('keypress', onPress, true);
    return () => {
      window.removeEventListener('keydown', onDown, true); window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('keypress', onPress, true); window.clearTimeout(timer);
    };
  }, [listening]);

  // COM-порт через Web Serial
  async function connectSerial() {
    setSerialError('');
    try {
      const p = await (navigator as any).serial.requestPort();
      await p.open({ baudRate: baud });
      setPort(p);
      readLoop(p);
    } catch (e: any) {
      setSerialError(e?.message ?? String(e));
    }
  }
  async function readLoop(p: any) {
    const decoder = new TextDecoder('latin1');
    let buf = '';
    let timer: number | undefined;
    const flush = () => {
      const code = buf.replace(/[\r\n]+$/, '');
      buf = '';
      if (code) addScan(code, 'COM', null);
    };
    try {
      while (p.readable) {
        const reader = p.readable.getReader();
        p._reader = reader;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            window.clearTimeout(timer);
            let i: number;
            while ((i = buf.search(/[\r\n]/)) >= 0) {
              const line = buf.slice(0, i);
              buf = buf.slice(i + 1).replace(/^[\r\n]+/, '');
              if (line) addScan(line, 'COM', null);
            }
            // без суффикса CR/LF — конец кода по паузе
            if (buf) timer = window.setTimeout(flush, 150);
          }
        } finally {
          reader.releaseLock();
        }
      }
    } catch (e: any) {
      setSerialError(e?.message ?? String(e));
    }
  }
  async function disconnectSerial() {
    try { await port?._reader?.cancel(); await port?.close(); } catch { /* уже закрыт */ }
    setPort(null);
  }
  useEffect(() => () => { port?._reader?.cancel().catch(() => {}); }, [port]);

  const last = scans[0];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Сканер"
        hint="Тестовая вкладка для сканера Mindeo с подставкой. Наведите сканер на любой код — он появится ниже с разбором: тип кода, разделители GS, проверки для Честного знака и есть ли код в базе портала."
      >
        <button
          className={clsx('px-3 py-1.5 rounded-lg text-sm border', listening ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-white border-slate-300 text-slate-600')}
          onClick={() => setListening((v) => !v)}
        >
          {listening ? '● Слушаю клавиатуру (HID)' : '○ Клавиатура выключена'}
        </button>
        {hasSerial && (port
          ? <button className="px-3 py-1.5 rounded-lg text-sm border bg-sky-50 border-sky-300 text-sky-800" onClick={disconnectSerial}>● COM подключён — отключить</button>
          : <span className="flex items-center gap-1">
              <select className="border border-slate-300 rounded-lg text-sm px-2 py-1.5" value={baud} onChange={(e) => setBaud(Number(e.target.value))}>
                {[9600, 19200, 38400, 57600, 115200].map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <button className="px-3 py-1.5 rounded-lg text-sm border bg-white border-slate-300 hover:bg-slate-50" onClick={connectSerial}>Подключить COM-порт</button>
            </span>)}
        {scans.length > 0 && <button className="px-3 py-1.5 rounded-lg text-sm border bg-white border-slate-300 hover:bg-slate-50" onClick={() => setScans([])}>Очистить</button>}
      </PageHeader>

      {serialError && <div className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">COM-порт: {serialError}</div>}

      {/* Живой приём */}
      <div className={clsx('rounded-xl border-2 border-dashed px-4 py-6 text-center', live ? 'border-emerald-400 bg-emerald-50' : 'border-slate-300 bg-white')}>
        {live
          ? <Visual raw={live} />
          : <span className="text-slate-500">{listening || port ? 'Жду скан… (курсор не должен стоять в поле ввода)' : 'Приём выключен'}</span>}
      </div>

      {last && <ScanCard scan={last} big />}

      {scans.length > 1 && (
        <Section title={`Предыдущие сканы (${scans.length - 1})`}>
          <div className="divide-y divide-slate-100">
            {scans.slice(1).map((s) => <ScanCard key={s.id} scan={s} />)}
          </div>
        </Section>
      )}

      <Section title="Проверить код вручную" hint="Вставьте код текстом (GS можно записать как \u001d, <GS> или {GS}) — тот же разбор и поиск по базе.">
        <div className="p-4 flex gap-2">
          <input className="flex-1 border border-slate-300 rounded-lg px-3 py-2 font-mono text-sm" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="0104600000000015215ABCDEF\u001d91EE11\u001d92…" />
          <button className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm" onClick={() => {
            addScan(manual.replace(/\\u001[dD]|<GS>|\{GS\}|␝/g, GS), 'Ввод', null); setManual('');
          }}>Разобрать</button>
        </div>
      </Section>

      <TestCodes />
      <Setup hasSerial={hasSerial} />
    </div>
  );
}

function ScanCard({ scan, big }: { scan: Scan; big?: boolean }) {
  const d = detect(scan.raw);
  const ais = d.kind === 'cz' || d.kind === 'gs1' ? parseGs1(scan.raw) : null;
  const checks = d.kind === 'cz' ? czChecks(scan.raw) : null;
  const L = scan.lookup;
  const speed = scan.msPerChar == null ? null : scan.msPerChar < 30 ? `сканер (${scan.msPerChar.toFixed(1)} мс/симв.)` : `похоже на ручной ввод (${Math.round(scan.msPerChar)} мс/симв.)`;
  const copy = () => navigator.clipboard?.writeText(scan.raw.replace(/\x1d/g, '\\u001d'));

  const body = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
        <span className={clsx('px-2 py-0.5 rounded-full font-medium', d.kind === 'cz' ? 'bg-violet-100 text-violet-800' : d.kind === 'quant' ? 'bg-amber-100 text-amber-800' : d.kind === 'ean13' ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-700')}>{d.label}</span>
        <span>{scan.at.toLocaleTimeString('ru-RU')}</span>
        <span>{scan.source}</span>
        <span>{scan.raw.length} симв.</span>
        {speed && <span>{speed}</span>}
        <button className="text-brand-700 hover:underline" onClick={copy}>копировать (GS → \u001d)</button>
      </div>
      <Visual raw={scan.raw} />

      {ais && (
        <table className="text-sm">
          <tbody>
            {ais.map((a, i) => (
              <tr key={i}>
                <td className="pr-3 py-0.5 font-mono text-slate-500">({a.ai})</td>
                <td className="pr-3 text-slate-600">{a.name}</td>
                <td className="font-mono break-all">{a.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {checks && big && (
        <ul className="text-sm grid sm:grid-cols-2 gap-x-6 gap-y-1">
          {checks.map((c, i) => <li key={i} className={c.ok ? 'text-emerald-700' : 'text-rose-700'}>{c.ok ? '✓' : '✗'} {c.text}</li>)}
        </ul>
      )}

      {big && scan.source === 'HID' && (
        <details className="text-xs" open={!scan.raw.includes(GS) && d.kind === 'cz'}>
          <summary className="cursor-pointer text-slate-500">Служебные клавиши во время скана ({scan.keys?.length ?? 0}) — чем сканер передаёт GS</summary>
          {scan.keys?.length
            ? <pre className="mt-1 p-2 bg-slate-50 rounded font-mono whitespace-pre-wrap">{scan.keys.join('\n')}</pre>
            : <div className="mt-1 text-slate-500">Ни одной служебной клавиши — сканер не прислал ничего на месте GS. Нужно включить передачу GS в настройках сканера.</div>}
        </details>
      )}

      <div className="text-sm">
        {scan.lookupError && <span className="text-rose-700">Поиск в базе: {scan.lookupError}</span>}
        {!L && !scan.lookupError && <span className="text-slate-400">Ищу в базе…</span>}
        {L && <LookupView L={L} />}
      </div>
    </div>
  );

  if (big) return <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5">{body}</section>;
  return <div className="p-4">{body}</div>;
}

function LookupView({ L }: { L: any }) {
  const out: React.ReactNode[] = [];
  if ('quant' in L) {
    out.push(L.quant
      ? <span key="q" className="text-emerald-700">✓ Квант {L.quant.number}: {L.quant.item}, {L.quant.units} шт, статус {L.quant.status}</span>
      : <span key="q" className="text-rose-700">Квант с таким номером не найден</span>);
  }
  if (L.gtin) {
    out.push(<div key="g">{L.gtin.item ? <span className="text-emerald-700">✓ GTIN {L.gtin.value} — {L.gtin.item.name}</span> : <span className="text-amber-700">GTIN {L.gtin.value} не привязан ни к одному SKU</span>}</div>);
  }
  if ('cz' in L) {
    if (L.cz) {
      const st: Record<string, string> = { PENDING: 'свободен', USED: 'использован', SPOILED: 'испорчен' };
      out.push(
        <div key="c" className="text-emerald-700">
          ✓ Код есть в базе ЧЗ{L.cz.item ? ` (${L.cz.item})` : ''}: {st[L.cz.status] ?? L.cz.status}
          {L.cz.quant && <> · в кванте {L.cz.quant}</>}
          {L.cz.wbOrder && <> · задание WB {L.cz.wbOrder}</>}
          {!L.cz.exact && <div className="text-amber-700">⚠ Со сканера пришёл не байт в байт как в базе (в базе GS: {L.cz.storedGs}) — проверьте передачу GS</div>}
        </div>,
      );
    } else if (L.quantCode) {
      out.push(<div key="c" className="text-emerald-700">✓ Код введён вручную в квант {L.quantCode.quant}</div>);
    } else {
      out.push(<div key="c" className="text-slate-500">Кода нет в базе ЧЗ портала</div>);
    }
  }
  if (!out.length) out.push(<span key="n" className="text-slate-500">В базе портала такие коды не ищутся</span>);
  return <div className="space-y-0.5">{out}</div>;
}

// Тестовые коды на экране: сканер 2D читает их прямо с монитора
function TestCodes() {
  const ref1 = useRef<HTMLCanvasElement>(null);
  const ref2 = useRef<HTMLCanvasElement>(null);
  const ref3 = useRef<HTMLCanvasElement>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    import('bwip-js').then((m: any) => {
      const bwip = m.default ?? m;
      try {
        // Похож на код ЧЗ: GTIN, серийный, 91 и 92 через FNC1 → сканер отдаёт GS
        bwip.toCanvas(ref1.current!, { bcid: 'gs1datamatrix', text: '(01)04600000000015(21)TEST5Abc!x(91)EE10(92)dGVzdFRFU1R0ZXN0VEVTVHRlc3RURVNUdGVzdA==', scale: 4, padding: 4, backgroundcolor: 'FFFFFF' });
        bwip.toCanvas(ref2.current!, { bcid: 'ean13', text: '460000000001', scale: 3, height: 15, includetext: true, padding: 4, backgroundcolor: 'FFFFFF' });
        bwip.toCanvas(ref3.current!, { bcid: 'code128', text: 'K-261215-001', scale: 3, height: 12, includetext: true, padding: 4, backgroundcolor: 'FFFFFF' });
      } catch (e: any) { setErr(e?.message ?? String(e)); }
    });
  }, []);
  return (
    <Section title="Тестовые коды" hint="Отсканируйте прямо с экрана. DataMatrix — как код ЧЗ (вымышленный), с разделителями GS: так видно, передаёт ли их сканер.">
      <div className="p-4 flex flex-wrap gap-8 items-end">
        <figure className="text-center"><canvas ref={ref1} /><figcaption className="text-xs text-slate-500 mt-1">DataMatrix ЧЗ (тест)</figcaption></figure>
        <figure className="text-center"><canvas ref={ref2} /><figcaption className="text-xs text-slate-500 mt-1">EAN-13</figcaption></figure>
        <figure className="text-center"><canvas ref={ref3} /><figcaption className="text-xs text-slate-500 mt-1">Квант (Code128)</figcaption></figure>
        {err && <div className="text-sm text-rose-700">{err}</div>}
      </div>
    </Section>
  );
}

function Setup({ hasSerial }: { hasSerial: boolean }) {
  return (
    <Section title="Как подключить">
      <div className="p-4 text-sm text-slate-700 space-y-3 max-w-3xl">
        <ol className="list-decimal pl-5 space-y-2">
          <li><b>Подставка</b> — кабелем USB в компьютер. Драйвер не нужен: по умолчанию сканер работает как клавиатура (USB HID).</li>
          <li><b>Связка сканера с подставкой</b> — поставьте сканер в подставку (заряд и сопряжение). Если не связывается — штрихкод сопряжения есть на подставке или в инструкции из коробки.</li>
          <li><b>Проверка</b> — откройте эту вкладку, курсор не в поле ввода, отсканируйте «DataMatrix ЧЗ (тест)» ниже. Должен появиться код и галочка «Разделители GS на месте».</li>
          <li><b>Если GS нет</b> (✗ «Нет разделителя GS») — Честный знак такой код не примет. Наш Mindeo в режиме клавиатуры шлёт GS клавишей F12 — эта вкладка её понимает. Если сканер настроен иначе — откройте «Служебные клавиши во время скана» и посмотрите, что пришло на месте GS. Либо переведите сканер в режим USB COM (CDC) и подключитесь кнопкой «Подключить COM-порт» — там GS приходит без изменений.</li>
          <li><b>Суффикс</b> — после кода сканер должен посылать Enter (обычно включён). Без него вкладка тоже поймёт конец кода по паузе.</li>
          <li><b>Раскладка</b> — русская раскладка на этой вкладке не мешает: символы берутся по клавишам. В обычных полях портала до доработки лучше держать английскую.</li>
        </ol>
        {!hasSerial && <p className="text-slate-500">Подключение по COM-порту работает в Chrome и Edge (Web Serial). В этом браузере оно недоступно.</p>}
      </div>
    </Section>
  );
}
