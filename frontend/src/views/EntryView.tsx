import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  signTicketCode,
  subscribeSimulationChanges,
  type Acceso,
  type Boleta,
  type DemoViewProps,
  type PaginaAccesos,
  type PaginaBoletas,
  type Reventa,
  type ValidarIngresoResponse,
} from "../api";
import {
  DEMO_BUYER_PROFILES,
  GATE_PRESETS,
  HERO_BANNER_ASSET,
  getEventVisual,
  shortUuid,
} from "../eventMedia";
import { navigateToRoute, parseHashQueryParams } from "../routing";
import "./EntryView.css";

interface EventoOption {
  id: string;
  nombre: string;
  recinto?: string;
  fecha_hora?: string;
  estado?: string;
}

interface PriorEntryInfo {
  puerta: string | null;
  registradoEn: string | null;
}

interface ParsedApiError {
  status: number | null;
  code: string | null;
  message: string | null;
  priorEntry: PriorEntryInfo | null;
  eventoBoleta: string | null;
  fechaEvento: string | null;
  isNetwork: boolean;
}

type VerdictState =
  | { kind: "idle" }
  | {
      kind: "accepted";
      seq: number;
      data: ValidarIngresoResponse;
      codigoQr: string;
      ownerLabel: string | null;
    }
  | {
      kind: "rejected";
      seq: number;
      status: number | null;
      code: string | null;
      title: string;
      summary: string;
      hint: string;
      priorEntry: PriorEntryInfo | null;
      eventoBoleta: string | null;
      fechaEvento: string | null;
      boletaCodigo: string | null;
      codigoQr: string;
      eventoId: string;
      puerta: string;
      occurredAt: string;
    };

type InputMethod = "manual" | "camera";

type CameraStatus =
  | "idle"
  | "requesting"
  | "scanning"
  | "captured"
  | "unsupported"
  | "denied"
  | "error";

type FacingMode = "environment" | "user";

interface FormFieldErrors {
  eventoId?: string;
  puerta?: string;
  codigoQr?: string;
}

interface HistoryFilters {
  eventoId: string;
  boletaCodigo: string;
  resultado: "" | "aceptado" | "rechazado";
}

interface KpiSummary {
  acceptedTotal: number;
  rejectedTotal: number;
  acceptedByEvent: Record<string, number>;
  rejectedByEvent: Record<string, number>;
}

interface TaquillaHandoffState {
  qr: string;
  eventoId: string | null;
  puerta: string;
}

interface SimulatorScenario {
  id: string;
  badge: string;
  badgeTone: "success" | "warning" | "danger" | "brand";
  title: string;
  subtitle: string;
  ticketMeta: string;
  eventoId: string;
  codigoQr: string;
  available: boolean;
  emptyHint?: string;
}

interface DetectedBarcodeLike {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcodeLike[]>;
}

interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

const DEFAULT_GATE = GATE_PRESETS[0]; // "Principal"
const MAX_EVENTO_ID = 100;
const MAX_PUERTA = 20;
const MAX_CODIGO_QR = 220;
const DUPLICATE_DECODE_WINDOW_MS = 2200;
const SCAN_POLL_INTERVAL_MS = 180;
const MANUAL_EVENT_OPTION = "__manual__";
const SAMPLE_TAMPERED_UUID = "a1b2c3d4-0000-4000-8000-000000000001";
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MOTIVO_LABELS: Record<string, string> = {
  qr_invalido: "QR inválido / firma alterada",
  boleta_inexistente: "Boleta inexistente",
  boleta_no_vendida: "Boleta no vendida",
  boleta_otro_evento: "Boleta de otro evento",
  evento_no_disponible: "Evento no activo",
  fuera_de_fecha: "Fuera de fecha",
  boleta_ya_usada: "Doble ingreso (ya usada)",
  acceso_duplicado: "Acceso duplicado",
  boleta_bloqueada: "Bloqueada antifraude",
  servicio_no_disponible: "Servicio no disponible",
};

const EXTRA_BUYER_NAMES: Record<string, string> = {
  "comprador-laura": "Laura Méndez",
  "comprador-sofia": "Sofía Vargas",
  "comprador-diego": "Diego Herrera",
  "comprador-paula": "Paula Rojas",
  "vendedor-sospechoso": "Cuenta marcada antifraude",
};

function resolveOwnerLabel(ownerId: string | null | undefined): string | null {
  if (!ownerId) return null;
  const fromProfiles = DEMO_BUYER_PROFILES.find((p) => p.id === ownerId);
  if (fromProfiles) {
    return `${fromProfiles.name} (${ownerId})`;
  }
  const extra = EXTRA_BUYER_NAMES[ownerId];
  if (extra) {
    return `${extra} (${ownerId})`;
  }
  return ownerId;
}

function resolveOwnerShortName(ownerId: string | null | undefined): string {
  if (!ownerId) return "Asistente sin titular";
  const fromProfiles = DEMO_BUYER_PROFILES.find((p) => p.id === ownerId);
  if (fromProfiles) return fromProfiles.name;
  return EXTRA_BUYER_NAMES[ownerId] ?? ownerId;
}

