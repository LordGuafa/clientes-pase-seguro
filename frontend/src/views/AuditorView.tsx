import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  isApiError,
  subscribeSimulationChanges,
  type Acceso,
  type Boleta,
  type DemoViewProps,
  type EstadoAccesoBoleta,
  type EstadoBoleta,
  type EstadoReventa,
  type Evento,
  type PaginaAccesos,
  type PaginaEventos,
  type ResultadoAcceso,
  type Reventa,
} from "../api";
import {
  DEMO_BUYER_PROFILES,
  HERO_BANNER_ASSET,
  formatCop,
  getEventVisual,
  shortUuid,
} from "../eventMedia";
import { navigateToRoute, parseHashQueryParams } from "../routing";
import "./AuditorView.css";

type AuditorTab = "reventas" | "accesos";
type FiltroSospechosa = "todas" | "marcadas" | "sin_marca";
type FiltroResultado = "todos" | ResultadoAcceso;

interface ReventasFilters {
  vendedorId: string;
  boletaCodigo: string;
  marcaSospechosa: FiltroSospechosa;
}

interface AccesosFilters {
  eventoId: string;
  boletaCodigo: string;
  resultado: FiltroResultado;
}

interface ExecutiveSummary {
  totalReventas: number;
  sospechosasCount: number;
  completadasCount: number;
  volumenCompletadas: number;
  totalAccesos: number;
  aceptadosCount: number;
  rechazadosCount: number;
  recentReventas: Reventa[];
  recentAccesos: Acceso[];
}

type SelectedRecord =
  | { kind: "reventa"; item: Reventa }
  | { kind: "acceso"; item: Acceso };

interface TicketDossier {
  codigo: string;
  validUuid: boolean;
  loading: boolean;
  boleta: Boleta | null;
  boletaNotFound: boolean;
  estadoAcceso: EstadoAccesoBoleta | null;
  reventas: Reventa[];
  accesos: Acceso[];
  totalAccesos: number;
  errorMessage: string | null;
}

type TimelineItem =
  | {
      id: string;
      kind: "reventa";
      timestamp: string;
      sortMs: number;
      reventa: Reventa;
    }
  | {
      id: string;
      kind: "acceso";
      timestamp: string;
      sortMs: number;
      acceso: Acceso;
    };

interface MotivoMeta {
  label: string;
  badgeVariant: "danger" | "warning" | "neutral" | "brand";
  explanation: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LEGAL_RESALE_CAP_PCT = 110;
const DEFAULT_PAGE_SIZE = 20;
const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;
const MANUAL_EVENT_OPTION = "__manual__";

const DEFAULT_REVENTAS_FILTERS: ReventasFilters = {
  vendedorId: "",
  boletaCodigo: "",
  marcaSospechosa: "todas",
};

const DEFAULT_ACCESOS_FILTERS: AccesosFilters = {
  eventoId: "",
  boletaCodigo: "",
  resultado: "todos",
};

const EMPTY_SUMMARY: ExecutiveSummary = {
  totalReventas: 0,
  sospechosasCount: 0,
  completadasCount: 0,
  volumenCompletadas: 0,
  totalAccesos: 0,
  aceptadosCount: 0,
  rechazadosCount: 0,
  recentReventas: [],
  recentAccesos: [],
};

const ESTADO_REVENTA_META: Record<
  EstadoReventa,
  { label: string; badge: "success" | "danger" | "warning" | "neutral" }
> = {
  completada: { label: "Completada", badge: "success" },
  bloqueada: { label: "Bloqueada", badge: "danger" },
  pendiente: { label: "Pendiente", badge: "warning" },
  cancelada: { label: "Cancelada", badge: "neutral" },
};

const ESTADO_BOLETA_META: Record<
  EstadoBoleta,
  { label: string; badge: "success" | "brand" | "warning" | "neutral" }
> = {
  vendida: { label: "Vendida · Activa", badge: "success" },
  usada: { label: "Usada en puerta", badge: "brand" },
  reservada: { label: "Reservada", badge: "warning" },
  disponible: { label: "Disponible", badge: "neutral" },
};

const MOTIVO_CATALOG: Record<string, MotivoMeta> = {
  boleta_ya_usada: {
    label: "Boleta ya usada",
    badgeVariant: "warning",
    explanation:
      "El código QR ya registró un ingreso previo autorizado y fue rechazado al intentar re-ingresar.",
  },
  boleta_bloqueada: {
    label: "Bloqueada antifraude",
    badgeVariant: "danger",
    explanation:
      "La boleta tiene bloqueo preventivo activo por reventa sospechosa detectada en el mercado secundario.",
  },
  qr_invalido: {
    label: "QR inválido",
    badgeVariant: "danger",
    explanation:
      "La firma criptográfica del QR fue alterada, está truncada o no corresponde a un formato auténtico.",
  },
  fuera_de_fecha: {
    label: "Fuera de fecha",
    badgeVariant: "warning",
    explanation:
      "El evento asociado a la boleta no corresponde a la jornada operativa actual en hora Colombia.",
  },
  boleta_otro_evento: {
    label: "Otro evento",
    badgeVariant: "warning",
    explanation:
      "El pase es válido pero pertenece a un espectáculo distinto al configurado en el torniquete.",
  },
  boleta_inexistente: {
    label: "Boleta inexistente",
    badgeVariant: "danger",
    explanation:
      "El UUID extraído del código QR no existe en el registro maestro de boletería.",
  },
  boleta_no_vendida: {
    label: "Boleta no vendida",
    badgeVariant: "warning",
    explanation:
      "La boleta figura como disponible o con reserva sin pago confirmado.",
  },
  evento_no_disponible: {
    label: "Evento no activo",
    badgeVariant: "neutral",
    explanation:
      "El evento asociado se encuentra cancelado o finalizado para ingreso.",
  },
  acceso_duplicado: {
    label: "Ingreso duplicado",
    badgeVariant: "warning",
    explanation:
      "Se impidió registrar una segunda entrada aceptada sobre la misma boleta.",
  },
};

const KNOWN_ACTOR_NAMES: ReadonlyMap<string, string> = new Map<string, string>([
  ...DEMO_BUYER_PROFILES.map((p): [string, string] => [p.id, p.name]),
  ["comprador-paula", "Paula Rojas"],
  ["comprador-laura", "Laura Méndez"],
  ["comprador-sofia", "Sofía Castro"],
  ["comprador-diego", "Diego Herrera"],
  ["vendedor-sospechoso", "Cuenta en observación"],
]);

const BOGOTA_SHORT_FORMATTER = new Intl.DateTimeFormat("es-CO", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "America/Bogota",
});

const BOGOTA_FULL_FORMATTER = new Intl.DateTimeFormat("es-CO", {
  weekday: "short",
  day: "2-digit",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: "America/Bogota",
});

const BOGOTA_TIME_FORMATTER = new Intl.DateTimeFormat("es-CO", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: "America/Bogota",
});

function isValidUuid(raw: string): boolean {
  return UUID_REGEX.test(raw.trim());
}

function formatBogotaDateTime(iso: string): {
  short: string;
  full: string;
} {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return {
      short: iso || "—",
      full: iso || "Fecha no disponible",
    };
  }
  return {
    short: BOGOTA_SHORT_FORMATTER.format(parsed).replace(".", ""),
    full: `${BOGOTA_FULL_FORMATTER.format(parsed)} (Hora Colombia)`,
  };
}

function formatClockBogota(date: Date): string {
  return `${BOGOTA_TIME_FORMATTER.format(date)} COT`;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (isApiError(err)) {
    return err.mensaje || fallback;
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  if (err && typeof err === "object") {
    const candidate = err as { mensaje?: unknown; message?: unknown };
    if (typeof candidate.mensaje === "string" && candidate.mensaje.trim()) {
      return candidate.mensaje.trim();
    }
    if (typeof candidate.message === "string" && candidate.message.trim()) {
      return candidate.message.trim();
    }
  }
  return fallback;
}

function getMotivoMeta(motivo: string | null): MotivoMeta | null {
  if (!motivo || !motivo.trim()) {
    return null;
  }
  const normalized = motivo.trim().toLowerCase();
  const catalogMatch = MOTIVO_CATALOG[normalized];
  if (catalogMatch) {
    return catalogMatch;
  }
  const readable = normalized
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (ch) => ch.toUpperCase());
  return {
    label: readable,
    badgeVariant: "danger",
    explanation: `Código reportado en bitácora: ${motivo}`,
  };
}

function resolveActorDisplay(actorId: string | null | undefined): {
  id: string;
  name: string | null;
} {
  if (!actorId || !actorId.trim()) {
    return { id: "—", name: null };
  }
  const clean = actorId.trim();
  return {
    id: clean,
    name: KNOWN_ACTOR_NAMES.get(clean) ?? null,
  };
}

function describeSuspicionReason(reventa: Reventa, allTicketReventas?: Reventa[]): string {
  if (reventa.vendedorId === reventa.compradorId) {
    return "Autotransferencia bloqueada: vendedor y comprador coinciden en la misma identidad.";
  }
  if (
    allTicketReventas &&
    allTicketReventas.filter((r) => r.estado === "completada").length >= 2
  ) {
    return "Rotación excesiva: la boleta alcanzó el límite máximo de transferencias permitidas.";
  }
  return "Patrón anómalo antifraude: exceso de reventas en ventana de 24h o rotación bloqueada.";
}

function buildReventasPath(filters: ReventasFilters): string {
  const params = new URLSearchParams();
  const vendedorId = filters.vendedorId.trim();
  const boletaCodigo = filters.boletaCodigo.trim();

  if (vendedorId) {
    params.set("vendedorId", vendedorId);
  }
  if (boletaCodigo) {
    params.set("boletaCodigo", boletaCodigo);
  }
  if (filters.marcaSospechosa === "marcadas") {
    params.set("marcaSospechosa", "true");
  } else if (filters.marcaSospechosa === "sin_marca") {
    params.set("marcaSospechosa", "false");
  }

  const qs = params.toString();
  return qs ? `/reventas?${qs}` : "/reventas";
}

function buildAccesosPath(
  filters: AccesosFilters,
  pagina: number,
  tamano: number,
): string {
  const params = new URLSearchParams();
  const eventoId = filters.eventoId.trim();
  const boletaCodigo = filters.boletaCodigo.trim();

  if (eventoId) {
    params.set("eventoId", eventoId);
  }
  if (boletaCodigo) {
    params.set("boletaCodigo", boletaCodigo);
  }
  if (filters.resultado === "aceptado" || filters.resultado === "rechazado") {
    params.set("resultado", filters.resultado);
  }

  params.set("pagina", String(Math.max(1, Math.trunc(pagina))));
  params.set("tamano", String(Math.min(100, Math.max(1, Math.trunc(tamano)))));

  return `/accesos?${params.toString()}`;
}

interface InitialHashState {
  tab: AuditorTab;
  boleta: string;
  eventoId: string;
}

