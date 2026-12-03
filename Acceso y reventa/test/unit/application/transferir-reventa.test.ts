import { describe, expect, it } from "vitest";
import { TransferirReventa } from "../../../src/application/use-cases/transferir-reventa.ts";
import { FakeBoletasGateway } from "../../fakes/fake-boletas-gateway.ts";
import { FakeAccesosGateway } from "../../fakes/fake-accesos-gateway.ts";
import { FakeReventaRepository } from "../../fakes/fake-reventa-repository.ts";

const input = { boletaCodigo: "b-1", vendedorId: "v-1", compradorId: "c-1", precio: 105 };
function setup() {
  const repo = new FakeReventaRepository();
  const gateway = new FakeBoletasGateway();
  const accesos = new FakeAccesosGateway();
  gateway.boletas.set("b-1", { codigo: "b-1", eventoId: "e-1", estado: "vendida", propietarioId: "v-1" });
  gateway.eventos.set("e-1", { id: "e-1", estado: "activo", fechaHora: "2026-12-03T12:00:00Z", precioBase: 100 });
  return { repo, gateway, accesos, useCase: new TransferirReventa(repo, gateway, accesos, 110, () => new Date("2026-12-03T12:00:00Z"), () => "r-1") };
}

describe("TransferirReventa", () => {
  it("actualiza propietario y registra una transferencia completada", async () => {
    const { useCase, repo, gateway } = setup();
    const result = await useCase.ejecutar(input);
    expect(result.estado).toBe("completada");
    expect(repo.items).toHaveLength(1);
    expect(gateway.actualizaciones[0]).toMatchObject({ propietarioId: "c-1", precio: 105 });
  });

  it("rechaza un precio sobre el tope", async () => {
    const { useCase } = setup();
    await expect(useCase.ejecutar({ ...input, precio: 111 })).rejects.toMatchObject({ codigo: "precio_excede_tope", detalle: { maximo: 110 } });
  });

  it("rechaza una boleta vendida que ya tiene un ingreso aceptado", async () => {
    const { useCase, accesos, gateway } = setup();
    accesos.estados.set("b-1", { boletaCodigo: "b-1", ingreso: true, bloqueada: false, transferencias: 0 });
    await expect(useCase.ejecutar(input)).rejects.toMatchObject({ codigo: "boleta_ya_usada" });
    expect(gateway.actualizaciones).toHaveLength(0);
  });

  it("rechaza una boleta que no está vendida", async () => {
    const { useCase, gateway } = setup();
    gateway.boletas.set("b-1", { codigo: "b-1", eventoId: "e-1", estado: "reservada", propietarioId: "v-1" });
    await expect(useCase.ejecutar(input)).rejects.toMatchObject({ codigo: "boleta_no_vendida" });
  });

  it("registra y bloquea comprador igual al vendedor", async () => {
    const { useCase, repo } = setup();
    await expect(useCase.ejecutar({ ...input, compradorId: input.vendedorId })).rejects.toMatchObject({ codigo: "reventa_bloqueada" });
    expect(repo.items[0]).toMatchObject({ estado: "bloqueada", marcaSospechosa: true });
  });
});
