# 4. Conexión del frontend a Azure

## ¿Qué se hizo?

Se añadió `npm run dev:azure` para abrir el túnel SSH a la VM, obtener un token de demo e iniciar Vite. La aplicación selecciona el gateway al arrancar cuando está configurado y muestra la dirección de Azure como fuente de datos. La copia local del PEM queda en una carpeta ignorada por Git y bloqueada por Vite.

## ¿Por qué se hizo de esta manera?

Vite reenvía las peticiones al gateway de la VM por SSH. El navegador utiliza el servidor local y el token queda en el proceso que reenvía las solicitudes.

## ¿Cómo comprobar que nada se dañó?

Desde `frontend/`, ejecutar `bash -n scripts/dev-azure.sh` y `npm run build`. Ambas comprobaciones pasaron y Vite transformó 91 módulos. En Chromium, las consultas iniciales de Comprador, Acceso, Organizador y Auditoría devolvieron HTTP 200 con la VM como fuente. La consulta HTTP al PEM devolvió 403.

## Archivos involucrados

- `frontend/.gitignore`
- `frontend/package.json`
- `frontend/scripts/dev-azure.sh`
- `frontend/src/App.tsx`
- `frontend/src/api.ts`
- `frontend/src/types.ts`
- `frontend/vite-local-gateway.ts`
- `frontend/vite.config.ts`
