# Grupo Eventos y boletas: Clúster Pase seguro

Servicios del grupo **Eventos y boletas** de la plataforma de boletería anti-reventa con control de acceso por código QR firmado (**Clúster Pase seguro**). El grupo administra los eventos y su inventario de boletas, y se encarga de reservar, confirmar la compra y emitir los QR firmados.

| API | Carpeta | Puerto local |
| --- | --- | --- |
| CRUD Eventos y boletas | [`Eventos y boletas/`](.) | 8001 |
| MID Compras | [`mid-compras/`](mid-compras) | 8002 |

- Diagrama de la arquitectura: [`ARQUITECTURA.md`](../ARQUITECTURA.md)
- [`GATEWAY.md`](../GATEWAY.md) / [`GATEWAY-AZURE.md`](../GATEWAY-AZURE.md): líder del gateway, rutas y despliegue
- URL del gateway (Azure): <http://20.80.12.206:8080> · Documentación de las APIs: <http://20.80.12.206:8080/docs>
- Tablero Scrumban: `<enlace>`

---

## 1. Lenguaje y framework

| | Eventos y boletas (este grupo) | Acceso y reventa (grupo vecino) |
| --- | --- | --- |
| Lenguaje | Python 3.12 | TypeScript sobre Node.js 22 |
| Framework | FastAPI | Express 5 |
| Base de datos | PostgreSQL 16 (relacional), SQLAlchemy 2 | MongoDB 7 (no relacional) |
| Validación | Pydantic | Zod |
| Pruebas | Pytest + HTTPX | Vitest + Supertest |

Los dos grupos difieren en lenguaje **y** framework, así que el clúster cumple la regla de diversidad.

**Arquitectura del CRUD:** por capas.

```
HTTP (FastAPI) → rutas → servicios → repositorios → SQLAlchemy → PostgreSQL

app/
├── api/           rutas, cabecera del gateway y manejo de errores
├── schemas/       modelos Pydantic de entrada y salida
├── services/      reglas del CRUD
├── repositories/  acceso a PostgreSQL
├── models/        entidades SQLAlchemy (Evento, Boleta)
├── core/          configuración y conexión
└── seed.py        datos semilla
```

**MID Compras** reutiliza los modelos del CRUD (paquete `app`) y la misma base PostgreSQL, y agrega la tabla `compras`. Así, el CRUD ve la reserva, la venta y el nuevo propietario sin duplicar el inventario. Consulta a Acceso y reventa solo a través del gateway.

---

## 2. APIs

Todas las rutas de negocio exigen la cabecera `x-gateway-secret`, que agrega el gateway. Sin ella responden 401. Solo `/health` (y `/health/ready` en el CRUD) quedan sin esta cabecera. El contrato OpenAPI de cada API se genera desde el código y se publica en `/openapi.json`, con documentación interactiva en `/docs`.

### 2.1 API CRUD: Eventos y boletas (PostgreSQL)

Contrato: se genera desde el código (`/openapi.json` del servicio). En cada despliegue el pipeline lo exporta con `app.openapi()` y lo une al contrato unificado que se publica en <http://20.80.12.206:8080/docs>.

| Método y ruta | Historia | Qué hace | Códigos |
| --- | --- | --- | --- |
| `GET /eventos` | E-HU2 | Lista eventos con filtros `estado`, `desde`, `hasta` y paginación | 200 |
| `GET /eventos/{id}` | E-HU2 | Detalle del evento con la cantidad de boletas disponibles | 200, 404 |
| `POST /eventos` | E-HU1 | Crea el evento y genera una boleta `disponible` con código UUID único por cada cupo de aforo. Una fecha en el pasado o un aforo menor a 1 responden 400 | 201, 400 |
| `PUT /eventos/{id}` | | Actualiza los datos y el estado del evento | 200, 400, 404 |
| `DELETE /eventos/{id}` | | Cancela el evento. Si ya tiene boletas vendidas responde 409 | 204, 404, 409 |
| `GET /boletas` | | Lista boletas con filtros `eventoId`, `estado`, `propietarioId` y paginación | 200 |
| `GET /boletas/{codigo}` | E-HU3 | Detalle de una boleta. Un código inexistente responde 404 | 200, 404 |
| `PATCH /boletas/{codigo}/propietario` | | Cambia el propietario y el precio pagado. Lo usa Acceso y reventa en una transferencia y exige `boletas:escribir`. Una boleta reservada responde 409 | 200, 400, 404, 409 |
| `GET /health` | | El proceso está vivo | 200 |
| `GET /health/ready` | | Comprueba PostgreSQL | 200, 503 |

