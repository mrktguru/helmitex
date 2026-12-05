// Модуль «Аналитика» общается с проектом-хозяином только через этот интерфейс.
// Всё, что модуль собирает сам (начисления, оплата за заказ, цены, акции, настройки), — в его таблицах Ue*.
import type { PrismaClient } from '@prisma/client';

export interface Actor { email: string | null }

// Строка воронки за день по SKU: аналитика Ozon (Seller API) + реклама за клики (Performance API)
export interface FunnelDay {
  date: string; sku: string;
  views: number; searchViews: number; pdpViews: number; toCart: number;
  orders: number; revenue: number; // заказано, шт и ₽ (по цене продавца)
  position: number | null;
  adViews: number; adClicks: number; adCarts: number; adOrders: number;
  spendClick: number; // расход на клики, ₽
  adRevenue?: number; // выручка заказов, засчитанных рекламе за клики (статистика РК), ₽ — для справочного «ДРР по РК»
}

export interface ProductRef { sku: string; offerId: string | null; name: string }

// Графики хозяина (кластеры и отгрузки) — необязательно
export interface HostCharts {
  series: { date: string; local: number | null }[];
  clusters: { name: string; total: number; local: number; days: { own: number; other: number; stock: number | null; sup: number }[] }[];
  shippedFrom: { scheme: string; cluster: string; qty: number }[];
}

export interface AnalyticsHost {
  prisma: PrismaClient;
  /** Ozon Seller API: POST path с телом, ответ JSON */
  seller<T = any>(path: string, body: unknown): Promise<T>;
  /** Ozon Seller API: GET */
  sellerGet<T = any>(path: string): Promise<T>;
  /** Ozon Performance API: асинхронный отчёт (запрос → UUID → JSON). Нет — «оплата за заказ» по SKU не загружается */
  perfReport?<T = any>(path: string, body: unknown): Promise<T>;
  /** Товары магазина (SKU Ozon + артикул) */
  products(): Promise<ProductRef[]>;
  /** Воронка и реклама за клики по дням. Хозяин может сам догружать данные из Ozon (ensure) */
  funnel(skus: string[], from: string, to: string): Promise<FunnelDay[]>;
  ensureFunnel?(from: string, to: string): Promise<void>;
  /** Кластеры, отгрузки, доля локальных — если хозяин их считает */
  charts?(sku: string, from: string, to: string): Promise<HostCharts | null>;
  /** Рекламные кампании с оплатой за клики за период — для раскрытия «Реклама: клики» (необязательно) */
  campaigns?(from: string, to: string, skus: string[]): Promise<{ id: string; title: string; state: string | null; views: number; clicks: number; carts: number; orders: number; ordersMoney: number; spend: number }[]>;
  /** Кампании «Оплата за заказ: все товары» (Performance, advObjectType ALL_SKU_PROMO), в том числе архивные.
   *  У них нет разбивки по товарам — списания показываются отдельной строкой рекламы магазина (необязательно) */
  allSkuCpoCampaigns?(): Promise<{ id: string; title: string }[]>;
  /** Журнал изменений: запись и чтение (необязательно) */
  log?(sku: string, kind: string, text: string, actor: Actor): Promise<void>;
  journal?(sku: string, from: string, to: string): Promise<{ at: string; text: string }[]>;
  /** Есть ли у кабинета Premium Plus (показы, корзины, позиция). Нет метода — считается, что есть.
   *  false — фронтенд размывает эти показатели под плашкой «Требуется Premium Plus» */
  premium?(): boolean | Promise<boolean>;
  /** Кто сделал запрос (для журнала) */
  actor(req: unknown): Promise<Actor>;
}
