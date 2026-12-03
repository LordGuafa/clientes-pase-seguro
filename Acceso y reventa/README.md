# Servicio Acceso y reventa: Clúster Pase seguro

Microservicio del grupo **Acceso y reventa** de la plataforma de boletería anti-reventa con control de acceso por código QR firmado (**Clúster Pase seguro**). Valida el ingreso a los eventos, impide el doble uso de una boleta, registra cada intento de ingreso y lleva el control de las reventas.

- Diagrama de la arquitectura: `<enlace>`
- `GATEWAY.md` / [`GATEWAY-AZURE.md`](../GATEWAY-AZURE.md): líder del gateway y despliegue
- URL del gateway (Azure): `http://<VM_HOST>:8080` · Documentación de las APIs: `http://<VM_HOST>:8080/docs`
- Tablero Scrumban: `<enlace>`

---

## 1. Lenguaje y framework

| | Acceso y reventa (este servicio) | Eventos y boletas (grupo vecino) |
| --- | --- | --- |
| Lenguaje | TypeScript sobre Node.js 22 | Python 3.12 |
| Framework | Express 5 | FastAPI |
| Base de datos | MongoDB 7 (no relacional), driver oficial `mongodb` | PostgreSQL, SQLAlchemy |
| Validación | Zod | Pydantic |
| Pruebas | Vitest + Supertest | Pytest + HTTPX |

Los dos grupos difieren en lenguaje **y** framework, así que el clúster cumple la regla de diversidad.

**Arquitectura interna:** hexagonal (puertos y adaptadores).

```
src/
├── domain/            modelos (acceso, reventa), formato del QR y errores de negocio
├── application/       casos de uso y puertos de salida
├── adapters/in/http/  rutas, controladores y middlewares de Express
├── adapters/out/      MongoDB, verificador HMAC, clientes del gateway y de QuickChart
├── config/env.ts      lectura y validación de las variables de entorno
└── composition-root.ts  conecta casos de uso con sus adaptadores
```

---

## 2. APIs

Todas las rutas de negocio exigen la cabecera `X-Gateway-Secret`, que agrega el gateway. Sin ella el servicio responde `403 no_gateway`. Solo `/health` y `/health/ready` quedan sin esta cabecera. Los errores siguen el formato común del clúster:

```json
{ "codigo": "boleta_ya_usada", "mensaje": "...", "detalle": {} }
```

### 2.1 API CRUD: Accesos y reventas (MongoDB)

Contrato: [`openapi/crud-accesos-reventas.yaml`](openapi/crud-accesos-reventas.yaml)

| Método y ruta | Historia | Alcance | Qué hace | Códigos |
| --- | --- | --- | --- | --- |
| `POST /accesos` | A-HU1 | `accesos:escribir` | Registra un intento de ingreso `aceptado` o `rechazado` con puerta y motivo. La hora (`registradoEn`) la pone el servidor. Un rechazo sin motivo responde 400. Un segundo `aceptado` de la misma boleta responde `409 acceso_duplicado` (índice único parcial) | 201, 400, 409 |
| `GET /accesos` | A-HU1 | `accesos:leer` | Lista los intentos con filtros `eventoId`, `boletaCodigo`, `resultado` y paginación `pagina` / `tamano` (por defecto 1 y 20, máximo 100) | 200 |
| `GET /reventas` | A-HU3 | `accesos:leer` | Lista las reventas con filtros `vendedorId`, `boletaCodigo` y `marcaSospechosa` | 200 |
| `POST /reventas/transferir` | Reventa segura | `boletas:leer`, `boletas:escribir` | Valida propietario, uso, tope y patrones sospechosos; actualiza la boleta y registra la transferencia | 201, 400, 403, 404, 409, 422, 503 |
| `GET /boletas/{codigo}/estado-acceso` | A-HU2 | `accesos:leer` | Devuelve `{ boletaCodigo, ingreso, transferencias, bloqueada }`. Una boleta sin movimientos responde 200 con `ingreso: false, transferencias: 0, bloqueada: false`, nunca 404 | 200 |

