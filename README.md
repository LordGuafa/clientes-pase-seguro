# Clúster Pase seguro

Plataforma de venta y control de acceso a eventos que combate la reventa abusiva y la falsificación de boletas. Cada boleta lleva un QR firmado, solo puede entrar una vez, y su reventa tiene un tope de precio y bloqueo de patrones sospechosos.

Este repositorio reúne los servicios de los dos grupos, los contratos OpenAPI, la configuración del gateway y la documentación del clúster.

| Documento | Contenido |
| --- | --- |
| [`ARQUITECTURA.md`](ARQUITECTURA.md) | Diagrama de la arquitectura desplegada y flujo de una petición |
| [`GATEWAY.md`](GATEWAY.md) | Líder y suplente del gateway, rutas, alcances, credenciales e historial de decisiones |
| [`GATEWAY-AZURE.md`](GATEWAY-AZURE.md) | Guía de despliegue en Azure y entorno local |
| [`Acceso y reventa/README.md`](Acceso%20y%20reventa/README.md) | README del grupo Acceso y reventa |
| [`Eventos y boletas/README.Md`](Eventos%20y%20boletas/README.Md) | README del grupo Eventos y boletas (CRUD y MID Compras) |

- URL del gateway (Azure): <http://20.80.12.206:8080> · Documentación de todas las APIs (Scalar): <http://20.80.12.206:8080/docs> · Salud: <http://20.80.12.206:8080/__health>
- Tablero Scrumban del clúster: `<enlace>`
- Video de respaldo de la demostración: `<enlace>`

---

## 1. Grupos, lenguajes y frameworks

| Grupo | Servicios | Lenguaje | Framework | Base de datos |
| --- | --- | --- | --- | --- |
| Eventos y boletas | CRUD Eventos y boletas, MID Compras | Python 3.12 | FastAPI | PostgreSQL 16 (relacional) |
| Acceso y reventa | CRUD Accesos y reventas, MID Validación de ingreso, QR y transferencia | TypeScript (Node.js 22) | Express 5 | MongoDB 7 (no relacional) |

Los dos grupos difieren en lenguaje **y** framework, así que el clúster cumple la regla de diversidad tecnológica. El clúster tiene al menos una base no relacional (MongoDB, en Acceso y reventa).

---

## 2. Estructura del repositorio

```
clientes-pase-seguro/
├── Eventos y boletas/      CRUD del grupo Eventos y boletas (FastAPI + PostgreSQL)
│   └── mid-compras/        MID Compras del mismo grupo (FastAPI)
├── Acceso y reventa/       CRUD y MID del grupo Acceso y reventa (Express + MongoDB)
├── gateway/
│   ├── krakend.json        configuración del gateway: rutas, validación JWT y alcances
│   ├── deploy/             Docker Compose del clúster, Keycloak local y script de despliegue
│   └── docs/               contrato unificado y documentación Scalar servida por el gateway
├── .github/workflows/      CI por pull request y despliegue al fusionar a main
├── ARQUITECTURA.md
├── GATEWAY.md
└── GATEWAY-AZURE.md
```

---

## 3. Contratos OpenAPI

| API | Grupo | Contrato |
| --- | --- | --- |
| CRUD Eventos y boletas | Eventos y boletas | Se genera desde el código de FastAPI (`app.openapi()`) durante el despliegue y se une al contrato unificado que publica Scalar |
| MID Compras | Eventos y boletas | [`Eventos y boletas/mid-compras/openapi.json`](Eventos%20y%20boletas/mid-compras/openapi.json) |
| CRUD Accesos y reventas | Acceso y reventa | [`Acceso y reventa/openapi/crud-accesos-reventas.yaml`](Acceso%20y%20reventa/openapi/crud-accesos-reventas.yaml) |
| MID Validación de ingreso, QR y transferencia | Acceso y reventa | [`Acceso y reventa/openapi/mid-acceso-reventa.yaml`](Acceso%20y%20reventa/openapi/mid-acceso-reventa.yaml) |
| Contrato unificado del clúster | Gateway | Lo genera `gateway/docs/build-openapi.py` en cada despliegue, cruzando los contratos con las rutas de KrakenD, y se sirve en <http://20.80.12.206:8080/docs/openapi.json> |

**Reglas de cambio:**
- Contrato primero: un cambio de ruta, cuerpo, respuesta o alcance se hace por pull request **antes** del código que lo implementa.
- Un PR que modifica un contrato necesita la aprobación del grupo que consume esa API y del líder del gateway (ver [`GATEWAY.md`](GATEWAY.md)).
- Después de fusionarlo se regenera `gateway/docs/openapi.json`.

