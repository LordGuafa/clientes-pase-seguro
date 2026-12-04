import QRCode from "qrcode";
import {
  ApiError,
  type Acceso,
  type ActualizarEventoInput,
  type ActualizarPropietarioInput,
  type Boleta,
  type CrearEventoInput,
  type DetalleEvento,
  type EstadoAccesoBoleta,
  type EstadoBoleta,
  type EstadoEvento,
  type Evento,
  type NuevaTransferenciaRequest,
  type NuevoAccesoInput,
  type PaginaAccesos,
  type PaginaBoletas,
  type PaginaEventos,
  type QrBoletaResponse,
  type RespuestaConfirmacion,
  type RespuestaReserva,
  type Reventa,
  type SolicitudConfirmacion,
  type SolicitudReserva,
  type ValidarIngresoRequest,
  type ValidarIngresoResponse,
} from "./types";

const STORAGE_KEY = "pase-seguro:sim:v1";
const MAX_BOLETAS_POR_COMPRA = 4;
const MINUTOS_BLOQUEO_RESERVA = 10;
const TOPE_REVENTA_PCT = 110;
const DEMO_SIGNING_SALT = "pase-seguro-local-sim-hmac-v1";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ESTADOS_EVENTO = new Set<EstadoEvento>(["activo", "cancelado", "finalizado"]);
const ESTADOS_BOLETA = new Set<EstadoBoleta>(["disponible", "reservada", "vendida", "usada"]);

interface CompraSimulada {
  id: string;
  eventoId: string;
  compradorId: string;
  estado: "pendiente" | "confirmada";
  boletasCodigos: string[];
  total: number;
  venceEn: string;
  referenciaPago: string | null;
}

interface SimulationState {
  version: 1;
  eventos: Evento[];
  boletas: Boleta[];
  compras: CompraSimulada[];
  accesos: Acceso[];
  reventas: Reventa[];
}

let memoryState: SimulationState | null = null;
const qrCache = new Map<string, { imagenBase64: string; dataUrl: string }>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors to keep simulator resilient.
    }
  }
}

export function subscribeSimulationChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function createUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// Pure TypeScript SHA-256 for deterministic offline QR signatures in browser and Node.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Hex(message: string): string {
  const bytes = new TextEncoder().encode(message);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

export function signTicketCode(codigo: string): string {
  const firma = sha256Hex(`${DEMO_SIGNING_SALT}:${codigo}`);
  return `${codigo}.${firma}`;
}

function parseAndVerifyQr(codigoQr: string): { codigo: string; valid: boolean } | null {
  const trimmed = codigoQr.trim();
  const dot = trimmed.indexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1 || trimmed.indexOf(".", dot + 1) !== -1) {
    return null;
  }
  const codigo = trimmed.slice(0, dot);
  const firma = trimmed.slice(dot + 1);
  if (!UUID_REGEX.test(codigo)) {
    return null;
  }
  const expected = sha256Hex(`${DEMO_SIGNING_SALT}:${codigo}`);
  return { codigo, valid: firma === expected };
}