### 2.2 API MID: Validación de ingreso y QR

Contrato: [`openapi/mid-acceso-reventa.yaml`](openapi/mid-acceso-reventa.yaml)

El MID no lee la base directamente. Consume por `GATEWAY_URL` dos CRUD: **Eventos y boletas**, para la boleta y el evento, y **Accesos y reventas**, para el estado, el historial y el registro de intentos. Su credencial necesita `boletas:leer`, `accesos:leer` y `accesos:escribir`.

**`POST /accesos/validar`** con `{ "codigoQr", "puerta", "eventoId" }`

| Regla | Respuesta |
| --- | --- |
| Formato inválido o firma HMAC-SHA256 que no coincide con `QR_SECRET` (se registra el rechazo) | 400 `qr_invalido` |
| La boleta no existe en Eventos y boletas | 404 `boleta_inexistente` |
| La boleta no está `vendida` | 409 `boleta_no_vendida` |
| La boleta es de otro evento, o el evento no está activo o no es hoy | 409 con el motivo |
| Ya tiene un ingreso aceptado (se registra el rechazo con hora y puerta del primer ingreso) | 409 `boleta_ya_usada` |
| Está bloqueada por reventa sospechosa | 403 `boleta_bloqueada` |
| No se puede consultar el historial | 503 |
| Todo en orden: registra el acceso aceptado | 200 |

**`GET /boletas/{codigo}/qr`** (consume el API de tercero, sección 6)

Comprueba que la boleta exista, esté `vendida`, no tenga ingreso ni esté bloqueada. Firma el código (`codigo.firma`) y pide a QuickChart la imagen PNG del QR. Responde en JSON con la imagen en Base64, o en binario `image/png` con `?formato=png`.

### 2.3 Consumo de otros servicios a través del gateway

| Situación | Qué hace el MID |
| --- | --- |
| Token | Lo pide en `GATEWAY_URL + GATEWAY_TOKEN_PATH` con `CLIENT_ID` y `CLIENT_SECRET` (Client Credentials) y lo guarda hasta 30 s antes de que venza |
| 401 | Pide un token nuevo y reintenta una sola vez |
| 403 | No reintenta |
| 404 | Lo traduce a la respuesta de negocio (`boleta_inexistente`) |
| 503 o tiempo agotado | Reintenta hasta `GATEWAY_MAX_RETRIES` veces con espera máxima de `GATEWAY_TIMEOUT_MS`. `POST /accesos` no se reintenta ante un timeout o 5xx, porque el CRUD pudo haber confirmado la escritura |

### 2.4 Monitoreo

- `GET /health`: el proceso está vivo (200).
- `GET /health/ready`: comprueba MongoDB (200 o 503).

---

## 3. Instalación de dependencias

Requisitos: Node.js 22, Corepack (incluido con Node) y Docker con el plugin `compose`.

```bash
git clone https://github.com/LordGuafa/clientes-pase-seguro.git
cd "clientes-pase-seguro/Acceso y reventa"
corepack enable
pnpm install
```

**Dependencias de producción**

| Dependencia | Para qué se usa |
| --- | --- |
| `express` | Servidor HTTP y enrutamiento de las APIs CRUD y MID |
| `mongodb` | Driver oficial de MongoDB: colecciones `accesos` y `reventas`, e índices |
| `zod` | Valida variables de entorno, cuerpos de las peticiones y respuestas de servicios externos |

**Dependencias de desarrollo**

| Dependencia | Para qué se usa |
| --- | --- |
| `typescript` | Compila el código TypeScript a `dist/` |
| `tsx` | Ejecuta TypeScript sin compilar, con recarga en desarrollo (`pnpm dev`, `pnpm seed`) |
| `vitest` | Corre las pruebas unitarias y de integración |
| `supertest` | Hace peticiones HTTP a la app de Express dentro de las pruebas |
| `eslint` | Analiza el código en busca de errores y malas prácticas |
| `typescript-eslint` | Reglas de ESLint para TypeScript |
| `@redocly/cli` | Valida los contratos OpenAPI (`pnpm lint:openapi`) |
| `@types/express` | Tipos de TypeScript para Express |
| `@types/node` | Tipos de TypeScript para las APIs de Node |
| `@types/supertest` | Tipos de TypeScript para Supertest |

