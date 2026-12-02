// Данные, которые Ozon отдаёт только с подпиской Premium Plus: показы, переходы, позиция, корзины и конверсии из них.
// Без подписки они не скрываются, а размываются под плашкой — видно, что такие данные есть и что нужно для них.
import { createContext, useContext, type ReactNode } from 'react';
import clsx from 'clsx';

export const PremiumContext = createContext(true);
export const usePremium = () => useContext(PremiumContext);

/** Показатели воронки, недоступные без Premium Plus (ключи строк HeatTable и полей derive) */
export const PREMIUM_KEYS = new Set(['views', 'searchViews', 'pdp', 'ctr', 'position', 'carts', 'cartConv', 'buyConv']);

export function PremiumPlate({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/95 border border-amber-300 px-3 py-1 text-xs font-medium text-amber-800 shadow-sm', className)}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
      Требуется Premium Plus
    </span>
  );
}

/** Размыть блок и положить плашку поверх */
export function Locked({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx('relative', className)}>
      <div className="blur-[5px] opacity-60 select-none pointer-events-none" aria-hidden="true">{children}</div>
      <div className="absolute inset-0 flex items-center justify-center"><PremiumPlate /></div>
    </div>
  );
}

/** Правдоподобные числа для размытого фона (настоящих нет), стабильные для дня */
export function fakeValue(key: string, seed = 0): number {
  let h = seed;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return 40 + Math.abs(Math.sin(h)) * 60;
}
