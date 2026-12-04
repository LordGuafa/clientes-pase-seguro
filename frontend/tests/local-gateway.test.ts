import { EventEmitter } from "node:events";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import {
  createLocalGatewayMiddleware,
  isAllowedLocalBrowserRequest,
  isWhitelistedGatewayRequest,
  localGatewayPlugin,
  resolveLocalGatewayConfig,
  toPublicGatewayStatus,
} from "../vite-local-gateway";

function createMockReq(
  method: string,
  url: string,
  body?: string,
  extraHeaders: IncomingHttpHeaders = {},
): IncomingMessage {
  const emitter = new EventEmitter() as IncomingMessage & {
    [Symbol.asyncIterator]: () => AsyncGenerator<Buffer>;
  };
  emitter.method = method;
  emitter.url = url;
  emitter.headers = {
    ...(body ? { "content-type": "application/json" } : {}),
    ...extraHeaders,
  };
  emitter[Symbol.asyncIterator] = async function* () {
    if (body) {
      yield Buffer.from(body);
    }
  };
  return emitter;
}

function createMockRes() {
  const headers = new Map<string, string>();
  let body = "";
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    end(chunk?: string | Buffer) {
      if (chunk) {
        body += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      }
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => res.statusCode,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    getBody: () => body,
    getJson: () => (body ? JSON.parse(body) : null),
  };
}

