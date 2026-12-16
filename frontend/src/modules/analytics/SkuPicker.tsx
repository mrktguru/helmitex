// Выбор артикула для Сводки: «Все товары» или один товар — поиск по названию, артикулу продавца и SKU
import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { ProductImg } from './ui';

export type PickProduct = { sku: string; name: string; offerId?: string | null; image?: string | null };

export default function SkuPicker({ products, value, onChange }: { products: PickProduct[]; value: string | null; onChange: (sku: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cur = products.find((p) => p.sku === value) ?? null;

  useEffect(() => {
    if (!open) return;
    setQ(''); setHi(0); setTimeout(() => input.current?.focus(), 0);
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', off); return () => window.removeEventListener('pointerdown', off);
  }, [open]);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    const f = s ? products.filter((p) => `${p.name} ${p.offerId ?? ''} ${p.sku}`.toLowerCase().includes(s)) : products;
    return [null, ...f] as (PickProduct | null)[]; // null — «Все товары»
  }, [q, products]);

  const pick = (p: PickProduct | null) => { onChange(p?.sku ?? null); setOpen(false); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(list.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (list[hi] !== undefined) pick(list[hi]); }
    else if (e.key === 'Escape') setOpen(false);
  };

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="listbox" aria-expanded={open}
        className={clsx('h-9 max-w-[min(360px,calc(100vw-2rem))] inline-flex items-center gap-2 rounded-lg border px-2.5 text-sm bg-white transition-colors',
          cur ? 'border-brand-400 ring-1 ring-brand-200' : 'border-slate-300 hover:border-slate-400')}>
        <span className="text-slate-500 shrink-0">Артикул:</span>
        {cur ? <><ProductImg src={cur.image} className="w-6 h-6" /><span className="truncate font-medium">{cur.name}</span></> : <span className="font-medium">Все товары</span>}
        <span className="text-slate-400 shrink-0">▾</span>
      </button>
      {cur && <button type="button" onClick={() => onChange(null)} title="Сбросить — вся статистика магазина"
        className="ml-1 h-9 px-2 text-slate-400 hover:text-slate-700 align-top">✕</button>}
      {open && (
        <div className="absolute left-0 top-[calc(100%+4px)] z-50 w-[420px] max-w-[calc(100vw-1.5rem)] bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
          <div className="p-2 border-b border-slate-100">
            <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={onKey}
              placeholder="Название, артикул продавца или SKU" className="w-full h-9 px-3 rounded-lg border border-slate-300 text-sm" />
          </div>
          <ul role="listbox" className="max-h-[360px] overflow-auto py-1">
            {list.map((p, i) => (
              <li key={p?.sku ?? '*'} role="option" aria-selected={(p?.sku ?? null) === value}
                onPointerEnter={() => setHi(i)} onClick={() => pick(p)}
                className={clsx('flex items-center gap-2.5 px-3 py-1.5 cursor-pointer text-sm', i === hi && 'bg-slate-100', (p?.sku ?? null) === value && 'font-semibold')}>
                {p ? <>
                  <ProductImg src={p.image} className="w-8 h-8" />
                  <span className="min-w-0"><span className="block truncate">{p.name}</span>
                    <span className="block text-[11px] text-slate-400 font-mono truncate">{p.offerId ? `${p.offerId} · ` : ''}{p.sku}</span></span>
                </> : <><span className="w-8 h-8 rounded-lg bg-brand-50 text-brand-700 grid place-items-center shrink-0">Σ</span><span>Все товары <span className="text-slate-400 font-normal">· сводка магазина</span></span></>}
              </li>))}
            {list.length === 1 && <li className="px-3 py-2 text-sm text-slate-500">Ничего не найдено</li>}
          </ul>
        </div>)}
    </div>
  );
}
