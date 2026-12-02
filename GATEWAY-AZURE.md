# Despliegue de Pase Seguro en Azure for Students

Esta guía despliega una primera instalación de un solo nodo: una VM **B2ats v2** con Docker Compose. El único puerto público de la aplicación es KrakenD (`8080`); PostgreSQL, MongoDB y los tres servicios quedan en la red privada de Compose. Cambia siempre los valores `REEMPLAZAR_*`, el tenant, la región y las URLs por los de tu suscripción.

## 1. Prerrequisitos y límites de la oferta

- Cuenta de Azure for Students verificada y tarjeta/método de validación solicitado por Azure. La oferta entrega **USD 100 por 12 meses**, no crédito permanente.
- Azure CLI (`az`), SSH y Git. Entra ID **Free** es suficiente para emitir tokens; no se presupone Entra Premium.
- La oferta publica, entre otras, 750 horas/mes de B1s, B2pts v2 ARM y B2ats v2 AMD. Esta guía usa B2ats v2 AMD por compatibilidad Docker; confirma disponibilidad por región.
- No presupuestar como gratuitos Marketplace, Azure Load Balancer, Key Vault ni características Premium. Para el primer nodo se guardan secretos en `.env` con permisos 600; en HA migra a un gestor de secretos con coste aprobado.

## 2. Crear suscripción, grupo, red y VM

En el portal, activa **Azure for Students** y copia el ID de suscripción. Luego, en una terminal autenticada:

```bash
az login
az account set --subscription "REEMPLAZAR_SUBSCRIPTION_ID"
az provider register --namespace Microsoft.Compute
az provider register --namespace Microsoft.Network

LOCATION=eastus                         # usa una región disponible para tu oferta
RG=rg-pase-seguro-dev
VM=pase-seguro-vm
VNET=vnet-pase-seguro
NSG=nsg-pase-seguro
ADMIN=azureuser

az group create -n "$RG" -l "$LOCATION"
az network vnet create -g "$RG" -n "$VNET" --address-prefix 10.20.0.0/16 \
  --subnet-name app --subnet-prefix 10.20.1.0/24
az network nsg create -g "$RG" -n "$NSG"
MY_IP=$(curl -fsS https://api.ipify.org)
az network nsg rule create -g "$RG" --nsg-name "$NSG" -n AllowSSHFromAdmin \
  --priority 100 --direction Inbound --access Allow --protocol Tcp --destination-port-ranges 22 \
  --source-address-prefixes "$MY_IP/32"
az network nsg rule create -g "$RG" --nsg-name "$NSG" -n AllowGatewayHTTP \
  --priority 110 --direction Inbound --access Allow --protocol Tcp --destination-port-ranges 8080 \
  --source-address-prefixes Internet

az vm create -g "$RG" -n "$VM" --image Ubuntu2204 --size Standard_B2ats_v2 \
  --admin-username "$ADMIN" --generate-ssh-keys --vnet-name "$VNET" \
  --subnet app --nsg "$NSG" --public-ip-sku Standard
az vm open-port -g "$RG" -n "$VM" --port 8080
az vm show -d -g "$RG" -n "$VM" --query publicIps -o tsv
```

No abras 3000, 8001, 8002, 5432 ni 27017. El NSG permite SSH solo desde tu IP actual; si cambia, actualiza la regla. En una instalación real se recomienda restringir también 8080 a un proxy/WAF autorizado y usar HTTPS.

## 3. Instalar Docker y obtener el código

```bash
PUBLIC_IP=$(az vm show -d -g "$RG" -n "$VM" --query publicIps -o tsv)
ssh "$ADMIN@$PUBLIC_IP"

sudo apt-get update
sudo apt-get install -y ca-certificates curl git
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
newgrp docker
docker --version
docker compose version
git clone REEMPLAZAR_URL_DEL_REPOSITORIO ~/pase-seguro
cd ~/pase-seguro
```

El compose de despliegue está en `gateway/deploy/compose.yml`. Eventos y MID Compras usan `Eventos y boletas/` como contexto de construcción. El MID usa su propio Dockerfile en `Eventos y boletas/mid-compras/` y reutiliza el paquete de Eventos. Acceso usa su propia carpeta. KrakenD usa la imagen oficial `krakend:2.10`. No se levantan los compose locales por separado, evitando duplicar PostgreSQL o MongoDB.

## 4. Identidad, token y secretos

KrakenD Community Edition **no es un servidor OAuth**. Usa una de estas opciones:

1. **Entra ID Free**: registra una aplicación/API, define un Application ID URI (audience), un scope de acceso y dos registros de aplicación para los clientes que usan `client_credentials`. Concede permisos de aplicación y consentimiento de administrador según corresponda. El token endpoint suele ser `https://login.microsoftonline.com/<TENANT_ID>/oauth2/v2.0/token`.
2. **Keycloak**: instala/gestiona Keycloak fuera de este compose, crea realm, clientes confidenciales y scopes, y publica HTTPS para `token` y JWKS.

Los servicios ya esperan `GATEWAY_URL`, `GATEWAY_TOKEN_PATH`, `CLIENT_ID`, `CLIENT_SECRET` y validan `GATEWAY_SECRET`/`SECRETO_GATEWAY`. KrakenD valida JWT con `JWT_JWK_URL`, `JWT_ISSUER` y `JWT_AUDIENCE`, e inyecta `X-Gateway-Secret` hacia los backends. El archivo no contiene secretos reales:

> **Integración pendiente importante:** KrakenD no implementa `/token` en esta configuración. El código actual usa `GATEWAY_URL + GATEWAY_TOKEN_PATH` tanto para pedir el token como para invocar rutas del gateway. Antes de producción hay que adaptar los clientes para una variable separada `TOKEN_BASE_URL` (apuntando al endpoint OAuth de Entra/Keycloak), o colocar un componente de identidad soportado delante de ambos endpoints. No se debe agregar un servidor OAuth improvisado a KrakenD ni considerar este compose listo para client-credentials hasta resolverlo.

```bash
cd ~/pase-seguro/gateway/deploy
cp .env.example .env
chmod 600 .env
nano .env
```

Completa contraseñas aleatorias largas (por ejemplo `openssl rand -hex 32`), IDs y secretos entregados por tu proveedor OAuth y una URL JWKS real. Nunca subas `.env`. `TICKETMASTER_API_KEY` es opcional; si no se usa, deja `TICKETMASTER_EVENTOS={}`.

## 5. Desplegar y validar

```bash
cd ~/pase-seguro/gateway/deploy
docker compose --env-file .env config >/tmp/pase-seguro-compose.yml
docker compose --env-file .env run --rm --no-deps krakend check -c /etc/krakend/krakend.json
docker compose --env-file .env build --pull
docker compose --env-file .env up -d
docker compose ps
docker compose logs --tail=100 krakend

PUBLIC_IP=$(curl -fsS https://api.ipify.org)
# Con un JWT emitido por Entra/Keycloak:
curl -H "Authorization: Bearer REEMPLAZAR_TOKEN" "http://$PUBLIC_IP:8080/eventos"
```

Prueba también `POST /compras/reservar`, `POST /compras/{id}/confirmar`, `GET /accesos`, `GET /reventas`, `GET /boletas/{codigo}/estado-acceso`, `GET /boletas/{codigo}/qr` y `PATCH /boletas/{codigo}/propietario`. Las rutas específicas de boletas están antes de `/boletas/{codigo}` en `gateway/krakend.json`.

Para actualizaciones: `git pull`, `docker compose build --pull`, `docker compose up -d` y revisa logs. El volumen de PostgreSQL es compartido por Eventos y MID; no ejecutes migraciones destructivas ni elimines volúmenes sin respaldo.

## 6. Decisiones y límites de KrakenD CE

- Se usa configuración JSON versionada, timeout global de 3 s, logs stdout, healthcheck y red privada.
- `modifier/martian` agrega la cabecera interna desde la configuración; el cliente no recibe el secreto. Los servicios no deben publicarse directamente.
- El validador JWT usa issuer/audience/JWKS parametrizados. KrakenD CE no debe usarse para emitir tokens.
- KrakenD exige permisos por ruta mediante el claim configurado en `JWT_ROLES_CLAIM`. El proveedor OAuth asigna estos permisos a cada cliente.

## 7. Operación, costos y respaldo

Configura en Azure Cost Management un presupuesto bajo (por ejemplo USD 10), alertas al 50/80/100% y revisa crédito restante. Detén la VM cuando no se use (`az vm deallocate`) y comprueba el precio regional de discos/IP; el crédito de estudiante no garantiza coste cero.

Respalda periódicamente los volúmenes con `pg_dump` y una copia Mongo (`mongodump`) cifradas fuera de la VM. Centraliza logs y métricas antes de producción; define alertas para disponibilidad del gateway, errores 5xx, latencia p95, disco, memoria y expiración de secretos. Una B2ats es un punto único de fallo y no ofrece HA.

### Fase opcional de alta disponibilidad

Cuando el tráfico y el presupuesto lo justifiquen, separa PostgreSQL/Mongo en servicios administrados o nodos dedicados, añade dos réplicas de aplicación y un balanceador/proxy HTTPS. Eso puede consumir crédito y requerir Marketplace/Premium; no forma parte del despliegue gratuito inicial. Planifica migración expand-and-contract y backups restaurables antes de cambiar la topología.

