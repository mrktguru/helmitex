import { useAuthStore } from '../store/useAuthStore';

const BASE = '/api';

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = useAuthStore.getState().accessToken;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> ?? {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let res = await fetch(BASE + path, { ...options, headers, credentials: 'include' });

  // Try token refresh on 401
  if (res.status === 401) {
    const refreshRes = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'include' });
    if (refreshRes.ok) {
      const data = await refreshRes.json() as { accessToken: string };
      useAuthStore.getState().setAuth(data.accessToken, useAuthStore.getState().user!);
      headers['Authorization'] = `Bearer ${data.accessToken}`;
      res = await fetch(BASE + path, { ...options, headers, credentials: 'include' });
    } else {
      useAuthStore.getState().clearAuth();
      window.location.href = '/login';
      throw new Error('Session expired');
    }
  }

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

// Скачивание файла с авторизацией (PDF, CSV): fetch → blob → <a download>
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  if (!isTouch()) showToast('Готовлю файл…');
  try {
    const get = (token: string | null) => fetch(BASE + path, { headers: token ? { Authorization: `Bearer ${token}` } : {}, credentials: 'include' });
    let res = await get(useAuthStore.getState().accessToken);
    // истёк access-токен (15 мин) — обновляем и повторяем
    if (res.status === 401) {
      const r = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'include' });
      if (r.ok) {
        const data = await r.json() as { accessToken: string };
        useAuthStore.getState().setAuth(data.accessToken, useAuthStore.getState().user!);
        res = await get(data.accessToken);
      }
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    const cd = res.headers.get('Content-Disposition') ?? '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/);
    const name = m ? decodeURIComponent(m[1]) : fallbackName;
    // что за товар и сколько — сервер присылает для «Поделиться» (Telegram, MAX…)
    const share = res.headers.get('X-Share-Text');
    saveBlob(await res.blob(), name, share ? decodeURIComponent(share) : undefined);
  } catch (e) {
    document.getElementById('dl-toast')?.remove();
    throw e;
  }
}

// Плашка в углу (десктоп): «Готовлю файл…» → «Файл готов · Сохранить»
function showToast(text: string, link?: { href: string; name: string }): void {
  document.getElementById('dl-toast')?.remove();
  const t = document.createElement('div');
  t.id = 'dl-toast';
  t.className = 'fixed bottom-4 right-4 z-[100] max-w-sm bg-white border border-slate-200 rounded-xl shadow-xl p-3 text-sm flex items-center gap-3';
  const span = document.createElement('span');
  span.className = 'text-slate-700 break-all';
  span.textContent = text;
  t.appendChild(span);
  if (link) {
    const a = document.createElement('a');
    a.href = link.href; a.download = link.name;
    a.className = 'shrink-0 rounded-lg bg-brand-600 text-white px-3 py-1.5 font-medium';
    a.textContent = 'Сохранить';
    t.appendChild(a);
    const x = document.createElement('button');
    x.className = 'shrink-0 text-slate-400 hover:text-slate-600';
    x.textContent = '✕';
    x.onclick = () => t.remove();
    t.appendChild(x);
  }
  document.body.appendChild(t);
}

// Телефон/планшет: программный клик после await браузеры блокируют — показываем панель с кнопками
const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