describe("Middleware opcional de gateway local", () => {
  it("permanece deshabilitado por defecto y rechaza destinos no loopback o sin token", () => {
    expect(resolveLocalGatewayConfig({}).configured).toBe(false);

    expect(
      resolveLocalGatewayConfig({
        PASE_SEGURO_GATEWAY_ENABLED: "true",
        PASE_SEGURO_GATEWAY_URL: "https://produccion.ejemplo.com",
        PASE_SEGURO_GATEWAY_TOKEN: "secret-token",
      }).configured,
    ).toBe(false);

    expect(
      resolveLocalGatewayConfig({
        PASE_SEGURO_GATEWAY_ENABLED: "true",
        PASE_SEGURO_GATEWAY_URL: "http://192.168.1.50:8080",
        PASE_SEGURO_GATEWAY_TOKEN: "secret-token",
      }).configured,
    ).toBe(false);

    expect(
      resolveLocalGatewayConfig({
        PASE_SEGURO_GATEWAY_ENABLED: "true",
        PASE_SEGURO_GATEWAY_URL: "http://127.0.0.1:8080",
      }).configured,
    ).toBe(false);

    const valid = resolveLocalGatewayConfig({
      PASE_SEGURO_GATEWAY_ENABLED: "true",
      PASE_SEGURO_GATEWAY_URL: "http://127.0.0.1:8080",
      PASE_SEGURO_GATEWAY_TOKEN: "jwt-local-demo",
    });
    expect(valid.configured).toBe(true);

    const publicStatus = toPublicGatewayStatus(valid);
    expect(publicStatus).toEqual({
      enabled: true,
      configured: true,
      gatewayUrl: "http://127.0.0.1:8080",
    });
    expect(JSON.stringify(publicStatus)).not.toContain("jwt-local-demo");
  });

  it("identifica Azure como fuente pública y mantiene el túnel como transporte interno", () => {
    const env = {
      PASE_SEGURO_GATEWAY_ENABLED: "true",
      PASE_SEGURO_GATEWAY_URL: "http://127.0.0.1:18081",
      PASE_SEGURO_GATEWAY_REMOTE_ORIGIN: "http://20.80.12.206:8080",
      PASE_SEGURO_GATEWAY_TOKEN: "jwt-demo",
    };
    const config = resolveLocalGatewayConfig(env);
    expect(config.gatewayOrigin).toBe("http://127.0.0.1:18081");
    expect(toPublicGatewayStatus(config)).toEqual({
      enabled: true,
      configured: true,
      gatewayUrl: "http://20.80.12.206:8080",
      viaSsh: true,
    });

    const invalidOrigin = resolveLocalGatewayConfig({
      ...env,
      PASE_SEGURO_GATEWAY_REMOTE_ORIGIN: "http://client:secret@20.80.12.206:8080",
    });
    expect(toPublicGatewayStatus(invalidOrigin).gatewayUrl).toBe("http://127.0.0.1:18081");
  });

  it("aplica lista blanca estricta de rutas y métodos", () => {
    expect(isWhitelistedGatewayRequest("GET", "/eventos?limit=10")).toBe(true);
    expect(isWhitelistedGatewayRequest("POST", "/compras/reservar")).toBe(true);
    expect(isWhitelistedGatewayRequest("POST", "/accesos/validar")).toBe(true);
    expect(isWhitelistedGatewayRequest("GET", "/boletas/abc-123/qr?tamano=300")).toBe(true);
    expect(isWhitelistedGatewayRequest("POST", "/reventas/transferir")).toBe(true);

    // Bloqueados
    expect(isWhitelistedGatewayRequest("POST", "/token")).toBe(false);
    expect(isWhitelistedGatewayRequest("GET", "/docs/openapi.json")).toBe(false);
    expect(isWhitelistedGatewayRequest("DELETE", "/boletas/abc-123")).toBe(false);
    expect(isWhitelistedGatewayRequest("GET", "/eventos/../token")).toBe(false);
    expect(isWhitelistedGatewayRequest("GET", "/eventos/evt%2f..%2ftoken")).toBe(false);
  });

  it("devuelve 503 cuando está deshabilitado y reenvía con token solo del lado servidor cuando está configurado", async () => {
    const disabledMw = createLocalGatewayMiddleware({});
    const mockRes1 = createMockRes();
    await disabledMw(createMockReq("GET", "/__local_gateway/eventos"), mockRes1.res, () => {});
    expect(mockRes1.getStatus()).toBe(503);
    expect(mockRes1.getJson().codigo).toBe("gateway_local_no_configurado");

    let capturedUrl = "";
    let capturedAuth = "";
    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      const headers = init?.headers as Record<string, string>;
      capturedAuth = headers.Authorization;
      return new Response(JSON.stringify({ items: [], total: 0, limit: 20, offset: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const activeMw = createLocalGatewayMiddleware(
      {
        PASE_SEGURO_GATEWAY_ENABLED: "true",
        PASE_SEGURO_GATEWAY_URL: "http://127.0.0.1:8080",
        PASE_SEGURO_GATEWAY_TOKEN: "server-only-jwt",
      },
      fakeFetch,
    );

    const mockRes2 = createMockRes();
    await activeMw(
      createMockReq("GET", "/__local_gateway/eventos?limit=5"),
      mockRes2.res,
      () => {},
    );
    expect(mockRes2.getStatus()).toBe(200);
    expect(capturedUrl).toBe("http://127.0.0.1:8080/eventos?limit=5");
    expect(capturedAuth).toBe("Bearer server-only-jwt");

    // Ruta no permitida devuelve 403
    const mockRes3 = createMockRes();
    await activeMw(createMockReq("POST", "/__local_gateway/token"), mockRes3.res, () => {});
    expect(mockRes3.getStatus()).toBe(403);
    expect(mockRes3.getJson().codigo).toBe("ruta_no_permitida");
  });

  it("rechaza mutaciones cross-site y orígenes o hosts no loopback falsificados", async () => {
    let upstreamCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      upstreamCalls += 1;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const activeMw = createLocalGatewayMiddleware(
      {
        PASE_SEGURO_GATEWAY_ENABLED: "true",
        PASE_SEGURO_GATEWAY_URL: "http://127.0.0.1:8080",
        PASE_SEGURO_GATEWAY_TOKEN: "secret-server-jwt",
      },
      fakeFetch,
    );

    const blockedCases: IncomingHttpHeaders[] = [
      {
        host: "127.0.0.1:5173",
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      },
      {
        host: "127.0.0.1:5173",
        origin: "http://127.0.0.1:5173",
        "sec-fetch-site": "cross-site",
      },
      {
        host: "127.0.0.1:5173",
        origin: "http://127.0.0.1:9999",
        "sec-fetch-site": "same-site",
      },
      {
        host: "127.0.0.1:5173",
        origin: "http://192.168.1.50:5173",
      },
      {
        host: "127.0.0.1:5173",
        origin: "null",
      },
      {
        host: "evil.example:5173",
        origin: "http://evil.example:5173",
      },
      {
        host: "127.0.0.1:5173",
        referer: "https://evil.example/form",
      },
      {
        host: "127.0.0.1:5173",
        "sec-fetch-mode": "no-cors",
      },
    ];

    for (const headers of blockedCases) {
      const mockRes = createMockRes();
      await activeMw(
        createMockReq(
          "POST",
          "/__local_gateway/compras/reservar",
          JSON.stringify({ eventoId: "evt-1", compradorId: "c-1", cantidad: 1 }),
          headers,
        ),
        mockRes.res,
        () => {},
      );
      expect(mockRes.getStatus()).toBe(403);
      expect(mockRes.getJson().codigo).toBe("origen_no_permitido");
      expect(mockRes.getBody()).not.toContain("secret-server-jwt");
    }

    // También bloquea consultas cross-site al endpoint de estado
    const statusRes = createMockRes();
    await activeMw(
      createMockReq("GET", "/__local_gateway_status", undefined, {
        host: "127.0.0.1:5173",
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      }),
      statusRes.res,
      () => {},
    );
    expect(statusRes.getStatus()).toBe(403);
    expect(statusRes.getJson().codigo).toBe("origen_no_permitido");
    expect(upstreamCalls).toBe(0);

    // Acepta mutación same-origin en loopback
    const allowedReq = createMockReq(
      "POST",
      "/__local_gateway/compras/reservar",
      JSON.stringify({ eventoId: "evt-1", compradorId: "c-1", cantidad: 1 }),
      {
        host: "127.0.0.1:5173",
        origin: "http://127.0.0.1:5173",
        referer: "http://127.0.0.1:5173/#/comprador",
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
      },
    );
    expect(isAllowedLocalBrowserRequest(allowedReq)).toBe(true);
    const allowedRes = createMockRes();
    await activeMw(allowedReq, allowedRes.res, () => {});
    expect(allowedRes.getStatus()).toBe(200);
    expect(upstreamCalls).toBe(1);
  });

  it("rechaza redirecciones upstream con redirect manual y nunca expone secretos ni cookies", async () => {
    let capturedRedirect: RequestRedirect | undefined;
    let capturedHeaders: Record<string, string> = {};

    const redirectFetch: typeof fetch = async (_input, init) => {
      capturedRedirect = init?.redirect;
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://evil.example/exfiltrar",
          "set-cookie": "session=secreto",
        },
      });
    };

    const activeMw = createLocalGatewayMiddleware(
      {
        PASE_SEGURO_GATEWAY_ENABLED: "true",
        PASE_SEGURO_GATEWAY_URL: "http://127.0.0.1:8080",
        PASE_SEGURO_GATEWAY_TOKEN: "top-secret-token",
      },
      redirectFetch,
    );

    const mockRes = createMockRes();
    await activeMw(
      createMockReq("GET", "/__local_gateway/eventos", undefined, {
        host: "127.0.0.1:5173",
        origin: "http://127.0.0.1:5173",
        "sec-fetch-site": "same-origin",
        authorization: "Bearer browser-token-should-not-forward",
        cookie: "sid=browser-cookie-should-not-forward",
      }),
      mockRes.res,
      () => {},
    );

    expect(capturedRedirect).toBe("manual");
    expect(capturedHeaders.Authorization).toBe("Bearer top-secret-token");
    expect(capturedHeaders.Cookie).toBeUndefined();
    expect(capturedHeaders.cookie).toBeUndefined();
    expect(mockRes.getStatus()).toBe(502);
    expect(mockRes.getJson().codigo).toBe("redireccion_no_permitida");
    expect(mockRes.getHeader("location")).toBeUndefined();
    expect(mockRes.getHeader("set-cookie")).toBeUndefined();
    expect(mockRes.getBody()).not.toContain("top-secret-token");

    // El plugin de Vite solo registra middleware de desarrollo (configureServer), sin inyectar defines en build
    const plugin = localGatewayPlugin();
    expect(typeof plugin.configureServer).toBe("function");
    expect(plugin.config).toBeUndefined();
  });
});
