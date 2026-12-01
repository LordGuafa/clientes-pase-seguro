#!/usr/bin/env bash
# Se ejecuta en la VM, dentro de ~/pase-seguro, después de hacer checkout del commit a desplegar.
# Los secretos viven FUERA del repositorio: ~/pase-seguro.env (permisos 600).
set -euo pipefail

cd "$(dirname "$0")"
ENV_FILE="${ENV_FILE:-$HOME/pase-seguro.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Falta $ENV_FILE. Cópialo desde gateway/deploy/.env.example y completa los valores." >&2
  exit 1
fi

compose() { docker compose --env-file "$ENV_FILE" "$@"; }

compose config -q
compose run --rm --no-deps krakend check -c /etc/krakend/krakend.json
compose build --pull
compose up -d --remove-orphans
compose ps
docker image prune -f >/dev/null