function bogotaDayString(date: Date): string {
  return date.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

function isoDateInBogota(daysOffset: number, hourBogota: number, minute = 0): string {
  const now = new Date();
  const shifted = new Date(now.getTime() + daysOffset * 24 * 60 * 60 * 1000);
  const [year, month, day] = bogotaDayString(shifted).split("-");
  const hh = String(hourBogota).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return new Date(`${year}-${month}-${day}T${hh}:${mm}:00-05:00`).toISOString();
}

function formatPrice(value: number | string): string {
  const num = typeof value === "number" ? value : Number(value);
  return num.toFixed(2);
}

function deterministicUuid(seedNumber: number): string {
  const hex = seedNumber.toString(16).padStart(12, "0");
  return `a1b2c3d4-0000-4000-8000-${hex}`;
}

function buildSeedState(): SimulationState {
  const now = new Date();
  const minusMinutes = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();

  const eventos: Evento[] = [
    {
      id: "evt-hoy-filarmonica",
      nombre: "Filarmónica Nocturna en Vivo",
      recinto: "Teatro Mayor Julio Mario Santo Domingo",
      fecha_hora: isoDateInBogota(0, 20, 0),
      aforo: 18,
      precio_base: "85000.00",
      estado: "activo",
    },
    {
      id: "evt-hoy-jazz",
      nombre: "Sesión de Jazz al Parque",
      recinto: "Auditorio León de Greiff",
      fecha_hora: isoDateInBogota(0, 19, 30),
      aforo: 12,
      precio_base: "65000.00",
      estado: "activo",
    },
    {
      id: "evt-futuro-cordillera",
      nombre: "Festival Cordillera Andina",
      recinto: "Parque Simón Bolívar",
      fecha_hora: isoDateInBogota(14, 16, 0),
      aforo: 24,
      precio_base: "120000.00",
      estado: "activo",
    },
    {
      id: "evt-futuro-teatro",
      nombre: "Temporada de Teatro Contemporáneo",
      recinto: "Teatro Colón de Bogotá",
      fecha_hora: isoDateInBogota(30, 19, 0),
      aforo: 16,
      precio_base: "75000.00",
      estado: "activo",
    },
    {
      id: "evt-pasado-gala",
      nombre: "Gala Sinfónica de Apertura",
      recinto: "Movistar Arena",
      fecha_hora: isoDateInBogota(-12, 20, 0),
      aforo: 10,
      precio_base: "90000.00",
      estado: "finalizado",
    },
  ];

  const boletas: Boleta[] = [];
  let seq = 1;

  for (const evento of eventos) {
    for (let i = 0; i < evento.aforo; i += 1) {
      boletas.push({
        codigo: deterministicUuid(seq),
        evento_id: evento.id,
        estado: "disponible",
        propietario_id: null,
        precio_pagado: null,
        reservada_hasta: null,
      });
      seq += 1;
    }
  }

  // Assign realistic sold tickets for today's events and future event
  const filarmonicaTickets = boletas.filter((b) => b.evento_id === "evt-hoy-filarmonica");
  filarmonicaTickets[0].estado = "vendida";
  filarmonicaTickets[0].propietario_id = "comprador-camila";
  filarmonicaTickets[0].precio_pagado = "85000.00";

  filarmonicaTickets[1].estado = "vendida";
  filarmonicaTickets[1].propietario_id = "comprador-mateo";
  filarmonicaTickets[1].precio_pagado = "85000.00";

  filarmonicaTickets[2].estado = "vendida";
  filarmonicaTickets[2].propietario_id = "vendedor-frecuente";
  filarmonicaTickets[2].precio_pagado = "85000.00";

  const jazzTickets = boletas.filter((b) => b.evento_id === "evt-hoy-jazz");
  // Ticket already entered at Puerta Norte
  jazzTickets[0].estado = "usada";
  jazzTickets[0].propietario_id = "comprador-laura";
  jazzTickets[0].precio_pagado = "65000.00";

  // Ticket blocked by suspicious resale
  jazzTickets[1].estado = "vendida";
  jazzTickets[1].propietario_id = "vendedor-sospechoso";
  jazzTickets[1].precio_pagado = "65000.00";

  // Ticket transferred legitimately once
  jazzTickets[2].estado = "vendida";
  jazzTickets[2].propietario_id = "comprador-andres";
  jazzTickets[2].precio_pagado = "70000.00";

  const cordilleraTickets = boletas.filter((b) => b.evento_id === "evt-futuro-cordillera");
  cordilleraTickets[0].estado = "vendida";
  cordilleraTickets[0].propietario_id = "comprador-sofia";
  cordilleraTickets[0].precio_pagado = "120000.00";

  cordilleraTickets[1].estado = "vendida";
  cordilleraTickets[1].propietario_id = "comprador-diego";
  cordilleraTickets[1].precio_pagado = "125000.00";

  const accesos: Acceso[] = [
    {
      id: "acc-seed-001",
      boletaCodigo: jazzTickets[0].codigo,
      eventoId: "evt-hoy-jazz",
      puerta: "Norte-1",
      resultado: "aceptado",
      motivo: null,
      registradoEn: minusMinutes(42),
    },
    {
      id: "acc-seed-002",
      boletaCodigo: jazzTickets[0].codigo,
      eventoId: "evt-hoy-jazz",
      puerta: "Sur-2",
      resultado: "rechazado",
      motivo: "boleta_ya_usada",
      registradoEn: minusMinutes(28),
    },
    {
      id: "acc-seed-003",
      boletaCodigo: jazzTickets[1].codigo,
      eventoId: "evt-hoy-jazz",
      puerta: "Norte-1",
      resultado: "rechazado",
      motivo: "boleta_bloqueada",
      registradoEn: minusMinutes(15),
    },
    {
      id: "acc-seed-004",
      boletaCodigo: "desconocido",
      eventoId: "evt-hoy-filarmonica",
      puerta: "Principal",
      resultado: "rechazado",
      motivo: "qr_invalido",
      registradoEn: minusMinutes(7),
    },
  ];

  const reventas: Reventa[] = [
    {
      id: "rev-seed-001",
      boletaCodigo: jazzTickets[2].codigo,
      vendedorId: "comprador-paula",
      compradorId: "comprador-andres",
      precio: 70000,
      estado: "completada",
      marcaSospechosa: false,
      registradaEn: minusMinutes(180),
    },
    {
      id: "rev-seed-002",
      boletaCodigo: jazzTickets[1].codigo,
      vendedorId: "vendedor-sospechoso",
      compradorId: "vendedor-sospechoso",
      precio: 71000,
      estado: "bloqueada",
      marcaSospechosa: true,
      registradaEn: minusMinutes(95),
    },
    {
      id: "rev-seed-003",
      boletaCodigo: cordilleraTickets[0].codigo,
      vendedorId: "vendedor-frecuente",
      compradorId: "comprador-sofia",
      precio: 120000,
      estado: "completada",
      marcaSospechosa: false,
      registradaEn: minusMinutes(120),
    },
    {
      id: "rev-seed-004",
      boletaCodigo: cordilleraTickets[1].codigo,
      vendedorId: "vendedor-frecuente",
      compradorId: "comprador-diego",
      precio: 125000,
      estado: "completada",
      marcaSospechosa: false,
      registradaEn: minusMinutes(60),
    },
  ];

  return {
    version: 1,
    eventos,
    boletas,
    compras: [],
    accesos,
    reventas,
  };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage === "undefined") {
      return null;
    }
    const probeKey = "__pase_seguro_probe__";
    globalThis.localStorage.setItem(probeKey, "1");
    globalThis.localStorage.removeItem(probeKey);
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function loadState(): SimulationState {
  const storage = getSafeStorage();
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SimulationState;
        if (
          parsed &&
          parsed.version === 1 &&
          Array.isArray(parsed.eventos) &&
          Array.isArray(parsed.boletas) &&
          Array.isArray(parsed.compras) &&
          Array.isArray(parsed.accesos) &&
          Array.isArray(parsed.reventas)
        ) {
          memoryState = parsed;
          return parsed;
        }
      }
    } catch {
      // Fall through to re-seed cleanly if storage data is corrupted.
    }
  }

  if (!memoryState) {
    memoryState = buildSeedState();
    saveState(memoryState);
  }
  return memoryState;
}

