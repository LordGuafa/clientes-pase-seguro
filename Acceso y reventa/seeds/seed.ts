#!/usr/bin/env tsx

import type { Acceso } from "../src/domain/model/acceso.ts";
import type { Reventa } from "../src/domain/model/reventa.ts";
import { cerrarMongo, conectarMongo } from "../src/adapters/out/mongo/client.ts";
import { crearIndices } from "../src/adapters/out/mongo/indexes.ts";
import { colecciones } from "../src/adapters/out/mongo/colecciones.ts";

const DATABASE_NAME = "pase-seguro-test";

type AccesoSeed = Omit<Acceso, "id"> & { _id: string };
type ReventaSeed = Omit<Reventa, "id"> & { _id: string };

const accesos: AccesoSeed[] = [
  {
    _id: "seed-acceso-001",
    boletaCodigo: "SEED-BOLETA-001",
    eventoId: "evento-seed-001",
    puerta: "Norte",
    resultado: "aceptado",
    motivo: null,
    registradoEn: new Date("2026-01-10T18:00:00.000Z"),
  },
  {
    _id: "seed-acceso-002",
    boletaCodigo: "SEED-BOLETA-002",
    eventoId: "evento-seed-001",
    puerta: "Sur",
    resultado: "rechazado",
    motivo: "Boleta ya utilizada",
    registradoEn: new Date("2026-01-10T18:05:00.000Z"),
  },
  {
    _id: "seed-acceso-003",
    boletaCodigo: "SEED-BOLETA-003",
    eventoId: "evento-seed-002",
    puerta: "Central",
    resultado: "aceptado",
    motivo: null,
    registradoEn: new Date("2026-01-11T19:00:00.000Z"),
  },
];

const reventas: ReventaSeed[] = [
  // Casos de demostración de transferencia: normal, sospechosa, múltiples transferencias
  // y vendedor con dos reventas recientes. No contienen secretos.
  { _id: "seed-reventa-normal", boletaCodigo: "SEED-TRANSFER-001", vendedorId: "usuario-seed-owner", compradorId: "usuario-seed-buyer", precio: 55000, estado: "completada", marcaSospechosa: false, registradaEn: new Date("2026-12-03T10:00:00.000Z") },
  { _id: "seed-reventa-multiple-1", boletaCodigo: "SEED-TRANSFER-002", vendedorId: "usuario-seed-owner-2", compradorId: "usuario-seed-buyer-2", precio: 50000, estado: "completada", marcaSospechosa: false, registradaEn: new Date("2026-12-03T09:00:00.000Z") },
  { _id: "seed-reventa-multiple-2", boletaCodigo: "SEED-TRANSFER-002", vendedorId: "usuario-seed-buyer-2", compradorId: "usuario-seed-buyer-3", precio: 52000, estado: "completada", marcaSospechosa: false, registradaEn: new Date("2026-12-03T09:30:00.000Z") },
  { _id: "seed-reventa-sospechosa", boletaCodigo: "SEED-TRANSFER-003", vendedorId: "usuario-seed-sospechoso", compradorId: "usuario-seed-sospechoso", precio: 60000, estado: "bloqueada", marcaSospechosa: true, registradaEn: new Date("2026-12-03T08:00:00.000Z") },
  { _id: "seed-reventa-reciente-1", boletaCodigo: "SEED-TRANSFER-004", vendedorId: "usuario-seed-frecuente", compradorId: "usuario-seed-buyer-4", precio: 45000, estado: "completada", marcaSospechosa: false, registradaEn: new Date("2026-12-03T07:00:00.000Z") },
  { _id: "seed-reventa-reciente-2", boletaCodigo: "SEED-TRANSFER-005", vendedorId: "usuario-seed-frecuente", compradorId: "usuario-seed-buyer-5", precio: 45000, estado: "completada", marcaSospechosa: false, registradaEn: new Date("2026-12-03T07:30:00.000Z") },
  {
    _id: "seed-reventa-001",
    boletaCodigo: "SEED-BOLETA-001",
    vendedorId: "usuario-seed-001",
    compradorId: "usuario-seed-002",
    precio: 45000,
    estado: "completada",
    marcaSospechosa: false,
    registradaEn: new Date("2026-01-09T12:00:00.000Z"),
  },
  {
    _id: "seed-reventa-002",
    boletaCodigo: "SEED-BOLETA-002",
    vendedorId: "usuario-seed-003",
    compradorId: "usuario-seed-004",
    precio: 52000,
    estado: "pendiente",
    marcaSospechosa: false,
    registradaEn: new Date("2026-01-10T10:30:00.000Z"),
  },
  {
    _id: "seed-reventa-003",
    boletaCodigo: "SEED-BOLETA-003",
    vendedorId: "usuario-seed-005",
    compradorId: "usuario-seed-006",
    precio: 70000,
    estado: "bloqueada",
    marcaSospechosa: true,
    registradaEn: new Date("2026-01-11T09:15:00.000Z"),
  },
];

function requireTestUri(): string {
  const uri = process.env.MONGO_TEST_URI;
  if (!uri) throw new Error("MONGO_TEST_URI es obligatoria");

  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error("MONGO_TEST_URI no es una URI de MongoDB válida");
  }

  if (parsed.protocol !== "mongodb:" && parsed.protocol !== "mongodb+srv:") {
    throw new Error("MONGO_TEST_URI debe usar el protocolo mongodb o mongodb+srv");
  }

  const database = decodeURIComponent(parsed.pathname.slice(1));
  if (database !== DATABASE_NAME) {
    throw new Error("MONGO_TEST_URI debe apuntar a la base pase-seguro-test");
  }
  return uri;
}

async function run(): Promise<void> {
  const db = await conectarMongo(requireTestUri());
  try {
    if (db.databaseName !== DATABASE_NAME) {
      throw new Error("La conexión no resolvió a la base pase-seguro-test");
    }

    const { accesos: accesosCollection, reventas: reventasCollection } = colecciones(db);
    if (accesosCollection !== "accesos-test" || reventasCollection !== "reventas-test") {
      throw new Error("La base de seed no usa las colecciones de pruebas esperadas");
    }

    await crearIndices(db);
    await db.collection<AccesoSeed>(accesosCollection).bulkWrite(
      accesos.map((documento) => ({
        updateOne: { filter: { _id: documento._id }, update: { $set: documento }, upsert: true },
      })),
    );
    await db.collection<ReventaSeed>(reventasCollection).bulkWrite(
      reventas.map((documento) => ({
        updateOne: { filter: { _id: documento._id }, update: { $set: documento }, upsert: true },
      })),
    );

    console.log(`Seed aplicado: ${accesos.length} accesos y ${reventas.length} reventas`);
  } finally {
    await cerrarMongo();
  }
}

run().catch(() => {
  console.error("No se pudo aplicar el seed de pruebas");
  process.exitCode = 1;
});