**Tablas:** `eventos` (id, nombre, recinto, fecha_hora, aforo, precio_base, estado) y `boletas` (codigo UUID, evento_id, estado `disponible`, `reservada`, `vendida` o `usada`, propietario_id, precio_pagado, reservada_hasta).

### 2.2 API MID: Compras

Contrato: [`mid-compras/openapi.json`](mid-compras/openapi.json)

Su credencial (`client_id` de Compras) tiene el alcance `accesos:leer` para consultar `GET /boletas/{codigo}/estado-acceso` en Acceso y reventa.

**`POST /compras/reservar`** con `{ "eventoId", "compradorId", "cantidad" }` (E-HU4, E-HU6)

| Regla | Respuesta |
| --- | --- |
| El evento no existe | 404 `evento_inexistente` |
| El evento no está `activo` | 409 `evento_no_disponible` |
| El comprador superaría `MAX_BOLETAS` (4) boletas para el evento | 409 `limite_excedido` |
| No hay suficientes boletas disponibles | 409 `sin_boletas` |
| Bloquea las boletas `MINUTOS_BLOQUEO` (10) minutos. Las filas se toman con `SELECT ... FOR UPDATE`, así que dos compradores no pueden bloquear la misma boleta | |
| Por cada boleta consulta su estado de acceso en Acceso y reventa. Si está `bloqueada` o ya tuvo ingreso, la descarta y toma otra | |
| Acceso y reventa no responde (la reserva se revierte) | 503 `servicio_no_disponible` |
| Todo en orden: crea la compra `pendiente` con las boletas, el total (`precio_base * cantidad`), `venceEn` en UTC y los datos de Ticketmaster si el evento está vinculado | 201 |

**`POST /compras/{id}/confirmar`** con `{ "referenciaPago" }` (E-HU5)

| Regla | Respuesta |
| --- | --- |
| La compra no existe | 404 `compra_inexistente` |
| Ya estaba confirmada: devuelve la misma compra (idempotente) | 200 |
| Pasó el tiempo de bloqueo: la compra pasa a `vencida` y las boletas se liberan | 409 `reserva_vencida` |
| Todo en orden: las boletas pasan a `vendida`, con el comprador como propietario, y cada una recibe su QR firmado | 200 |

**Formato del QR:** `codigo.firma`, donde `firma` es el HMAC-SHA256 del código con `QR_SECRET`, en Base64. Es el mismo formato que verifica Acceso y reventa.

**Liberación de reservas vencidas:** al confirmar, al reservar en el mismo evento y con una tarea periódica que corre cada 5 segundos.

### 2.3 Consumo de Acceso y reventa a través del gateway

| Situación | Qué hace el MID |
| --- | --- |
| Token | Lo pide en `GATEWAY_URL + GATEWAY_TOKEN_PATH` con `CLIENT_ID` y `CLIENT_SECRET` (Client Credentials) |
| 401 | Pide un token nuevo y reintenta una sola vez |
| 403, 5xx, tiempo agotado (`GATEWAY_TIMEOUT_MS`) o respuesta con formato inválido | Revierte la reserva y responde `503 servicio_no_disponible` |

---

## 3. Instalación de dependencias

Requisitos: Python 3.12 y Docker con el plugin `compose`.

```bash
git clone https://github.com/LordGuafa/clientes-pase-seguro.git
cd "clientes-pase-seguro/Eventos y boletas"
python -m venv .venv
source .venv/bin/activate            # PowerShell: .\.venv\Scripts\Activate.ps1
python -m pip install -e ".[test]"   # CRUD con dependencias de prueba
cd mid-compras && python -m pip install -r requirements.txt && cd ..   # MID (instala el CRUD como paquete + httpx)
```

**Dependencias de producción**

| Dependencia | API | Para qué se usa |
| --- | --- | --- |
| `fastapi` | CRUD y MID | Framework web: rutas, validación con Pydantic y OpenAPI automático |
| `uvicorn[standard]` | CRUD y MID | Servidor ASGI que ejecuta las aplicaciones FastAPI |
| `sqlalchemy` | CRUD y MID | ORM: modelos `Evento`, `Boleta` y `Compra`, consultas y bloqueo de filas |
| `psycopg[binary]` | CRUD y MID | Driver de PostgreSQL que usa SQLAlchemy |
| `pydantic-settings` | CRUD y MID | Lee y valida las variables de entorno y el archivo `.env` |
| `httpx` | MID | Cliente HTTP hacia el gateway y Ticketmaster, con tiempo máximo de espera |
| `eventos-y-boletas` (local, `-e ../Eventos y boletas`) | MID | Reutiliza los modelos y la conexión del CRUD |

