import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

export const LOCAL_GATEWAY_PREFIX = "/__local_gateway";
export const LOCAL_GATEWAY_STATUS_PATH = "/__local_gateway_status";

export interface LocalGatewayEnv {
  PASE_SEGURO_GATEWAY_ENABLED?: string;
  PASE_SEGURO_GATEWAY_URL?: string;
  PASE_SEGURO_GATEWAY_REMOTE_ORIGIN?: string;
  PASE_SEGURO_GATEWAY_TOKEN?: string;
}

export interface LocalGatewayResolution {
  enabled: boolean;
  configured: boolean;
  gatewayOrigin?: string;
  remoteGatewayOrigin?: string;
  token?: string;
  reason?: string;
}

export interface PublicGatewayStatus {
  enabled: boolean;
  configured: boolean;
  gatewayUrl?: string;
  viaSsh?: boolean;
  reason?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const ID_SEGMENT = "[A-Za-z0-9._-]+";
const UUID_OR_ID_SEGMENT = "[A-Za-z0-9-]+";

interface WhitelistRule {
  methods: ReadonlySet<string>;
  pattern: RegExp;
}

const ALLOWED_ROUTES: readonly WhitelistRule[] = [
  { methods: new Set(["GET", "POST"]), pattern: /^\/eventos$/ },
  { methods: new Set(["GET", "PUT", "DELETE"]), pattern: new RegExp(`^/eventos/${ID_SEGMENT}$`) },
  { methods: new Set(["GET"]), pattern: /^\/boletas$/ },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/boletas/${UUID_OR_ID_SEGMENT}$`) },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/boletas/${UUID_OR_ID_SEGMENT}/estado-acceso$`) },
  { methods: new Set(["GET"]), pattern: new RegExp(`^/boletas/${UUID_OR_ID_SEGMENT}/qr$`) },
  { methods: new Set(["PATCH"]), pattern: new RegExp(`^/boletas/${UUID_OR_ID_SEGMENT}/propietario$`) },
  { methods: new Set(["POST"]), pattern: /^\/compras\/reservar$/ },
  { methods: new Set(["POST"]), pattern: new RegExp(`^/compras/${UUID_OR_ID_SEGMENT}/confirmar$`) },
  { methods: new Set(["GET", "POST"]), pattern: /^\/accesos$/ },
  { methods: new Set(["POST"]), pattern: /^\/accesos\/validar$/ },
  { methods: new Set(["GET"]), pattern: /^\/reventas$/ },
  { methods: new Set(["POST"]), pattern: /^\/reventas\/transferir$/ },
];

export function resolveLocalGatewayConfig(env: LocalGatewayEnv): LocalGatewayResolution {
  const enabledFlag = (env.PASE_SEGURO_GATEWAY_ENABLED ?? "").trim().toLowerCase();
  if (enabledFlag !== "true") {
    return {
      enabled: false,
      configured: false,
      reason: "Modo gateway local deshabilitado. Defina PASE_SEGURO_GATEWAY_ENABLED=true en el servidor Vite para activarlo.",
    };
  }

  const rawUrl = (env.PASE_SEGURO_GATEWAY_URL ?? "").trim();
  if (!rawUrl) {
    return {
      enabled: true,
      configured: false,
      reason: "Falta PASE_SEGURO_GATEWAY_URL (solo HTTP en loopback, ej. http://127.0.0.1:8080).",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      enabled: true,
      configured: false,
      reason: "PASE_SEGURO_GATEWAY_URL no es una URL válida.",
    };
  }

  if (parsed.protocol !== "http:") {
    return {
      enabled: true,
      configured: false,
      reason: "PASE_SEGURO_GATEWAY_URL debe usar protocolo http:// en loopback local.",
    };
  }

  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return {
      enabled: true,
      configured: false,
      reason: "PASE_SEGURO_GATEWAY_URL solo permite hosts loopback (127.0.0.1, localhost o ::1).",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      enabled: true,
      configured: false,
      reason: "PASE_SEGURO_GATEWAY_URL no debe incluir credenciales embebidas.",
    };
  }

  if ((parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
    return {
      enabled: true,
      configured: false,
      reason: "PASE_SEGURO_GATEWAY_URL debe apuntar únicamente al origen del gateway local (sin ruta ni query).",
    };
  }

  const token = (env.PASE_SEGURO_GATEWAY_TOKEN ?? "").trim();
  if (!token) {
    return {
      enabled: true,
      configured: false,
      reason: "Falta PASE_SEGURO_GATEWAY_TOKEN en el entorno del servidor Vite (variable no-VITE).",
    };
  }

  return {
    enabled: true,
    configured: true,
    gatewayOrigin: parsed.origin,
    remoteGatewayOrigin: parsePublicOrigin(env.PASE_SEGURO_GATEWAY_REMOTE_ORIGIN),
    token,
  };
}

