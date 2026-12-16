// Раздел «Аналитика»: Сводка · Артикулы · Карточка · Настройки. Состояние — в адресной строке (можно делиться ссылкой).
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import type { AnalyticsApi, Basis, Scheme } from './api';
import Summary from './Summary';
import SkuTable from './SkuTable';
import Card from './Card';
import Settings from './Settings';
import Orders from './Orders';
import { PeriodPicker, Seg, addDays, btnS, todayMsk } from './ui';
import { PremiumContext } from './premium';

// sum2 — тест: Сводка с выбором артикула (в меню не показывается, открывается по ссылке ?tab=sum2)
type Tab = 'sum' | 'sum2' | 'sku' | 'orders' | 'card' | 'set';

export default function AnalyticsApp({ api, title = 'Аналитика' }: { api: AnalyticsApi; title?: string }) {
  const [p, setP] = useSearchParams();
  const today = todayMsk(), yesterday = addDays(today, -1);
  const tab = (p.get('tab') as Tab) || 'sum';
  const basis = (p.get('basis') as Basis) || 'orders';
  const scheme = (p.get('scheme') as Scheme) || 'all';
  const to = p.get('to') ?? yesterday, from = p.get('from') ?? addDays(to, -27);
  const sku = p.get('sku');
  const set = (patch: Record<string, string | null>) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(patch)) { if (v == null) n.delete(k); else n.set(k, v); } setP(n, { replace: false }); };

  const [status, setStatus] = useState<any>(null);
  const [products, setProducts] = useState<{ sku: string; name: string; offerId?: string | null; image?: string | null }[]>([]);
  useEffect(() => { api.status().then(setStatus).catch(() => {}); api.settings().then((s: any) => setProducts(s.products)).catch(() => {}); }, []);
  // без Premium Plus часть воронки Ozon не отдаёт — эти показатели размываются (premium.tsx)
  const premium = status?.premium !== false;
  const syncing = status && Object.values(status.sync as Record<string, any>).some((x) => x.running);

  return (
    <PremiumContext.Provider value={premium}>
    <div className="space-y-4">
      <div className="flex items-center sm:items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{tab === 'set' ? 'Настройки аналитики' : title}</h1>
          {/* на телефоне — только предупреждения, без описания раздела */}
          <p className={clsx('text-sm text-slate-500 mt-1', !syncing && !(status && !status.perf) && 'hidden sm:block')}><span className="hidden sm:inline">Юнит-экономика Ozon по живым данным: начисления, заказы, реклама, себестоимость и налоги.</span>{syncing ? ' Догружаю данные Ozon…' : ''}{status && !status.perf ? ' Нет Performance API — «оплата за заказ» по товарам не загружается.' : ''}</p>
        </div>
        {tab === 'set'
          ? <button className={clsx(btnS, 'shrink-0')} onClick={() => set({ tab: p.get('back') ?? 'sum', back: null })}>← К отчётам</button>
          : <button className={clsx(btnS, 'shrink-0')} onClick={() => set({ tab: 'set', back: tab })} aria-label="Настройки">⚙<span className="hidden sm:inline"> Настройки</span></button>}
      </div>
      {/* меню — сразу под заголовком; переключатели схемы и периода — внутри блоков Сводки и Заказов */}
      {tab !== 'set' && <div role="tablist" className="flex gap-0.5 sm:gap-1 border-b border-slate-200 overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0">
        {([['sum', 'Сводка'], ['sku', 'Артикулы'], ['orders', 'Заказы'], ['card', 'Карточка артикула']] as [Tab, string][]).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k || (k === 'sum' && tab === 'sum2')} onClick={() => set({ tab: k, sku: k === 'card' ? sku ?? products[0]?.sku ?? null : sku })}
            className={clsx('px-3 sm:px-4 h-10 text-sm -mb-px border-b-2 whitespace-nowrap transition-colors', tab === k || (k === 'sum' && tab === 'sum2') ? 'border-brand-600 text-slate-900 font-semibold' : 'border-transparent text-slate-500 hover:text-slate-800')}>
            {k === 'card' ? <>Карточка<span className="hidden sm:inline"> артикула</span></> : l}</button>
        ))}
      </div>}

      {/* Артикулы и Карточка — общие переключатели; Сводка и Заказы держат их внутри своего блока */}
      {(tab === 'sku' || tab === 'card') && <div className="flex flex-wrap items-center gap-3">
        {tab === 'sku' && <Seg value={scheme} options={[['all', 'FBO + FBS'], ['FBO', 'FBO'], ['FBS', 'FBS']]} onChange={(v) => set({ scheme: v === 'all' ? null : v })} label="Схема" />}
        {tab === 'card' && <>
          <span title="По заказам — сразу: заказы × выкуп. По начислениям — факт Ozon по дате начисления, приходит с задержкой."><Seg value={basis} options={[['orders', 'По заказам'], ['accr', 'По начислениям']]} onChange={(v) => set({ basis: v === 'orders' ? null : v })} label="База" /></span>
          <PeriodPicker from={from} to={to} onChange={(f, t) => set({ from: f, to: t })} />
        </>}
      </div>}

      {tab === 'sum' && <Summary api={api} from={from} to={to} basis={basis} scheme={scheme} onPeriod={(f, t) => set({ from: f, to: t })} onScheme={(v) => set({ scheme: v === 'all' ? null : v })} onBasis={(v) => set({ basis: v === 'orders' ? null : v })} />}
      {tab === 'sum2' && <>
        <p className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-4 py-2.5">Тестовая страница: Сводка с выбором артикула. Данные настоящие; обычная Сводка не изменилась.</p>
        <Summary api={api} from={from} to={to} basis={basis} scheme={scheme} onPeriod={(f, t) => set({ from: f, to: t })} onScheme={(v) => set({ scheme: v === 'all' ? null : v })} onBasis={(v) => set({ basis: v === 'orders' ? null : v })}
          sku={p.get('ssku')} products={products} onSku={(s) => set({ ssku: s })} onOpenCard={(s) => set({ tab: 'card', sku: s })} />
      </>}
      {tab === 'orders' && <Orders api={api} from={from} to={to} scheme={scheme} onPeriod={(f, t) => set({ from: f, to: t })} onScheme={(v) => set({ scheme: v === 'all' ? null : v })} />}
      {tab === 'sku' && <SkuTable api={api} scheme={scheme} onOpen={(s) => set({ tab: 'card', sku: s })} />}
      {tab === 'card' && (sku ?? products[0]?.sku) && <Card api={api} sku={(sku ?? products[0]?.sku)!} from={from} to={to} basis={basis} products={products} onBack={() => set({ tab: 'sku' })} onSelect={(s: string) => set({ sku: s })} />}
      {tab === 'set' && <Settings api={api} />}
    </div>
    </PremiumContext.Provider>
  );
}
