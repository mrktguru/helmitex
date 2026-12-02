# Модуль «Аналитика» — юнит-экономика Ozon

Переносимый модуль: живёт в портале Helmitex, но не зависит от его кода. Подключается в другой проект (например, «Вещмешок») копированием трёх частей и одним адаптером.

Самостоятельное приложение на этом модуле (свой сервер, вход, база, загрузка воронки; один магазин Ozon на установку) — `analytics/` в корне репозитория, см. `analytics/README.md`. Модуль туда копируется перед сборкой, поэтому правки делаются только здесь.

## Что делает

- **Сводка магазина:** итог месяца к прошлому, куда уходят деньги, прибыль по дням, вся статистика по дням, неделям и месяцам. Две базы расчёта:
  - по заказам — прогноз сразу;
  - по начислениям — факт Ozon.
- **Артикулы:** экономика одной проданной штуки. Цена продажи и цена на сайте, комиссия, логистика, эквайринг, сборы, возвраты, подписки, план и факт ДРР, налог, прибыль, маржа, ROI, минимальная цена и максимальный ДРР для целевой маржи.
- **Карточка артикула.** Цена и параметры с кнопкой «Обновить»:
  - цена, зачёркнутая цена, ограничение для акций и стратегий, НДС;
  - себестоимость, с галочкой «обновить и в Ozon».

  Плюс сценарии цены с прогнозом спроса, акции продавца (участие и цена), автоматика Ozon, тарифы, графики по дням, кластеры и таблица по дням.
- **Настройки:**
  - себестоимость с датой начала действия;
  - налоги по периодам: УСН 6%, УСН 15%, УСН с НДС, ОСНО;
  - способ счёта маржи;
  - категории типов начислений Ozon.

## Откуда данные

| Данные | Источник | Кто загружает |
|---|---|---|
| Начисления по статьям (комиссия, логистика, сборы, подписки, компенсация скидки `bonus`) | Seller `/v1/finance/accrual/by-day` | модуль → `UeAccrual` |
| Оплата за заказ по SKU | Performance `/api/client/statistic/orders/generate/json` | модуль → `UeAdOrder` |
| Цены, тарифы, индекс цены, акции | Seller `/v5/product/info/prices`, `/v1/actions*` | модуль (кэш в памяти) |
| Воронка (показы, корзины, заказы) и реклама за клики по SKU и дню | Seller `/v1/analytics/data` + Performance statistics | **хозяин** (`host.funnel`) |
| Кластеры, остатки FBO, отгрузки | — | хозяин, необязательно (`host.charts`) |

Названия и коды типов начислений (`type_id`) модуль берёт из справочника Ozon `POST /v1/finance/accrual/types` ({} → `accrual_types[{id, name, description}]`; в документации метода нет). По коду назначается категория: `Acquiring` → эквайринг, `PremiumSubscription`/`AnalyticsPlus` → подписка (делится на 30 дней), `PayPerClick`/`Promotion` → реклама (уже учтена по SKU), остальное — сборы по товару или расходы магазина. Ручные правки в настройках главнее.

С 01.12.2026 Ozon не включает компенсацию скидки (`bonus`) в `sale_amount`. Модуль хранит её отдельно (`bonusExtra`) и считает комиссию так: `цена продавца − sale − bonusExtra − commission`. Поле `seller_price` приходит за одну штуку, `sale_amount` и `sale_price` — за всю строку.

## Как подключить в другом проекте

1. **Код.** Скопировать `backend/src/modules/analytics/` и `frontend/src/modules/analytics/`.
2. **База.** Добавить в `schema.prisma` модели `UeCost`, `UeSetting`, `UeAccrual`, `UeAdOrder`, `UeSyncDay`: блок «Модуль Аналитика» в конце схемы портала. Затем выполнить `prisma db push` или создать миграцию.
3. **Бэкенд: адаптер хозяина.** Образец — `backend/src/analyticsHost.ts` портала. Обязательные поля:

   ```ts
   const analytics = createAnalytics({
     prisma,
     seller: (path, body) => ozonPost(path, body),        // Seller API, POST
     sellerGet: (path) => ozonGet(path),                  // Seller API, GET
     perfReport: (path, body) => perfReport(path, body),  // Performance: UUID → JSON (необязательно)
     products: async () => [{ sku, offerId, name }],      // товары магазина
     funnel: async (skus, from, to) => [/* FunnelDay по SKU и дню */],
     actor: async (req) => ({ email }),                   // для журнала
     // необязательно: ensureFunnel, charts, log, journal
   });
   app.use('/api/analytics', authMiddleware, analytics.router);
   analytics.start(); // догрузка начислений и оплаты за заказ раз в 3 часа
   ```

   Если в проекте нет своей загрузки воронки, `funnel` можно реализовать прямо через `/v1/analytics/data`: метрики `hits_view`, `hits_view_search`, `hits_view_pdp`, `hits_tocart`, `ordered_units`, `revenue` в разрезе `sku` и `day`. Для этих метрик нужна подписка Premium Plus.
4. **Фронтенд.** Нужны React 18, react-router-dom 6, clsx и Tailwind с палитрой `brand`:

   ```tsx
   import { AnalyticsApp, createAnalyticsApi } from './modules/analytics';
   const api = createAnalyticsApi(myRequest, '/analytics'); // myRequest(path, init) → JSON, с авторизацией
   <Route path="analytics" element={<AnalyticsApp api={api} />} />
   ```

## API (`/api/analytics`)

- `GET /summary?from&to&gran=day|week|month&basis=orders|accr&scheme=all|FBO|FBS&month=YYYY-MM`
- `GET /skus?window=7|14|30&scheme`
- `GET /card/:sku?from&to&basis`
- `POST /card/:sku/update` — `{ price, oldPrice, minPrice, vat, cost, costFrom, costToOzon, adsPlan, target, autoAction, autoAdd }`
- `POST /card/:sku/action` — `{ actionId, on, price }`
- `GET|PUT /settings`
- `PUT /plan/:sku`
- `PUT|DELETE /cost/:sku`
- `POST /resync`
- `GET /status`