function parsePublicOrigin(raw?: string): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return undefined;
    }
    return url.origin;
  } catch {
    return undefined;
  }
}

export function toPublicGatewayStatus(config: LocalGatewayResolution): PublicGatewayStatus {
  if (!config.configured) {
    return {
      enabled: config.enabled,
      configured: false,
      reason: config.reason,
    };
  }
  return {
    enabled: true,
    configured: true,
    gatewayUrl: config.remoteGatewayOrigin ?? config.gatewayOrigin,
    ...(config.remoteGatewayOrigin ? { viaSsh: true } : {}),
  };
}

export function isWhitelistedGatewayRequest(method: string, rawPathWithQuery: string): boolean {
  const normalizedMethod = method.toUpperCase();
  if (!rawPathWithQuery.startsWith("/")) {
    return false;
  }

  const qIndex = rawPathWithQuery.indexOf("?");
  const rawPath = qIndex === -1 ? rawPathWithQuery : rawPathWithQuery.slice(0, qIndex);

  if (
    rawPath.includes("..") ||
    rawPath.includes("\\") ||
    /%2f|%5c|%00/i.test(rawPath)
  ) {
    return false;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return false;
  }

  if (decodedPath !== rawPath || decodedPath.includes("..")) {
    return false;
  }

  return ALLOWED_ROUTES.some(
    (rule) => rule.methods.has(normalizedMethod) && rule.pattern.test(decodedPath),
  );
}

