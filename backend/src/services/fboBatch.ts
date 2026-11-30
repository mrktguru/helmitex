import fs from 'fs';
import path from 'path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { FboShipment, Prisma } from '@prisma/client';
import prisma from '../prisma/client';
import { StockError, nextNumber } from './stock';
import { DEFAULT_DROPOFF, OZON_DEFAULTS_KEY, OZON_STATE_LABEL, OzonDefaults, defaultOzonSettings, getSetting } from './ozon';
import { DRAFT_TTL_MS, book, createOzonDraft, createShipment, makeLabels, setCargoes } from './fbo';
import { downloadFile } from './s3';

// Отправка: план → поставки по кластерам (по 30 коробок) → черновики Ozon в фоне → слоты на одном экране →
// бронь, грузоместа и стикеры автопилотом (очередь в процессе API, состояние в БД — переживает перезапуск).

const MAX_BOXES = 30;
const FONT_DIR = path.resolve(__dirname, '../../assets/fonts');

export interface Place { supplyType: 'CROSSDOCK' | 'DIRECT'; dropOffWarehouseId: string | null; dropOffName: string | null; dropOffType: string | null }

async function defaultPlace(): Promise<Place> {
  const d = await getSetting<OzonDefaults>(OZON_DEFAULTS_KEY, defaultOzonSettings);
  const drop = d.dropOffWarehouseId ? d : { ...d, ...DEFAULT_DROPOFF };
  return {
    supplyType: d.supplyType === 'DIRECT' ? 'DIRECT' : 'CROSSDOCK',
    dropOffWarehouseId: drop.dropOffWarehouseId ?? null, dropOffName: drop.dropOffName ?? null, dropOffType: drop.dropOffType ?? null,
  };
}

// ───────────── Создание из плана ─────────────

export async function createBatch(userId: string, items: { clusterId: string; clusterName: string; quantTypeId: string; count: number }[]) {
  const byCluster = new Map<string, { name: string; picks: { quantTypeId: string; count: number }[] }>();
  for (const it of items) {
    const g = byCluster.get(it.clusterId) ?? { name: it.clusterName, picks: [] };
    g.picks.push({ quantTypeId: it.quantTypeId, count: it.count });
    byCluster.set(it.clusterId, g);
  }
  const number = await nextNumber('ОТ', async (startsWith) => {
    const last = await prisma.fboBatch.findFirst({ where: { number: { startsWith } }, orderBy: { number: 'desc' } });
    return last?.number ?? null;
  });
  const batch = await prisma.fboBatch.create({ data: { number, userId, place: (await defaultPlace()) as any } });

  const created: { id: string; number: string; clusterName: string; boxes: number }[] = [];
  const failed: { clusterName: string; error: string }[] = [];
  for (const [clusterId, g] of byCluster) {
    // Делим состав кластера на поставки по 30 коробок
    const queue = g.picks.map((p) => ({ ...p }));
    while (queue.some((p) => p.count > 0)) {
      let room = MAX_BOXES;
      const chunk: { quantTypeId: string; count: number }[] = [];
      for (const p of queue) {
        if (!room || !p.count) continue;
        const take = Math.min(room, p.count);
        chunk.push({ quantTypeId: p.quantTypeId, count: take });
        p.count -= take; room -= take;
      }
      try {
        const s = await createShipment(userId, chunk, `Отправка ${number}`, { id: clusterId, name: g.name }, batch.id);
        created.push({ id: s.id, number: s.number, clusterName: g.name, boxes: MAX_BOXES - room });
      } catch (e) {
        failed.push({ clusterName: g.name, error: (e as Error).message });
        break;
      }
    }
  }
  if (!created.length) {
    await prisma.fboBatch.delete({ where: { id: batch.id } });
    throw new StockError(failed.map((f) => `${f.clusterName}: ${f.error}`).join('; ') || 'Не создано ни одной поставки');
  }
  // Черновики Ozon — сразу в фоне, пока человек переходит к слотам
  await prisma.fboShipment.updateMany({ where: { id: { in: created.map((c) => c.id) } }, data: { autoDraft: true } });
  kickAuto();
  return { batchId: batch.id, number, created, failed };
}

