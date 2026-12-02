#!/usr/bin/env bash
# Таймеры systemd: ежедневный бэкап БД и продление сертификата. Имена — с COMPOSE_PROJECT_NAME, чтобы на одном сервере жили несколько магазинов.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="$PWD"
# значение из .env (файл не выполняется: в значениях бывают пробелы)
envv() { { grep -E "^$1=" .env || true; } | tail -1 | cut -d= -f2-; }
NAME="$(envv COMPOSE_PROJECT_NAME)"; NAME="${NAME:-ozon_analytics}"; NAME="${NAME//_/-}"

unit() { # имя, описание, команда, расписание
  cat > "/etc/systemd/system/$1.service" <<EOF
[Unit]
Description=$2
After=docker.service

[Service]
Type=oneshot
ExecStart=$3
EOF
  cat > "/etc/systemd/system/$1.timer" <<EOF
[Unit]
Description=$2

[Timer]
OnCalendar=$4
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF
}
unit "$NAME-backup" "Бэкап БД $NAME" "$DIR/scripts/backup.sh" "*-*-* 02:40:00"
unit "$NAME-certbot" "Продление сертификата $NAME" "$DIR/scripts/certbot-renew.sh" "*-*-* 03,15:10:00"
systemctl daemon-reload
systemctl enable --now "$NAME-backup.timer" "$NAME-certbot.timer"
systemctl list-timers | grep "$NAME" || true