function getSingleHeader(
  headers: IncomingMessage["headers"] | undefined,
  name: string,
): string | null | "invalid" {
  const value = headers?.[name];
  if (value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return "invalid";
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "invalid";
}

function parseLoopbackHttpUrl(raw: string, allowPath: boolean): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") {
    return null;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (!allowPath && ((parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash)) {
    return null;
  }
  return parsed;
}

function parseLoopbackHostHeader(rawHost: string): string | null {
  if (/[\s/@?#\\]/.test(rawHost)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(`http://${rawHost}`);
  } catch {
    return null;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  return parsed.host.toLowerCase();
}

export function isAllowedLocalBrowserRequest(req: IncomingMessage): boolean {
  const method = (req.method ?? "GET").toUpperCase();
  const isMutation = MUTATING_METHODS.has(method);

  const hostRaw = getSingleHeader(req.headers, "host");
  if (hostRaw === "invalid") {
    return false;
  }
  let normalizedHost: string | null = null;
  if (hostRaw !== null) {
    normalizedHost = parseLoopbackHostHeader(hostRaw);
    if (!normalizedHost) {
      return false;
    }
  }

  const secFetchMode = getSingleHeader(req.headers, "sec-fetch-mode");
  if (secFetchMode === "invalid") {
    return false;
  }
  if (secFetchMode !== null && secFetchMode.toLowerCase() === "no-cors") {
    return false;
  }

  const secFetchSite = getSingleHeader(req.headers, "sec-fetch-site");
  if (secFetchSite === "invalid") {
    return false;
  }
  if (secFetchSite !== null) {
    const normalizedSite = secFetchSite.toLowerCase();
    if (isMutation) {
      if (normalizedSite !== "same-origin") {
        return false;
      }
    } else if (normalizedSite !== "same-origin" && normalizedSite !== "none") {
      return false;
    }
  }

  const originRaw = getSingleHeader(req.headers, "origin");
  if (originRaw === "invalid") {
    return false;
  }
  if (originRaw !== null) {
    const parsedOrigin = parseLoopbackHttpUrl(originRaw, false);
    if (!parsedOrigin) {
      return false;
    }
    if (normalizedHost && parsedOrigin.host.toLowerCase() !== normalizedHost) {
      return false;
    }
  }

  const refererRaw = getSingleHeader(req.headers, "referer");
  if (refererRaw === "invalid") {
    return false;
  }
  if (refererRaw !== null) {
    const parsedReferer = parseLoopbackHttpUrl(refererRaw, true);
    if (!parsedReferer) {
      return false;
    }
    if (normalizedHost && parsedReferer.host.toLowerCase() !== normalizedHost) {
      return false;
    }
  }

  return true;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

async function readRequestBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return undefined;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

export function createLocalGatewayMiddleware(
  env: LocalGatewayEnv = process.env,
  fetchImpl: typeof fetch = fetch,
) {
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ): Promise<void> => {
    const reqUrl = req.url ?? "";

    if (reqUrl === LOCAL_GATEWAY_STATUS_PATH || reqUrl.startsWith(`${LOCAL_GATEWAY_STATUS_PATH}?`)) {
      if (!isAllowedLocalBrowserRequest(req)) {
        sendJson(res, 403, {
          codigo: "origen_no_permitido",
          mensaje: "El proxy local del gateway solo acepta peticiones same-origin desde loopback.",
          detalle: {},
        });
        return;
      }
      if ((req.method ?? "GET").toUpperCase() !== "GET") {
        sendJson(res, 405, {
          codigo: "metodo_no_permitido",
          mensaje: "Solo se permite GET en el estado del gateway local.",
          detalle: {},
        });
        return;
      }
      const resolved = resolveLocalGatewayConfig(env);
      sendJson(res, 200, toPublicGatewayStatus(resolved));
      return;
    }

    if (!reqUrl.startsWith(`${LOCAL_GATEWAY_PREFIX}/`)) {
      next();
      return;
    }

    if (!isAllowedLocalBrowserRequest(req)) {
      sendJson(res, 403, {
        codigo: "origen_no_permitido",
        mensaje: "El proxy local del gateway rechaza peticiones cross-site o de orígenes fuera de loopback.",
        detalle: {},
      });
      return;
    }

    const resolved = resolveLocalGatewayConfig(env);
    if (!resolved.configured || !resolved.gatewayOrigin || !resolved.token) {
      sendJson(res, 503, {
        codigo: "gateway_local_no_configurado",
        mensaje: resolved.reason ?? "El transporte al gateway local no está configurado.",
        detalle: {},
      });
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();
    const targetPath = reqUrl.slice(LOCAL_GATEWAY_PREFIX.length);

    if (!isWhitelistedGatewayRequest(method, targetPath)) {
      sendJson(res, 403, {
        codigo: "ruta_no_permitida",
        mensaje: "La ruta o método solicitado no está permitido por el proxy local del gateway.",
        detalle: { method, path: targetPath.split("?")[0] },
      });
      return;
    }

    const targetUrl = `${resolved.gatewayOrigin}${targetPath}`;
    const body = await readRequestBody(req);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${resolved.token}`,
      Accept: "application/json",
    };

    const contentType = req.headers["content-type"];
    if (typeof contentType === "string" && body && body.length > 0) {
      headers["Content-Type"] = contentType;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const upstream = await fetchImpl(targetUrl, {
        method,
        headers,
        body: body && body.length > 0 ? new Uint8Array(body) : undefined,
        redirect: "manual",
        signal: controller.signal,
      });

      if (
        upstream.redirected ||
        upstream.type === "opaqueredirect" ||
        (upstream.status >= 300 && upstream.status < 400)
      ) {
        sendJson(res, 502, {
          codigo: "redireccion_no_permitida",
          mensaje: "El proxy local del gateway rechaza redirecciones del servicio upstream.",
          detalle: { status: upstream.status },
        });
        return;
      }

      res.statusCode = upstream.status;
      res.setHeader("Cache-Control", "no-store");
      const upstreamContentType = upstream.headers.get("content-type");
      if (upstreamContentType) {
        res.setHeader("Content-Type", upstreamContentType);
      }

      if (upstream.status === 204) {
        res.end();
        return;
      }

      const arrayBuffer = await upstream.arrayBuffer();
      res.end(Buffer.from(arrayBuffer));
    } catch {
      sendJson(res, 503, {
        codigo: "gateway_no_disponible",
        mensaje: "No fue posible conectar con el gateway local en loopback.",
        detalle: { gatewayUrl: resolved.remoteGatewayOrigin ?? resolved.gatewayOrigin },
      });
    } finally {
      clearTimeout(timeout);
    }
  };
}

export function localGatewayPlugin(): Plugin {
  return {
    name: "pase-seguro-local-gateway",
    configureServer(server) {
      server.middlewares.use(createLocalGatewayMiddleware());
    },
  };
}