export function saveBlob(blob: Blob, name: string, text?: string): void {
  const url = URL.createObjectURL(blob);
  if (!isTouch()) {
    // ссылка должна быть в документе — иначе часть браузеров (Яндекс на Windows) игнорирует программный клик
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // запасной путь: если браузер всё же не начал скачивание — ручной клик по «Сохранить» срабатывает всегда
    showToast(`Файл готов: ${name}`, { href: url, name });
    const toast = document.getElementById('dl-toast');
    setTimeout(() => { if (document.getElementById('dl-toast') === toast) toast?.remove(); }, 20_000);
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
    return;
  }
  document.getElementById('dl-sheet')?.remove();
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  const canShare = !!navigator.canShare?.({ files: [file] });
  const size = blob.size > 1e6 ? `${(blob.size / 1e6).toFixed(1)} МБ` : `${Math.max(1, Math.round(blob.size / 1e3))} КБ`;
  const wrap = document.createElement('div');
  wrap.id = 'dl-sheet';
  wrap.className = 'fixed inset-0 z-[100] bg-black/40 flex items-end sm:items-center justify-center p-3';
  const btn = 'block w-full text-center rounded-xl py-3 text-base font-medium';
  wrap.innerHTML = `
    <div class="w-full max-w-md bg-white rounded-2xl p-4 space-y-2 shadow-xl">
      <div class="text-sm text-slate-500">Файл готов · ${size}</div>
      <div class="font-semibold break-all pb-1"></div>
      <div data-t class="text-sm text-slate-600 whitespace-pre-line pb-1"></div>
      ${canShare ? `<button data-a="share" class="${btn} bg-brand-600 text-white">Поделиться / сохранить в «Файлы»</button>` : ''}
      <a data-a="save" class="${btn} ${canShare ? 'bg-slate-100 text-slate-800' : 'bg-brand-600 text-white'}">Скачать</a>
      <a data-a="open" target="_blank" rel="noopener" class="${btn} bg-slate-100 text-slate-800">Открыть в браузере</a>
      <button data-a="close" class="${btn} text-slate-500">Закрыть</button>
    </div>`;
  (wrap.querySelector('.font-semibold') as HTMLElement).textContent = name;
  (wrap.querySelector('[data-t]') as HTMLElement).textContent = text ?? '';
  const save = wrap.querySelector('[data-a=save]') as HTMLAnchorElement;
  save.href = url; save.download = name;
  (wrap.querySelector('[data-a=open]') as HTMLAnchorElement).href = url;
  const close = () => { wrap.remove(); setTimeout(() => URL.revokeObjectURL(url), 60_000); };
  wrap.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('[data-a]')?.getAttribute('data-a');
    if (e.target === wrap || a === 'close') close();
    if (a === 'share') navigator.share({ files: [file], title: name, ...(text ? { text } : {}) }).then(close).catch(() => undefined);
    if (a === 'save' || a === 'open') setTimeout(close, 500);
  });
  document.body.appendChild(wrap);
}

// Загрузка файла формой (multipart) с авторизацией
export async function uploadForm<T>(path: string, file: File): Promise<T> {
  const token = useAuthStore.getState().accessToken;
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(BASE + path, { method: 'POST', body: fd, headers: token ? { Authorization: `Bearer ${token}` } : {}, credentials: 'include' });
  const body = await res.json().catch(() => ({})) as any;
  if (!res.ok) throw new Error(errorText(body.error) ?? `HTTP ${res.status}`);
  return body as T;
}

