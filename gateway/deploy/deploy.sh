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

compose() { docker compose -f compose.yml -f compose.local.yml --env-file "$ENV_FILE" "$@"; }

ACR="$(grep -E '^ACR_LOGIN_SERVER=' "$ENV_FILE" | cut -d= -f2- || true)"
if [ -n "$ACR" ]; then
  SHA="$(git rev-parse HEAD)"
  export EVENTOS_IMAGE="$ACR/pase-seguro/eventos:$SHA"
  export COMPRAS_IMAGE="$ACR/pase-seguro/compras:$SHA"
  export ACCESO_IMAGE="$ACR/pase-seguro/acceso:$SHA"
  export DOCS_IMAGE="$ACR/pase-seguro/docs:$SHA"
fi

compose config -q
compose run --rm --no-deps krakend check -c /etc/krakend/krakend.json

if [ -n "$ACR" ] && compose pull --quiet eventos compras acceso docs; then
  compose up -d --no-build --remove-orphans
else
  echo 'No hay imágenes en ACR para este commit: se construye en la VM.' >&2
  compose build --pull
  compose up -d --remove-orphans
fi

compose up -d --no-build --no-deps --force-recreate krakend
compose ps
docker image prune -f >/dev/null
