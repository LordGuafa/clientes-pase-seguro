import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";

export function crearFixtureReventas() {
  const base = {
    vendedorId: randomUUID(),
    compradorId: "v3",
    precio: 90000,
    estado: "completada",
    boletaCodigo: randomUUID(),
    marcaSospechosa: false,
    registradaEn: new Date(0),
  };
  const ids = Array.from({ length: 5 }, () => new ObjectId());

  return {
    base,
    ids,
    documentos: [
      { ...base, _id: ids[0], interno: 1 },
      { ...base, _id: ids[1], vendedorId: randomUUID() },
      { ...base, _id: ids[2], boletaCodigo: "b2" },
      { ...base, _id: ids[3], marcaSospechosa: true },
      { ...base, _id: ids[4], vendedorId: randomUUID(), marcaSospechosa: true },
    ],
  };
}
