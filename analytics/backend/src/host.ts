// Адаптер «хозяина» для модуля «Аналитика» в самостоятельном приложении:
// товары — из Ozon, воронка и реклама — из своих таблиц An*, журнал — AnJournal.
import prisma from './prisma';
import { perfConfigured } from './credentials';
import { perf, perfReport, seller, sellerGet } from './ozon';
import { campaigns, ensureFunnelBg, funnelState } from './funnel';
import { createAnalytics, type AnalyticsHost, type FunnelDay, type ProductRef } from './module';

const dt = (s: string) => new Date(s + 'T00:00:00Z');
const ymd = (d: Date) => d.toISOString().slice(0, 10);

// Товары магазина: все не архивные карточки (product_id → SKU Ozon), кэш 30 минут
let productsCache: { at: number; list: ProductRef[] } | null = null;
export function resetProducts() { productsCache = null; allSkuCpo = null; }
async function products(): Promise<ProductRef[]> {
  if (productsCache && Date.now() - productsCache.at < 30 * 60_000) return productsCache.list;
  const ids: number[] = [];
  let last = '';
  for (let i = 0; i < 100; i++) {
    const r = await seller<any>('/v3/product/list', { filter: { visibility: 'ALL' }, last_id: last, limit: 1000 });
    const items = r.result?.items ?? [];
    for (const it of items) if (!it.archived) ids.push(Number(it.product_id));
    last = r.result?.last_id ?? '';
    if (!last || items.length < 1000) break;
  }
  const out: ProductRef[] = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const r = await seller<any>('/v3/product/info/list', { product_id: ids.slice(i, i + 1000) });
    for (const it of r.items ?? []) {
      const sku = it.sku ?? (it.sources ?? []).find((s: any) => s.sku)?.sku;
      if (sku) out.push({ sku: String(sku), offerId: it.offer_id ?? null, name: String(it.name ?? it.offer_id ?? sku) });
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  productsCache = { at: Date.now(), list: out };
  return out;
}

// Кампании «Оплата за заказ: все товары» — для отдельной строки рекламы магазина (кэш на час)
let allSkuCpo: { at: number; list: { id: string; title: string }[] } | null = null;
async function allSkuCpoCampaigns(): Promise<{ id: string; title: string }[]> {
  if (!perfConfigured()) return [];
  if (allSkuCpo && Date.now() - allSkuCpo.at < 3600_000) return allSkuCpo.list;
  const list = (await perf<{ list: any[] }>('GET', '/api/client/campaign')).list ?? [];
  allSkuCpo = { at: Date.now(), list: list.filter((c) => c.advObjectType === 'ALL_SKU_PROMO').map((c) => ({ id: String(c.id), title: c.title || `Кампания ${c.id}` })) };
  return allSkuCpo.list;
}

const host: AnalyticsHost = {
  prisma: prisma as any,
  seller: (path, body) => seller(path, body),
  sellerGet: (path) => sellerGet(path),
  // ключи Performance могут появиться и пропасть на ходу — модуль проверяет host.perfReport при каждом обращении
  get perfReport() { return perfConfigured() ? <T = any>(path: string, body: unknown) => perfReport<T>(path, body) : undefined; },
  products,

  async funnel(skus, from, to) {
    const [days, cams] = await Promise.all([
      prisma.anDaySku.findMany({ where: { sku: { in: skus }, date: { gte: dt(from), lte: dt(to) } } }),
      prisma.anDayCampaign.groupBy({ by: ['sku', 'date'], where: { sku: { in: skus }, date: { gte: dt(from), lte: dt(to) } }, _sum: { views: true, clicks: true, toCart: true, orders: true, ordersMoney: true, spend: true } }),
    ]);
    const out = new Map<string, FunnelDay>();
    const get = (sku: string, date: string) => {
      const k = `${sku}|${date}`; let f = out.get(k);
      if (!f) { f = { date, sku, views: 0, searchViews: 0, pdpViews: 0, toCart: 0, orders: 0, revenue: 0, position: null, adViews: 0, adClicks: 0, adCarts: 0, adOrders: 0, spendClick: 0 }; out.set(k, f); }
      return f;
    };
    for (const d of days) Object.assign(get(d.sku, ymd(d.date)), { views: d.views, searchViews: d.searchViews, pdpViews: d.pdpViews, toCart: d.toCart, orders: d.orders, revenue: d.revenue, position: d.position });
    for (const c of cams) Object.assign(get(c.sku, ymd(c.date)), { adViews: c._sum.views ?? 0, adClicks: c._sum.clicks ?? 0, adCarts: c._sum.toCart ?? 0, adOrders: c._sum.orders ?? 0, spendClick: c._sum.spend ?? 0, adRevenue: c._sum.ordersMoney ?? 0 });
    return [...out.values()];
  },
  ensureFunnel: (from, to) => ensureFunnelBg(from, to),

  async campaigns(from, to, skus) {
    const [rows, meta] = await Promise.all([
      prisma.anDayCampaign.groupBy({ by: ['campaignId'], where: { sku: { in: skus }, date: { gte: dt(from), lte: dt(to) } }, _sum: { views: true, clicks: true, toCart: true, orders: true, ordersMoney: true, spend: true } }),
      campaigns().catch(() => []),
    ]);
    return rows.map((r) => {
      const c = meta.find((x) => x.id === r.campaignId);
      return { id: r.campaignId, title: c?.title ?? `Кампания ${r.campaignId}`, state: c?.state ?? null, views: r._sum.views ?? 0, clicks: r._sum.clicks ?? 0, carts: r._sum.toCart ?? 0, orders: r._sum.orders ?? 0, ordersMoney: r._sum.ordersMoney ?? 0, spend: r._sum.spend ?? 0 };
    }).filter((x) => x.spend > 0 || x.clicks > 0).sort((a, b) => b.spend - a.spend);
  },

  allSkuCpoCampaigns,
  async log(sku, kind, text, actor) {
    await prisma.anJournal.create({ data: { sku, kind, text, userEmail: actor.email } });
  },
  async journal(sku, from, to) {
    const rows = await prisma.anJournal.findMany({ where: { OR: [{ sku }, { sku: null }], at: { gte: dt(from), lte: new Date(dt(to).getTime() + 2 * 86_400_000) } }, orderBy: { at: 'desc' } });
    return rows.map((r) => ({ at: r.at.toISOString(), text: r.text }));
  },
  // без Premium Plus Ozon молча не отдаёт показы и корзины (funnel.ts) — модуль размоет эти показатели
  premium: () => !funnelState.limited,
  async actor(req) {
    return { email: (req as any).user?.login ?? null }; // в журнале и истории себестоимости — логин
  },
};

export const analytics = createAnalytics(host);
