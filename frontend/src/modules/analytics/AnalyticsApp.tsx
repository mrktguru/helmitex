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
import { Seg, addDays, btnS, todayMsk } from './ui';
import { PremiumContext } from './premium';

type Tab = 'sum' | 'sku' | 'orders' | 'card' | 'set';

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
  const [products, setProducts] = useState<{ sku: string; name: string }[]>([]);
  useEffect(() => { api.status().then(setStatus).catch(() => {}); api.settings().then((s: any) => setProducts(s.products)).catch(() => {}); }, []);
  // без Premium Plus часть воронки Ozon не отдаёт — эти показатели размываются (premium.tsx)
  const premium = status?.premium !== false;
  const syncing = status && Object.values(status.sync as Record<string, any>).some((x) => x.running);

  return (
    <PremiumContext.Provider value={premium}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">{tab === 'set' ? 'Настройки аналитики' : title}</h1>
          <p className="text-sm text-slate-500 mt-1">Юнит-экономика Ozon по живым данным: начисления, заказы, реклама, себестоимость и налоги.{syncing ? ' Догружаю данные Ozon…' : ''}{status && !status.perf ? ' Нет Performance API — «оплата за заказ» по товарам не загружается.' : ''}</p>
        </div>
        {tab === 'set'
          ? <button className={btnS} onClick={() => set({ tab: p.get('back') ?? 'sum', back: null })}>← К отчётам</button>
          : <button className={btnS} onClick={() => set({ tab: 'set', back: tab })}>⚙ Настройки</button>}
      </div>

      {tab !== 'set' && <>
        {tab !== 'orders' && <div className="flex flex-wrap items-center gap-3">
          <Seg value={scheme} options={[['all', 'FBO + FBS'], ['FBO', 'FBO'], ['FBS', 'FBS']]} onChange={(v) => set({ scheme: v === 'all' ? null : v })} label="Схема" />
          {tab !== 'sku' && <span title="По заказам — сразу: заказы × выкуп. По начислениям — факт Ozon по дате начисления, приходит с задержкой."><Seg value={basis} options={[['orders', 'По заказам'], ['accr', 'По начислениям']]} onChange={(v) => set({ basis: v === 'orders' ? null : v })} label="База" /></span>}
          {tab !== 'sku' && <>
            <label className="flex items-center gap-1.5 text-sm text-slate-600">с<input type="date" value={from} max={to} onChange={(e) => e.target.value && set({ from: e.target.value })} className="border border-slate-300 rounded-lg h-9 px-2 text-sm bg-white" /></label>
            <label className="flex items-center gap-1.5 text-sm text-slate-600">по<input type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && set({ to: e.target.value })} className="border border-slate-300 rounded-lg h-9 px-2 text-sm bg-white" /></label>
          </>}
        </div>}
        <div role="tablist" className="flex gap-1 border-b border-slate-200 overflow-x-auto">
          {([['sum', 'Сводка'], ['sku', 'Артикулы'], ['orders', 'Заказы'], ['card', 'Карточка артикула']] as [Tab, string][]).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => set({ tab: k, sku: k === 'card' ? sku ?? products[0]?.sku ?? null : sku })}
              className={clsx('px-4 h-10 text-sm -mb-px border-b-2 whitespace-nowrap transition-colors', tab === k ? 'border-brand-600 text-slate-900 font-semibold' : 'border-transparent text-slate-500 hover:text-slate-800')}>{l}</button>
          ))}
        </div>
      </>}

      {tab === 'sum' && <Summary api={api} from={from} to={to} basis={basis} scheme={scheme} />}
      {tab === 'orders' && <Orders api={api} from={from} to={to} scheme={scheme} onPeriod={(f, t) => set({ from: f, to: t })} onScheme={(v) => set({ scheme: v === 'all' ? null : v })} />}
      {tab === 'sku' && <SkuTable api={api} scheme={scheme} onOpen={(s) => set({ tab: 'card', sku: s })} />}
      {tab === 'card' && (sku ?? products[0]?.sku) && <Card api={api} sku={(sku ?? products[0]?.sku)!} from={from} to={to} basis={basis} products={products} onBack={() => set({ tab: 'sku' })} onSelect={(s: string) => set({ sku: s })} />}
      {tab === 'set' && <Settings api={api} />}
    </div>
    </PremiumContext.Provider>
  );
}
