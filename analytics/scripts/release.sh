#!/usr/bin/env bash
# Выпуски «Аналитики Ozon» на серверы-зеркала. Ядро — модуль в портале; зеркала получают только помеченные версии.
#
#   release.sh v1.4            — новой версии нет: поставить метку analytics-v1.4 на текущий коммит, отправить в git
#                                и выложить на все серверы из analytics/hosts. Версия уже есть: выложить её (так же — откат).
#   release.sh v1.4 shop2      — только на серверы, где в строке hosts есть «shop2»
#   release.sh status          — какая версия включена на каждом сервере
#   release.sh list            — все версии (метки)
#
# Каждый сервер собирает выпуск у себя, проверяет /api/health и при сбое сам возвращается на прежний (scripts/activate.sh).
set -euo pipefail
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HOSTS_FILE="$ROOT/analytics/hosts"
PATHS=(analytics backend/src/modules/analytics frontend/src/modules/analytics)
cd "$ROOT"

hosts() { # «ssh-хост папка» без комментариев; фильтр — подстрока строки
  [ -f "$HOSTS_FILE" ] || { echo "Нет $HOSTS_FILE — скопируйте analytics/hosts.example и впишите серверы" >&2; exit 2; }
  grep -vE '^\s*(#|$)' "$HOSTS_FILE" | { if [ -n "${1:-}" ]; then grep -F -- "$1"; else cat; fi; } || true
}

case "${1:-}" in
  ""|-h|--help) sed -n "2,11p" "$SELF"; exit 0 ;;
  list) git tag -l 'analytics-v*' --sort=-v:refname --format='%(refname:short)  %(creatordate:short)  %(subject)' | sed 's/^analytics-//'; exit 0 ;;
  status)
    while read -r host dir _; do
      printf '%-28s ' "$host:$dir"
      ssh -n -o ConnectTimeout=10 "$host" "grep -E '^RELEASE=' '$dir/.env' 2>/dev/null | cut -d= -f2- || true; cd '$dir' 2>/dev/null && docker compose ps --format '{{.Service}}={{.State}}' 2>/dev/null | tr '\n' ' '" | tr '\n' ' ' || printf 'нет связи'
      echo
    done < <(hosts "${2:-}")
    exit 0 ;;
esac

V="$1"; [[ "$V" == v* ]] || V="v$V"
[[ "$V" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || { echo "Версия — вида v1.4 или v1.4.2"; exit 2; }
TAG="analytics-$V"
TARGETS="$(hosts "${2:-}")"
[ -n "$TARGETS" ] || { echo "Нет серверов${2:+ по фильтру «$2»} в $HOSTS_FILE"; exit 2; }

if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "→ версия $V уже есть ($(git log -1 --format='%h %cs %s' "$TAG" | cut -c1-90)) — выкладываю её"
else
  # новая версия: только из сохранённого состояния — иначе на сервере окажется не то, что в git
  if [ -n "$(git status --porcelain -- "${PATHS[@]}")" ]; then
    echo "Есть несохранённые изменения в аналитике — сначала коммит:"; git status --short -- "${PATHS[@]}"; exit 2
  fi
  PREV_TAG="$(git tag -l 'analytics-v*' --sort=-v:refname | head -1)"
  echo "→ новая версия $V на $(git log -1 --format='%h %s' | cut -c1-80)"
  if [ -n "$PREV_TAG" ]; then
    echo "  изменения с ${PREV_TAG#analytics-}:"; git log --format='    %h %s' "$PREV_TAG..HEAD" -- "${PATHS[@]}" | cut -c1-110 | head -30
  fi
  read -r -p "Поставить метку и выложить? [y/N] " ok; [ "$ok" = y ] || exit 1
  git tag -a "$TAG" -m "Аналитика $V"
  git push -q origin "$TAG"
fi

# Сборка из метки во временной папке: локальные несохранённые правки в выпуск не попадают
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
git archive "$TAG" -- "${PATHS[@]}" | tar -x -C "$TMP"
node "$TMP/analytics/scripts/sync-module.mjs" >/dev/null
echo "→ проверка бэкенда"
(cd "$TMP/analytics/backend" && npm ci --no-audit --no-fund --loglevel=error >/dev/null && npx prisma generate >/dev/null && npx tsc --noEmit)
echo "→ сборка фронтенда"
(cd "$TMP/analytics/frontend" && npm ci --no-audit --no-fund --loglevel=error >/dev/null && npx tsc && npx vite build >/dev/null)

FAILED=()
while read -r host dir _; do
  echo; echo "══ $host:$dir"
  if ! {
    ssh -n "$host" "mkdir -p '$dir/releases/$V' '$dir/data' '$dir/backups'" &&
    rsync -az --delete --exclude node_modules --exclude dist --exclude .env "$TMP/analytics/backend/" "$host:$dir/releases/$V/backend/" &&
    rsync -az --delete "$TMP/analytics/frontend/dist/" "$host:$dir/releases/$V/frontend/" &&
    rsync -az --exclude .env "$TMP/analytics/deploy/" "$host:$dir/" &&
    ssh -n "$host" "chmod +x '$dir'/scripts/*.sh && '$dir/scripts/activate.sh' '$V'"
  }; then FAILED+=("$host:$dir"); fi
done <<< "$TARGETS"

echo
if [ ${#FAILED[@]} -eq 0 ]; then echo "✓ $V выложена на все серверы"; else echo "✗ не удалось: ${FAILED[*]}"; exit 1; fi