export const api = {
  // Auth
  login: (login: string, password: string) =>
    request<{ accessToken: string; user: { id: string; email: string; role: 'ADMIN' | 'OPERATOR' } }>(
      '/auth/login', { method: 'POST', body: JSON.stringify({ login, password }) }
    ),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),

  // Projects
  getProjects: () => request<any[]>('/projects'),
  createProject: (name: string) => request<any>('/projects', { method: 'POST', body: JSON.stringify({ name }) }),
  getProject: (id: string) => request<any>(`/projects/${id}`),
  deleteProject: (id: string) => request<any>(`/projects/${id}`, { method: 'DELETE' }),
  copyProject: (id: string, name: string) =>
    request<any>(`/projects/${id}/copy`, { method: 'POST', body: JSON.stringify({ name }) }),

  // Templates
  getTemplate: (projectId: string) => request<any>(`/projects/${projectId}/template`),
  saveTemplate: (projectId: string, data: any) =>
    request<any>(`/projects/${projectId}/template`, { method: 'PUT', body: JSON.stringify(data) }),

  // CZ
  getCzStats: (projectId: string) => request<{ total: number; used: number; pending: number }>(`/projects/${projectId}/cz/stats`),

  // Batches
  getBatches: (projectId: string, limit = 10, offset = 0) =>
    request<{ items: any[]; total: number }>(`/projects/${projectId}/batches?limit=${limit}&offset=${offset}`),
  createBatch: (projectId: string, batchSize: number) =>
    request<{ outputBatchId: string; jobId: string }>(`/projects/${projectId}/batches`, {
      method: 'POST',
      body: JSON.stringify({ batchSize }),
    }),
  deleteBatch: (batchId: string) =>
    request<{ ok: true }>(`/batches/${batchId}`, { method: 'DELETE' }),
  getBatchStatus: (batchId: string) => request<{ status: string; downloadUrl?: string }>(`/batches/${batchId}/status`),

  // Stock
  getItems: (type?: string, archived = false) =>
    request<any[]>(`/stock/items?${new URLSearchParams({ ...(type ? { type } : {}), ...(archived ? { archived: '1' } : {}) })}`),
  createItem: (data: { type: string; kind?: string | null; name: string; unit: string; minStock?: number | null; noStock?: boolean }) =>
    request<any>('/stock/items', { method: 'POST', body: JSON.stringify(data) }),
  updateItem: (id: string, data: Partial<{ name: string; kind: string | null; unit: string; minStock: number | null; noStock: boolean; archived: boolean; recipeId: string | null }>) =>
    request<any>(`/stock/items/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  getBalances: (params: { type?: string; itemId?: string } = {}) =>
    request<any[]>(`/stock/balances?${new URLSearchParams(params as Record<string, string>)}`),
  getMoves: (params: { lotId?: string; limit?: number } = {}) =>
    request<any[]>(`/stock/moves?${new URLSearchParams(params as Record<string, string>)}`),
  getDocs: (type?: string) => request<any[]>(`/stock/docs${type ? `?type=${type}` : ''}`),
  getDoc: (id: string) => request<any>(`/stock/docs/${id}`),
  createDoc: (data: any, post = false) =>
    request<any>(`/stock/docs${post ? '?post=1' : ''}`, { method: 'POST', body: JSON.stringify(data) }),
  updateDoc: (id: string, data: any) =>
    request<any>(`/stock/docs/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  postDoc: (id: string) => request<{ ok: true }>(`/stock/docs/${id}/post`, { method: 'POST' }),
  cancelDoc: (id: string, releaseCodes = false) =>
    request<{ ok: true }>(`/stock/docs/${id}/cancel`, { method: 'POST', body: JSON.stringify({ releaseCodes }) }),
  getQuantTypes: () => request<any[]>('/stock/quant-types'),
  getDashboard: () => request<any>('/stock/dashboard'),
  getCzProjects: () => request<{ id: string; name: string; hasCzArea: boolean; freeCodes: number }[]>('/stock/cz-projects'),
  getItem: (id: string) => request<any>(`/stock/items/${id}`),
  getMarking: () => request<any[]>('/stock/marking'),
  getMarkingItem: (itemId: string) => request<any>(`/stock/marking/${itemId}`),
  getMarkingQueue: () => request<any[]>('/stock/marking/queue'),
  getCzImports: () => request<any[]>('/stock/marking/imports'),
  assignCzImport: (id: string, gtin: string, itemId: string) =>
    request<any>(`/stock/marking/imports/${id}/assign`, { method: 'POST', body: JSON.stringify({ gtin, itemId }) }),
  setGtin: (itemId: string, gtin: string) => request<any>(`/stock/marking/${itemId}/gtin`, { method: 'PUT', body: JSON.stringify({ gtin }) }),
  getPrintCalib: () => request<{ dxMm: number; dyMm: number; scalePct: number }>('/stock/print/calibration'),
  setPrintCalib: (c: { dxMm: number; dyMm: number; scalePct: number }) =>
    request<{ dxMm: number; dyMm: number; scalePct: number }>('/stock/print/calibration', { method: 'PUT', body: JSON.stringify(c) }),
  ozonFbsState: () => request<any>('/stock/ozon-fbs/state'),
  ozonFbsSync: () => request<any>('/stock/ozon-fbs/sync', { method: 'POST' }),
  ozonFbsSyncStatus: () => request<any[]>('/stock/ozon-fbs/sync-status'),
  adsSyncStatus: () => request<any[]>('/ads/sync-status'),
  ozonFbsShip: (body: { postingNumbers: string[]; kind: 'quant' | 'multi' | 'manual' | 'bag'; quantTypeId?: string | null; limit?: number | null; labels: boolean; carriage: boolean; reserve?: string[] }) =>
    request<any>('/stock/ozon-fbs/ship', { method: 'POST', body: JSON.stringify(body) }),
  ozonFbsWriteOff: () => request<any>('/stock/ozon-fbs/write-off', { method: 'POST' }),
  ozonFbsBatchLabels: (id: string, size: 'small' | 'big' = 'small') =>
    request<any>(`/stock/ozon-fbs/batches/${id}/labels`, { method: 'POST', body: JSON.stringify({ size }) }),
  ozonFbsCarriage: (batchIds: string[]) => request<any>('/stock/ozon-fbs/carriage', { method: 'POST', body: JSON.stringify({ batchIds }) }),
  wbStatus: () => request<{ configured: boolean }>('/stock/wb/status'),
  wbSupplies: () => request<any[]>('/stock/wb/supplies'),
  wbCreateSupply: (name: string) => request<{ id: string }>('/stock/wb/supplies', { method: 'POST', body: JSON.stringify({ name }) }),
  wbNewOrders: () => request<any[]>('/stock/wb/new-orders'),
  wbMapArticle: (article: string, itemId: string) => request<any>('/stock/wb/map-article', { method: 'POST', body: JSON.stringify({ article, itemId }) }),
  wbSupply: (id: string, sync = false) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}${sync ? '?sync=1' : ''}`),
  wbAddOrders: (id: string, ids: string[]) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/orders`, { method: 'POST', body: JSON.stringify({ ids }) }),
  wbAssign: (id: string, mode: 'fresh' | 'loose') =>
    request<{ notes: string[]; printed: number }>(`/stock/wb/supplies/${encodeURIComponent(id)}/assign`, { method: 'POST', body: JSON.stringify({ mode }) }),
  wbScan: (id: string, code: string, orderId?: string) =>
    request<{ orderId: string }>(`/stock/wb/supplies/${encodeURIComponent(id)}/scan`, { method: 'POST', body: JSON.stringify({ code, orderId }) }),
  wbDetach: (id: string, orderId: string) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/orders/${orderId}/detach`, { method: 'POST' }),
  wbSendMeta: (id: string) => request<{ sent: number; errors: string[]; remaining: number }>(`/stock/wb/supplies/${encodeURIComponent(id)}/send-meta`, { method: 'POST' }),
  wbRefreshMeta: (id: string) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/refresh-meta`, { method: 'POST' }),
  wbResendRejected: (id: string) =>
    request<{ reset: number; sent: number; errors: string[]; remaining: number }>(`/stock/wb/supplies/${encodeURIComponent(id)}/resend-rejected`, { method: 'POST' }),
  wbResetErrors: (id: string) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/reset-errors`, { method: 'POST' }),
  wbTrbx: (id: string) => request<{ id: string }[]>(`/stock/wb/supplies/${encodeURIComponent(id)}/trbx`),
  wbAddTrbx: (id: string, amount: number) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/trbx`, { method: 'POST', body: JSON.stringify({ amount }) }),
  wbDeleteTrbx: (id: string, ids: string[]) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/trbx`, { method: 'DELETE', body: JSON.stringify({ ids }) }),
  wbShippingPoints: (city: string, cargoType = 1) => request<any[]>(`/stock/wb/shipping-points?city=${encodeURIComponent(city)}&cargoType=${cargoType}`),
  wbShippingDefaults: () => request<any>('/stock/wb/shipping-defaults'),
  wbSetShipping: (id: string, data: any) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/shipping`, { method: 'PATCH', body: JSON.stringify(data) }),
  wbDeliver: (id: string, writeOff: boolean) =>
    request<{ ok: true; stockError: string | null }>(`/stock/wb/supplies/${encodeURIComponent(id)}/deliver`, { method: 'POST', body: JSON.stringify({ writeOff }) }),
  wbWriteOff: (id: string) => request<any>(`/stock/wb/supplies/${encodeURIComponent(id)}/write-off`, { method: 'POST' }),
  getMarkingHistory: () => request<any[]>('/stock/marking/history'),
  markLot: (lotId: string, count: number) =>
    request<{ docId: string; outputBatchId: string }>(`/stock/marking/lots/${lotId}/mark`, { method: 'POST', body: JSON.stringify({ count }) }),
  enableMarking: (itemId: string, projectId?: string) =>
    request<any>(`/stock/marking/${itemId}/enable`, { method: 'POST', body: JSON.stringify({ projectId }) }),
  importOzonProducts: (products: { offerId: string; name: string }[]) =>
    request<{ created: number; ids: string[]; notFound: string[] }>('/stock/ozon/import-products', { method: 'POST', body: JSON.stringify({ products }) }),
  // Ozon / FBO
  getOzonSettings: () => request<{ configured: boolean; defaults: any }>('/stock/ozon/settings'),
  saveOzonSettings: (data: any) => request<any>('/stock/ozon/settings', { method: 'PUT', body: JSON.stringify(data) }),
  getOzonClusters: () => request<{ id: string; name: string; country: string }[]>('/stock/ozon/clusters'),
  searchOzonDropoff: (search: string) => request<any[]>(`/stock/ozon/dropoff?search=${encodeURIComponent(search)}`),
  getOzonLastDropoff: () => request<any>('/stock/ozon/last-dropoff'),
  getOzonProducts: () => request<{ offerId: string; name: string }[]>('/stock/ozon/products'),
  setSpecOzon: (itemId: string, ozonOfferId: string | null) =>
    request<{ updated: number; notFound: string[] }>(`/stock/specs/${itemId}/ozon`, { method: 'PUT', body: JSON.stringify({ ozonOfferId }) }),
  syncOzonSkus: () => request<{ updated: number; notFound: string[] }>('/stock/ozon/sync-skus', { method: 'POST' }),
  getFboDemand: (refresh = false) => request<any>(`/stock/fbo/demand${refresh ? '?refresh=1' : ''}`),
  createFboPlan: (items: { clusterId: string; clusterName: string; quantTypeId: string; count: number }[]) =>
    request<any>('/stock/fbo/plan', { method: 'POST', body: JSON.stringify({ items }) }),
  getFboList: (active = false) => request<any[]>(`/stock/fbo${active ? '?active=1' : ''}`),
  syncFboAll: () => request<any>('/stock/fbo/sync-all', { method: 'POST' }),
  getFbo: (id: string) => request<any>(`/stock/fbo/${id}`),
  createFbo: (data: any) => request<any>('/stock/fbo', { method: 'POST', body: JSON.stringify(data) }),
  fboDraft: (id: string, data: any) => request<any>(`/stock/fbo/${id}/draft`, { method: 'POST', body: JSON.stringify(data) }),
  fboTimeslots: (id: string, storageWarehouseId?: string, week = 0) =>
    request<{ timezone: string | null; fetchedAt?: string; week: number; weeks: number; from: string; to: string; days: { date: string; slots: { from: string; to: string }[] }[] }>(
      `/stock/fbo/${id}/timeslots?week=${week}${storageWarehouseId ? `&storageWarehouseId=${storageWarehouseId}` : ''}`),
  fboBook: (id: string, data: any) => request<any>(`/stock/fbo/${id}/book`, { method: 'POST', body: JSON.stringify(data) }),
  fboAction: (id: string, action: 'cargoes' | 'labels' | 'ship' | 'cancel' | 'sync' | 'trim' | 'return') =>
    request<any>(`/stock/fbo/${id}/${action}`, { method: 'POST' }),
  fboLog: (id: string) => request<any[]>(`/stock/fbo/${id}/log`),
  fboAuto: (id: string) => request<any>(`/stock/fbo/${id}/auto`, { method: 'POST' }),
  getFboBatch: (id: string) => request<any>(`/stock/fbo/batches/${id}`),
  fboBatchDrafts: (id: string, shipmentIds?: string[]) =>
    request<any>(`/stock/fbo/batches/${id}/drafts`, { method: 'POST', body: JSON.stringify({ shipmentIds }) }),
  fboBatchPlace: (id: string, place: any) => request<any>(`/stock/fbo/batches/${id}/place`, { method: 'PUT', body: JSON.stringify(place) }),
  fboBatchBook: (id: string, items: { shipmentId: string; from: string; to: string; storageWarehouseId?: string | null; storageName?: string | null }[]) =>
    request<any>(`/stock/fbo/batches/${id}/book`, { method: 'POST', body: JSON.stringify({ items }) }),
  saveQuantType: (id: string | null, data: any) =>
    request<any>(id ? `/stock/quant-types/${id}` : '/stock/quant-types', { method: id ? 'PUT' : 'POST', body: JSON.stringify(data) }),
  assembleQuants: (data: any) => request<any>('/stock/quant-docs', { method: 'POST', body: JSON.stringify(data) }),
  getQuantDoc: (id: string) => request<any>(`/stock/quant-docs/${id}`),
  getQuants: (params: { status?: string; typeId?: string; q?: string } = {}) =>
    request<any[]>(`/stock/quants?${new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][])}`),
  getQuant: (id: string) => request<any>(`/stock/quants/${id}`),
  removeQuants: (ids: string[], mode: 'WRITEOFF' | 'UNPACK', reason: string) =>
    request<any>('/stock/quants/remove', { method: 'POST', body: JSON.stringify({ ids, mode, reason }) }),
  replaceQuantCode: (quantId: string, quantCodeId: string) =>
    request<{ outputBatchId: string }>(`/stock/quants/${quantId}/replace-code`, { method: 'POST', body: JSON.stringify({ quantCodeId }) }),
  deleteDoc: (id: string) => request<{ ok: true }>(`/stock/docs/${id}`, { method: 'DELETE' }),
  getRecipes: () => request<any[]>('/stock/recipes'),
  getSemis: () => request<any[]>('/stock/semis'),
  saveRecipe: (id: string | null, data: any) =>
    request<any>(id ? `/stock/recipes/${id}` : '/stock/recipes', { method: id ? 'PUT' : 'POST', body: JSON.stringify(data) }),
  deleteRecipe: (id: string) => request<any>(`/stock/recipes/${id}`, { method: 'DELETE' }),
  getSpecs: () => request<any[]>('/stock/specs'),
  saveSpec: (itemId: string, data: any) =>
    request<any>(`/stock/specs/${itemId}`, { method: 'PUT', body: JSON.stringify(data) }),
  getBarrels: () => request<any[]>('/stock/barrels'),
  getFillPlan: (data: { sourceLotId: string; outputs: { itemId: string; qty: number }[] }) =>
    request<any>('/stock/fill/plan', { method: 'POST', body: JSON.stringify(data) }),
  getMixPlan: (itemId: string, qty: number) =>
    request<any>(`/stock/mix/plan?${new URLSearchParams({ itemId, qty: String(qty) })}`),

  // Тестовая вкладка сканера
  scannerLookup: (code: string) => request<any>(`/scanner/lookup?${new URLSearchParams({ code })}`),

  // Аналитика рекламы
  adsStatus: () => request<{ seller: boolean; perf: boolean; lastDay: string }>('/ads/status'),
  adsProducts: (from: string, to: string, refresh = false) =>
    request<{ from: string; to: string; products: any[]; sync: any[] }>(`/ads/products?${new URLSearchParams({ from, to, ...(refresh ? { refresh: '1' } : {}) })}`),
  adsReport: (sku: string, from: string, to: string, refresh = false) =>
    request<any>(`/ads/report/${sku}?${new URLSearchParams({ from, to, ...(refresh ? { refresh: '1' } : {}) })}`),
  adsCharts: (sku: string, from: string, to: string, refresh = false) =>
    request<any>(`/ads/charts/${sku}?${new URLSearchParams({ from, to, ...(refresh ? { refresh: '1' } : {}) })}`),
  adsCartLag: (sku: string, days: number) => request<any>(`/ads/cart-lag/${sku}?days=${days}`),
  adsQueries: (sku: string, from: string, to: string) => request<any>(`/ads/queries/${sku}?${new URLSearchParams({ from, to })}`),
  adsExperiments: (sku: string) => request<any[]>(`/ads/experiments?${new URLSearchParams({ sku })}`),
  adsExperimentPreview: (start: string, blockDays: number, pairs: number, first?: 'ON' | 'OFF' | null) => request<{ from: string; to: string; mode: 'ON' | 'OFF' }[]>(`/ads/experiments/preview?${new URLSearchParams({ start, blockDays: String(blockDays), pairs: String(pairs), ...(first ? { first } : {}) })}`),
  adsExperimentCreate: (d: any) => request<any>('/ads/experiments', { method: 'POST', body: JSON.stringify(d) }),
  adsExperimentStop: (id: string) => request<{ ok: true }>(`/ads/experiments/${id}/stop`, { method: 'POST', body: '{}' }),
  adsStockAnchor: (sku: string, date: string | null) => request<{ ok: true }>(`/ads/stock-anchor/${sku}`, { method: 'PUT', body: JSON.stringify({ date }) }),
  adsCampaignState: (id: string, on: boolean) => request<{ ok: true }>(`/ads/campaigns/${id}/state`, { method: 'POST', body: JSON.stringify({ on }) }),
  adsCampaignBid: (id: string, sku: string, bid: number) => request<{ ok: true }>(`/ads/campaigns/${id}/bid`, { method: 'PUT', body: JSON.stringify({ sku, bid }) }),
  adsCampaignBudget: (id: string, data: { weeklyBudget?: number | null; dailyBudget?: number | null }) =>
    request<{ ok: true }>(`/ads/campaigns/${id}/budget`, { method: 'PATCH', body: JSON.stringify(data) }),
  adsCreateCampaign: (data: { title: string; placement: string; strategy?: 'NO_AUTO_STRATEGY' | 'TARGET_BIDS' | 'MAX_CLICKS'; fromDate?: string | null; toDate?: string | null; weeklyBudget?: number | null; dailyBudget?: number | null; skus: { sku: string; bid: number }[]; activate: boolean; bidder?: { targetCpo: number } | null }) =>
    request<{ id: string; activated: boolean; activateError: string | null }>('/ads/campaigns', { method: 'POST', body: JSON.stringify(data) }),
  adsSelected: (sku: string, on: boolean) => request<{ ok: true }>(`/ads/selected/${sku}`, { method: 'POST', body: JSON.stringify({ on }) }),
  adsSelectedBid: (sku: string, bid: number) => request<{ ok: true }>(`/ads/selected/${sku}/bid`, { method: 'PUT', body: JSON.stringify({ bid }) }),
  adsPrice: (sku: string, data: { price?: number | null; oldPrice?: number | null; minPrice?: number | null }) =>
    request<{ ok: true }>(`/ads/price/${sku}`, { method: 'PUT', body: JSON.stringify(data) }),
  adsActionPrice: (sku: string, actionId: number, actionPrice: number) =>
    request<{ ok: true }>(`/ads/action-price/${sku}`, { method: 'PUT', body: JSON.stringify({ actionId, actionPrice }) }),
  adsJournalAdd: (data: { sku: string | null; at: string; kind: string; text: string }) =>
    request<any>('/ads/journal', { method: 'POST', body: JSON.stringify(data) }),
  adsJournalDelete: (id: string) => request<{ ok: true }>(`/ads/journal/${id}`, { method: 'DELETE' }),
  adsIntraday: (id: string, day: string, step: 30 | 60 | 180) => request<any>(`/ads/campaigns/${id}/intraday?${new URLSearchParams({ day, step: String(step) })}`),
  adsBidder: (id: string) => request<any>(`/ads/bidder/${id}`),
  adsBidderSave: (id: string, data: any) => request<any>(`/ads/bidder/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  adsBidderPreview: (id: string) => request<any>(`/ads/bidder/${id}/preview`, { method: 'POST' }),

  // Users (admin)
  getUsers: () => request<any[]>('/users'),
  createUser: (data: { email: string; password: string; role: 'ADMIN' | 'OPERATOR' }) =>
    request<any>('/users', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: (id: string, data: Partial<{ role: string }>) =>
    request<any>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteUser: (id: string) => request<any>(`/users/${id}`, { method: 'DELETE' }),
};
