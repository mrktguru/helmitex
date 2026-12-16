// Клиент API модуля «Аналитика». Хозяин передаёт свою функцию запроса (с авторизацией) и путь, где смонтирован роутер.
export type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
export type Basis = 'orders' | 'accr';
export type Scheme = 'all' | 'FBO' | 'FBS';

const qs = (o: Record<string, string | number | undefined | null>) =>
  Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');

export function createAnalyticsApi(request: Request, base = '/analytics') {
  const get = <T = any>(p: string) => request<T>(base + p);
  const send = <T = any>(method: string, p: string, body?: unknown) => request<T>(base + p, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  return {
    status: () => get('/status'),
    summary: (q: { from: string; to: string; gran: string; basis: Basis; scheme: Scheme; month?: string; win?: number; sku?: string | null }) => get(`/summary?${qs(q)}`),
    skus: (q: { window?: number; from?: string; to?: string; scheme: Scheme }) => get(`/skus?${qs(q)}`),
    card: (sku: string, q: { from: string; to: string; basis: Basis; win?: number }) => get(`/card/${sku}?${qs(q)}`),
    update: (sku: string, d: Record<string, unknown>) => send('POST', `/card/${sku}/update`, d),
    action: (sku: string, d: { actionId: number; on: boolean; price?: number | null }) => send('POST', `/card/${sku}/action`, d),
    settings: () => get('/settings'),
    saveSettings: (d: Record<string, unknown>) => send('PUT', '/settings', d),
    plan: (sku: string, d: { adsPlan?: number; target?: number }) => send('PUT', `/plan/${sku}`, d),
    setCost: (sku: string, d: { from: string; cost: number; toOzon?: boolean }) => send('PUT', `/cost/${sku}`, d),
    setVolume: (sku: string, liters: number | null) => send('PUT', `/volume/${sku}`, { liters }),
    deleteCost: (sku: string, from: string) => send('DELETE', `/cost/${sku}/${from}`),
    resync: (from: string, to: string) => send('POST', '/resync', { from, to }),
    // win — окно ставки рекламы за клики (7 / 14 / 30 дней), clicks: 0 — клики не в заказах
    orders: (q: { from: string; to: string; win?: number; clicks?: 0 | 1 }) => get(`/orders?${qs(q)}`),
    order: (posting: string, q: { win?: number; clicks?: 0 | 1 } = {}) => get(`/orders/${encodeURIComponent(posting)}?${qs(q)}`),
  };
}
export type AnalyticsApi = ReturnType<typeof createAnalyticsApi>;