## 8. Teardown

Para apagar sin borrar datos:

```bash
az vm deallocate -g "$RG" -n "$VM"
```

Para eliminar **todo** el entorno (incluidos discos, IP y datos), verifica dos veces el grupo y ejecuta:

```bash
az group delete -n "$RG" --yes --no-wait
```
## Entorno local y variables de staging

Desde la raíz, con Docker Desktop y Python 3.12:

```powershell
py -3.12 gateway/deploy/prepare-local.py
docker compose -p pase-seguro-local --env-file gateway/deploy/.env.local -f gateway/deploy/compose.yml -f gateway/deploy/compose.local.yml up -d --build --wait
py -3.12 gateway/deploy/check-local.py
```

El overlay local inicia Keycloak e importa tres clientes OAuth de desarrollo: `compras`, `acceso` y `demo`. El gateway escucha en `127.0.0.1:8080`. La prueba crea una compra local y verifica autorización y confirmación. Ticketmaster se habilita con `TICKETMASTER_API_KEY` y el mapa `TICKETMASTER_EVENTOS`.

Para staging, usa el Compose base y un archivo de entorno externo al repositorio. Las imágenes `EVENTOS_IMAGE`, `COMPRAS_IMAGE` y `ACCESO_IMAGE` pueden apuntar a los tags o digests de ACR. Usa `POSTGRES_URL` y `MONGODB_URI` para bases privadas externas, o conserva los servicios de datos de Compose. Configura `GATEWAY_BIND_IP` con la IP privada de la VM si el proxy HTTPS reside en otro nodo de la VNet. El proxy debe ser el punto de entrada público.

Desde la VM de staging, con acceso de lectura al ACR y resolución DNS privada del registro:

```bash
docker compose --env-file /ruta/staging.env -f gateway/deploy/compose.yml pull eventos compras acceso krakend docs
docker compose --env-file /ruta/staging.env -f gateway/deploy/compose.yml up -d --no-build --wait
```

Configura `OAUTH_TOKEN_HOST`, `OAUTH_TOKEN_PATH`, `JWT_ISSUER`, `JWT_JWK_URL`, `JWT_AUDIENCE` y `JWT_ROLES_CLAIM` para un proveedor HTTPS que acepte `client_credentials` sin un parámetro `scope` obligatorio y emita los permisos `accesos:leer`, `boletas:leer` y `boletas:escribir`. Asigna tambi?n `accesos:leer`, `accesos:leer-intentos` y `accesos:escribir` al cliente de Acceso para sus llamadas al CRUD. Prepara una identidad de pruebas con el permiso `demo` si necesitas las rutas de la demostración. Conserva `JWT_ALLOW_HTTP_JWK=false` en staging. Los secretos de OAuth, QR y gateway se configuran por entorno.

### Referencia interactiva con Scalar

Con el stack local levantado, desde la raíz:

```powershell
docker compose -p pase-seguro-local --env-file gateway/deploy/.env.local -f gateway/deploy/compose.yml -f gateway/deploy/compose.local.yml up -d --build --wait
```

Abre [Scalar local](http://127.0.0.1:8080/docs) o descarga el [contrato OpenAPI](http://127.0.0.1:8080/docs/openapi.json). Para probar una operación protegida, selecciona OAuth 2.0 y usa el cliente de desarrollo `demo` con `CLIENT_SECRET_DEMO` de `.env.local`. También puedes pegar un JWT obtenido con `POST /token`. Scalar usa las rutas reales del mismo KrakenD, como `GET /eventos`, con los permisos definidos para cada operaci?n.

Cuando cambien los contratos, exporta el OpenAPI de Eventos y regenera el documento. El script requiere Python 3.12 y PyYAML.

```powershell
$eventosSpec = Join-Path ([IO.Path]::GetTempPath()) 'pase-seguro-eventos.openapi.json'
docker compose -p pase-seguro-local --env-file gateway/deploy/.env.local -f gateway/deploy/compose.yml -f gateway/deploy/compose.local.yml exec -T krakend wget -qO- http://eventos:8001/openapi.json | Set-Content -Encoding utf8 $eventosSpec
py -3.12 gateway/docs/build-openapi.py $eventosSpec
```

El generador cruza los contratos de Eventos, Compras y Acceso con las rutas de KrakenD. Reconstruye la imagen `docs` después de regenerar el contrato.

En staging, configura `DOCS_IMAGE` con la imagen de documentaci?n publicada en ACR. El mismo host HTTPS sirve la API y `/docs` a trav?s de KrakenD. El contenedor de Scalar permanece en la red privada de Compose. Si la referencia es interna, restringe `/docs` y sus recursos en el proxy HTTPS.
