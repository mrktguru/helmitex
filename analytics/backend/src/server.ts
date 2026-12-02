// «Аналитика Ozon» — самостоятельный сервер: вход, API модуля, фоновая загрузка данных Ozon.
import { env, perfConfigured } from './env';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import prisma from './prisma';
import { authRouter, csrfGuard, requireAuth } from './auth';
import { analytics } from './host';
import { ensureFunnel, funnelState, todayMsk } from './funnel';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use('/api', csrfGuard);

app.get('/api/health', async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true, version: env.version, perf: perfConfigured(), funnel: funnelState });
});
app.use('/api/auth', authRouter);
app.use('/api/analytics', requireAuth, analytics.router);

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[api]', err);
  res.status(500).json({ error: err.message || 'Ошибка сервера' });
});

const addDays = (s: string, k: number) => new Date(Date.parse(s + 'T00:00:00Z') + k * 86_400_000).toISOString().slice(0, 10);

app.listen(env.port, () => {
  console.log(`[analytics] ${env.version}, API на :${env.port}, магазин «${env.shopName}», Performance API: ${perfConfigured() ? 'да' : 'нет'}`);
  // Модуль сам догружает начисления и «оплату за заказ» раз в 3 часа
  analytics.start();
  // Воронку и рекламу за клики — тоже раз в 3 часа, за всю историю
  const tick = () => { const to = todayMsk(); ensureFunnel(addDays(to, -(env.historyDays - 1)), to).catch((e) => console.warn('[funnel]', e.message)); };
  setTimeout(tick, 30_000);
  setInterval(tick, 3 * 3600_000);
});
