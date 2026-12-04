export type RouteKey = "comprador" | "acceso" | "organizador" | "auditor";

export interface RouteDefinition {
  key: RouteKey;
  hash: string;
  label: string;
  scope: string;
}

export const ROUTES: readonly RouteDefinition[] = [
  {
    key: "comprador",
    hash: "#/comprador",
    label: "Taquilla & Pases",
    scope: "Compra, QR y billetera",
  },
  {
    key: "acceso",
    hash: "#/acceso",
    label: "Control Puerta",
    scope: "Escaneo y torniquete",
  },
  {
    key: "organizador",
    hash: "#/organizador",
    label: "Organizador",
    scope: "Eventos, aforo y ventas",
  },
  {
    key: "auditor",
    hash: "#/auditor",
    label: "Auditoría",
    scope: "Antifraude y bitácora",
  },
];

const ROUTE_ALIASES: Record<string, RouteKey> = Object.assign(
  Object.create(null) as Record<string, RouteKey>,
  {
    comprador: "comprador",
    buyer: "comprador",
    compras: "comprador",
    taquilla: "comprador",
    acceso: "acceso",
    entry: "acceso",
    puerta: "acceso",
    ingreso: "acceso",
    qr: "acceso",
    organizador: "organizador",
    organizer: "organizador",
    eventos: "organizador",
    gestion: "organizador",
    auditor: "auditor",
    audit: "auditor",
    auditoria: "auditor",
    reventas: "auditor",
  },
);

function lookupRouteAlias(segment: string): RouteKey | undefined {
  if (!segment || !Object.prototype.hasOwnProperty.call(ROUTE_ALIASES, segment)) {
    return undefined;
  }
  return ROUTE_ALIASES[segment];
}

function extractSegment(raw: string): string {
  const withoutHash = raw.replace(/^#/, "");
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  const trimmed = withoutQuery.replace(/^\/+|\/+$/g, "");
  const firstSegment = trimmed.split("/")[0] ?? "";
  return firstSegment.trim().toLowerCase();
}

export function resolveRouteFromLocation(hash: string, pathname: string): RouteKey {
  const fromHash = lookupRouteAlias(extractSegment(hash));
  if (fromHash) {
    return fromHash;
  }

  const fromPath = lookupRouteAlias(extractSegment(pathname));
  if (fromPath) {
    return fromPath;
  }

  return "comprador";
}

export function routeToHash(key: RouteKey): string {
  return `#/${key}`;
}

export function buildRouteHash(
  key: RouteKey,
  params?: Record<string, string | null | undefined>,
): string {
  const base = routeToHash(key);
  if (!params) return base;
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === "string" && v.trim().length > 0) {
      search.set(k, v.trim());
    }
  }
  const qs = search.toString();
  return qs ? `${base}?${qs}` : base;
}

export function parseHashQueryParams(rawHash?: string): URLSearchParams {
  const source =
    rawHash ?? (typeof window !== "undefined" ? window.location.hash : "");
  const qIndex = source.indexOf("?");
  if (qIndex === -1) {
    return new URLSearchParams();
  }
  return new URLSearchParams(source.slice(qIndex + 1));
}

export function navigateToRoute(
  key: RouteKey,
  params?: Record<string, string | null | undefined>,
): void {
  if (typeof window === "undefined") return;
  const target = buildRouteHash(key, params);
  if (window.location.hash !== target) {
    window.location.hash = target;
  } else {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
}
