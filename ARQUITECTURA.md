# Arquitectura y despliegue del clúster Pase seguro

Este documento tiene dos vistas:

1. **Diagrama de arquitectura:** qué piezas tiene la aplicación, de qué grupo es cada una, con qué tecnología y cómo se comunican. No depende de dónde se ejecuta.
2. **Diagrama de despliegue:** dónde corre cada pieza en Azure y cómo llega una versión nueva desde GitHub hasta la VM.

- URL del gateway: <http://20.80.12.206:8080>
- Documentación interactiva de las APIs: <http://20.80.12.206:8080/docs>

---

## 1. Diagrama de arquitectura

```mermaid
flowchart TB
    CLI["Cliente / colección de pruebas / Scalar"]
    TM["Ticketmaster Discovery API<br/>(tercero)"]
    QC["QuickChart QR API<br/>(tercero)"]

    subgraph CL["Clúster Pase seguro"]
        GW{{"API Gateway · KrakenD<br/>valida JWT y alcances<br/>enruta según los contratos<br/>agrega X-Gateway-Secret"}}
        IDP["Emisor de tokens · Keycloak<br/>Client Credentials"]
        DOCS["Documentación · Scalar<br/>contrato unificado"]

        subgraph EV["Grupo Eventos y boletas · Python + FastAPI"]
            CRUDE["API CRUD Eventos y boletas<br/>/eventos · /boletas"]
            MIDC["API MID Compras<br/>reservar y confirmar compra"]
            PG[("PostgreSQL<br/>relacional<br/>eventos · boletas · compras")]
        end

        subgraph AR["Grupo Acceso y reventa · TypeScript + Express"]
            CRUDA["API CRUD Accesos y reventas<br/>/accesos · /reventas · estado-acceso"]
            MIDA["API MID Validación de ingreso y QR<br/>/accesos/validar · /boletas/{codigo}/qr"]
            MG[("MongoDB<br/>no relacional<br/>accesos · reventas")]
        end
    end

    CLI -->|"1 · pide token y llama"| GW
    GW -->|"POST /token"| IDP
    GW -.->|"JWKS"| IDP
    GW --> DOCS
    GW --> CRUDE
    GW --> MIDC
    GW --> CRUDA
    GW --> MIDA

    CRUDE --> PG
    MIDC --> PG
    CRUDA --> MG

    MIDC -->|"2 · estado de acceso<br/>accesos:leer"| GW
    MIDA -->|"3 · boleta, evento y propietario<br/>boletas:leer · boletas:escribir"| GW
    MIDA -->|"4 · registra intentos<br/>accesos:escribir"| GW

    MIDC -->|"datos del evento, con caché"| TM
    MIDA -->|"imagen PNG del QR, con caché"| QC
```

**Cómo leerlo:**
- Toda petición entra por el gateway. Las flechas 2, 3 y 4 son las llamadas entre servicios: también vuelven a entrar por el gateway con un token propio, así que ningún servicio llama a otro directamente.
- Las flechas 2 y 3 son las dos integraciones esperadas del clúster: Eventos y boletas consulta a Acceso y reventa, y Acceso y reventa consulta a Eventos y boletas.
- El MID de Acceso y reventa consume dos CRUD: el de Eventos y boletas y el propio. Nunca lee MongoDB directamente.
- MID Compras comparte la base PostgreSQL de su propio grupo y reutiliza los modelos del CRUD. Ningún servicio lee la base del otro grupo.
- Cada grupo consume un API de tercero desde su MID, con tiempo máximo de espera, reintentos limitados, caché y plan de degradación.

### Flujo de una petición entre servicios

Ejemplo: la puerta valida un QR y Acceso y reventa necesita consultar la boleta en Eventos y boletas.

```mermaid
sequenceDiagram
    autonumber
    participant P as Puerta (cliente)
    participant G as KrakenD
    participant K as Keycloak
    participant A as MID Acceso y reventa
    participant E as CRUD Eventos y boletas
    participant C as CRUD Accesos y reventas

    P->>G: POST /accesos/validar con Bearer JWT
    G->>G: valida firma, vencimiento y alcance
    G->>A: reenvía con X-Gateway-Secret
    A->>A: verifica la firma HMAC del QR
    alt firma inválida
        A->>G: POST /accesos (rechazado, qr_invalido)
        G->>C: registra el intento
        A-->>P: 400 qr_invalido
    else firma válida
        A->>G: POST /token (client_id acceso)
        G->>K: reenvía la petición de token
        K-->>A: JWT con boletas:leer, accesos:leer, ...
        A->>G: GET /boletas/{codigo} con Bearer JWT
        alt token vencido
            G-->>A: 401 → pide token nuevo y reintenta una vez
        else Eventos no responde a tiempo
            G-->>A: 503 → reintento limitado, luego 503 a la puerta
        else todo en orden
            G->>E: reenvía con X-Gateway-Secret
            E-->>A: 200 boleta vendida
            A->>G: GET /boletas/{codigo}/estado-acceso
            G->>C: consulta ingreso previo y bloqueo
            C-->>A: estado de acceso
            alt ya ingresó
                A->>G: POST /accesos (rechazado)
                A-->>P: 409 boleta_ya_usada (hora y puerta del primer ingreso)
            else primer ingreso
                A->>G: POST /accesos (aceptado)
                A-->>P: 200 aceptado
            end
        end
    end
```

---

## 2. Diagrama de despliegue

Todo el clúster corre en una VM Linux de Azure con Docker Compose (`gateway/deploy/compose.yml` + `compose.local.yml`). Las imágenes de los servicios se publican en Azure Container Registry con la etiqueta del commit desplegado. Solo el gateway publica un puerto hacia Internet (8080). Los servicios, las bases de datos, Keycloak y la documentación quedan en la red privada de Compose.

