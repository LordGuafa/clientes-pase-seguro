import {
  resetSimulationState,
  signTicketCode,
  simulateApiRequest,
  subscribeSimulationChanges,
} from "./simulator";
import {
  ApiError,
  isApiError,
  type DemoMode,
  type ApiRequest,
  type DemoViewProps,
  type GatewayConfigStatus,
} from "./types";

export * from "./types";
export { resetSimulationState, signTicketCode, subscribeSimulationChanges };
export type { DemoMode, ApiRequest, DemoViewProps };

const LOCAL_GATEWAY_PREFIX = "/__local_gateway";
const LOCAL_GATEWAY_STATUS_PATH = "/__local_gateway_status";

function extractErrorPayload(
  status: number,
  payload: unknown,
): { codigo: string; mensaje: string; detalle: Record<string, unknown> } {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const obj = payload as Record<string, unknown>;
    if (typeof obj.codigo === "string" && typeof obj.mensaje === "string") {
      const detalle =
        obj.detalle && typeof obj.detalle === "object" && !Array.isArray(obj.detalle)
          ? (obj.detalle as Record<string, unknown>)
          : {};
      return { codigo: obj.codigo, mensaje: obj.mensaje, detalle };
    }
    if (Array.isArray(obj.detail)) {
      return {
        codigo: "error_validacion",
        mensaje: "La solicitud contiene parámetros o campos inválidos.",
        detalle: { detail: obj.detail },
      };
    }
    if (typeof obj.detail === "string") {
      return {
        codigo: `http_${status}`,
        mensaje: obj.detail,
        detalle: {},
      };
    }
  }

  return {
    codigo: `http_${status}`,
    mensaje: `Error HTTP ${status} al consultar el gateway local.`,
    detalle: {},
  };
}

async function gatewayApiRequest<T>(
  rawPath: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const url = `${LOCAL_GATEWAY_PREFIX}${normalizedPath}`;

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  let body: string | undefined;
  if (init?.body !== undefined && method !== "GET" && method !== "HEAD") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.body);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      credentials: "omit",
    });
  } catch {
    throw new ApiError(
      503,
      "gateway_no_disponible",
      "No fue posible comunicarse con el middleware local del gateway.",
      { path: normalizedPath },
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  let parsed: unknown = null;
  if (contentType.includes("application/json")) {
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
  } else {
    const text = await response.text().catch(() => "");
    parsed = text ? { detail: text } : null;
  }

  if (!response.ok) {
    const { codigo, mensaje, detalle } = extractErrorPayload(response.status, parsed);
    throw new ApiError(response.status, codigo, mensaje, detalle);
  }

  return parsed as T;
}

export function createApiRequest(mode: DemoMode): ApiRequest {
  if (mode === "gateway") {
    return <T>(path: string, init?: { method?: string; body?: unknown }) =>
      gatewayApiRequest<T>(path, init);
  }
  return <T>(path: string, init?: { method?: string; body?: unknown }) =>
    simulateApiRequest<T>(path, init);
}

export async function checkGatewayStatus(): Promise<GatewayConfigStatus> {
  try {
    const response = await fetch(LOCAL_GATEWAY_STATUS_PATH, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "omit",
      cache: "no-store",
    });
    const contentType = response.headers.get("content-type") ?? "";
    if (!response.ok || !contentType.includes("application/json")) {
      return {
        enabled: false,
        configured: false,
        reason: "El transporte al gateway local requiere el servidor Vite configurado explícitamente.",
      };
    }
    const data = (await response.json()) as Partial<GatewayConfigStatus>;
    return {
      enabled: Boolean(data.enabled),
      configured: Boolean(data.configured),
      gatewayUrl: typeof data.gatewayUrl === "string" ? data.gatewayUrl : undefined,
      viaSsh: data.viaSsh === true,
      reason: typeof data.reason === "string" ? data.reason : undefined,
    };
  } catch {
    return {
      enabled: false,
      configured: false,
      reason: "Middleware de gateway local no disponible en este entorno.",
    };
  }
}

export { ApiError, isApiError };
