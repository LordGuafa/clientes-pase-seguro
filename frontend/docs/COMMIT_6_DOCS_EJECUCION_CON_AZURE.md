# 6. Guía de ejecución con Azure

## ¿Qué se hizo?

Se documentaron el comando de conexión, la ubicación de la clave privada y la forma de renovar el token de demo.

## ¿Por qué se hizo de esta manera?

La guía permite repetir el arranque y distingue la simulación de las operaciones que se ejecutan sobre los datos de la VM.

## ¿Cómo comprobar que nada se dañó?

La secuencia de arranque se verificó con `npm run dev:azure`. El frontend consultó la cartelera y el historial mediante KrakenD. La compilación y las 17 pruebas automatizadas pasaron antes de publicar.

## Archivos involucrados

- `frontend/README.md`
- `frontend/docs/COMMIT_4_FEAT_CONEXION_A_AZURE.md`
- `frontend/docs/COMMIT_5_TEST_ORIGEN_DEL_GATEWAY.md`
- `frontend/docs/COMMIT_6_DOCS_EJECUCION_CON_AZURE.md`
