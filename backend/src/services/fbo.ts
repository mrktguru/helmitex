import { FboStatus, Prisma } from '@prisma/client';
import prisma from '../prisma/client';
import { StockError, consume, nextDocNumber, nextNumber } from './stock';
import { OzonRateLimitError, ozon, ozonCall, ozonGetFile, poll } from './ozon';
import { uploadFile } from './s3';

const MAX_BOXES = 30;            // /v1/cargoes/create: не больше 30 коробок
export const DRAFT_TTL_MS = 29 * 60_000; // черновик Ozon живёт 30 минут

async function load(id: string) {
  const s = await prisma.fboShipment.findUnique({
    where: { id },
    include: {
      cargoes: {
        orderBy: { sort: 'asc' },
        include: { quant: { include: { lot: true, quantType: { include: { productItem: { include: { spec: true } } } } } } },
      },
    },
  });
  if (!s) throw new StockError('Поставка не найдена');
  return s;
}
type Shipment = Awaited<ReturnType<typeof load>>;

const STATUS_LABEL: Record<FboStatus, string> = {
  DRAFT: 'кванты подобраны', OZON_DRAFT: 'черновик в Ozon', BOOKED: 'слот забронирован', CARGOES_SET: 'грузоместа переданы',
  LABELS_READY: 'ожидает отгрузки', SHIPPED: 'отгружена', COMPLETED: 'принята Ozon', REJECTED: 'отказано Ozon', CANCELLED: 'отменена',
};

function expect(s: Shipment, ...allowed: FboStatus[]) {
  if (!allowed.includes(s.status)) throw new StockError(`Сейчас это действие недоступно: поставка в статусе «${STATUS_LABEL[s.status]}»`);
}

async function fail(id: string, err: unknown): Promise<never> {
  const msg = err instanceof Error ? err.message : String(err);
  await prisma.fboShipment.update({ where: { id }, data: { lastError: msg } }).catch(() => {});
  throw err instanceof StockError ? err : new StockError(msg);
}

// Состав поставки по SKU Ozon
function itemsBySku(s: Shipment) {
  const m = new Map<string, { sku: string; offerId: string; name: string; quantity: number }>();
  for (const c of s.cargoes) {
    const spec = c.quant.quantType.productItem.spec;
    const name = c.quant.quantType.productItem.name;
    if (!spec?.ozonOfferId || !spec.ozonSku) throw new StockError(`У SKU «${name}» не указан артикул Ozon или не сверен SKU`);
    const v = m.get(spec.ozonSku) ?? { sku: spec.ozonSku, offerId: spec.ozonOfferId, name, quantity: 0 };
    v.quantity += c.quant.units;
    m.set(spec.ozonSku, v);
  }
  return [...m.values()];
}

// 1. Подбор и резерв квантов: по каждому типу — нужное количество, старые партии первыми (FEFO)
export async function createShipment(
  userId: string, picks: { quantTypeId: string; count: number }[], comment?: string | null,
  cluster?: { id: string; name: string } | null, batchId?: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const quantIds: string[] = [];
    for (const p of picks.filter((x) => x.count > 0)) {
      const qt = await tx.quantType.findUnique({ where: { id: p.quantTypeId }, include: { productItem: { include: { spec: true } } } });
      if (!qt) throw new StockError('Тип кванта не найден');
      if (!qt.productItem.spec?.ozonOfferId || !qt.productItem.spec.ozonSku) {
        throw new StockError(`У SKU «${qt.productItem.name}» не указан артикул Ozon или не сверен SKU (Карточки SKU)`);
      }
      const free = await tx.quant.findMany({
        where: { quantTypeId: qt.id, status: 'ASSEMBLED' },
        include: { lot: true },
        orderBy: { number: 'asc' },
      });
      free.sort((a, b) => (a.lot.expiresAt?.getTime() ?? Infinity) - (b.lot.expiresAt?.getTime() ?? Infinity) || a.number.localeCompare(b.number));
      if (free.length < p.count) throw new StockError(`«${qt.name}»: на складе ${free.length} кв., нужно ${p.count}`);
      quantIds.push(...free.slice(0, p.count).map((q) => q.id));
    }
    if (quantIds.length === 0) throw new StockError('Не выбрано ни одного кванта');
    if (quantIds.length > MAX_BOXES) throw new StockError(`Ozon принимает не больше ${MAX_BOXES} коробок в поставке, выбрано ${quantIds.length}. Разбейте на несколько поставок.`);

    const { count } = await tx.quant.updateMany({ where: { id: { in: quantIds }, status: 'ASSEMBLED' }, data: { status: 'RESERVED' } });
    if (count !== quantIds.length) throw new StockError('Часть квантов уже зарезервирована другой поставкой, повторите');
    const number = await nextNumber('ПС', async (startsWith) => {
      const last = await tx.fboShipment.findFirst({ where: { number: { startsWith } }, orderBy: { number: 'desc' } });
      return last?.number ?? null;
    });
    return tx.fboShipment.create({
      data: {
        number, userId, comment: comment || null,
        clusterId: cluster?.id ?? null, clusterName: cluster?.name ?? null, batchId: batchId ?? null,
        cargoes: { create: quantIds.map((quantId, sort) => ({ quantId, sort })) },
      },
    });
  }, { isolationLevel: 'Serializable' });
}

