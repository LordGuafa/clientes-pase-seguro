import { randomUUID } from "node:crypto";
import type { BoletasGateway } from "../ports/out/boletas-gateway.ts";
import type { AccesosGateway } from "../ports/out/accesos-gateway.ts";
import type { ReventaRepository } from "../ports/out/reventas-repository.ts";
import { DomainError } from "../../domain/errors.ts";
import type { Reventa } from "../../domain/model/reventa.ts";

export interface Transferencia {
  boletaCodigo: string;
  vendedorId: string;
  compradorId: string;
  precio: number;
}

export class TransferirReventa {
  constructor(
    private readonly repo: ReventaRepository,
    private readonly boletas: BoletasGateway,
    private readonly accesos: Pick<AccesosGateway, "obtenerEstado">,
    private readonly topePct: number,
    private readonly ahora = () => new Date(),
    private readonly generarId = randomUUID,
  ) {}

  async ejecutar(input: Transferencia): Promise<Reventa> {
    const boleta = await this.boletas.obtenerBoleta(input.boletaCodigo);
    if (!boleta) throw new DomainError("boleta_inexistente", "La boleta no existe");
    const evento = await this.boletas.obtenerEvento(boleta.eventoId);
    if (!evento) throw new DomainError("evento_inexistente", "El evento no existe");
    if (boleta.propietarioId !== input.vendedorId) {
      throw new DomainError("no_es_propietario", "El vendedor no es el propietario de la boleta");
    }
    if (boleta.estado === "usada") throw new DomainError("boleta_ya_usada", "La boleta ya fue utilizada");
    if (boleta.estado !== "vendida") throw new DomainError("boleta_no_vendida", "La boleta no está vendida");
    const estadoAcceso = await this.accesos.obtenerEstado(input.boletaCodigo);
    if (estadoAcceso.ingreso) throw new DomainError("boleta_ya_usada", "La boleta ya fue utilizada");
    const maximo = evento.precioBase * this.topePct / 100;
    if (input.precio > maximo) {
      throw new DomainError("precio_excede_tope", "El precio excede el tope de reventa", { maximo });
    }

    const desde = new Date(this.ahora().getTime() - 24 * 60 * 60 * 1000);
    const [ventasVendedor, transferencias] = await Promise.all([
      this.repo.contarCompletadasVendedorDesde(input.vendedorId, desde),
      this.repo.contarCompletadasPorBoleta(input.boletaCodigo),
    ]);
    const sospechosa = ventasVendedor >= 2 || transferencias >= 2 || input.vendedorId === input.compradorId;
    const base: Reventa = {
      id: this.generarId(), ...input, estado: sospechosa ? "bloqueada" : "pendiente",
      marcaSospechosa: sospechosa, registradaEn: this.ahora(),
    };
    if (sospechosa) {
      await this.repo.guardar(base);
      throw new DomainError("reventa_bloqueada", "La reventa fue bloqueada por actividad sospechosa");
    }
    await this.boletas.actualizarPropietario(input.boletaCodigo, input.compradorId, input.precio);
    const completada = { ...base, estado: "completada" as const };
    await this.repo.guardar(completada);
    return completada;
  }
}