---

## 4. Variables de entorno

Copiar `.env.example` a `.env` y completar. Los secretos nunca van en el repositorio: en el despliegue se configuran como secretos de GitHub y en el entorno de la VM.

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `PORT` | `3000` | Puerto HTTP del servicio |
| `MONGODB_URI` | `mongodb://localhost:27017/acceso_reventa` | Conexión a MongoDB o Cosmos DB, con el nombre de la base (**secreto** en producción) |
| `MONGO_TEST_URI` | vacío | Base para las pruebas de integración; debe apuntar a `pase-seguro-test`. Si queda vacía, esas pruebas se omiten |
| `QR_SECRET` | | Secreto HMAC compartido con Eventos y boletas, mínimo 16 caracteres (**secreto**) |
| `GATEWAY_URL` | | URL base del gateway del clúster |
| `GATEWAY_SECRET` | | Valor esperado en la cabecera `X-Gateway-Secret` (**secreto**) |
| `GATEWAY_TOKEN_PATH` | `/token` | Ruta del gateway que emite los tokens |
| `GATEWAY_TIMEOUT_MS` | `3000` | Espera máxima por llamada al gateway |
| `GATEWAY_MAX_RETRIES` | `2` | Reintentos ante 503 o tiempo agotado |
| `CLIENT_ID` | | Credencial Client Credentials del MID |
| `CLIENT_SECRET` | | Credencial Client Credentials del MID (**secreto**) |
| `TOPE_REVENTA_PCT` | `110` | Porcentaje máximo sobre el precio base en una reventa |
| `QR_API_URL` | `https://quickchart.io/qr` | URL del API de QR |
| `QR_API_KEY` | vacío | Llave opcional de QuickChart (**secreto**) |
| `QR_API_TIMEOUT_MS` | `3000` | Espera máxima por llamada a QuickChart |
| `QR_API_MAX_RETRIES` | `2` | Reintentos ante 5xx, 429 o error de red |
| `QR_CACHE_TTL_MS` | `300000` | Duración de la caché de imágenes QR (5 min) |
| `QR_CACHE_MAX_ITEMS` | `500` | Capacidad máxima de la caché |

---

## 5. Cómo ejecutar

**Con Docker Compose (MongoDB y el servicio):**

```bash
cp .env.example .env        # llenar QR_SECRET, GATEWAY_URL, GATEWAY_SECRET, CLIENT_ID, CLIENT_SECRET
docker compose up --build   # servicio en http://localhost:3000
docker compose down         # apaga; los datos quedan en el volumen datos_mongo
docker compose down -v      # apaga y borra los datos
```

- `Dockerfile`: imagen en dos etapas. La primera compila TypeScript. La segunda solo lleva `dist/`, los contratos y las dependencias de producción, corre con el usuario `node` y tiene `HEALTHCHECK` sobre `/health`.
- `compose.yaml`: MongoDB 7 con volumen persistente. El servicio espera a que Mongo esté sano antes de arrancar.

**Sin Docker (con un MongoDB local o administrado):**

```bash
pnpm seed     # carga los datos semilla (accesos y reventas sobre las boletas acordadas con Eventos y boletas)
pnpm dev      # desarrollo con recarga automática
# o en modo producción:
pnpm build && pnpm start
```

**Verificación:**

```bash
curl http://localhost:3000/health
curl http://localhost:3000/health/ready
```

**Clúster completo en local** (Eventos y boletas, MID Compras, gateway KrakenD y Keycloak): ver [`gateway/deploy/`](../gateway/deploy/) y [`GATEWAY-AZURE.md`](../GATEWAY-AZURE.md).

---