// Черновики, созданные в Ozon, но не дождавшиеся ответа (лимит) — id поставки → draft_id
const pendingDrafts = new Map<string, { draftId: number; key: string; at: number }>();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Лимит Ozon на методы черновиков: при 429 ждём 20 с и повторяем, пока не выйдет время
async function withRateWait<T>(until: number, fn: () => Promise<T>): Promise<T> {
  for (;;) {
    try { return await fn(); } catch (e) {
      if (!(e instanceof OzonRateLimitError) || Date.now() + 20_000 > until) {
        if (e instanceof OzonRateLimitError) throw new StockError('Ozon ограничил частоту запросов к черновикам поставок. Нажмите ещё раз через минуту — продолжим этот же черновик.');
        throw e;
      }
      await sleep(20_000);
    }
  }
}

// 2. Черновик в Ozon и расчёт складов
export async function createOzonDraft(id: string, opt: {
  supplyType: 'CROSSDOCK' | 'DIRECT'; clusterId: string; clusterName?: string | null;
  dropOffWarehouseId?: string | null; dropOffName?: string | null; dropOffType?: string | null;
}) {
  const s = await load(id);
  expect(s, 'DRAFT', 'OZON_DRAFT');
  try {
    const items = itemsBySku(s).map((i) => ({ sku: Number(i.sku), quantity: i.quantity }));
    const cluster_info = { macrolocal_cluster_id: Number(opt.clusterId), items };
    const until = Date.now() + 150_000;
    // Повторное нажатие после сбоя — продолжаем уже созданный черновик, а не создаём новый (каждый тратит лимит)
    const key = JSON.stringify({ opt, items });
    const prev = pendingDrafts.get(id);
    let created: any;
    if (prev && prev.key === key && Date.now() - prev.at < 25 * 60_000) {
      created = { draft_id: prev.draftId, errors: [] };
    } else if (opt.supplyType === 'CROSSDOCK') {
      if (!opt.dropOffWarehouseId) throw new StockError('Для кросс-докинга выберите пункт отгрузки');
      created = await withRateWait(until, () => ozon('/v1/draft/crossdock/create', {
        cluster_info, deletion_sku_mode: 'PARTIAL',
        delivery_info: {
          type: 'DROPOFF',
          drop_off_warehouse: { warehouse_id: Number(opt.dropOffWarehouseId), warehouse_type: (opt.dropOffType ?? 'DELIVERY_POINT').replace(/^WAREHOUSE_TYPE_/, '') },
        },
      }, id));
    } else {
      created = await withRateWait(until, () => ozon('/v1/draft/direct/create', { cluster_info, deletion_sku_mode: 'PARTIAL' }, id));
    }
    if (created.errors?.length) throw new StockError(describeDraftErrors(created.errors));
    const draftId = created.draft_id;
    if (!prev || prev.draftId !== draftId) pendingDrafts.set(id, { draftId, key, at: Date.now() });
    // Ozon считает черновик пару секунд; опрашиваем не чаще раза в 3 с, при лимите — ждём
    await sleep(2500);
    let info: any;
    for (;;) {
      info = await withRateWait(until, () => ozon('/v2/draft/create/info', { draft_id: draftId }, id));
      if (info.status !== 'IN_PROGRESS') break;
      if (Date.now() > until) throw new StockError('Ozon долго считает черновик — нажмите ещё раз через минуту (продолжим этот же черновик)');
      await sleep(3000);
    }
    pendingDrafts.delete(id);
    if (info.status !== 'SUCCESS') throw new StockError(info.errors?.length ? describeDraftErrors(info.errors) : `Черновик не создан: ${info.status}`);
    const cluster = info.clusters?.[0];
    // Черновик создан, но ни один склад кластера не принимает поставку — дальше слоты не найдутся (404), говорим сразу
    const whs: any[] = cluster?.warehouses ?? [];
    // state: FULL_AVAILABLE / (частично) … / NOT_AVAILABLE — блокируем, только если недоступны все
    if (whs.length && whs.every((w) => w.availability_status?.state === 'NOT_AVAILABLE')) {
      const reasons = [...new Set(whs.map((w) => w.availability_status?.invalid_reason).filter(Boolean))];
      const where = `в кластер «${cluster?.cluster_name ?? opt.clusterName ?? opt.clusterId}»`
        + (opt.supplyType === 'CROSSDOCK' && opt.dropOffName ? ` через пункт ${opt.dropOffName}` : '');
      throw new StockError(`Ozon сейчас не принимает поставку ${where}: ${reasons.map(unavailableText).join('; ') || 'склады недоступны'}. `
        + 'Выберите другой пункт отгрузки или другой кластер.');
    }
    // Сколько Ozon реально примет: состав bundle_id каждого склада (с PARTIAL Ozon молча урезает количество,
    // отрезанное лежит в restricted_bundle_id). Пишем accepted { sku: шт } в склад черновика.
    const requested = itemsBySku(s);
    for (const w of whs) {
      if (w.availability_status?.state === 'NOT_AVAILABLE') continue;
      w.accepted = Object.fromEntries(w.bundle_id ? await bundleItems(w.bundle_id, id) : new Map());
    }
    const place = {
      supplyType: opt.supplyType, clusterId: String(opt.clusterId), clusterName: cluster?.cluster_name ?? opt.clusterName ?? null,
      dropOffWarehouseId: opt.supplyType === 'CROSSDOCK' ? String(opt.dropOffWarehouseId) : null,
      dropOffName: opt.supplyType === 'CROSSDOCK' ? opt.dropOffName ?? null : null,
      dropOffType: opt.supplyType === 'CROSSDOCK' ? opt.dropOffType ?? null : null,
    };
    if (opt.supplyType === 'CROSSDOCK') {
      const w = whs.find((x) => x.accepted);
      const short = w ? shortage(requested, w.accepted) : [];
      if (short.length) {
        // Черновик не годится — остаёмся на шаге «Состав», показываем, сколько примет Ozon, и предлагаем урезать
        await prisma.fboShipment.update({ where: { id }, data: { ...place, status: 'DRAFT', ozonDraftId: null, draftCreatedAt: null, draftWarehouses: whs } });
        throw new StockError(shortageText(short, `кластер «${place.clusterName ?? opt.clusterId}»`));
      }
    }
    return prisma.fboShipment.update({
      where: { id },
      data: {
        status: 'OZON_DRAFT', supplyType: opt.supplyType,
        clusterId: String(opt.clusterId), clusterName: cluster?.cluster_name ?? opt.clusterName ?? null,
        dropOffWarehouseId: opt.supplyType === 'CROSSDOCK' ? String(opt.dropOffWarehouseId) : null,
        dropOffName: opt.supplyType === 'CROSSDOCK' ? opt.dropOffName ?? null : null,
        dropOffType: opt.supplyType === 'CROSSDOCK' ? opt.dropOffType ?? null : null,
        ozonDraftId: String(draftId), draftCreatedAt: new Date(), draftWarehouses: cluster?.warehouses ?? [],
        lastError: null,
      },
    });
  } catch (e) { return fail(id, e); }
}