**Acuerdos comunes:**

- **Formato de error:** `{ "codigo": "boleta_ya_usada", "mensaje": "...", "detalle": {} }`.
- **Identificador de boleta:** `codigo` (UUID).
- **QR:** `codigo.firma`, donde `firma` es el HMAC-SHA256 del código con `QR_SECRET`, en Base64. Lo emite MID Compras y lo verifica Acceso y reventa.
- **Datos semilla:** los mismos códigos de boleta y eventos en los dos grupos.

---

## 4. Integraciones del clúster

| # | Consumidor | Proveedor | Endpoint | Alcance |
| --- | --- | --- | --- | --- |
| 1 | MID Compras | Acceso y reventa | `GET /boletas/{codigo}/estado-acceso` | `accesos:leer` |
| 2 | MID Acceso y reventa | Eventos y boletas | `GET /boletas/{codigo}`, `GET /eventos/{id}` (validar ingreso y transferir) y `PATCH /boletas/{codigo}/propietario` (transferir) | `boletas:leer`, `boletas:escribir` |

Todas pasan por el gateway con un token Client Credentials. Ningún servicio llama a otro directamente.

---

## 5. Ejecutar el clúster completo en local

Requisitos: Docker Desktop y Python 3.12. Desde la raíz:

```powershell
py -3.12 gateway/deploy/prepare-local.py
docker compose -p pase-seguro-local --env-file gateway/deploy/.env.local -f gateway/deploy/compose.yml -f gateway/deploy/compose.local.yml up -d --build --wait
py -3.12 gateway/deploy/check-local.py
```

Esto levanta PostgreSQL, MongoDB, los tres servicios, Keycloak con los clientes de desarrollo, KrakenD en `http://127.0.0.1:8080` y la documentación en `http://127.0.0.1:8080/docs`. El paso a paso y el despliegue en Azure están en [`GATEWAY-AZURE.md`](GATEWAY-AZURE.md).

---

## 6. Pipeline

- **Al abrir o actualizar un pull request** hacia `main` o `dev` (`.github/workflows/ci.yml`): se detectan los servicios que cambiaron y corren sus pruebas, linters y construcción de imagen. Si cambió el gateway, se valida `krakend.json` con `krakend check`.
- **Al fusionar a `main`** (`.github/workflows/deploy.yml`): construye las imágenes y las publica en Azure Container Registry, despliega en la VM de Azure por SSH con `gateway/deploy/deploy.sh` y corre la prueba de humo contra el gateway. Si algo falla, vuelve a la versión anterior. El detalle está en [`ARQUITECTURA.md`](ARQUITECTURA.md#2-diagrama-de-despliegue).
- Ningún workflow usa el evento `push`. La rama `main` está protegida y todo cambio entra por pull request aprobado.

---

## 7. Guion de la demostración

| Paso | Acción | Resultado esperado |
| --- | --- | --- |
| 1 | Llamar sin token | 401 |
| 2 | Con el token de Compras, `PATCH /boletas/{codigo}/propietario` | 403 (no tiene `boletas:escribir`) |
| 3 | `POST /compras/reservar` de 2 boletas | 201, boletas reservadas y hora de vencimiento |
| 4 | `POST /compras/{id}/confirmar` | 200, boletas vendidas con su QR firmado |
| 5 | `POST /accesos/validar` con ese QR | 200, acceso aceptado |
| 6 | Repetir el paso 5 | 409 `boleta_ya_usada` |
| 7 | `POST /accesos/validar` con un QR alterado | 400 |
| 8 | `POST /reventas/transferir` de la segunda boleta al precio base | 201, el propietario cambia |
| 9 | `POST /reventas/transferir` a un precio mayor al tope | 422 |
| 10 | Tres reventas seguidas del mismo vendedor | La tercera, 409 `reventa_bloqueada` |
| 11 | `POST /compras/{id}/confirmar` de una compra vencida | 409 `reserva_vencida` |
| 12 | Consultar un código de boleta inexistente | 404 |
| 13 | Apagar Acceso y reventa y repetir el paso 3 | 503 |

Para recorrer el guion se usa el cliente `demo` (ver [`GATEWAY.md`](GATEWAY.md#4-credenciales-y-alcances)), desde Scalar en `/docs` o desde la colección de pruebas: `<ruta o enlace a la colección Postman/Bruno>`.

Los pasos 8 a 10 dependen de `POST /reventas/transferir`, disponible desde el PR #19 (3 de diciembre).

---

Electiva de Desarrollo Web Backend · Universidad Distrital Francisco José de Caldas
