// Подключение модуля «Аналитика» к порталу Helmitex: откуда брать товары, воронку, рекламу и куда писать журнал.
// В другом проекте пишется такой же адаптер под его данные (см. backend/src/modules/analytics/README.md).
import prisma from './prisma/client';
import { createAnalytics, AnalyticsHost, FunnelDay } from './modules/analytics';
import { ozon, ozonGet } from './services/ozon';
import { perf, perfConfigured, perfReport } from './services/perf';
import { campaignMeta, ensureDataBg } from './services/ads';
import { getCharts } from './services/adsCharts';
import type { AuthRequest } from './middleware/auth';

const dt = (s: string) => new Date(s + 'T00:00:00Z');
const ymd = (d: Date) => d.toISOString().slice(0, 10);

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
  prisma,
  seller: (path, body) => ozon(path, body),
  sellerGet: (path) => ozonGet(path),
  perfReport: perfConfigured() ? (path, body) => perfReport(path, body) : undefined,

  async products() {
    const specs = await prisma.productSpec.findMany({ where: { ozonSku: { not: null }, item: { archived: false } }, include: { item: true } });
    return specs.map((s) => ({ sku: s.ozonSku!, offerId: s.ozonOfferId, name: s.item.name }));
  },

  // Воронка — из таблиц «Аналитики рекламы» (Seller analytics + Performance), которые портал уже синхронизирует
  async funnel(skus, from, to) {
    const [days, cams] = await Promise.all([
      prisma.adDaySku.findMany({ where: { sku: { in: skus }, date: { gte: dt(from), lte: dt(to) } } }),
      prisma.adDayCampaign.groupBy({ by: ['sku', 'date'], where: { sku: { in: skus }, date: { gte: dt(from), lte: dt(to) } }, _sum: { views: true, clicks: true, toCart: true, orders: true, ordersMoney: true, spend: true } }),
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
  ensureFunnel: (from, to) => ensureDataBg(from, to),

  async charts(sku, from, to) {
    const c = await getCharts(sku, from, to);
    return { series: c.series.map((x: any) => ({ date: x.date, local: x.local ?? null })), clusters: c.clusters, shippedFrom: c.shippedFrom };
  },

  async campaigns(from, to, skus) {
    const [rows, meta] = await Promise.all([
      prisma.adDayCampaign.groupBy({ by: ['campaignId'], where: { sku: { in: skus }, date: { gte: dt(from), lte: dt(to) } }, _sum: { views: true, clicks: true, toCart: true, orders: true, ordersMoney: true, spend: true } }),
      campaignMeta().catch(() => null),
    ]);
    return rows.map((r) => {
      const c = meta?.cpcAll.find((x) => x.id === r.campaignId);
      return { id: r.campaignId, title: c?.title ?? `Кампания ${r.campaignId}`, state: c?.state ?? null, views: r._sum.views ?? 0, clicks: r._sum.clicks ?? 0, carts: r._sum.toCart ?? 0, orders: r._sum.orders ?? 0, ordersMoney: r._sum.ordersMoney ?? 0, spend: r._sum.spend ?? 0 };
    }).filter((x) => x.spend > 0 || x.clicks > 0).sort((a, b) => b.spend - a.spend);
  },
  allSkuCpoCampaigns,
  async log(sku, kind, text, actor) {
    await prisma.adJournal.create({ data: { sku, kind, text, at: new Date(), source: 'MANUAL', userEmail: actor.email } });
  },
  async journal(sku, from, to) {
    const rows = await prisma.adJournal.findMany({ where: { OR: [{ sku }, { sku: null }], at: { gte: dt(from), lte: new Date(dt(to).getTime() + 2 * 86_400_000) } }, orderBy: { at: 'desc' } });
    return rows.map((r) => ({ at: r.at.toISOString(), text: r.text }));
  },
  async actor(req) {
    const id = (req as AuthRequest).user?.id;
    const u = id ? await prisma.user.findUnique({ where: { id }, select: { email: true } }) : null;
    return { email: u?.email ?? null };
  },
};

export const analytics = createAnalytics(host);
