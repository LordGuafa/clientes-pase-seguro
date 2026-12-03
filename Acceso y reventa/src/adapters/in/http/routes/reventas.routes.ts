import { Router } from "express";
import type { ListarReventas } from "../../../../application/use-cases/listar-reventas.ts";
import type { TransferirReventa } from "../../../../application/use-cases/transferir-reventa.ts";
import { listarReventasController, transferirReventaController } from "../controllers/reventas.controller.ts";

export function reventasRoutes(listar: ListarReventas, transferir?: TransferirReventa): Router {
  const router = Router().get("/reventas", listarReventasController(listar));
  if (transferir) router.post("/reventas/transferir", transferirReventaController(transferir));
  return router;
}
