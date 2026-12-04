# 5. Prueba del origen del gateway

## ¿Qué se hizo?

Se probó que el estado público identifica Azure como fuente, que el proxy conserva el destino interno del túnel y que se descartan las direcciones con credenciales embebidas.

## ¿Por qué se hizo de esta manera?

La dirección mostrada al usuario y el destino interno del proxy cumplen funciones distintas. La prueba cubre ambas sin depender de Azure.

## ¿Cómo comprobar que nada se dañó?

Desde `frontend/`, ejecutar `npm test`. En la verificación previa al push pasaron 17 pruebas en 3 suites, incluidas 6 pruebas del gateway.

## Archivos involucrados

- `frontend/tests/local-gateway.test.ts`
