import { randomUUID } from "node:crypto";
import express from "express";
import { MongoClient } from "mongodb";
import request from "supertest";
import { expect, it } from "vitest";
import { crearFixtureReventas } from "../../seeds/reventas.ts";
import { reventasRoutes } from "../../src/adapters/in/http/routes/reventas.routes.ts";
import { ReventaRepositoryMongo } from "../../src/adapters/out/mongo/reventa.repository.mongo.ts";
import { ListarReventas } from "../../src/application/use-cases/listar-reventas.ts";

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
