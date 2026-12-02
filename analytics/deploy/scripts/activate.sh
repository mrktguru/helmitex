#!/usr/bin/env bash
# Включить выпуск, уже загруженный в releases/<версия> (его кладёт release.sh с локальной машины).
#   scripts/activate.sh <версия>     — собрать, запустить, проверить; не поднялось — вернуть прежний выпуск
#   scripts/activate.sh --list       — какие выпуски есть и какой включён
# Включённый выпуск записан в .env (RELEASE=...): docker compose без аргументов поднимает именно его.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Нет .env: cp .env.example .env && chmod 600 .env, заполнить и повторить"; exit 2; }

current() { { grep -E '^RELEASE=' .env || true; } | tail -1 | cut -d= -f2-; }
set_release() { if grep -qE '^RELEASE=' .env; then sed -i "s|^RELEASE=.*|RELEASE=$1|" .env; else echo "RELEASE=$1" >> .env; fi; }

if [ "${1:-}" = "--list" ]; then
  cur="$(current)"
  for r in $(ls -1t releases 2>/dev/null); do [ "$r" = "$cur" ] && echo "* $r (включён)" || echo "  $r"; done
  exit 0
fi

NEW="${1:?Укажите версию: activate.sh <версия>}"
[ -d "releases/$NEW/backend" ] && [ -d "releases/$NEW/frontend" ] || { echo "Нет releases/$NEW — сначала загрузите выпуск (release.sh)"; exit 2; }
PREV="$(current)"

healthy() {
  for _ in $(seq 1 45); do
    if docker compose exec -T api node -e "fetch('http://localhost:3200/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1 \
       && [ "$(docker compose ps --status running -q nginx | wc -l)" -ge 1 ]; then return 0; fi
    sleep 2
  done
  return 1
}

echo "→ $PREV → $NEW"
set_release "$NEW"
if docker compose up -d --build --remove-orphans && healthy; then
  echo "✓ включён $NEW"
else
  echo "✗ $NEW не поднялся. Последние строки журнала:"
  docker compose logs --tail 40 api || true
  if [ -n "$PREV" ] && [ "$PREV" != "$NEW" ]; then
    echo "→ возвращаю $PREV"
    set_release "$PREV"
    docker compose up -d --remove-orphans && healthy && echo "✓ работает $PREV" || echo "✗ и $PREV не поднялся — нужна ручная проверка"
  fi
  exit 1
fi

# Храним 5 последних выпусков (и их образы); включённый не трогаем
PROJECT="$({ grep -E '^COMPOSE_PROJECT_NAME=' .env || true; } | cut -d= -f2-)"; PROJECT="${PROJECT:-ozon_analytics}"
for r in $(ls -1t releases | tail -n +6); do
  [ "$r" = "$NEW" ] && continue
  rm -rf "releases/$r"
  docker image rm "$PROJECT-api:$r" >/dev/null 2>&1 || true
done