function saveState(state: SimulationState): void {
  memoryState = state;
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Storage quota or restricted mode: keep working in memoryState.
    }
  }
}

export function resetSimulationState(): void {
  qrCache.clear();
  const seeded = buildSeedState();
  saveState(seeded);
  notifyListeners();
}

function releaseExpiredReservations(state: SimulationState, now: Date): boolean {
  let changed = false;
  for (const boleta of state.boletas) {
    if (
      boleta.estado === "reservada" &&
      boleta.reservada_hasta &&
      new Date(boleta.reservada_hasta).getTime() <= now.getTime()
    ) {
      boleta.estado = "disponible";
      boleta.propietario_id = null;
      boleta.precio_pagado = null;
      boleta.reservada_hasta = null;
      changed = true;
    }
  }
  return changed;
}

function computeEstadoAcceso(state: SimulationState, boletaCodigo: string): EstadoAccesoBoleta {
  const ingreso = state.accesos.some(
    (a) => a.boletaCodigo === boletaCodigo && a.resultado === "aceptado",
  );
  const transferencias = state.reventas.filter(
    (r) => r.boletaCodigo === boletaCodigo && r.estado === "completada",
  ).length;
  const bloqueada = state.reventas.some(
    (r) => r.boletaCodigo === boletaCodigo && r.marcaSospechosa,
  );
  return {
    boletaCodigo,
    ingreso,
    transferencias,
    bloqueada,
  };
}

function parseIntParam(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === null || value === "") return fallback;
  if (!/^-?\d+$/.test(value)) {
    throw new ApiError(400, "solicitud_invalida", `El parámetro ${name} debe ser un entero.`, {
      parametro: name,
    });
  }
  const parsed = Number.parseInt(value, 10);
  if (parsed < min || parsed > max) {
    throw new ApiError(
      400,
      "solicitud_invalida",
      `El parámetro ${name} debe estar entre ${min} y ${max}.`,
      { parametro: name, min, max },
    );
  }
  return parsed;
}

function assertAllowedQueryParams(
  params: URLSearchParams,
  allowed: ReadonlySet<string>,
): void {
  const seen = new Set<string>();
  for (const [key] of params.entries()) {
    if (!allowed.has(key)) {
      throw new ApiError(400, "solicitud_invalida", `Parámetro de consulta no permitido: ${key}`, {
        parametro: key,
      });
    }
    if (seen.has(key)) {
      throw new ApiError(400, "solicitud_invalida", `Parámetro repetido: ${key}`, {
        parametro: key,
      });
    }
    seen.add(key);
  }
}

function asObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "solicitud_invalida", "El cuerpo de la petición debe ser un objeto JSON.");
  }
  return body as Record<string, unknown>;
}

async function generateOfflineQr(codigo: string, tamano: number): Promise<QrBoletaResponse> {
  const codigoQr = signTicketCode(codigo);
  const cacheKey = `${codigoQr}:${tamano}`;
  const cached = qrCache.get(cacheKey);
  if (cached) {
    return {
      boletaCodigo: codigo,
      codigoQr,
      formato: "image/png",
      imagenBase64: cached.imagenBase64,
      dataUrl: cached.dataUrl,
      origenCache: true,
      degradado: false,
    };
  }

  const dataUrl = await QRCode.toDataURL(codigoQr, {
    type: "image/png",
    width: tamano,
    margin: 2,
    errorCorrectionLevel: "M",
  });
  const prefix = "data:image/png;base64,";
  const imagenBase64 = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl;

  qrCache.set(cacheKey, { imagenBase64, dataUrl });

  return {
    boletaCodigo: codigo,
    codigoQr,
    formato: "image/png",
    imagenBase64,
    dataUrl,
    origenCache: false,
    degradado: false,
  };
}

