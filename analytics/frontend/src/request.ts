// Запросы к API приложения: cookie-сессия, заголовок против CSRF, понятный текст ошибки.
export class Unauthorized extends Error {}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch('/api' + path, {
    ...init,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', ...(init.headers as Record<string, string> ?? {}) },
  });
  if (res.status === 401) { onUnauthorized(); throw new Unauthorized('Нужно войти'); }
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: unknown };
    throw new Error(errorText(body.error) ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// Ошибка API — строка или результат zod flatten() { formErrors, fieldErrors }
function errorText(e: unknown): string | null {
  if (!e) return null;
  if (typeof e === 'string') return e;
  const z = e as { formErrors?: string[]; fieldErrors?: Record<string, string[]> };
  const parts = [...(z.formErrors ?? []), ...Object.entries(z.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v.join(', ')}`)];
  return parts.length ? `Проверка данных: ${parts.join('; ')}` : JSON.stringify(e);
}
