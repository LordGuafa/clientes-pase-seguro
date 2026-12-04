# 1. Frontend de demostración

## ¿Qué se hizo?

Se incorporaron la cartelera y billetera del comprador, el control de ingreso, la gestión de eventos y la auditoría. El cliente incluye rutas por vista, una simulación persistente y un modo opcional de conexión a KrakenD local. La navegación por teclado conserva la vista activa y el formulario de reventa admite importes en pesos enteros.

## ¿Por qué se hizo de esta manera?

Cada actor tiene su propio flujo y todos comparten el cliente de API. La simulación permite presentar el recorrido completo localmente. El modo gateway usa las APIs existentes a través de un proxy de desarrollo que mantiene el token en el proceso del servidor.

## ¿Cómo comprobar que nada se dañó?

Desde `frontend/`, ejecutar `npm ci` y `npm run build`. La compilación previa a la publicación transformó 91 módulos y generó la salida de producción. En Chromium se comprobó el salto al contenido, la transferencia por $65.000 y el rechazo del precio sobre el tope.

## Archivos involucrados

- `frontend/.gitignore`, `frontend/index.html`, `frontend/package.json`, `frontend/package-lock.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `frontend/vite-local-gateway.ts`.
- `frontend/src/App.tsx`, `frontend/src/api.ts`, `frontend/src/eventMedia.ts`, `frontend/src/main.tsx`, `frontend/src/routing.ts`, `frontend/src/simulator.ts`, `frontend/src/styles.css`, `frontend/src/types.ts`.
- `frontend/src/views/AuditorView.css`, `frontend/src/views/AuditorView.tsx`, `frontend/src/views/BuyerView.css`, `frontend/src/views/BuyerView.tsx`, `frontend/src/views/EntryView.css`, `frontend/src/views/EntryView.tsx`, `frontend/src/views/OrganizerView.css`, `frontend/src/views/OrganizerView.tsx`.
- `frontend/public/assets/cordillera.jpg`, `frontend/public/assets/filarmonica.jpg`, `frontend/public/assets/hero-banner.jpg`, `frontend/public/assets/jazz.jpg`, `frontend/public/assets/logo.jpg`, `frontend/public/assets/teatro.jpg`.
