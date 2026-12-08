// Товары, цены, акции Ozon — то, что видно и меняется в карточке артикула. Всё через Seller API хозяина.
import type { Actor, AnalyticsHost } from './types';

export class AnalyticsError extends Error {}
const num = (v: any) => (v == null || v === '' ? 0 : Number(v) || 0);
/** v2-методы акций отдают цены как { amount: "629", currency: "RUB" } */
const money = (v: any) => num(v && typeof v === 'object' ? v.amount : v);

// Кэш с временем жизни: отдаём сохранённое, свежее — по истечении или по запросу
function cached<T>(ttl: number, fn: () => Promise<T>) {
  let v: { at: number; data: T } | null = null; let p: Promise<T> | null = null;
  return {
    async get(fresh = false): Promise<T> {
      if (!fresh && v && Date.now() - v.at < ttl) return v.data;
      if (!p) p = fn().then((d) => { v = { at: Date.now(), data: d }; return d; }).finally(() => { p = null; });
      try { return await p; } catch (e) { if (v && !fresh) return v.data; throw e; }
    },
    reset() { v = null; },
  };
}

export interface Product { sku: string; offerId: string | null; name: string; image: string | null; productId: number | null }
export interface PriceInfo {
  productId: number; offerId: string; price: number; oldPrice: number; minPrice: number; sellerPrice: number; netPrice: number; vat: number;
  autoAction: boolean; autoAdd: boolean; acquiring: number;
  commFbo: number; commFbs: number; lastMile: number; flowMin: number; flowMax: number; returnFlow: number;
  fbsLastMile: number; fbsFlowMin: number; fbsFlowMax: number; fbsFirstMile: number; // тарифы FBS: последняя миля, магистраль мин/макс, первая миля (среднее)
  index: { color: string | null; ozonMin: number | null; extMin: number | null; selfMin: number | null };
  ozonPromo: string[]; // акции и программы за счёт Ozon
}
export interface ActionRow { id: number; title: string; type: string; dateEnd: string; on: boolean; price: number | null; max: number | null }

const INDEX_COLOR: Record<string, string> = { GREEN: 'Выгодная', YELLOW: 'Умеренная', RED: 'Невыгодная', WITHOUT_INDEX: 'Без индекса', SUPER: 'Супервыгодная' };