// Состав бандла Ozon (черновика или заявки): sku → штук
async function bundleItems(bundleId: string, shipmentId?: string): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  let last_id = '';
  for (let page = 0; page < 20; page++) {
    const r = await ozon('/v1/supply-order/bundle', {
      bundle_ids: [bundleId], is_asc: true, limit: 100, sort_field: 'UNSPECIFIED', ...(last_id ? { last_id } : {}),
    }, shipmentId);
    for (const it of r.items ?? []) m.set(String(it.sku), (m.get(String(it.sku)) ?? 0) + Number(it.quantity ?? 0));
    if (!r.has_next || !r.last_id) break;
    last_id = r.last_id;
  }
  return m;
}

type Short = { sku: string; name: string; requested: number; accepted: number };
// SKU, которых Ozon примет меньше, чем в поставке
function shortage(requested: { sku: string; name: string; quantity: number }[], accepted: Map<string, number> | Record<string, number>): Short[] {
  const get = (k: string) => (accepted instanceof Map ? accepted.get(k) : accepted[k]) ?? 0;
  return requested.filter((r) => get(r.sku) < r.quantity).map((r) => ({ sku: r.sku, name: r.name, requested: r.quantity, accepted: get(r.sku) }));
}

function shortageText(short: Short[], where: string): string {
  return `Ozon примет в ${where} не всё: `
    + short.map((x) => `«${x.name}» — ${x.accepted ? `не больше ${x.accepted} шт` : 'не принимает'} (в поставке ${x.requested} шт)`).join('; ')
    + '. Уменьшите поставку до допустимого количества или выберите другой кластер.';
}

// Урезать поставку до того, что примет Ozon (по последнему черновику): лишние кванты — обратно на склад.
// Кванты целые: если лимит не кратен кванту — остаётся меньше лимита (например, лимит 38 при кванте 42 → 0 коробок).
export async function trimToOzon(id: string) {
  const s = await load(id);
  expect(s, 'DRAFT');
  const whs: any[] = Array.isArray(s.draftWarehouses) ? (s.draftWarehouses as any[]) : [];
  const accepted: Record<string, number> | undefined = whs.find((w) => w.accepted)?.accepted;
  if (!accepted) throw new StockError('Нет данных Ozon о допустимом количестве — создайте черновик заново');
  const left = new Map(Object.entries(accepted));
  // Оставляем самые ранние по сроку годности (как при подборе), остальные снимаем
  const byFefo = [...s.cargoes].sort((a, b) => (a.quant.lot.expiresAt?.getTime() ?? Infinity) - (b.quant.lot.expiresAt?.getTime() ?? Infinity) || a.sort - b.sort);
  const drop: typeof s.cargoes = [];
  for (const c of byFefo) {
    const sku = c.quant.quantType.productItem.spec!.ozonSku!;
    const room = left.get(sku) ?? 0;
    if (c.quant.units <= room) left.set(sku, room - c.quant.units); else drop.push(c);
  }
  if (drop.length === 0) throw new StockError('Ozon принимает весь состав — урезать нечего, создайте черновик заново');
  if (drop.length === s.cargoes.length) {
    throw new StockError('В этот кластер Ozon не примет ни одной целой коробки — отмените поставку или выберите другой кластер');
  }
  await prisma.$transaction([
    prisma.fboCargo.deleteMany({ where: { id: { in: drop.map((c) => c.id) } } }),
    prisma.quant.updateMany({ where: { id: { in: drop.map((c) => c.quantId) }, status: 'RESERVED' }, data: { status: 'ASSEMBLED' } }),
    prisma.fboShipment.update({ where: { id }, data: { draftWarehouses: [], ozonDraftId: null, draftCreatedAt: null, lastError: null } }),
  ]);
  pendingDrafts.delete(id);
  return load(id);
}

