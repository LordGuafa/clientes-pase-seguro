import { randomUUID } from "node:crypto";
import express from "express";
import { MongoClient } from "mongodb";
import request from "supertest";
import { expect, it } from "vitest";
import { crearFixtureReventas } from "../../seeds/reventas.ts";
import { reventasRoutes } from "../../src/adapters/in/http/routes/reventas.routes.ts";
import { ReventaRepositoryMongo } from "../../src/adapters/out/mongo/reventa.repository.mongo.ts";
import { ListarReventas } from "../../src/application/use-cases/listar-reventas.ts";
import { TransferirReventa } from "../../src/application/use-cases/transferir-reventa.ts";
import type { BoletasGateway } from "../../src/application/ports/out/boletas-gateway.ts";

// Nunca reutilizar la URI ni la base configuradas para el servicio.
const uri = process.env.MONGO_TEST_URI;
it.skipIf(!uri)("A-HU3: consulta reventas en Mongo y devuelve por HTTP sólo las marcadas del vendedor solicitado", async () => {
  const client = new MongoClient(uri!, { serverSelectionTimeoutMS: 2000 });
  const db = client.db();
  const { base, ids, documentos } = crearFixtureReventas();
  let col: ReturnType<typeof db.collection> | undefined;
  try {
    if (db.databaseName !== "pase-seguro-test") {
      throw new Error("MONGO_TEST_URI debe apuntar a la base pase-seguro-test");
    }
    col = db.collection("reventas-test");
    await col.insertMany(documentos);
    const repo = new ReventaRepositoryMongo(db);
    expect(await repo.listar({ vendedorId: base.vendedorId, boletaCodigo: base.boletaCodigo, marcaSospechosa: false }))
      .toEqual([{ ...base, id: ids[0].toHexString() }]);
    expect(await repo.listar({ vendedorId: base.vendedorId, marcaSospechosa: true })).toHaveLength(1);
    expect(await repo.listar({ boletaCodigo: randomUUID() })).toEqual([]);

    const app = express().use(reventasRoutes(new ListarReventas(repo)));
    await request(app).get("/reventas").query({ marcaSospechosa: true, vendedorId: base.vendedorId })
      .expect(200, [{ ...base, id: ids[3].toHexString(), marcaSospechosa: true, registradaEn: base.registradaEn.toISOString() }]);
    await request(app).get("/reventas").query({ marcaSospechosa: true, vendedorId: randomUUID() })
      .expect(200, []);
  } finally {
    try {
      if (col) await col.deleteMany({ _id: { $in: ids } });
    } finally {
      await client.close();
    }
  }
});

it.skipIf(!uri)("persiste transferencias y aplica las consultas de reglas en Mongo", async () => {
  const client = new MongoClient(uri!, { serverSelectionTimeoutMS: 2000 });
  const db = client.db();
  const repo = new ReventaRepositoryMongo(db);
  const seller = `integration-${randomUUID()}`;
  const code = `integration-${randomUUID()}`;
  const now = new Date("2026-12-03T12:00:00.000Z");
  const gateway: BoletasGateway = {
    async obtenerBoleta() { return { codigo: code, eventoId: "event-1", estado: "vendida", propietarioId: seller }; },
    async obtenerEvento() { return { id: "event-1", estado: "activo", fechaHora: now.toISOString(), precioBase: 100 }; },
    async actualizarPropietario() {},
  };
  const accesos = { async obtenerEstado() { return { boletaCodigo: code, ingreso: false, bloqueada: false, transferencias: 0 }; } };
  try {
    if (db.databaseName !== "pase-seguro-test") throw new Error("MONGO_TEST_URI debe apuntar a la base pase-seguro-test");
    const useCase = new TransferirReventa(repo, gateway, accesos, 110, () => now, () => `reventa-${randomUUID()}`);
    const completed = await useCase.ejecutar({ boletaCodigo: code, vendedorId: seller, compradorId: "buyer-1", precio: 100 });
    expect(completed.estado).toBe("completada");
    expect(await repo.listar({ boletaCodigo: code })).toHaveLength(1);
    expect(await repo.contarCompletadasPorBoleta(code)).toBe(1);
    expect(await repo.contarCompletadasVendedorDesde(seller, new Date("2026-12-02T12:00:00.000Z"))).toBe(1);

    const suspicious = { ...completed, id: `blocked-${randomUUID()}`, boletaCodigo: `${code}-blocked`, estado: "bloqueada" as const, marcaSospechosa: true };
    await repo.guardar(suspicious);
    expect(await repo.existeSospechosaPorBoleta(suspicious.boletaCodigo)).toBe(true);
  } finally {
    await db.collection("reventas-test").deleteMany({ vendedorId: seller });
    await client.close();
  }
});