export function createCatalog(host: AnalyticsHost) {
  const products = cached<Product[]>(30 * 60_000, async () => {
    const refs = await host.products();
    const out = new Map<string, Product>(refs.map((r) => [r.sku, { ...r, image: null, productId: null }]));
    const skus = refs.map((r) => Number(r.sku)).filter(Boolean);
    for (let i = 0; i < skus.length; i += 100) {
      const r = await host.seller<any>('/v3/product/info/list', { sku: skus.slice(i, i + 100) }).catch(() => null);
      for (const it of r?.items ?? []) {
        const keys = [String(it.sku ?? ''), ...(it.sources ?? []).map((s: any) => String(s.sku))];
        for (const k of keys) {
          const p = out.get(k); if (!p) continue;
          p.offerId = p.offerId ?? it.offer_id; p.productId = Number(it.id) || null;
          p.image = (Array.isArray(it.primary_image) ? it.primary_image[0] : it.primary_image) || (it.images ?? [])[0] || null;
        }
      }
    }
    return [...out.values()];
  });

  const prices = cached<Map<string, PriceInfo>>(5 * 60_000, async () => {
    const offers = (await products.get()).map((p) => p.offerId).filter(Boolean) as string[];
    const by = new Map<string, PriceInfo>();
    for (let i = 0; i < offers.length; i += 1000) {
      const r = await host.seller<any>('/v5/product/info/prices', { filter: { offer_id: offers.slice(i, i + 1000), visibility: 'ALL' }, limit: 1000 });
      for (const it of r.items ?? []) {
        const p = it.price ?? {}, c = it.commissions ?? {}, ix = it.price_indexes ?? {};
        by.set(it.offer_id, {
          productId: Number(it.product_id), offerId: it.offer_id, price: num(p.price), oldPrice: num(p.old_price), minPrice: num(p.min_price),
          sellerPrice: num(p.marketing_seller_price) || num(p.price), netPrice: num(p.net_price), vat: num(p.vat),
          autoAction: !!p.auto_action_enabled, autoAdd: !!p.auto_add_to_ozon_actions_list_enabled, acquiring: num(it.acquiring),
          commFbo: num(c.sales_percent_fbo) / 100, commFbs: num(c.sales_percent_fbs) / 100, lastMile: num(c.fbo_deliv_to_customer_amount),
          flowMin: num(c.fbo_direct_flow_trans_min_amount), flowMax: num(c.fbo_direct_flow_trans_max_amount), returnFlow: num(c.fbo_return_flow_amount),
          fbsLastMile: num(c.fbs_deliv_to_customer_amount), fbsFlowMin: num(c.fbs_direct_flow_trans_min_amount), fbsFlowMax: num(c.fbs_direct_flow_trans_max_amount),
          fbsFirstMile: (num(c.fbs_first_mile_min_amount) + num(c.fbs_first_mile_max_amount)) / 2,
          index: {
            color: INDEX_COLOR[ix.color_index] ?? null,
            ozonMin: num(ix.ozon_index_data?.min_price) || null, extMin: num(ix.external_index_data?.min_price) || null, selfMin: num(ix.self_marketplaces_index_data?.min_price) || null,
          },
          ozonPromo: [...new Set<string>((it.marketing_actions?.actions ?? []).map((a: any) => String(a.title)))],
        });
      }
    }
    return by;
  });

  // Литраж по габаритам товара в Ozon (offer_id → л) — для кросс-докинга; ручная правка — в настройках (volumes)
  const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4 };
  const volumes = cached<Map<string, number>>(6 * 3600_000, async () => {
    const offers = (await products.get()).map((p) => p.offerId).filter(Boolean) as string[];
    const by = new Map<string, number>();
    for (let i = 0; i < offers.length; i += 1000) {
      let lastId = '';
      for (let k = 0; k < 20; k++) {
        const r = await host.seller<any>('/v4/product/info/attributes', { filter: { offer_id: offers.slice(i, i + 1000), visibility: 'ALL' }, limit: 1000, ...(lastId ? { last_id: lastId } : {}) });
        for (const it of r.result ?? []) {
          const f = UNIT_MM[String(it.dimension_unit ?? 'mm')] ?? 1;
          const l = (num(it.height) * f) * (num(it.width) * f) * (num(it.depth) * f) / 1e6;
          if (l > 0) by.set(String(it.offer_id), Math.round(l * 100) / 100);
        }
        if ((r.result ?? []).length < 1000 || !r.last_id) break;
        lastId = String(r.last_id);
      }
    }
    return by;
  });

  // Акции продавца: участие и кандидаты по каждому товару
  const actions = cached<{ id: number; title: string; type: string; dateEnd: string; on: Map<number, { price: number; max: number; base: number }>; cand: Map<number, { max: number }> }[]>(10 * 60_000, async () => {
    const r = await host.sellerGet<any>('/v1/actions');
    const out = [];
    for (const a of r.result ?? []) {
      const on = new Map<number, { price: number; max: number; base: number }>(); const cand = new Map<number, { max: number }>();
      const page = async (path: string, f: (x: any) => void) => {
        let lastId = '';
        for (let i = 0; i < 20; i++) {
          const p = await host.seller<any>(path, { action_id: Number(a.id), limit: 100, ...(lastId ? { last_id: lastId } : {}) });
          const items = p.products ?? [];
          items.forEach(f);
          if (items.length < 100 || !p.last_id) break;
          lastId = String(p.last_id);
        }
      };
      if (a.participating_products_count > 0 || a.is_participating) await page('/v2/actions/products', (x) => on.set(Number(x.id), { price: money(x.action_price), max: money(x.max_action_price), base: money(x.price) }));
      if (a.potential_products_count > 0) await page('/v2/actions/candidates', (x) => cand.set(Number(x.id), { max: money(x.max_action_price) }));
      out.push({ id: Number(a.id), title: String(a.title), type: String(a.action_type), dateEnd: String(a.date_end ?? ''), on, cand });
    }
    return out;
  });

  async function product(sku: string) {
    const p = (await products.get()).find((x) => x.sku === sku);
    if (!p) throw new AnalyticsError(`Товар ${sku} не найден`);
    return p;
  }
  async function priceOf(sku: string, fresh = false) {
    const p = await product(sku);
    return p.offerId ? (await prices.get(fresh)).get(p.offerId) ?? null : null;
  }
  async function actionsOf(sku: string): Promise<ActionRow[]> {
    const pr = await priceOf(sku); if (!pr) return [];
    return (await actions.get()).filter((a) => a.on.has(pr.productId) || a.cand.has(pr.productId)).map((a) => {
      const on = a.on.get(pr.productId), c = a.cand.get(pr.productId);
      return { id: a.id, title: a.title, type: a.type, dateEnd: a.dateEnd, on: !!on, price: on?.price ?? null, max: on?.max ?? c?.max ?? null };
    });
  }

  async function log(sku: string, kind: string, text: string, actor: Actor) { await host.log?.(sku, kind, text, actor).catch(() => {}); }

  /** Цена, зачёркнутая, ограничение, себестоимость в Ozon, НДС, автоакции — одним запросом */
  async function updatePrice(sku: string, d: { price?: number; oldPrice?: number; minPrice?: number; netPrice?: number; vat?: number; autoAction?: boolean; autoAdd?: boolean }, actor: Actor) {
    const p = await product(sku);
    if (!p.offerId) throw new AnalyticsError('У товара нет артикула Ozon');
    const before = await priceOf(sku, true); // свежая цена из Ozon
    const item: Record<string, string> = { offer_id: p.offerId, currency_code: 'RUB' };
    // Ozon проверяет ограничение и зачёркнутую относительно цены В ЗАПРОСЕ: без price сравнивает с нулём и отказывает
    const price = d.price ?? before?.price;
    if (price) item.price = String(price);
    if (d.oldPrice != null) item.old_price = String(d.oldPrice);
    if (d.minPrice != null) item.min_price = String(d.minPrice);
    if (d.netPrice != null) item.net_price = String(d.netPrice);
    if (d.vat != null) item.vat = String(d.vat);
    if (d.autoAction != null) item.auto_action_enabled = d.autoAction ? 'ENABLED' : 'DISABLED';
    if (d.autoAdd != null) item.auto_add_to_ozon_actions_list_enabled = d.autoAdd ? 'ENABLED' : 'DISABLED';
    if (Object.keys(item).length <= 3 && d.price == null) return; // кроме offer_id, валюты и текущей цены — ничего
    const r = await host.seller<any>('/v1/product/import/prices', { prices: [item] });
    const res = r.result?.[0];
    if (!res?.updated) throw new AnalyticsError(`Ozon не принял изменения: ${(res?.errors ?? []).map((e: any) => e.message).join('; ') || 'без причины'}`);
    const ch = (l: string, a: number | undefined, b: number | undefined) => (b != null ? `${l} ${a ?? '?'} → ${b}` : null);
    const text = [ch('цена', before?.price, d.price), ch('зачёркнутая', before?.oldPrice, d.oldPrice), ch('ограничение для акций', before?.minPrice, d.minPrice),
      ch('себестоимость в Ozon', before?.netPrice, d.netPrice), d.vat != null ? `НДС ${d.vat * 100}%` : null,
      d.autoAction != null ? `автоприменение акций ${d.autoAction ? 'вкл' : 'выкл'}` : null, d.autoAdd != null ? `автодобавление в акции ${d.autoAdd ? 'вкл' : 'выкл'}` : null].filter(Boolean).join(', ');
    await log(sku, 'PRICE', `Аналитика: ${text}`, actor);
    prices.reset();
  }
  const reasonOf = (x: any) => String(x?.reason ?? x?.message ?? x?.code ?? JSON.stringify(x));
  async function setAction(sku: string, actionId: number, on: boolean, price: number | null, actor: Actor) {
    const pr = await priceOf(sku); if (!pr) throw new AnalyticsError('Нет цены товара в Ozon');
    const act = (await actions.get()).find((a) => a.id === actionId);
    if (on) {
      if (!price) throw new AnalyticsError('Укажите цену в акции');
      const r = await host.seller<any>('/v1/actions/products/update', { action_id: actionId, products: [{ product_id: pr.productId, action_price: { amount: String(price), currency: 'RUB' } }] });
      const rej = r.rejected ?? [];
      if (rej.length) throw new AnalyticsError(`Ozon отклонил: ${rej.map(reasonOf).join('; ')}`);
      if ((r.deactivated_product_ids ?? []).map(Number).includes(pr.productId)) throw new AnalyticsError(`Ozon вывел товар из акции: ${(r.warnings ?? []).map(reasonOf).join('; ') || 'цена выше лимита акции'}`);
      await log(sku, 'ACTION_PRICE', `Аналитика: акция «${act?.title ?? actionId}» — цена ${price} ₽`, actor);
    } else if (/BOOSTING/i.test(act?.type ?? '')) {
      // «Эластичный»/«Максимальный бустинг»: по документации Ozon выводятся ценой в акции ≥ лимита акции
      const cur = act?.on.get(pr.productId);
      const limit = Math.max(cur?.max ?? 0, cur?.base ?? 0, pr.price ?? 0);
      if (!limit) throw new AnalyticsError('Не удалось определить лимит акции');
      const r = await host.seller<any>('/v1/actions/products/update', { action_id: actionId, products: [{ product_id: pr.productId, action_price: { amount: String(Math.ceil(limit)), currency: 'RUB' } }] });
      const rej = r.rejected ?? [];
      if (rej.length) throw new AnalyticsError(`Ozon не вывел из акции: ${rej.map(reasonOf).join('; ')}`);
      await log(sku, 'PROMO', `Аналитика: товар выведен из акции «${act?.title ?? actionId}»`, actor);
    } else {
      const r = await host.seller<any>('/v2/actions/products/deactivate', { action_id: actionId, product_ids: [String(pr.productId)] });
      if (!(r.product_ids ?? []).map(Number).includes(pr.productId)) throw new AnalyticsError('Ozon не вывел товар из акции');
      await log(sku, 'PROMO', `Аналитика: товар выведен из акции «${act?.title ?? actionId}»`, actor);
    }
    actions.reset(); prices.reset();
  }
  return { products, prices, volumes, actions, product, priceOf, actionsOf, updatePrice, setAction };
}
export type Catalog = ReturnType<typeof createCatalog>;
