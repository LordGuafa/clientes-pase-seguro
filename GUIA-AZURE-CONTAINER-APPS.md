# Pase Seguro en Azure Container Apps con GitHub Actions

Guía de implementación para el equipo. Al terminar, un pull request aprobado y fusionado a `main` publicará las imágenes del clúster en Azure Container Registry (ACR), actualizará las aplicaciones en Azure y verificará el despliegue a través de KrakenD.

El repositorio ya tiene [CI por pull request](.github/workflows/ci.yml) y un [despliegue a una VM](.github/workflows/deploy.yml). Conserven el CI y migren el despliegue después de verificar el primer entorno de Azure Container Apps. El [enunciado del curso](Eventos%20y%20boletas/X1.proyecto_final.md) pide publicar imágenes en un registro y desplegar al fusionar el PR a `main`.

## 1. Acordar qué van a desplegar

Usen un grupo de recursos para la práctica, por ejemplo `rg-pase-seguro`, y un mismo entorno de Azure Container Apps para las aplicaciones. Los nombres de la tabla se usan en las URLs internas.

| Aplicación | Puerto destino | Ingress | Contexto y Dockerfile |
| --- | ---: | --- | --- |
| `eventos` | 8001 | Interno | `Eventos y boletas/`, archivo `Dockerfile` |
| `compras` | 8002 | Interno | `Eventos y boletas/`, archivo `mid-compras/Dockerfile` |
| `acceso` | 3000 | Interno | `Acceso y reventa/`, archivo `Dockerfile` |
| `docs` | 8080 | Interno | `gateway/docs/`, archivo `Dockerfile` |
| `krakend` | 8080 | Externo, HTTPS | `gateway/`, archivo `Dockerfile` por crear |
| `identity` | 8080 | Interno, HTTPS para los clientes | Keycloak, si el equipo aloja su propio proveedor |