// ───────────── Просмотр ─────────────

export async function getBatch(id: string) {
  const b = await prisma.fboBatch.findUnique({
    where: { id },
    include: {
      shipments: {
        orderBy: [{ clusterName: 'asc' }, { number: 'asc' }],
        include: {
          cargoes: {
            orderBy: { sort: 'asc' },
            include: { quant: { include: { lot: { select: { expiresAt: true } }, quantType: { include: { productItem: { include: { spec: true } } } } } } },
          },
        },
      },
    },
  });
  if (!b) throw new StockError('Отправка не найдена');
  return {
    ...b,
    shipments: b.shipments.map(({ cargoes, draftWarehouses, ...s }) => {
      const bySku = new Map<string, { name: string; sku: string; boxes: number; units: number; quants: number[] }>();
      for (const c of cargoes) {
        const p = c.quant.quantType.productItem;
        const v = bySku.get(p.id) ?? { name: p.name, sku: String(p.spec?.ozonSku ?? ''), boxes: 0, units: 0, quants: [] as number[] };
        v.boxes++; v.units += c.quant.units; v.quants.push(c.quant.units);
        bySku.set(p.id, v);
      }
      const whs: any[] = Array.isArray(draftWarehouses) ? (draftWarehouses as any[]) : [];
      // Ozon урезал состав (кросс-докинг): сколько целых коробок останется после «Урезать»
      let limit: { keepBoxes: number; dropBoxes: number; items: { name: string; requested: number; accepted: number }[] } | null = null;
      const accepted: Record<string, number> | undefined = s.status === 'DRAFT' && s.supplyType === 'CROSSDOCK' ? whs.find((w) => w.accepted)?.accepted : undefined;
      if (accepted) {
        const items: { name: string; requested: number; accepted: number }[] = [];
        let drop = 0;
        for (const v of bySku.values()) {
          const lim = accepted[v.sku] ?? 0;
          if (lim >= v.units) continue;
          items.push({ name: v.name, requested: v.units, accepted: lim });
          let room = lim, keep = 0;
          for (const u of [...v.quants].sort((a, b) => a - b)) if (u <= room) { room -= u; keep++; }
          drop += v.boxes - keep;
        }
        if (items.length) limit = { keepBoxes: cargoes.length - drop, dropBoxes: drop, items };
      }
      // Склады для прямой поставки
      const storages = s.supplyType === 'DIRECT' ? whs.filter((w) => w.storage_warehouse).map((w) => ({
        id: String(w.storage_warehouse.warehouse_id), name: w.storage_warehouse.name as string,
        ok: w.availability_status?.state === 'FULL_AVAILABLE'
          && !(w.accepted && [...bySku.values()].some((v) => (w.accepted[v.sku] ?? 0) < v.units)),
        reason: w.availability_status?.invalid_reason ?? null,
      })) : [];
      return {
        ...s,
        boxes: cargoes.length,
        units: cargoes.reduce((t, c) => t + c.quant.units, 0),
        quantIds: cargoes.map((c) => c.quantId),
        items: [...bySku.values()].map(({ quants: _q, ...v }) => v),
        limit, storages,
        ozonStateLabel: s.ozonState ? OZON_STATE_LABEL[s.ozonState] ?? s.ozonState : null,
        draftExpiresAt: s.draftCreatedAt ? new Date(s.draftCreatedAt.getTime() + DRAFT_TTL_MS).toISOString() : null,
      };
    }),
  };
}

// ───────────── Действия ─────────────

const UNBOOKED = ['DRAFT', 'OZON_DRAFT'] as const;

// Пересоздать черновики (устарели, сменили пункт отгрузки, урезали состав)
export async function requeueDrafts(batchId: string, shipmentIds?: string[]) {
  await prisma.fboShipment.updateMany({
    where: { batchId, status: { in: [...UNBOOKED] }, autoPrepare: false, ...(shipmentIds?.length ? { id: { in: shipmentIds } } : {}) },
    data: { autoDraft: true, autoTries: 0, autoNextAt: null, lastError: null },
  });
  kickAuto();
}

