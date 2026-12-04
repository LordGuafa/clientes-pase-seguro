# Pase Seguro Live · Frontend Oficial de Boletería y Recintos

Tienda oficial de boletería y consola operativa multi-rol de **Pase Seguro** (React 19, TypeScript, Vite y sistema de diseño unificado inspirado en plataformas comerciales como Ticketmaster / Fever), con simulación interactiva completa en navegador y soporte opcional para el gateway KrakenD local.

## Arquitectura y vistas conectadas

- `src/App.tsx` y `src/styles.css`: marco de marca **Pase Seguro Live** (cabecera *Concert Navy*, logo oficial de boletería, navegación por roles con estado sincronizado, reinicio instantáneo de demostración y componentes visuales compartidos `ps-stage-banner`, `ps-kpi-grid`, `ps-subnav`, `ps-surface-card`, `ps-badge`).
- `src/eventMedia.ts` y `public/assets/*`: activos visuales oficiales (logo de boletería + banners fotográficos de conciertos, festivales, jazz y teatro), perfiles rápidos de comprador, presets de puerta y formateadores COP/Bogotá.
- `src/views/*`: cuatro vistas con identidad visual coherente y enlaces profundos cruzados:
  1. **`BuyerView.tsx` (Taquilla & Pases):** cartelera visual con tarjetas fotográficas, buscador, selector de perfil en 1 clic, checkout de 2 pasos (*Reservar* + *Confirmar pago* con PSE/Tarjeta/Nequi), **Billetera Digital «Mis Boletas»** persistente con pases perforados QR PNG reales, envío directo al torniquete y transferencia protegida (tope legal 110%).
  2. **`EntryView.tsx` (Control Puerta):** estación de torniquete con KPIs en vivo, chips de puerta, lector manual/cámara QR, **Bandeja de Simulación Rápida de Asistentes** en 1 clic (pases válidos, re-escaneo `409 boleta_ya_usada`, bloqueo `403 boleta_bloqueada`, fuera de fecha `409`, QR adulterado `400`) y dictamen visual de alto impacto.
  3. **`OrganizerView.tsx` (Organizador):** estudio de gestión de cartelera con KPIs ejecutivos (eventos activos, aforo, ocupación y recaudo estimado), tarjetas con portada, creación asistida con autogeneración de slug (`evt-...`) y explorador de inventario (`disponible`, `reservada`, `vendida`, `usada`).
  4. **`AuditorView.tsx` (Auditoría):** centro de integridad antifraude con KPIs de mercado secundario y accesos, bitácoras filtrables de reventas e ingresos y **Inspector 360° de Trazabilidad de Boleta** (`GET /boletas/{codigo}` + `GET /boletas/{codigo}/estado-acceso` + historial de transferencias y puerta).
- `src/api.ts`, `src/types.ts`, `src/routing.ts` y `src/simulator.ts`: cliente HTTP unificado, enrutador hash con query params profundos y simulador determinista con firma SHA-256 y generación offline de QR PNG.
- `vite-local-gateway.ts`: middleware seguro de desarrollo para conectar contra KrakenD en loopback (`127.0.0.1:8080`) sin exponer JWTs en el navegador.

## Comandos

Desde `frontend/`:

```bash
npm ci
npm run dev
npm test
npm run typecheck
npm run build
```

## Rutas y enlaces profundos

| Rol / Vista | Hash canónico | Enlaces profundos soportados |
| --- | --- | --- |
| Taquilla & Pases | `#/comprador` | `#/comprador?eventoId=evt-hoy-filarmonica`, `#/comprador?tab=mis-boletas` |
| Control Puerta | `#/acceso` | `#/acceso?eventoId=...&qr=...&puerta=Principal` |
| Organizador | `#/organizador` | `#/organizador` |
| Auditoría | `#/auditor` | `#/auditor?boleta=<uuid>`, `#/auditor?tab=accesos` |

## Modo opcional: Gateway KrakenD local

```bash
PASE_SEGURO_GATEWAY_ENABLED=true \
PASE_SEGURO_GATEWAY_URL=http://127.0.0.1:8080 \
PASE_SEGURO_GATEWAY_TOKEN="<jwt-local-demo>" \
npm run dev
```
