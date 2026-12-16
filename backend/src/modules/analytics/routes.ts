// HTTP API модуля. Авторизацию подключает хозяин (router монтируется за его middleware).
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { AnalyticsHost } from './types';
import type { Store } from './store';
import type { Sync } from './sync';
import type { Catalog } from './catalog';
import { AnalyticsError } from './catalog';
import type { Basis, Scheme, Service } from './service';
import { addDays, todayMsk } from './sync';
import { XDOCK_ZONES } from './crossdock';
import { XDOCK_TARIFFS_DATE } from './xdockTariffs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const h = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try { await fn(req, res); } catch (e) {
    if (e instanceof AnalyticsError) res.status(400).json({ error: e.message });
    else if (e instanceof z.ZodError) res.status(400).json({ error: e.flatten() });
    else next(e);
  }
};
function period(q: any, defDays = 28) {
  const max = todayMsk();
  let to = typeof q.to === 'string' && ISO.test(q.to) ? q.to : max; if (to > max) to = max;
  let from = typeof q.from === 'string' && ISO.test(q.from) ? q.from : addDays(to, -(defDays - 1)); if (from > to) from = to;
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 120) throw new AnalyticsError('Период не длиннее 120 дней');
  return { from, to };
}
const basis = (q: any): Basis => (q.basis === 'accr' ? 'accr' : 'orders');
const scheme = (q: any): Scheme => (q.scheme === 'FBO' || q.scheme === 'FBS' ? q.scheme : 'all');

