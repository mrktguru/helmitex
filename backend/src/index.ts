import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';

import authRouter from './routes/auth';
import usersRouter from './routes/users';
import projectsRouter from './routes/projects';
import templatesRouter from './routes/templates';
import czRouter from './routes/cz';
import batchesRouter from './routes/batches';
import stockRouter from './routes/stock';
import quantsRouter from './routes/quants';
import fboRouter from './routes/fbo';
import dashboardRouter from './routes/dashboard';
import adsRouter from './routes/ads';
import markingRouter from './routes/marking';
import wbRouter from './routes/wb';
import printRouter from './routes/print';
import ozonFbsRouter from './routes/ozonFbs';
import scannerRouter from './routes/scanner';
import { syncFbs } from './services/ozonFbs';
import { syncAllShipments } from './services/fbo';
import { startFboAuto } from './services/fboBatch';
import { ozonConfigured } from './services/ozon';
import { startAdsSync } from './services/ads';
import { startChartsSync } from './services/adsCharts';
import { startQueriesSync } from './services/adsQueries';
import { runAllBidders } from './services/bidder';
import { errorHandler } from './middleware/errorHandler';
import { authMiddleware } from './middleware/auth';
import { analytics } from './analyticsHost';

const app = express();

app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL ?? 'http://localhost:5173',
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

// Rate limit auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many requests, please try again later.' },
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Ошибки браузера (серый экран у пользователя): index.html и ErrorBoundary присылают сюда — смотреть в docker logs api
const clientErrLimiter = rateLimit({ windowMs: 60 * 1000, max: 10 });
app.post('/api/client-error', clientErrLimiter, (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const s = (v: unknown, n: number) => String(v ?? '').slice(0, n);
  console.warn('[client-error]', JSON.stringify({
    kind: s(b.kind, 40), message: s(b.message, 500), stack: s(b.stack, 2000), url: s(b.url, 300),
    ua: s(req.headers['user-agent'], 300), bundle: s(b.bundle, 100), w: Number(b.w) || 0,
  }));
  res.status(204).end();
});
app.use('/api/auth', authLimiter, authRouter);
app.use('/api/users', usersRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/projects', templatesRouter);
app.use('/api/projects', czRouter);
app.use('/api/stock', stockRouter);
app.use('/api/stock', quantsRouter);
app.use('/api/stock', printRouter);
app.use('/api/stock', fboRouter);
app.use('/api/stock', dashboardRouter);
app.use('/api/stock', markingRouter);
app.use('/api/stock', wbRouter);
app.use('/api/stock', ozonFbsRouter);
app.use('/api/ads', adsRouter);
app.use('/api/scanner', scannerRouter);
app.use('/api/analytics', authMiddleware, analytics.router);
app.use('/api', batchesRouter);

app.use(errorHandler);

const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

// Статусы FBO-поставок из Ozon — раз в 15 минут
if (ozonConfigured()) {
  setInterval(() => { syncAllShipments().catch((e) => console.warn('[fbo sync]', e)); }, 15 * 60_000);
  // Автопилот отправок FBO: черновики, бронь, грузоместа, стикеры
  startFboAuto();
  setInterval(() => { syncFbs().catch((e) => console.warn('[ozon fbs sync]', e.message)); }, 5 * 60_000);
  // Статистика рекламы и продаж за последние дни — раз в 3 часа
  // после каждого снимка (раз в 30 мин) — решения биддера по кампаниям, где он включён
  startAdsSync(runAllBidders);
  startChartsSync();
  startQueriesSync();
  // Аналитика: начисления по статьям и оплата за заказ по SKU — раз в 3 часа
  analytics.start();
}

export default app;
