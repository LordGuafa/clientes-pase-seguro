import { describe, expect, it } from "vitest";
import { getEventVisual, slugifyEventId } from "../src/eventMedia";
import {
  buildRouteHash,
  parseHashQueryParams,
  resolveRouteFromLocation,
  routeToHash,
} from "../src/routing";

describe("Enrutamiento por hash y enlaces profundos directos", () => {
  it("resuelve rutas canónicas por hash", () => {
    expect(resolveRouteFromLocation("#/comprador", "/")).toBe("comprador");
    expect(resolveRouteFromLocation("#/acceso", "/")).toBe("acceso");
    expect(resolveRouteFromLocation("#/organizador", "/")).toBe("organizador");
    expect(resolveRouteFromLocation("#/auditor", "/")).toBe("auditor");
    expect(resolveRouteFromLocation("#/acceso?eventoId=evt-1", "/")).toBe("acceso");
  });

  it("resuelve enlaces profundos directos por pathname cuando el hash está vacío", () => {
    expect(resolveRouteFromLocation("", "/acceso")).toBe("acceso");
    expect(resolveRouteFromLocation("", "/organizador")).toBe("organizador");
    expect(resolveRouteFromLocation("", "/auditor")).toBe("auditor");
    expect(resolveRouteFromLocation("", "/buyer")).toBe("comprador");
  });

  it("usa comprador como ruta por defecto ante rutas desconocidas", () => {
    expect(resolveRouteFromLocation("", "/")).toBe("comprador");
    expect(resolveRouteFromLocation("#/desconocida", "/otra")).toBe("comprador");
    expect(routeToHash("auditor")).toBe("#/auditor");
  });

  it("ignora nombres heredados del prototipo como constructor o toString", () => {
    expect(resolveRouteFromLocation("#/constructor", "/")).toBe("comprador");
    expect(resolveRouteFromLocation("#/toString", "/")).toBe("comprador");
    expect(resolveRouteFromLocation("#/__proto__", "/")).toBe("comprador");
    expect(resolveRouteFromLocation("", "/constructor")).toBe("comprador");
    expect(resolveRouteFromLocation("", "/hasOwnProperty")).toBe("comprador");
    expect(resolveRouteFromLocation("#/constructor", "/auditor")).toBe("auditor");
  });

  it("construye y extrae query params de enlaces profundos entre vistas", () => {
    const hash = buildRouteHash("acceso", {
      eventoId: "evt-hoy-filarmonica",
      qr: "abc-123.sig",
      vacio: "   ",
    });
    expect(hash).toBe("#/acceso?eventoId=evt-hoy-filarmonica&qr=abc-123.sig");
    const params = parseHashQueryParams(hash);
    expect(params.get("eventoId")).toBe("evt-hoy-filarmonica");
    expect(params.get("qr")).toBe("abc-123.sig");
    expect(params.get("vacio")).toBeNull();
  });

  it("resuelve banners de eventos y slugs deterministas", () => {
    expect(slugifyEventId("Concierto Filarmónica Bogotá 2026!")).toBe(
      "evt-concierto-filarmonica-bogota-2026",
    );
    const visual = getEventVisual({
      id: "evt-hoy-jazz",
      nombre: "Sesión de Jazz al Parque",
      recinto: "Auditorio León de Greiff",
    });
    expect(visual.bannerUrl).toBe("/assets/jazz.jpg");
    expect(visual.category).toContain("Jazz");
  });
});
