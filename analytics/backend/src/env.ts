// Настройки из .env. Без обязательных — не стартуем, чтобы ошибка была видна сразу.
import 'dotenv/config';

function need(name: string): string {
  const v = process.env[name];
  if (!v) { console.error(`[env] нет ${name} в .env`); process.exit(1); }
  return v;
}

export const env = {
  port: Number(process.env.PORT ?? 3200),
  jwtSecret: need('JWT_SECRET'),
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  shopName: process.env.SHOP_NAME ?? 'Магазин Ozon',
  version: process.env.APP_VERSION ?? 'dev',
  ozonClientId: need('OZON_CLIENT_ID'),
  ozonApiKey: need('OZON_API_KEY'),
  perfClientId: process.env.OZON_PERF_CLIENT_ID ?? '',
  perfClientSecret: process.env.OZON_PERF_CLIENT_SECRET ?? '',
  /** Сколько дней истории держать загруженными (воронка, реклама, начисления) */
  historyDays: Math.min(Math.max(Number(process.env.HISTORY_DAYS ?? 120), 30), 365),
};
export const perfConfigured = () => !!(env.perfClientId && env.perfClientSecret);
