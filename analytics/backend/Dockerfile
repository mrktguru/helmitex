# API «Аналитика Ozon». Модуль (src/module) уже скопирован из портала скриптом scripts/sync-module.mjs перед отправкой на сервер.
FROM node:20-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc && npm prune --omit=dev

ENV NODE_ENV=production
# Схема БД применяется при старте (таблицы только этого приложения), затем запускается API
CMD ["sh", "-c", "npx prisma db push --skip-generate && node dist/server.js"]
