// Клиенты Ozon: Seller API и Performance API (реклама).
// Лимиты Ozon считаются на кабинет, поэтому все запросы идут через одну очередь.
import { creds, perfConfigured, sellerConfigured } from './credentials';

export interface SellerKeys { clientId: string; apiKey: string }
export interface PerfKeys { clientId: string; clientSecret: string }

export class OzonError extends Error {}
export class OzonRateLimitError extends OzonError {}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const gates = new Map<string, Promise<void>>();
function gate(bucket: string, intervalMs: number): Promise<void> {
  const prev = gates.get(bucket) ?? Promise.resolve();
  gates.set(bucket, prev.then(() => sleep(intervalMs)));
  return prev;
}
// аналитика у Ozon строже — не чаще раза в 1,2 с; остальное — раз в 120 мс
const isAnalytics = (path: string) => /^\/v[12]\/analytics\//.test(path);
// повторять можно чтение; изменения — только при 429 (Ozon их не выполнил)
const READ = /\/(list|get|info|stocks|data|count|status|prices|by-day|types)(\/|$)/;

const SELLER = 'https://api-seller.ozon.ru';

async function sellerCall<T>(method: 'GET' | 'POST', path: string, body?: unknown, keys?: SellerKeys): Promise<T> {
  const k = keys ?? (sellerConfigured() ? { clientId: creds()!.clientId, apiKey: creds()!.apiKey } : null);
  if (!k) throw new OzonError('Ozon не подключён: введите ключи Seller API на экране «Подключение Ozon»');
  let status = 0; let data: any = null;
  for (let attempt = 0; ; attempt++) {
    await gate('all', 120);
    if (isAnalytics(path)) await gate('analytics', 1200);
    status = 0; data = null;
    try {
      const res = await fetch(SELLER + path, {
        method,
        headers: { 'Client-Id': k.clientId, 'Api-Key': k.apiKey, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      });
      status = res.status;
      const text = await res.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 2000) }; }
    } catch (e: any) { data = { networkError: String(e?.message ?? e) }; }
    const retry = status === 429 || ((status === 0 || status >= 500) && (method === 'GET' || READ.test(path)));
    if (!retry || attempt >= 3) break;
    await sleep(1500 * 2 ** attempt + Math.random() * 500);
  }
  if (status === 429) throw new OzonRateLimitError(`Ozon: превышен лимит запросов (${path}). Подождите минуту и повторите.`);
  if (status < 200 || status >= 300) {
    const msg = data?.message ?? data?.error ?? data?.networkError ?? JSON.stringify(data)?.slice(0, 300);
    const e = new OzonError(`Ozon ${path}: ${status || 'нет связи'} ${msg ?? ''}`.trim());
    (e as any).status = status;
    throw e;
  }
  return data as T;
}

export const seller = <T = any>(path: string, body: unknown) => sellerCall<T>('POST', path, body);
export const sellerGet = <T = any>(path: string) => sellerCall<T>('GET', path);
/** Запрос с ключами, которые ещё не сохранены — проверка на экране подключения */
export const sellerWith = <T = any>(keys: SellerKeys, path: string, body: unknown) => sellerCall<T>('POST', path, body, keys);

// ───── Performance API ─────
const PERF = 'https://api-performance.ozon.ru';
let token: { value: string; until: number } | null = null;

async function fetchToken(k: PerfKeys): Promise<{ value: string; until: number }> {
  const res = await fetch(PERF + '/api/client/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: k.clientId, client_secret: k.clientSecret, grant_type: 'client_credentials' }),
  });
  const j = await res.json().catch(() => null) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !j?.access_token) throw new OzonError(`Performance API: не удалось получить токен (${res.status}) — проверьте client_id и client_secret`);
  return { value: j.access_token, until: Date.now() + ((j.expires_in ?? 1800) - 120) * 1000 };
}
/** Проверка ключей Performance до сохранения */
export async function checkPerf(k: PerfKeys): Promise<void> { await fetchToken(k); }
export function resetPerfToken() { token = null; }

async function perfToken(): Promise<string> {
  if (!perfConfigured()) throw new OzonError('Performance API не подключён: введите ключи на экране «Подключение Ozon»');
  if (token && Date.now() < token.until) return token.value;
  const c = creds()!;
  token = await fetchToken({ clientId: c.perfClientId, clientSecret: c.perfClientSecret });
  return token.value;
}

export async function perf<T = any>(method: 'GET' | 'POST', path: string, body?: unknown, raw = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(PERF + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await perfToken() },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (res.status === 401 && attempt === 0) { token = null; continue; }
    if (res.status === 429 && attempt < 4) { await sleep(3000 * (attempt + 1)); continue; }
    if (res.status >= 500 && method === 'GET' && attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
    if (!res.ok) {
      let msg: any = text.slice(0, 300);
      try { const d = JSON.parse(text); msg = d?.error ?? d?.message ?? msg; } catch { /* текст как есть */ }
      throw new OzonError(`Ozon Реклама ${path}: ${res.status} ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    }
    if (raw) return text as T;
    try { return (text ? JSON.parse(text) : null) as T; } catch { return { raw: text.slice(0, 2000) } as T; }
  }
}

// Асинхронный отчёт: запрос → UUID → ожидание → JSON
// У Ozon одновременно может строиться только один отчёт на кабинет — отчёты встают в очередь
let reportQueue: Promise<unknown> = Promise.resolve();
export function perfReport<T = any>(path: string, body: unknown): Promise<T> {
  const run = reportQueue.then(() => perfReportNow<T>(path, body));
  reportQueue = run.catch(() => {});
  return run;
}
async function perfReportNow<T>(path: string, body: unknown): Promise<T> {
  const { UUID } = await perf<{ UUID: string }>('POST', path, body);
  for (let i = 0; i < 90; i++) {
    const s = await perf<{ state: string; error?: string }>('GET', `/api/client/statistics/${UUID}`);
    if (s.state === 'OK') break;
    if (s.state === 'ERROR') throw new OzonError(`Ozon Реклама: отчёт не построен — ${s.error ?? 'ошибка'}`);
    await sleep(i < 5 ? 2000 : 5000);
  }
  return JSON.parse(await perf<string>('GET', `/api/client/statistics/report?UUID=${UUID}`, undefined, true)) as T;
}
