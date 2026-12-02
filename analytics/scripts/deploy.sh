#!/usr/bin/env bash
# Деплой «Аналитики Ozon» на сервер с локальной машины.
#   analytics/scripts/deploy.sh <ssh-хост> [папка на сервере, по умолчанию /opt/ozon-analytics]
# Первый раз: после деплоя создать <папка>/.env по .env.example (скрипт подскажет) и запустить ещё раз.
set -euo pipefail
HOST="${1:?Укажите ssh-хост: deploy.sh <host> [dir]}"
DIR="${2:-/opt/ozon-analytics}"
cd "$(dirname "$0")/.."

echo "→ модуль из портала"
node scripts/sync-module.mjs

echo "→ проверка бэкенда"
(cd backend && npm ci --no-audit --no-fund >/dev/null && npx prisma generate >/dev/null && npx tsc --noEmit)

echo "→ сборка фронтенда"
(cd frontend && npm ci --no-audit --no-fund >/dev/null && npx tsc && npx vite build >/dev/null)

echo "→ отправка на $HOST:$DIR"
ssh "$HOST" "mkdir -p '$DIR/app/backend' '$DIR/app/frontend/dist' '$DIR/data' '$DIR/backups'"
rsync -az --delete --exclude node_modules --exclude dist --exclude .env backend/ "$HOST:$DIR/app/backend/"
rsync -az --delete frontend/dist/ "$HOST:$DIR/app/frontend/dist/"
rsync -az --exclude .env deploy/ "$HOST:$DIR/"
ssh "$HOST" "chmod +x '$DIR'/scripts/*.sh"

if ! ssh "$HOST" "test -f '$DIR/.env'"; then
  echo
  echo "На сервере нет $DIR/.env. Создайте его и запустите деплой ещё раз:"
  echo "  ssh $HOST"
  echo "  cp $DIR/.env.example $DIR/.env && chmod 600 $DIR/.env && nano $DIR/.env"
  exit 1
fi

echo "→ сборка и запуск"
ssh "$HOST" "cd '$DIR' && docker compose up -d --build && docker compose ps"
echo "Готово."