// Сверка заявки Ozon с поставкой: в заявке (бандл поставки) не меньше штук, чем в наших коробках?
async function supplyShortage(s: Shipment, order?: any): Promise<Short[]> {
  let o = order;
  if (!o) o = (await ozon('/v3/supply-order/get', { order_ids: [Number(s.ozonOrderId)] }, s.id)).orders?.[0];
  const bundleId = o?.supplies?.[0]?.bundle_id;
  if (!bundleId) return [];
  return shortage(itemsBySku(s), await bundleItems(bundleId, s.id));
}

const SUPPLY_SHORT = 'Заявка Ozon урезана';
async function assertSupplyMatches(s: Shipment) {
  if (!s.ozonOrderId) return;
  const short = await supplyShortage(s);
  if (short.length) {
    throw new StockError(`${SUPPLY_SHORT}: ` + short.map((x) => `«${x.name}» — Ozon ждёт ${x.accepted} шт, в коробках ${x.requested}`).join('; ')
      + '. Лишнее Ozon не примет — отмените поставку и создайте заново на допустимое количество.');
  }
}

// Причины недоступности склада в черновике Ozon
function unavailableText(r: string): string {
  const map: Record<string, string> = {
    NOT_AVAILABLE_MATRIX: 'нет маршрута в логистической матрице Ozon (из этого пункта в этот кластер не возят)',
    NOT_AVAILABLE_SUPPLY_TYPE: 'этот тип поставки сюда не принимается',
    NOT_AVAILABLE_WAREHOUSE_LIMIT: 'склад исчерпал лимит приёмки',
    NOT_AVAILABLE_ITEMS: 'склад не принимает эти товары',
  };
  return map[r] ?? r;
}

// Коды Ozon при создании черновика — понятным текстом
function draftErrorText(code: string): string {
  const map: Record<string, string> = {
    CAN_NOT_CREATE_DRAFT: 'Ozon не создал черновик',
    NOT_AVAILABLE_CLUSTERS: 'кластер сейчас не принимает поставки через этот пункт отгрузки — уберите кластер или выберите другой пункт',
  };
  return map[code] ? `${map[code]} (${code})` : code;
}

function describeDraftErrors(errors: any[]): string {
  return errors.map((e) => {
    const rejected = (e.items_validation ?? []).flatMap((v: any) => (v.rejected_items ?? []).map((r: any) => `SKU ${r.sku}: ${(r.reasons ?? []).join(', ')}`));
    return [e.error_message, e.message, ...(e.error_reasons ?? []), ...rejected].filter((x) => x && x !== 'UNSPECIFIED').map(draftErrorText).join('; ');
  }).join(' | ') || 'Ozon отклонил черновик';
}

function draftAlive(s: Shipment) {
  if (!s.ozonDraftId || !s.draftCreatedAt) throw new StockError('Черновик Ozon не создан');
  if (Date.now() - s.draftCreatedAt.getTime() > DRAFT_TTL_MS) throw new StockError('Черновик Ozon устарел (живёт 30 минут) — создайте его заново');
}

function clusterWarehouses(s: Shipment, storageWarehouseId?: string | null) {
  const w: any = { macrolocal_cluster_id: Number(s.clusterId) };
  if (s.supplyType === 'DIRECT') {
    if (!storageWarehouseId) throw new StockError('Выберите склад размещения');
    w.storage_warehouse_id = Number(storageWarehouseId);
  }
  return [w];
}

// 3. Свободные тайм-слоты (на 28 дней вперёд)
// Слоты Ozon на период. Берём время «сейчас» по часам Ozon (current_time_in_timezone) и убираем слоты,
// до начала которых меньше LEAD — забронировать их Ozon уже не даст.
const LEAD_MIN = 30;
async function fetchSlots(s: Shipment, id: string, storageWarehouseId: string | null | undefined, from: string, to: string) {
  const r = await ozon('/v2/draft/timeslot/info', {
    draft_id: Number(s.ozonDraftId), date_from: from, date_to: to,
    supply_type: s.supplyType, selected_cluster_warehouses: clusterWarehouses(s, storageWarehouseId),
  }, id);
  if (r.error_reason && r.error_reason !== 'UNSPECIFIED') throw new StockError(`Ozon: ${r.error_reason}`);
  const t = r.result?.drop_off_warehouse_timeslots;
  const now: string | null = t?.current_time_in_timezone ?? null;
  const cutoff = now ? new Date(Date.parse(now + 'Z') + LEAD_MIN * 60_000).toISOString().slice(0, 19) : null;
  return {
    timezone: t?.warehouse_timezone ?? null,
    now,
    days: (t?.days ?? []).map((d: any) => ({
      date: d.date_in_timezone,
      slots: (d.timeslots ?? []).map((x: any) => ({ from: x.from_in_timezone, to: x.to_in_timezone }))
        .filter((x: { from: string }) => !cutoff || x.from > cutoff),
    })).filter((d: any) => d.slots.length),
  };
}

// Слоты по неделям: week=0 — с сегодня 7 дней, week=1 — следующие 7 и т.д. (Ozon даёт не дальше ~4 недель).
// Ozon сдвигает запрошенный период на сутки, поэтому спрашиваем с запасом и обрезаем по датам сами.
export const SLOT_WEEKS = 4;
export async function getTimeslots(id: string, storageWarehouseId?: string | null, week = 0) {
  const s = await load(id);
  expect(s, 'OZON_DRAFT');
  draftAlive(s);
  const w = Math.max(0, Math.min(SLOT_WEEKS - 1, Math.floor(week) || 0));
  const msk = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const add = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
  const from = add(msk, w * 7); const to = add(from, 6);
  const r = await fetchSlots(s, id, storageWarehouseId, add(from, -1), add(to, 1));
  const days = r.days.filter((d: any) => d.date.slice(0, 10) >= from && d.date.slice(0, 10) <= to);
  return { ...r, days, week: w, weeks: SLOT_WEEKS, from, to, fetchedAt: new Date().toISOString() };
}