**Dependencias de prueba** (`.[test]`)

| Dependencia | Para qué se usa |
| --- | --- |
| `pytest` | Corre las pruebas |
| `httpx` | Lo usa el `TestClient` de FastAPI para hacer peticiones a la app dentro de las pruebas |

---

## 4. Variables de entorno

Copiar `.env.example` a `.env` en cada carpeta y completar. Los secretos nunca van en el repositorio: en el despliegue se configuran como secretos de GitHub y en el entorno de la VM.

**CRUD Eventos y boletas**

| Variable | Ejemplo | Descripción |
| --- | --- | --- |
| `NOMBRE_APP` | `Eventos y boletas` | Nombre de la aplicación |
| `PUERTO` | `8001` | Puerto local |
| `NOMBRE_BASE_DATOS` | `eventos_boletas` | Base que crea el contenedor de PostgreSQL |
| `USUARIO_BASE_DATOS` | `pase_seguro` | Usuario de PostgreSQL |
| `CLAVE_BASE_DATOS` | `clave_local` | Clave de PostgreSQL (**secreto** en producción) |
| `URL_BASE_DATOS` | `postgresql+psycopg://pase_seguro:clave_local@localhost:5433/eventos_boletas` | Conexión de SQLAlchemy; debe coincidir con las tres anteriores (**secreto** en producción) |
| `SECRETO_GATEWAY` | | Valor esperado en la cabecera `x-gateway-secret` (**secreto**) |

**MID Compras**

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `URL_BASE_DATOS` | | La misma base del CRUD (**secreto** en producción) |
| `SECRETO_GATEWAY` | | Valor esperado en la cabecera `x-gateway-secret` (**secreto**) |
| `GATEWAY_URL` | `http://localhost:8080` | URL base del gateway |
| `GATEWAY_TOKEN_PATH` | `/token` | Ruta del gateway que emite los tokens |
| `GATEWAY_TIMEOUT_MS` | `3000` | Espera máxima por llamada al gateway |
| `CLIENT_ID` | | Credencial Client Credentials de Compras |
| `CLIENT_SECRET` | | Credencial Client Credentials de Compras (**secreto**) |
| `QR_SECRET` | | Secreto HMAC compartido con Acceso y reventa (**secreto**) |
| `MAX_BOLETAS` | `4` | Boletas máximas por comprador y evento |
| `MINUTOS_BLOQUEO` | `10` | Minutos que dura una reserva sin confirmar |
| `TICKETMASTER_API_KEY` | vacío | Llave de Ticketmaster Discovery (**secreto**) |
| `TICKETMASTER_BASE_URL` | `https://app.ticketmaster.com` | URL base de Ticketmaster |
| `TICKETMASTER_EVENTOS` | `{}` | JSON que vincula eventos locales con IDs de Discovery, por ejemplo `{"evt-1":"ID_DE_DISCOVERY"}` |

---

## 5. Cómo ejecutar

**1. PostgreSQL con Docker Compose** (desde `Eventos y boletas/`):

```bash
cp .env.example .env
docker compose up -d     # PostgreSQL 16 en el puerto 5433 del computador, datos en el volumen datos_postgres
```

**2. CRUD** (crea las tablas y carga los datos semilla al iniciar):

```bash
uvicorn app.main:app --reload --port 8001
```

**3. MID Compras** (desde `mid-compras/`, con el CRUD ya iniciado al menos una vez):

```bash
cp .env.example .env     # misma URL_BASE_DATOS del CRUD y mismo QR_SECRET de Acceso y reventa
uvicorn mid_compras.main:app --port 8002
```

**Verificación:**

```bash
curl http://localhost:8001/health
curl http://localhost:8001/health/ready
curl http://localhost:8002/health
```

Documentación interactiva: <http://localhost:8001/docs> y <http://localhost:8002/docs>.

**Apagar:** `docker compose down` conserva los datos; `docker compose down -v` los borra.

**Revisar la base:**

```bash
docker compose exec postgres psql -U pase_seguro -d eventos_boletas
# \dt   ·   SELECT estado, COUNT(*) FROM boletas GROUP BY estado;   ·   \q
```

