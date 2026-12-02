// «Подключение Ozon»: ввод и проверка ключей. Ключи проверяются запросом в Ozon до сохранения.
// Сменился кабинет (другой Client-Id) — данные прежнего магазина удаляются, чтобы не смешались.
import { Router, Response } from 'express';
import { z } from 'zod';
import prisma from './prisma';
import { creds, publicCreds, saveCreds } from './credentials';
import { OzonError, checkPerf, resetPerfToken, sellerWith } from './ozon';
import { resetFunnel } from './funnel';
import { resetProducts } from './host';
import type { AuthedRequest } from './auth';

export function createConnectionRouter(onChanged: (shopChanged: boolean) => void) {
  const r = Router();

  r.get('/', (_req, res) => { res.json(publicCreds()); });

  const body = z.object({
    clientId: z.string().trim().regex(/^\d{1,12}$/, 'Client-Id — число из кабинета Ozon'),
    apiKey: z.string().trim().max(200).optional(),          // пусто — оставить сохранённый
    perfClientId: z.string().trim().max(200).optional(),
    perfClientSecret: z.string().trim().max(400).optional(),
    perfRemove: z.boolean().optional(),
  });

  r.put('/', async (req: AuthedRequest, res: Response) => {
    const p = body.safeParse(req.body);
    if (!p.success) { res.status(400).json({ error: p.error.issues[0]?.message ?? 'Проверьте поля' }); return; }
    const d = p.data; const old = creds();
    const shopChanged = !!old?.clientId && old.clientId !== d.clientId;
    const apiKey = d.apiKey || (!shopChanged ? old?.apiKey : '') || '';
    if (!apiKey) { res.status(400).json({ error: 'Укажите Api-Key' }); return; }

    // Seller API: ключ рабочий, если Ozon отдаёт список товаров
    try {
      await sellerWith({ clientId: d.clientId, apiKey }, '/v3/product/list', { filter: { visibility: 'ALL' }, last_id: '', limit: 1 });
    } catch (e) {
      res.status(400).json({ error: `Seller API не принял ключи: ${(e as Error).message}` }); return;
    }
    let companyName: string | null = null;
    try {
      const info = await sellerWith<any>({ clientId: d.clientId, apiKey }, '/v1/seller/info', {});
      companyName = info?.company?.name ?? info?.company?.legal_name ?? info?.name ?? null;
    } catch { /* название кабинета необязательно */ }

    let perfClientId = '', perfClientSecret = '';
    if (!d.perfRemove) {
      perfClientId = d.perfClientId || (!shopChanged ? old?.perfClientId : '') || '';
      perfClientSecret = d.perfClientSecret || (!shopChanged ? old?.perfClientSecret : '') || '';
      if (!!perfClientId !== !!perfClientSecret) { res.status(400).json({ error: 'Для Performance API нужны оба поля: client_id и client_secret' }); return; }
      if (perfClientId) {
        try { await checkPerf({ clientId: perfClientId, clientSecret: perfClientSecret }); } catch (e) {
          res.status(400).json({ error: e instanceof OzonError ? e.message : 'Performance API: ошибка проверки' }); return;
        }
      }
    }

    if (shopChanged) await wipeShopData();
    await saveCreds({ clientId: d.clientId, apiKey, perfClientId, perfClientSecret, companyName, savedAt: new Date().toISOString(), savedBy: req.user?.login ?? null });
    resetPerfToken(); await resetFunnel(); resetProducts();
    onChanged(shopChanged || !old?.clientId);
    res.json(publicCreds());
  });
  return r;
}

// Данные прежнего магазина: загруженное из Ozon, себестоимость и планы по его артикулам. Налоги и способ счёта маржи остаются.
async function wipeShopData() {
  await prisma.$transaction([
    prisma.anDaySku.deleteMany(), prisma.anDayCampaign.deleteMany(), prisma.anSyncDay.deleteMany(), prisma.anJournal.deleteMany(),
    prisma.ueAccrual.deleteMany(), prisma.ueAdOrder.deleteMany(), prisma.ueSyncDay.deleteMany(), prisma.ueCost.deleteMany(),
    prisma.ueSetting.deleteMany({ where: { key: 'skus' } }),
  ]);
}
