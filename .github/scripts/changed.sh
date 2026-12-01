#!/usr/bin/env bash
# Uso: changed.sh <base> <head>
# Imprime líneas clave=valor listas para $GITHUB_OUTPUT:
#   services = servicios a probar en CI (arreglo JSON con los objetos de services.json)
#   gateway  = true si cambió algo dentro de gateway/
#   deploy   = true si hay que redesplegar (cambió un servicio o el gateway)
# Para probarlo en local sin git: FILES="$(printf 'ruta1\nruta2')" bash .github/scripts/changed.sh
set -euo pipefail

if [ -z "${FILES+x}" ]; then
  FILES=$(git diff --name-only "$1...$2")
fi

# Servicios afectados: algún archivo cambiado cae dentro de su "watch" (por defecto, su carpeta)
affected=$(jq -c --arg files "$FILES" '
  ($files | split("\n")) as $f
  | map(select(. as $s
      | ($s.watch // [$s.path + "/"])
      | any(. as $w | $f | any(startswith($w)))))
' .github/services.json)

# Si cambia el pipeline mismo, en CI se prueban todos los servicios
if grep -qE '^\.github/' <<< "$FILES"; then
  services=$(jq -c '.' .github/services.json)
else
  services="$affected"
fi

gateway=false
if grep -q '^gateway/' <<< "$FILES"; then gateway=true; fi

# El despliegue no se dispara por cambios solo en .github/ ni en documentación
deploy=false
if [ "$affected" != "[]" ] || [ "$gateway" = true ]; then deploy=true; fi

echo "services=$services"
echo "gateway=$gateway"
echo "deploy=$deploy"