**Imágenes Docker:** el `Dockerfile` del CRUD instala el paquete y expone el puerto 8001. El del MID (`mid-compras/Dockerfile`) se construye con `Eventos y boletas/` como contexto, porque copia el paquete `app` del CRUD, y expone el 8002 con `HEALTHCHECK` sobre `/health`. **Clúster completo en local** (Acceso y reventa, gateway KrakenD y Keycloak): ver [`gateway/deploy/`](../gateway/deploy/).

---

## 6. Cómo probar

```bash
# CRUD (desde Eventos y boletas/)
python -m pytest -q

# MID (desde mid-compras/)
python -m pytest tests -q
```

Las pruebas usan SQLite temporal y simulan el gateway y Ticketmaster, así que no necesitan PostgreSQL ni internet.

| Qué se prueba | Prueba |
| --- | --- |
| Crear un evento genera sus boletas con códigos únicos (E-HU1) | `tests/test_eventos.py::test_crear_evento_genera_boletas` |
| Fecha en el pasado responde 400 | `test_rechaza_evento_con_fecha_pasada` |
| Detalle con la cantidad de boletas disponibles (E-HU2) | `test_detalle_evento_incluye_cantidad_disponible` |
| Filtros por estado y fecha, y paginación de eventos | `test_listar_eventos_filtra_por_estado_fecha_y_pagina` |
| Actualizar evento; 404 en consulta y actualización | `test_actualizar_evento_modifica_datos_y_estado`, `test_evento_inexistente_responde_404_en_consulta_y_actualizacion` |
| Cancelar sin boletas vendidas (204) y con boletas vendidas (409) | `test_cancelar_evento_sin_boletas_vendidas`, `test_rechaza_cancelar_evento_con_boleta_vendida` |
| Rechazo sin la cabecera secreta del gateway | `test_rechaza_peticion_sin_secreto_gateway` |
| Consultar boleta y cambiar propietario; código inexistente responde 404 (E-HU3) | `tests/test_boletas.py::test_consultar_boleta_y_actualizar_propietario`, `test_boleta_inexistente_responde_404` |
| Filtros y paginación de boletas | `test_listar_boletas_filtra_por_evento_estado_y_propietario`, `test_listar_boletas_aplica_paginacion` |
| Flujo de compras: reservar, límites, vencimiento, confirmación idempotente y QR | `mid-compras/tests/test_compras.py::test_flujo_compras` |

### Pipeline (GitHub Actions, solo por pull request)

- **Al abrir o actualizar un PR hacia `main` o `dev`** (`ci.yml`): se detectan los servicios que cambiaron. Para el CRUD corre `pytest`; para el MID corre `pytest tests`, y se construye la imagen de cada uno. Si algo falla, el PR no se puede fusionar.
- **Al fusionar un PR a `main`** (`deploy.yml`): construye las imágenes y las publica en Azure Container Registry con la etiqueta del commit, entra por SSH a la VM de Azure y ejecuta `gateway/deploy/deploy.sh`, que descarga esas imágenes y levanta el clúster con Docker Compose. Luego corre la prueba de humo contra `/__health` del gateway; si falla, vuelve a la versión anterior.
- Ningún workflow usa el evento `push`.

**Por qué una VM de Azure:** un solo host corre todo el clúster con Docker Compose (servicios, PostgreSQL, MongoDB, KrakenD y Keycloak), con una dirección estable para el gateway, un único puerto público y un costo que cabe en el crédito de estudiante. Las imágenes se guardan en Azure Container Registry para no construirlas en la VM.

---

## 7. Ficha del API de tercero: Ticketmaster Discovery

| Campo | Detalle |
| --- | --- |
| Nombre | Ticketmaster Discovery API v2 |
| Documentación | <https://developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/> |
| Endpoint del MID que la usa | `POST /compras/reservar` |
| Qué hace | Consulta datos públicos de eventos, recintos y artistas en Ticketmaster |
| Por qué la elegimos | Es del mismo dominio de boletería y enriquece la reserva con el nombre y la URL oficial del evento equivalente. El estado, el aforo y el precio del evento local son los que deciden si se puede reservar; Ticketmaster solo aporta información. Las operaciones de venta de Ticketmaster están en su Partner API, de acceso restringido |
| Límites y condiciones de uso | Cuota por defecto de 5.000 llamadas diarias por llave, a 5 peticiones por segundo según la guía de inicio (la FAQ habla de 2 por segundo). Al superarla responde 429. Solo se consultan los eventos vinculados en `TICKETMASTER_EVENTOS` |
| Costo | Gratuito con una llave de desarrollador |
| Autenticación | Llave de API en el parámetro `apikey`, tomada de `TICKETMASTER_API_KEY` |
| Protecciones | Espera máxima de 2 s por operación, un reintento ante error de red, timeout o 5xx, caché en memoria de 5 minutos y caché del fallo por 30 segundos para no insistir con un proveedor caído |
| Si el tercero falla | La reserva sigue funcionando. Si hay una respuesta en caché, se devuelve marcada con `desactualizado: true`; si no, se devuelve `ticketmaster: null`. Un evento sin vínculo también devuelve `ticketmaster: null`. Nunca se expone la llave ni los mensajes internos del proveedor. Está declarado en el OpenAPI del MID (`ticketmaster` puede ser `null` y trae `desactualizado`) |