export async function simulateApiRequest<T>(
  rawPath: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const normalized = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const parsedUrl = new URL(normalized, "http://pase-seguro.local");
  const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";
  const search = parsedUrl.searchParams;

  const state = loadState();
  const now = new Date();
  if (releaseExpiredReservations(state, now)) {
    saveState(state);
  }

  // --- EVENTOS ---
  if (pathname === "/eventos" && method === "GET") {
    const estado = search.get("estado");
    const desde = search.get("desde");
    const hasta = search.get("hasta");
    const limit = parseIntParam(search.get("limit"), 20, 1, 100, "limit");
    const offset = parseIntParam(search.get("offset"), 0, 0, 100_000, "offset");

    if (estado && !ESTADOS_EVENTO.has(estado as EstadoEvento)) {
      throw new ApiError(422, "solicitud_invalida", "Estado de evento no válido.", { estado });
    }

    const desdeMs = desde ? Date.parse(desde) : null;
    const hastaMs = hasta ? Date.parse(hasta) : null;
    if ((desde && Number.isNaN(desdeMs)) || (hasta && Number.isNaN(hastaMs))) {
      throw new ApiError(422, "solicitud_invalida", "Formato de fecha inválido en filtro desde/hasta.");
    }

    const filtered = state.eventos
      .filter((e) => {
        if (estado && e.estado !== estado) return false;
        const ts = Date.parse(e.fecha_hora);
        if (desdeMs !== null && ts < desdeMs) return false;
        if (hastaMs !== null && ts > hastaMs) return false;
        return true;
      })
      .sort((a, b) => Date.parse(a.fecha_hora) - Date.parse(b.fecha_hora));

    const result: PaginaEventos = {
      items: filtered.slice(offset, offset + limit).map((e) => ({ ...e })),
      total: filtered.length,
      limit,
      offset,
    };
    return result as T;
  }

  if (pathname === "/eventos" && method === "POST") {
    const body = asObject(init?.body) as Partial<CrearEventoInput>;
    const id = typeof body.id === "string" ? body.id.trim() : "";
    const nombre = typeof body.nombre === "string" ? body.nombre.trim() : "";
    const recinto = typeof body.recinto === "string" ? body.recinto.trim() : "";
    const fechaHora = typeof body.fecha_hora === "string" ? body.fecha_hora.trim() : "";
    const aforo = typeof body.aforo === "number" ? body.aforo : Number(body.aforo);
    const precioBase = typeof body.precio_base === "number" ? body.precio_base : Number(body.precio_base);

    if (!id || !nombre || !recinto || !fechaHora || Number.isNaN(Date.parse(fechaHora))) {
      throw new ApiError(422, "solicitud_invalida", "Todos los campos del evento son obligatorios y deben tener formato válido.");
    }
    if (!Number.isInteger(aforo) || aforo <= 0 || aforo > 2000) {
      throw new ApiError(422, "solicitud_invalida", "El aforo debe ser un entero positivo (máximo 2000 en simulación).");
    }
    if (!Number.isFinite(precioBase) || precioBase <= 0) {
      throw new ApiError(422, "solicitud_invalida", "El precio base debe ser mayor a 0.");
    }
    if (state.eventos.some((e) => e.id === id)) {
      throw new ApiError(409, "evento_duplicado", `Ya existe un evento con el id ${id}.`, { id });
    }

    const nuevo: Evento = {
      id,
      nombre,
      recinto,
      fecha_hora: new Date(fechaHora).toISOString(),
      aforo,
      precio_base: formatPrice(precioBase),
      estado: "activo",
    };
    state.eventos.push(nuevo);
    for (let i = 0; i < aforo; i += 1) {
      state.boletas.push({
        codigo: createUuid(),
        evento_id: id,
        estado: "disponible",
        propietario_id: null,
        precio_pagado: null,
        reservada_hasta: null,
      });
    }
    saveState(state);
    notifyListeners();
    return { ...nuevo } as T;
  }

  const eventoMatch = pathname.match(/^\/eventos\/([^/]+)$/);
  if (eventoMatch) {
    const idEvento = decodeURIComponent(eventoMatch[1]);
    const idx = state.eventos.findIndex((e) => e.id === idEvento);

    if (method === "GET") {
      if (idx === -1) {
        throw new ApiError(404, "evento_inexistente", "El evento solicitado no existe.", { idEvento });
      }
      const evento = state.eventos[idx];
      const boletasDisponibles = state.boletas.filter(
        (b) => b.evento_id === idEvento && b.estado === "disponible",
      ).length;
      const detalle: DetalleEvento = {
        ...evento,
        boletas_disponibles: boletasDisponibles,
      };
      return detalle as T;
    }

    if (method === "PUT") {
      if (idx === -1) {
        throw new ApiError(404, "evento_inexistente", "El evento solicitado no existe.", { idEvento });
      }
      const body = asObject(init?.body) as ActualizarEventoInput;
      const evento = state.eventos[idx];

      if (body.nombre !== undefined && body.nombre !== null) {
        const nombre = body.nombre.trim();
        if (!nombre) throw new ApiError(422, "solicitud_invalida", "El nombre no puede estar vacío.");
        evento.nombre = nombre;
      }
      if (body.recinto !== undefined && body.recinto !== null) {
        const recinto = body.recinto.trim();
        if (!recinto) throw new ApiError(422, "solicitud_invalida", "El recinto no puede estar vacío.");
        evento.recinto = recinto;
      }
      if (body.fecha_hora !== undefined && body.fecha_hora !== null) {
        if (Number.isNaN(Date.parse(body.fecha_hora))) {
          throw new ApiError(422, "solicitud_invalida", "La fecha y hora del evento no es válida.");
        }
        evento.fecha_hora = new Date(body.fecha_hora).toISOString();
      }
      if (body.precio_base !== undefined && body.precio_base !== null) {
        const precio = typeof body.precio_base === "number" ? body.precio_base : Number(body.precio_base);
        if (!Number.isFinite(precio) || precio <= 0) {
          throw new ApiError(422, "solicitud_invalida", "El precio base debe ser mayor a 0.");
        }
        evento.precio_base = formatPrice(precio);
      }
      if (body.estado !== undefined && body.estado !== null) {
        if (!ESTADOS_EVENTO.has(body.estado)) {
          throw new ApiError(422, "solicitud_invalida", "Estado de evento no válido.");
        }
        evento.estado = body.estado;
      }

      saveState(state);
      notifyListeners();
      return { ...evento } as T;
    }

    if (method === "DELETE") {
      if (idx === -1) {
        throw new ApiError(404, "evento_inexistente", "El evento solicitado no existe.", { idEvento });
      }
      const tieneVendidas = state.boletas.some(
        (b) => b.evento_id === idEvento && (b.estado === "vendida" || b.estado === "usada"),
      );
      if (tieneVendidas) {
        throw new ApiError(
          409,
          "evento_con_boletas_vendidas",
          "No se puede cancelar un evento con boletas vendidas.",
          { idEvento },
        );
      }
      state.eventos[idx].estado = "cancelado";
      saveState(state);
      notifyListeners();
      return undefined as T;
    }
  }

  // --- BOLETAS ---
  if (pathname === "/boletas" && method === "GET") {
    const eventoId = search.get("eventoId");
    const estado = search.get("estado");
    const propietarioId = search.get("propietarioId");
    const limit = parseIntParam(search.get("limit"), 20, 1, 100, "limit");
    const offset = parseIntParam(search.get("offset"), 0, 0, 100_000, "offset");

    if (estado && !ESTADOS_BOLETA.has(estado as EstadoBoleta)) {
      throw new ApiError(422, "solicitud_invalida", "Estado de boleta no válido.", { estado });
    }

    const filtered = state.boletas.filter((b) => {
      if (eventoId && b.evento_id !== eventoId) return false;
      if (estado && b.estado !== estado) return false;
      if (propietarioId && b.propietario_id !== propietarioId) return false;
      return true;
    });

    const result: PaginaBoletas = {
      items: filtered.slice(offset, offset + limit).map((b) => ({ ...b })),
      total: filtered.length,
      limit,
      offset,
    };
    return result as T;
  }

  const estadoAccesoMatch = pathname.match(/^\/boletas\/([^/]+)\/estado-acceso$/);
  if (estadoAccesoMatch && method === "GET") {
    const codigo = decodeURIComponent(estadoAccesoMatch[1]);
    if (!UUID_REGEX.test(codigo)) {
      throw new ApiError(400, "solicitud_invalida", "El código de la boleta debe ser un UUID válido.", {
        codigo,
      });
    }
    return computeEstadoAcceso(state, codigo) as T;
  }

  const qrMatch = pathname.match(/^\/boletas\/([^/]+)\/qr$/);
  if (qrMatch && method === "GET") {
    const codigo = decodeURIComponent(qrMatch[1]);
    if (!UUID_REGEX.test(codigo)) {
      throw new ApiError(400, "solicitud_invalida", "El código de la boleta debe ser un UUID válido.", {
        codigo,
      });
    }
    const tamano = parseIntParam(search.get("tamano"), 300, 100, 1000, "tamano");
    const formato = search.get("formato") ?? "json";
    if (formato !== "json" && formato !== "png") {
      throw new ApiError(400, "solicitud_invalida", "El parámetro formato debe ser json o png.", {
        formato,
      });
    }

    const boleta = state.boletas.find((b) => b.codigo === codigo);
    if (!boleta) {
      throw new ApiError(404, "boleta_inexistente", "La boleta no existe.", { codigo });
    }
    const estadoAcceso = computeEstadoAcceso(state, codigo);
    if (boleta.estado === "usada" || estadoAcceso.ingreso) {
      throw new ApiError(409, "boleta_ya_usada", "La boleta ya registró un ingreso aceptado.", {
        codigo,
      });
    }
    if (boleta.estado !== "vendida") {
      throw new ApiError(409, "boleta_no_vendida", "La boleta no está en estado vendida.", {
        codigo,
        estado: boleta.estado,
      });
    }
    if (estadoAcceso.bloqueada) {
      throw new ApiError(403, "boleta_bloqueada", "La boleta está bloqueada por reventa sospechosa.", {
        codigo,
      });
    }

    const qr = await generateOfflineQr(codigo, tamano);
    return qr as T;
  }

  const propMatch = pathname.match(/^\/boletas\/([^/]+)\/propietario$/);
  if (propMatch && method === "PATCH") {
    const codigo = decodeURIComponent(propMatch[1]);
    if (!UUID_REGEX.test(codigo)) {
      throw new ApiError(422, "solicitud_invalida", "El código de la boleta debe ser un UUID válido.");
    }
    const boleta = state.boletas.find((b) => b.codigo === codigo);
    if (!boleta) {
      throw new ApiError(404, "boleta_inexistente", "La boleta no existe.", { codigo });
    }
    const body = asObject(init?.body) as Partial<ActualizarPropietarioInput>;
    const propietarioId = typeof body.propietario_id === "string" ? body.propietario_id.trim() : "";
    const precio = typeof body.precio_pagado === "number" ? body.precio_pagado : Number(body.precio_pagado);
    if (!propietarioId || !Number.isFinite(precio) || precio <= 0) {
      throw new ApiError(422, "solicitud_invalida", "propietario_id y precio_pagado válidos son obligatorios.");
    }
    boleta.propietario_id = propietarioId;
    boleta.precio_pagado = formatPrice(precio);
    saveState(state);
    notifyListeners();
    return { ...boleta } as T;
  }

  const boletaMatch = pathname.match(/^\/boletas\/([^/]+)$/);
  if (boletaMatch && method === "GET") {
    const codigo = decodeURIComponent(boletaMatch[1]);
    if (!UUID_REGEX.test(codigo)) {
      throw new ApiError(422, "solicitud_invalida", "El código de la boleta debe ser un UUID válido.");
    }
    const boleta = state.boletas.find((b) => b.codigo === codigo);
    if (!boleta) {
      throw new ApiError(404, "boleta_inexistente", "La boleta no existe.", { codigo });
    }
    return { ...boleta } as T;
  }

  // --- COMPRAS ---
  if (pathname === "/compras/reservar" && method === "POST") {
    const body = asObject(init?.body) as Partial<SolicitudReserva>;
    const eventoId = typeof body.eventoId === "string" ? body.eventoId.trim() : "";
    const compradorId = typeof body.compradorId === "string" ? body.compradorId.trim() : "";
    const cantidad = typeof body.cantidad === "number" ? body.cantidad : Number(body.cantidad);

    if (!eventoId || !compradorId || !Number.isInteger(cantidad) || cantidad <= 0) {
      throw new ApiError(400, "solicitud_invalida", "eventoId, compradorId y cantidad positiva son obligatorios.");
    }

    const evento = state.eventos.find((e) => e.id === eventoId);
    if (!evento) {
      throw new ApiError(404, "evento_inexistente", "El evento solicitado no existe.", { eventoId });
    }
    if (evento.estado !== "activo") {
      throw new ApiError(409, "evento_no_disponible", "El evento no está disponible para venta.", {
        eventoId,
        estado: evento.estado,
      });
    }

    const existentesComprador = state.boletas.filter(
      (b) =>
        b.evento_id === eventoId &&
        b.propietario_id === compradorId &&
        (b.estado === "reservada" || b.estado === "vendida" || b.estado === "usada"),
    ).length;

    if (cantidad > MAX_BOLETAS_POR_COMPRA || existentesComprador + cantidad > MAX_BOLETAS_POR_COMPRA) {
      throw new ApiError(
        409,
        "limite_excedido",
        `Máximo ${MAX_BOLETAS_POR_COMPRA} boletas por comprador en un mismo evento.`,
        { maximo: MAX_BOLETAS_POR_COMPRA, actuales: existentesComprador, solicitadas: cantidad },
      );
    }

    const disponibles = state.boletas.filter(
      (b) => b.evento_id === eventoId && b.estado === "disponible",
    );
    if (disponibles.length < cantidad) {
      throw new ApiError(409, "sin_boletas", "No hay suficientes boletas disponibles para este evento.", {
        disponibles: disponibles.length,
        solicitadas: cantidad,
      });
    }

    const venceEn = new Date(now.getTime() + MINUTOS_BLOQUEO_RESERVA * 60_000).toISOString();
    const seleccionadas = disponibles.slice(0, cantidad);
    for (const boleta of seleccionadas) {
      boleta.estado = "reservada";
      boleta.propietario_id = compradorId;
      boleta.reservada_hasta = venceEn;
    }

    const total = Number(evento.precio_base) * cantidad;
    const compra: CompraSimulada = {
      id: createUuid(),
      eventoId,
      compradorId,
      estado: "pendiente",
      boletasCodigos: seleccionadas.map((b) => b.codigo),
      total,
      venceEn,
      referenciaPago: null,
    };
    state.compras.push(compra);
    saveState(state);
    notifyListeners();

    const response: RespuestaReserva = {
      id: compra.id,
      eventoId: compra.eventoId,
      compradorId: compra.compradorId,
      estado: "pendiente",
      boletas: seleccionadas.map((b) => ({ codigo: b.codigo, estado: "reservada" })),
      total,
      venceEn,
      ticketmaster: null,
    };
    return response as T;
  }

  const confirmarMatch = pathname.match(/^\/compras\/([^/]+)\/confirmar$/);
  if (confirmarMatch && method === "POST") {
    const compraId = decodeURIComponent(confirmarMatch[1]);
    const body = asObject(init?.body) as Partial<SolicitudConfirmacion>;
    const referenciaPago = typeof body.referenciaPago === "string" ? body.referenciaPago.trim() : "";

    if (!referenciaPago) {
      throw new ApiError(400, "solicitud_invalida", "referenciaPago es obligatoria.");
    }

    const compra = state.compras.find((c) => c.id === compraId);
    if (!compra) {
      throw new ApiError(404, "compra_inexistente", "La compra indicada no existe.", { id: compraId });
    }

    // Idempotent confirmation
    if (compra.estado === "confirmada") {
      const response: RespuestaConfirmacion = {
        id: compra.id,
        eventoId: compra.eventoId,
        compradorId: compra.compradorId,
        estado: "confirmada",
        referenciaPago: compra.referenciaPago ?? referenciaPago,
        boletas: compra.boletasCodigos.map((codigo) => ({
          codigo,
          codigoQr: signTicketCode(codigo),
          estado: "vendida",
        })),
        total: compra.total,
      };
      return response as T;
    }

    if (Date.parse(compra.venceEn) <= now.getTime()) {
      for (const codigo of compra.boletasCodigos) {
        const b = state.boletas.find((item) => item.codigo === codigo);
        if (b && b.estado === "reservada") {
          b.estado = "disponible";
          b.propietario_id = null;
          b.reservada_hasta = null;
        }
      }
      saveState(state);
      notifyListeners();
      throw new ApiError(409, "reserva_vencida", "La reserva expiró antes de confirmar el pago.", {
        id: compra.id,
        venceEn: compra.venceEn,
      });
    }

    const evento = state.eventos.find((e) => e.id === compra.eventoId);
    const precioUnitario = evento ? evento.precio_base : formatPrice(compra.total / compra.boletasCodigos.length);

    for (const codigo of compra.boletasCodigos) {
      const boleta = state.boletas.find((b) => b.codigo === codigo);
      if (boleta) {
        boleta.estado = "vendida";
        boleta.propietario_id = compra.compradorId;
        boleta.precio_pagado = precioUnitario;
        boleta.reservada_hasta = null;
      }
    }

    compra.estado = "confirmada";
    compra.referenciaPago = referenciaPago;
    saveState(state);
    notifyListeners();

    const response: RespuestaConfirmacion = {
      id: compra.id,
      eventoId: compra.eventoId,
      compradorId: compra.compradorId,
      estado: "confirmada",
      referenciaPago,
      boletas: compra.boletasCodigos.map((codigo) => ({
        codigo,
        codigoQr: signTicketCode(codigo),
        estado: "vendida",
      })),
      total: compra.total,
    };
    return response as T;
  }

  // --- ACCESOS ---
  if (pathname === "/accesos" && method === "GET") {
    assertAllowedQueryParams(
      search,
      new Set(["eventoId", "boletaCodigo", "resultado", "pagina", "tamano"]),
    );

    const eventoId = search.get("eventoId");
    const boletaCodigo = search.get("boletaCodigo");
    const resultado = search.get("resultado");
    const pagina = parseIntParam(search.get("pagina"), 1, 1, 100_000, "pagina");
    const tamano = parseIntParam(search.get("tamano"), 20, 1, 100, "tamano");

    if (resultado && resultado !== "aceptado" && resultado !== "rechazado") {
      throw new ApiError(400, "solicitud_invalida", "El filtro resultado debe ser aceptado o rechazado.", {
        resultado,
      });
    }

    const filtered = state.accesos
      .filter((a) => {
        if (eventoId && a.eventoId !== eventoId) return false;
        if (boletaCodigo && a.boletaCodigo !== boletaCodigo) return false;
        if (resultado && a.resultado !== resultado) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.registradoEn) - Date.parse(a.registradoEn));

    const start = (pagina - 1) * tamano;
    const response: PaginaAccesos = {
      items: filtered.slice(start, start + tamano).map((a) => ({ ...a })),
      total: filtered.length,
      pagina,
      tamano,
    };
    return response as T;
  }

  if (pathname === "/accesos" && method === "POST") {
    const body = asObject(init?.body) as Partial<NuevoAccesoInput>;
    const boletaCodigo = typeof body.boletaCodigo === "string" ? body.boletaCodigo.trim() : "";
    const eventoId = typeof body.eventoId === "string" ? body.eventoId.trim() : "";
    const puerta = typeof body.puerta === "string" ? body.puerta.trim() : "";
    const resultado = body.resultado;
    const motivo = typeof body.motivo === "string" ? body.motivo.trim() : null;

    if (!boletaCodigo || !eventoId || !puerta || (resultado !== "aceptado" && resultado !== "rechazado")) {
      throw new ApiError(400, "solicitud_invalida", "boletaCodigo, eventoId, puerta y resultado son obligatorios.");
    }
    if (resultado === "rechazado" && !motivo) {
      throw new ApiError(400, "solicitud_invalida", "El motivo es obligatorio cuando resultado es rechazado.");
    }
    if (
      resultado === "aceptado" &&
      state.accesos.some((a) => a.boletaCodigo === boletaCodigo && a.resultado === "aceptado")
    ) {
      throw new ApiError(409, "acceso_duplicado", "La boleta ya tiene un acceso aceptado.", {
        boletaCodigo,
      });
    }

    const acceso: Acceso = {
      id: createUuid(),
      boletaCodigo,
      eventoId,
      puerta,
      resultado,
      motivo: resultado === "aceptado" ? null : motivo,
      registradoEn: now.toISOString(),
    };
    state.accesos.unshift(acceso);
    saveState(state);
    notifyListeners();
    return { ...acceso } as T;
  }

  if (pathname === "/accesos/validar" && method === "POST") {
    const body = asObject(init?.body) as Partial<ValidarIngresoRequest>;
    const codigoQr = typeof body.codigoQr === "string" ? body.codigoQr.trim() : "";
    const puerta = typeof body.puerta === "string" ? body.puerta.trim() : "";
    const eventoId = typeof body.eventoId === "string" ? body.eventoId.trim() : "";

    if (!codigoQr || !puerta || !eventoId) {
      throw new ApiError(400, "solicitud_invalida", "codigoQr, puerta y eventoId son obligatorios.");
    }

    const recordRejection = (
      boletaCodigo: string,
      status: number,
      codigo: string,
      mensaje: string,
      detalle: Record<string, unknown> = {},
    ): never => {
      state.accesos.unshift({
        id: createUuid(),
        boletaCodigo,
        eventoId,
        puerta,
        resultado: "rechazado",
        motivo: codigo,
        registradoEn: now.toISOString(),
      });
      saveState(state);
      notifyListeners();
      throw new ApiError(status, codigo, mensaje, detalle);
    };

    const parsedQr = parseAndVerifyQr(codigoQr);
    if (!parsedQr || !parsedQr.valid) {
      recordRejection(
        parsedQr?.codigo ?? "desconocido",
        400,
        "qr_invalido",
        "El código QR no es válido o su firma fue alterada.",
      );
    }
    const { codigo } = parsedQr!;

    const boleta = state.boletas.find((b) => b.codigo === codigo);
    if (!boleta) {
      recordRejection(codigo, 404, "boleta_inexistente", "La boleta no existe.");
    }
    if (boleta!.estado !== "vendida" && boleta!.estado !== "usada") {
      recordRejection(codigo, 409, "boleta_no_vendida", "La boleta no está vendida.");
    }
    if (boleta!.evento_id !== eventoId) {
      recordRejection(codigo, 409, "boleta_otro_evento", "La boleta pertenece a otro evento.", {
        eventoBoleta: boleta!.evento_id,
        eventoSolicitado: eventoId,
      });
    }

    const evento = state.eventos.find((e) => e.id === boleta!.evento_id);
    if (!evento || evento.estado !== "activo") {
      recordRejection(codigo, 409, "evento_no_disponible", "El evento no está activo.");
    }
    if (bogotaDayString(new Date(evento!.fecha_hora)) !== bogotaDayString(now)) {
      recordRejection(codigo, 409, "fuera_de_fecha", "El evento no está programado para hoy.", {
        fechaEvento: evento!.fecha_hora,
      });
    }

    const estadoAcceso = computeEstadoAcceso(state, codigo);
    if (boleta!.estado === "usada" || estadoAcceso.ingreso) {
      const primero = state.accesos.find(
        (a) => a.boletaCodigo === codigo && a.resultado === "aceptado",
      );
      recordRejection(codigo, 409, "boleta_ya_usada", "La boleta ya fue usada.", {
        primerIngreso: primero
          ? { puerta: primero.puerta, registradoEn: primero.registradoEn }
          : undefined,
      });
    }
    if (estadoAcceso.bloqueada) {
      recordRejection(codigo, 403, "boleta_bloqueada", "La boleta está bloqueada por actividad sospechosa.");
    }

    boleta!.estado = "usada";
    const acceso: Acceso = {
      id: createUuid(),
      boletaCodigo: codigo,
      eventoId,
      puerta,
      resultado: "aceptado",
      motivo: null,
      registradoEn: now.toISOString(),
    };
    state.accesos.unshift(acceso);
    saveState(state);
    notifyListeners();

    const response: ValidarIngresoResponse = {
      resultado: "aceptado",
      accesoId: acceso.id,
      boletaCodigo: codigo,
      eventoId,
      puerta,
      registradoEn: acceso.registradoEn,
    };
    return response as T;
  }

  // --- REVENTAS ---
  if (pathname === "/reventas" && method === "GET") {
    assertAllowedQueryParams(search, new Set(["vendedorId", "boletaCodigo", "marcaSospechosa"]));

    const vendedorId = search.get("vendedorId");
    const boletaCodigo = search.get("boletaCodigo");
    const marcaRaw = search.get("marcaSospechosa");

    let marcaFilter: boolean | null = null;
    if (marcaRaw !== null) {
      if (marcaRaw !== "true" && marcaRaw !== "false") {
        throw new ApiError(
          400,
          "solicitud_invalida",
          "marcaSospechosa acepta únicamente true o false en minúsculas.",
          { marcaSospechosa: marcaRaw },
        );
      }
      marcaFilter = marcaRaw === "true";
    }

    const result = state.reventas
      .filter((r) => {
        if (vendedorId && r.vendedorId !== vendedorId) return false;
        if (boletaCodigo && r.boletaCodigo !== boletaCodigo) return false;
        if (marcaFilter !== null && r.marcaSospechosa !== marcaFilter) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.registradaEn) - Date.parse(a.registradaEn))
      .map((r) => ({ ...r }));

    return result as T;
  }

  if (pathname === "/reventas/transferir" && method === "POST") {
    const body = asObject(init?.body) as Partial<NuevaTransferenciaRequest>;
    const boletaCodigo = typeof body.boletaCodigo === "string" ? body.boletaCodigo.trim() : "";
    const vendedorId = typeof body.vendedorId === "string" ? body.vendedorId.trim() : "";
    const compradorId = typeof body.compradorId === "string" ? body.compradorId.trim() : "";
    const precio = typeof body.precio === "number" ? body.precio : Number(body.precio);

    if (!boletaCodigo || !vendedorId || !compradorId || !Number.isFinite(precio) || precio <= 0) {
      throw new ApiError(
        400,
        "solicitud_invalida",
        "boletaCodigo, vendedorId, compradorId y precio positivo son obligatorios.",
      );
    }

    const boleta = state.boletas.find((b) => b.codigo === boletaCodigo);
    if (!boleta) {
      throw new ApiError(404, "boleta_inexistente", "La boleta no existe.", { boletaCodigo });
    }
    const evento = state.eventos.find((e) => e.id === boleta.evento_id);
    if (!evento) {
      throw new ApiError(404, "evento_inexistente", "El evento no existe.", {
        eventoId: boleta.evento_id,
      });
    }
    if (boleta.propietario_id !== vendedorId) {
      throw new ApiError(403, "no_es_propietario", "El vendedor no es el propietario de la boleta.", {
        vendedorId,
      });
    }
    if (boleta.estado === "usada") {
      throw new ApiError(409, "boleta_ya_usada", "La boleta ya fue utilizada.");
    }
    if (boleta.estado !== "vendida") {
      throw new ApiError(409, "boleta_no_vendida", "La boleta no está vendida.");
    }

    const estadoAcceso = computeEstadoAcceso(state, boletaCodigo);
    if (estadoAcceso.ingreso) {
      throw new ApiError(409, "boleta_ya_usada", "La boleta ya fue utilizada.");
    }

    const maximo = (Number(evento.precio_base) * TOPE_REVENTA_PCT) / 100;
    if (precio > maximo) {
      throw new ApiError(422, "precio_excede_tope", "El precio excede el tope de reventa permitido.", {
        maximo,
        topePorcentaje: TOPE_REVENTA_PCT,
      });
    }

    const hace24h = now.getTime() - 24 * 60 * 60 * 1000;
    const ventasVendedor24h = state.reventas.filter(
      (r) =>
        r.vendedorId === vendedorId &&
        r.estado === "completada" &&
        Date.parse(r.registradaEn) >= hace24h,
    ).length;
    const transferenciasBoleta = state.reventas.filter(
      (r) => r.boletaCodigo === boletaCodigo && r.estado === "completada",
    ).length;

    const sospechosa =
      ventasVendedor24h >= 2 || transferenciasBoleta >= 2 || vendedorId === compradorId;

    const reventa: Reventa = {
      id: createUuid(),
      boletaCodigo,
      vendedorId,
      compradorId,
      precio,
      estado: sospechosa ? "bloqueada" : "completada",
      marcaSospechosa: sospechosa,
      registradaEn: now.toISOString(),
    };

    if (sospechosa) {
      state.reventas.unshift(reventa);
      saveState(state);
      notifyListeners();
      throw new ApiError(
        409,
        "reventa_bloqueada",
        "La reventa fue bloqueada por actividad sospechosa.",
        {
          ventasVendedor24h,
          transferenciasBoleta,
          autotransferencia: vendedorId === compradorId,
        },
      );
    }

    boleta.propietario_id = compradorId;
    boleta.precio_pagado = formatPrice(precio);
    state.reventas.unshift(reventa);
    saveState(state);
    notifyListeners();
    return { ...reventa } as T;
  }

  throw new ApiError(404, "ruta_no_encontrada", `Ruta simulada no encontrada: ${method} ${pathname}`, {
    method,
    path: pathname,
  });
}
