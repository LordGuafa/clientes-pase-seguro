# Gateway del clúster Pase seguro

- URL del gateway (VM de Azure): <http://20.80.12.206:8080>
- Documentación de las APIs (Scalar): <http://20.80.12.206:8080/docs>
- Salud del gateway: <http://20.80.12.206:8080/__health>
- Registro de imágenes: `paseseguroeminencias.azurecr.io`

## 1. Líder del gateway

| | |
| --- | --- |
| Líder | Samuel Aljure Bernal ([@LordGuafa](https://github.com/LordGuafa)), grupo Acceso y reventa |
| Suplente | César Pulido ([@cesarSPC](https://github.com/cesarSPC)), grupo Eventos y boletas |
| Designado el | 18 de noviembre de 2026, por acuerdo de los dos grupos |

### Responsabilidades

- Coordinar la configuración de KrakenD (`gateway/krakend.json`) y del compose de despliegue (`gateway/deploy/`).
- Emitir las credenciales de cada servicio (`client_id` y `client_secret`) y mantener la forma de los alcances, en acuerdo con los dos grupos.
- Revisar y aprobar los pull requests que cambian el gateway o los contratos, junto con el grupo que consume la API afectada.
- Mantener la colección de pruebas con el guion de la demostración.
- Ser el punto de contacto cuando falla una integración entre grupos.

Liderar no significa hacer todo el trabajo: las tareas del gateway se reparten en el tablero y se entregan por pull request como las demás.

### Cómo se toman las decisiones

1. Quien propone un cambio en rutas, alcances, credenciales o contratos abre un issue en el tablero del clúster y luego un pull request.
2. El PR necesita dos aprobaciones: la del líder (o del suplente) y la de al menos una persona del grupo afectado.
3. Si los grupos no se ponen de acuerdo, se resuelve en la siguiente reunión de sincronización y la decisión queda anotada en las notas de la reunión.
4. Un cambio urgente que rompe la demostración puede fusionarse con la aprobación del líder y de cualquier persona del otro grupo. Se informa en el canal del clúster.

### Si el líder no está disponible

El suplente asume las mismas responsabilidades y permisos de aprobación. Los secretos de despliegue están en GitHub (entorno `production`) y en `~/pase-seguro.env` de la VM, no en el equipo del líder, así que el suplente puede operar sin depender de él. Si el líder no responde en 24 horas, cualquiera de los dos grupos puede pedir al suplente que asuma.

---

## 2. Herramientas

| Pieza | Herramienta | Dónde |
| --- | --- | --- |
| Gateway | KrakenD Community Edition 2.10 | `gateway/krakend.json` (plantilla con variables de entorno) |
| Emisor de tokens | Keycloak 26 (realm `pase-seguro`), en local y en la VM de Azure. El gateway lo alcanza en `OAUTH_TOKEN_HOST` (por defecto `http://identity:8080`, dentro de la red de Compose) | `gateway/deploy/compose.local.yml`, `gateway/deploy/realm.local.json` |
| Documentación | Scalar, servida por el mismo gateway en `/docs` | `gateway/docs/` |
| Despliegue | Docker Compose en una VM de Azure, con imágenes publicadas en Azure Container Registry | `gateway/deploy/compose.yml`, `gateway/deploy/deploy.sh`, `.github/workflows/deploy.yml` |

KrakenD CE no emite tokens. La ruta `POST /token` del gateway reenvía la petición al endpoint de tokens del proveedor OAuth, así que los servicios usan una sola URL base (`GATEWAY_URL`) para pedir el token y para llamar a los vecinos.

---

## 3. Cómo funciona la seguridad

1. Un servicio pide un token en `POST /token` con su `client_id` y su `client_secret` (Client Credentials).
2. El proveedor OAuth devuelve un JWT firmado con RS256, de corta duración, con los permisos del cliente en el claim `permissions` (`JWT_ROLES_CLAIM`).
3. En cada ruta protegida, KrakenD valida la firma contra el JWKS (`JWT_JWK_URL`), el emisor (`JWT_ISSUER`), la audiencia (`JWT_AUDIENCE`), el vencimiento y que el token tenga alguno de los alcances exigidos.
4. Si todo está en orden, reenvía la petición al servicio y le agrega la cabecera `X-Gateway-Secret`. El cliente nunca ve ese valor.
5. Cada servicio rechaza las peticiones que no traen la cabecera secreta correcta. Así nadie puede llamarlo saltándose el gateway. Además, los servicios no publican puertos: solo KrakenD (8080) es accesible desde fuera de la red privada de Compose.

| Respuesta | Quién la produce | Cuándo |
| --- | --- | --- |
| 401 | Gateway | Token ausente, inválido o vencido |
| 403 | Gateway | Token válido, pero sin el alcance que exige la ruta |
| 503 | Gateway o el servicio consumidor | El servicio no respondió dentro del tiempo máximo (10 s) o está caído |
| 401 / 403 | Servicio | La petición llegó sin la cabecera `X-Gateway-Secret` correcta (llamada directa) |

---

## 4. Credenciales y alcances

| Cliente | Lo usa | Alcances |
| --- | --- | --- |
| `compras` | MID Compras | `accesos:leer` |
| `acceso` | MID Acceso y reventa | `boletas:leer`, `boletas:escribir`, `accesos:leer`, `accesos:leer-intentos`, `accesos:escribir` |
| `demo` | Colección de pruebas y Scalar | `demo` (permite todas las rutas de la demostración) |

| Alcance | Permite |
| --- | --- |
| `boletas:leer` | Consultar boletas y eventos |
| `boletas:escribir` | Cambiar el propietario de una boleta |
| `accesos:leer` | Consultar el estado de acceso de una boleta |
| `accesos:leer-intentos` | Listar los intentos de ingreso |
| `accesos:escribir` | Registrar intentos de ingreso |

En Azure, los secretos de los clientes están en `~/pase-seguro.env` de la VM (permisos 600) y en el entorno `production` de GitHub. En local, `prepare-local.py` los genera en `gateway/deploy/.env.local`. Ninguno se sube al repositorio.

---

## 5. Rutas

El enrutamiento es por prefijo. Las rutas específicas de Acceso y reventa bajo `/boletas` van **antes** de `/boletas/{codigo}` en `krakend.json`, porque el resto de `/boletas` es de Eventos y boletas.

| Método | Ruta | Servicio | Alcances aceptados |
| --- | --- | --- | --- |
| POST | `/token` | Proveedor OAuth | Público |
| GET | `/eventos` | Eventos y boletas | `demo` |
| POST | `/eventos` | Eventos y boletas | `demo` |
| GET | `/eventos/{id_evento}` | Eventos y boletas | `boletas:leer`, `demo` |
| PUT, DELETE | `/eventos/{id_evento}` | Eventos y boletas | `demo` |
| GET | `/boletas` | Eventos y boletas | `demo` |
| GET | `/boletas/{codigo}/estado-acceso` | Acceso y reventa | `accesos:leer`, `demo` |
| GET | `/boletas/{codigo}/qr` | Acceso y reventa | `demo` |
| PATCH | `/boletas/{codigo}/propietario` | Eventos y boletas | `boletas:escribir`, `demo` |
| GET | `/boletas/{codigo}` | Eventos y boletas | `boletas:leer`, `demo` |
| POST | `/compras/reservar` | MID Compras | `demo` |
| POST | `/compras/{id}/confirmar` | MID Compras | `demo` |
| POST | `/accesos/validar` | Acceso y reventa | `demo` |
| GET | `/accesos` | Acceso y reventa | `accesos:leer-intentos`, `demo` |
| POST | `/accesos` | Acceso y reventa | `accesos:escribir`, `demo` |
| GET | `/reventas` | Acceso y reventa | `demo` |
| POST | `/reventas/transferir` | Acceso y reventa | `boletas:leer`, `boletas:escribir`, `demo` |
| GET | `/docs`, `/docs/openapi.json`, `/docs/scalar.js`, `/docs/scalar-init.js` | Documentación | Público |
| GET | `/__health` | Gateway | Público |

Configuración global: tiempo máximo de 10 s por petición (se subió de 3 s el 2 de diciembre), sin caché, logs a stdout con el prefijo `[GATEWAY]` y verificación de salud en `/__health`.

---

## 6. Operación

**Validar la configuración** antes de abrir un PR:

```bash
docker run --rm -e FC_ENABLE=1 --env-file gateway/deploy/.env.local \
  -v "$PWD/gateway/krakend.json:/etc/krakend/krakend.json:ro" \
  krakend:2.10 check -c /etc/krakend/krakend.json
```

El CI corre esta misma verificación en cada PR que toca `gateway/`.

**Agregar una ruta:**
1. Declararla primero en el contrato OpenAPI del servicio.
2. Agregar el endpoint en `krakend.json` en el orden correcto, con su `auth/validator` y la cabecera `X-Gateway-Secret`.
3. Si exige un alcance nuevo, agregarlo al cliente correspondiente en el proveedor OAuth y en `realm.local.json`.
4. Regenerar `gateway/docs/openapi.json` con `gateway/docs/build-openapi.py`.

**Desplegar:** al fusionar a `main`, `deploy.yml` publica las imágenes en Azure Container Registry, entra por SSH a la VM, hace checkout del commit y ejecuta `gateway/deploy/deploy.sh`. Ese script valida el compose y `krakend.json`, descarga las imágenes del commit y levanta el clúster. Después se corre la prueba de humo contra `/__health` del gateway y, si falla, se vuelve a la versión anterior. El paso a paso está en [`ARQUITECTURA.md`](ARQUITECTURA.md#2-diagrama-de-despliegue).

**Credencial comprometida:** se rota el secreto del cliente en el proveedor OAuth y en `~/pase-seguro.env`, se redespliega y se avisa al grupo afectado.

---

## 7. Historial de decisiones

Fechas tomadas del historial del repositorio. "Aprobada por" es quien fusionó el pull request que llevó el cambio a `main`, o quien hizo el commit cuando no hubo PR.

| Fecha | Decisión | Evidencia | Aprobada por |
| --- | --- | --- | --- |
| 2026-11-18 | Samuel Aljure (Acceso y reventa) como líder del gateway y César Pulido (Eventos y boletas) como suplente | Acuerdo de los dos grupos | Ambos grupos |
| 2026-11-19 | Un solo repositorio del clúster, con una carpeta por servicio | Commits `e3de50a` y `ecd9a17` | Samuel Aljure |
| 2026-11-24 | Todos los servicios rechazan las peticiones sin la cabecera `X-Gateway-Secret` | PR [#9](https://github.com/LordGuafa/clientes-pase-seguro/pull/9) (commits `930022b` y `217327a`) | Juan Esteban Buitrago (fusionó #9) |
| 2026-11-24 | Formato del QR `codigo.firma` con HMAC-SHA256 en Base64 y `QR_SECRET` compartido entre MID Compras y Acceso y reventa | Commit `df61bc2` (MID Compras) y validación en Acceso y reventa (PR #9) | Juan Esteban Buitrago (fusionó #9); Xiomara Arias (fusionó #12) |
| 2026-11-25 | `main` solo recibe cambios por pull request; `dev` es la rama de integración | Commit `62a620e` | Samuel Aljure |
| 2026-11-28 | KrakenD CE 2.10 como gateway, con configuración declarativa versionada en `gateway/krakend.json` | Commit `82f0d77`, entró con PR [#12](https://github.com/LordGuafa/clientes-pase-seguro/pull/12) | Xiomara Arias (fusionó #12) |
| 2026-11-30 | CI solo por `pull_request`, probando únicamente los servicios que cambiaron | Commits `0bca9be` y `0132d5d`, entraron con PR #12 | Xiomara Arias (fusionó #12) |
| 2026-11-30 | Keycloak como emisor de tokens, `POST /token` reenviado por el gateway, clientes `compras`, `acceso` y `demo`, y documentación Scalar en `/docs` | Commit `362f532`, entró con PR #12 | Xiomara Arias (fusionó #12) |
| 2026-12-02 | Una sola VM de Azure con Docker Compose, imágenes en Azure Container Registry y despliegue por SSH al fusionar a `main` | PR #12 y PR [#14](https://github.com/LordGuafa/clientes-pase-seguro/pull/14) | Xiomara Arias (fusionó #12); Samuel Aljure (fusionó #14) |
| 2026-12-02 | Tiempo máximo del gateway de 3 s a 10 s | Commit `03c92e6`, entró con PR [#17](https://github.com/LordGuafa/clientes-pase-seguro/pull/17) | Carlos Celis (fusionó #17); Samuel Aljure (fusionó #18 a `main`) |
| 2026-12-03 | Despliegue por SSH robusto y vuelta a la versión anterior si falla la prueba de humo | Commit `9a883e3`, PR #17 y PR [#18](https://github.com/LordGuafa/clientes-pase-seguro/pull/18) | Carlos Celis (fusionó #17); Samuel Aljure (fusionó #18) |
| 2026-12-03 | Ruta `POST /reventas/transferir` en el gateway, aceptada con `boletas:leer`, `boletas:escribir` o `demo` | Commit `0a22012`, PR [#19](https://github.com/LordGuafa/clientes-pase-seguro/pull/19) | Carlos Celis (fusionó #19) |
| 2026-12-03 | El contrato del CRUD Eventos y boletas se genera desde FastAPI durante el despliegue y se une al OpenAPI de Scalar | Commit `a67fcfd`, PR [#23](https://github.com/LordGuafa/clientes-pase-seguro/pull/23) | Carlos Celis (fusionó #23) |