function extractTicketUuidFromQr(rawQr: string): string | null {
  const trimmed = rawQr.trim();
  if (!trimmed) return null;
  const dotIndex = trimmed.indexOf(".");
  const candidate = (dotIndex === -1 ? trimmed : trimmed.slice(0, dotIndex)).trim();
  return UUID_REGEX.test(candidate) ? candidate : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getStringProp(
  obj: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function getNumberProp(
  obj: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
  }
  return null;
}

function extractPriorEntry(
  detalle: Record<string, unknown> | null,
): PriorEntryInfo | null {
  if (!detalle) return null;

  const nested = detalle.primerIngreso;
  if (isRecord(nested)) {
    const puerta = getStringProp(nested, ["puerta", "door"]);
    const registradoEn = getStringProp(nested, [
      "registradoEn",
      "registrado_en",
      "fecha",
      "timestamp",
    ]);
    if (puerta || registradoEn) {
      return { puerta, registradoEn };
    }
  }

  const puerta = getStringProp(detalle, ["puertaAnterior", "puerta"]);
  const registradoEn = getStringProp(detalle, [
    "registradoEnAnterior",
    "registradoEn",
    "registrado_en",
  ]);
  if (puerta || registradoEn) {
    return { puerta, registradoEn };
  }

  return null;
}

function parseApiError(err: unknown): ParsedApiError {
  if (err instanceof TypeError) {
    return {
      status: null,
      code: null,
      message: err.message || null,
      priorEntry: null,
      eventoBoleta: null,
      fechaEvento: null,
      isNetwork: true,
    };
  }

  if (isRecord(err)) {
    const status = getNumberProp(err, ["status", "statusCode"]);
    const body = isRecord(err.body)
      ? err.body
      : isRecord(err.data)
        ? err.data
        : null;

    const code =
      getStringProp(err, ["codigo", "code"]) ??
      (body ? getStringProp(body, ["codigo", "code"]) : null);

    const message =
      getStringProp(err, ["mensaje", "message"]) ??
      (body ? getStringProp(body, ["mensaje", "message"]) : null);

    const detalle = isRecord(err.detalle)
      ? err.detalle
      : isRecord(err.detail)
        ? err.detail
        : isRecord(err.details)
          ? err.details
          : body && isRecord(body.detalle)
            ? body.detalle
            : null;

    const priorEntry = extractPriorEntry(detalle);
    const eventoBoleta = detalle
      ? getStringProp(detalle, ["eventoBoleta", "evento_id"])
      : null;
    const fechaEvento = detalle
      ? getStringProp(detalle, ["fechaEvento", "fecha_hora"])
      : null;

    const isNetwork =
      status === null &&
      (code === "network_error" ||
        code === "gateway_no_disponible" ||
        (message !== null &&
          /failed to fetch|network|timeout|abort|econnrefused/i.test(message)));

    return {
      status,
      code,
      message,
      priorEntry,
      eventoBoleta,
      fechaEvento,
      isNetwork,
    };
  }

  if (err instanceof Error) {
    const isNetwork =
      /failed to fetch|network|load failed|timeout|econnrefused/i.test(
        err.message,
      );
    return {
      status: null,
      code: null,
      message: err.message || null,
      priorEntry: null,
      eventoBoleta: null,
      fechaEvento: null,
      isNetwork,
    };
  }

  return {
    status: null,
    code: null,
    message: null,
    priorEntry: null,
    eventoBoleta: null,
    fechaEvento: null,
    isNetwork: false,
  };
}

function buildValidationRejection(
  parsed: ParsedApiError,
  eventoId: string,
  puerta: string,
  codigoQr: string,
  seq: number,
): Extract<VerdictState, { kind: "rejected" }> {
  const occurredAt = new Date().toISOString();
  const boletaCodigo = extractTicketUuidFromQr(codigoQr);

  const base = {
    kind: "rejected" as const,
    seq,
    status: parsed.status,
    code: parsed.code,
    priorEntry: parsed.priorEntry,
    eventoBoleta: parsed.eventoBoleta,
    fechaEvento: parsed.fechaEvento,
    boletaCodigo,
    codigoQr,
    eventoId,
    puerta,
    occurredAt,
  };

  if (parsed.isNetwork || parsed.status === null) {
    return {
      ...base,
      title: "Sin conexión con el servicio de accesos",
      summary:
        parsed.message ??
        "No se pudo contactar el servicio de validación de torniquete.",
      hint: "Mantén el torniquete cerrado, verifica la red o el estado del gateway KrakenD y vuelve a escanear.",
    };
  }

  if (parsed.status === 400) {
    if (parsed.code === "qr_invalido") {
      return {
        ...base,
        title: "Código QR inválido o firma adulterada",
        summary:
          parsed.message ??
          "La firma criptográfica SHA-256 o la estructura del código QR no coinciden con un pase oficial.",
        hint: "No permitas el paso. Solicita abrir el pase digital directamente desde la billetera oficial de Pase Seguro.",
      };
    }
    return {
      ...base,
      title: "Solicitud de validación rechazada",
      summary:
        parsed.message ??
        "Los parámetros enviados al validador no cumplen el formato requerido.",
      hint: "Confirma que el evento, la puerta y el QR estén completos antes de reintentar.",
    };
  }

  if (parsed.status === 401) {
    return {
      ...base,
      title: "Terminal sin sesión válida",
      summary:
        parsed.message ??
        "El gateway rechazó las credenciales o el token del puesto de puerta.",
      hint: "Solicita a soporte técnico renovar el token del lector antes de continuar.",
    };
  }

  if (parsed.status === 403) {
    if (parsed.code === "boleta_bloqueada") {
      return {
        ...base,
        title: "Boleta bloqueada por alerta antifraude",
        summary:
          parsed.message ??
          "Este pase registra bloqueo preventivo por actividad sospechosa de reventa.",
        hint: "Retén el paso en torniquete y remite al portador al punto de Auditoría y Atención al Asistente.",
      };
    }
    return {
      ...base,
      title: "Permiso insuficiente en puerta",
      summary:
        parsed.message ??
        "La terminal actual no tiene permisos para registrar validaciones en este recinto.",
      hint: "Verifica los alcances de acceso asignados en el gateway.",
    };
  }

  if (parsed.status === 404) {
    return {
      ...base,
      title: "Boleta inexistente en el padrón",
      summary:
        parsed.message ??
        "No existe ninguna boleta emitida con el identificador contenido en el QR.",
      hint: "Verifica si el asistente presenta un comprobante de reserva no pagado o un QR ajeno a Pase Seguro.",
    };
  }

  if (parsed.status === 409) {
    if (
      parsed.code === "boleta_ya_usada" ||
      parsed.code === "acceso_duplicado"
    ) {
      return {
        ...base,
        title: "Boleta ya utilizada · Intento de doble ingreso",
        summary:
          parsed.message ??
          "Este pase ya registró un ingreso autorizado previamente y no admite reingreso.",
        hint: "Deniega el paso de inmediato. Contrasta la hora y puerta del primer ingreso y escala a supervisión si hay disputa.",
      };
    }
    if (parsed.code === "boleta_no_vendida") {
      return {
        ...base,
        title: "Boleta sin compra confirmada",
        summary:
          parsed.message ??
          "El código corresponde a una boleta disponible o en reserva pendiente de pago.",
        hint: "Indica al asistente dirigirse a Taquilla para confirmar su pago y activar el pase QR.",
      };
    }
    if (parsed.code === "boleta_otro_evento") {
      return {
        ...base,
        title: "Boleta corresponde a otro espectáculo",
        summary:
          parsed.message ??
          "El pase es legítimo pero pertenece a un evento diferente al configurado en este torniquete.",
        hint: "Verifica el evento activo en el selector de puerta o orienta al asistente hacia la sala correcta.",
      };
    }
    if (parsed.code === "evento_no_disponible") {
      return {
        ...base,
        title: "Evento cerrado o cancelado",
        summary:
          parsed.message ??
          "El espectáculo asociado no se encuentra habilitado para ingreso de público.",
        hint: "Consulta con coordinación de sala el estado operativo del evento.",
      };
    }
    if (parsed.code === "fuera_de_fecha") {
      return {
        ...base,
        title: "Evento fuera de fecha (no programado hoy)",
        summary:
          parsed.message ??
          "El pase corresponde a una función programada en una fecha distinta a la jornada de hoy.",
        hint: "Informa al asistente la fecha oficial de su función; el pase permanece intacto para el día del evento.",
      };
    }
    return {
      ...base,
      title: "Conflicto de reglas de acceso",
      summary:
        parsed.message ??
        "La boleta no cumple las condiciones operativas vigentes para autorizar el paso.",
      hint: "Revisa el detalle de la boleta en el módulo de Auditoría.",
    };
  }

  if (parsed.status === 503) {
    return {
      ...base,
      title: "Servicio temporalmente no disponible",
      summary:
        parsed.message ??
        "El microservicio de validación no respondió a tiempo. Por seguridad no se aprueba el paso a ciegas.",
      hint: "Aguarda unos segundos y vuelve a pulsar Validar Ingreso en Torniquete.",
    };
  }

  return {
    ...base,
    title: `Error de validación (HTTP ${parsed.status})`,
    summary:
      parsed.message ??
      "Se presentó una respuesta inesperada al consultar la terminal de accesos.",
    hint: "Intenta escanear nuevamente o revisa la conectividad del entorno.",
  };
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("es-CO", {
      dateStyle: "short",
      timeStyle: "medium",
      timeZone: "America/Bogota",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function formatMotivo(motivo: string | null): string {
  if (!motivo) return "Pase verificado";
  return MOTIVO_LABELS[motivo] ?? motivo;
}

function parseEventosPayload(payload: unknown): EventoOption[] {
  const rawList = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.items)
      ? payload.items
      : [];

  const result: EventoOption[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const id = getStringProp(item, ["id"]);
    if (!id) continue;
    const nombre = getStringProp(item, ["nombre", "name"]) ?? id;
    const recinto = getStringProp(item, ["recinto"]) ?? undefined;
    const fecha_hora =
      getStringProp(item, ["fecha_hora", "fechaHora"]) ?? undefined;
    const estado = getStringProp(item, ["estado"]) ?? undefined;
    result.push({ id, nombre, recinto, fecha_hora, estado });
  }
  return result;
}

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  if (typeof window === "undefined") return null;
  const candidate = (
    window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }
  ).BarcodeDetector;
  return typeof candidate === "function" ? candidate : null;
}

function getCameraErrorFeedback(err: unknown): {
  status: CameraStatus;
  message: string;
} {
  const name =
    err instanceof Error
      ? err.name
      : isRecord(err) && typeof err.name === "string"
        ? err.name
        : "";

  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return {
      status: "denied",
      message:
        "Permiso de cámara denegado en el navegador. Habilítalo o usa el Lector Rápido / Manual.",
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return {
      status: "error",
      message:
        "No se detectó cámara en este equipo. Continúa en Lector Rápido / Manual.",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return {
      status: "error",
      message:
        "La cámara está siendo usada por otra aplicación. Ciérrala o usa el Lector Rápido / Manual.",
    };
  }
  if (name === "OverconstrainedError") {
    return {
      status: "error",
      message:
        "El lente solicitado no está disponible en este dispositivo.",
    };
  }
  return {
    status: "error",
    message:
      "No fue posible abrir el visor óptico. Usa el Lector Rápido / Manual para validar sin interrupción.",
  };
}

function readInitialDeepLink(): {
  eventoId: string;
  puerta: string;
  codigoQr: string;
  handoff: TaquillaHandoffState | null;
} {
  const params = parseHashQueryParams();
  const rawEvento = params.get("eventoId")?.trim() ?? "";
  const rawPuerta = params.get("puerta")?.trim() || DEFAULT_GATE;
  const rawQr = (params.get("qr") ?? params.get("codigoQr"))?.trim() ?? "";

  return {
    eventoId: rawEvento,
    puerta: rawPuerta,
    codigoQr: rawQr,
    handoff: rawQr
      ? {
          qr: rawQr,
          eventoId: rawEvento || null,
          puerta: rawPuerta,
        }
      : null,
  };
}

export default function EntryView({ request, mode }: DemoViewProps) {
  const headingId = useId();
  const eventoSelectId = useId();
  const eventoManualId = useId();
  const puertaInputId = useId();
  const qrInputId = useId();
  const filterBoletaId = useId();
  const filterTamanoId = useId();

  const initialDeepLink = useMemo(() => readInitialDeepLink(), []);

  // Catalog & gate context state (puerta ALWAYS initialized to "Principal" unless URL overrides)
  const [eventos, setEventos] = useState<EventoOption[]>([]);
  const [eventosLoading, setEventosLoading] = useState(false);
  const [eventosError, setEventosError] = useState<string | null>(null);
  const [useManualEventInput, setUseManualEventInput] = useState(false);

  const [eventoId, setEventoId] = useState<string>(initialDeepLink.eventoId);
  const [puerta, setPuerta] = useState<string>(initialDeepLink.puerta);
  const [codigoQr, setCodigoQr] = useState<string>(initialDeepLink.codigoQr);
  const [taquillaHandoff, setTaquillaHandoff] =
    useState<TaquillaHandoffState | null>(initialDeepLink.handoff);

  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);

  // Reader method: "manual" by default so there's never an empty black box when no camera exists
  const [inputMethod, setInputMethod] = useState<InputMethod>("manual");
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>("idle");
  const [cameraMessage, setCameraMessage] = useState<string>(
    "Pulsa Iniciar cámara para activar el lector óptico sobre el código QR del asistente.",
  );
  const [facingMode, setFacingMode] = useState<FacingMode>("environment");
  const [scanAckPulse, setScanAckPulse] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  // Turnstile validation state
  const [isValidating, setIsValidating] = useState(false);
  const [verdict, setVerdict] = useState<VerdictState>({ kind: "idle" });

  // Simulator queue state (only active when mode === "simulation")
  const [simBoletas, setSimBoletas] = useState<Boleta[]>([]);
  const [simSuspiciousCodes, setSimSuspiciousCodes] = useState<Set<string>>(
    () => new Set(),
  );
  const [simLoading, setSimLoading] = useState(false);

  // KPI summary state
  const [kpiSummary, setKpiSummary] = useState<KpiSummary>({
    acceptedTotal: 0,
    rejectedTotal: 0,
    acceptedByEvent: {},
    rejectedByEvent: {},
  });

  // Recent access attempts register
  const [draftBoletaSearch, setDraftBoletaSearch] = useState("");
  const [appliedFilters, setAppliedFilters] = useState<HistoryFilters>({
    eventoId: "",
    boletaCodigo: "",
    resultado: "",
  });
  const [pagina, setPagina] = useState(1);
  const [tamano, setTamano] = useState(10);
  const [historyItems, setHistoryItems] = useState<Acceso[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Refs for camera lifecycle and async safety
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const validateBtnRef = useRef<HTMLButtonElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const scanAckTimerRef = useRef<number | null>(null);
  const scanSessionRef = useRef(0);
  const isDetectingRef = useRef(false);
  const lastDecodedRef = useRef<{ value: string; at: number } | null>(null);
  const validationSeqRef = useRef(0);
  const historyReqIdRef = useRef(0);
  const kpiReqIdRef = useRef(0);
  const eventosReqIdRef = useRef(0);
  const simReqIdRef = useRef(0);
  const mountedRef = useRef(true);
  const formSnapshotRef = useRef({ eventoId, puerta, codigoQr });
  formSnapshotRef.current = { eventoId, puerta, codigoQr };

  const stopCameraResources = useCallback(() => {
    scanSessionRef.current += 1;
    isDetectingRef.current = false;

    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stop errors on ended media tracks
        }
      }
      streamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopCameraResources();
      if (scanAckTimerRef.current !== null) {
        window.clearTimeout(scanAckTimerRef.current);
        scanAckTimerRef.current = null;
      }
    };
  }, [stopCameraResources]);

  // Listen to hash query params on mount & hashchange (Deep Link from Taquilla)
  useEffect(() => {
    const applyDeepLinkFromHash = () => {
      const params = parseHashQueryParams();
      const nextEvento = params.get("eventoId")?.trim() ?? "";
      const nextPuerta = params.get("puerta")?.trim() ?? "";
      const nextQr = (params.get("qr") ?? params.get("codigoQr"))?.trim() ?? "";

      if (!nextEvento && !nextPuerta && !nextQr) {
        return;
      }

      if (nextEvento) {
        setEventoId(nextEvento);
        setUseManualEventInput(false);
      }

      const effectiveGate =
        nextPuerta || formSnapshotRef.current.puerta.trim() || DEFAULT_GATE;
      setPuerta(effectiveGate);

      if (nextQr) {
        stopCameraResources();
        setInputMethod("manual");
        setCodigoQr(nextQr);
        setFieldErrors({});
        setVerdict({ kind: "idle" });
        setTaquillaHandoff({
          qr: nextQr,
          eventoId: nextEvento || null,
          puerta: effectiveGate,
        });
        setLiveAnnouncement(
          "Pase recibido desde Taquilla. Código QR precargado y listo para validar en torniquete.",
        );
      }
    };

    window.addEventListener("hashchange", applyDeepLinkFromHash);
    return () => {
      window.removeEventListener("hashchange", applyDeepLinkFromHash);
    };
  }, [stopCameraResources]);

  // Load events catalog
  const loadEventos = useCallback(async () => {
    const reqId = ++eventosReqIdRef.current;
    setEventosLoading(true);
    setEventosError(null);

    try {
      const payload = await request<unknown>("/eventos");
      if (!mountedRef.current || reqId !== eventosReqIdRef.current) return;
      const parsed = parseEventosPayload(payload);
      setEventos(parsed);

      if (parsed.length === 0) {
        setUseManualEventInput(true);
      } else {
        setEventoId((current) => {
          const trimmed = current.trim();
          if (trimmed.length > 0) return trimmed;
          const todayActive = parsed.find(
            (ev) => ev.estado === "activo" && getEventVisual(ev).isTodayBogota,
          );
          const anyActive = parsed.find((ev) => ev.estado === "activo");
          return (todayActive ?? anyActive ?? parsed[0]).id;
        });
      }
    } catch {
      if (!mountedRef.current || reqId !== eventosReqIdRef.current) return;
      setEventos([]);
      setEventosError(
        "No fue posible consultar el catálogo de eventos. Ingresa el ID manualmente.",
      );
      setUseManualEventInput(true);
    } finally {
      if (mountedRef.current && reqId === eventosReqIdRef.current) {
        setEventosLoading(false);
      }
    }
  }, [request]);

  // Load KPI summary from /accesos
  const loadKpiSummary = useCallback(async () => {
    const reqId = ++kpiReqIdRef.current;
    try {
      const res = await request<PaginaAccesos>("/accesos?pagina=1&tamano=100");
      if (!mountedRef.current || reqId !== kpiReqIdRef.current) return;
      const items = Array.isArray(res?.items) ? res.items : [];
      let acceptedTotal = 0;
      let rejectedTotal = 0;
      const acceptedByEvent: Record<string, number> = {};
      const rejectedByEvent: Record<string, number> = {};

      for (const item of items) {
        if (item.resultado === "aceptado") {
          acceptedTotal += 1;
          acceptedByEvent[item.eventoId] =
            (acceptedByEvent[item.eventoId] ?? 0) + 1;
        } else {
          rejectedTotal += 1;
          rejectedByEvent[item.eventoId] =
            (rejectedByEvent[item.eventoId] ?? 0) + 1;
        }
      }

      setKpiSummary({
        acceptedTotal,
        rejectedTotal,
        acceptedByEvent,
        rejectedByEvent,
      });
    } catch {
      // Non-blocking: KPIs gracefully fall back to current history page if summary fails
    }
  }, [request]);

  // Load real tickets & suspicious resales for the 1-click Simulator Queue
  const loadSimulatorPool = useCallback(async () => {
    if (mode !== "simulation") {
      setSimBoletas([]);
      setSimSuspiciousCodes(new Set());
      return;
    }

    const reqId = ++simReqIdRef.current;
    setSimLoading(true);
    try {
      const [boletasRes, reventasRes] = await Promise.allSettled([
        request<PaginaBoletas>("/boletas?limit=60"),
        request<Reventa[]>("/reventas?marcaSospechosa=true"),
      ]);

      if (!mountedRef.current || reqId !== simReqIdRef.current) return;

      if (boletasRes.status === "fulfilled") {
        const firstItems = Array.isArray(boletasRes.value?.items)
          ? boletasRes.value.items
          : [];
        const total = boletasRes.value?.total ?? firstItems.length;
        if (total > 60) {
          try {
            const extra = await request<PaginaBoletas>(
              "/boletas?limit=60&offset=60",
            );
            if (!mountedRef.current || reqId !== simReqIdRef.current) return;
            const extraItems = Array.isArray(extra?.items) ? extra.items : [];
            setSimBoletas([...firstItems, ...extraItems]);
          } catch {
            setSimBoletas(firstItems);
          }
        } else {
          setSimBoletas(firstItems);
        }
      }

      if (reventasRes.status === "fulfilled" && Array.isArray(reventasRes.value)) {
        const codes = new Set<string>();
        for (const rev of reventasRes.value) {
          if (rev.marcaSospechosa && rev.boletaCodigo) {
            codes.add(rev.boletaCodigo);
          }
        }
        setSimSuspiciousCodes(codes);
      }
    } finally {
      if (mountedRef.current && reqId === simReqIdRef.current) {
        setSimLoading(false);
      }
    }
  }, [mode, request]);

  // Load paginated access attempts register
  const loadHistory = useCallback(
    async (
      filters: HistoryFilters,
      targetPage: number,
      targetSize: number,
    ) => {
      const reqId = ++historyReqIdRef.current;
      setHistoryLoading(true);
      setHistoryError(null);

      const params = new URLSearchParams();
      if (filters.eventoId.trim()) {
        params.set("eventoId", filters.eventoId.trim());
      }
      if (filters.boletaCodigo.trim()) {
        params.set("boletaCodigo", filters.boletaCodigo.trim());
      }
      if (filters.resultado) {
        params.set("resultado", filters.resultado);
      }
      params.set("pagina", String(Math.max(1, targetPage)));
      params.set("tamano", String(Math.min(100, Math.max(1, targetSize))));

      try {
        const res = await request<PaginaAccesos>(
          `/accesos?${params.toString()}`,
        );
        if (!mountedRef.current || reqId !== historyReqIdRef.current) return;

        const items = Array.isArray(res?.items) ? res.items : [];
        const total =
          typeof res?.total === "number" && Number.isFinite(res.total)
            ? res.total
            : items.length;
        setHistoryItems(items);
        setHistoryTotal(total);
      } catch (err) {
        if (!mountedRef.current || reqId !== historyReqIdRef.current) return;
        const parsed = parseApiError(err);
        if (parsed.isNetwork) {
          setHistoryError(
            "Error de red al consultar la bitácora de accesos del gateway.",
          );
        } else if (parsed.status === 401 || parsed.status === 403) {
          setHistoryError(
            parsed.message ??
              "Sin permisos para leer el historial de intentos en puerta.",
          );
        } else {
          setHistoryError(
            parsed.message ??
              "No fue posible cargar el registro reciente de torniquete.",
          );
        }
      } finally {
        if (mountedRef.current && reqId === historyReqIdRef.current) {
          setHistoryLoading(false);
        }
      }
    },
    [request],
  );

  // Initial & mode-dependent loads
  useEffect(() => {
    void loadEventos();
    void loadKpiSummary();
    void loadSimulatorPool();
  }, [loadEventos, loadKpiSummary, loadSimulatorPool, mode]);

  useEffect(() => {
    void loadHistory(appliedFilters, pagina, tamano);
  }, [loadHistory, appliedFilters, pagina, tamano, mode]);

  useEffect(() => {
    setPagina(1);
    setVerdict({ kind: "idle" });
  }, [mode]);

  // Keep simulation data synchronized when changes occur across the app
  useEffect(() => {
    if (mode !== "simulation") return;
    return subscribeSimulationChanges(() => {
      void loadEventos();
      void loadKpiSummary();
      void loadSimulatorPool();
      void loadHistory(appliedFilters, pagina, tamano);
    });
  }, [
    mode,
    loadEventos,
    loadKpiSummary,
    loadSimulatorPool,
    loadHistory,
    appliedFilters,
    pagina,
    tamano,
  ]);

  const handleRefreshAll = useCallback(() => {
    void loadEventos();
    void loadKpiSummary();
    void loadSimulatorPool();
    void loadHistory(appliedFilters, pagina, tamano);
  }, [
    loadEventos,
    loadKpiSummary,
    loadSimulatorPool,
    loadHistory,
    appliedFilters,
    pagina,
    tamano,
  ]);

  const validateFields = useCallback(
    (values: {
      eventoId: string;
      puerta: string;
      codigoQr: string;
    }): FormFieldErrors => {
      const errors: FormFieldErrors = {};
      const ev = values.eventoId.trim();
      const dr = values.puerta.trim();
      const qr = values.codigoQr.trim();

      if (ev.length === 0) {
        errors.eventoId = "Selecciona o escribe el ID del evento en puerta.";
      } else if (ev.length > MAX_EVENTO_ID) {
        errors.eventoId = `Máximo ${MAX_EVENTO_ID} caracteres.`;
      }

      if (dr.length === 0) {
        errors.puerta = "Indica la puerta activa (ej. Principal).";
      } else if (dr.length > MAX_PUERTA) {
        errors.puerta = `Máximo ${MAX_PUERTA} caracteres.`;
      }

      if (qr.length === 0) {
        errors.codigoQr = "Escanea o carga un código QR firmado para validar.";
      } else if (qr.length > MAX_CODIGO_QR) {
        errors.codigoQr = `Máximo ${MAX_CODIGO_QR} caracteres.`;
      }

      return errors;
    },
    [],
  );

  const revalidateIfNeeded = useCallback(
    (next: { eventoId: string; puerta: string; codigoQr: string }) => {
      if (!hasAttemptedSubmit) return;
      setFieldErrors(validateFields(next));
    },
    [hasAttemptedSubmit, validateFields],
  );

  // Camera QR Scanner implementation (getUserMedia + BarcodeDetector)
  const startCamera = useCallback(
    async (requestedFacing: FacingMode) => {
      stopCameraResources();
      const sessionId = scanSessionRef.current;

      if (typeof window === "undefined" || !window.isSecureContext) {
        setCameraStatus("unsupported");
        setCameraMessage(
          "El acceso óptico requiere HTTPS o localhost. Usa el Lector Rápido / Manual.",
        );
        return;
      }

      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        setCameraStatus("unsupported");
        setCameraMessage(
          "Este navegador no expone dispositivos de cámara. Usa el Lector Rápido / Manual.",
        );
        return;
      }

      const DetectorCtor = getBarcodeDetectorCtor();
      if (!DetectorCtor) {
        setCameraStatus("unsupported");
        setCameraMessage(
          "Este navegador no incluye API nativa BarcodeDetector. Usa el Lector Rápido / Manual.",
        );
        return;
      }

      setCameraStatus("requesting");
      setCameraMessage("Solicitando autorización de cámara al navegador…");

      try {
        if (typeof DetectorCtor.getSupportedFormats === "function") {
          const formats = await DetectorCtor.getSupportedFormats();
          if (!mountedRef.current || sessionId !== scanSessionRef.current) {
            return;
          }
          if (!formats.includes("qr_code")) {
            setCameraStatus("unsupported");
            setCameraMessage(
              "El detector óptico local no soporta formato QR. Usa el Lector Rápido / Manual.",
            );
            return;
          }
        }

        const detector = new DetectorCtor({ formats: ["qr_code"] });
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: requestedFacing } },
          });
        } catch (constraintErr) {
          const errName =
            constraintErr instanceof Error ? constraintErr.name : "";
          if (errName === "OverconstrainedError") {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: true,
            });
          } else {
            throw constraintErr;
          }
        }

        if (!mountedRef.current || sessionId !== scanSessionRef.current) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          return;
        }

        streamRef.current = stream;
        const videoEl = videoRef.current;
        if (!videoEl) {
          stopCameraResources();
          setCameraStatus("error");
          setCameraMessage("No se encontró la superficie de video para cámara.");
          return;
        }

        videoEl.srcObject = stream;
        videoEl.muted = true;
        videoEl.playsInline = true;
        await videoEl.play();

        if (!mountedRef.current || sessionId !== scanSessionRef.current) {
          stopCameraResources();
          return;
        }

        setCameraStatus("scanning");
        setCameraMessage(
          "Alinea el código QR dentro de la retícula del torniquete para capturar la firma.",
        );

        const pollFrame = async () => {
          if (!mountedRef.current || sessionId !== scanSessionRef.current) {
            return;
          }

          const currentVideo = videoRef.current;
          if (
            currentVideo &&
            currentVideo.readyState >= 2 &&
            !isDetectingRef.current
          ) {
            isDetectingRef.current = true;
            try {
              const detected = await detector.detect(currentVideo);
              if (!mountedRef.current || sessionId !== scanSessionRef.current) {
                return;
              }
              const match = detected.find(
                (item) =>
                  typeof item.rawValue === "string" &&
                  item.rawValue.trim().length > 0,
              );
              if (match && match.rawValue) {
                const decoded = match.rawValue.trim();
                const now = Date.now();
                const prev = lastDecodedRef.current;
                const isDuplicateBurst =
                  prev !== null &&
                  prev.value === decoded &&
                  now - prev.at < DUPLICATE_DECODE_WINDOW_MS;

                if (!isDuplicateBurst) {
                  lastDecodedRef.current = { value: decoded, at: now };
                  stopCameraResources();
                  setCodigoQr(decoded);
                  const snap = formSnapshotRef.current;
                  revalidateIfNeeded({
                    eventoId: snap.eventoId,
                    puerta: snap.puerta,
                    codigoQr: decoded,
                  });
                  setCameraStatus("captured");
                  setCameraMessage(
                    "Código QR capturado con éxito. Pulsa «Validar Ingreso en Torniquete».",
                  );
                  setLiveAnnouncement(
                    "Código QR leído por cámara. Listo para validar ingreso.",
                  );
                  setScanAckPulse(true);
                  if (scanAckTimerRef.current !== null) {
                    window.clearTimeout(scanAckTimerRef.current);
                  }
                  scanAckTimerRef.current = window.setTimeout(() => {
                    if (mountedRef.current) {
                      setScanAckPulse(false);
                    }
                  }, 900);
                  window.setTimeout(() => {
                    validateBtnRef.current?.focus();
                  }, 30);
                  return;
                }
              }
            } catch {
              // Ignore transient frame decode glitches and continue scanning
            } finally {
              isDetectingRef.current = false;
            }
          }

          if (mountedRef.current && sessionId === scanSessionRef.current) {
            pollTimerRef.current = window.setTimeout(() => {
              void pollFrame();
            }, SCAN_POLL_INTERVAL_MS);
          }
        };

        pollTimerRef.current = window.setTimeout(() => {
          void pollFrame();
        }, SCAN_POLL_INTERVAL_MS);
      } catch (err) {
        if (!mountedRef.current || sessionId !== scanSessionRef.current) {
          return;
        }
        stopCameraResources();
        const feedback = getCameraErrorFeedback(err);
        setCameraStatus(feedback.status);
        setCameraMessage(feedback.message);
      }
    },
    [revalidateIfNeeded, stopCameraResources],
  );

  const handleCancelCamera = useCallback(() => {
    stopCameraResources();
    setCameraStatus("idle");
    setCameraMessage(
      "Lector óptico en pausa. Puedes reactivar la cámara o usar el Lector Rápido / Manual.",
    );
  }, [stopCameraResources]);

  const handleSwitchCamera = useCallback(() => {
    const nextFacing: FacingMode =
      facingMode === "environment" ? "user" : "environment";
    setFacingMode(nextFacing);
    if (cameraStatus === "scanning" || cameraStatus === "requesting") {
      void startCamera(nextFacing);
    }
  }, [facingMode, cameraStatus, startCamera]);

  const handleInputMethodChange = useCallback(
    (next: InputMethod) => {
      if (next === inputMethod) return;
      if (next === "manual") {
        stopCameraResources();
        if (cameraStatus === "scanning" || cameraStatus === "requesting") {
          setCameraStatus("idle");
          setCameraMessage(
            "Pulsa Iniciar cámara para activar el lector óptico sobre el código QR del asistente.",
          );
        }
      }
      setInputMethod(next);
    },
    [inputMethod, cameraStatus, stopCameraResources],
  );

  // Unified validation executor used by form submit, 1-click simulator, deep-link banner, and re-scan button
  const executeValidation = useCallback(
    async (target: { eventoId: string; puerta: string; codigoQr: string }) => {
      if (isValidating) return;

      const normalizedGate = target.puerta.trim() || DEFAULT_GATE;
      const normalizedEvento = target.eventoId.trim();
      const normalizedQr = target.codigoQr.trim();

      setEventoId(normalizedEvento);
      setPuerta(normalizedGate);
      setCodigoQr(normalizedQr);

      if (
        normalizedEvento &&
        eventos.length > 0 &&
        eventos.some((ev) => ev.id === normalizedEvento)
      ) {
        setUseManualEventInput(false);
      }

      setHasAttemptedSubmit(true);
      const errors = validateFields({
        eventoId: normalizedEvento,
        puerta: normalizedGate,
        codigoQr: normalizedQr,
      });
      setFieldErrors(errors);
      if (Object.keys(errors).length > 0) {
        return;
      }

      const seq = ++validationSeqRef.current;
      setIsValidating(true);

      const matchedTicket = simBoletas.find(
        (b) => b.codigo === extractTicketUuidFromQr(normalizedQr),
      );
      const ownerLabel = resolveOwnerLabel(matchedTicket?.propietario_id);

      try {
        const response = await request<ValidarIngresoResponse>(
          "/accesos/validar",
          {
            method: "POST",
            body: {
              codigoQr: normalizedQr,
              puerta: normalizedGate,
              eventoId: normalizedEvento,
            },
          },
        );

        if (!mountedRef.current || seq !== validationSeqRef.current) return;

        setTaquillaHandoff(null);
        setVerdict({
          kind: "accepted",
          seq,
          data: response,
          codigoQr: normalizedQr,
          ownerLabel,
        });
        setLiveAnnouncement(
          `Pase autorizado para la boleta ${response.boletaCodigo} en puerta ${response.puerta}.`,
        );
      } catch (err) {
        if (!mountedRef.current || seq !== validationSeqRef.current) return;
        const parsed = parseApiError(err);
        const rejection = buildValidationRejection(
          parsed,
          normalizedEvento,
          normalizedGate,
          normalizedQr,
          seq,
        );
        setTaquillaHandoff(null);
        setVerdict(rejection);
        setLiveAnnouncement(`Acceso denegado: ${rejection.title}.`);
      } finally {
        if (mountedRef.current && seq === validationSeqRef.current) {
          setIsValidating(false);
          void loadKpiSummary();
          void loadSimulatorPool();
          if (pagina !== 1) {
            setPagina(1);
          } else {
            void loadHistory(appliedFilters, 1, tamano);
          }
        }
      }
    },
    [
      isValidating,
      eventos,
      validateFields,
      simBoletas,
      request,
      loadKpiSummary,
      loadSimulatorPool,
      pagina,
      loadHistory,
      appliedFilters,
      tamano,
    ],
  );

  const handleValidateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void executeValidation({ eventoId, puerta, codigoQr });
  };

  const handlePreloadScenario = (scenario: SimulatorScenario) => {
    if (!scenario.available) return;
    const effectiveGate = puerta.trim() || DEFAULT_GATE;
    setEventoId(scenario.eventoId);
    setPuerta(effectiveGate);
    setCodigoQr(scenario.codigoQr);
    setUseManualEventInput(false);
    setInputMethod("manual");
    setFieldErrors({});
    setLiveAnnouncement(
      `Escenario cargado: ${scenario.title}. Listo para validar en torniquete.`,
    );
  };

  const handleRunScenario = (scenario: SimulatorScenario) => {
    if (!scenario.available) return;
    const effectiveGate = puerta.trim() || DEFAULT_GATE;
    void executeValidation({
      eventoId: scenario.eventoId,
      puerta: effectiveGate,
      codigoQr: scenario.codigoQr,
    });
  };

  // Event maps and visual metadata
  const eventosById = useMemo(() => {
    const map = new Map<string, EventoOption>();
    for (const ev of eventos) {
      map.set(ev.id, ev);
    }
    return map;
  }, [eventos]);

  const selectedEventInfo = useMemo(
    () => eventosById.get(eventoId.trim()) ?? null,
    [eventosById, eventoId],
  );

  const activeVisual = useMemo(() => {
    if (selectedEventInfo) {
      return getEventVisual(selectedEventInfo);
    }
    if (eventoId.trim()) {
      return getEventVisual({ id: eventoId.trim(), nombre: eventoId.trim() });
    }
    return null;
  }, [selectedEventInfo, eventoId]);

  // Build 1-click Simulator Scenarios from real system tickets
  const simulatorScenarios = useMemo<SimulatorScenario[]>(() => {
    if (mode !== "simulation") return [];

    const isBlockedTicket = (b: Boleta): boolean =>
      simSuspiciousCodes.has(b.codigo) ||
      b.propietario_id === "vendedor-sospechoso";

    const isTodayActiveEvent = (evId: string): boolean => {
      const ev = eventosById.get(evId);
      if (!ev || ev.estado !== "activo") return false;
      return getEventVisual(ev).isTodayBogota;
    };

    const isFutureActiveEvent = (evId: string): boolean => {
      const ev = eventosById.get(evId);
      if (!ev || ev.estado !== "activo" || !ev.fecha_hora) return false;
      const vis = getEventVisual(ev);
      return !vis.isTodayBogota && Date.parse(ev.fecha_hora) > Date.now();
    };

    // 1. Valid sold ticket for TODAY (prefers currently selected event if it's today)
    const validTodayPool = simBoletas.filter(
      (b) =>
        b.estado === "vendida" &&
        !isBlockedTicket(b) &&
        isTodayActiveEvent(b.evento_id),
    );
    const validTodayTicket =
      validTodayPool.find((b) => b.evento_id === eventoId.trim()) ??
      validTodayPool[0] ??
      null;
    const validTodayEv = validTodayTicket
      ? eventosById.get(validTodayTicket.evento_id)
      : null;

    // 2. Already used ticket (409 boleta_ya_usada)
    const usedTodayPool = simBoletas.filter(
      (b) => b.estado === "usada" && isTodayActiveEvent(b.evento_id),
    );
    const usedTicket =
      usedTodayPool.find((b) => b.evento_id === eventoId.trim()) ??
      usedTodayPool[0] ??
      simBoletas.find((b) => b.estado === "usada") ??
      null;
    const usedEv = usedTicket ? eventosById.get(usedTicket.evento_id) : null;

    // 3. Blocked ticket by suspicious resale (403 boleta_bloqueada)
    const blockedTicket =
      simBoletas.find(
        (b) =>
          b.estado === "vendida" &&
          isBlockedTicket(b) &&
          isTodayActiveEvent(b.evento_id),
      ) ??
      simBoletas.find((b) => b.estado === "vendida" && isBlockedTicket(b)) ??
      null;
    const blockedEv = blockedTicket
      ? eventosById.get(blockedTicket.evento_id)
      : null;

    // 4. Future event ticket (409 fuera_de_fecha)
    const futureTicket =
      simBoletas.find(
        (b) => b.estado === "vendida" && isFutureActiveEvent(b.evento_id),
      ) ?? null;
    const futureEv = futureTicket
      ? eventosById.get(futureTicket.evento_id)
      : null;

    // 5. Tampered QR signature (400 qr_invalido)
    const sampleBaseUuid =
      validTodayTicket?.codigo ??
      simBoletas[0]?.codigo ??
      SAMPLE_TAMPERED_UUID;
    const tamperedTargetEvent =
      eventoId.trim() ||
      validTodayTicket?.evento_id ||
      eventos[0]?.id ||
      "evt-hoy-filarmonica";

    return [
      {
        id: "valid-today",
        badge: "200 ACEPTADO",
        badgeTone: "success",
        title: validTodayTicket
          ? `${resolveOwnerShortName(validTodayTicket.propietario_id)} · Pase válido HOY`
          : "Pase vendido válido de HOY",
        subtitle: validTodayEv
          ? `${validTodayEv.nombre} (${validTodayPool.length} en fila)`
          : "Sin pases vendidos pendientes hoy",
        ticketMeta: validTodayTicket
          ? `Boleta ${shortUuid(validTodayTicket.codigo)}`
          : "Agotados en demo",
        eventoId: validTodayTicket?.evento_id ?? tamperedTargetEvent,
        codigoQr: validTodayTicket ? signTicketCode(validTodayTicket.codigo) : "",
        available: Boolean(validTodayTicket),
        emptyHint:
          "Todos los pases de hoy ya ingresaron. Compra uno nuevo en Taquilla o pulsa «Reiniciar demo» arriba.",
      },
      {
        id: "used-duplicate",
        badge: "409 YA USADA",
        badgeTone: "warning",
        title: usedTicket
          ? `${resolveOwnerShortName(usedTicket.propietario_id)} · Reintento doble`
          : "Boleta ya ingresada",
        subtitle: usedEv
          ? `${usedEv.nombre} · Detecta puerta y hora previa`
          : "Valida primero un pase para probar doble uso",
        ticketMeta: usedTicket
          ? `Boleta ${shortUuid(usedTicket.codigo)}`
          : "Pendiente",
        eventoId: usedTicket?.evento_id ?? tamperedTargetEvent,
        codigoQr: usedTicket ? signTicketCode(usedTicket.codigo) : "",
        available: Boolean(usedTicket),
        emptyHint: "Valida cualquier pase válido primero para generar un ingreso previo.",
      },
      {
        id: "blocked-fraud",
        badge: "403 BLOQUEADA",
        badgeTone: "danger",
        title: "Alerta Antifraude · Reventa sospechosa",
        subtitle: blockedEv
          ? `${blockedEv.nombre} · Cuenta vendedor-sospechoso`
          : "Sin boleta bloqueada disponible",
        ticketMeta: blockedTicket
          ? `Boleta ${shortUuid(blockedTicket.codigo)}`
          : "No disponible",
        eventoId: blockedTicket?.evento_id ?? "evt-hoy-jazz",
        codigoQr: blockedTicket ? signTicketCode(blockedTicket.codigo) : "",
        available: Boolean(blockedTicket),
        emptyHint: "Reinicia la demo para restaurar la boleta bloqueada de prueba.",
      },
      {
        id: "future-date",
        badge: "409 FUERA DE FECHA",
        badgeTone: "brand",
        title: futureTicket
          ? `${resolveOwnerShortName(futureTicket.propietario_id)} · Función futura`
          : "Boleta de evento futuro",
        subtitle: futureEv
          ? `${futureEv.nombre} (${getEventVisual(futureEv).dateBadge})`
          : "Festival Cordillera Andina",
        ticketMeta: futureTicket
          ? `Boleta ${shortUuid(futureTicket.codigo)}`
          : "No disponible",
        eventoId: futureTicket?.evento_id ?? "evt-futuro-cordillera",
        codigoQr: futureTicket ? signTicketCode(futureTicket.codigo) : "",
        available: Boolean(futureTicket),
      },
      {
        id: "tampered-qr",
        badge: "400 QR INVÁLIDO",
        badgeTone: "danger",
        title: "QR con firma criptográfica adulterada",
        subtitle: "Simula captura falsificada (uuid.firma-falsa)",
        ticketMeta: `${shortUuid(sampleBaseUuid)}.firma-falsa`,
        eventoId: tamperedTargetEvent,
        codigoQr: `${sampleBaseUuid}.firma-falsa`,
        available: true,
      },
    ];
  }, [mode, simBoletas, simSuspiciousCodes, eventosById, eventoId, eventos]);

  // History filter handlers
  const isCurrentEventFiltered =
    eventoId.trim().length > 0 &&
    appliedFilters.eventoId.trim() === eventoId.trim();

  const handleToggleCurrentEventFilter = () => {
    const activeEv = eventoId.trim();
    if (!activeEv) return;
    setAppliedFilters((prev) => ({
      ...prev,
      eventoId: prev.eventoId.trim() === activeEv ? "" : activeEv,
    }));
    setPagina(1);
  };

  const handleResultFilterChange = (
    resultado: "" | "aceptado" | "rechazado",
  ) => {
    setAppliedFilters((prev) => ({ ...prev, resultado }));
    setPagina(1);
  };

  const handleBoletaSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAppliedFilters((prev) => ({
      ...prev,
      boletaCodigo: draftBoletaSearch.trim(),
    }));
    setPagina(1);
  };

  const handleClearAllFilters = () => {
    setDraftBoletaSearch("");
    setAppliedFilters({
      eventoId: "",
      boletaCodigo: "",
      resultado: "",
    });
    setPagina(1);
  };

  const hasActiveFilters =
    appliedFilters.eventoId.trim().length > 0 ||
    appliedFilters.boletaCodigo.trim().length > 0 ||
    appliedFilters.resultado !== "";

  const totalPages = Math.max(1, Math.ceil(historyTotal / tamano));

  const selectValue = useManualEventInput
    ? MANUAL_EVENT_OPTION
    : eventos.some((item) => item.id === eventoId)
      ? eventoId
      : MANUAL_EVENT_OPTION;

  const isCameraBusy =
    cameraStatus === "requesting" || cameraStatus === "scanning";

  const detectedQrUuid = useMemo(
    () => extractTicketUuidFromQr(codigoQr),
    [codigoQr],
  );
  const qrHasDotSignature = useMemo(() => {
    const trimmed = codigoQr.trim();
    const dot = trimmed.indexOf(".");
    return dot > 0 && dot < trimmed.length - 1;
  }, [codigoQr]);

  // Computed KPI values with fallback to loaded history
  const activeEvTrimmed = eventoId.trim();
  const acceptedCount =
    kpiSummary.acceptedTotal ||
    historyItems.filter((x) => x.resultado === "aceptado").length;
  const rejectedCount =
    kpiSummary.rejectedTotal ||
    historyItems.filter((x) => x.resultado === "rechazado").length;
  const acceptedInActiveEvent = activeEvTrimmed
    ? kpiSummary.acceptedByEvent[activeEvTrimmed] ?? 0
    : acceptedCount;
  const rejectedInActiveEvent = activeEvTrimmed
    ? kpiSummary.rejectedByEvent[activeEvTrimmed] ?? 0
    : rejectedCount;

  const activeGateDisplay = puerta.trim() || DEFAULT_GATE;

  return (
    <section className="ent-view" aria-labelledby={headingId}>
      <div className="ent-sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* 1. STAGE HERO OPERATIVO (ESTILO TICKETMASTER PRESENCE) */}
      <header className="ps-stage-banner">
        <img
          src={activeVisual?.bannerUrl ?? HERO_BANNER_ASSET}
          alt=""
          aria-hidden="true"
          className="ps-stage-banner__bg"
        />
        <div className="ps-stage-banner__scrim" aria-hidden="true" />

        <div className="ps-stage-banner__inner">
          <div className="ps-stage-banner__copy">
            <div className="ent-hero-badges">
              <span className="ps-kicker">
                PASE SEGURO LIVE · CONTROL DE ACCESO
              </span>
              {selectedEventInfo && activeVisual && (
                <span
                  className={`ps-badge ${
                    selectedEventInfo.estado !== "activo"
                      ? "ps-badge--danger"
                      : activeVisual.isTodayBogota
                        ? "ps-badge--today"
                        : "ps-badge--brand"
                  }`}
                >
                  {activeVisual.dateBadge}
                </span>
              )}
            </div>

            <h1 id={headingId} className="ps-stage-title">
              Terminal de Validación en Puerta
            </h1>

            <p className="ps-stage-subtitle">
              {selectedEventInfo ? (
                <>
                  <strong>{selectedEventInfo.nombre}</strong>
                  {selectedEventInfo.recinto
                    ? ` · ${selectedEventInfo.recinto}`
                    : ""}
                  {activeVisual ? ` · ${activeVisual.fullBogota}` : ""} ·
                  Torniquete <strong>{activeGateDisplay}</strong>
                </>
              ) : activeEvTrimmed ? (
                <>
                  Operando evento <strong>{activeEvTrimmed}</strong> · Torniquete{" "}
                  <strong>{activeGateDisplay}</strong> · Verificación de firma QR
                  en tiempo real
                </>
              ) : (
                <>
                  Selecciona el evento activo del recinto y verifica pases QR
                  firmados en el torniquete <strong>{activeGateDisplay}</strong>.
                </>
              )}
            </p>
          </div>

          <div className="ps-stage-actions">
            <button
              type="button"
              className="ps-btn ps-btn--glass"
              onClick={handleRefreshAll}
              disabled={historyLoading || eventosLoading}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M20 11a8 8 0 1 0 2 5.3M20 4v7h-7"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {historyLoading ? "Sincronizando…" : "Actualizar estado"}
            </button>

            <button
              type="button"
              className="ps-btn ps-btn--primary"
              onClick={() => navigateToRoute("comprador")}
            >
              Ir a Taquilla →
            </button>
          </div>
        </div>
      </header>

      {/* 2. AVISO DESTACADO DE DEEP LINK DESDE TAQUILLA */}
      {taquillaHandoff && (
        <div className="ent-handoff-banner" role="status" aria-live="polite">
          <div className="ent-handoff-banner__content">
            <span className="ent-handoff-banner__icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path
                  d="M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v2a1.5 1.5 0 0 0 0 3v2A2.5 2.5 0 0 1 17.5 18h-11A2.5 2.5 0 0 1 4 15.5v-2a1.5 1.5 0 0 0 0-3v-2Z"
                  stroke="currentColor"
                  strokeWidth="2"
                />
                <path
                  d="m9.5 12 1.8 1.8 3.5-3.6"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div className="ent-handoff-banner__copy">
              <p className="ent-handoff-banner__title">
                Pase recibido desde Taquilla · Listo para validar en torniquete
              </p>
              <p className="ent-handoff-banner__meta">
                QR precargado{" "}
                <code>
                  {extractTicketUuidFromQr(taquillaHandoff.qr)
                    ? shortUuid(
                        extractTicketUuidFromQr(taquillaHandoff.qr) as string,
                      )
                    : shortUuid(taquillaHandoff.qr, 10, 6)}
                </code>{" "}
                · Puerta <strong>{activeGateDisplay}</strong>
                {selectedEventInfo ? ` · ${selectedEventInfo.nombre}` : ""}
              </p>
            </div>
          </div>

          <div className="ent-handoff-banner__actions">
            <button
              type="button"
              className="ps-btn ps-btn--primary ps-btn--sm"
              disabled={isValidating}
              onClick={() =>
                void executeValidation({
                  eventoId,
                  puerta: activeGateDisplay,
                  codigoQr,
                })
              }
            >
              Validar ahora en torniquete
            </button>
            <button
              type="button"
              className="ps-btn ps-btn--secondary ps-btn--sm"
              onClick={() => setTaquillaHandoff(null)}
            >
              Ocultar aviso
            </button>
          </div>
        </div>
      )}

      {/* 3. FILA DE 4 KPIs EN VIVO */}
      <div className="ps-kpi-grid" aria-label="Indicadores operativos de puerta">
        <article className="ps-kpi-card">
          <span className="ps-kpi-card__label">Evento / Puerta activa</span>
          <strong className="ps-kpi-card__value ent-kpi-truncate">
            Puerta {activeGateDisplay}
          </strong>
          <span className="ps-kpi-card__meta ent-kpi-truncate">
            {selectedEventInfo
              ? `${selectedEventInfo.nombre} · ${activeVisual?.dateBadge ?? "Activo"}`
              : activeEvTrimmed
                ? `ID: ${activeEvTrimmed}`
                : "Selecciona un evento"}
          </span>
        </article>

        <article className="ps-kpi-card ps-kpi-card--success">
          <span className="ps-kpi-card__label">Ingresos aceptados</span>
          <strong className="ps-kpi-card__value">{acceptedCount}</strong>
          <span className="ps-kpi-card__meta">
            {activeEvTrimmed
              ? `${acceptedInActiveEvent} en este evento · Paso autorizado`
              : "Pases verificados en bitácora"}
          </span>
        </article>

        <article className="ps-kpi-card ps-kpi-card--danger">
          <span className="ps-kpi-card__label">Rechazos / Alertas</span>
          <strong className="ps-kpi-card__value">{rejectedCount}</strong>
          <span className="ps-kpi-card__meta">
            {activeEvTrimmed
              ? `${rejectedInActiveEvent} en este evento · Duplicados / Fraude`
              : "Intentos bloqueados en puerta"}
          </span>
        </article>

        <article
          className={`ps-kpi-card ${
            mode === "gateway" ? "ps-kpi-card--gold" : "ps-kpi-card--cyan"
          }`}
        >
          <span className="ps-kpi-card__label">Estado del lector</span>
          <strong className="ps-kpi-card__value ent-kpi-reader-val">
            {mode === "simulation"
              ? "Simulación Interactiva"
              : "Gateway KrakenD"}
          </strong>
          <span className="ps-kpi-card__meta">
            {inputMethod === "camera"
              ? isCameraBusy
                ? "Cámara QR escaneando en vivo"
                : "Visor de cámara QR seleccionado"
              : "Lector rápido / manual · Firma SHA-256"}
          </span>
        </article>
      </div>

      {/* 4. ESTACIÓN DE TORNIQUETE EN 2 COLUMNAS EQUILIBRADAS */}
      <div className="ent-station-grid">
        {/* COLUMNA IZQUIERDA: CONTEXTO + LECTOR QR + SIMULADOR DE 1 CLIC */}
        <div className="ent-station-left">
          <div className="ps-surface-card ent-terminal-card">
            <div className="ent-card-head">
              <div>
                <span className="ent-section-kicker">
                  Puesto operativo · Torniquete
                </span>
                <h2 className="ent-card-title">
                  Configuración de Puerta y Lector QR
                </h2>
              </div>
              <span
                className={`ps-badge ${
                  selectedEventInfo?.estado === "activo" &&
                  activeVisual?.isTodayBogota
                    ? "ps-badge--success"
                    : selectedEventInfo && !activeVisual?.isTodayBogota
                      ? "ps-badge--warning"
                      : "ps-badge--brand"
                }`}
              >
                {selectedEventInfo?.estado === "activo" &&
                activeVisual?.isTodayBogota
                  ? "Sala habilitada HOY"
                  : selectedEventInfo &&
                      selectedEventInfo.estado !== "activo"
                    ? `Evento ${selectedEventInfo.estado}`
                    : selectedEventInfo
                      ? "Función fuera de fecha hoy"
                      : "Terminal en línea"}
              </span>
            </div>

            <form
              className="ent-form"
              onSubmit={handleValidateSubmit}
              noValidate
            >
              {/* Selector de Evento + Puerta con Chips Rápidos */}
              <div className="ent-context-section">
                <div className="ent-field">
                  <div className="ent-field__label-row">
                    <label
                      className="ent-label"
                      htmlFor={
                        eventos.length > 0 && !useManualEventInput
                          ? eventoSelectId
                          : eventoManualId
                      }
                    >
                      Evento asignado al torniquete
                    </label>
                    {useManualEventInput && eventos.length > 0 && (
                      <button
                        type="button"
                        className="ent-inline-link"
                        onClick={() => {
                          setUseManualEventInput(false);
                          if (!eventos.some((ev) => ev.id === eventoId)) {
                            const todayEv = eventos.find(
                              (ev) =>
                                ev.estado === "activo" &&
                                getEventVisual(ev).isTodayBogota,
                            );
                            setEventoId((todayEv ?? eventos[0]).id);
                          }
                        }}
                      >
                        Volver a lista de cartelera
                      </button>
                    )}
                  </div>

                  {eventos.length > 0 && !useManualEventInput ? (
                    <select
                      id={eventoSelectId}
                      value={selectValue}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === MANUAL_EVENT_OPTION) {
                          setUseManualEventInput(true);
                        } else {
                          setUseManualEventInput(false);
                          setEventoId(val);
                          revalidateIfNeeded({
                            eventoId: val,
                            puerta,
                            codigoQr,
                          });
                        }
                      }}
                      aria-invalid={Boolean(fieldErrors.eventoId)}
                    >
                      {eventos.map((ev) => {
                        const vis = getEventVisual(ev);
                        const prefix =
                          ev.estado && ev.estado !== "activo"
                            ? `[${ev.estado.toUpperCase()}]`
                            : vis.isTodayBogota
                              ? `[HOY · ${vis.timeBogota}]`
                              : `[${vis.dateBadge}]`;
                        return (
                          <option key={ev.id} value={ev.id}>
                            {prefix} {ev.nombre} — {ev.recinto ?? ev.id}
                          </option>
                        );
                      })}
                      <option value={MANUAL_EVENT_OPTION}>
                        Otro evento (ingresar ID manualmente)…
                      </option>
                    </select>
                  ) : (
                    <input
                      id={eventoManualId}
                      type="text"
                      className="ent-mono-input"
                      value={eventoId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEventoId(val);
                        revalidateIfNeeded({
                          eventoId: val,
                          puerta,
                          codigoQr,
                        });
                      }}
                      placeholder="Ej. evt-hoy-filarmonica"
                      autoComplete="off"
                      aria-invalid={Boolean(fieldErrors.eventoId)}
                    />
                  )}

                  {fieldErrors.eventoId ? (
                    <p className="ent-field-error" role="alert">
                      {fieldErrors.eventoId}
                    </p>
                  ) : eventosLoading ? (
                    <p className="ent-field-hint">
                      Consultando espectáculos programados…
                    </p>
                  ) : eventosError ? (
                    <p className="ent-field-hint">{eventosError}</p>
                  ) : selectedEventInfo && activeVisual ? (
                    <div className="ent-event-strip">
                      <span
                        className={`ps-badge ${
                          selectedEventInfo.estado !== "activo"
                            ? "ps-badge--danger"
                            : activeVisual.isTodayBogota
                              ? "ps-badge--today"
                              : "ps-badge--neutral"
                        }`}
                      >
                        {activeVisual.isTodayBogota &&
                        selectedEventInfo.estado === "activo"
                          ? "FUNCIÓN DE HOY"
                          : activeVisual.dateBadge}
                      </span>
                      <span className="ent-event-strip__meta">
                        {selectedEventInfo.recinto ?? "Recinto oficial"} ·{" "}
                        <code>{selectedEventInfo.id}</code>
                      </span>
                    </div>
                  ) : null}
                </div>

                {/* Puerta Presets + Input Editable */}
                <div className="ent-field">
                  <div className="ent-field__label-row">
                    <label className="ent-label" htmlFor={puertaInputId}>
                      Puerta / Torniquete activo
                    </label>
                    <span className="ent-field-subtle">
                      Selección rápida o personalizada
                    </span>
                  </div>

                  <div
                    className="ent-gate-chips"
                    role="group"
                    aria-label="Accesos rápidos de puerta"
                  >
                    {GATE_PRESETS.map((preset) => {
                      const isSelected = puerta.trim() === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          className={`ent-gate-chip ${
                            isSelected ? "is-selected" : ""
                          }`}
                          aria-pressed={isSelected}
                          onClick={() => {
                            setPuerta(preset);
                            revalidateIfNeeded({
                              eventoId,
                              puerta: preset,
                              codigoQr,
                            });
                          }}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>

                  <input
                    id={puertaInputId}
                    type="text"
                    value={puerta}
                    maxLength={MAX_PUERTA}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPuerta(val);
                      revalidateIfNeeded({
                        eventoId,
                        puerta: val,
                        codigoQr,
                      });
                    }}
                    placeholder="Principal"
                    autoComplete="off"
                    aria-invalid={Boolean(fieldErrors.puerta)}
                  />
                  {fieldErrors.puerta && (
                    <p className="ent-field-error" role="alert">
                      {fieldErrors.puerta}
                    </p>
                  )}
                </div>
              </div>

              {/* Subnav Método de Lectura */}
              <div className="ent-reader-section">
                <div className="ent-reader-toolbar">
                  <div
                    className="ps-subnav"
                    role="tablist"
                    aria-label="Método de lectura QR"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inputMethod === "manual"}
                      className={`ps-subnav__btn ${
                        inputMethod === "manual" ? "is-active" : ""
                      }`}
                      onClick={() => handleInputMethodChange("manual")}
                    >
                      Lector Rápido / Manual
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inputMethod === "camera"}
                      className={`ps-subnav__btn ${
                        inputMethod === "camera" ? "is-active" : ""
                      }`}
                      onClick={() => handleInputMethodChange("camera")}
                    >
                      Escáner de Cámara QR
                    </button>
                  </div>

                  {inputMethod === "camera" && (
                    <div className="ent-camera-controls">
                      {!isCameraBusy ? (
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          onClick={() => void startCamera(facingMode)}
                        >
                          {cameraStatus === "captured"
                            ? "Escanear otro QR"
                            : "Iniciar cámara"}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="ps-btn ps-btn--secondary ps-btn--sm"
                            onClick={handleSwitchCamera}
                            disabled={cameraStatus === "requesting"}
                          >
                            Cambiar lente
                          </button>
                          <button
                            type="button"
                            className="ps-btn ps-btn--danger ps-btn--sm"
                            onClick={handleCancelCamera}
                          >
                            Detener
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Superficie de Cámara (solo cuando está seleccionada la pestaña Cámara) */}
                {inputMethod === "camera" && (
                  <div
                    className={`ent-camera-stage ${
                      scanAckPulse ? "ent-camera-stage--ack" : ""
                    }`}
                    data-camera-status={cameraStatus}
                  >
                    <video
                      ref={videoRef}
                      className={`ent-camera-video ${
                        cameraStatus === "scanning" ? "is-visible" : ""
                      }`}
                      playsInline
                      muted
                      aria-label="Visor de cámara para escaneo de código QR"
                    />

                    <div
                      className={`ent-reticle ${
                        cameraStatus === "scanning"
                          ? "ent-reticle--scanning"
                          : cameraStatus === "captured"
                            ? "ent-reticle--captured"
                            : ""
                      }`}
                      aria-hidden="true"
                    >
                      <span className="ent-reticle__corner ent-reticle__corner--tl" />
                      <span className="ent-reticle__corner ent-reticle__corner--tr" />
                      <span className="ent-reticle__corner ent-reticle__corner--bl" />
                      <span className="ent-reticle__corner ent-reticle__corner--br" />
                      {cameraStatus === "scanning" && (
                        <span className="ent-reticle__laser" />
                      )}
                    </div>

                    <div className="ent-camera-overlay">
                      <span
                        className={`ps-badge ${
                          cameraStatus === "scanning"
                            ? "ps-badge--brand"
                            : cameraStatus === "captured"
                              ? "ps-badge--success"
                              : cameraStatus === "denied" ||
                                  cameraStatus === "error" ||
                                  cameraStatus === "unsupported"
                                ? "ps-badge--danger"
                                : "ps-badge--neutral"
                        }`}
                      >
                        {cameraStatus === "scanning"
                          ? "Escaneando en vivo"
                          : cameraStatus === "requesting"
                            ? "Solicitando permiso…"
                            : cameraStatus === "captured"
                              ? "QR capturado"
                              : cameraStatus === "denied"
                                ? "Permiso denegado"
                                : cameraStatus === "unsupported"
                                  ? "Cámara no disponible"
                                  : cameraStatus === "error"
                                    ? "Error óptico"
                                    : "Cámara en espera"}
                      </span>
                      <p className="ent-camera-msg">{cameraMessage}</p>
                      {(cameraStatus === "unsupported" ||
                        cameraStatus === "denied" ||
                        cameraStatus === "error") && (
                        <button
                          type="button"
                          className="ps-btn ps-btn--glass ps-btn--sm"
                          onClick={() => handleInputMethodChange("manual")}
                        >
                          Usar Lector Rápido / Manual
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Campo de Código QR Firmado */}
                <div className="ent-field">
                  <div className="ent-field__label-row">
                    <label className="ent-label" htmlFor={qrInputId}>
                      Código QR firmado (<code>boletaUuid.firmaSha256</code>)
                    </label>
                    {codigoQr.length > 0 && (
                      <button
                        type="button"
                        className="ent-inline-link"
                        onClick={() => {
                          setCodigoQr("");
                          setTaquillaHandoff(null);
                          revalidateIfNeeded({
                            eventoId,
                            puerta,
                            codigoQr: "",
                          });
                        }}
                      >
                        Limpiar lector
                      </button>
                    )}
                  </div>

                  <textarea
                    id={qrInputId}
                    rows={2}
                    className="ent-qr-textarea"
                    value={codigoQr}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCodigoQr(val);
                      revalidateIfNeeded({
                        eventoId,
                        puerta,
                        codigoQr: val,
                      });
                    }}
                    placeholder="Pega el token QR firmado (ej. a1b2c3d4-...0001.9f86d081...) o usa pistola lectora USB"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={Boolean(fieldErrors.codigoQr)}
                  />

                  {fieldErrors.codigoQr ? (
                    <p className="ent-field-error" role="alert">
                      {fieldErrors.codigoQr}
                    </p>
                  ) : codigoQr.trim().length > 0 ? (
                    <div className="ent-qr-inspector">
                      {detectedQrUuid ? (
                        <span className="ps-badge ps-badge--brand">
                          Boleta: {shortUuid(detectedQrUuid)}
                        </span>
                      ) : (
                        <span className="ps-badge ps-badge--warning">
                          UUID no estándar
                        </span>
                      )}
                      <span
                        className={`ps-badge ${
                          qrHasDotSignature
                            ? "ps-badge--success"
                            : "ps-badge--danger"
                        }`}
                      >
                        {qrHasDotSignature
                          ? "Estructura con firma detectada"
                          : "Sin segmento de firma (.hash)"}
                      </span>
                    </div>
                  ) : (
                    <p className="ent-field-hint">
                      Compatible con pistola láser HID, envío directo desde
                      Taquilla o selección de fila simulada.
                    </p>
                  )}
                </div>

                <button
                  ref={validateBtnRef}
                  type="submit"
                  className="ps-btn ps-btn--primary ent-submit-btn"
                  disabled={isValidating}
                >
                  <svg
                    width="19"
                    height="19"
                    viewBox="0 0 24 24"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"
                      stroke="currentColor"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                    />
                    <path
                      d="m9 12 2 2 4-4"
                      stroke="currentColor"
                      strokeWidth="2.1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {isValidating
                    ? "Validando pase en torniquete…"
                    : "Validar Ingreso en Torniquete"}
                </button>
              </div>
            </form>
          </div>

          {/* BANDEJA INTERACTIVA: SIMULADOR RÁPIDO DE ASISTENTES EN FILA */}
          {mode === "simulation" && (
            <section
              className="ps-surface-card ent-sim-card"
              aria-label="Simulador rápido de asistentes en fila"
            >
              <div className="ent-card-head">
                <div>
                  <span className="ent-section-kicker">
                    Modo Simulación · Pruebas en 1 clic
                  </span>
                  <h3 className="ent-card-title">
                    Simulador Rápido de Asistentes en Fila
                  </h3>
                </div>
                <span className="ps-badge ps-badge--brand">
                  {simLoading
                    ? "Sincronizando…"
                    : `${simBoletas.length} boletas en padrón`}
                </span>
              </div>

              <p className="ent-sim-intro">
                Selecciona cualquier asistente de la fila para firmar su boleta
                real con <code>signTicketCode()</code> y probar al instante los
                dictámenes del torniquete sin copiar hashes manualmente:
              </p>

              <div className="ent-sim-list">
                {simulatorScenarios.map((scenario) => (
                  <article
                    key={scenario.id}
                    className={`ent-sim-item ${
                      !scenario.available ? "is-disabled" : ""
                    }`}
                  >
                    <div className="ent-sim-item__main">
                      <div className="ent-sim-item__top">
                        <span
                          className={`ps-badge ps-badge--${scenario.badgeTone}`}
                        >
                          {scenario.badge}
                        </span>
                        <code className="ent-sim-item__code">
                          {scenario.ticketMeta}
                        </code>
                      </div>
                      <h4 className="ent-sim-item__title">{scenario.title}</h4>
                      <p className="ent-sim-item__sub">
                        {scenario.available
                          ? scenario.subtitle
                          : (scenario.emptyHint ?? scenario.subtitle)}
                      </p>
                    </div>

                    <div className="ent-sim-item__actions">
                      <button
                        type="button"
                        className="ps-btn ps-btn--primary ps-btn--sm"
                        disabled={!scenario.available || isValidating}
                        onClick={() => handleRunScenario(scenario)}
                      >
                        Validar ya
                      </button>
                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm"
                        disabled={!scenario.available || isValidating}
                        onClick={() => handlePreloadScenario(scenario)}
                      >
                        Cargar QR
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* COLUMNA DERECHA: SEMÁFORO / DICTAMEN DE TORNIQUETE DE ALTO IMPACTO */}
        <aside
          className={`ps-surface-card ent-verdict ent-verdict--${verdict.kind}`}
          aria-label="Semáforo y dictamen de torniquete"
          aria-live="polite"
        >
          {verdict.kind === "idle" ? (
            <div className="ent-verdict__standby">
              <div className="ent-semaphore-bar" aria-hidden="true">
                <span className="ent-lamp ent-lamp--ready" />
                <span className="ent-lamp" />
                <span className="ent-lamp" />
              </div>

              <span className="ps-badge ps-badge--brand">
                TORNIQUETE EN ESPERA · PUERTA {activeGateDisplay.toUpperCase()}
              </span>

              <h2 className="ent-verdict__standby-title">
                Listo para lectura de pase QR
              </h2>

              <p className="ent-verdict__standby-copy">
                Presenta un código QR firmado en el lector o elige un escenario
                del simulador de fila para emitir el dictamen inmediato de
                acceso.
              </p>

              <ul className="ent-standby-checklist">
                <li>
                  <span className="ent-check-dot" aria-hidden="true" />
                  <span>
                    Verificación criptográfica de autenticidad{" "}
                    <strong>HMAC / SHA-256</strong>
                  </span>
                </li>
                <li>
                  <span className="ent-check-dot" aria-hidden="true" />
                  <span>
                    Bloqueo instantáneo de <strong>doble ingreso</strong> con
                    registro de primera puerta
                  </span>
                </li>
                <li>
                  <span className="ent-check-dot" aria-hidden="true" />
                  <span>
                    Cruce en vivo con alertas de{" "}
                    <strong>reventa sospechosa</strong> en Auditoría
                  </span>
                </li>
              </ul>
            </div>
          ) : verdict.kind === "accepted" ? (
            <div
              key={`accepted-${verdict.seq}`}
              className="ent-verdict__active ent-verdict__active--enter"
            >
              <div className="ent-verdict-banner ent-verdict-banner--accepted">
                <div className="ent-verdict-banner__icon" aria-hidden="true">
                  <svg width="34" height="34" viewBox="0 0 24 24" fill="none">
                    <circle
                      cx="12"
                      cy="12"
                      r="9.5"
                      stroke="currentColor"
                      strokeWidth="2.2"
                    />
                    <path
                      d="m8 12.3 2.7 2.7 5.5-5.8"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <div className="ent-verdict-banner__copy">
                  <span className="ent-verdict-banner__kicker">
                    HTTP 200 · LECTURA #{String(verdict.seq).padStart(2, "0")}
                  </span>
                  <h2 className="ent-verdict-banner__title">PASE AUTORIZADO</h2>
                  <p className="ent-verdict-banner__sub">
                    Habilita el paso del asistente por el torniquete{" "}
                    <strong>{verdict.data.puerta}</strong>
                  </p>
                </div>
              </div>

              <div className="ent-verdict-content">
                <dl className="ent-meta-grid">
                  {verdict.ownerLabel && (
                    <div className="ent-meta-item ent-meta-item--full">
                      <dt>Titular registrado</dt>
                      <dd>{verdict.ownerLabel}</dd>
                    </div>
                  )}
                  <div className="ent-meta-item">
                    <dt>Código de boleta</dt>
                    <dd
                      className="ent-mono"
                      title={verdict.data.boletaCodigo}
                    >
                      {shortUuid(verdict.data.boletaCodigo, 10, 6)}
                    </dd>
                  </div>
                  <div className="ent-meta-item">
                    <dt>Puerta validada</dt>
                    <dd>
                      <span className="ps-badge ps-badge--success">
                        {verdict.data.puerta}
                      </span>
                    </dd>
                  </div>
                  <div className="ent-meta-item">
                    <dt>Evento</dt>
                    <dd>
                      {eventosById.get(verdict.data.eventoId)?.nombre ??
                        verdict.data.eventoId}
                    </dd>
                  </div>
                  <div className="ent-meta-item">
                    <dt>Hora de registro</dt>
                    <dd className="ent-tabular">
                      {formatDateTime(verdict.data.registradoEn)}
                    </dd>
                  </div>
                  <div className="ent-meta-item ent-meta-item--full">
                    <dt>ID de transacción de acceso</dt>
                    <dd className="ent-mono" title={verdict.data.accesoId}>
                      {verdict.data.accesoId}
                    </dd>
                  </div>
                </dl>

                <div className="ent-verdict-actions">
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary"
                    disabled={isValidating}
                    onClick={() =>
                      void executeValidation({
                        eventoId: verdict.data.eventoId,
                        puerta: verdict.data.puerta,
                        codigoQr: verdict.codigoQr,
                      })
                    }
                  >
                    Re-escanear mismo QR (probar doble ingreso)
                  </button>

                  <button
                    type="button"
                    className="ps-btn ps-btn--primary"
                    onClick={() =>
                      navigateToRoute("auditor", {
                        boleta: verdict.data.boletaCodigo,
                      })
                    }
                  >
                    Inspeccionar boleta en Auditoría →
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div
              key={`rejected-${verdict.seq}`}
              className="ent-verdict__active ent-verdict__active--enter"
            >
              <div className="ent-verdict-banner ent-verdict-banner--rejected">
                <div className="ent-verdict-banner__icon" aria-hidden="true">
                  <svg width="34" height="34" viewBox="0 0 24 24" fill="none">
                    <circle
                      cx="12"
                      cy="12"
                      r="9.5"
                      stroke="currentColor"
                      strokeWidth="2.2"
                    />
                    <path
                      d="m15 9-6 6M9 9l6 6"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </div>
                <div className="ent-verdict-banner__copy">
                  <span className="ent-verdict-banner__kicker">
                    {verdict.status !== null
                      ? `HTTP ${verdict.status}`
                      : "ERROR DE RED"}
                    {verdict.code ? ` · ${verdict.code.toUpperCase()}` : ""} ·
                    LECTURA #{String(verdict.seq).padStart(2, "0")}
                  </span>
                  <h2 className="ent-verdict-banner__title">ACCESO DENEGADO</h2>
                  <p className="ent-verdict-banner__sub">{verdict.title}</p>
                </div>
              </div>

              <div className="ent-verdict-content">
                <p className="ent-rejection-summary">{verdict.summary}</p>

                {/* Caja Destacada: Ingreso Previo Detectado (409 boleta_ya_usada) */}
                {verdict.priorEntry && (
                  <div className="ent-prior-box" role="alert">
                    <div className="ent-prior-box__title">
                      <svg
                        width="17"
                        height="17"
                        viewBox="0 0 24 24"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M12 8v4l2.5 2.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span>Ingreso Previo Detectado</span>
                    </div>
                    <p className="ent-prior-box__detail">
                      Primer ingreso registrado en{" "}
                      <strong>
                        Puerta {verdict.priorEntry.puerta ?? "No reportada"}
                      </strong>
                      {verdict.priorEntry.registradoEn
                        ? ` el ${formatDateTime(verdict.priorEntry.registradoEn)}`
                        : ""}
                      .
                    </p>
                  </div>
                )}

                {/* Información contextual extra cuando es de otro evento o fuera de fecha */}
                {(verdict.eventoBoleta || verdict.fechaEvento) && (
                  <div className="ent-context-alert">
                    {verdict.eventoBoleta && (
                      <p>
                        Evento real de la boleta:{" "}
                        <strong>
                          {eventosById.get(verdict.eventoBoleta)?.nombre ??
                            verdict.eventoBoleta}
                        </strong>{" "}
                        (<code>{verdict.eventoBoleta}</code>)
                      </p>
                    )}
                    {verdict.fechaEvento && (
                      <p>
                        Fecha programada del evento:{" "}
                        <strong>{formatDateTime(verdict.fechaEvento)}</strong>
                      </p>
                    )}
                  </div>
                )}

                {/* Recomendación operativa al personal de puerta */}
                <div className="ent-operator-protocol">
                  <span className="ent-operator-protocol__label">
                    Protocolo para personal de puerta
                  </span>
                  <p>{verdict.hint}</p>
                </div>

                <dl className="ent-meta-grid">
                  {verdict.boletaCodigo && (
                    <div className="ent-meta-item">
                      <dt>Boleta</dt>
                      <dd className="ent-mono" title={verdict.boletaCodigo}>
                        {shortUuid(verdict.boletaCodigo, 10, 6)}
                      </dd>
                    </div>
                  )}
                  <div className="ent-meta-item">
                    <dt>Motivo técnico</dt>
                    <dd className="ent-mono">
                      {verdict.code ?? "error_validacion"}
                    </dd>
                  </div>
                  <div className="ent-meta-item">
                    <dt>Torniquete</dt>
                    <dd>{verdict.puerta}</dd>
                  </div>
                  <div className="ent-meta-item">
                    <dt>Hora del intento</dt>
                    <dd className="ent-tabular">
                      {formatDateTime(verdict.occurredAt)}
                    </dd>
                  </div>
                </dl>

                <div className="ent-verdict-actions">
                  {verdict.boletaCodigo && (
                    <button
                      type="button"
                      className="ps-btn ps-btn--primary"
                      onClick={() =>
                        navigateToRoute("auditor", {
                          boleta: verdict.boletaCodigo as string,
                        })
                      }
                    >
                      Inspeccionar boleta en Auditoría →
                    </button>
                  )}
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary"
                    onClick={() => {
                      setCodigoQr("");
                      setVerdict({ kind: "idle" });
                    }}
                  >
                    Limpiar y atender siguiente
                  </button>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* 5. REGISTRO INFERIOR DE INTENTOS RECIENTES (GET /accesos) */}
      <section
        className="ps-surface-card ent-history-card"
        aria-label="Registro reciente de intentos de acceso"
      >
        <div className="ent-history-head">
          <div>
            <span className="ent-section-kicker">Bitácora de Torniquetes</span>
            <h2 className="ent-card-title">
              Intentos Recientes en Control de Puerta
            </h2>
          </div>

          <div className="ent-history-head__right">
            <span className="ps-badge ps-badge--neutral">
              {historyTotal} {historyTotal === 1 ? "intento" : "intentos"}
            </span>
            <button
              type="button"
              className="ps-btn ps-btn--secondary ps-btn--sm"
              onClick={() => void loadHistory(appliedFilters, pagina, tamano)}
              disabled={historyLoading}
            >
              {historyLoading ? "Actualizando…" : "Refrescar tabla"}
            </button>
          </div>
        </div>

        {/* Barra de Filtros Limpios */}
        <div className="ent-filters-bar">
          <div className="ent-filters-bar__pills">
            {activeEvTrimmed && (
              <button
                type="button"
                className={`ent-event-chip ${
                  isCurrentEventFiltered ? "is-active" : ""
                }`}
                aria-pressed={isCurrentEventFiltered}
                onClick={handleToggleCurrentEventFilter}
              >
                {isCurrentEventFiltered ? "✓ " : ""}Solo este evento
              </button>
            )}

            <div
              className="ps-subnav"
              role="group"
              aria-label="Filtrar por resultado"
            >
              <button
                type="button"
                className={`ps-subnav__btn ${
                  appliedFilters.resultado === "" ? "is-active" : ""
                }`}
                onClick={() => handleResultFilterChange("")}
              >
                Todos
              </button>
              <button
                type="button"
                className={`ps-subnav__btn ${
                  appliedFilters.resultado === "aceptado" ? "is-active" : ""
                }`}
                onClick={() => handleResultFilterChange("aceptado")}
              >
                Aceptados
              </button>
              <button
                type="button"
                className={`ps-subnav__btn ${
                  appliedFilters.resultado === "rechazado" ? "is-active" : ""
                }`}
                onClick={() => handleResultFilterChange("rechazado")}
              >
                Rechazados
              </button>
            </div>
          </div>

          <form
            className="ent-filters-bar__search"
            onSubmit={handleBoletaSearchSubmit}
          >
            <div className="ent-search-box">
              <label className="ent-sr-only" htmlFor={filterBoletaId}>
                Buscar por código exacto de boleta
              </label>
              <input
                id={filterBoletaId}
                type="search"
                className="ent-mono-input"
                value={draftBoletaSearch}
                onChange={(e) => setDraftBoletaSearch(e.target.value)}
                placeholder="Buscar UUID exacto de boleta…"
                autoComplete="off"
              />
              <button
                type="submit"
                className="ps-btn ps-btn--secondary ps-btn--sm"
              >
                Filtrar
              </button>
            </div>

            <div className="ent-size-box">
              <label className="ent-size-label" htmlFor={filterTamanoId}>
                Filas
              </label>
              <select
                id={filterTamanoId}
                value={tamano}
                onChange={(e) => {
                  const nextSize = Number(e.target.value);
                  if (Number.isInteger(nextSize) && nextSize >= 1) {
                    setTamano(nextSize);
                    setPagina(1);
                  }
                }}
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
              </select>
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                className="ps-btn ps-btn--secondary ps-btn--sm"
                onClick={handleClearAllFilters}
              >
                Limpiar filtros
              </button>
            )}
          </form>
        </div>

        {/* Tabla Moderna de Accesos */}
        <div className="ent-table-container" aria-busy={historyLoading}>
          {historyError ? (
            <div className="ent-empty-state ent-empty-state--error" role="alert">
              <p className="ent-empty-state__title">
                No fue posible consultar los intentos recientes
              </p>
              <p className="ent-empty-state__copy">{historyError}</p>
              <button
                type="button"
                className="ps-btn ps-btn--secondary ps-btn--sm"
                onClick={() => void loadHistory(appliedFilters, pagina, tamano)}
              >
                Reintentar consulta
              </button>
            </div>
          ) : historyLoading && historyItems.length === 0 ? (
            <div className="ent-empty-state">
              <p className="ent-empty-state__copy">
                Cargando bitácora de lecturas en puerta…
              </p>
            </div>
          ) : historyItems.length === 0 ? (
            <div className="ent-empty-state">
              <p className="ent-empty-state__title">
                {hasActiveFilters
                  ? "Sin registros para los filtros seleccionados"
                  : "Aún no se han registrado lecturas en puerta"}
              </p>
              <p className="ent-empty-state__copy">
                {hasActiveFilters
                  ? "Limpia los filtros activos para inspeccionar todos los intentos del recinto."
                  : "Cada validación aprobada o denegada aparecerá aquí en orden cronológico inverso."}
              </p>
            </div>
          ) : (
            <div className="ent-table-scroll">
              <table className="ent-table">
                <thead>
                  <tr>
                    <th scope="col">Hora</th>
                    <th scope="col">Dictamen</th>
                    <th scope="col">Boleta</th>
                    <th scope="col">Evento</th>
                    <th scope="col">Puerta</th>
                    <th scope="col">Motivo / Detalle</th>
                    <th scope="col" className="ent-th-right">
                      Trazabilidad
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {historyItems.map((item) => {
                    const evObj = eventosById.get(item.eventoId);
                    const canAudit =
                      Boolean(item.boletaCodigo) &&
                      item.boletaCodigo !== "desconocido";
                    return (
                      <tr key={item.id}>
                        <td className="ent-tabular ent-nowrap">
                          {formatDateTime(item.registradoEn)}
                        </td>
                        <td className="ent-nowrap">
                          <span
                            className={`ps-badge ${
                              item.resultado === "aceptado"
                                ? "ps-badge--success"
                                : "ps-badge--danger"
                            }`}
                          >
                            {item.resultado === "aceptado"
                              ? "Aceptado"
                              : "Rechazado"}
                          </span>
                        </td>
                        <td className="ent-nowrap">
                          <code
                            className="ent-code-chip"
                            title={item.boletaCodigo}
                          >
                            {item.boletaCodigo === "desconocido"
                              ? "desconocido"
                              : shortUuid(item.boletaCodigo)}
                          </code>
                        </td>
                        <td>
                          <div className="ent-event-cell">
                            <span className="ent-event-cell__name">
                              {evObj ? evObj.nombre : item.eventoId}
                            </span>
                            {evObj && (
                              <code className="ent-event-cell__id">
                                {item.eventoId}
                              </code>
                            )}
                          </div>
                        </td>
                        <td className="ent-nowrap">
                          <span className="ent-gate-tag">{item.puerta}</span>
                        </td>
                        <td>
                          <span
                            className={
                              item.resultado === "rechazado"
                                ? "ent-motivo-rejected"
                                : "ent-motivo-ok"
                            }
                          >
                            {formatMotivo(item.motivo)}
                          </span>
                        </td>
                        <td className="ent-td-right ent-nowrap">
                          {canAudit ? (
                            <button
                              type="button"
                              className="ps-btn ps-btn--secondary ps-btn--sm"
                              onClick={() =>
                                navigateToRoute("auditor", {
                                  boleta: item.boletaCodigo,
                                })
                              }
                            >
                              Auditar →
                            </button>
                          ) : (
                            <span className="ent-muted-dash">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Paginación */}
        <nav
          className="ent-pagination"
          aria-label="Paginación de intentos de acceso"
        >
          <span className="ent-pagination__info ent-tabular">
            Página <strong>{pagina}</strong> de <strong>{totalPages}</strong> ·{" "}
            {historyTotal} {historyTotal === 1 ? "registro" : "registros"}
          </span>

          <div className="ent-pagination__btns">
            <button
              type="button"
              className="ps-btn ps-btn--secondary ps-btn--sm"
              disabled={pagina <= 1 || historyLoading}
              onClick={() => setPagina((prev) => Math.max(1, prev - 1))}
            >
              ← Anterior
            </button>
            <button
              type="button"
              className="ps-btn ps-btn--secondary ps-btn--sm"
              disabled={pagina >= totalPages || historyLoading}
              onClick={() =>
                setPagina((prev) => Math.min(totalPages, prev + 1))
              }
            >
              Siguiente →
            </button>
          </div>
        </nav>
      </section>
    </section>
  );
}
