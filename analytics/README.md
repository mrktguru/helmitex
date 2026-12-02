# Аналитика Ozon — самостоятельное приложение

Юнит-экономика одного магазина Ozon: сводка, артикулы на 1 шт, карточка с ценами и акциями, настройки (себестоимость, налоги, маржа).
Это тот же модуль, что раздел «Аналитика» портала Helmitex, но со своим сервером, входом, базой и своей загрузкой данных из Ozon.
Одна установка = один магазин. Для второго магазина — вторая установка в другой папке с другим `.env`.

## Устройство

```
analytics/
  backend/     сервер: вход (src/auth.ts), клиенты Ozon (src/ozon.ts), воронка и реклама (src/funnel.ts), адаптер модуля (src/host.ts)
  frontend/    вход + оболочка вокруг AnalyticsApp
  deploy/      docker-compose, nginx (http / https), скрипты: сертификат, бэкап, таймеры
  scripts/     sync-module.mjs (копирует модуль из портала), deploy.sh
```

Код модуля один — в портале: `backend/src/modules/analytics` и `frontend/src/modules/analytics`.
Перед сборкой `scripts/sync-module.mjs` копирует его в `analytics/*/src/module/`. Эти копии не хранятся в git, править их бесполезно.
Модели `Ue*` в `backend/prisma/schema.prisma` должны совпадать с моделями модуля в схеме портала.

### Что приложение загружает из Ozon само

| Данные | Откуда | Таблица |
|---|---|---|
| Товары (SKU, артикул, название) | Seller `/v3/product/list` + `/v3/product/info/list` | кэш в памяти |
| Воронка по SKU и дню: показы, корзины, заказы, выручка | Seller `/v1/analytics/data` | `AnDaySku` |
| Реклама за клики по кампании, SKU и дню | Performance `/api/client/statistics/json` | `AnDayCampaign` |
| Начисления по статьям, «оплата за заказ», цены, акции | модуль | `Ue*` |

Загрузка идёт при старте и затем раз в 3 часа, на `HISTORY_DAYS` дней назад (по умолчанию 120).
Первая загрузка магазина занимает от нескольких минут до получаса, пока страницы могут быть пустыми.

**Premium Plus.** Показы, корзины и позиция в `/v1/analytics/data` доступны только с подпиской.
Без неё приложение само переходит на «заказы + выручка». Воронка тогда пустая, а экономика, начисления и реклама работают.
Состояние видно в `GET /api/health` → `funnel.limited`.

**Графики кластеров и отгрузок** в карточке есть только в портале: там их считает склад. Здесь этого блока нет.

## Что нужно от нового магазина

1. **Seller API.** Личный кабинет Ozon → Настройки → Seller API → новый ключ, получить `Client-Id` и `Api-Key`.
   - Для чтения достаточно роли только на чтение.
   - Кнопки «Обновить цену» и «Акции» в карточке требуют прав на цены и акции.
2. **Performance API.** performance.ozon.ru → Настройки → API: `client_id` и `client_secret`. Можно без него: тогда не будет рекламы по товарам.
3. **Домен.** Например, `analytics.<домен магазина>`, A-запись на IP сервера.

## Что нужно от сервера

- Linux с Docker и плагином `docker compose`, доступ по ssh-ключу.
- Порты 80 и 443 свободны. Если на сервере уже есть свой прокси, см. ниже «За общим прокси».
- 1 vCPU / 1 ГБ RAM хватает; диск — сотни МБ на год данных.

## Первая установка

```bash
# 1. С локальной машины: собрать и отправить (по умолчанию в /opt/ozon-analytics)
analytics/scripts/deploy.sh <ssh-хост>
#    → скрипт остановится и попросит создать .env

# 2. На сервере: настройки
ssh <ssh-хост>
cd /opt/ozon-analytics
cp .env.example .env && chmod 600 .env
nano .env        # DOMAIN, SHOP_NAME, POSTGRES_PASSWORD, JWT_SECRET (openssl rand -hex 32), ключи Ozon

# 3. С локальной машины: запуск
analytics/scripts/deploy.sh <ssh-хост>

# 4. На сервере: сертификат, таймеры, пользователь
cd /opt/ozon-analytics
./scripts/certbot-issue.sh admin@example.ru      # переключает nginx на https
sudo ./scripts/install-timers.sh                 # бэкап БД в 02:40, продление сертификата
docker compose exec api node dist/cli/user.js set user@example.ru 'пароль-от-8-символов'
```

Войти можно только по https: cookie сессии с флагом `Secure`. Без TLS войти не получится, кроме случая `COOKIE_SECURE=false` для локальной проверки.

После входа в «⚙ Настройки» задать себестоимость, налоговый режим и способ счёта маржи.

## Обновление

```bash
analytics/scripts/deploy.sh <ssh-хост>
```

Скрипт копирует свежий модуль из портала, проверяет сборку, отправляет код и пересобирает контейнер `api`.
Схема БД применяется при старте контейнера (`prisma db push`). Изменение, которое удаляет данные, не применится, и контейнер не стартует: так задумано.

## Несколько магазинов на одном сервере

Каждый магазин — отдельная папка и отдельный `.env` со своими `COMPOSE_PROJECT_NAME`, `DOMAIN`, портами и ключами:

```bash
analytics/scripts/deploy.sh <ssh-хост> /opt/ozon-analytics-shop2
```

Порты 80 и 443 может занять только одна установка. Остальным нужен общий прокси, см. ниже.

## За общим прокси

Если 80 и 443 на сервере уже заняты (как `/edge` на сервере портала Helmitex), есть два варианта:

- **Прокси пропускает TLS по SNI.** В `.env` указать `HTTP_BIND=127.0.0.1:7180`, `HTTPS_BIND=127.0.0.1:7543`. В прокси добавить домен с этими портами, затем выпустить сертификат как обычно.
- **Прокси сам снимает TLS.** В `.env` указать `NGINX_MODE=http`, `HTTP_BIND=127.0.0.1:7180` и оставить `COOKIE_SECURE=true`. Прокси шлёт `https://домен` → `http://127.0.0.1:7180`.

## Обслуживание

```bash
cd /opt/ozon-analytics
docker compose ps
docker compose logs -f api
docker compose exec api node dist/cli/user.js list
docker compose exec postgres psql -U analytics analytics
./scripts/backup.sh                     # внеочередной бэкап → backups/
curl -s https://<домен>/api/health      # БД, Performance API, состояние воронки
```

Восстановление: `gunzip -c backups/<файл>.sql.gz | docker compose exec -T postgres psql -U analytics analytics`.

## Локальный запуск

```bash
cd analytics/backend && cp ../deploy/.env.example .env   # DATABASE_URL=postgresql://..., COOKIE_SECURE=false, ключи Ozon
npm install && npx prisma db push && npm run dev          # API на :3200
cd ../frontend && npm install && npm run dev              # http://localhost:5174
```
