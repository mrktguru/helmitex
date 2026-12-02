// Ключи Ozon: хранятся в БД (AnSecret) зашифрованными AES-256-GCM. Ключ шифрования — SECRET_KEY в .env сервера,
// поэтому дамп базы без .env ключей не раскрывает. В браузер ключи не отдаются — только маска.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import prisma from './prisma';
import { env } from './env';

export interface OzonCreds {
  clientId: string; apiKey: string;
  perfClientId: string; perfClientSecret: string;
  companyName: string | null;
  savedAt: string; savedBy: string | null;
}
const ROW = 'ozon';

function encrypt(text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', env.secretKey, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}
function decrypt(blob: string): string {
  const [v, iv, tag, data] = blob.split(':');
  if (v !== 'v1') throw new Error('неизвестный формат');
  const d = createDecipheriv('aes-256-gcm', env.secretKey, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

let cache: OzonCreds | null = null;

/** Загрузить из БД при старте */
export async function loadCreds(): Promise<void> {
  const row = await prisma.anSecret.findUnique({ where: { key: ROW } });
  if (!row) { cache = null; return; }
  try { cache = JSON.parse(decrypt(row.value)); } catch (e) {
    cache = null;
    console.error('[credentials] не расшифровать ключи Ozon — сменился SECRET_KEY? Введите ключи заново.', (e as Error).message);
  }
}
export const creds = () => cache;
export const sellerConfigured = () => !!(cache?.clientId && cache.apiKey);
export const perfConfigured = () => !!(cache?.perfClientId && cache.perfClientSecret);

export async function saveCreds(c: OzonCreds): Promise<void> {
  const value = encrypt(JSON.stringify(c));
  await prisma.anSecret.upsert({ where: { key: ROW }, create: { key: ROW, value }, update: { value } });
  cache = c;
}

const mask = (s: string) => (s ? `••••${s.slice(-4)}` : '');
/** Что можно показать в браузере */
export function publicCreds() {
  const c = cache;
  return {
    seller: { configured: sellerConfigured(), clientId: c?.clientId ?? '', apiKey: mask(c?.apiKey ?? '') },
    perf: { configured: perfConfigured(), clientId: mask(c?.perfClientId ?? ''), clientSecret: mask(c?.perfClientSecret ?? '') },
    companyName: c?.companyName ?? null,
    savedAt: c?.savedAt ?? null, savedBy: c?.savedBy ?? null,
  };
}
