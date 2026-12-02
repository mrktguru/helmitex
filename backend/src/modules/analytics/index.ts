// Модуль «Аналитика»: юнит-экономика магазина Ozon.
// Подключение:  const analytics = createAnalytics(host);  app.use('/api/analytics', auth, analytics.router);  analytics.start();
import type { AnalyticsHost } from './types';
import { createStore } from './store';
import { createSync } from './sync';
import { createCatalog } from './catalog';
import { createService } from './service';
import { createRouter } from './routes';

export type { AnalyticsHost, FunnelDay, ProductRef, HostCharts, Actor } from './types';

export function createAnalytics(host: AnalyticsHost) {
  const store = createStore(host);
  const sync = createSync(host);
  const catalog = createCatalog(host);
  const service = createService(host, store, sync, catalog);
  const router = createRouter(host, store, sync, catalog, service);
  return { router, start: () => sync.start(), service, sync, store, catalog };
}