export function createRouter(host: AnalyticsHost, store: Store, sync: Sync, catalog: Catalog, svc: Service) {
  const r = Router();

  r.get('/status', h(async (_req, res) => { res.json({ sync: sync.status(), perf: !!host.perfReport, premium: host.premium ? await host.premium() : true, today: todayMsk() }); }));

  r.get('/summary', h(async (req, res) => {
    const p = period(req.query);
    const gran = req.query.gran === 'week' || req.query.gran === 'month' ? req.query.gran : 'day';
    // без month — итог за выбранный период (from–to)
    const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined;
    res.json(await svc.summary({ ...p, gran, basis: basis(req.query), scheme: scheme(req.query), month, win: [7, 14, 30].includes(Number(req.query.win)) ? Number(req.query.win) : undefined,
      sku: typeof req.query.sku === 'string' && /^\d{1,20}$/.test(req.query.sku) ? req.query.sku : undefined }));
  }));

  r.get('/skus', h(async (req, res) => {
    const w = Number(req.query.window);
    if (typeof req.query.from === 'string') { const p = period(req.query); res.json(await svc.skus({ window: 0, scheme: scheme(req.query), ...p })); return; }
    res.json(await svc.skus({ window: [7, 14, 30].includes(w) ? w : 7, scheme: scheme(req.query) }));
  }));

  // реклама за клики в заказах: win — окно ставки товара (7 / 14 / 30 дней), clicks=0 — клики не в заказах, а весь расход во «вне заказов»
  const adsOpt = (q: any) => ({ win: [7, 14, 30].includes(Number(q.win)) ? Number(q.win) : 14, clicks: q.clicks !== '0' });
  r.get('/card/:sku', h(async (req, res) => { res.json(await svc.card(req.params.sku, { ...period(req.query), basis: basis(req.query), win: adsOpt(req.query).win })); }));

  // Лента заказов: прибыль каждого отправления и расходы вне заказов; одно отправление — с разбивкой и хронологией
  r.get('/orders', h(async (req, res) => { const p = period(req.query, 30); res.json(await svc.orders({ ...p, ...adsOpt(req.query) })); }));
  r.get('/orders/:posting', h(async (req, res) => { const x = await svc.order(req.params.posting, adsOpt(req.query)); if (!x) { res.status(404).json({ error: 'Отправление не найдено' }); return; } res.json(x); }));

  // «Обновить»: цены в Ozon + себестоимость (и, по галочке, в Ozon) + плановые параметры
  const upd = z.object({
    price: z.number().positive().optional(), oldPrice: z.number().min(0).optional(), minPrice: z.number().min(0).optional(),
    vat: z.number().min(0).max(0.3).optional(), cost: z.number().min(0).optional(), costFrom: z.string().regex(ISO).optional(), costToOzon: z.boolean().optional(),
    adsPlan: z.number().min(0).max(1).optional(), target: z.number().min(-100).max(100).optional(),
    autoAction: z.boolean().optional(), autoAdd: z.boolean().optional(),
  });
  r.post('/card/:sku/update', h(async (req, res) => {
    const d = upd.parse(req.body); const sku = req.params.sku; const actor = await host.actor(req);
    if (d.cost != null) await store.setCost(sku, d.costFrom ?? todayMsk(), d.cost, actor.email);
    if (d.adsPlan != null || d.target != null) {
      const skus = await store.get<Record<string, any>>('skus', {});
      skus[sku] = { ...(skus[sku] ?? {}), ...(d.adsPlan != null ? { adsPlan: d.adsPlan } : {}), ...(d.target != null ? { target: d.target } : {}) };
      await store.set('skus', skus);
    }
    await catalog.updatePrice(sku, {
      price: d.price, oldPrice: d.oldPrice, minPrice: d.minPrice, vat: d.vat, autoAction: d.autoAction, autoAdd: d.autoAdd,
      netPrice: d.costToOzon && d.cost != null ? d.cost : undefined,
    }, actor);
    res.json({ ok: true });
  }));
  r.post('/card/:sku/action', h(async (req, res) => {
    const d = z.object({ actionId: z.number(), on: z.boolean(), price: z.number().positive().nullable().optional() }).parse(req.body);
    await catalog.setAction(req.params.sku, d.actionId, d.on, d.price ?? null, await host.actor(req));
    res.json({ ok: true });
  }));

  // Настройки
  r.get('/settings', h(async (_req, res) => {
    const [s, products, costs] = await Promise.all([store.settings(), catalog.products.get(), store.costs()]);
    // типы начислений, что встречались за 60 дней — чтобы назначить категории
    const seen = await host.prisma.ueAccrual.groupBy({ by: ['field'], where: { date: { gte: new Date(Date.now() - 60 * 86_400_000) }, OR: [{ field: { startsWith: 'item:' } }, { field: { startsWith: 'shop:' } }] }, _sum: { amount: true } });
    res.json({
      settings: s,
      products: products.map((p) => ({ sku: p.sku, name: p.name, offerId: p.offerId, image: p.image, costs: costs.history.get(p.sku) ?? [], plan: s.skus[p.sku] ?? {} })),
      xdockZones: XDOCK_ZONES, xdockTariffsDate: XDOCK_TARIFFS_DATE,
      feeTypes: seen.map((x) => ({ key: x.field, amount: Math.round(-(x._sum.amount ?? 0)), ...store.feeType(s, x.field) })).sort((a, b) => b.amount - a.amount),
    });
  }));
  const tax = z.array(z.object({ from: z.string().regex(ISO), mode: z.enum(['usn6', 'usn15', 'usnvat', 'osno']), rate: z.number().min(0).max(100), vat: z.number().min(0).max(30), profitTax: z.number().min(0).max(50) })).min(1);
  r.put('/settings', h(async (req, res) => {
    const d = z.object({
      tax: tax.optional(),
      margin: z.object({ mode: z.enum(['price', 'payout', 'roi']), afterTax: z.boolean(), target: z.number() }).optional(),
      feeTypes: z.record(z.object({ label: z.string(), cat: z.enum(['acq', 'fees', 'subscription', 'shop', 'ads', 'ignore']) })).optional(),
      defaults: z.object({ adsPlan: z.number().min(0).max(1), elasticity: z.number().min(-5).max(0), window: z.number().int().min(7).max(60) }).optional(),
      xdock: z.object({
        mode: z.enum(['auto', 'on', 'off']), pack: z.enum(['box', 'pallet']),
        zones: z.array(z.object({ zone: z.string().refine((x) => XDOCK_ZONES.includes(x), 'Нет такой зоны в тарифах'), share: z.number().min(0).max(100) })).max(20),
        placeFee: z.number().min(0).max(10000), pvzFee: z.number().min(0).max(10000), perPlace: z.number().min(1).max(10000),
      }).optional(),
    }).parse(req.body);
    for (const [k, v] of Object.entries(d)) if (v != null) await store.set(k, v);
    res.json({ ok: true });
  }));
  r.put('/plan/:sku', h(async (req, res) => {
    const d = z.object({ adsPlan: z.number().min(0).max(1).optional(), target: z.number().optional() }).parse(req.body);
    const skus = await store.get<Record<string, any>>('skus', {});
    skus[req.params.sku] = { ...(skus[req.params.sku] ?? {}), ...d };
    await store.set('skus', skus); res.json({ ok: true });
  }));
  // литраж товара (л) для кросс-докинга: null — вернуть габариты из Ozon
  r.put('/volume/:sku', h(async (req, res) => {
    const d = z.object({ liters: z.number().positive().max(10000).nullable() }).parse(req.body);
    const v = await store.get<Record<string, number>>('volumes', {});
    if (d.liters == null) delete v[req.params.sku]; else v[req.params.sku] = d.liters;
    await store.set('volumes', v); res.json({ ok: true });
  }));
  r.put('/cost/:sku', h(async (req, res) => {
    const d = z.object({ from: z.string().regex(ISO), cost: z.number().min(0), toOzon: z.boolean().optional() }).parse(req.body);
    const actor = await host.actor(req);
    await store.setCost(req.params.sku, d.from, d.cost, actor.email);
    if (d.toOzon) await catalog.updatePrice(req.params.sku, { netPrice: d.cost }, actor);
    res.json({ ok: true });
  }));
  r.delete('/cost/:sku/:from', h(async (req, res) => { await store.deleteCost(req.params.sku, req.params.from); res.json({ ok: true }); }));
  // Перезагрузить начисления и оплату за заказ за период (например, после смены правил Ozon)
  r.post('/resync', h(async (req, res) => {
    const p = period(req.body ?? {}, 30);
    await host.prisma.ueSyncDay.deleteMany({ where: { date: { gte: new Date(p.from + 'T00:00:00Z'), lte: new Date(p.to + 'T00:00:00Z') } } });
    sync.ensureBg(p.from, p.to); res.json({ ok: true });
  }));
  return r;
}