export async function book(id: string, opt: { from: string; to: string; storageWarehouseId?: string | null; storageName?: string | null }) {
  const s = await load(id);
  expect(s, 'OZON_DRAFT');
  draftAlive(s);
  // Прямая поставка: склад, который примет не всё, не бронируем
  if (s.supplyType === 'DIRECT' && opt.storageWarehouseId) {
    const w = ((s.draftWarehouses as any[]) ?? []).find((x) => String(x.storage_warehouse?.warehouse_id) === String(opt.storageWarehouseId));
    const short = w?.accepted ? shortage(itemsBySku(s), w.accepted) : [];
    if (short.length) throw new StockError(shortageText(short, `склад ${opt.storageName ?? opt.storageWarehouseId}`));
  }
  // Перед бронированием — свежая проверка у Ozon: слот ещё есть?
  // Ozon сдвигает запрошенный период (за 02.12–02.12 отдаёт слоты 03.12), поэтому берём окно ±1 день и ищем точное время
  const day = opt.from.slice(0, 10);
  const shift = (n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
  const fresh = await fetchSlots(s, id, opt.storageWarehouseId, shift(-1), shift(1));
  if (!fresh.days.some((d: any) => d.slots.some((x: any) => x.from === opt.from))) {
    throw new StockError(`Слот ${day.split('-').reverse().slice(0, 2).join('.')} ${opt.from.slice(11, 16)} уже недоступен у Ozon — список слотов обновлён, выберите другой`);
  }
  try {
    const r = await ozon('/v2/draft/supply/create', {
      draft_id: Number(s.ozonDraftId), supply_type: s.supplyType,
      selected_cluster_warehouses: clusterWarehouses(s, opt.storageWarehouseId),
      timeslot: { from_in_timezone: opt.from, to_in_timezone: opt.to },
    }, id);
    const errs = (r.error_reasons ?? []).filter((x: string) => x !== 'UNSPECIFIED');
    if (errs.length) throw new StockError(`Ozon не создал заявку: ${errs.join(', ')}`);
    const st = await poll(() => ozon('/v2/draft/supply/create/status', { draft_id: Number(s.ozonDraftId) }, id), (x: any) => x.status !== 'IN_PROGRESS', 20);
    if (st.status !== 'SUCCESS' || !st.order_id) {
      throw new StockError(`Заявка не создана: ${st.status}${st.error_reasons?.length ? ' — ' + st.error_reasons.join(', ') : ''}`);
    }
    await prisma.fboShipment.update({
      where: { id },
      data: {
        status: 'BOOKED', ozonOrderId: String(st.order_id), timeslotFrom: opt.from, timeslotTo: opt.to,
        storageWarehouseId: opt.storageWarehouseId ?? null, storageName: opt.storageName ?? null, lastError: null,
      },
    });
    return syncShipment(id);
  } catch (e) { return fail(id, e); }
}

// 5. Грузоместа: 1 квант = 1 коробка с составом
export async function setCargoes(id: string) {
  let s = await load(id);
  expect(s, 'BOOKED', 'CARGOES_SET');
  try {
    if (!s.ozonSupplyId) { await syncShipment(id); s = await load(id); }
    if (!s.ozonSupplyId) throw new StockError('Ozon ещё не выдал номер поставки — повторите через минуту');
    await assertSupplyMatches(s);
    const cargoes = s.cargoes.map((c) => ({
      key: c.quant.number,
      value: {
        type: 'BOX',
        items: [{
          offer_id: c.quant.quantType.productItem.spec!.ozonOfferId!,
          quantity: c.quant.units,
          ...(c.quant.lot.expiresAt ? { expires_at: c.quant.lot.expiresAt.toISOString() } : {}),
        }],
      },
    }));
    const r = await ozon('/v1/cargoes/create', { supply_id: Number(s.ozonSupplyId), delete_current_version: true, cargoes }, id);
    if (r.errors && (r.errors.error_reasons?.length || r.errors.items_validation?.length)) throw new StockError(describeCargoErrors(r.errors));
    const info = await poll(() => ozon('/v2/cargoes/create/info', { operation_id: r.operation_id }, id), (x: any) => x.status !== 'IN_PROGRESS', 20);
    if (info.status !== 'SUCCESS') throw new StockError(info.errors ? describeCargoErrors(info.errors) : `Грузоместа не установлены: ${info.status}`);
    const byKey = new Map<string, string>((info.result?.cargoes ?? []).map((c: any) => [c.key, String(c.value?.cargo_id)]));
    for (const c of s.cargoes) {
      await prisma.fboCargo.update({ where: { id: c.id }, data: { ozonCargoId: byKey.get(c.quant.number) ?? null } });
    }
    return prisma.fboShipment.update({ where: { id }, data: { status: 'CARGOES_SET', labelS3Key: null, lastError: null } });
  } catch (e) { return fail(id, e); }
}

function describeCargoErrors(errors: any): string {
  const v = (errors.items_validation ?? []).map((x: any) => `${x.cargo_key ?? ''} ${x.item ?? x.barcode ?? ''}: ${x.type}`.trim());
  return ['Ozon отклонил грузоместа', ...(errors.error_reasons ?? []), ...v].join('; ');
}

// 6. Этикетки грузомест: PDF из Ozon сохраняется в S3
export async function makeLabels(id: string) {
  const s = await load(id);
  expect(s, 'CARGOES_SET', 'LABELS_READY');
  try {
    const ids = s.cargoes.map((c) => c.ozonCargoId).filter(Boolean);
    if (ids.length !== s.cargoes.length) throw new StockError('Не у всех квантов есть номер грузоместа — передайте грузоместа заново');
    await assertSupplyMatches(s);
    const r = await ozon('/v1/cargoes-label/create', { supply_id: Number(s.ozonSupplyId), cargoes: ids.map((x) => ({ cargo_id: Number(x) })) }, id);
    if (r.errors?.error_reasons?.length) throw new StockError(`Ozon: ${r.errors.error_reasons.join(', ')}`);
    const g = await poll(() => ozon('/v1/cargoes-label/get', { operation_id: r.operation_id }, id), (x: any) => x.status !== 'IN_PROGRESS', 20);
    if (g.status !== 'SUCCESS' || !g.result?.file_url) throw new StockError(`Этикетки не сформированы: ${g.status} ${g.errors?.error_reasons?.join(', ') ?? ''}`);
    const pdf = await ozonGetFile(g.result.file_url);
    const key = `fbo/${id}/cargo-labels.pdf`;
    await uploadFile(key, pdf, 'application/pdf');
    return prisma.fboShipment.update({ where: { id }, data: { status: 'LABELS_READY', labelS3Key: key, lastError: null } });
  } catch (e) { return fail(id, e); }
}

// 7. Отгрузка: кванты списываются со склада документом «Отгрузка»
export async function ship(id: string, userId: string) {
  const s = await load(id);
  expect(s, 'LABELS_READY', 'CARGOES_SET', 'BOOKED', 'REJECTED');
  if (s.returnedAt) throw new StockError('Кванты этой поставки уже возвращены на склад');
  return prisma.$transaction(async (tx) => {
    const doc = await tx.stockDoc.create({
      data: {
        type: 'SHIPMENT', status: 'POSTED', postedAt: new Date(), number: await nextDocNumber(tx, 'SHIPMENT'),
        userId, comment: `FBO ${s.number}${s.ozonOrderNumber ? ` · заявка Ozon ${s.ozonOrderNumber}` : ''}`,
      },
    });
    for (const c of s.cargoes) {
      const q = await tx.quant.findUnique({ where: { id: c.quantId } });
      if (q?.status !== 'RESERVED') throw new StockError(`Квант ${c.quant.number} не в резерве этой поставки`);
      await consume(tx, doc.id, c.quant.lotId, 'IN_QUANT', c.quant.units, c.quant.quantType.productItem.name);
    }
    await tx.quant.updateMany({ where: { id: { in: s.cargoes.map((c) => c.quantId) } }, data: { status: 'SHIPPED' } });
    return tx.fboShipment.update({ where: { id }, data: { status: 'SHIPPED', shippedAt: new Date(), stockDocId: doc.id, lastError: null } });
  }, { isolationLevel: 'Serializable' });
}

// Отмена: заявка в Ozon (если создана) отменяется, кванты возвращаются на склад
export async function cancelShipment(id: string) {
  const s = await load(id);
  if (s.status === 'SHIPPED' || s.status === 'COMPLETED') throw new StockError('Поставка уже отгружена — отменить нельзя');
  if (s.status === 'REJECTED') throw new StockError('Ozon отказал в приёмке — верните кванты на склад кнопкой в поставке');
  if (s.status === 'CANCELLED') return s;
  try {
    if (s.ozonOrderId && s.ozonState !== 'CANCELLED') {
      const r = await ozon('/v1/supply-order/cancel', { order_id: Number(s.ozonOrderId) }, id);
      const st = await poll(() => ozon('/v1/supply-order/cancel/status', { operation_id: r.operation_id }, id), (x: any) => x.status !== 'IN_PROGRESS', 15);
      if (st.status !== 'SUCCESS' && !st.result?.is_order_cancelled) {
        throw new StockError(`Ozon не отменил заявку: ${(st.error_reasons ?? []).join(', ') || st.status}`);
      }
    }
    await prisma.$transaction([
      prisma.quant.updateMany({ where: { id: { in: s.cargoes.map((c) => c.quantId) }, status: 'RESERVED' }, data: { status: 'ASSEMBLED' } }),
      prisma.fboShipment.update({ where: { id }, data: { status: 'CANCELLED', lastError: null } }),
    ]);
    return load(id);
  } catch (e) { return fail(id, e); }
}

// После отказа Ozon коробки вернулись: кванты снова на складе, списание (если было) сторнируется
export async function returnRejected(id: string) {
  const s = await load(id);
  expect(s, 'REJECTED');
  if (s.returnedAt) throw new StockError('Кванты этой поставки уже возвращены на склад');
  await prisma.$transaction(async (tx) => {
    if (s.stockDocId) {
      const doc = await tx.stockDoc.findUnique({ where: { id: s.stockDocId }, include: { moves: true } });
      if (doc?.status === 'POSTED') {
        for (const m of doc.moves) await tx.stockMove.create({ data: { docId: doc.id, lotId: m.lotId, state: m.state, qty: -m.qty } });
        await tx.stockDoc.update({ where: { id: doc.id }, data: { status: 'CANCELLED', comment: `${doc.comment ?? ''} · отказ Ozon, возврат на склад` } });
      }
    }
    await tx.quant.updateMany({ where: { id: { in: s.cargoes.map((c) => c.quantId) }, status: { in: ['RESERVED', 'SHIPPED'] } }, data: { status: 'ASSEMBLED' } });
    await tx.fboShipment.update({ where: { id }, data: { returnedAt: new Date(), lastError: null } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return load(id);
}

// Обновление статуса заявки из Ozon
export async function syncShipment(id: string) {
  let s = await load(id);
  if (s.status === 'REJECTED' && !s.returnedAt) {
    try { await relinkResupplies(); s = await load(id); } catch (e) { console.warn('[fbo sync] resupply', (e as Error).message); }
  }
  if (!s.ozonOrderId) return s;
  const r = await ozon('/v3/supply-order/get', { order_ids: [Number(s.ozonOrderId)] }, id);
  const o = r.orders?.[0];
  if (!o) return s;
  await applyOrder(s, o);
  return load(id);
}

// Заявка Ozon → поставка портала: номера, статус, склад, слот; автосписание и закрытие
async function applyOrder(s: Shipment, o: any) {
  const id = s.id;
  const supply = o.supplies?.[0];
  const ts = o.timeslot?.timeslot;
  await prisma.fboShipment.update({
    where: { id },
    data: {
      ozonOrderNumber: o.order_number ?? s.ozonOrderNumber,
      ozonSupplyId: supply?.supply_id ? String(supply.supply_id) : s.ozonSupplyId,
      ozonState: o.state, ozonStateAt: o.state_updated_date ? new Date(o.state_updated_date) : new Date(),
      storageName: supply?.storage_warehouse?.name ?? s.storageName,
      dropOffName: o.drop_off_warehouse?.name ?? s.dropOffName,
      ...(ts && !s.timeslotFrom ? { timeslotFrom: ts.from, timeslotTo: ts.to } : {}),
    },
  });
  // До отгрузки сверяем состав заявки: Ozon мог урезать количество — показываем это в поставке
  if (['BOOKED', 'CARGOES_SET', 'LABELS_READY'].includes(s.status) && !SHIPPED_STATES.includes(o.state) && o.state !== 'CANCELLED') {
    try {
      const short = await supplyShortage(s, o);
      const msg = short.length ? `${SUPPLY_SHORT}: ` + short.map((x) => `«${x.name}» — Ozon ждёт ${x.accepted} шт, в коробках ${x.requested}`).join('; ')
        + '. Лишнее Ozon не примет — отмените поставку и создайте заново на допустимое количество.' : null;
      if (msg) await prisma.fboShipment.update({ where: { id }, data: { lastError: msg } });
      else if (s.lastError?.startsWith(SUPPLY_SHORT)) await prisma.fboShipment.update({ where: { id }, data: { lastError: null } });
    } catch (e) { console.warn('[fbo sync] bundle', s.number, (e as Error).message); }
  }
  // Ozon отказал в приёмке на точке отгрузки (бывает и после «принята») — поставка не поедет.
  // Остатки не трогаем: где коробки, знает только человек; вернуть на склад — кнопкой (returnRejected)
  if (o.state === 'REJECTED_AT_SUPPLY_WAREHOUSE' && ['BOOKED', 'CARGOES_SET', 'LABELS_READY', 'SHIPPED'].includes(s.status)) {
    await prisma.fboShipment.update({ where: { id }, data: { status: 'REJECTED', autoPrepare: false, autoDraft: false } });
    console.log(`[fbo sync] ${s.number}: Ozon отказал в приёмке`);
    return;
  }
  // Ozon уже принял груз, а у нас поставка не отгружена — списываем кванты сами
  // (REJECTED — если Ozon передумал после отказа и кванты ещё не возвращены)
  if (SHIPPED_STATES.includes(o.state) && (['BOOKED', 'CARGOES_SET', 'LABELS_READY'].includes(s.status) || (s.status === 'REJECTED' && !s.returnedAt))) {
    // Отказ пришёл после отгрузки — кванты уже списаны, второй раз не списываем
    if (s.status === 'REJECTED' && s.stockDocId) {
      await prisma.fboShipment.update({ where: { id }, data: { status: 'SHIPPED', lastError: null } });
    } else {
      await ship(id, s.userId);
    }
  }
  if (o.state === 'COMPLETED') {
    await prisma.fboShipment.updateMany({ where: { id, status: 'SHIPPED' }, data: { status: 'COMPLETED' } });
  }
  // Заявку отменили в Ozon (в кабинете или сам Ozon) — отменяем и у нас, кванты возвращаются на склад.
  // Уже отгруженную не трогаем: кванты списаны, это разбирается вручную.
  if (o.state === 'CANCELLED' && !['SHIPPED', 'COMPLETED', 'CANCELLED'].includes(s.status)) {
    await cancelShipment(id);
    console.log(`[fbo sync] ${s.number}: заявка отменена в Ozon — поставка отменена, кванты вернулись на склад`);
  }
}

// Состояния заявки Ozon, при которых груз уже передан
const SHIPPED_STATES = ['ACCEPTED_AT_SUPPLY_WAREHOUSE', 'IN_TRANSIT', 'ACCEPTANCE_AT_STORAGE_WAREHOUSE', 'REPORTS_CONFIRMATION_AWAITING', 'COMPLETED'];

const ACTIVE_STATES = ['DATA_FILLING', 'READY_TO_SUPPLY', ...SHIPPED_STATES];

// После отказа Ozon не меняет статус старой заявки, а создаёт новую (повторную) —
// с order_tags.original_supply_id = supply_id отказанной. Переводим поставку портала на неё.
async function relinkResupplies(): Promise<void> {
  const rejected = await prisma.fboShipment.findMany({
    where: { status: 'REJECTED', returnedAt: null, ozonSupplyId: { not: null } },
    select: { id: true, number: true, ozonSupplyId: true, ozonOrderNumber: true, stockDocId: true },
  });
  if (!rejected.length) return;
  const l = await ozonCall<any>('POST', '/v3/supply-order/list', { filter: { states: ACTIVE_STATES }, limit: 100, sort_by: 'ORDER_CREATION', sort_dir: 'DESC' }, undefined, false);
  const ids: number[] = l.order_ids ?? [];
  const bySupply = new Map(rejected.map((r) => [r.ozonSupplyId!, r]));
  for (let i = 0; i < ids.length; i += 50) {
    const g = await ozonCall<any>('POST', '/v3/supply-order/get', { order_ids: ids.slice(i, i + 50) }, undefined, false);
    for (const o of g.orders ?? []) {
      const orig = String(o.order_tags?.original_supply_id ?? 0);
      const r = bySupply.get(orig);
      if (!r) continue;
      bySupply.delete(orig);
      const supply = o.supplies?.[0];
      const ts = o.timeslot?.timeslot;
      // Уже списана — считаем отгруженной; не списана — кванты в резерве, ждём приёмку по новой заявке
      const shipped = !!r.stockDocId || SHIPPED_STATES.includes(o.state);
      await prisma.fboShipment.update({
        where: { id: r.id },
        data: {
          ozonOrderId: String(o.order_id), ozonOrderNumber: o.order_number ?? null,
          ozonSupplyId: supply?.supply_id ? String(supply.supply_id) : null,
          ozonState: o.state, ozonStateAt: o.state_updated_date ? new Date(o.state_updated_date) : new Date(),
          ...(ts ? { timeslotFrom: ts.from, timeslotTo: ts.to } : {}),
          status: r.stockDocId ? 'SHIPPED' : 'LABELS_READY',
          lastError: shipped ? null : `Ozon создал повторную заявку ${o.order_number} вместо отказанной ${r.ozonOrderNumber ?? ''}`.trim(),
        },
      });
      console.log(`[fbo sync] ${r.number}: повторная заявка Ozon ${o.order_number} (${o.state}) вместо ${r.ozonOrderNumber}`);
      if (!r.stockDocId) { const s = await load(r.id); await applyOrder(s, o); }
    }
  }
}

// Фоновая синхронизация всех активных поставок
export async function syncAllShipments(): Promise<void> {
  try { await relinkResupplies(); } catch (e) { console.warn('[fbo sync] resupply', (e as Error).message); }
  const active = await prisma.fboShipment.findMany({
    where: { ozonOrderId: { not: null }, status: { notIn: ['CANCELLED', 'COMPLETED'] }, NOT: { status: 'REJECTED', returnedAt: { not: null } } },
    select: { id: true },
  });
  // Одним запросом на пачку заявок (до 50), а не по запросу на каждую поставку
  for (let i = 0; i < active.length; i += 50) {
    const list = await Promise.all(active.slice(i, i + 50).map((a) => load(a.id)));
    let orders: any[];
    try {
      const r = await ozonCall<any>('POST', '/v3/supply-order/get', { order_ids: list.map((s) => Number(s.ozonOrderId)) }, undefined, false);
      orders = r.orders ?? [];
    } catch (e) { console.warn('[fbo sync]', (e as Error).message); continue; }
    const byId = new Map(orders.map((o) => [String(o.order_id), o]));
    for (const s of list) {
      const o = byId.get(String(s.ozonOrderId));
      if (!o) continue;
      try { await applyOrder(s, o); } catch (e) { console.warn('[fbo sync]', s.id, (e as Error).message); }
    }
  }
}

// Сверка карточек SKU с Ozon по артикулам: SKU Ozon и название
export async function syncSkus(): Promise<{ updated: number; notFound: string[] }> {
  const specs = await prisma.productSpec.findMany({ where: { ozonOfferId: { not: null } } });
  if (specs.length === 0) return { updated: 0, notFound: [] };
  const r = await ozon('/v3/product/info/list', { offer_id: specs.map((s) => s.ozonOfferId!) });
  const byOffer = new Map<string, any>((r.items ?? []).map((it: any) => [it.offer_id, it]));
  const notFound: string[] = [];
  let updated = 0;
  for (const sp of specs) {
    const it = byOffer.get(sp.ozonOfferId!);
    if (!it) { notFound.push(sp.ozonOfferId!); continue; }
    // Обычный (не коробочный) SKU товара
    const general = (it.sources ?? []).find((x: any) => x.shipment_type === 'SHIPMENT_TYPE_GENERAL' && x.source !== 'fbs');
    const sku = String(general?.sku ?? it.sku);
    await prisma.productSpec.update({ where: { id: sp.id }, data: { ozonSku: sku, ozonName: it.name } });
    updated++;
  }
  return { updated, notFound };
}