Son **cinco Container Apps** con un proveedor OAuth existente, o **seis** si montan Keycloak. PostgreSQL y MongoDB se aprovisionan aparte. Los usuarios llegan a la URL HTTPS de KrakenD, que dirige cada petición a su servicio por la URL HTTPS asignada por Azure. [Ingress y comunicación entre aplicaciones](https://learn.microsoft.com/en-us/azure/container-apps/connect-apps)

**Antes de crear recursos**, comprueben que su suscripción permite ACR, Container Apps y PostgreSQL Flexible Server en la región elegida. Calculen el costo del registro, las bases, el almacenamiento, la red y las réplicas. Configuren un presupuesto con alertas en Azure Cost Management. [Facturación de Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/billing)

## 2. Preparar Azure y las bases de datos

Esta ruta usa aplicaciones administradas. Cada «máquina» de la tabla se crea como **Container App**. Empiecen por los recursos compartidos y creen las aplicaciones de Pase Seguro en el paso 4. Los nombres de menús se muestran como suelen aparecer en el portal en inglés.

### 2.1 Crear el grupo y la red

1. En [Azure Portal](https://portal.azure.com), busquen **Resource groups** → **Create**. Seleccionen su suscripción, escriban `rg-pase-seguro`, elijan una región permitida y seleccionen **Review + create** → **Create**.
2. Busquen **Virtual networks** → **Create**. En **Basics**, usen el grupo y la región del paso anterior. Como nombre, pongan `vnet-pase-seguro`.
3. En **IP addresses**, usen este ejemplo si los rangos están libres. Si ya tienen una red del curso, usen los rangos aprobados por el equipo.

   | Red o subred | Rango de ejemplo | Uso |
   | --- | --- | --- |
   | Red virtual | `10.42.0.0/23` | Todo el entorno |
   | `snet-apps` | `10.42.0.0/26` | Container Apps, delegación `Microsoft.App/environments` |
   | `snet-postgres` | `10.42.0.64/27` | PostgreSQL, delegación `Microsoft.DBforPostgreSQL/flexibleServers` |

4. Seleccionen **Review + create** → **Create**. En **vnet-pase-seguro → Subnets**, verifiquen que estén las dos subredes. [Red de Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/networking) · [Red privada de PostgreSQL](https://learn.microsoft.com/azure/postgresql/network/concepts-networking-private)

### 2.2 Crear el entorno de Container Apps

1. Busquen **Container Apps Environments** → **Create**. Si el portal muestra la creación desde **Container Apps → Create**, elijan **Create new** junto al campo **Container Apps Environment**.
2. Usen `env-pase-seguro`, el grupo y la región de la VNet. Elijan un entorno con **Workload profiles** y perfil **Consumption**.
3. En **Networking**, seleccionen la VNet existente `vnet-pase-seguro` y la subred `snet-apps`. El entorno debe permitir acceso público para el ingress externo de KrakenD. En cada backend se elegirá ingress interno.
4. Seleccionen **Review + create** → **Create**. Esperen a que el entorno figure como desplegado. Si usaron el asistente de creación de una app para llegar a este paso, pueden completar allí la app temporal del paso 2.4. [Creación del entorno en el portal](https://learn.microsoft.com/en-us/azure/container-apps/workload-profiles-manage-portal)
5. En **Overview**, anoten el dominio predeterminado del entorno. También pueden consultarlo con `az containerapp env show -g rg-pase-seguro -n env-pase-seguro --query properties.defaultDomain -o tsv`. La URL pública prevista del gateway es `https://krakend.DOMINIO_PREDETERMINADO`. Se usará al configurar Compras y Acceso antes de crear KrakenD.

### 2.3 Crear PostgreSQL Flexible Server

1. Busquen **Azure Database for PostgreSQL flexible servers** → **Create**. Seleccionen el grupo y la región de la VNet. El nombre del servidor debe estar libre, por ejemplo `pg-pase-seguro-equipo`.
2. En **Basics**, elijan PostgreSQL **16** si está disponible y revisen el costo del perfil de desarrollo o *Burstable*. Configuren autenticación de PostgreSQL y un usuario administrador. Guarden la contraseña en el gestor de secretos del equipo.
3. En **Networking**, seleccionen **Private access (VNet Integration)** → `vnet-pase-seguro` → `snet-postgres`. Creen o seleccionen la zona DNS privada que indique el asistente y confirmen que quede vinculada a la VNet.
4. Seleccionen **Review + create** → **Create**. En **Overview**, copien el nombre de host completo y el nombre de administrador. Los usarán desde la red privada en el siguiente paso. [PostgreSQL privado en el portal](https://learn.microsoft.com/en-us/azure/postgresql/connectivity/quickstart-create-connect-server-vnet)

### 2.4 Crear la base y el usuario desde la red privada

Pueden ejecutar `psql` desde un cliente que ya tenga acceso a la VNet. Si el equipo todavía no tiene uno, creen temporalmente una Container App en `env-pase-seguro`:

1. En **Container Apps → Create**, usen el nombre `pg-setup`, imagen pública `docker.io/library/postgres:16-alpine`, comando `sleep` y argumento `3600`. Dejen ingress desactivado y configuren un mínimo de una réplica. La imagen trae `psql`. El comando mantiene abierta la réplica para usar la consola.
2. Cuando arranque, abran **pg-setup → Console**, seleccionen la réplica y abran `/bin/sh`. Ejecuten este comando sustituyendo el host y el usuario. `-W` solicita la contraseña de forma interactiva.

   ```bash
   psql "host=HOST_POSTGRES port=5432 dbname=postgres user=ADMIN_POSTGRES sslmode=require" -W
   ```

3. En el prompt de `psql`, ejecuten:

   ```sql
   CREATE ROLE pase_seguro_app LOGIN;
   \password pase_seguro_app
   CREATE DATABASE eventos_boletas OWNER pase_seguro_app;
   \l
   ```

   `\password` solicita la nueva contraseña. Si van a montar Keycloak, creen también el rol `pase_seguro_identity`, asígnenle contraseña con `\password pase_seguro_identity` y ejecuten `CREATE DATABASE keycloak OWNER pase_seguro_identity;`.
4. Salgan con `\q` y reconecten a `eventos_boletas` con el nuevo usuario para confirmar que funciona. Guarden como secreto para Eventos y Compras la URL `postgresql+psycopg://pase_seguro_app:CLAVE@HOST_POSTGRES:5432/eventos_boletas?sslmode=require`. Codifiquen los caracteres reservados de la contraseña si aparecen en la URL. Al terminar, eliminen la app temporal `pg-setup`.

### 2.5 Crear MongoDB y autorizar la conexión de Acceso

1. En [MongoDB Atlas](https://cloud.mongodb.com/), creen un proyecto y un clúster. Elijan Azure como proveedor y una región disponible para el plan que les apruebe el presupuesto.
2. En **Database Access**, creen un usuario de aplicación con `readWrite` sobre `acceso_reventa`. En **Connect → Drivers**, copien la URL. Inserten `/acceso_reventa` después del host y antes de `?`. Completen la credencial y guárdenla como `MONGODB_URI` para Acceso.
3. En **Network Access**, elijan una de estas rutas. Si el plan de Atlas admite un **private endpoint**, sigan el asistente de Atlas y usen su cadena de conexión privada. Para conexión pública con IP fija, en Azure busquen **NAT gateways** → **Create**, asocien una IP pública al NAT y en **Subnet** seleccionen `vnet-pase-seguro/snet-apps`. Luego agreguen esa IP de salida como `/32` en la lista de acceso de Atlas.
4. Antes de pasar al despliegue, comprueben que el usuario y la regla de red estén activos. La sonda `/health/ready` de Acceso confirmará la conexión una vez desplegado. [Conectividad de Atlas](https://www.mongodb.com/docs/atlas/app-connections/partner-integration-guide/) · [Salida de red en Container Apps](https://learn.microsoft.com/en-us/azure/container-apps/networking)

### 2.6 Crear ACR y el permiso de descarga

1. En Azure busquen **Container registries** → **Create**. Usen el mismo grupo y región. El nombre es globalmente único y alfanumérico, por ejemplo `acrpaseseguroequipo`. Elijan **Basic** y el modo **Registry RBAC Permissions** para usar los roles de esta guía.
2. Busquen **Managed Identities** → **Create**. Creen una identidad asignada por el usuario llamada `id-pase-seguro-pull`.
3. En **ACR → Access control (IAM) → Add role assignment**, elijan `AcrPull` → **Managed identity** → `id-pase-seguro-pull` → **Review + assign**. Para publicar la primera vez, la cuenta de la persona que ejecuta el paso 3 necesita `AcrPush` y acceso para consultar el registro.
4. En **ACR → Overview**, anoten el **Login server** de ACR. Desde Azure CLI pueden verificar que el registro admite tokens de audiencia ARM con `az acr config authentication-as-arm show -r NOMBRE_ACR`. Si figura deshabilitado, habilítenlo con `az acr config authentication-as-arm update -r NOMBRE_ACR --status enabled`. [Descarga de imágenes con identidad administrada](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity-image-pull)

## 3. Publicar las primeras imágenes

Trabajen en una rama. En esa rama creen `gateway/Dockerfile` con lo siguiente. Compose monta `krakend.json` desde el disco de la VM. En Container Apps, la configuración viaja dentro de la imagen.

```dockerfile
FROM krakend:2.10
COPY krakend.json /etc/krakend/krakend.json
CMD ["run", "-c", "/etc/krakend/krakend.json"]
```

Guarden y hagan commit de ese archivo antes de construir. Para el primer despliegue, una persona con permiso de publicación puede ejecutar desde la raíz, en Bash, con Docker y Azure CLI:

```bash
set -euo pipefail
ACR_NAME='reemplazar-con-el-nombre-del-acr'
TAG="$(git rev-parse HEAD)"

az login
az account show --query '{suscripcion:name, id:id}' -o table
az acr login --name "$ACR_NAME"
REGISTRY="$(az acr show --name "$ACR_NAME" --query loginServer -o tsv)"

build_push() {
  local app="$1" dockerfile="$2" context="$3"
  local image="$REGISTRY/pase-seguro/$app:$TAG"
  docker build --file "$dockerfile" --tag "$image" "$context"
  docker push "$image"
}

build_push eventos 'Eventos y boletas/Dockerfile' 'Eventos y boletas'
build_push compras 'Eventos y boletas/mid-compras/Dockerfile' 'Eventos y boletas'
build_push acceso 'Acceso y reventa/Dockerfile' 'Acceso y reventa'
build_push docs 'gateway/docs/Dockerfile' 'gateway/docs'
build_push krakend 'gateway/Dockerfile' 'gateway'
```

Anoten el SHA impreso por `git rev-parse HEAD` y comprueben que aparecen las cinco imágenes en **ACR → Repositories**. Construyan desde un checkout limpio de ese commit para que el tag identifique exactamente los archivos usados.

## 4. Crear y configurar las Container Apps

Primero dejen listo el proveedor OAuth. Después creen **Eventos → Compras → Acceso → Docs → KrakenD**. La primera app sirve de ejemplo para las otras cuatro.

### 4.1 Preparar la identidad OAuth antes de las apps

Si ya cuentan con un Keycloak del clúster, usen su URL HTTPS. Si van a crear `identity`, usen una imagen de Keycloak con versión fijada y arranquen con `start`. Configuren `KC_DB=postgres`, `KC_DB_URL` con la URL JDBC de la base de identidad y TLS, `KC_DB_USERNAME` y `KC_DB_PASSWORD`. Con TLS terminado en el ingress, configuren `KC_HTTP_ENABLED=true`, `KC_PROXY_HEADERS=xforwarded` y `KC_HOSTNAME` con la URL HTTPS exacta de identidad. Importen o configuren el realm desde una sesión con acceso al ingress interno. [Keycloak en contenedores](https://www.keycloak.org/server/containers) · [Configuración detrás de un proxy](https://www.keycloak.org/server/reverseproxy)

Creen el realm `pase-seguro` y los clientes confidenciales `compras`, `acceso` y `demo` con *Service accounts* habilitado para Client Credentials. Usen el [realm local](gateway/deploy/realm.local.json) como referencia para los mapeadores. Los tokens deben llevar `aud` con `pase-seguro` y el claim `permissions` como arreglo. Compras usa `accesos:leer`. Acceso usa los permisos definidos en el realm local. Demo usa `demo`. Generen credenciales nuevas para Azure.

Si el equipo administra su propio Keycloak y el ingress es interno, pueden configurar el realm desde el arranque:

1. Generen una copia del realm con `jq '.sslRequired = "external"' gateway/deploy/realm.local.json > gateway/deploy/realm.staging.json`. Conserven las referencias a variables de entorno para los tres secretos.
2. Creen `gateway/deploy/Dockerfile.identity`. Construyan con contexto `gateway/deploy` y publiquen la imagen en ACR como `pase-seguro/identity` con su tag.

   ```dockerfile
   FROM quay.io/keycloak/keycloak:26.4.7
   COPY realm.staging.json /opt/keycloak/data/import/pase-seguro-realm.json
   CMD ["start", "--import-realm"]
   ```

3. Creen `identity` en el mismo entorno, con ingress interno y puerto destino `8080`. Pueden empezar con la imagen rápida pública para obtener la URL interna de **Overview**. Después configuren la revisión de Keycloak con esa URL HTTPS en `KC_HOSTNAME`, los valores de base de datos descritos arriba y los secretos `COMPRAS_SECRET`, `ACCESO_SECRET` y `DEMO_SECRET`. Usen la URL JDBC `jdbc:postgresql://HOST_POSTGRES:5432/keycloak?sslmode=require`.
4. Confirmen en los logs que se importó `pase-seguro` y que Keycloak inició. La importación de arranque se usa para inicializar un realm nuevo. Para modificar un realm que ya existe, apliquen el cambio con la administración de Keycloak y actualicen los secretos de las apps que lo consumen. [Importar un realm al iniciar](https://www.keycloak.org/server/importExport)

### 4.2 Crear la primera app, Eventos

1. En Azure, busquen **Container Apps** → **Create**. En **Basics** seleccionen `rg-pase-seguro`, la región que ya eligieron, nombre `eventos` y entorno existente `env-pase-seguro`. Si se pide el perfil, seleccionen **Consumption**.
2. En **Container**, pueden usar la imagen rápida pública para crear la aplicación inicial. Dejen el ingress desactivado durante este paso. Seleccionen **Review + create** → **Create**.
3. En la app creada, vayan a **Identity → User assigned → Add** y agreguen `id-pase-seguro-pull`. Luego, en **Secrets**, agreguen `url-base-datos` con la URL de PostgreSQL y `secreto-gateway` con la clave compartida.
4. Vayan a **Containers → Edit and deploy** y editen el contenedor. Seleccionen **Azure Container Registry**, **Managed Identity** y `id-pase-seguro-pull`. Elijan el registro, escriban `pase-seguro/eventos` como nombre de imagen y el SHA del paso 3 como tag. En **Environment variables**, agreguen `URL_BASE_DATOS` y `SECRETO_GATEWAY` como referencias a los secretos del paso anterior. Guarden y creen la revisión.
5. En **Ingress**, actívenlo para tráfico **limitado al entorno de Container Apps**. Seleccionen HTTP y Target port **8001**. En **Containers → Health probes**, agreguen readiness HTTP en puerto `8001` y ruta `/health/ready`. En **Scale**, pongan una réplica mínima para la primera demo. Usen modo de revisión **Single**.
6. Revisen **Revisions and replicas** y esperen a que la nueva revisión figure activa y saludable. Si falla, abran **Log stream** para comprobar que la imagen inició y se pudo conectar a PostgreSQL. [Crear una revisión con imagen privada](https://learn.microsoft.com/en-us/azure/container-apps/managed-identity-image-pull) · [Sondas de salud](https://learn.microsoft.com/en-us/azure/container-apps/health-probes)

### 4.3 Repetir para las demás aplicaciones

Repitan esos pasos con el nombre, repositorio de imagen, puerto, variables y sonda de cada aplicación. En KrakenD, habiliten el ingress **externo** cuando la imagen y sus variables estén configuradas y mantengan HTTPS. En **Overview**, copien su **Application URL**. Para escalar después de la demo, recuerden que Compras ejecuta la liberación periódica de reservas en su proceso y necesita una réplica activa para hacerlo. [Revisiones](https://learn.microsoft.com/en-us/azure/container-apps/revisions) · [Tarea periódica de Compras](Eventos%20y%20boletas/mid-compras/mid_compras/main.py)

### 4.4 Variables por aplicación

Declaren los secretos de cada app en **Secrets** y selecciónenlos como referencias al configurar sus variables de entorno. El valor de `GATEWAY_SECRET` de KrakenD y Acceso debe coincidir con `SECRETO_GATEWAY` en Eventos y Compras. El `QR_SECRET` de Compras y Acceso también debe coincidir. [Secretos en Container Apps](https://learn.microsoft.com/azure/container-apps/manage-secrets)

Para las URLs entre apps, usen **la URL HTTPS completa de Application URL** en **Overview**, incluida la parte `.internal.` cuando Azure la muestre. Dejen el ingress interno de los backends configurado como tal. Las URLs HTTPS evitan redirecciones al reenviar peticiones entre servicios y al solicitar tokens. Para `GATEWAY_URL`, usen la URL prevista del paso 2.2 y confírmenla en **KrakenD → Overview** al crearlo. [Comunicación entre aplicaciones](https://learn.microsoft.com/en-us/azure/container-apps/connect-apps)

| App | Configuración |
| --- | --- |
| Eventos | `URL_BASE_DATOS`, `SECRETO_GATEWAY` |
| Compras | `URL_BASE_DATOS`, `SECRETO_GATEWAY`, `QR_SECRET`, `CLIENT_ID=compras`, `CLIENT_SECRET`, `GATEWAY_URL` con la URL HTTPS de KrakenD y `GATEWAY_TOKEN_PATH=/token`. Para Ticketmaster, agreguen `TICKETMASTER_API_KEY` y `TICKETMASTER_EVENTOS` con un mapa JSON de eventos vinculados. |
| Acceso | `PORT=3000`, `MONGODB_URI`, `QR_SECRET`, `GATEWAY_SECRET`, `CLIENT_ID=acceso`, `CLIENT_SECRET`, `GATEWAY_URL` con la URL HTTPS de KrakenD y `GATEWAY_TOKEN_PATH=/token` |
| Docs | Variables de aplicación innecesarias. La imagen contiene el contrato y la interfaz. |
| KrakenD | `FC_ENABLE=1`, `GATEWAY_SECRET`, `EVENTOS_URL`, `COMPRAS_URL`, `ACCESO_URL` y `DOCS_URL` con las URLs HTTPS de cada app. Además, `JWT_AUDIENCE=pase-seguro`, `JWT_ROLES_CLAIM=permissions` y `JWT_ALLOW_HTTP_JWK=false`. |

En KrakenD, completen las variables de identidad con los datos de su proveedor. Si usan Keycloak, consulten `/realms/pase-seguro/.well-known/openid-configuration` desde un equipo o aplicación que pueda llegar al proveedor.

- `OAUTH_TOKEN_HOST` es la URL base HTTPS de identidad.
- `OAUTH_TOKEN_PATH=/realms/pase-seguro/protocol/openid-connect/token`.
- `JWT_ISSUER` debe coincidir con `issuer` en el documento de descubrimiento y con `iss` en el token.
- `JWT_JWK_URL` es el `jwks_uri` anunciado por el proveedor y debe ser accesible desde KrakenD.

Configuren sondas HTTP de readiness. Eventos y Acceso usan `/health/ready`, Compras usa `/health`, KrakenD usa `/__health` y Docs usa `/openapi.json`. Den margen al arranque de los servicios que inicializan sus bases. Copien la URL pública que Azure asignó a KrakenD. [Sondas de salud](https://learn.microsoft.com/en-us/azure/container-apps/health-probes)

## 5. Adaptar GitHub Actions

### 5.1 Dar acceso a GitHub desde Azure

1. En GitHub, abran **Settings → Environments → New environment** y creen `production`.
2. En Azure, busquen **Managed Identities → Create** y creen `id-pase-seguro-deploy`. En **Overview**, anoten **Client ID**. Anoten también el **Tenant ID** y el **Subscription ID** de su suscripción.
3. En esa identidad, abran **Federated credentials → Add credential**. Seleccionen el escenario de **GitHub Actions**, digiten la organización o usuario dueño del repo y el nombre del repositorio. En el tipo de entidad, elijan **Environment** y pongan `production`. Guarden la credencial. El sujeto federado debe quedar como `repo:ORGANIZACION/REPOSITORIO:environment:production`.
4. En **ACR → Access control (IAM)**, asignen `AcrPush` y `Reader` a `id-pase-seguro-deploy`. En **Access control (IAM)** de cada una de las cinco Container Apps, asignen a la misma identidad un rol con lectura y actualización de esa app, por ejemplo **Contributor** a nivel del recurso individual.
5. Vuelvan a **GitHub → Settings → Environments → production**. En **Environment secrets**, agreguen `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` y `DEMO_CLIENT_SECRET`. En **Environment variables**, agreguen `AZURE_RESOURCE_GROUP=rg-pase-seguro`, `ACR_NAME` con el nombre del registro y `GATEWAY_PUBLIC_URL` con la URL HTTPS de KrakenD. [Autenticación de GitHub Actions en Azure con OIDC](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect)

### 5.2 Conectar el CI y el despliegue

1. Conserven el disparador por PR del CI y configuren la protección de `main` para exigir `ci-ok` y una aprobación. Agreguen al CI la construcción de la imagen de KrakenD y el lint de los OpenAPI de Eventos, Compras y el gateway, junto a los controles existentes.
2. En una rama, reemplacen el despliegue SSH de [.github/workflows/deploy.yml](.github/workflows/deploy.yml) por la plantilla de abajo y agreguen los dos scripts que usa. El job **publicar** sube las cinco imágenes con el SHA fusionado. **Desplegar** las aplica, espera cada revisión y llama la prueba de humo.
3. Para probar el primer PR, comprueben antes que el despliegue inicial del paso 4 pasa la prueba manual del paso 6. Abran el PR hacia `main`, revisen el CI y fusiónenlo con aprobación. En **Actions**, observen primero **publicar** y después **desplegar**. [Desplegar revisiones desde GitHub Actions](https://learn.microsoft.com/en-us/azure/container-apps/github-actions) · [Referencia de Azure CLI](https://learn.microsoft.com/en-us/cli/azure/containerapp)

### Plantilla del workflow

Copien el Bash del paso 3 en `.github/scripts/publish-aca.sh`. Quiten la asignación de ejemplo de `ACR_NAME` y las líneas `az login` y `az account show`, que se usan para el despliegue manual. Copien la prueba de humo del paso 6 en `.github/scripts/smoke-aca.sh`. Pueden usar esta plantilla para conectarlos al despliegue.

```yaml
name: Deploy a Azure Container Apps

on:
  pull_request:
    branches: [main]
    types: [closed]

permissions:
  contents: read
  id-token: write

concurrency:
  group: deploy-aca-production
  cancel-in-progress: false

env:
  TAG: ${{ github.event.pull_request.merge_commit_sha }}

jobs:
  publicar:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ env.TAG }}
      - uses: azure/login@v2
        with:
          client-id: ${{ secrets.AZURE_CLIENT_ID }}
          tenant-id: ${{ secrets.AZURE_TENANT_ID }}
          subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}
      - name: Construir y publicar imágenes
        env:
          ACR_NAME: ${{ vars.ACR_NAME }}
        run: bash .github/scripts/publish-aca.sh

  desplegar:
    needs: publicar
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ env.TAG }}
      - uses: azure/login@v2
        with:
          client-id: ${{ secrets.AZURE_CLIENT_ID }}
          tenant-id: ${{ secrets.AZURE_TENANT_ID }}
          subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}
      - name: Actualizar aplicaciones y esperar readiness
        env:
          ACR_NAME: ${{ vars.ACR_NAME }}
          AZURE_RESOURCE_GROUP: ${{ vars.AZURE_RESOURCE_GROUP }}
        run: |
          REGISTRY="$(az acr show --name "$ACR_NAME" --query loginServer -o tsv)"
          for app in eventos compras acceso docs krakend; do
            args=(--resource-group "$AZURE_RESOURCE_GROUP" --name "$app")
            revision="$(az containerapp update "${args[@]}" \
              --image "$REGISTRY/pase-seguro/$app:$TAG" \
              --query properties.latestRevisionName -o tsv)"
            test -n "$revision"
            listo=false
            for intento in {1..30}; do
              actual="$(az containerapp show "${args[@]}" \
                --query properties.latestReadyRevisionName -o tsv)"
              if [[ "$actual" == "$revision" ]]; then
                listo=true
                break
              fi
              sleep 10
            done
            if [[ "$listo" != true ]]; then
              echo "La revisión $revision de $app no está lista."
              exit 1
            fi
          done
      - name: Probar el gateway y el backend
        env:
          GATEWAY_PUBLIC_URL: ${{ vars.GATEWAY_PUBLIC_URL }}
          DEMO_CLIENT_SECRET: ${{ secrets.DEMO_CLIENT_SECRET }}
        run: bash .github/scripts/smoke-aca.sh
```

## 6. Probar y recoger evidencia

Con `GATEWAY_PUBLIC_URL` apuntando a la URL HTTPS de KrakenD y `DEMO_CLIENT_SECRET` cargado como secreto, ejecuten en Bash con `curl` y `jq`. Para una prueba manual, introduzcan el secreto con `read -rs DEMO_CLIENT_SECRET` y pulsen Enter.

```bash
set -euo pipefail
BASE="${GATEWAY_PUBLIC_URL%/}"

curl -fsS --retry 5 --retry-all-errors "$BASE/__health" >/dev/null
TOKEN="$(
  curl -fsS -X POST "$BASE/token" \
    --data-urlencode 'grant_type=client_credentials' \
    --data-urlencode 'client_id=demo' \
    --data-urlencode "client_secret=$DEMO_CLIENT_SECRET" |
  jq -er '.access_token | select(type == "string" and length > 0)'
)"
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE/eventos" >/dev/null
curl -fsS "$BASE/docs/openapi.json" >/dev/null
echo 'Gateway, token, eventos y OpenAPI disponibles.'
```

Para la sustentación, abran el [flujo de prueba que ya existe](gateway/deploy/check-local.py) como referencia y repitan los llamados en Postman o en `/docs` de Azure. Creen un evento de prueba con fecha del día en Bogotá, reserven una boleta, confirmen la compra y guarden el `codigoQr`. El primer `POST /accesos/validar` debe devolver **200** y el segundo **409**.

| Si ven este problema | Revisen |
| --- | --- |
| La revisión falla al descargar la imagen | El tag existe en ACR, el registro está configurado en la app y la identidad tiene `AcrPull`. |
| `/__health` responde, pero `/token` falla | URL y ruta del proveedor, conectividad interna y credenciales del cliente OAuth. |
| El token se emite, pero `/eventos` devuelve 401 o 403 | Emisor, JWKS, audiencia y permisos del token. |
| Una API no pasa readiness | Cadena de conexión, DNS, acceso de red, permisos en la base y logs de la revisión. |
| El segundo ingreso se acepta | Índice único parcial de MongoDB, estado de la boleta y registro de la primera validación. |

**Evidencia de entrega**. Guarden un PR aprobado con `ci-ok` en verde, la ejecución de Deploy, los tags con el SHA en ACR, las revisiones listas en Azure y el flujo de compra y QR. Si falla una versión, corrijan por PR. Si necesitan recuperar el servicio, vuelvan a aplicar los tags del último despliegue exitoso y repitan la prueba de humo. Las imágenes anteriores no restauran cambios de datos.

Al terminar la demo, revisen qué recursos deben conservar y cuáles pueden retirar. Si usaron Atlas aparte de Azure, revisen también sus recursos y su facturación por separado.
