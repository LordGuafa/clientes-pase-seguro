import type { Collection, Db, Filter, ObjectId } from "mongodb";
import type { ConsultaReventas, FiltrosReventa, EstadoTransferenciasRepository } from "../../../application/ports/out/reventas-repository.ts";
import type { Reventa } from "../../../domain/model/reventa.ts";
import { colecciones } from "./colecciones.ts";

type ReventaDoc = Omit<Reventa, "id"> & { id?: string; _id: string | ObjectId };

export class ReventaRepositoryMongo implements EstadoTransferenciasRepository, ConsultaReventas {
  private readonly col: Collection<ReventaDoc>;

  constructor(db: Db) {
    this.col = db.collection<ReventaDoc>(colecciones(db).reventas);
  }

  async existeSospechosaPorBoleta(boletaCodigo: string): Promise<boolean> {
    return (await this.col.countDocuments({ boletaCodigo, marcaSospechosa: true })) > 0;
  }

  async listar({ vendedorId, boletaCodigo, marcaSospechosa }: FiltrosReventa): Promise<Reventa[]> {
    const filtro: Filter<ReventaDoc> = {};
    if (vendedorId !== undefined) filtro.vendedorId = vendedorId;
    if (boletaCodigo !== undefined) filtro.boletaCodigo = boletaCodigo;
    if (marcaSospechosa !== undefined) filtro.marcaSospechosa = marcaSospechosa;
    return this.col.find(filtro).sort({ registradaEn: -1, _id: 1 })
      .map(({ _id, id, vendedorId, compradorId, precio, estado, boletaCodigo, marcaSospechosa, registradaEn }) => ({
        id: id ?? _id.toString(), vendedorId, compradorId, precio, estado, boletaCodigo, marcaSospechosa, registradaEn,
      })).toArray();
  }

  async contarCompletadasPorBoleta(boletaCodigo: string): Promise<number> {
    return this.col.countDocuments({ boletaCodigo, estado: "completada" });
  }

  async contarCompletadasVendedorDesde(vendedorId: string, desde: Date): Promise<number> {
    return this.col.countDocuments({ vendedorId, estado: "completada", registradaEn: { $gte: desde } });
  }

  async guardar(reventa: Reventa): Promise<void> {
    await this.col.insertOne({ ...reventa, _id: reventa.id });
  }
}
