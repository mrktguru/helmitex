import { ReactNode, useEffect } from 'react';
import clsx from 'clsx';

export const fmt = (v: number | null | undefined, d = 0) => (v == null || !Number.isFinite(v) ? '—' : v.toLocaleString('ru-RU', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
export const rub = (v: number | null | undefined, d = 0) => (v == null || !Number.isFinite(v) ? '—' : `${v < -0.004 ? '−' : ''}${Math.abs(v).toLocaleString('ru-RU', { maximumFractionDigits: d, minimumFractionDigits: d })} ₽`);
export const kr = (v: number | null | undefined) => (v != null && Math.abs(v) >= 1e6 ? `${v < 0 ? '−' : ''}${(Math.abs(v) / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} млн ₽` : rub(v));
export const pc = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? '−' : ''}${Math.abs(v * 100).toLocaleString('ru-RU', { maximumFractionDigits: d, minimumFractionDigits: d })}%`);
export const neg = (v: number | null | undefined) => (v != null && v < 0 ? 'text-red-700' : '');
export const div = (a: number, b: number) => (b ? a / b : null);
export const DAY = 86_400_000;
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => iso(new Date(new Date(s + 'T00:00:00Z').getTime() + n * DAY));
export const todayMsk = () => iso(new Date(Date.now() + 3 * 3600_000));
const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export const MONF = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const dayLabel = (s: string) => { const d = new Date(s + 'T12:00:00Z'); return { a: `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`, b: WD[d.getUTCDay()], we: [0, 6].includes(d.getUTCDay()) }; };
export const dm = (s: string) => `${s.slice(8, 10)}.${s.slice(5, 7)}`;

// Цвета источников — как в «Аналитике рекламы» портала
export const C = { ad: '#0A9A8E', org: '#EB6834', pos: '#15803D', neg: '#DC2626', fg: '#4d5356', fbo: '#2a78d6', fbs: '#e0a21b', stock: '#6250d6', sup: '#1baf7a' };

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="inline-flex bg-slate-100 rounded-lg p-0.5" role="group" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={clsx('h-8 px-3 rounded-md text-sm whitespace-nowrap transition-colors', value === v ? 'bg-white text-slate-900 font-semibold shadow-sm' : 'text-slate-600 hover:text-slate-900')}>{l}</button>
      ))}
    </div>
  );
}
export function Panel({ title, right, children, className }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('bg-white rounded-xl border border-slate-200 p-4 sm:p-5 min-w-0', className)}>
      {(title || right) && <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">{title && <h2 className="font-semibold">{title}</h2>}{right}</div>}
      {children}
    </section>
  );
}
export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={clsx('relative w-9 h-5 rounded-full shrink-0 transition-colors', on ? 'bg-brand-600' : 'bg-slate-300')}>
      <span className={clsx('absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform', on && 'translate-x-4')} />
    </button>
  );
}
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-semibold">{title}</h3>{children}
      </div>
    </div>
  );
}
export const numIn = 'w-24 h-8 text-right border border-slate-300 rounded-md px-2 font-mono text-sm tabular-nums bg-white focus:outline-none focus:ring-2 focus:ring-brand-500';
export const btnP = 'bg-brand-600 hover:bg-brand-700 active:scale-[0.97] transition-transform disabled:opacity-50 text-white px-4 h-9 rounded-lg text-sm font-medium';
export const btnS = 'border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-3 h-9 rounded-lg text-sm font-medium';
export const parse = (s: string) => { const v = parseFloat(s.replace(/\s/g, '').replace(',', '.')); return Number.isFinite(v) ? v : null; };

export function ProductImg({ src, className = 'w-10 h-10' }: { src: string | null | undefined; className?: string }) {
  return src ? <img src={src} alt="" loading="lazy" className={clsx(className, 'rounded-lg object-cover bg-slate-100 shrink-0')} />
    : <div className={clsx(className, 'rounded-lg bg-slate-100 shrink-0')} />;
}