export async function setPlace(batchId: string, place: Place) {
  await prisma.fboBatch.update({ where: { id: batchId }, data: { place: place as any } });
  await requeueDrafts(batchId);
}

export async function bookBatch(batchId: string, items: { shipmentId: string; from: string; to: string; storageWarehouseId?: string | null; storageName?: string | null }[]) {
  const list = await prisma.fboShipment.findMany({ where: { batchId, id: { in: items.map((i) => i.shipmentId) } } });
  for (const it of items) {
    const s = list.find((x) => x.id === it.shipmentId);
    if (!s) throw new StockError('Поставка не из этой отправки');
    if (!(UNBOOKED as readonly string[]).includes(s.status)) continue; // уже забронирована
    if (s.supplyType === 'DIRECT' && !it.storageWarehouseId) throw new StockError(`${s.clusterName}: выберите склад размещения`);
  }
  for (const it of items) {
    await prisma.fboShipment.updateMany({
      where: { id: it.shipmentId, status: { in: [...UNBOOKED] } },
      data: {
        autoPrepare: true, autoTries: 0, autoNextAt: null, lastError: null,
        autoSlot: { from: it.from, to: it.to, storageWarehouseId: it.storageWarehouseId ?? null, storageName: it.storageName ?? null },
      },
    });
  }
  kickAuto();
}

// Повторить автопилот поставки после ошибки
export async function resumeAuto(id: string) {
  const s = await prisma.fboShipment.findUnique({ where: { id } });
  if (!s) throw new StockError('Поставка не найдена');
  if (['BOOKED', 'CARGOES_SET'].includes(s.status)) {
    await prisma.fboShipment.update({ where: { id }, data: { autoPrepare: true, autoTries: 0, autoNextAt: null, lastError: null } });
  } else if (s.status === 'DRAFT' || (s.status === 'OZON_DRAFT' && !s.autoSlot)) {
    await prisma.fboShipment.update({ where: { id }, data: { autoDraft: true, autoTries: 0, autoNextAt: null, lastError: null } });
  } else if (s.status === 'OZON_DRAFT') {
    await prisma.fboShipment.update({ where: { id }, data: { autoPrepare: true, autoTries: 0, autoNextAt: null, lastError: null } });
  }
  kickAuto();
}

// После брони на странице поставки — тоже грузоместа и стикеры автоматически
export async function prepareAfterBook(id: string) {
  await prisma.fboShipment.update({ where: { id }, data: { autoPrepare: true, autoTries: 0, autoNextAt: null } });
  kickAuto();
}

// ───────────── Автопилот ─────────────

let running = false;
let again = false;

export function kickAuto() {
  if (running) { again = true; return; }
  running = true;
  loop().catch((e) => console.warn('[fbo auto]', e)).finally(() => {
    running = false;
    if (again) { again = false; kickAuto(); }
  });
}

type Row = FboShipment;

// Порядок: сначала бронь (черновики живут 30 мин), затем черновики, грузоместа, стикеры
function stage(s: Row): { name: 'book' | 'draft' | 'cargoes' | 'labels' | 'done' | 'stop'; prio: number } {
  if (s.autoPrepare) {
    if (s.status === 'OZON_DRAFT' && s.autoSlot) return { name: 'book', prio: 0 };
    if (s.status === 'BOOKED') return { name: 'cargoes', prio: 2 };
    if (s.status === 'CARGOES_SET') return { name: 'labels', prio: 3 };
    if (s.status === 'LABELS_READY') return { name: 'done', prio: 0 };
    if (s.status === 'DRAFT' && s.autoSlot) return { name: 'draft', prio: 1 }; // черновик пересоздаётся, затем бронь
    return { name: 'stop', prio: 0 };
  }
  if (s.autoDraft && (UNBOOKED as readonly string[]).includes(s.status)) return { name: 'draft', prio: 1 };
  return { name: 'stop', prio: 0 };
}

