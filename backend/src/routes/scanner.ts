import { Router, Response } from 'express';
import prisma from '../prisma/client';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { unescapeGs } from './cz';

// Тестовая вкладка «Сканер»: что за код пришёл со сканера и есть ли он в базе портала
const router = Router();
router.use(authMiddleware);

const GS = '\x1d';

router.get('/lookup', async (req: AuthRequest, res: Response) => {
  let code = unescapeGs(String(req.query.code ?? '')).trim();
  // Префикс AIM (]d2 — DataMatrix GS1, ]C1 — GS1-128, ]E0 — EAN-13), если включён в сканере
  code = code.replace(/^\][A-Za-z]\d/, '');
  const result: Record<string, unknown> = { code };
  if (!code) return res.json(result);

  // Номер кванта: К-261008-001 (на этикетке в Code128 — латинская K)
  const qm = code.match(/^[КK]-\d{6}-\d+$/i);
  if (qm) {
    const number = 'К' + code.slice(1);
    const q = await prisma.quant.findUnique({
      where: { number },
      select: { number: true, status: true, units: true, quantType: { select: { name: true, productItem: { select: { name: true } } } } },
    });
    result.quant = q ? { number: q.number, status: q.status, units: q.units, type: q.quantType.name, item: q.quantType.productItem.name } : null;
    return res.json(result);
  }

  // Код маркировки ЧЗ: 01 + GTIN(14) + 21 + серийный номер …
  const flat = code.replace(/^\x1d/, '');
  const gm = flat.match(/^01(\d{14})21/);
  if (gm) {
    const gtin = gm[1];
    const spec = await prisma.productSpec.findFirst({
      where: { OR: [{ gtin }, { gtin: gtin.replace(/^0+/, '') }] },
      select: { item: { select: { id: true, name: true } } },
    });
    result.gtin = { value: gtin, item: spec?.item ?? null };

    // Сравниваем без разделителей GS: так найдётся и код, у которого сканер потерял GS
    const plain = flat.split(GS).join('');
    const prefix = plain.slice(0, 16 + 2 + 6); // 01+GTIN, 21, первые 6 знаков серийного
    const rows = await prisma.$queryRaw<{ id: string; code: string; status: string; itemId: string | null }[]>`
      SELECT c.id, c.code, c.status, b."itemId"
      FROM "CzCode" c JOIN "CzBatch" b ON b.id = c."czBatchId"
      WHERE replace(c.code, chr(29), '') LIKE ${prefix + '%'}
      LIMIT 50`;
    const hit = rows.find((r) => {
      const p = r.code.split(GS).join('');
      return p === plain || p.startsWith(plain) || plain.startsWith(p);
    });
    if (hit) {
      const [item, qc, wb] = await Promise.all([
        hit.itemId ? prisma.item.findUnique({ where: { id: hit.itemId }, select: { name: true } }) : null,
        prisma.quantCode.findFirst({ where: { czCodeId: hit.id, active: true }, select: { quant: { select: { number: true } } } }),
        prisma.wbOrder.findUnique({ where: { czCodeId: hit.id }, select: { id: true } }),
      ]);
      const stored = hit.code.replace(/^\x1d/, '');
      result.cz = {
        status: hit.status,
        item: item?.name ?? null,
        quant: qc?.quant.number ?? null,
        wbOrder: wb?.id ?? null,
        // Совпадает ли код с базой байт в байт (с GS) — так его примет Честный знак
        exact: stored === flat,
        storedGs: stored.split(GS).length - 1,
      };
    } else {
      // Вводились вручную в квант (без базы ЧЗ)
      const qc = await prisma.quantCode.findFirst({
        where: { active: true, code: { startsWith: plain.slice(0, 24) } },
        select: { code: true, quant: { select: { number: true } } },
      });
      result.cz = null;
      result.quantCode = qc ? { quant: qc.quant.number } : null;
    }
  }
  res.json(result);
});

export default router;
