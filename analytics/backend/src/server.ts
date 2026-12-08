// «Аналитика Ozon» — самостоятельный сервер: вход, подключение Ozon, API модуля, фоновая загрузка данных Ozon.
import { env } from './env';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import prisma from './prisma';
import { AuthedRequest, authRouter, csrfGuard, requireAuth } from './auth';
import { loadCreds, perfConfigured, publicCreds, sellerConfigured } from './credentials';
import { createConnectionRouter } from './connection';
import { analytics } from './host';
import { ensureFunnel, funnelState, loadFunnelState, todayMsk } from './funnel';

const addDays = (s: string, k: number) => new Date(Date.parse(s + 'T00:00:00Z') + k * 86_400_000).toISOString().slice(0, 10);

// Загрузка из Ozon за всю историю: начисления и «оплата за заказ» (модуль), воронка и реклама за клики (funnel.ts)
function syncAll() {
  if (!sellerConfigured()) return;
  const to = todayMsk(), from = addDays(to, -(env.historyDays - 1));
  analytics.sync.ensureBg(from, to);
  ensureFunnel(from, to).catch((e) => console.warn('[funnel]', e.message));
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use('/api', csrfGuard);

app.get('/api/health', async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true, version: env.version, ozon: sellerConfigured(), perf: perfConfigured(), funnel: funnelState });
});
app.use('/api/auth', authRouter);
app.get('/api/me', requireAuth, (req: AuthedRequest, res) => {
  const c = publicCreds();
  res.json({ login: req.user!.login, shop: c.companyName ?? env.shopName, version: env.version, ozon: c.seller.configured });
});
app.use('/api/ozon/connection', requireAuth, createConnectionRouter(() => {
  for (const c of [analytics.catalog.products, analytics.catalog.prices, analytics.catalog.actions]) c.reset();
  syncAll();
}));
// Без ключей Ozon аналитике нечего показать — отвечаем понятно, а не ошибкой Ozon
app.use('/api/analytics', requireAuth, (_req, res, next) => {
  if (!sellerConfigured()) { res.status(409).json({ error: 'Ozon не подключён', code: 'OZON_NOT_CONNECTED' }); return; }
  next();
}, analytics.router);

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[api]', err);
  res.status(500).json({ error: err.message || 'Ошибка сервера' });
});

Promise.all([loadCreds(), loadFunnelState()]).then(() => {
  app.listen(env.port, () => {
    console.log(`[analytics] ${env.version}, API на :${env.port}, Ozon: ${sellerConfigured() ? 'подключён' : 'нет ключей'}, Performance: ${perfConfigured() ? 'да' : 'нет'}`);
    // Вместо analytics.start(): загрузка и модуля, и воронки — только когда Ozon подключён
    setTimeout(syncAll, 30_000);
    setInterval(syncAll, 3 * 3600_000);
    // вчера и сегодня — воронка и реклама каждые 30 минут, чтобы корзины и заказы дня не считались органикой до прихода рекламы
    setInterval(() => { if (sellerConfigured()) { const t = todayMsk(); ensureFunnel(addDays(t, -1), t).catch((e) => console.warn('[funnel]', e.message)); } }, 30 * 60_000);
  });
}).catch((e) => { console.error('[analytics] не загрузить настройки', e); process.exit(1); });
