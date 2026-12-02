#!/usr/bin/env bash
# Продление сертификата (запускает таймер ozon-analytics-certbot) и перезагрузка nginx
set -euo pipefail
cd "$(dirname "$0")/.."
grep -q '^NGINX_MODE=https' .env || exit 0
docker run --rm \
  -v "$PWD/data/certbot/conf:/etc/letsencrypt" -v "$PWD/data/certbot/www:/var/www/certbot" \
  certbot/certbot renew --webroot -w /var/www/certbot --quiet
docker compose exec -T nginx nginx -s reload
