import { beforeEach, describe, expect, it } from "vitest";
import {
  ApiError,
  createApiRequest,
  isApiError,
  resetSimulationState,
  type DetalleEvento,
  type EstadoAccesoBoleta,
  type Evento,
  type PaginaAccesos,
  type PaginaBoletas,
  type PaginaEventos,
  type QrBoletaResponse,
  type RespuestaConfirmacion,
  type RespuestaReserva,
  type Reventa,
  type ValidarIngresoResponse,
} from "../src/api";

const request = createApiRequest("simulation");

describe("Simulador local de Pase Seguro", () => {
  beforeEach(() => {
    resetSimulationState();
  });

  it("lista eventos semilla con estructura paginada y filtros", async () => {
    const page = await request<PaginaEventos>("/eventos?estado=activo&limit=2&offset=0");
    expect(page.limit).toBe(2);
    expect(page.offset).toBe(0);
    expect(page.total).toBeGreaterThanOrEqual(4);
    expect(page.items).toHaveLength(2);
    expect(page.items.every((e) => e.estado === "activo")).toBe(true);

    const detalle = await request<DetalleEvento>("/eventos/evt-hoy-filarmonica");
    expect(detalle.id).toBe("evt-hoy-filarmonica");
    expect(detalle.boletas_disponibles).toBeGreaterThan(0);
  });

  it("permite CRUD completo de eventos, cancela preservando inventario y bloquea cancelar con boletas vendidas", async () => {
    const creado = await request<Evento>("/eventos", {
      method: "POST",
      body: {
        id: "evt-test-crud",
        nombre: "Concierto de Prueba",
        recinto: "Sala Alterna",
        fecha_hora: new Date(Date.now() + 86_400_000).toISOString(),
        aforo: 5,
        precio_base: 50000,
      },
    });
    expect(creado.id).toBe("evt-test-crud");
    expect(creado.precio_base).toBe("50000.00");

    const actualizado = await request<Evento>("/eventos/evt-test-crud", {
      method: "PUT",
      body: { recinto: "Sala Principal", precio_base: 55000 },
    });
    expect(actualizado.recinto).toBe("Sala Principal");
    expect(actualizado.precio_base).toBe("55000.00");

    await request<void>("/eventos/evt-test-crud", { method: "DELETE" });

    // Conserva registro en estado cancelado e inventario de boletas sin borrar datos de mercado
    const cancelado = await request<DetalleEvento>("/eventos/evt-test-crud");
    expect(cancelado.estado).toBe("cancelado");
    expect(cancelado.aforo).toBe(5);
    expect(cancelado.boletas_disponibles).toBe(5);

    const inventarioRetenido = await request<PaginaBoletas>("/boletas?eventoId=evt-test-crud");
    expect(inventarioRetenido.total).toBe(5);

    const cancelados = await request<PaginaEventos>("/eventos?estado=cancelado");
    expect(cancelados.items.some((e) => e.id === "evt-test-crud")).toBe(true);

    // No se pueden reservar boletas en un evento cancelado
    await expect(
      request("/compras/reservar", {
        method: "POST",
        body: {
          eventoId: "evt-test-crud",
          compradorId: "comprador-cancelado",
          cantidad: 1,
        },
      }),
    ).rejects.toMatchObject({
      status: 409,
      codigo: "evento_no_disponible",
    });

    // Conflicto al intentar cancelar un evento con boletas vendidas; conserva estado y mercado
    await expect(
      request("/eventos/evt-hoy-filarmonica", { method: "DELETE" }),
    ).rejects.toMatchObject({
      status: 409,
      codigo: "evento_con_boletas_vendidas",
    });

    const filarmonica = await request<DetalleEvento>("/eventos/evt-hoy-filarmonica");
    expect(filarmonica.estado).toBe("activo");
    const boletasVendidas = await request<PaginaBoletas>(
      "/boletas?eventoId=evt-hoy-filarmonica&estado=vendida",
    );
    expect(boletasVendidas.total).toBeGreaterThan(0);
  });

  it("ejecuta el flujo completo: reserva, confirmación, QR PNG offline, ingreso único, 409 duplicado y auditoría", async () => {
    const reserva = await request<RespuestaReserva>("/compras/reservar", {
      method: "POST",
      body: {
        eventoId: "evt-hoy-filarmonica",
        compradorId: "comprador-demo-e2e",
        cantidad: 1,
      },
    });
    expect(reserva.estado).toBe("pendiente");
    expect(reserva.boletas).toHaveLength(1);

    const confirmacion = await request<RespuestaConfirmacion>(
      `/compras/${reserva.id}/confirmar`,
      {
        method: "POST",
        body: { referenciaPago: "PAY-E2E-001" },
      },
    );
    expect(confirmacion.estado).toBe("confirmada");
    const boletaComprada = confirmacion.boletas[0];
    expect(boletaComprada.codigoQr).toContain(`${boletaComprada.codigo}.`);

    // QR PNG real generado offline con qrcode
    const qr1 = await request<QrBoletaResponse>(`/boletas/${boletaComprada.codigo}/qr?tamano=240`);
    expect(qr1.formato).toBe("image/png");
    expect(qr1.degradado).toBe(false);
    expect(qr1.origenCache).toBe(false);
    expect(qr1.imagenBase64).toBeTruthy();
    expect(qr1.imagenBase64?.startsWith("iVBORw0KGgo")).toBe(true);
    expect(qr1.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);

    const qr2 = await request<QrBoletaResponse>(`/boletas/${boletaComprada.codigo}/qr?tamano=240`);
    expect(qr2.origenCache).toBe(true);

    // Primer ingreso aceptado
    const ingreso = await request<ValidarIngresoResponse>("/accesos/validar", {
      method: "POST",
      body: {
        codigoQr: boletaComprada.codigoQr,
        puerta: "Norte-3",
        eventoId: "evt-hoy-filarmonica",
      },
    });
    expect(ingreso.resultado).toBe("aceptado");
    expect(ingreso.boletaCodigo).toBe(boletaComprada.codigo);

    // Segundo ingreso rechazado con 409 boleta_ya_usada
    let duplicateError: unknown;
    try {
      await request("/accesos/validar", {
        method: "POST",
        body: {
          codigoQr: boletaComprada.codigoQr,
          puerta: "Sur-1",
          eventoId: "evt-hoy-filarmonica",
        },
      });
    } catch (err) {
      duplicateError = err;
    }

    expect(isApiError(duplicateError)).toBe(true);
    const apiErr = duplicateError as ApiError;
    expect(apiErr.status).toBe(409);
    expect(apiErr.codigo).toBe("boleta_ya_usada");
    expect(apiErr.detalle.primerIngreso).toMatchObject({ puerta: "Norte-3" });

    // Estado de acceso y bitácora de auditoría actualizados
    const estadoAcceso = await request<EstadoAccesoBoleta>(
      `/boletas/${boletaComprada.codigo}/estado-acceso`,
    );
    expect(estadoAcceso.ingreso).toBe(true);
    expect(estadoAcceso.bloqueada).toBe(false);

    const usadas = await request<PaginaBoletas>(
      "/boletas?eventoId=evt-hoy-filarmonica&estado=usada",
    );
    expect(usadas.items.some((b) => b.codigo === boletaComprada.codigo)).toBe(true);

    const auditoria = await request<PaginaAccesos>(
      `/accesos?boletaCodigo=${boletaComprada.codigo}&pagina=1&tamano=10`,
    );
    expect(auditoria.total).toBe(2);
    expect(auditoria.items[0].resultado).toBe("rechazado");
    expect(auditoria.items[0].motivo).toBe("boleta_ya_usada");
    expect(auditoria.items[1].resultado).toBe("aceptado");
  });

  it("rechaza QR alterado (400) y evento futuro escaneado hoy (409 fuera_de_fecha)", async () => {
    await expect(
      request("/accesos/validar", {
        method: "POST",
        body: {
          codigoQr: "a1b2c3d4-0000-4000-8000-000000000001.firma-alterada",
          puerta: "Principal",
          eventoId: "evt-hoy-filarmonica",
        },
      }),
    ).rejects.toMatchObject({ status: 400, codigo: "qr_invalido" });

    const reservaFutura = await request<RespuestaReserva>("/compras/reservar", {
      method: "POST",
      body: {
        eventoId: "evt-futuro-cordillera",
        compradorId: "comprador-futuro",
        cantidad: 1,
      },
    });
    const confirmada = await request<RespuestaConfirmacion>(
      `/compras/${reservaFutura.id}/confirmar`,
      { method: "POST", body: { referenciaPago: "PAY-FUT-1" } },
    );

    await expect(
      request("/accesos/validar", {
        method: "POST",
        body: {
          codigoQr: confirmada.boletas[0].codigoQr,
          puerta: "A1",
          eventoId: "evt-futuro-cordillera",
        },
      }),
    ).rejects.toMatchObject({ status: 409, codigo: "fuera_de_fecha" });
  });

  it("controla reventas: transferencia válida, tope de precio (422) y bloqueo por patrón sospechoso (409)", async () => {
    const boletas = await request<PaginaBoletas>(
      "/boletas?eventoId=evt-hoy-filarmonica&estado=vendida",
    );
    const deCamila = boletas.items.find((b) => b.propietario_id === "comprador-camila");
    const deFrecuente = boletas.items.find((b) => b.propietario_id === "vendedor-frecuente");
    expect(deCamila).toBeDefined();
    expect(deFrecuente).toBeDefined();

    // Excede tope de 110% (85000 * 1.1 = 93500)
    await expect(
      request("/reventas/transferir", {
        method: "POST",
        body: {
          boletaCodigo: deCamila!.codigo,
          vendedorId: "comprador-camila",
          compradorId: "comprador-nuevo",
          precio: 100000,
        },
      }),
    ).rejects.toMatchObject({ status: 422, codigo: "precio_excede_tope" });

    // Transferencia válida dentro del tope
    const reventaOk = await request<Reventa>("/reventas/transferir", {
      method: "POST",
      body: {
        boletaCodigo: deCamila!.codigo,
        vendedorId: "comprador-camila",
        compradorId: "comprador-nuevo",
        precio: 90000,
      },
    });
    expect(reventaOk.estado).toBe("completada");
    expect(reventaOk.marcaSospechosa).toBe(false);

    // Tercera venta en 24h de vendedor-frecuente -> bloqueada
    await expect(
      request("/reventas/transferir", {
        method: "POST",
        body: {
          boletaCodigo: deFrecuente!.codigo,
          vendedorId: "vendedor-frecuente",
          compradorId: "comprador-final",
          precio: 85000,
        },
      }),
    ).rejects.toMatchObject({ status: 409, codigo: "reventa_bloqueada" });

    const sospechosas = await request<Reventa[]>("/reventas?marcaSospechosa=true");
    expect(sospechosas.some((r) => r.boletaCodigo === deFrecuente!.codigo)).toBe(true);

    const estadoBloqueada = await request<EstadoAccesoBoleta>(
      `/boletas/${deFrecuente!.codigo}/estado-acceso`,
    );
    expect(estadoBloqueada.bloqueada).toBe(true);
  });
});
