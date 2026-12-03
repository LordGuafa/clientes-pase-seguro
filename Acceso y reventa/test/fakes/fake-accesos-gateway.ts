import type { EstadoAcceso } from "../../src/application/ports/out/accesos-gateway.ts";

export class FakeAccesosGateway {
  public estados = new Map<string, EstadoAcceso>();
  public llamadas = 0;

  async obtenerEstado(codigo: string): Promise<EstadoAcceso> {
    this.llamadas++;
    return this.estados.get(codigo) ?? { boletaCodigo: codigo, ingreso: false, bloqueada: false, transferencias: 0 };
  }
}