---

## 8. Integración con el gateway

| Ruta | Método | Servicio | Alcance |
| --- | --- | --- | --- |
| `/eventos` | GET, POST | CRUD | `demo` |
| `/eventos/{id}` | GET | CRUD | `boletas:leer`, `demo` |
| `/eventos/{id}` | PUT, DELETE | CRUD | `demo` |
| `/boletas` | GET | CRUD | `demo` |
| `/boletas/{codigo}` | GET | CRUD | `boletas:leer`, `demo` |
| `/boletas/{codigo}/propietario` | PATCH | CRUD | `boletas:escribir`, `demo` |
| `/compras/reservar`, `/compras/{id}/confirmar` | POST | MID | `demo` |

El gateway acepta la petición si el token trae alguno de los alcances de la columna (según `gateway/krakend.json`). `PATCH /boletas/{codigo}/propietario` lo usa Acceso y reventa en `POST /reventas/transferir`.

`/boletas/{codigo}/estado-acceso` y `/boletas/{codigo}/qr` son de Acceso y reventa. En el gateway esas dos reglas van **antes** que la regla general de `/boletas`.

---

## 9. Integrantes y aportes

| Integrante | GitHub | Historias y tareas | Aportes principales | Commits en `main` | PRs propios | PRs fusionados |
| --- | --- | --- | --- | --- | --- | --- |
| Xiomara Arias | [@xsarias](https://github.com/xsarias) | E-HU1, E-HU2, E-HU3 | CRUD de eventos y boletas: modelos, rutas, servicios, repositorios, datos semilla y pruebas. Guía del pipeline con GitHub Actions y Azure | 2 | — | [#12](https://github.com/LordGuafa/clientes-pase-seguro/pull/12) |
| César Pulido | [@cesarSPC](https://github.com/cesarSPC) | Suplente del líder del gateway; E-HU4, E-HU5, E-HU6; API de tercero | MID Compras: reserva con bloqueo, confirmación idempotente, QR firmado, consulta a Acceso y reventa por el gateway e integración con Ticketmaster Discovery. Stack local del gateway con Keycloak y documentación Scalar. Ajustes a `deploy.sh` y generación del OpenAPI del CRUD en el despliegue | 4 | [#21](https://github.com/LordGuafa/clientes-pase-seguro/pull/21) | — |
| Carlos Celis | [@Cach2027](https://github.com/Cach2027) | Despliegue | Publicación de las imágenes en Azure Container Registry, `deploy.sh` desde ACR, validación de KrakenD en el CI, tiempo máximo del gateway y despliegue por SSH con vuelta a la versión anterior | 5 | [#12](https://github.com/LordGuafa/clientes-pase-seguro/pull/12), [#14](https://github.com/LordGuafa/clientes-pase-seguro/pull/14), [#17](https://github.com/LordGuafa/clientes-pase-seguro/pull/17), [#18](https://github.com/LordGuafa/clientes-pase-seguro/pull/18) | [#17](https://github.com/LordGuafa/clientes-pase-seguro/pull/17), [#19](https://github.com/LordGuafa/clientes-pase-seguro/pull/19), [#21](https://github.com/LordGuafa/clientes-pase-seguro/pull/21), [#23](https://github.com/LordGuafa/clientes-pase-seguro/pull/23) |

Commits contados sobre `main` al 4 de diciembre de 2026, sin contar los de fusión. Historial completo: [pull requests del repositorio](https://github.com/LordGuafa/clientes-pase-seguro/pulls?q=is%3Apr).

Notas de sincronización, revisiones y retrospectivas: `<enlace o carpeta>`

---

Electiva de Desarrollo Web Backend · Universidad Distrital Francisco José de Caldas