function readHashState(): InitialHashState {
  const params = parseHashQueryParams();
  const rawTab = params.get("tab")?.trim().toLowerCase();
  const boleta = params.get("boleta")?.trim() ?? "";
  const eventoId = params.get("eventoId")?.trim() ?? "";

  let tab: AuditorTab = "reventas";
  if (rawTab === "accesos") {
    tab = "accesos";
  } else if (rawTab === "reventas") {
    tab = "reventas";
  } else if (eventoId && !boleta) {
    tab = "accesos";
  }

  return { tab, boleta, eventoId };
}

export default function AuditorView({ request, mode }: DemoViewProps) {
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const reventasTabId = `${baseId}-tab-reventas`;
  const accesosTabId = `${baseId}-tab-accesos`;
  const reventasPanelId = `${baseId}-panel-reventas`;
  const accesosPanelId = `${baseId}-panel-accesos`;
  const heroSearchId = `${baseId}-hero-boleta`;
  const inspectorSearchId = `${baseId}-inspector-boleta`;
  const ticketDatalistId = `${baseId}-tickets-list`;
  const sellerDatalistId = `${baseId}-sellers-list`;
  const inspectorHeadingId = `${baseId}-inspector-heading`;

  const initialHash = useMemo(() => readHashState(), []);

  const [activeTab, setActiveTab] = useState<AuditorTab>(initialHash.tab);
  const [syncTick, setSyncTick] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>(() =>
    formatClockBogota(new Date()),
  );

  // --- Executive KPIs & Catalogs ---
  const [summary, setSummary] = useState<ExecutiveSummary>(EMPTY_SUMMARY);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [eventos, setEventos] = useState<Evento[]>([]);

  // --- Reventas Ledger State (Default: TODAS so table is immediately populated) ---
  const [reventasDraft, setReventasDraft] = useState<ReventasFilters>(
    DEFAULT_REVENTAS_FILTERS,
  );
  const [reventasQuery, setReventasQuery] = useState<ReventasFilters>(
    DEFAULT_REVENTAS_FILTERS,
  );
  const [reventas, setReventas] = useState<Reventa[]>([]);
  const [reventasLoading, setReventasLoading] = useState(true);
  const [reventasError, setReventasError] = useState<string | null>(null);

  // --- Accesos Ledger State ---
  const [accesosDraft, setAccesosDraft] = useState<AccesosFilters>(() => ({
    ...DEFAULT_ACCESOS_FILTERS,
    eventoId: initialHash.eventoId,
  }));
  const [accesosQuery, setAccesosQuery] = useState<AccesosFilters>(() => ({
    ...DEFAULT_ACCESOS_FILTERS,
    eventoId: initialHash.eventoId,
  }));
  const [manualEventoInput, setManualEventoInput] = useState(false);
  const [accesosPagina, setAccesosPagina] = useState(1);
  const [accesosTamano, setAccesosTamano] = useState<number>(DEFAULT_PAGE_SIZE);
  const [accesosData, setAccesosData] = useState<PaginaAccesos>({
    items: [],
    total: 0,
    pagina: 1,
    tamano: DEFAULT_PAGE_SIZE,
  });
  const [accesosLoading, setAccesosLoading] = useState(false);
  const [accesosError, setAccesosError] = useState<string | null>(null);

  // --- 360° Inspector State ---
  const [heroSearchInput, setHeroSearchInput] = useState(initialHash.boleta);
  const [inspectorSearchInput, setInspectorSearchInput] = useState("");
  const [inspectedCode, setInspectedCode] = useState<string>(initialHash.boleta);
  const [selectedRecord, setSelectedRecord] = useState<SelectedRecord | null>(
    null,
  );
  const [dossier, setDossier] = useState<TicketDossier | null>(null);
  const [dossierTick, setDossierTick] = useState(0);
  const [copiedUuid, setCopiedUuid] = useState(false);

  // Refs for race-condition protection & accessible focus
  const summarySeqRef = useRef(0);
  const reventasSeqRef = useRef(0);
  const accesosSeqRef = useRef(0);
  const dossierSeqRef = useRef(0);
  const reventasTabRef = useRef<HTMLButtonElement | null>(null);
  const accesosTabRef = useRef<HTMLButtonElement | null>(null);
  const inspectorAsideRef = useRef<HTMLElement | null>(null);

  const eventosById = useMemo(() => {
    const map = new Map<string, Evento>();
    for (const ev of eventos) {
      map.set(ev.id, ev);
    }
    return map;
  }, [eventos]);

  // Subscribe to simulation changes in real time when mode === "simulation"
  useEffect(() => {
    if (mode !== "simulation") {
      return;
    }
    return subscribeSimulationChanges(() => {
      setSyncTick((prev) => prev + 1);
    });
  }, [mode]);

  // Sync deep links (?boleta=... & ?tab=reventas|accesos & ?eventoId=...) on hashchange
  useEffect(() => {
    const handleHashChange = () => {
      const next = readHashState();
      const params = parseHashQueryParams();
      if (params.has("tab")) {
        setActiveTab(next.tab);
      }
      if (next.eventoId) {
        setActiveTab("accesos");
        setAccesosDraft((prev) => ({ ...prev, eventoId: next.eventoId }));
        setAccesosQuery((prev) => ({ ...prev, eventoId: next.eventoId }));
        setAccesosPagina(1);
      }
      if (next.boleta) {
        setHeroSearchInput(next.boleta);
        setSelectedRecord(null);
        setInspectedCode(next.boleta);
      }
    };

    window.addEventListener("hashchange", handleHashChange);
    return () => {
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, []);

  // Reset contextual selections when switching between simulation and gateway
  useEffect(() => {
    const currentBoletaFromHash = parseHashQueryParams().get("boleta")?.trim() ?? "";
    setSelectedRecord(null);
    if (!currentBoletaFromHash) {
      setInspectedCode("");
      setDossier(null);
    }
  }, [mode]);

  // 1. Load Executive Summary (GET /reventas + GET /accesos?pagina=1&tamano=20 + GET /eventos)
  useEffect(() => {
    let cancelled = false;
    const seq = ++summarySeqRef.current;
    setSummaryLoading(true);

    void Promise.allSettled([
      request<Reventa[]>("/reventas", { method: "GET" }),
      request<PaginaAccesos>("/accesos?pagina=1&tamano=20", { method: "GET" }),
      request<PaginaEventos>("/eventos?limit=50&offset=0", { method: "GET" }),
    ]).then(async ([revRes, accRes, evRes]) => {
      if (cancelled || seq !== summarySeqRef.current) {
        return;
      }

      const allReventas =
        revRes.status === "fulfilled" && Array.isArray(revRes.value)
          ? revRes.value
          : [];

      const sospechosasCount = allReventas.filter((r) => r.marcaSospechosa).length;
      const completadas = allReventas.filter((r) => r.estado === "completada");
      const volumenCompletadas = completadas.reduce(
        (acc, item) => acc + (Number.isFinite(item.precio) ? item.precio : 0),
        0,
      );

      let totalAccesos = 0;
      let aceptadosCount = 0;
      let rechazadosCount = 0;
      let recentAccesos: Acceso[] = [];

      if (accRes.status === "fulfilled" && accRes.value && Array.isArray(accRes.value.items)) {
        recentAccesos = accRes.value.items;
        totalAccesos =
          typeof accRes.value.total === "number" && accRes.value.total >= 0
            ? accRes.value.total
            : recentAccesos.length;

        aceptadosCount = recentAccesos.filter((a) => a.resultado === "aceptado").length;
        rechazadosCount = recentAccesos.filter((a) => a.resultado === "rechazado").length;

        // If total exceeds initial page of 20, fetch exact accepted/rejected totals cleanly
        if (totalAccesos > recentAccesos.length) {
          const [okCountRes, rejCountRes] = await Promise.allSettled([
            request<PaginaAccesos>("/accesos?resultado=aceptado&pagina=1&tamano=1", {
              method: "GET",
            }),
            request<PaginaAccesos>("/accesos?resultado=rechazado&pagina=1&tamano=1", {
              method: "GET",
            }),
          ]);
          if (cancelled || seq !== summarySeqRef.current) {
            return;
          }
          if (okCountRes.status === "fulfilled" && typeof okCountRes.value?.total === "number") {
            aceptadosCount = okCountRes.value.total;
          }
          if (rejCountRes.status === "fulfilled" && typeof rejCountRes.value?.total === "number") {
            rechazadosCount = rejCountRes.value.total;
          }
        }
      }

      if (evRes.status === "fulfilled" && evRes.value && Array.isArray(evRes.value.items)) {
        setEventos(evRes.value.items);
      }

      setSummary({
        totalReventas: allReventas.length,
        sospechosasCount,
        completadasCount: completadas.length,
        volumenCompletadas,
        totalAccesos,
        aceptadosCount,
        rechazadosCount,
        recentReventas: allReventas.slice(0, 8),
        recentAccesos: recentAccesos.slice(0, 8),
      });
      setLastSyncedAt(formatClockBogota(new Date()));
      setSummaryLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [mode, request, syncTick]);

  // 2. Fetch Reventas Ledger when active
  useEffect(() => {
    if (activeTab !== "reventas") {
      return;
    }

    let cancelled = false;
    const seq = ++reventasSeqRef.current;
    const path = buildReventasPath(reventasQuery);

    setReventasLoading(true);
    setReventasError(null);

    request<Reventa[]>(path, { method: "GET" })
      .then((payload) => {
        if (cancelled || seq !== reventasSeqRef.current) {
          return;
        }
        if (!Array.isArray(payload)) {
          throw new Error("El listado de reventas devolvió un formato inesperado.");
        }
        setReventas(payload);
      })
      .catch((err: unknown) => {
        if (cancelled || seq !== reventasSeqRef.current) {
          return;
        }
        setReventasError(
          formatErrorMessage(err, "No fue posible consultar el control de reventas."),
        );
      })
      .finally(() => {
        if (!cancelled && seq === reventasSeqRef.current) {
          setReventasLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, mode, request, reventasQuery, syncTick]);

  // 3. Fetch Accesos Ledger when active
  useEffect(() => {
    if (activeTab !== "accesos") {
      return;
    }

    let cancelled = false;
    const seq = ++accesosSeqRef.current;
    const path = buildAccesosPath(accesosQuery, accesosPagina, accesosTamano);

    setAccesosLoading(true);
    setAccesosError(null);

    request<PaginaAccesos>(path, { method: "GET" })
      .then((payload) => {
        if (cancelled || seq !== accesosSeqRef.current) {
          return;
        }
        if (!payload || !Array.isArray(payload.items)) {
          throw new Error("La bitácora de accesos devolvió un formato inesperado.");
        }
        setAccesosData({
          items: payload.items,
          total:
            typeof payload.total === "number" && payload.total >= 0
              ? payload.total
              : payload.items.length,
          pagina:
            typeof payload.pagina === "number" && payload.pagina >= 1
              ? payload.pagina
              : accesosPagina,
          tamano:
            typeof payload.tamano === "number" && payload.tamano >= 1
              ? payload.tamano
              : accesosTamano,
        });
      })
      .catch((err: unknown) => {
        if (cancelled || seq !== accesosSeqRef.current) {
          return;
        }
        setAccesosError(
          formatErrorMessage(
            err,
            "No fue posible consultar la bitácora de ingresos en puerta.",
          ),
        );
      })
      .finally(() => {
        if (!cancelled && seq === accesosSeqRef.current) {
          setAccesosLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, mode, request, accesosQuery, accesosPagina, accesosTamano, syncTick]);

  // 4. Fetch 360° Ticket Dossier in Parallel when inspectedCode is set
  useEffect(() => {
    const trimmed = inspectedCode.trim();
    if (!trimmed) {
      setDossier(null);
      return;
    }

    const validUuid = isValidUuid(trimmed);
    if (!validUuid) {
      setDossier({
        codigo: trimmed,
        validUuid: false,
        loading: false,
        boleta: null,
        boletaNotFound: false,
        estadoAcceso: null,
        reventas: [],
        accesos: [],
        totalAccesos: 0,
        errorMessage: null,
      });
      return;
    }

    let cancelled = false;
    const seq = ++dossierSeqRef.current;

    setDossier((prev) => ({
      codigo: trimmed,
      validUuid: true,
      loading: true,
      boleta: prev?.codigo === trimmed ? prev.boleta : null,
      boletaNotFound: false,
      estadoAcceso: prev?.codigo === trimmed ? prev.estadoAcceso : null,
      reventas: prev?.codigo === trimmed ? prev.reventas : [],
      accesos: prev?.codigo === trimmed ? prev.accesos : [],
      totalAccesos: prev?.codigo === trimmed ? prev.totalAccesos : 0,
      errorMessage: null,
    }));

    const encoded = encodeURIComponent(trimmed);

    void Promise.allSettled([
      request<Boleta>(`/boletas/${encoded}`, { method: "GET" }),
      request<EstadoAccesoBoleta>(`/boletas/${encoded}/estado-acceso`, {
        method: "GET",
      }),
      request<Reventa[]>(`/reventas?boletaCodigo=${encoded}`, {
        method: "GET",
      }),
      request<PaginaAccesos>(`/accesos?boletaCodigo=${encoded}&pagina=1&tamano=10`, {
        method: "GET",
      }),
    ]).then(async ([boletaRes, estadoRes, revRes, accRes]) => {
      if (cancelled || seq !== dossierSeqRef.current) {
        return;
      }

      const boleta = boletaRes.status === "fulfilled" ? boletaRes.value : null;
      const boletaNotFound =
        boletaRes.status === "rejected" &&
        isApiError(boletaRes.reason) &&
        boletaRes.reason.status === 404;

      const estadoAcceso =
        estadoRes.status === "fulfilled" ? estadoRes.value : null;
      const ticketReventas =
        revRes.status === "fulfilled" && Array.isArray(revRes.value)
          ? revRes.value
          : [];
      const ticketAccesos =
        accRes.status === "fulfilled" &&
        accRes.value &&
        Array.isArray(accRes.value.items)
          ? accRes.value.items
          : [];
      const totalAccesos =
        accRes.status === "fulfilled" && typeof accRes.value?.total === "number"
          ? accRes.value.total
          : ticketAccesos.length;

      // Ensure event metadata is cached if ticket points to an unloaded event
      if (boleta?.evento_id && !eventosById.has(boleta.evento_id)) {
        try {
          const fetchedEvento = await request<Evento>(
            `/eventos/${encodeURIComponent(boleta.evento_id)}`,
            { method: "GET" },
          );
          if (!cancelled && fetchedEvento?.id) {
            setEventos((prev) =>
              prev.some((item) => item.id === fetchedEvento.id)
                ? prev
                : [...prev, fetchedEvento],
            );
          }
        } catch {
          // Resilient fallback: raw evento_id will still render cleanly
        }
      }

      const allRejected =
        boletaRes.status === "rejected" &&
        estadoRes.status === "rejected" &&
        revRes.status === "rejected" &&
        accRes.status === "rejected";

      const errorMessage = allRejected
        ? formatErrorMessage(
            boletaRes.reason,
            "No fue posible cargar el expediente 360° de la boleta.",
          )
        : null;

      setDossier({
        codigo: trimmed,
        validUuid: true,
        loading: false,
        boleta,
        boletaNotFound,
        estadoAcceso,
        reventas: ticketReventas,
        accesos: ticketAccesos,
        totalAccesos,
        errorMessage,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [inspectedCode, mode, request, syncTick, dossierTick, eventosById]);

  // Suggestions for autocomplete datalists
  const knownTicketCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const r of summary.recentReventas) {
      if (r.boletaCodigo && r.boletaCodigo !== "desconocido") {
        codes.add(r.boletaCodigo);
      }
    }
    for (const a of summary.recentAccesos) {
      if (a.boletaCodigo && a.boletaCodigo !== "desconocido") {
        codes.add(a.boletaCodigo);
      }
    }
    for (const r of reventas) {
      if (r.boletaCodigo && r.boletaCodigo !== "desconocido") {
        codes.add(r.boletaCodigo);
      }
    }
    return Array.from(codes);
  }, [summary.recentReventas, summary.recentAccesos, reventas]);

  const knownSellerIds = useMemo(() => {
    const sellers = new Set<string>();
    for (const r of summary.recentReventas) {
      if (r.vendedorId) sellers.add(r.vendedorId);
    }
    for (const profile of DEMO_BUYER_PROFILES) {
      sellers.add(profile.id);
    }
    return Array.from(sellers);
  }, [summary.recentReventas]);

  // Quick-launch radar items when Inspector 360° has no active ticket
  const quickRadarItems = useMemo(() => {
    const items: Array<{
      key: string;
      boletaCodigo: string;
      badge: string;
      badgeTone: "danger" | "warning" | "brand";
      title: string;
      meta: string;
      record: SelectedRecord;
    }> = [];
    const seenCodes = new Set<string>();

    for (const rev of summary.recentReventas) {
      if (rev.marcaSospechosa && !seenCodes.has(rev.boletaCodigo)) {
        seenCodes.add(rev.boletaCodigo);
        items.push({
          key: `rev-${rev.id}`,
          boletaCodigo: rev.boletaCodigo,
          badge: "Alerta antifraude",
          badgeTone: "danger",
          title: `Boleta ${shortUuid(rev.boletaCodigo)}`,
          meta: `Reventa bloqueada · ${formatCop(rev.precio)} (${rev.vendedorId})`,
          record: { kind: "reventa", item: rev },
        });
      }
    }

    for (const acc of summary.recentAccesos) {
      if (
        acc.resultado === "rechazado" &&
        isValidUuid(acc.boletaCodigo) &&
        !seenCodes.has(acc.boletaCodigo)
      ) {
        seenCodes.add(acc.boletaCodigo);
        const motivo = getMotivoMeta(acc.motivo);
        items.push({
          key: `acc-${acc.id}`,
          boletaCodigo: acc.boletaCodigo,
          badge: motivo?.label ?? "Rechazo puerta",
          badgeTone: motivo?.badgeVariant === "danger" ? "danger" : "warning",
          title: `Boleta ${shortUuid(acc.boletaCodigo)}`,
          meta: `Puerta ${acc.puerta} · ${eventosById.get(acc.eventoId)?.nombre ?? acc.eventoId}`,
          record: { kind: "acceso", item: acc },
        });
      }
    }

    for (const rev of summary.recentReventas) {
      if (!rev.marcaSospechosa && !seenCodes.has(rev.boletaCodigo) && items.length < 4) {
        seenCodes.add(rev.boletaCodigo);
        items.push({
          key: `rev-ok-${rev.id}`,
          boletaCodigo: rev.boletaCodigo,
          badge: "Reventa verificada",
          badgeTone: "brand",
          title: `Boleta ${shortUuid(rev.boletaCodigo)}`,
          meta: `${rev.vendedorId} → ${rev.compradorId} · ${formatCop(rev.precio)}`,
          record: { kind: "reventa", item: rev },
        });
      }
    }

    return items.slice(0, 4);
  }, [summary.recentReventas, summary.recentAccesos, eventosById]);

  // Unified chronological timeline for the inspected ticket
  const dossierTimeline = useMemo<TimelineItem[]>(() => {
    if (!dossier || !dossier.validUuid) {
      return [];
    }
    const merged: TimelineItem[] = [];
    for (const rev of dossier.reventas) {
      const ms = Date.parse(rev.registradaEn);
      merged.push({
        id: `tl-rev-${rev.id}`,
        kind: "reventa",
        timestamp: rev.registradaEn,
        sortMs: Number.isNaN(ms) ? 0 : ms,
        reventa: rev,
      });
    }
    for (const acc of dossier.accesos) {
      const ms = Date.parse(acc.registradoEn);
      merged.push({
        id: `tl-acc-${acc.id}`,
        kind: "acceso",
        timestamp: acc.registradoEn,
        sortMs: Number.isNaN(ms) ? 0 : ms,
        acceso: acc,
      });
    }
    return merged.sort((a, b) => b.sortMs - a.sortMs);
  }, [dossier]);

  const focusInspectorOnCompactViewport = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth < 1120) {
      window.requestAnimationFrame(() => {
        inspectorAsideRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
        inspectorAsideRef.current?.focus({ preventScroll: true });
      });
    }
  }, []);

  const handleOpenInspectorByCode = useCallback(
    (rawCode: string, record: SelectedRecord | null = null) => {
      const trimmed = rawCode.trim();
      if (!trimmed) return;
      setSelectedRecord(record);
      setInspectedCode(trimmed);
      if (trimmed !== "desconocido") {
        setHeroSearchInput(trimmed);
      }
      setCopiedUuid(false);
      focusInspectorOnCompactViewport();
    },
    [focusInspectorOnCompactViewport],
  );

  const handleHeroSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = heroSearchInput.trim();
    if (!trimmed) return;
    handleOpenInspectorByCode(trimmed, null);
  };

  const handleInspectorSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = inspectorSearchInput.trim();
    if (!trimmed) return;
    setInspectorSearchInput("");
    handleOpenInspectorByCode(trimmed, null);
  };

  const handleSyncAll = () => {
    setSyncTick((prev) => prev + 1);
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedUuid(true);
      window.setTimeout(() => setCopiedUuid(false), 2200);
    } catch {
      setCopiedUuid(false);
    }
  };

  // KPI quick-filter actions
  const isFilteringOnlySuspicious =
    activeTab === "reventas" && reventasQuery.marcaSospechosa === "marcadas";

  const handleToggleSuspiciousKpi = () => {
    setActiveTab("reventas");
    const nextValue: FiltroSospechosa = isFilteringOnlySuspicious
      ? "todas"
      : "marcadas";
    setReventasDraft((prev) => ({ ...prev, marcaSospechosa: nextValue }));
    setReventasQuery((prev) => ({ ...prev, marcaSospechosa: nextValue }));
  };

  const handleShowAllReventasKpi = () => {
    setActiveTab("reventas");
    setReventasDraft(DEFAULT_REVENTAS_FILTERS);
    setReventasQuery(DEFAULT_REVENTAS_FILTERS);
  };

  const handleQuickAccesosFilter = (target: FiltroResultado) => {
    const nextResultado: FiltroResultado =
      activeTab === "accesos" && accesosQuery.resultado === target
        ? "todos"
        : target;
    setActiveTab("accesos");
    setAccesosPagina(1);
    setAccesosDraft((prev) => ({ ...prev, resultado: nextResultado }));
    setAccesosQuery((prev) => ({ ...prev, resultado: nextResultado }));
  };

  // Keyboard navigation for .ps-subnav tabs
  const handleTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        event.key !== "ArrowRight" &&
        event.key !== "ArrowLeft" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }
      event.preventDefault();
      const next: AuditorTab =
        event.key === "Home"
          ? "reventas"
          : event.key === "End"
            ? "accesos"
            : activeTab === "reventas"
              ? "accesos"
              : "reventas";
      setActiveTab(next);
      if (next === "reventas") {
        reventasTabRef.current?.focus();
      } else {
        accesosTabRef.current?.focus();
      }
    },
    [activeTab],
  );

  // --- Reventas Filter Handlers ---
  const handleReventasSospechosaChip = (value: FiltroSospechosa) => {
    const next: ReventasFilters = {
      ...reventasDraft,
      marcaSospechosa: value,
    };
    setReventasDraft(next);
    setReventasQuery({
      vendedorId: next.vendedorId.trim(),
      boletaCodigo: next.boletaCodigo.trim(),
      marcaSospechosa: value,
    });
  };

  const handleReventasSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setReventasQuery({
      vendedorId: reventasDraft.vendedorId.trim(),
      boletaCodigo: reventasDraft.boletaCodigo.trim(),
      marcaSospechosa: reventasDraft.marcaSospechosa,
    });
  };

  const handleReventasReset = () => {
    setReventasDraft(DEFAULT_REVENTAS_FILTERS);
    setReventasQuery(DEFAULT_REVENTAS_FILTERS);
  };

  // --- Accesos Filter Handlers ---
  const handleAccesosResultadoChip = (value: FiltroResultado) => {
    const next: AccesosFilters = {
      ...accesosDraft,
      resultado: value,
    };
    setAccesosDraft(next);
    setAccesosPagina(1);
    setAccesosQuery({
      eventoId: next.eventoId.trim(),
      boletaCodigo: next.boletaCodigo.trim(),
      resultado: value,
    });
  };

  const handleEventoSelectChange = (value: string) => {
    if (value === MANUAL_EVENT_OPTION) {
      setManualEventoInput(true);
      setAccesosDraft((prev) => ({ ...prev, eventoId: "" }));
      return;
    }
    setManualEventoInput(false);
    const next: AccesosFilters = {
      ...accesosDraft,
      eventoId: value,
    };
    setAccesosDraft(next);
    setAccesosPagina(1);
    setAccesosQuery({
      eventoId: value.trim(),
      boletaCodigo: next.boletaCodigo.trim(),
      resultado: next.resultado,
    });
  };

  const handleAccesosSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAccesosPagina(1);
    setAccesosQuery({
      eventoId: accesosDraft.eventoId.trim(),
      boletaCodigo: accesosDraft.boletaCodigo.trim(),
      resultado: accesosDraft.resultado,
    });
  };

  const handleAccesosReset = () => {
    setManualEventoInput(false);
    setAccesosDraft(DEFAULT_ACCESOS_FILTERS);
    setAccesosQuery(DEFAULT_ACCESOS_FILTERS);
    setAccesosTamano(DEFAULT_PAGE_SIZE);
    setAccesosPagina(1);
  };

  // Filter active flags
  const hasActiveReventasFilters =
    reventasQuery.marcaSospechosa !== "todas" ||
    reventasQuery.boletaCodigo !== "" ||
    reventasQuery.vendedorId !== "";

  const hasActiveAccesosFilters =
    accesosQuery.resultado !== "todos" ||
    accesosQuery.eventoId !== "" ||
    accesosQuery.boletaCodigo !== "";

  // Accesos pagination calculations
  const totalAccesos = accesosData.total;
  const paginaActual = accesosData.pagina;
  const tamanoActual = accesosData.tamano || accesosTamano;
  const totalPaginas = Math.max(1, Math.ceil(totalAccesos / tamanoActual));
  const inicioRango =
    accesosData.items.length === 0 ? 0 : (paginaActual - 1) * tamanoActual + 1;
  const finRango =
    accesosData.items.length === 0
      ? 0
      : inicioRango + accesosData.items.length - 1;

  // Resolved event for 360° Inspector
  const resolvedInspectorEventoId =
    dossier?.boleta?.evento_id ??
    (selectedRecord?.kind === "acceso" ? selectedRecord.item.eventoId : null);
  const resolvedInspectorEvento = resolvedInspectorEventoId
    ? eventosById.get(resolvedInspectorEventoId) ?? null
    : null;
  const resolvedInspectorVisual = resolvedInspectorEvento
    ? getEventVisual(resolvedInspectorEvento)
    : resolvedInspectorEventoId
      ? getEventVisual({
          id: resolvedInspectorEventoId,
          nombre: resolvedInspectorEventoId,
        })
      : null;

  const isAnySyncing = summaryLoading || reventasLoading || accesosLoading;

  const isEventoInCatalog =
    accesosDraft.eventoId === "" ||
    eventos.some((ev) => ev.id === accesosDraft.eventoId);
  const showManualEventoField =
    manualEventoInput || eventos.length === 0 || !isEventoInCatalog;

  // Overall integrity verdict for the inspected ticket
  const inspectorVerdict = useMemo(() => {
    if (!inspectedCode) return null;
    if (!isValidUuid(inspectedCode)) {
      return {
        badge: "SIN UUID IDENTIFICABLE",
        variant: "neutral" as const,
        headline: "Lectura rechazada sin UUID válido",
      };
    }
    if (dossier?.loading && !dossier.boleta && !dossier.estadoAcceso) {
      return {
        badge: "CONSULTANDO 360°…",
        variant: "brand" as const,
        headline: "Verificando estado e historial en paralelo",
      };
    }
    const hasBlockedFlag =
      Boolean(dossier?.estadoAcceso?.bloqueada) ||
      Boolean(dossier?.reventas.some((r) => r.marcaSospechosa));
    if (hasBlockedFlag) {
      return {
        badge: "BLOQUEADA ANTIFRAUDE",
        variant: "danger" as const,
        headline: "Transferencia sospechosa detectada · Pase bloqueado en puerta",
      };
    }
    if (dossier?.boletaNotFound) {
      return {
        badge: "NO REGISTRADA",
        variant: "warning" as const,
        headline: "El UUID no figura en el inventario actual de boletas",
      };
    }
    if (dossier?.boleta?.estado === "usada" || dossier?.estadoAcceso?.ingreso) {
      return {
        badge: "PASE YA UTILIZADO",
        variant: "brand" as const,
        headline: "Ingreso único consumido en torniquete · Protegido contra doble uso",
      };
    }
    if (dossier?.boleta?.estado === "vendida") {
      return {
        badge: "ÍNTEGRA Y ACTIVA",
        variant: "success" as const,
        headline: "Titularidad verificada · Apta para validación QR en puerta",
      };
    }
    if (dossier?.boleta) {
      const meta = ESTADO_BOLETA_META[dossier.boleta.estado];
      return {
        badge: meta.label.toUpperCase(),
        variant: meta.badge,
        headline: "Boleta aún sin emisión final de pase de acceso",
      };
    }
    return {
      badge: "TRAZABILIDAD PARCIAL",
      variant: "neutral" as const,
      headline: "Expediente construido con registros de bitácora disponibles",
    };
  }, [inspectedCode, dossier]);

  return (
    <section className="aud-view" aria-labelledby={headingId}>
      {/* Autocomplete Datalists */}
      <datalist id={ticketDatalistId}>
        {knownTicketCodes.map((code) => (
          <option key={code} value={code} />
        ))}
      </datalist>
      <datalist id={sellerDatalistId}>
        {knownSellerIds.map((seller) => (
          <option key={seller} value={seller} />
        ))}
      </datalist>

      {/* 1. STAGE HERO DE AUDITORÍA */}
      <header className="ps-stage-banner aud-hero">
        <img
          src={HERO_BANNER_ASSET}
          alt=""
          aria-hidden="true"
          className="ps-stage-banner__bg"
        />
        <div className="ps-stage-banner__scrim" aria-hidden="true" />

        <div className="ps-stage-banner__inner aud-hero__inner">
          <div className="ps-stage-banner__copy">
            <span className="ps-kicker">
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M12 3 4.5 6.2v5.4c0 4.8 3.2 8.9 7.5 10.4 4.3-1.5 7.5-5.6 7.5-10.4V6.2L12 3Z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <path
                  d="m9 12.2 2.1 2.1 4-4.2"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              PASE SEGURO LIVE · CENTRO DE INTEGRIDAD Y AUDITORÍA
            </span>

            <h1 id={headingId} className="ps-stage-title">
              Monitoreo Antifraude, Reventas y Bitácora de Accesos
            </h1>

            <p className="ps-stage-subtitle">
              Operación certificada en solo lectura sobre transferencias del mercado
              secundario (tope legal {LEGAL_RESALE_CAP_PCT}%), alertas de bloqueo
              automático y expediente forense 360° de lecturas QR en torniquete.
            </p>

            <div className="aud-hero__meta">
              <span className="aud-hero__pill">
                <span
                  className={`aud-hero__dot ${
                    mode === "gateway" ? "aud-hero__dot--live" : ""
                  }`}
                  aria-hidden="true"
                />
                {mode === "gateway"
                  ? "Fuente: Gateway KrakenD en vivo"
                  : "Fuente: Simulación reactiva"}
              </span>
              <span className="aud-hero__pill">Solo lectura inmutable</span>
              <span className="aud-hero__pill">
                Última sincronización: {lastSyncedAt}
              </span>
            </div>
          </div>

          <div className="ps-stage-actions aud-hero__actions">
            <form
              className="aud-hero-search"
              onSubmit={handleHeroSearchSubmit}
              aria-label="Buscador directo para Inspector 360°"
            >
              <label htmlFor={heroSearchId} className="aud-sr-only">
                Buscar UUID de boleta para abrir el Inspector 360°
              </label>
              <div className="aud-hero-search__box">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                  className="aud-hero-search__icon"
                >
                  <circle
                    cx="11"
                    cy="11"
                    r="7"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="m20 20-3.5-3.5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  id={heroSearchId}
                  type="search"
                  list={ticketDatalistId}
                  value={heroSearchInput}
                  onChange={(e) => setHeroSearchInput(e.target.value)}
                  placeholder="UUID de boleta para Inspector 360°…"
                  className="aud-hero-search__input"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="submit"
                  className="ps-btn ps-btn--primary ps-btn--sm"
                  disabled={!heroSearchInput.trim()}
                >
                  Inspector 360°
                </button>
              </div>
            </form>

            <button
              type="button"
              className="ps-btn ps-btn--glass"
              onClick={handleSyncAll}
              disabled={isAnySyncing}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
                className={isAnySyncing ? "aud-spin" : undefined}
              >
                <path
                  d="M20 11a8 8 0 0 0-14.5-4.6M4 4v4h4M4 13a8 8 0 0 0 14.5 4.6M20 20v-4h-4"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {isAnySyncing ? "Sincronizando…" : "Sincronizar bitácoras"}
            </button>
          </div>
        </div>
      </header>

      {/* 2. KPIs EJECUTIVOS EN VIVO */}
      <div className="ps-kpi-grid" aria-label="Indicadores ejecutivos de integridad">
        <article className="ps-kpi-card ps-kpi-card--cyan aud-kpi-card">
          <div className="aud-kpi-card__top">
            <span className="ps-kpi-card__label">Reventas Registradas</span>
            <span className="ps-badge ps-badge--brand">Mercado 2°</span>
          </div>
          <strong className="ps-kpi-card__value">{summary.totalReventas}</strong>
          <span className="ps-kpi-card__meta">
            {summary.completadasCount} legítimas · Vol.{" "}
            {formatCop(summary.volumenCompletadas)}
          </span>
          <button
            type="button"
            className="aud-kpi-link"
            onClick={handleShowAllReventasKpi}
          >
            Ver todas las transferencias →
          </button>
        </article>

        <article
          className={`ps-kpi-card ps-kpi-card--danger aud-kpi-card aud-kpi-card--alert ${
            isFilteringOnlySuspicious ? "is-filtered" : ""
          }`}
        >
          <div className="aud-kpi-card__top">
            <span className="ps-kpi-card__label">
              Alertas Antifraude / Bloqueadas
            </span>
            <span
              className={`ps-badge ${
                summary.sospechosasCount > 0
                  ? "ps-badge--danger"
                  : "ps-badge--success"
              }`}
            >
              {summary.sospechosasCount > 0 ? "Acción preventiva" : "Sin alertas"}
            </span>
          </div>
          <strong className="ps-kpi-card__value">{summary.sospechosasCount}</strong>
          <span className="ps-kpi-card__meta">
            Transferencias con marca sospechosa activa
          </span>
          <button
            type="button"
            className={`aud-kpi-link aud-kpi-link--danger ${
              isFilteringOnlySuspicious ? "is-active" : ""
            }`}
            onClick={handleToggleSuspiciousKpi}
            aria-pressed={isFilteringOnlySuspicious}
          >
            {isFilteringOnlySuspicious
              ? "✓ Filtrando sospechosas · Ver todas"
              : "Filtrar solo sospechosas →"}
          </button>
        </article>

        <article className="ps-kpi-card ps-kpi-card--success aud-kpi-card">
          <div className="aud-kpi-card__top">
            <span className="ps-kpi-card__label">Ingresos Autorizados</span>
            <span className="ps-badge ps-badge--success">Torniquete OK</span>
          </div>
          <strong className="ps-kpi-card__value">{summary.aceptadosCount}</strong>
          <span className="ps-kpi-card__meta">
            Validaciones QR legítimas de un solo uso
          </span>
          <button
            type="button"
            className="aud-kpi-link aud-kpi-link--success"
            onClick={() => handleQuickAccesosFilter("aceptado")}
          >
            {activeTab === "accesos" && accesosQuery.resultado === "aceptado"
              ? "✓ Viendo aceptados · Mostrar todos"
              : "Ver ingresos aceptados →"}
          </button>
        </article>

        <article className="ps-kpi-card ps-kpi-card--gold aud-kpi-card">
          <div className="aud-kpi-card__top">
            <span className="ps-kpi-card__label">
              Intentos Rechazados en Puerta
            </span>
            <span className="ps-badge ps-badge--warning">Contención</span>
          </div>
          <strong className="ps-kpi-card__value">{summary.rechazadosCount}</strong>
          <span className="ps-kpi-card__meta">
            Doble uso, bloqueo antifraude o QR inválido
          </span>
          <button
            type="button"
            className="aud-kpi-link aud-kpi-link--gold"
            onClick={() => handleQuickAccesosFilter("rechazado")}
          >
            {activeTab === "accesos" && accesosQuery.resultado === "rechazado"
              ? "✓ Viendo rechazados · Mostrar todos"
              : "Auditar rechazos en puerta →"}
          </button>
        </article>
      </div>

      {/* 3. SUB-NAVEGACIÓN PRINCIPAL (.ps-subnav) */}
      <div className="aud-subnav-bar">
        <div
          className="ps-subnav"
          role="tablist"
          aria-label="Bitácoras de auditoría"
          onKeyDown={handleTabKeyDown}
        >
          <button
            ref={reventasTabRef}
            id={reventasTabId}
            type="button"
            role="tab"
            aria-selected={activeTab === "reventas"}
            aria-controls={reventasPanelId}
            tabIndex={activeTab === "reventas" ? 0 : -1}
            className={`ps-subnav__btn ${
              activeTab === "reventas" ? "is-active" : ""
            }`}
            onClick={() => setActiveTab("reventas")}
          >
            <span>Control de Reventas</span>
            <span className="ps-count-pill">{summary.totalReventas}</span>
          </button>

          <button
            ref={accesosTabRef}
            id={accesosTabId}
            type="button"
            role="tab"
            aria-selected={activeTab === "accesos"}
            aria-controls={accesosPanelId}
            tabIndex={activeTab === "accesos" ? 0 : -1}
            className={`ps-subnav__btn ${
              activeTab === "accesos" ? "is-active" : ""
            }`}
            onClick={() => setActiveTab("accesos")}
          >
            <span>Bitácora de Ingresos en Puerta</span>
            <span className="ps-count-pill">{summary.totalAccesos}</span>
          </button>
        </div>

        <div className="aud-subnav-bar__status">
          {inspectedCode && (
            <span className="ps-badge ps-badge--brand">
              Inspeccionando: {shortUuid(inspectedCode)}
            </span>
          )}
          <span className="aud-subnav-bar__hint">
            Selecciona cualquier registro para abrir su expediente 360°
          </span>
        </div>
      </div>

      {/* 4. LAYOUT MAESTRO: BITÁCORA + INSPECTOR 360° */}
      <div className="aud-master-grid">
        {/* PANEL PRINCIPAL: TABLA Y FILTROS */}
        <div
          id={activeTab === "reventas" ? reventasPanelId : accesosPanelId}
          role="tabpanel"
          aria-labelledby={activeTab === "reventas" ? reventasTabId : accesosTabId}
          className="ps-surface-card aud-ledger"
        >
          {activeTab === "reventas" ? (
            <>
              <div className="aud-ledger__head">
                <div>
                  <span className="aud-section-kicker">
                    Mercado Secundario Protegido
                  </span>
                  <h2 className="aud-ledger__title">
                    Transferencias de Titularidad y Alertas Antifraude
                  </h2>
                </div>
                <div className="aud-ledger__badges">
                  {reventasQuery.marcaSospechosa === "marcadas" ? (
                    <span className="ps-badge ps-badge--danger">
                      Filtro: Solo alertas sospechosas
                    </span>
                  ) : reventasQuery.marcaSospechosa === "sin_marca" ? (
                    <span className="ps-badge ps-badge--success">
                      Filtro: Legítimas sin marca
                    </span>
                  ) : (
                    <span className="ps-badge ps-badge--neutral">
                      Vista completa ({reventas.length}{" "}
                      {reventas.length === 1 ? "registro" : "registros"})
                    </span>
                  )}
                </div>
              </div>

              {/* Barra de filtros Reventas */}
              <form
                className="aud-filters"
                onSubmit={handleReventasSubmit}
                aria-label="Filtros de control de reventas"
              >
                <div className="aud-filters__chips-row">
                  <span className="aud-filter-label">Marca antifraude</span>
                  <div
                    className="aud-chip-group"
                    role="group"
                    aria-label="Filtrar por marca sospechosa"
                  >
                    {(
                      [
                        { value: "todas", label: "Todas" },
                        {
                          value: "marcadas",
                          label: "Solo alertas sospechosas",
                        },
                        { value: "sin_marca", label: "Legítimas sin marca" },
                      ] as const
                    ).map((opt) => {
                      const active = reventasDraft.marcaSospechosa === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`aud-chip ${active ? "is-active" : ""} ${
                            opt.value === "marcadas" ? "aud-chip--danger" : ""
                          }`}
                          aria-pressed={active}
                          onClick={() => handleReventasSospechosaChip(opt.value)}
                        >
                          {opt.label}
                          {opt.value === "marcadas" &&
                            summary.sospechosasCount > 0 && (
                              <span className="aud-chip__count">
                                {summary.sospechosasCount}
                              </span>
                            )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="aud-filters__inputs-row">
                  <div className="aud-field">
                    <label
                      htmlFor={`${baseId}-rev-boleta`}
                      className="aud-filter-label"
                    >
                      Código de boleta (UUID)
                    </label>
                    <input
                      id={`${baseId}-rev-boleta`}
                      type="search"
                      list={ticketDatalistId}
                      value={reventasDraft.boletaCodigo}
                      onChange={(e) =>
                        setReventasDraft((prev) => ({
                          ...prev,
                          boletaCodigo: e.target.value,
                        }))
                      }
                      placeholder="Ej. a1b2c3d4-0000-4000-…"
                      className="aud-mono-input"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>

                  <div className="aud-field">
                    <label
                      htmlFor={`${baseId}-rev-vendedor`}
                      className="aud-filter-label"
                    >
                      ID de vendedor
                    </label>
                    <input
                      id={`${baseId}-rev-vendedor`}
                      type="search"
                      list={sellerDatalistId}
                      value={reventasDraft.vendedorId}
                      onChange={(e) =>
                        setReventasDraft((prev) => ({
                          ...prev,
                          vendedorId: e.target.value,
                        }))
                      }
                      placeholder="Ej. vendedor-frecuente"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>

                  <div className="aud-filters__actions">
                    <button
                      type="submit"
                      className="ps-btn ps-btn--primary ps-btn--sm"
                      disabled={reventasLoading}
                    >
                      Aplicar
                    </button>
                    {(hasActiveReventasFilters ||
                      reventasDraft.boletaCodigo !== "" ||
                      reventasDraft.vendedorId !== "") && (
                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm"
                        onClick={handleReventasReset}
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>
              </form>

              {/* Tabla de Reventas */}
              <div
                className={`aud-table-region ${
                  reventasLoading && reventas.length > 0 ? "is-refreshing" : ""
                }`}
                aria-busy={reventasLoading}
              >
                {reventasError ? (
                  <div className="aud-empty aud-empty--error" role="alert">
                    <h3>Error al consultar el registro de reventas</h3>
                    <p>{reventasError}</p>
                    <button
                      type="button"
                      className="ps-btn ps-btn--secondary ps-btn--sm"
                      onClick={handleSyncAll}
                    >
                      Reintentar consulta
                    </button>
                  </div>
                ) : reventasLoading && reventas.length === 0 ? (
                  <div className="aud-empty" role="status">
                    <h3>Cargando transferencias registradas…</h3>
                    <p>
                      Consultando historial del mercado secundario y alertas de
                      integridad.
                    </p>
                  </div>
                ) : reventas.length === 0 ? (
                  <div className="aud-empty">
                    <h3>No hay reventas para los filtros seleccionados</h3>
                    <p>
                      {hasActiveReventasFilters
                        ? "Restablece los filtros activos para visualizar todas las transferencias registradas."
                        : "Aún no se han registrado operaciones de reventa en el sistema."}
                    </p>
                    {hasActiveReventasFilters && (
                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm"
                        onClick={handleReventasReset}
                      >
                        Mostrar todas las reventas
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="aud-table-scroll">
                    <table className="aud-table">
                      <thead>
                        <tr>
                          <th scope="col">Fecha (CO)</th>
                          <th scope="col">Boleta</th>
                          <th scope="col">Vendedor → Comprador</th>
                          <th scope="col" className="aud-col-right">
                            Precio
                          </th>
                          <th scope="col">Estado / Antifraude</th>
                          <th scope="col" className="aud-col-right">
                            Expediente
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {reventas.map((item) => {
                          const dt = formatBogotaDateTime(item.registradaEn);
                          const seller = resolveActorDisplay(item.vendedorId);
                          const buyer = resolveActorDisplay(item.compradorId);
                          const isSelfTransfer =
                            item.vendedorId === item.compradorId;
                          const estadoInfo =
                            ESTADO_REVENTA_META[item.estado] ?? {
                              label: item.estado,
                              badge: "neutral" as const,
                            };
                          const isRowSelected =
                            (selectedRecord?.kind === "reventa" &&
                              selectedRecord.item.id === item.id) ||
                            (selectedRecord === null &&
                              inspectedCode === item.boletaCodigo);

                          return (
                            <tr
                              key={item.id}
                              className={`aud-row ${
                                item.marcaSospechosa ? "aud-row--suspicious" : ""
                              } ${isRowSelected ? "aud-row--selected" : ""}`}
                              onClick={() =>
                                handleOpenInspectorByCode(item.boletaCodigo, {
                                  kind: "reventa",
                                  item,
                                })
                              }
                            >
                              <td data-label="Fecha (CO)" className="aud-nowrap">
                                <time
                                  dateTime={item.registradaEn}
                                  title={dt.full}
                                  className="aud-time"
                                >
                                  {dt.short}
                                </time>
                              </td>

                              <td data-label="Boleta" className="aud-nowrap">
                                <code
                                  className="aud-uuid-pill"
                                  title={item.boletaCodigo}
                                >
                                  {shortUuid(item.boletaCodigo)}
                                </code>
                              </td>

                              <td data-label="Transferencia">
                                <div className="aud-parties">
                                  <div className="aud-parties__flow">
                                    <span className="aud-actor">
                                      {seller.name && (
                                        <strong>{seller.name}</strong>
                                      )}
                                      <code>{seller.id}</code>
                                    </span>
                                    <span
                                      className="aud-parties__arrow"
                                      aria-hidden="true"
                                    >
                                      →
                                    </span>
                                    <span className="aud-actor">
                                      {buyer.name && (
                                        <strong>{buyer.name}</strong>
                                      )}
                                      <code>{buyer.id}</code>
                                    </span>
                                  </div>
                                  {isSelfTransfer && (
                                    <span className="ps-badge ps-badge--warning">
                                      Autotransferencia
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td
                                data-label="Precio"
                                className="aud-col-right aud-nowrap"
                              >
                                <span className="aud-price">
                                  {formatCop(item.precio)}
                                </span>
                              </td>

                              <td data-label="Estado / Antifraude">
                                <div className="aud-badge-pair">
                                  <span
                                    className={`ps-badge ps-badge--${estadoInfo.badge}`}
                                  >
                                    {estadoInfo.label}
                                  </span>
                                  {item.marcaSospechosa ? (
                                    <span className="ps-badge ps-badge--danger">
                                      ⚠ Alerta sospechosa
                                    </span>
                                  ) : (
                                    <span className="ps-badge ps-badge--neutral">
                                      ✓ Sin marca
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td
                                data-label="Expediente"
                                className="aud-col-right aud-nowrap"
                              >
                                <button
                                  type="button"
                                  className={`ps-btn ps-btn--sm ${
                                    isRowSelected
                                      ? "ps-btn--primary"
                                      : "ps-btn--secondary"
                                  }`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenInspectorByCode(
                                      item.boletaCodigo,
                                      { kind: "reventa", item },
                                    );
                                  }}
                                >
                                  Trazabilidad 360°
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="aud-ledger__head">
                <div>
                  <span className="aud-section-kicker">
                    Control Operativo de Torniquetes
                  </span>
                  <h2 className="aud-ledger__title">
                    Bitácora de Lecturas QR e Intentos de Ingreso
                  </h2>
                </div>
                <div className="aud-ledger__badges">
                  <span className="ps-badge ps-badge--neutral">
                    {totalAccesos} {totalAccesos === 1 ? "lectura" : "lecturas"}
                  </span>
                </div>
              </div>

              {/* Barra de filtros Accesos */}
              <form
                className="aud-filters"
                onSubmit={handleAccesosSubmit}
                aria-label="Filtros de bitácora de ingresos"
              >
                <div className="aud-filters__chips-row">
                  <span className="aud-filter-label">Resultado en puerta</span>
                  <div
                    className="aud-chip-group"
                    role="group"
                    aria-label="Filtrar por dictamen de acceso"
                  >
                    {(
                      [
                        { value: "todos", label: "Todos" },
                        { value: "aceptado", label: "Aceptados" },
                        { value: "rechazado", label: "Rechazados" },
                      ] as const
                    ).map((opt) => {
                      const active = accesosDraft.resultado === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`aud-chip ${active ? "is-active" : ""} ${
                            opt.value === "rechazado" ? "aud-chip--danger" : ""
                          }`}
                          aria-pressed={active}
                          onClick={() => handleAccesosResultadoChip(opt.value)}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="aud-filters__inputs-row">
                  <div className="aud-field">
                    <div className="aud-field__label-row">
                      <label
                        htmlFor={`${baseId}-acc-evento`}
                        className="aud-filter-label"
                      >
                        Evento
                      </label>
                      {showManualEventoField && eventos.length > 0 && (
                        <button
                          type="button"
                          className="aud-inline-link"
                          onClick={() => {
                            setManualEventoInput(false);
                            handleEventoSelectChange("");
                          }}
                        >
                          Usar selector
                        </button>
                      )}
                    </div>

                    {showManualEventoField ? (
                      <input
                        id={`${baseId}-acc-evento`}
                        type="search"
                        value={accesosDraft.eventoId}
                        onChange={(e) =>
                          setAccesosDraft((prev) => ({
                            ...prev,
                            eventoId: e.target.value,
                          }))
                        }
                        placeholder="Ej. evt-hoy-jazz"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    ) : (
                      <select
                        id={`${baseId}-acc-evento`}
                        value={accesosDraft.eventoId}
                        onChange={(e) => handleEventoSelectChange(e.target.value)}
                      >
                        <option value="">Todos los eventos</option>
                        {eventos.map((ev) => (
                          <option key={ev.id} value={ev.id}>
                            {ev.nombre} ({ev.id})
                          </option>
                        ))}
                        <option value={MANUAL_EVENT_OPTION}>
                          Escribir otro ID manual…
                        </option>
                      </select>
                    )}
                  </div>

                  <div className="aud-field">
                    <label
                      htmlFor={`${baseId}-acc-boleta`}
                      className="aud-filter-label"
                    >
                      Código de boleta
                    </label>
                    <input
                      id={`${baseId}-acc-boleta`}
                      type="search"
                      list={ticketDatalistId}
                      value={accesosDraft.boletaCodigo}
                      onChange={(e) =>
                        setAccesosDraft((prev) => ({
                          ...prev,
                          boletaCodigo: e.target.value,
                        }))
                      }
                      placeholder="UUID o 'desconocido'"
                      className="aud-mono-input"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>

                  <div className="aud-field aud-field--compact">
                    <label
                      htmlFor={`${baseId}-acc-tamano`}
                      className="aud-filter-label"
                    >
                      Filas
                    </label>
                    <select
                      id={`${baseId}-acc-tamano`}
                      value={accesosTamano}
                      onChange={(e) => {
                        setAccesosTamano(Number(e.target.value));
                        setAccesosPagina(1);
                      }}
                    >
                      {PAGE_SIZE_OPTIONS.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="aud-filters__actions">
                    <button
                      type="submit"
                      className="ps-btn ps-btn--primary ps-btn--sm"
                      disabled={accesosLoading}
                    >
                      Aplicar
                    </button>
                    {(hasActiveAccesosFilters ||
                      accesosDraft.eventoId !== "" ||
                      accesosDraft.boletaCodigo !== "") && (
                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm"
                        onClick={handleAccesosReset}
                      >
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>
              </form>

              {/* Tabla de Accesos */}
              <div
                className={`aud-table-region ${
                  accesosLoading && accesosData.items.length > 0
                    ? "is-refreshing"
                    : ""
                }`}
                aria-busy={accesosLoading}
              >
                {accesosError ? (
                  <div className="aud-empty aud-empty--error" role="alert">
                    <h3>Error al consultar la bitácora de puerta</h3>
                    <p>{accesosError}</p>
                    <button
                      type="button"
                      className="ps-btn ps-btn--secondary ps-btn--sm"
                      onClick={handleSyncAll}
                    >
                      Reintentar consulta
                    </button>
                  </div>
                ) : accesosLoading && accesosData.items.length === 0 ? (
                  <div className="aud-empty" role="status">
                    <h3>Cargando bitácora de ingresos…</h3>
                    <p>
                      Consultando validaciones y rechazos registrados en los
                      torniquetes.
                    </p>
                  </div>
                ) : accesosData.items.length === 0 ? (
                  <div className="aud-empty">
                    <h3>Sin lecturas para los criterios seleccionados</h3>
                    <p>
                      {hasActiveAccesosFilters
                        ? "Limpia los filtros activos para consultar el historial completo de puerta."
                        : "Todavía no se han registrado intentos de acceso en los torniquetes."}
                    </p>
                    {hasActiveAccesosFilters && (
                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm"
                        onClick={handleAccesosReset}
                      >
                        Mostrar todos los accesos
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="aud-table-scroll">
                      <table className="aud-table">
                        <thead>
                          <tr>
                            <th scope="col">Fecha (CO)</th>
                            <th scope="col">Boleta</th>
                            <th scope="col">Evento y Puerta</th>
                            <th scope="col">Dictamen</th>
                            <th scope="col">Motivo / Diagnóstico</th>
                            <th scope="col" className="aud-col-right">
                              Expediente
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {accesosData.items.map((item) => {
                            const dt = formatBogotaDateTime(item.registradoEn);
                            const evObj = eventosById.get(item.eventoId);
                            const motivoMeta = getMotivoMeta(item.motivo);
                            const isUnknownTicket =
                              !isValidUuid(item.boletaCodigo);
                            const isRowSelected =
                              (selectedRecord?.kind === "acceso" &&
                                selectedRecord.item.id === item.id) ||
                              (selectedRecord === null &&
                                !isUnknownTicket &&
                                inspectedCode === item.boletaCodigo);

                            return (
                              <tr
                                key={item.id}
                                className={`aud-row ${
                                  item.resultado === "rechazado"
                                    ? "aud-row--rejected"
                                    : ""
                                } ${isRowSelected ? "aud-row--selected" : ""}`}
                                onClick={() =>
                                  handleOpenInspectorByCode(item.boletaCodigo, {
                                    kind: "acceso",
                                    item,
                                  })
                                }
                              >
                                <td data-label="Fecha (CO)" className="aud-nowrap">
                                  <time
                                    dateTime={item.registradoEn}
                                    title={dt.full}
                                    className="aud-time"
                                  >
                                    {dt.short}
                                  </time>
                                </td>

                                <td data-label="Boleta" className="aud-nowrap">
                                  {isUnknownTicket ? (
                                    <span
                                      className="ps-badge ps-badge--neutral"
                                      title={`Valor reportado: ${item.boletaCodigo}`}
                                    >
                                      {item.boletaCodigo || "desconocido"}
                                    </span>
                                  ) : (
                                    <code
                                      className="aud-uuid-pill"
                                      title={item.boletaCodigo}
                                    >
                                      {shortUuid(item.boletaCodigo)}
                                    </code>
                                  )}
                                </td>

                                <td data-label="Evento y Puerta">
                                  <div className="aud-event-cell">
                                    <span className="aud-event-cell__name">
                                      {evObj ? evObj.nombre : item.eventoId}
                                    </span>
                                    <div className="aud-event-cell__sub">
                                      <span className="aud-gate-pill">
                                        Puerta {item.puerta}
                                      </span>
                                      <code>{item.eventoId}</code>
                                    </div>
                                  </div>
                                </td>

                                <td data-label="Dictamen" className="aud-nowrap">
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

                                <td data-label="Motivo">
                                  {motivoMeta ? (
                                    <div
                                      className="aud-motivo-cell"
                                      title={motivoMeta.explanation}
                                    >
                                      <span
                                        className={`ps-badge ps-badge--${motivoMeta.badgeVariant}`}
                                      >
                                        {motivoMeta.label}
                                      </span>
                                      <code className="aud-motivo-code">
                                        {item.motivo}
                                      </code>
                                    </div>
                                  ) : (
                                    <span className="aud-ok-note">
                                      QR auténtico · Ingreso único
                                    </span>
                                  )}
                                </td>

                                <td
                                  data-label="Expediente"
                                  className="aud-col-right aud-nowrap"
                                >
                                  <button
                                    type="button"
                                    className={`ps-btn ps-btn--sm ${
                                      isRowSelected
                                        ? "ps-btn--primary"
                                        : "ps-btn--secondary"
                                    }`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenInspectorByCode(
                                        item.boletaCodigo,
                                        { kind: "acceso", item },
                                      );
                                    }}
                                  >
                                    Trazabilidad 360°
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Paginación de Accesos */}
                    <footer
                      className="aud-pagination"
                      aria-label="Paginación de bitácora de ingresos"
                    >
                      <span className="aud-pagination__info">
                        Mostrando{" "}
                        <strong>
                          {inicioRango}–{finRango}
                        </strong>{" "}
                        de <strong>{totalAccesos}</strong> registros · Página{" "}
                        <strong>{paginaActual}</strong> de{" "}
                        <strong>{totalPaginas}</strong>
                      </span>

                      <div className="aud-pagination__btns">
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          disabled={accesosLoading || paginaActual <= 1}
                          onClick={() =>
                            setAccesosPagina((p) => Math.max(1, p - 1))
                          }
                        >
                          ← Anterior
                        </button>
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          disabled={
                            accesosLoading || paginaActual >= totalPaginas
                          }
                          onClick={() =>
                            setAccesosPagina((p) =>
                              Math.min(totalPaginas, p + 1),
                            )
                          }
                        >
                          Siguiente →
                        </button>
                      </div>
                    </footer>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        {/* PANEL LATERAL: INSPECTOR 360° DE BOLETA */}
        <aside
          ref={inspectorAsideRef}
          tabIndex={-1}
          aria-labelledby={inspectorHeadingId}
          className="ps-surface-card aud-inspector"
        >
          <div className="aud-inspector__top">
            <div>
              <span className="aud-inspector__kicker">
                INSPECTOR 360° DE TRAZABILIDAD
              </span>
              <h2 id={inspectorHeadingId} className="aud-inspector__title">
                {inspectedCode
                  ? `Expediente · ${shortUuid(inspectedCode)}`
                  : "Expediente Forense de Boleta"}
              </h2>
            </div>

            {inspectedCode && (
              <div className="aud-inspector__top-actions">
                {isValidUuid(inspectedCode) && (
                  <button
                    type="button"
                    className="aud-icon-btn"
                    title="Refrescar expediente 360°"
                    disabled={dossier?.loading}
                    onClick={() => setDossierTick((t) => t + 1)}
                  >
                    ↻
                  </button>
                )}
                <button
                  type="button"
                  className="aud-icon-btn"
                  onClick={() => {
                    setInspectedCode("");
                    setSelectedRecord(null);
                    setDossier(null);
                  }}
                >
                  Cerrar
                </button>
              </div>
            )}
          </div>

          {!inspectedCode ? (
            <div className="aud-inspector__idle">
              <p className="aud-inspector__lead">
                Selecciona cualquier fila con{" "}
                <strong>«Trazabilidad 360°»</strong> o ingresa el UUID de una
                boleta para reconstruir en tiempo real su titularidad,
                transferencias y escaneos en puerta.
              </p>

              <form
                className="aud-inspector-lookup"
                onSubmit={handleInspectorSearchSubmit}
              >
                <label htmlFor={inspectorSearchId} className="aud-filter-label">
                  Consulta directa por UUID
                </label>
                <div className="aud-inspector-lookup__row">
                  <input
                    id={inspectorSearchId}
                    type="search"
                    list={ticketDatalistId}
                    value={inspectorSearchInput}
                    onChange={(e) => setInspectorSearchInput(e.target.value)}
                    placeholder="Pegar UUID de boleta…"
                    className="aud-mono-input"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="submit"
                    className="ps-btn ps-btn--primary ps-btn--sm"
                    disabled={!inspectorSearchInput.trim()}
                  >
                    Abrir
                  </button>
                </div>
              </form>

              {quickRadarItems.length > 0 && (
                <div className="aud-radar">
                  <span className="aud-filter-label">
                    Casos relevantes detectados (1 clic)
                  </span>
                  <div className="aud-radar__list">
                    {quickRadarItems.map((radar) => (
                      <button
                        key={radar.key}
                        type="button"
                        className="aud-radar__item"
                        onClick={() =>
                          handleOpenInspectorByCode(
                            radar.boletaCodigo,
                            radar.record,
                          )
                        }
                      >
                        <div className="aud-radar__item-head">
                          <strong>{radar.title}</strong>
                          <span
                            className={`ps-badge ps-badge--${radar.badgeTone}`}
                          >
                            {radar.badge}
                          </span>
                        </div>
                        <span className="aud-radar__item-meta">
                          {radar.meta}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="aud-inspector__body">
              {/* Dictamen global de integridad */}
              {inspectorVerdict && (
                <div
                  className={`aud-verdict-box aud-verdict-box--${inspectorVerdict.variant}`}
                >
                  <div className="aud-verdict-box__row">
                    <span
                      className={`ps-badge ps-badge--${inspectorVerdict.variant}`}
                    >
                      {inspectorVerdict.badge}
                    </span>
                    {isValidUuid(inspectedCode) && (
                      <button
                        type="button"
                        className="aud-copy-btn"
                        onClick={() => void handleCopyCode(inspectedCode)}
                      >
                        {copiedUuid ? "✓ UUID copiado" : "Copiar UUID"}
                      </button>
                    )}
                  </div>
                  <p className="aud-verdict-box__headline">
                    {inspectorVerdict.headline}
                  </p>
                  <code className="aud-verdict-box__uuid">{inspectedCode}</code>
                </div>
              )}

              {/* Contexto puntual del registro clicado */}
              {selectedRecord?.kind === "reventa" && (
                <section className="aud-context-box">
                  <div className="aud-context-box__head">
                    <span className="aud-filter-label">
                      Registro de reventa seleccionado
                    </span>
                    <code>{selectedRecord.item.id}</code>
                  </div>
                  <dl className="aud-mini-dl">
                    <div>
                      <dt>Vendedor</dt>
                      <dd>
                        <code>{selectedRecord.item.vendedorId}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Comprador</dt>
                      <dd>
                        <code>{selectedRecord.item.compradorId}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Precio pactado</dt>
                      <dd>
                        <strong>{formatCop(selectedRecord.item.precio)}</strong>
                      </dd>
                    </div>
                    <div>
                      <dt>Hora Colombia</dt>
                      <dd>
                        {formatBogotaDateTime(selectedRecord.item.registradaEn).short}
                      </dd>
                    </div>
                  </dl>
                  {selectedRecord.item.marcaSospechosa && (
                    <p className="aud-fraud-reason">
                      {describeSuspicionReason(
                        selectedRecord.item,
                        dossier?.reventas,
                      )}
                    </p>
                  )}
                </section>
              )}

              {selectedRecord?.kind === "acceso" && (
                <section className="aud-context-box">
                  <div className="aud-context-box__head">
                    <span className="aud-filter-label">
                      Intento de acceso seleccionado
                    </span>
                    <code>{selectedRecord.item.id}</code>
                  </div>
                  <dl className="aud-mini-dl">
                    <div>
                      <dt>Puerta</dt>
                      <dd>
                        <strong>{selectedRecord.item.puerta}</strong>
                      </dd>
                    </div>
                    <div>
                      <dt>Dictamen</dt>
                      <dd>
                        <span
                          className={`ps-badge ${
                            selectedRecord.item.resultado === "aceptado"
                              ? "ps-badge--success"
                              : "ps-badge--danger"
                          }`}
                        >
                          {selectedRecord.item.resultado === "aceptado"
                            ? "Aceptado"
                            : "Rechazado"}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt>Motivo</dt>
                      <dd>
                        {getMotivoMeta(selectedRecord.item.motivo)?.label ??
                          "Pase válido"}
                      </dd>
                    </div>
                    <div>
                      <dt>Hora Colombia</dt>
                      <dd>
                        {formatBogotaDateTime(selectedRecord.item.registradoEn).short}
                      </dd>
                    </div>
                  </dl>
                  {selectedRecord.item.motivo && (
                    <p className="aud-motivo-explain">
                      {getMotivoMeta(selectedRecord.item.motivo)?.explanation}
                    </p>
                  )}
                </section>
              )}

              {/* Caso sin UUID válido (ej. "desconocido" por qr_invalido) */}
              {!isValidUuid(inspectedCode) ? (
                <div className="aud-non-uuid-notice">
                  <strong>Trazabilidad de inventario no aplicable</strong>
                  <p>
                    El identificador reportado (<code>{inspectedCode}</code>) no
                    corresponde a un UUID de boleta válido. Esto ocurre cuando el
                    lector de puerta rechaza un código QR corrupto o con firma
                    adulterada antes de poder asociarlo a una boleta emitida.
                  </p>
                </div>
              ) : dossier?.errorMessage ? (
                <div className="ps-alert ps-alert--danger" role="alert">
                  <strong>Consulta 360° incompleta: </strong>
                  <span>{dossier.errorMessage}</span>
                </div>
              ) : (
                <>
                  {/* Ficha consolidada de la boleta + estado-acceso */}
                  <section className="aud-dossier-grid-section">
                    <div className="aud-section-row">
                      <span className="aud-filter-label">
                        Estado consolidado de la boleta
                      </span>
                      {dossier?.loading && (
                        <span className="aud-loading-tag">Actualizando…</span>
                      )}
                    </div>

                    <div className="aud-metrics-grid">
                      <div className="aud-metric-tile">
                        <span>Estado actual</span>
                        <strong>
                          {dossier?.boleta
                            ? ESTADO_BOLETA_META[dossier.boleta.estado]?.label ??
                              dossier.boleta.estado
                            : dossier?.boletaNotFound
                              ? "No existe (404)"
                              : "—"}
                        </strong>
                      </div>

                      <div className="aud-metric-tile">
                        <span>Titular actual</span>
                        <strong>
                          {dossier?.boleta?.propietario_id ? (
                            <>
                              {resolveActorDisplay(dossier.boleta.propietario_id)
                                .name ?? dossier.boleta.propietario_id}
                            </>
                          ) : (
                            "Sin titular"
                          )}
                        </strong>
                        {dossier?.boleta?.propietario_id &&
                          resolveActorDisplay(dossier.boleta.propietario_id)
                            .name && (
                            <code>{dossier.boleta.propietario_id}</code>
                          )}
                      </div>

                      <div className="aud-metric-tile">
                        <span>Precio registrado</span>
                        <strong>
                          {formatCop(dossier?.boleta?.precio_pagado)}
                        </strong>
                      </div>

                      <div className="aud-metric-tile">
                        <span>Ingreso en puerta</span>
                        <strong
                          className={
                            dossier?.estadoAcceso?.ingreso
                              ? "aud-text-brand"
                              : undefined
                          }
                        >
                          {dossier?.estadoAcceso
                            ? dossier.estadoAcceso.ingreso
                              ? "Sí · Ya ingresó"
                              : "No ha ingresado"
                            : "—"}
                        </strong>
                      </div>

                      <div className="aud-metric-tile">
                        <span>Transferencias 2°</span>
                        <strong>
                          {dossier?.estadoAcceso !== null &&
                          dossier?.estadoAcceso !== undefined
                            ? `${dossier.estadoAcceso.transferencias} completadas`
                            : `${
                                dossier?.reventas.filter(
                                  (r) => r.estado === "completada",
                                ).length ?? 0
                              } completadas`}
                        </strong>
                      </div>

                      <div className="aud-metric-tile">
                        <span>Bloqueo antifraude</span>
                        <strong
                          className={
                            dossier?.estadoAcceso?.bloqueada
                              ? "aud-text-danger"
                              : "aud-text-success"
                          }
                        >
                          {dossier?.estadoAcceso
                            ? dossier.estadoAcceso.bloqueada
                              ? "Bloqueada"
                              : "Sin bloqueo"
                            : "—"}
                        </strong>
                      </div>
                    </div>
                  </section>
                </>
              )}

              {/* Tarjeta del evento asociado + CTA directo a Control Puerta */}
              {resolvedInspectorEventoId && resolvedInspectorVisual && (
                <section className="aud-event-card">
                  <div className="aud-event-card__media">
                    <img
                      src={resolvedInspectorVisual.bannerUrl}
                      alt=""
                      aria-hidden="true"
                      className="aud-event-card__img"
                    />
                    <div className="aud-event-card__overlay">
                      <span
                        className={`ps-badge ${
                          resolvedInspectorVisual.isTodayBogota
                            ? "ps-badge--today"
                            : "ps-badge--brand"
                        }`}
                      >
                        {resolvedInspectorVisual.dateBadge}
                      </span>
                    </div>
                  </div>

                  <div className="aud-event-card__content">
                    <span className="aud-event-card__eyebrow">
                      Evento asociado · <code>{resolvedInspectorEventoId}</code>
                    </span>
                    <h3 className="aud-event-card__title">
                      {resolvedInspectorEvento?.nombre ??
                        resolvedInspectorEventoId}
                    </h3>
                    {resolvedInspectorEvento && (
                      <p className="aud-event-card__meta">
                        {resolvedInspectorEvento.recinto} · Base{" "}
                        {formatCop(resolvedInspectorEvento.precio_base)} (Tope{" "}
                        {LEGAL_RESALE_CAP_PCT}%:{" "}
                        {formatCop(
                          (Number(resolvedInspectorEvento.precio_base) *
                            LEGAL_RESALE_CAP_PCT) /
                            100,
                        )}
                        )
                      </p>
                    )}

                    <div className="aud-event-card__actions">
                      <button
                        type="button"
                        className="ps-btn ps-btn--primary ps-btn--sm"
                        onClick={() =>
                          navigateToRoute("acceso", {
                            eventoId: resolvedInspectorEventoId,
                            puerta:
                              selectedRecord?.kind === "acceso"
                                ? selectedRecord.item.puerta
                                : undefined,
                          })
                        }
                      >
                        Ir a Puerta con este evento →
                      </button>

                      {isValidUuid(inspectedCode) && (
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          onClick={() => {
                            if (activeTab === "reventas") {
                              setReventasDraft((prev) => ({
                                ...prev,
                                boletaCodigo: inspectedCode,
                              }));
                              setReventasQuery((prev) => ({
                                ...prev,
                                boletaCodigo: inspectedCode,
                              }));
                            } else {
                              setAccesosPagina(1);
                              setAccesosDraft((prev) => ({
                                ...prev,
                                boletaCodigo: inspectedCode,
                              }));
                              setAccesosQuery((prev) => ({
                                ...prev,
                                boletaCodigo: inspectedCode,
                              }));
                            }
                          }}
                        >
                          Filtrar bitácora por boleta
                        </button>
                      )}
                    </div>
                  </div>
                </section>
              )}

              {/* Línea de tiempo forense 360° */}
              {isValidUuid(inspectedCode) && (
                <section className="aud-timeline-section">
                  <div className="aud-section-row">
                    <span className="aud-filter-label">
                      Línea de Tiempo 360° de la Boleta
                    </span>
                    <span className="aud-timeline-count">
                      {dossier?.reventas.length ?? 0} reventas ·{" "}
                      {dossier?.totalAccesos ?? 0} lecturas
                    </span>
                  </div>

                  {dossier?.loading && dossierTimeline.length === 0 ? (
                    <p className="aud-timeline-empty">
                      Reconstruyendo historial de transferencias y torniquetes…
                    </p>
                  ) : dossierTimeline.length === 0 ? (
                    <div className="aud-timeline-empty">
                      <p>
                        Esta boleta no registra transferencias en mercado
                        secundario ni lecturas en puerta hasta el momento.
                      </p>
                    </div>
                  ) : (
                    <ol className="aud-timeline">
                      {dossierTimeline.map((entry) => {
                        if (entry.kind === "reventa") {
                          const r = entry.reventa;
                          const dt = formatBogotaDateTime(r.registradaEn);
                          const estadoMeta =
                            ESTADO_REVENTA_META[r.estado] ?? {
                              label: r.estado,
                              badge: "neutral" as const,
                            };
                          return (
                            <li
                              key={entry.id}
                              className={`aud-timeline__item ${
                                r.marcaSospechosa
                                  ? "aud-timeline__item--danger"
                                  : "aud-timeline__item--brand"
                              }`}
                            >
                              <span
                                className="aud-timeline__dot"
                                aria-hidden="true"
                              />
                              <div className="aud-timeline__card">
                                <div className="aud-timeline__head">
                                  <span
                                    className={`ps-badge ps-badge--${
                                      r.marcaSospechosa
                                        ? "danger"
                                        : estadoMeta.badge
                                    }`}
                                  >
                                    {r.marcaSospechosa
                                      ? "Reventa bloqueada · Sospechosa"
                                      : `Reventa ${estadoMeta.label.toLowerCase()}`}
                                  </span>
                                  <time
                                    dateTime={r.registradaEn}
                                    title={dt.full}
                                    className="aud-timeline__time"
                                  >
                                    {dt.short}
                                  </time>
                                </div>
                                <p className="aud-timeline__desc">
                                  <code>{r.vendedorId}</code> →{" "}
                                  <code>{r.compradorId}</code> por{" "}
                                  <strong>{formatCop(r.precio)}</strong>
                                </p>
                                {r.marcaSospechosa && (
                                  <p className="aud-timeline__alert">
                                    {describeSuspicionReason(
                                      r,
                                      dossier?.reventas,
                                    )}
                                  </p>
                                )}
                              </div>
                            </li>
                          );
                        }

                        const a = entry.acceso;
                        const dt = formatBogotaDateTime(a.registradoEn);
                        const motivo = getMotivoMeta(a.motivo);
                        const accepted = a.resultado === "aceptado";
                        return (
                          <li
                            key={entry.id}
                            className={`aud-timeline__item ${
                              accepted
                                ? "aud-timeline__item--success"
                                : "aud-timeline__item--warning"
                            }`}
                          >
                            <span
                              className="aud-timeline__dot"
                              aria-hidden="true"
                            />
                            <div className="aud-timeline__card">
                              <div className="aud-timeline__head">
                                <span
                                  className={`ps-badge ${
                                    accepted
                                      ? "ps-badge--success"
                                      : "ps-badge--danger"
                                  }`}
                                >
                                  {accepted
                                    ? "Ingreso aceptado"
                                    : `Puerta: ${motivo?.label ?? "Rechazado"}`}
                                </span>
                                <time
                                  dateTime={a.registradoEn}
                                  title={dt.full}
                                  className="aud-timeline__time"
                                >
                                  {dt.short}
                                </time>
                              </div>
                              <p className="aud-timeline__desc">
                                Torniquete <strong>Puerta {a.puerta}</strong> ·{" "}
                                <code>{a.eventoId}</code>
                              </p>
                              {!accepted && motivo && (
                                <p className="aud-timeline__note">
                                  {motivo.explanation}
                                </p>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </section>
              )}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
