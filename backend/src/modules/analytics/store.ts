// Настройки модуля и себестоимость (таблицы UeSetting, UeCost)
import type { AnalyticsHost } from './types';
import { DEFAULT_MARGIN, DEFAULT_TAX, MarginCfg, TaxPeriod } from './economics';

export type FeeCat = 'acq' | 'fees' | 'subscription' | 'shop' | 'ads' | 'ignore';
export interface FeeType { label: string; cat: FeeCat }
export interface SkuPlan { adsPlan?: number; target?: number }
export interface Defaults { adsPlan: number; elasticity: number; window: number }

// Типы начислений Ozon не расшифрованы в API — категории по наблюдениям, меняются в настройках
export const DEFAULT_FEE_TYPES: Record<string, FeeType> = {
  'item:74': { label: 'Эквайринг (тип 74)', cat: 'acq' },
  'shop:127': { label: 'Premium Plus (тип 127)', cat: 'subscription' },
  'shop:52': { label: 'Подписка (тип 52)', cat: 'subscription' },
  'shop:41': { label: 'Реклама: оплата за клики', cat: 'ads' },
  'shop:54': { label: 'Реклама: оплата за заказ', cat: 'ads' },
};
export const DEFAULT_DEFAULTS: Defaults = { adsPlan: 0.15, elasticity: -1.5, window: 14 };

export interface Settings { tax: TaxPeriod[]; margin: MarginCfg; feeTypes: Record<string, FeeType>; skus: Record<string, SkuPlan>; defaults: Defaults }

export function createStore(host: AnalyticsHost) {
  const db = host.prisma;
  async function get<T>(key: string, fallback: T): Promise<T> {
    const r = await db.ueSetting.findUnique({ where: { key } });
    return r ? (r.value as T) : fallback;
  }
  async function set(key: string, value: unknown) {
    await db.ueSetting.upsert({ where: { key }, create: { key, value: value as any }, update: { value: value as any } });
  }
  async function settings(): Promise<Settings> {
    const [tax, margin, feeTypes, skus, defaults] = await Promise.all([
      get('tax', DEFAULT_TAX), get('margin', DEFAULT_MARGIN), get('feeTypes', {} as Record<string, FeeType>), get('skus', {} as Record<string, SkuPlan>), get('defaults', DEFAULT_DEFAULTS),
    ]);
    return { tax: tax.length ? tax : DEFAULT_TAX, margin: { ...DEFAULT_MARGIN, ...margin }, feeTypes: { ...DEFAULT_FEE_TYPES, ...feeTypes }, skus, defaults: { ...DEFAULT_DEFAULTS, ...defaults } };
  }
  const feeType = (s: Settings, key: string): FeeType => s.feeTypes[key] ?? { label: `${key.startsWith('shop') ? 'Расход магазина' : 'Сбор по товару'} (тип ${key.split(':')[1]})`, cat: key.startsWith('shop') ? 'shop' : 'fees' };

  // Себестоимость: все записи, по дате — действовавшая на дату
  async function costs() {
    const rows = await db.ueCost.findMany({ orderBy: [{ sku: 'asc' }, { from: 'asc' }] });
    const by = new Map<string, { from: string; cost: number }[]>();
    for (const r of rows) { const a = by.get(r.sku) ?? []; a.push({ from: r.from.toISOString().slice(0, 10), cost: r.cost }); by.set(r.sku, a); }
    return {
      history: by,
      at(sku: string, date: string): number | null {
        const a = by.get(sku); if (!a?.length) return null;
        let c: number | null = null;
        for (const x of a) if (x.from <= date) c = x.cost;
        return c ?? a[0].cost; // до первой записи — первая известная
      },
    };
  }
  async function setCost(sku: string, from: string, cost: number, email: string | null) {
    const d = new Date(from + 'T00:00:00Z');
    await db.ueCost.deleteMany({ where: { sku, from: d } });
    await db.ueCost.create({ data: { sku, from: d, cost, userEmail: email } });
  }
  async function deleteCost(sku: string, from: string) {
    await db.ueCost.deleteMany({ where: { sku, from: new Date(from + 'T00:00:00Z') } });
  }
  return { get, set, settings, feeType, costs, setCost, deleteCost };
}
export type Store = ReturnType<typeof createStore>;
