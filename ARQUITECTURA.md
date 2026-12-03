# Arquitectura del clúster Pase seguro

## 1. Vista de despliegue

> **Estado actual:** el clúster corre completo en local con Docker Compose (`gateway/deploy/compose.yml` + `compose.local.yml`). El despliegue en Azure está **planeado y aún no implementado**: en el diagrama aparece con líneas punteadas. Cuando esté en marcha, se actualiza esta sección con la URL real.

Todo el clúster corre con Docker Compose, hoy en local y más adelante en una VM de Azure. Solo el gateway publica un puerto (8080; en local queda ligado a `127.0.0.1`). Los servicios, las bases de datos, el emisor de tokens y la documentación quedan en la red privada de Compose.

```mermaid
flowchart TB
    CLI["Cliente / colección de pruebas / Scalar"]
    GH["GitHub Actions<br/>CI por pull request (activo)<br/>despliegue al fusionar a main (planeado)"]
    VM["Azure · VM B2ats v2 (Ubuntu)<br/>destino planeado, aún no implementado"]
    TM["Ticketmaster Discovery API<br/>(tercero de Eventos y boletas)"]
    QC["QuickChart QR API<br/>(tercero de Acceso y reventa)"]

    subgraph AZ["Docker Compose · red privada (hoy en local)"]
        GW{{"KrakenD 2.10 · :8080<br/>valida JWT y alcances<br/>enruta por prefijo<br/>agrega X-Gateway-Secret"}}
        IDP["Keycloak · realm pase-seguro<br/>emite tokens Client Credentials"]
        DOCS["Scalar · /docs<br/>contrato unificado"]

        subgraph EV["Grupo Eventos y boletas · Python 3.12 + FastAPI"]
            CRUDE["CRUD Eventos y boletas · :8001<br/>/eventos · /boletas"]
            MIDC["MID Compras · :8002<br/>/compras/reservar · /compras/{id}/confirmar"]
            PG[("PostgreSQL 16<br/>eventos · boletas · compras")]
        end

        subgraph AR["Grupo Acceso y reventa · TypeScript + Express 5"]
            SVA["CRUD Accesos y reventas + MID Validación · :3000<br/>/accesos · /reventas · /accesos/validar<br/>/boletas/{codigo}/estado-acceso · /boletas/{codigo}/qr"]
            MG[("MongoDB 7<br/>accesos · reventas")]
        end
    end

    CLI -->|"HTTP :8080"| GW
    GW -->|"POST /token"| IDP
    GW -.->|"JWKS para validar firmas"| IDP
    GW --> DOCS
    GW --> CRUDE
    GW --> MIDC
    GW --> SVA

    CRUDE --> PG
    MIDC --> PG
    SVA --> MG

    MIDC -->|"1 · GET /boletas/{codigo}/estado-acceso<br/>alcance accesos:leer"| GW
    SVA -->|"2 · GET /boletas/{codigo} · GET /eventos/{id}<br/>PATCH /boletas/{codigo}/propietario<br/>alcances boletas:leer, boletas:escribir"| GW

    MIDC -->|"datos del evento, con caché"| TM
    SVA -->|"imagen PNG del QR, con caché"| QC

    GH -.->|"SSH · deploy.sh (planeado)"| VM
    VM -.->|"ejecutará el mismo compose"| AZ
```

**Notas:**
- Las flechas 1 y 2 son las dos integraciones del clúster. Las dos vuelven a entrar por el gateway con un token propio: ningún servicio llama a otro directamente.
- MID Compras comparte la base PostgreSQL de su propio grupo y reutiliza los modelos del CRUD. Ningún servicio lee la base del otro grupo.
- El servicio de Acceso y reventa expone el CRUD y el MID en un mismo despliegue, como módulos separados con contratos y rutas propias en el gateway.
- Hoy Keycloak corre como contenedor dentro del compose local (`compose.local.yml`). En la VM planeada, el gateway apuntará al emisor configurado en `OAUTH_TOKEN_HOST`.
- El workflow `deploy.yml` y el script `deploy.sh` ya están escritos, pero todavía no hay una VM ni secretos configurados, así que el despliegue no se ha ejecutado.

---

## 2. Flujo de una petición entre servicios

Ejemplo: Acceso y reventa valida un QR en la puerta y necesita consultar la boleta en Eventos y boletas.

```mermaid
sequenceDiagram
    autonumber
    participant P as Puerta (cliente)
    participant G as KrakenD
    participant K as Keycloak
    participant A as MID Acceso y reventa
    participant E as CRUD Eventos y boletas
    participant M as MongoDB

    P->>G: POST /accesos/validar con Bearer JWT
    G->>G: valida firma, vencimiento y alcance
    G->>A: reenvía con X-Gateway-Secret
    A->>A: verifica la firma HMAC del QR
    alt firma inválida
        A->>M: registra acceso rechazado (qr_invalido)
        A-->>G: 400 qr_invalido
        G-->>P: 400
    else firma válida
        A->>G: POST /token (client_id acceso)
        G->>K: reenvía la petición de token
        K-->>A: JWT con boletas:leer, ...
        A->>G: GET /boletas/{codigo} con Bearer JWT
        alt token vencido
            G-->>A: 401 → pide token nuevo y reintenta una vez
        else Eventos no responde a tiempo
            G-->>A: 503 → reintento limitado, luego 503 a la puerta
        else todo en orden
            G->>E: reenvía con X-Gateway-Secret
            E-->>A: 200 boleta vendida
            A->>M: ¿ya tiene un acceso aceptado?
            alt ya ingresó
                A->>M: registra rechazo
                A-->>P: 409 boleta_ya_usada (hora y puerta del primer ingreso)
            else primer ingreso
                A->>M: registra acceso aceptado
                A-->>P: 200 aceptado
            end
        end
    end
```

---

## 3. Flujo de la demostración

```mermaid
flowchart LR
    R["Reservar<br/>POST /compras/reservar"] --> C["Confirmar pago<br/>POST /compras/{id}/confirmar<br/>→ QR firmado"]
    C --> V1["Validar ingreso<br/>POST /accesos/validar<br/>→ 200 aceptado"]
    V1 --> V2["Segundo intento<br/>→ 409 boleta_ya_usada"]
    C --> T1["Revender dentro del tope<br/>→ 201, cambia el propietario"]
    T1 --> T2["Reventa abusiva<br/>→ 422 o 409 reventa_bloqueada"]
```

---

## 4. Tecnologías por pieza

| Pieza | Tecnología | Imagen / versión | Puerto interno |
| --- | --- | --- | --- |
| Gateway | KrakenD CE | `krakend:2.10` | 8080 (único publicado) |
| Emisor de tokens | Keycloak | `quay.io/keycloak/keycloak:26.4.7` | 8080 |
| Documentación | Scalar + nginx | imagen propia (`gateway/docs`) | 8080 |
| CRUD Eventos y boletas | Python 3.12, FastAPI, SQLAlchemy | `python:3.12-slim` | 8001 |
| MID Compras | Python 3.12, FastAPI, httpx | `python:3.12-slim` | 8002 |
| Acceso y reventa (CRUD + MID) | Node.js 22, TypeScript, Express 5 | `node:22-alpine` | 3000 |
| Base relacional | PostgreSQL | `postgres:16-alpine` | 5432 |
| Base no relacional | MongoDB | `mongo:7` | 27017 |
| Infraestructura | Hoy: Docker Desktop en local. Planeado: Azure VM B2ats v2, VNet y NSG (solo SSH restringido y 8080) | | |
