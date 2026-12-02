// Настройки из .env. Без обязательных — не стартуем, чтобы ошибка была видна сразу.
// Ключи Ozon здесь не хранятся: их вводят на экране «Подключение Ozon», они лежат в БД зашифрованными (credentials.ts).
import 'dotenv/config';

function need(name: string): string {
  const v = process.env[name];
  if (!v) { console.error(`[env] нет ${name} в .env`); process.exit(1); }
  return v;
}

const secretKey = need('SECRET_KEY');
if (!/^[0-9a-f]{64}$/i.test(secretKey)) { console.error('[env] SECRET_KEY — 64 hex-символа (openssl rand -hex 32)'); process.exit(1); }

export const env = {
  port: Number(process.env.PORT ?? 3200),
  jwtSecret: need('JWT_SECRET'),
  secretKey: Buffer.from(secretKey, 'hex'),
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  shopName: process.env.SHOP_NAME ?? 'Аналитика Ozon',
  version: process.env.APP_VERSION ?? 'dev',
  /** Сколько дней истории держать загруженными (воронка, реклама, начисления) */
  historyDays: Math.min(Math.max(Number(process.env.HISTORY_DAYS ?? 120), 30), 365),
};