## 6. Cómo probar

```bash
pnpm test               # todas las pruebas
pnpm test:unit          # solo unitarias (no necesitan Mongo ni internet)
pnpm test:integration   # integración; usan MONGO_TEST_URI
pnpm lint               # ESLint
pnpm exec tsc --noEmit  # verificación de tipos
pnpm lint:openapi       # valida los contratos OpenAPI
```

El gateway, Eventos y boletas y QuickChart se simulan con dobles de prueba (`test/fakes/`) y servidores HTTP locales, así que las pruebas no dependen de internet.

| Qué se prueba | Archivo |
| --- | --- |
| Formato y firma del QR, QR alterado | `test/unit/domain/qr-codigo.test.ts`, `test/unit/adapters/qr-verifier.hmac.test.ts` |
| Reglas de validación de ingreso: doble uso, boleta no vendida, de otro evento o bloqueada, fallo al registrar | `test/unit/application/validar-ingreso.test.ts` |
| Registro de intentos (A-HU1) | `test/unit/application/registrar-acceso.test.ts`, `test/unit/adapters/accesos.routes.test.ts` |
| Estado de acceso (A-HU2), incluida la boleta sin historial | `test/unit/application/obtener-estado-acceso.test.ts`, `test/unit/adapters/estado-acceso.routes.test.ts` |
| Reventas sospechosas (A-HU3) | `test/unit/adapters/reventas.routes.test.ts`, `test/integration/reventa.repository.mongo.test.ts` |
| Generación del QR y degradación ante falla de QuickChart | `test/unit/application/generar-qr-boleta.test.ts`, `test/integration/quickchart-qr.client.test.ts` |
| Token, renovación ante 401, reintentos ante 503 | `test/integration/gateway-client.test.ts`, `test/unit/adapters/accesos.gateway.http.test.ts` |
| Consumo de los dos CRUD a través del gateway | `test/integration/arquitectura-comunicacion.test.ts` |
| Cabecera secreta del gateway, formato de errores y `/health` | `test/unit/adapters/gateway-secret.test.ts`, `test/unit/adapters/error-handler.test.ts`, `test/unit/health.test.ts` |

### Pipeline (GitHub Actions, solo por pull request)

- **Al abrir o actualizar un PR hacia `main` o `dev`** (`ci.yml`): se detectan los servicios que cambiaron. Para este servicio corren `pnpm lint`, la verificación de tipos, `pnpm test` y `pnpm lint:openapi`, y se construye la imagen. Si algo falla, el PR no se puede fusionar.
- **Al fusionar un PR a `main`** (`deploy.yml`): construye las imágenes y las publica en Azure Container Registry con la etiqueta del commit, entra por SSH a la VM de Azure y ejecuta `gateway/deploy/deploy.sh`, que descarga esas imágenes y levanta el clúster con Docker Compose. Luego corre la prueba de humo contra `/__health` del gateway; si falla, vuelve a la versión anterior.
- Ningún workflow usa el evento `push`.

**Por qué una VM de Azure:** un solo host corre todo el clúster con Docker Compose (servicios, MongoDB, PostgreSQL, KrakenD y Keycloak), con una dirección estable para el gateway, un único puerto público y un costo que cabe en el crédito de estudiante. Las imágenes se guardan en Azure Container Registry para no construirlas en la VM.

---

## 7. Ficha del API de tercero: QuickChart QR