```mermaid
flowchart TB
    DEV["Integrantes<br/>pull request a main"]
    USR["Cliente / colección de pruebas"]

    subgraph GH["GitHub"]
        REPO["Repositorio<br/>LordGuafa/clientes-pase-seguro"]
        CI["GitHub Actions · ci.yml<br/>al abrir o actualizar un PR:<br/>pruebas, linters, krakend check<br/>y construcción de imágenes"]
        CD["GitHub Actions · deploy.yml<br/>al fusionar un PR a main"]
    end

    subgraph AZ["Microsoft Azure · grupo de recursos del clúster"]
        ACR[("Azure Container Registry<br/>pase-seguro/eventos · compras<br/>acceso · docs<br/>etiqueta = SHA del commit")]
        NSG["NSG<br/>8080 abierto a Internet<br/>22 solo para la IP del runner<br/>durante el despliegue"]

        subgraph VM["VM Linux · Docker Engine + Compose · ~/pase-seguro"]
            ENV["~/pase-seguro.env<br/>secretos fuera del repositorio"]
            subgraph NET["Red privada de Compose"]
                KR{{"krakend:2.10<br/>:8080 publicado"}}
                KC["keycloak:26<br/>realm pase-seguro"]
                DC["docs (Scalar + nginx)"]
                EVC["eventos · :8001"]
                COC["compras · :8002"]
                ACC["acceso · :3000"]
                PGC[("postgres:16<br/>volumen postgres_data")]
                MGC[("mongo:7<br/>volumen mongo_data")]
            end
        end
    end

    TM["Ticketmaster Discovery API"]
    QC["QuickChart QR API"]

    DEV --> REPO
    REPO -->|"pull_request"| CI
    REPO -->|"pull_request cerrado y fusionado"| CD
    CD -->|"1 · build y push de 4 imágenes"| ACR
    CD -->|"2 · abre SSH para su IP"| NSG
    CD -->|"3 · SSH: checkout del commit<br/>y gateway/deploy/deploy.sh"| VM
    ACR -->|"4 · docker compose pull"| VM
    CD -->|"5 · prueba de humo<br/>GET :8080/__health<br/>si falla, vuelve a la versión anterior"| KR

    USR -->|"HTTP :8080"| NSG
    NSG --> KR
    KR --> KC
    KR --> DC
    KR --> EVC
    KR --> COC
    KR --> ACC
    EVC --> PGC
    COC --> PGC
    ACC --> MGC
    ENV -.-> NET
    COC --> TM
    ACC --> QC
```

**Paso a paso de un despliegue** (`.github/workflows/deploy.yml`):

1. Se fusiona un pull request a `main`.
2. El job de publicación construye las imágenes de `eventos`, `compras`, `acceso` y `docs`, y las sube a ACR con la etiqueta del commit fusionado.
3. Si `MANAGE_NSG` está activo, el workflow inicia sesión en Azure y abre el puerto 22 del NSG solo para la IP del runner.
4. Entra por SSH a la VM, hace checkout de ese commit en `~/pase-seguro` y ejecuta `gateway/deploy/deploy.sh`.
5. `deploy.sh` toma los secretos de `~/pase-seguro.env`, valida el compose y `krakend.json` y descarga de ACR las imágenes del commit. Luego levanta el clúster con `docker compose up -d --no-build`. Si no encuentra las imágenes, las construye en la VM.
6. Ejecuta la prueba de humo contra `http://$VM_HOST:8080/__health` (hoy <http://20.80.12.206:8080/__health>), con reintentos.
7. Si el despliegue o la prueba de humo fallan, vuelve al commit anterior y lo redespliega.
8. Siempre borra las llaves SSH temporales y cierra la regla del NSG.

**Variables y secretos** (entorno `production` de GitHub):

| Tipo | Nombres |
| --- | --- |
| Variables | `ACR_LOGIN_SERVER`, `VM_HOST`, `VM_USER`, `MANAGE_NSG`, `AZURE_RG`, `AZURE_NSG` |
| Secretos | `ACR_USERNAME`, `ACR_PASSWORD`, `VM_SSH_KEY`, `VM_KNOWN_HOSTS`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` |
| En la VM | `~/pase-seguro.env` (permisos 600): claves de las bases, `GATEWAY_SECRET`, `QR_SECRET`, secretos de los clientes OAuth, `ACR_LOGIN_SERVER`, `TICKETMASTER_API_KEY` |

---

## 3. Tecnologías por pieza

| Pieza | Tecnología | Imagen | Puerto interno | Dónde corre |
| --- | --- | --- | --- | --- |
| Gateway | KrakenD CE | `krakend:2.10` | 8080 (único publicado) | VM de Azure |
| Emisor de tokens | Keycloak | `quay.io/keycloak/keycloak:26.4.7` | 8080 | VM de Azure |
| Documentación | Scalar + nginx | `pase-seguro/docs` (ACR) | 8080 | VM de Azure |
| CRUD Eventos y boletas | Python 3.12, FastAPI, SQLAlchemy | `pase-seguro/eventos` (ACR) | 8001 | VM de Azure |
| MID Compras | Python 3.12, FastAPI, httpx | `pase-seguro/compras` (ACR) | 8002 | VM de Azure |
| Acceso y reventa (CRUD + MID) | Node.js 22, TypeScript, Express 5 | `pase-seguro/acceso` (ACR) | 3000 | VM de Azure |
| Base relacional | PostgreSQL | `postgres:16-alpine` | 5432 | VM de Azure (volumen) |
| Base no relacional | MongoDB | `mongo:7` | 27017 | VM de Azure (volumen) |
| Registro de imágenes | Azure Container Registry | | | Azure |
| CI/CD | GitHub Actions | | | GitHub |
