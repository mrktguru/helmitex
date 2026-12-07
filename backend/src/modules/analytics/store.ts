// Настройки модуля и себестоимость (таблицы UeSetting, UeCost)
import type { AnalyticsHost } from './types';
import { DEFAULT_MARGIN, DEFAULT_TAX, MarginCfg, TaxPeriod } from './economics';
import { DEFAULT_XDOCK, XdockCfg } from './crossdock';

export type FeeCat = 'acq' | 'fees' | 'subscription' | 'shop' | 'ads' | 'ignore';
export interface FeeType { label: string; cat: FeeCat }
export interface SkuPlan { adsPlan?: number; target?: number }
export interface Defaults { adsPlan: number; elasticity: number; window: number }

// Названия типов начислений — из справочника Ozon POST /v1/finance/accrual/types (id, name, description).
// Категория по коду типа; ручные правки в настройках (feeTypes) главнее.
const CAT_BY_CODE: Record<string, FeeCat> = {
  Acquiring: 'acq',
  PremiumSubscription: 'subscription', AnalyticsPlus: 'subscription',
  PayPerClick: 'ads', Promotion: 'ads', // реклама по SKU уже взята из Performance API
};
export const DEFAULT_FEE_TYPES: Record<string, FeeType> = {};
export const DEFAULT_DEFAULTS: Defaults = { adsPlan: 0.15, elasticity: -1.5, window: 14 };

export interface Settings { tax: TaxPeriod[]; margin: MarginCfg; feeTypes: Record<string, FeeType>; skus: Record<string, SkuPlan>; defaults: Defaults; xdock: XdockCfg; volumes: Record<string, number> }

export function createStore(host: AnalyticsHost) {
  const db = host.prisma;
  // справочник типов начислений Ozon — раз в сутки
  let dict: { at: number; byId: Map<string, { code: string; name: string }> } | null = null;
  async function loadDict() {
    if (dict && Date.now() - dict.at < 86_400_000) return;
    try {
      const r = await host.seller<any>('/v1/finance/accrual/types', {});
      dict = { at: Date.now(), byId: new Map((r.accrual_types ?? []).map((t: any) => [String(t.id), { code: String(t.name), name: String(t.description || t.name) }])) };
    } catch (e) { console.warn('[analytics] accrual types', (e as Error).message); if (!dict) dict = { at: Date.now() - 86_000_000, byId: new Map() }; }
  }
  async function get<T>(key: string, fallback: T): Promise<T> {
    const r = await db.ueSetting.findUnique({ where: { key } });
    return r ? (r.value as T) : fallback;
  }
  async function set(key: string, value: unknown) {
    await db.ueSetting.upsert({ where: { key }, create: { key, value: value as any }, update: { value: value as any } });
  }
  async function settings(): Promise<Settings> {
    await loadDict();
    const [tax, margin, feeTypes, skus, defaults, xdock, volumes] = await Promise.all([
      get('tax', DEFAULT_TAX), get('margin', DEFAULT_MARGIN), get('feeTypes', {} as Record<string, FeeType>), get('skus', {} as Record<string, SkuPlan>), get('defaults', DEFAULT_DEFAULTS),
      get('xdock', DEFAULT_XDOCK), get('volumes', {} as Record<string, number>), // volumes — литраж товара, ручная правка (л)
    ]);
    return { tax: tax.length ? tax : DEFAULT_TAX, margin: { ...DEFAULT_MARGIN, ...margin }, feeTypes: { ...DEFAULT_FEE_TYPES, ...feeTypes }, skus, defaults: { ...DEFAULT_DEFAULTS, ...defaults }, xdock: { ...DEFAULT_XDOCK, ...xdock }, volumes };
  }
  const feeType = (s: Settings, key: string): FeeType & { code?: string } => {
    const id = key.split(':')[1]; const d = dict?.byId.get(id);
    const auto: FeeType = {
      label: d ? `${d.name} (тип ${id})` : `${key.startsWith('shop') ? 'Расход магазина' : 'Сбор по товару'} (тип ${id})`,
      cat: (d && CAT_BY_CODE[d.code]) ?? (key.startsWith('shop') ? 'shop' : 'fees'),
    };
    const own = s.feeTypes[key];
    return { ...auto, ...(own ?? {}), code: d?.code };
  };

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
