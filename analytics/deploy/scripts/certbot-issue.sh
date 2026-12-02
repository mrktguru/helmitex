#!/usr/bin/env bash
# Выпуск сертификата Let's Encrypt для DOMAIN из .env и переключение nginx на HTTPS.
# Нужно: DNS домена указывает на этот сервер, порт 80 доходит до nginx приложения.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
: "${DOMAIN:?нет DOMAIN в .env}"
if [ -n "${1:-}" ]; then CONTACT=(-m "$1"); else CONTACT=(--register-unsafely-without-email); fi

mkdir -p data/certbot/conf data/certbot/www
docker compose up -d nginx
docker run --rm \
  -v "$PWD/data/certbot/conf:/etc/letsencrypt" -v "$PWD/data/certbot/www:/var/www/certbot" \
  certbot/certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" \
  --non-interactive --agree-tos "${CONTACT[@]}" --keep-until-expiring

sed -i 's/^NGINX_MODE=.*/NGINX_MODE=https/' .env
docker compose up -d --force-recreate nginx
echo "Готово: https://$DOMAIN"
