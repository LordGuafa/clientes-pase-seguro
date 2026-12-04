# 2. Pruebas del frontend

## ¿Qué se hizo?

Se incorporaron suites para la navegación, el proxy de desarrollo y el simulador. Cubren, entre otros casos, compra, QR, rechazo del doble ingreso, cancelación con inventario y reglas de reventa.

## ¿Por qué se hizo de esta manera?

Las pruebas reproducen las reglas de la demo con datos controlados y separan la verificación del proxy de la disponibilidad del despliegue en Azure.

## ¿Cómo comprobar que nada se dañó?

Desde `frontend/`, ejecutar `npm test`. La verificación previa a la publicación dio 3 suites aprobadas y 16 pruebas aprobadas.

## Archivos involucrados

- `frontend/vitest.config.ts`
- `frontend/tests/local-gateway.test.ts`
- `frontend/tests/routing.test.ts`
- `frontend/tests/simulator.test.ts`
