import type { RequestHandler } from "express";
import { z } from "zod";
import type { ListarReventas } from "../../../../application/use-cases/listar-reventas.ts";
import type { TransferirReventa } from "../../../../application/use-cases/transferir-reventa.ts";

const identificador = z.string().trim().min(1).optional();
const filtrosSchema = z.strictObject({
  vendedorId: identificador,
  boletaCodigo: identificador,
  marcaSospechosa: z.enum(["true", "false"]).transform(v => v === "true").optional(),
});
const transferenciaSchema = z.strictObject({
  boletaCodigo: z.string().trim().min(1), vendedorId: z.string().trim().min(1),
  compradorId: z.string().trim().min(1), precio: z.number().finite().positive(),
});

export function listarReventasController(listar: ListarReventas): RequestHandler {
  return async (req, res) => {
    const parsed = filtrosSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        codigo: "solicitud_invalida",
        mensaje: "Los filtros de la petición no son válidos",
        detalle: { errores: parsed.error.issues.flatMap(issue =>
          (issue.code === "unrecognized_keys" ? issue.keys : [issue.path.join(".")])
            .map(campo => ({ campo, mensaje: issue.message }))),
        },
      });
      return;
    }
    res.json(await listar.ejecutar(parsed.data));
  };
}

export function transferirReventaController(useCase: TransferirReventa): RequestHandler {
  return async (req, res) => {
    const parsed = transferenciaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ codigo: "solicitud_invalida", mensaje: "La transferencia no es válida", detalle: { errores: parsed.error.issues } });
      return;
    }
    const resultado = await useCase.ejecutar(parsed.data);
    res.status(201).json(resultado);
  };
}
