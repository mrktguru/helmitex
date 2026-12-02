#!/usr/bin/env bash
# Дамп БД в backups/ (хранятся последние 14). Запускает таймер ozon-analytics-backup.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
# значение из .env (файл не выполняется: в значениях бывают пробелы)
envv() { { grep -E "^$1=" .env || true; } | tail -1 | cut -d= -f2-; }
POSTGRES_USER="$(envv POSTGRES_USER)"; POSTGRES_DB="$(envv POSTGRES_DB)"
mkdir -p backups
f="backups/analytics_$(date -u +%Y%m%d_%H%M).sql.gz"
docker compose exec -T postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$f"
ls -1t backups/analytics_*.sql.gz | tail -n +15 | xargs -r rm --
echo "$f"