const MAX_TRIES: Record<string, number> = { book: 2, draft: 3, cargoes: 6, labels: 4 };
// Лимит Ozon по методу: после 429 шаг этого типа у всех поставок ждёт, а не бьётся в лимит по очереди
const RATE_LIMIT = /частоту|лимит запросов|превышен лимит|429/i;
const MAX_RATE_WAITS = 15; // ~15 мин ожидания лимита — дальше это уже не лимит, а сбой
const cooldown: Partial<Record<string, number>> = {};

async function loop() {
  for (let guard = 0; guard < 500; guard++) {
    const now = new Date();
    const list = await prisma.fboShipment.findMany({
      where: {
        AND: [
          { OR: [{ autoDraft: true }, { autoPrepare: true }] },
          { OR: [{ autoNextAt: null }, { autoNextAt: { lte: now } }] },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });
    const ready = list.map((x) => ({ x, st: stage(x) })).filter((y) => !(cooldown[y.st.name] && cooldown[y.st.name]! > Date.now()));
    if (!ready.length) return;
    const s = ready.sort((a, b) => a.st.prio - b.st.prio)[0];
    await step(s.x, s.st.name);
  }
}

async function step(s: Row, name: ReturnType<typeof stage>['name']) {
  const id = s.id;
  if (name === 'done' || name === 'stop') {
    await prisma.fboShipment.update({ where: { id }, data: { autoDraft: false, autoPrepare: false, autoTries: 0, autoNextAt: null } });
    return;
  }
  try {
    if (name === 'draft') {
      await draftFor(s);
      await prisma.fboShipment.update({ where: { id }, data: { autoDraft: false, autoTries: 0, autoNextAt: null } });
    } else if (name === 'book') {
      // Черновик устарел, пока выбирали слот — пересоздаём и бронируем тот же слот
      if (!s.draftCreatedAt || Date.now() - s.draftCreatedAt.getTime() > DRAFT_TTL_MS - 60_000) await draftFor(s);
      const slot = s.autoSlot as { from: string; to: string; storageWarehouseId?: string | null; storageName?: string | null };
      await book(id, slot);
      await prisma.fboShipment.update({ where: { id }, data: { autoTries: 0, autoNextAt: null } });
    } else if (name === 'cargoes') {
      await setCargoes(id);
      await prisma.fboShipment.update({ where: { id }, data: { autoTries: 0, autoNextAt: null } });
    } else if (name === 'labels') {
      await makeLabels(id);
      await prisma.fboShipment.update({ where: { id }, data: { autoPrepare: false, autoSlot: Prisma.DbNull, autoTries: 0, autoNextAt: null } });
    }
  } catch (e) {
    const msg = (e as Error).message;
    const cur = await prisma.fboShipment.findUnique({ where: { id } });
    // Без смысла повторять: слот занят, Ozon урезал состав, нет артикула, отменена и т.п.
    const final = /недоступен|не примет|не всё|урез|не указан артикул|не сверен|недоступно|отменен|не принимает|NOT_AVAILABLE|CAN_NOT_CREATE|маршрут/i.test(msg)
      || cur?.status === 'CANCELLED' || (name === 'book' && cur?.status === 'DRAFT');
    const rate = RATE_LIMIT.test(msg);
    if (rate) cooldown[name] = Date.now() + 60_000;
    // ожидание лимита Ozon — не неудачная попытка: ждём, сколько нужно (с потолком)
    const tries = s.autoTries + 1;
    if (final || (rate ? tries >= MAX_RATE_WAITS : tries >= MAX_TRIES[name])) {
      await prisma.fboShipment.update({
        where: { id },
        data: {
          autoDraft: false, autoPrepare: false, autoTries: 0, autoNextAt: null, lastError: msg,
          ...(name === 'book' ? { autoSlot: Prisma.DbNull } : {}),
        },
      });
    } else {
      // лимиты Ozon и «номер поставки ещё не выдан» — подождать и повторить
      const wait = /частоту|лимит|ещё не выдал|долго/i.test(msg) ? 60_000 : 20_000 * tries;
      await prisma.fboShipment.update({ where: { id }, data: { autoTries: tries, autoNextAt: new Date(Date.now() + wait), lastError: msg } });
    }
    console.warn(`[fbo auto] ${s.number} ${name}: ${msg}`);
  }
}

async function draftFor(s: Row) {
  if (!s.batchId && !s.clusterId) throw new StockError('У поставки не выбран кластер');
  const b = s.batchId ? await prisma.fboBatch.findUnique({ where: { id: s.batchId } }) : null;
  const place = (b?.place as unknown as Place) ?? {
    supplyType: s.supplyType as Place['supplyType'], dropOffWarehouseId: s.dropOffWarehouseId, dropOffName: s.dropOffName, dropOffType: s.dropOffType,
  };
  await createOzonDraft(s.id, {
    supplyType: place.supplyType, clusterId: s.clusterId!, clusterName: s.clusterName,
    dropOffWarehouseId: place.dropOffWarehouseId, dropOffName: place.dropOffName, dropOffType: place.dropOffType,
  });
}

// Незавершённая работа после перезапуска API и отложенные повторы
export function startFboAuto() {
  kickAuto();
  setInterval(kickAuto, 15_000);
}

// ───────────── Общий PDF стикеров ─────────────

const dm = (t: string | null) => (t ? `${t.slice(8, 10)}.${t.slice(5, 7)} ${t.slice(11, 16)}` : '—');

export async function batchLabels(batchId: string) {
  const b = await prisma.fboBatch.findUnique({
    where: { id: batchId },
    include: { shipments: { where: { labelS3Key: { not: null }, status: { not: 'CANCELLED' } }, include: { _count: { select: { cargoes: true } } } } },
  });
  if (!b) throw new StockError('Отправка не найдена');
  const list = b.shipments.sort((x, y) => (x.timeslotFrom ?? '').localeCompare(y.timeslotFrom ?? '') || x.number.localeCompare(y.number));
  if (!list.length) throw new StockError('Стикеры ещё не готовы');

  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  const regular = await out.embedFont(fs.readFileSync(path.join(FONT_DIR, 'PTSans-Regular.ttf')));
  const bold = await out.embedFont(fs.readFileSync(path.join(FONT_DIR, 'PTSans-Bold.ttf')));
  let boxes = 0;
  for (const s of list) {
    const src = await PDFDocument.load(await downloadFile(s.labelS3Key!));
    const pages = await out.copyPages(src, src.getPageIndices());
    const { width, height } = pages[0]?.getSize() ?? { width: 212, height: 340 };
    // Страница-разделитель: куда и когда эта пачка коробок
    const sep = out.addPage([width, height]);
    const k = Math.min(width, height) / 212;
    const m = 14 * k;
    let y = height - m;
    const line = (text: string, size: number, font = regular) => {
      const fs_ = size * k;
      let t = text;
      while (t.length > 3 && font.widthOfTextAtSize(t, fs_) > width - 2 * m) t = t.slice(0, -2) + '…';
      y -= fs_ * 1.25;
      sep.drawText(t, { x: m, y, size: fs_, font, color: rgb(0, 0, 0) });
    };
    sep.drawRectangle({ x: m / 2, y: m / 2, width: width - m, height: height - m, borderWidth: 2 * k, borderColor: rgb(0, 0, 0) });
    y -= m / 2;
    line('ПОСТАВКА OZON FBO', 9, bold);
    line(s.clusterName ?? '—', 16, bold);
    line(`Слот: ${dm(s.timeslotFrom)}–${s.timeslotTo?.slice(11, 16) ?? ''}`, 12, bold);
    line(`Коробок: ${s._count.cargoes}`, 12, bold);
    y -= 6 * k;
    line(`Заявка Ozon: ${s.ozonOrderNumber ?? '—'}`, 10);
    line(`Поставка: ${s.number}`, 10);
    if (s.dropOffName) line(`Пункт: ${s.dropOffName}`, 10);
    line(`Отправка: ${b.number}`, 10);
    for (const p of pages) out.addPage(p);
    boxes += s._count.cargoes;
  }
  return { pdf: Buffer.from(await out.save()), batch: b, shipments: list, boxes };
}