| Campo | Detalle |
| --- | --- |
| Nombre | QuickChart, QR Code API |
| Documentación | <https://quickchart.io/documentation/qr-codes/> |
| Endpoint del MID que la usa | `GET /boletas/{codigo}/qr` |
| Qué hace | Genera imágenes PNG o SVG de códigos QR por HTTP, sin estado, con nivel de corrección de errores, margen y tamaño configurables |
| Por qué la elegimos | Encaja con la temática de acceso por QR, no exige SDK, responde rápido y tiene un nivel gratuito documentado |
| Límites y condiciones de uso | Nivel gratuito: hasta 60 peticiones por minuto por IP sin registro. La aplicación se identifica con `User-Agent: PaseSeguro-AccesoReventa/1.0` |
| Costo | 0 USD en el plan gratuito, suficiente para desarrollo y demostración |
| Autenticación | No obligatoria en el plan gratuito. Admite una llave opcional en la cabecera `X-QuickChart-Key`, tomada de `QR_API_KEY` |
| Protecciones | Espera máxima `QR_API_TIMEOUT_MS` (con `AbortController`), `QR_API_MAX_RETRIES` reintentos ante 5xx, 429 o error de red, validación de que la respuesta sea un PNG, y caché en memoria con TTL. Si llegan peticiones simultáneas por el mismo QR, se hace una sola llamada al proveedor |
| Si el tercero falla | En modo JSON responde 200 con `degradado: true` e `imagenBase64: null`, y entrega igual el `codigoQr` firmado, de modo que la validación en puerta sigue funcionando. Con `?formato=png` responde `503 proveedor_qr_no_disponible`. Nunca se exponen llaves ni mensajes internos del proveedor. Está declarado en el OpenAPI del MID |

---

## 8. Integración con el gateway

Rutas que el gateway enruta a este servicio:

| Ruta | Método | Alcance |
| --- | --- | --- |
| `/accesos` | GET, POST | `accesos:leer`, `accesos:escribir` |
| `/accesos/validar` | POST | según el contrato del MID |
| `/reventas` | GET | según el contrato del CRUD |
| `/boletas/{codigo}/estado-acceso` | GET | `accesos:leer` |
| `/boletas/{codigo}/qr` | GET | según el contrato del MID |

`/boletas/{codigo}/estado-acceso` y `/boletas/{codigo}/qr` pertenecen a este servicio, pero el resto de `/boletas` es de Eventos y boletas. Por eso en el gateway estas dos reglas van **antes** que la de `/boletas`.

---

## 9. Integrantes y aportes

| Integrante | GitHub | Historias y tareas | Aportes principales | Commits | PRs propios | PRs revisados o fusionados |
| --- | --- | --- | --- | --- | --- | --- |
| Juan Esteban Buitrago Chavez | [@yatoDx](https://github.com/yatoDx) | A-HU1; Gestión Docker y Gateway | Registro y consulta de intentos de ingreso (`POST` y `GET /accesos`). `Dockerfile` en dos etapas, `compose.yaml` con Mongo y middleware de la cabecera `X-Gateway-Secret`. Integración de A-HU2 y del QR externo con A-HU1 en `dev` | 4 | [#9](https://github.com/LordGuafa/clientes-pase-seguro/pull/9) | — |
| Samuel Aljure Bernal | [@LordGuafa](https://github.com/LordGuafa) | A-HU3; integración del MID; CI y gateway | Consulta de reventas sospechosas (`GET /reventas`). Integración completa del MID con ambos CRUD y separación de rutas y controladores. Pipeline de CI/CD, gateway local con KrakenD y documentación de las APIs | 22 | [#11](https://github.com/LordGuafa/clientes-pase-seguro/pull/11) (cerrado), [#13](https://github.com/LordGuafa/clientes-pase-seguro/pull/13) | Fusionó [#14](https://github.com/LordGuafa/clientes-pase-seguro/pull/14) |
| Juan David Córdoba | [@SP310WinAdoRR](https://github.com/SP310WinAdoRR) | A-HU2; API de tercero | `GET /boletas/{codigo}/estado-acceso`. Integración de QuickChart QR con sus contratos OpenAPI y pruebas E2E. Restauración de los puertos y adaptadores de salida | 4 | — | — |

Commits contados sobre `main`. Historial completo: [pull requests del repositorio](https://github.com/LordGuafa/clientes-pase-seguro/pulls?q=is%3Apr).

Notas de sincronización, revisiones y retrospectivas: `<enlace o carpeta>`

---

Electiva de Desarrollo Web Backend · Universidad Distrital Francisco José de Caldas
