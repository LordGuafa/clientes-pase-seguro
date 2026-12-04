import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  isApiError,
  signTicketCode,
  subscribeSimulationChanges,
  type Boleta,
  type DemoViewProps,
  type DetalleEvento,
  type EstadoAccesoBoleta,
  type Evento,
  type PaginaBoletas,
  type PaginaEventos,
  type QrBoletaResponse,
  type RespuestaConfirmacion,
  type RespuestaReserva,
  type Reventa,
} from "../api";
import {
  DEMO_BUYER_PROFILES,
  HERO_BANNER_ASSET,
  PAYMENT_METHODS,
  formatCop,
  getEventVisual,
  shortUuid,
  type SimulatedPaymentMethod,
} from "../eventMedia";
import { navigateToRoute, parseHashQueryParams } from "../routing";
import "./BuyerView.css";

const BUYER_STORAGE_KEY = "pase-seguro:buyer-id";
const DEFAULT_BUYER_ID = DEMO_BUYER_PROFILES[0]?.id ?? "comprador-camila";
const MAX_CANTIDAD = 4;
const LEGAL_RESALE_CAP_PCT = 110;

type BuyerSubTab = "cartelera" | "mis-boletas";
type EventFilterKey = "todos" | "hoy" | "proximos" | "inactivos";
type EventosPayload = PaginaEventos | Evento[];
type BoletasPayload = PaginaBoletas | Boleta[];

interface TransferSuccessNotice {
  boletaCodigo: string;
  compradorId: string;
  vendedorId: string;
  precio: number;
  eventoNombre: string;
}

function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function readInitialBuyerId(): string {
  try {
    const fromHash = parseHashQueryParams().get("compradorId")?.trim();
    if (fromHash) return fromHash;
    if (typeof window !== "undefined" && window.sessionStorage) {
      const stored = window.sessionStorage.getItem(BUYER_STORAGE_KEY)?.trim();
      if (stored) return stored;
    }
  } catch {
    // Ignorar restricciones de sessionStorage en entornos aislados
  }
  return DEFAULT_BUYER_ID;
}

function persistBuyerId(buyerId: string): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const clean = buyerId.trim();
      if (clean) {
        window.sessionStorage.setItem(BUYER_STORAGE_KEY, clean);
      }
    }
  } catch {
    // Ignorar restricciones de almacenamiento
  }
}

function readInitialTab(): BuyerSubTab {
  const params = parseHashQueryParams();
  const rawTab = params.get("tab")?.trim().toLowerCase();
  if (rawTab === "mis-boletas" || rawTab === "boletas" || rawTab === "wallet") {
    return "mis-boletas";
  }
  if (params.get("boleta")?.trim()) {
    return "mis-boletas";
  }
  return "cartelera";
}

function normalizeEventos(payload: EventosPayload): Evento[] {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.items)) return payload.items;
  return [];
}

function normalizeBoletas(payload: BoletasPayload): { items: Boleta[]; total: number } {
  if (Array.isArray(payload)) {
    const owned = payload.filter((b) => b.estado !== "disponible");
    return { items: owned, total: owned.length };
  }
  if (payload && Array.isArray(payload.items)) {
    const owned = payload.items.filter((b) => b.estado !== "disponible");
    return {
      items: owned,
      total: typeof payload.total === "number" ? payload.total : owned.length,
    };
  }
  return { items: [], total: 0 };
}

function formatRemaining(ms: number): string {
  if (ms <= 0) return "00:00";
  const totalSec = Math.ceil(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function buildPaymentReference(prefix: string, reservaId: string): string {
  const suffix = reservaId
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toUpperCase();
  return `${prefix}-${suffix || "2026LIVE"}`;
}

function describeError(error: unknown, fallback: string): string {
  if (isApiError(error)) {
    return error.mensaje || `${fallback} (${error.codigo})`;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

function getInitialsFromId(rawId: string): string {
  const parts = rawId
    .replace(/^comprador-|^vendedor-/i, "")
    .split(/[-_\s]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }
  const single = parts[0] ?? rawId;
  return single.slice(0, 2).toUpperCase() || "ID";
}

function PaymentIcon({ methodId }: { methodId: SimulatedPaymentMethod["id"] }) {
  if (methodId === "pse") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M3 9.5 12 4l9 5.5M5 10.5v7.5M9.5 10.5v7.5M14.5 10.5v7.5M19 10.5v7.5M3 20h18"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (methodId === "card") {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2.5" y="5" width="19" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
        <path d="M2.5 9.5h19M6.5 14.5h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10.5 18h3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="m10 10.5 1.6 1.6 3-3.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function BuyerView({ request, mode }: DemoViewProps) {
  // --- Perfil activo del comprador (persistido en sessionStorage) ---
  const [compradorId, setCompradorId] = useState<string>(readInitialBuyerId);
  const [customBuyerOpen, setCustomBuyerOpen] = useState<boolean>(() => {
    const initial = readInitialBuyerId();
    return !DEMO_BUYER_PROFILES.some((p) => p.id === initial);
  });

  // --- Sub-navegación y enlaces profundos ---
  const [activeTab, setActiveTab] = useState<BuyerSubTab>(readInitialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [eventFilter, setEventFilter] = useState<EventFilterKey>("todos");

  // --- Cartelera y detalle en vivo ---
  const [eventos, setEventos] = useState<Evento[]>([]);
  const [loadingEventos, setLoadingEventos] = useState(true);
  const [eventosError, setEventosError] = useState<string | null>(null);

  const [selectedEventId, setSelectedEventId] = useState<string>(
    () => parseHashQueryParams().get("eventoId")?.trim() ?? "",
  );
  const [eventDetail, setEventDetail] = useState<DetalleEvento | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // --- Checkout de 2 pasos (Reserva -> Confirmación QR) ---
  const [cantidad, setCantidad] = useState(1);
  const [paymentMethodId, setPaymentMethodId] = useState<SimulatedPaymentMethod["id"]>("pse");
  const [reserving, setReserving] = useState(false);
  const [reserva, setReserva] = useState<RespuestaReserva | null>(null);
  const [referenciaPago, setReferenciaPago] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [confirming, setConfirming] = useState(false);
  const [confirmacion, setConfirmacion] = useState<RespuestaConfirmacion | null>(null);
  const [confirmedQrByCode, setConfirmedQrByCode] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  // --- Billetera Digital («Mis Boletas y Pases QR») ---
  const [walletTickets, setWalletTickets] = useState<Boleta[]>([]);
  const [walletTotal, setWalletTotal] = useState(0);
  const [loadingWallet, setLoadingWallet] = useState(true);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [selectedWalletCode, setSelectedWalletCode] = useState<string>(
    () => parseHashQueryParams().get("boleta")?.trim() ?? "",
  );

  // --- Datos en vivo por boleta (QR PNG + Estado de acceso) ---
  const [qrMap, setQrMap] = useState<Record<string, QrBoletaResponse | null>>({});
  const [qrErrorMap, setQrErrorMap] = useState<Record<string, string | null>>({});
  const [qrErrorCodeMap, setQrErrorCodeMap] = useState<Record<string, string | null>>({});
  const [loadingQrMap, setLoadingQrMap] = useState<Record<string, boolean>>({});

  const [accessMap, setAccessMap] = useState<Record<string, EstadoAccesoBoleta | null>>({});
  const [accessErrorMap, setAccessErrorMap] = useState<Record<string, string | null>>({});
  const [loadingAccessMap, setLoadingAccessMap] = useState<Record<string, boolean>>({});
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  // --- Reventa protegida (tope 110%) ---
  const [resaleOpen, setResaleOpen] = useState(false);
  const [transferBuyerId, setTransferBuyerId] = useState("comprador-demo-1");
  const [transferPrice, setTransferPrice] = useState("");
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferBlockedCode, setTransferBlockedCode] = useState<string | null>(null);
  const [transferSuccess, setTransferSuccess] = useState<TransferSuccessNotice | null>(null);

  // --- Referencias de control asíncrono y DOM ---
  const mountedRef = useRef(true);
  const eventosReqRef = useRef(0);
  const detailReqRef = useRef(0);
  const walletReqRef = useRef(0);
  const qrReqSeqRef = useRef<Record<string, number>>({});
  const accessReqSeqRef = useRef<Record<string, number>>({});
  const customBuyerInputRef = useRef<HTMLInputElement | null>(null);
  const qrCopyInputRef = useRef<HTMLInputElement | null>(null);
  const passCardRef = useRef<HTMLDivElement | null>(null);

  const searchInputId = useId();
  const customBuyerInputId = useId();
  const paymentRefInputId = useId();
  const qrCopyInputId = useId();
  const transferTargetInputId = useId();
  const transferPriceInputId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Persistir comprador activo en sessionStorage
  useEffect(() => {
    const trimmed = compradorId.trim();
    if (trimmed) {
      persistBuyerId(trimmed);
    }
  }, [compradorId]);

  // Escuchar cambios de hash entrantes (?eventoId=... | ?tab=mis-boletas | ?boleta=...)
  useEffect(() => {
    const syncFromHash = () => {
      const params = parseHashQueryParams();
      const qEvento = params.get("eventoId")?.trim();
      const qTab = params.get("tab")?.trim().toLowerCase();
      const qBoleta = params.get("boleta")?.trim();
      const qComprador = params.get("compradorId")?.trim();

      if (qComprador) {
        setCompradorId(qComprador);
        setCustomBuyerOpen(!DEMO_BUYER_PROFILES.some((p) => p.id === qComprador));
      }

      if (qBoleta) {
        setSelectedWalletCode(qBoleta);
        setActiveTab("mis-boletas");
        return;
      }

      if (qTab === "mis-boletas" || qTab === "boletas" || qTab === "wallet") {
        setActiveTab("mis-boletas");
      } else if (qTab === "cartelera" || qEvento) {
        setActiveTab("cartelera");
      }

      if (qEvento) {
        setSelectedEventId(qEvento);
      }
    };

    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, []);

  // --- Carga de Cartelera ---
  const loadEventos = useCallback(
    async (silent = false) => {
      const reqId = eventosReqRef.current + 1;
      eventosReqRef.current = reqId;
      if (!silent) {
        setLoadingEventos(true);
      }
      setEventosError(null);

      try {
        const response = await request<EventosPayload>("/eventos?limit=50");
        if (!mountedRef.current || eventosReqRef.current !== reqId) return;
        const list = normalizeEventos(response);
        setEventos(list);
        setSelectedEventId((current) => {
          const hashEvento = parseHashQueryParams().get("eventoId")?.trim() ?? "";
          if (hashEvento && list.some((ev) => ev.id === hashEvento)) {
            return hashEvento;
          }
          if (current && list.some((ev) => ev.id === current)) {
            return current;
          }
          const todayActive = list.find(
            (ev) => ev.estado === "activo" && getEventVisual(ev).isTodayBogota,
          );
          const firstActive = list.find((ev) => ev.estado === "activo");
          return todayActive?.id ?? firstActive?.id ?? list[0]?.id ?? "";
        });
      } catch (error) {
        if (!mountedRef.current || eventosReqRef.current !== reqId) return;
        if (!silent) {
          setEventos([]);
        }
        setEventosError(describeError(error, "No fue posible consultar la cartelera oficial."));
      } finally {
        if (mountedRef.current && eventosReqRef.current === reqId) {
          setLoadingEventos(false);
        }
      }
    },
    [request],
  );

  // --- Carga de Detalle y Aforo en Vivo ---
  const loadEventDetail = useCallback(
    async (eventoId: string, silent = false) => {
      const reqId = detailReqRef.current + 1;
      detailReqRef.current = reqId;
      if (!eventoId) {
        setEventDetail(null);
        setLoadingDetail(false);
        return;
      }
      if (!silent) {
        setLoadingDetail(true);
      }
      try {
        const detail = await request<DetalleEvento>(`/eventos/${encodeURIComponent(eventoId)}`);
        if (!mountedRef.current || detailReqRef.current !== reqId) return;
        setEventDetail(detail);
      } catch {
        if (!mountedRef.current || detailReqRef.current !== reqId) return;
        if (!silent) {
          setEventDetail(null);
        }
      } finally {
        if (mountedRef.current && detailReqRef.current === reqId) {
          setLoadingDetail(false);
        }
      }
    },
    [request],
  );

  // --- Carga de Billetera del Comprador Activo ---
  const loadBuyerTickets = useCallback(
    async (silent = false, preferredCode?: string) => {
      const trimmedBuyer = compradorId.trim();
      const reqId = walletReqRef.current + 1;
      walletReqRef.current = reqId;

      if (!trimmedBuyer) {
        setWalletTickets([]);
        setWalletTotal(0);
        setLoadingWallet(false);
        setWalletError(null);
        return;
      }

      if (!silent) {
        setLoadingWallet(true);
      }
      setWalletError(null);

      try {
        const payload = await request<BoletasPayload>(
          `/boletas?propietarioId=${encodeURIComponent(trimmedBuyer)}&limit=50`,
        );
        if (!mountedRef.current || walletReqRef.current !== reqId) return;
        const { items, total } = normalizeBoletas(payload);

        // Ordenar: vendidas primero, luego reservadas, luego usadas
        const rank: Record<Boleta["estado"], number> = {
          vendida: 0,
          reservada: 1,
          usada: 2,
          disponible: 3,
        };
        const sorted = [...items].sort((a, b) => rank[a.estado] - rank[b.estado]);

        setWalletTickets(sorted);
        setWalletTotal(total);
        setSelectedWalletCode((current) => {
          if (preferredCode && sorted.some((t) => t.codigo === preferredCode)) {
            return preferredCode;
          }
          if (current && sorted.some((t) => t.codigo === current)) {
            return current;
          }
          const firstVendida = sorted.find((t) => t.estado === "vendida");
          return firstVendida?.codigo ?? sorted[0]?.codigo ?? "";
        });
      } catch (error) {
        if (!mountedRef.current || walletReqRef.current !== reqId) return;
        if (!silent) {
          setWalletTickets([]);
          setWalletTotal(0);
        }
        setWalletError(describeError(error, "No se pudieron cargar las boletas del comprador."));
      } finally {
        if (mountedRef.current && walletReqRef.current === reqId) {
          setLoadingWallet(false);
        }
      }
    },
    [compradorId, request],
  );

  // --- Consultas por boleta: Estado de Acceso y QR PNG ---
  const fetchTicketAccess = useCallback(
    async (codigo: string) => {
      const seq = (accessReqSeqRef.current[codigo] ?? 0) + 1;
      accessReqSeqRef.current[codigo] = seq;
      setLoadingAccessMap((prev) => ({ ...prev, [codigo]: true }));
      setAccessErrorMap((prev) => ({ ...prev, [codigo]: null }));

      try {
        const status = await request<EstadoAccesoBoleta>(
          `/boletas/${encodeURIComponent(codigo)}/estado-acceso`,
        );
        if (!mountedRef.current || accessReqSeqRef.current[codigo] !== seq) return;
        setAccessMap((prev) => ({ ...prev, [codigo]: status }));
      } catch (error) {
        if (!mountedRef.current || accessReqSeqRef.current[codigo] !== seq) return;
        setAccessErrorMap((prev) => ({
          ...prev,
          [codigo]: describeError(error, "No fue posible verificar el estado en puerta."),
        }));
      } finally {
        if (mountedRef.current && accessReqSeqRef.current[codigo] === seq) {
          setLoadingAccessMap((prev) => ({ ...prev, [codigo]: false }));
        }
      }
    },
    [request],
  );

  const fetchTicketQr = useCallback(
    async (codigo: string) => {
      const seq = (qrReqSeqRef.current[codigo] ?? 0) + 1;
      qrReqSeqRef.current[codigo] = seq;
      setLoadingQrMap((prev) => ({ ...prev, [codigo]: true }));
      setQrErrorMap((prev) => ({ ...prev, [codigo]: null }));
      setQrErrorCodeMap((prev) => ({ ...prev, [codigo]: null }));

      try {
        const qr = await request<QrBoletaResponse>(
          `/boletas/${encodeURIComponent(codigo)}/qr?formato=json`,
        );
        if (!mountedRef.current || qrReqSeqRef.current[codigo] !== seq) return;
        setQrMap((prev) => ({ ...prev, [codigo]: qr }));
      } catch (error) {
        if (!mountedRef.current || qrReqSeqRef.current[codigo] !== seq) return;
        setQrMap((prev) => ({ ...prev, [codigo]: null }));
        setQrErrorCodeMap((prev) => ({
          ...prev,
          [codigo]: isApiError(error) ? error.codigo : "error_qr",
        }));
        setQrErrorMap((prev) => ({
          ...prev,
          [codigo]: describeError(error, "No fue posible generar la imagen PNG del QR."),
        }));
      } finally {
        if (mountedRef.current && qrReqSeqRef.current[codigo] === seq) {
          setLoadingQrMap((prev) => ({ ...prev, [codigo]: false }));
        }
      }
    },
    [request],
  );

  // Reiniciar estado transitorio al cambiar el modo (simulation <-> gateway)
  useEffect(() => {
    qrReqSeqRef.current = {};
    accessReqSeqRef.current = {};
    setReserva(null);
    setConfirmacion(null);
    setActionError(null);
    setQrMap({});
    setQrErrorMap({});
    setQrErrorCodeMap({});
    setLoadingQrMap({});
    setAccessMap({});
    setAccessErrorMap({});
    setLoadingAccessMap({});
    setCopyFeedback(null);
    setTransferError(null);
    setTransferBlockedCode(null);
    setTransferSuccess(null);
    void loadEventos();
  }, [mode, loadEventos]);

  // Recargar detalle al cambiar evento seleccionado
  useEffect(() => {
    void loadEventDetail(selectedEventId);
  }, [selectedEventId, loadEventDetail]);

  // Recargar billetera al cambiar compradorId o modo
  useEffect(() => {
    void loadBuyerTickets();
  }, [loadBuyerTickets]);

  // Suscripción en tiempo real al simulador local
  useEffect(() => {
    if (mode !== "simulation") return;
    return subscribeSimulationChanges(() => {
      void loadBuyerTickets(true);
      void loadEventos(true);
      if (selectedEventId) {
        void loadEventDetail(selectedEventId, true);
      }
      if (selectedWalletCode) {
        void fetchTicketAccess(selectedWalletCode);
        void fetchTicketQr(selectedWalletCode);
      }
    });
  }, [
    mode,
    selectedEventId,
    selectedWalletCode,
    loadBuyerTickets,
    loadEventos,
    loadEventDetail,
    fetchTicketAccess,
    fetchTicketQr,
  ]);

  // Reloj cada segundo para la cuenta regresiva MM:SS de reserva activa
  useEffect(() => {
    if (!reserva || confirmacion) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [reserva, confirmacion]);

  // --- Datos derivados de Cartelera y Perfil ---
  const eventosById = useMemo(() => {
    const map = new Map<string, Evento>();
    for (const ev of eventos) {
      map.set(ev.id, ev);
    }
    return map;
  }, [eventos]);

  const activeEvents = useMemo(
    () => eventos.filter((ev) => ev.estado === "activo"),
    [eventos],
  );

  const todayActiveEvents = useMemo(
    () => activeEvents.filter((ev) => getEventVisual(ev).isTodayBogota),
    [activeEvents],
  );

  const featuredTodayEvent = todayActiveEvents[0] ?? null;

  const activeProfile = useMemo(
    () => DEMO_BUYER_PROFILES.find((p) => p.id === compradorId.trim()) ?? null,
    [compradorId],
  );

  const activeBuyerDisplayName = activeProfile ? activeProfile.name : compradorId.trim() || "Sin ID";

  const filterCounts = useMemo(() => {
    let hoy = 0;
    let proximos = 0;
    let inactivos = 0;
    for (const ev of eventos) {
      const vis = getEventVisual(ev);
      if (ev.estado !== "activo") {
        inactivos += 1;
      } else if (vis.isTodayBogota) {
        hoy += 1;
      } else {
        proximos += 1;
      }
    }
    return {
      todos: eventos.length,
      hoy,
      proximos,
      inactivos,
    };
  }, [eventos]);

  const filteredEventos = useMemo(() => {
    const needle = normalizeSearchText(searchQuery);
    return eventos.filter((ev) => {
      const vis = getEventVisual(ev);
      if (eventFilter === "hoy" && !(ev.estado === "activo" && vis.isTodayBogota)) {
        return false;
      }
      if (eventFilter === "proximos" && !(ev.estado === "activo" && !vis.isTodayBogota)) {
        return false;
      }
      if (eventFilter === "inactivos" && ev.estado === "activo") {
        return false;
      }
      if (!needle) return true;
      const haystack = normalizeSearchText(`${ev.nombre} ${ev.recinto} ${ev.id} ${vis.category}`);
      return haystack.includes(needle);
    });
  }, [eventos, eventFilter, searchQuery]);

  const selectedEvent = useMemo(() => {
    if (eventDetail && eventDetail.id === selectedEventId) {
      return eventDetail;
    }
    return eventosById.get(selectedEventId) ?? null;
  }, [eventDetail, eventosById, selectedEventId]);

  const selectedEventVisual = useMemo(
    () => (selectedEvent ? getEventVisual(selectedEvent) : null),
    [selectedEvent],
  );

  const availableTickets =
    eventDetail && eventDetail.id === selectedEventId ? eventDetail.boletas_disponibles : null;

  const buyerTicketsForSelectedEvent = useMemo(() => {
    if (!selectedEventId) return 0;
    return walletTickets.filter((b) => b.evento_id === selectedEventId).length;
  }, [walletTickets, selectedEventId]);

  useEffect(() => {
    if (availableTickets !== null && availableTickets > 0 && cantidad > availableTickets) {
      setCantidad(Math.min(MAX_CANTIDAD, availableTickets));
    }
  }, [availableTickets, cantidad]);

  const selectedPaymentMethod = useMemo(
    () => PAYMENT_METHODS.find((m) => m.id === paymentMethodId) ?? PAYMENT_METHODS[0],
    [paymentMethodId],
  );

  const estimatedSubtotal = useMemo(() => {
    if (!selectedEvent) return 0;
    return Number(selectedEvent.precio_base) * cantidad;
  }, [selectedEvent, cantidad]);

  const reservationRemainingMs = useMemo(() => {
    if (!reserva) return 0;
    const expiresAt = Date.parse(reserva.venceEn);
    if (Number.isNaN(expiresAt)) return 0;
    return Math.max(0, expiresAt - nowMs);
  }, [reserva, nowMs]);

  const isReservationExpired = Boolean(reserva && !confirmacion && reservationRemainingMs <= 0);

  // --- Datos derivados de Billetera Digital ---
  const activeWalletCount = useMemo(
    () => walletTickets.filter((t) => t.estado === "vendida").length,
    [walletTickets],
  );

  const selectedWalletTicket = useMemo(() => {
    if (walletTickets.length === 0) return null;
    return (
      walletTickets.find((t) => t.codigo === selectedWalletCode) ??
      walletTickets.find((t) => t.estado === "vendida") ??
      walletTickets[0] ??
      null
    );
  }, [walletTickets, selectedWalletCode]);

  const selectedWalletEvent = useMemo(() => {
    if (!selectedWalletTicket) return null;
    return eventosById.get(selectedWalletTicket.evento_id) ?? null;
  }, [selectedWalletTicket, eventosById]);

  const selectedWalletVisual = useMemo(() => {
    if (selectedWalletEvent) {
      return getEventVisual(selectedWalletEvent);
    }
    if (selectedWalletTicket) {
      return getEventVisual({
        id: selectedWalletTicket.evento_id,
        nombre: selectedWalletTicket.evento_id,
      });
    }
    return null;
  }, [selectedWalletEvent, selectedWalletTicket]);

  // Cargar QR PNG y Estado Acceso al seleccionar una boleta en la billetera
  useEffect(() => {
    setCopyFeedback(null);
    setTransferError(null);
    setTransferBlockedCode(null);

    if (!selectedWalletTicket) return;
    const codigo = selectedWalletTicket.codigo;
    void fetchTicketAccess(codigo);
    if (selectedWalletTicket.estado === "vendida" || selectedWalletTicket.estado === "usada") {
      void fetchTicketQr(codigo);
    }
  }, [selectedWalletTicket, fetchTicketAccess, fetchTicketQr]);

  // Inicializar precio base y destinatario sugerido para reventa protegida
  useEffect(() => {
    if (!selectedWalletTicket) return;
    const basePrice = selectedWalletEvent
      ? Number(selectedWalletEvent.precio_base)
      : Number(selectedWalletTicket.precio_pagado ?? 0);
    if (Number.isFinite(basePrice) && basePrice > 0) {
      setTransferPrice(String(Math.round(basePrice)));
    }
    const currentOwner = selectedWalletTicket.propietario_id ?? compradorId.trim();
    const suggestedTarget = DEMO_BUYER_PROFILES.find((p) => p.id !== currentOwner);
    if (suggestedTarget) {
      setTransferBuyerId((prev) => (prev === currentOwner || !prev.trim() ? suggestedTarget.id : prev));
    }
  }, [selectedWalletTicket, selectedWalletEvent, compradorId]);

  const activeTicketCode = selectedWalletTicket?.codigo ?? "";
  const activeQr = activeTicketCode ? qrMap[activeTicketCode] ?? null : null;
  const activeQrError = activeTicketCode ? qrErrorMap[activeTicketCode] ?? null : null;
  const activeQrErrorCode = activeTicketCode ? qrErrorCodeMap[activeTicketCode] ?? null : null;
  const isLoadingQr = activeTicketCode ? Boolean(loadingQrMap[activeTicketCode]) : false;

  const activeAccess = activeTicketCode ? accessMap[activeTicketCode] ?? null : null;
  const activeAccessError = activeTicketCode ? accessErrorMap[activeTicketCode] ?? null : null;
  const isLoadingAccess = activeTicketCode ? Boolean(loadingAccessMap[activeTicketCode]) : false;

  const activeQrImageSrc = useMemo(() => {
    if (!activeQr || activeQr.degradado) return null;
    if (activeQr.dataUrl) return activeQr.dataUrl;
    if (activeQr.imagenBase64) return `data:image/png;base64,${activeQr.imagenBase64}`;
    return null;
  }, [activeQr]);

  // Respaldo del string QR firmado (incluye signTicketCode en simulación para probar 409/403 en puerta)
  const codigoQrEfectivo = useMemo(() => {
    if (!selectedWalletTicket) return "";
    const code = selectedWalletTicket.codigo;
    if (activeQr?.codigoQr) return activeQr.codigoQr;
    if (confirmedQrByCode[code]) return confirmedQrByCode[code];
    if (mode === "simulation" && selectedWalletTicket.estado !== "reservada") {
      return signTicketCode(code);
    }
    return "";
  }, [selectedWalletTicket, activeQr, confirmedQrByCode, mode]);

  const resaleBasePrice = useMemo(() => {
    if (selectedWalletEvent) return Number(selectedWalletEvent.precio_base);
    if (selectedWalletTicket?.precio_pagado) return Number(selectedWalletTicket.precio_pagado);
    return 0;
  }, [selectedWalletEvent, selectedWalletTicket]);

  const resaleMaxLegalPrice = useMemo(() => {
    if (!Number.isFinite(resaleBasePrice) || resaleBasePrice <= 0) return 0;
    return Math.floor((resaleBasePrice * LEGAL_RESALE_CAP_PCT) / 100);
  }, [resaleBasePrice]);

  // --- Acciones de Usuario ---
  const handleSwitchBuyer = (nextBuyerId: string, openCustom = false) => {
    setCompradorId(nextBuyerId);
    setCustomBuyerOpen(openCustom);
    setActionError(null);
    setTransferError(null);
    setTransferBlockedCode(null);
    if (reserva && reserva.compradorId !== nextBuyerId.trim()) {
      setReserva(null);
      setConfirmacion(null);
    }
    if (openCustom) {
      window.requestAnimationFrame(() => {
        customBuyerInputRef.current?.focus();
        customBuyerInputRef.current?.select();
      });
    }
  };

  const handleSelectEvent = (eventoId: string) => {
    setSelectedEventId(eventoId);
    setActionError(null);
    if (reserva && reserva.eventoId !== eventoId) {
      setReserva(null);
      setConfirmacion(null);
    }
  };

  const handleSelectPaymentMethod = (method: SimulatedPaymentMethod) => {
    setPaymentMethodId(method.id);
    if (reserva && !confirmacion) {
      setReferenciaPago(buildPaymentReference(method.prefix, reserva.id));
    }
  };

  const handleRefreshAll = async () => {
    await Promise.all([
      loadEventos(),
      loadBuyerTickets(),
      selectedEventId ? loadEventDetail(selectedEventId) : Promise.resolve(),
    ]);
  };

  const handleReserve = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedEvent) return;
    const trimmedBuyer = compradorId.trim();
    if (!trimmedBuyer) {
      setActionError("Indica un identificador de comprador activo antes de reservar.");
      setCustomBuyerOpen(true);
      return;
    }

    setReserving(true);
    setActionError(null);
    setConfirmacion(null);

    try {
      const response = await request<RespuestaReserva>("/compras/reservar", {
        method: "POST",
        body: {
          eventoId: selectedEvent.id,
          compradorId: trimmedBuyer,
          cantidad,
        },
      });
      if (!mountedRef.current) return;
      setReserva(response);
      setReferenciaPago(buildPaymentReference(selectedPaymentMethod.prefix, response.id));
      setNowMs(Date.now());
      void loadEventDetail(selectedEvent.id, true);
      void loadBuyerTickets(true);
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(describeError(error, "No fue posible reservar las boletas seleccionadas."));
    } finally {
      if (mountedRef.current) {
        setReserving(false);
      }
    }
  };

  const handleConfirmPayment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!reserva) return;
    const trimmedRef = referenciaPago.trim();
    if (!trimmedRef) {
      setActionError("Ingresa o selecciona una referencia de pago válida para emitir el QR.");
      return;
    }

    setConfirming(true);
    setActionError(null);

    try {
      const response = await request<RespuestaConfirmacion>(
        `/compras/${encodeURIComponent(reserva.id)}/confirmar`,
        {
          method: "POST",
          body: { referenciaPago: trimmedRef },
        },
      );
      if (!mountedRef.current) return;

      const qrLookup: Record<string, string> = {};
      for (const item of response.boletas) {
        qrLookup[item.codigo] = item.codigoQr;
      }
      setConfirmedQrByCode((prev) => ({ ...prev, ...qrLookup }));
      setConfirmacion(response);

      const firstNewCode = response.boletas[0]?.codigo;
      if (firstNewCode) {
        setSelectedWalletCode(firstNewCode);
      }
      await Promise.all([
        loadBuyerTickets(true, firstNewCode),
        loadEventDetail(response.eventoId, true),
      ]);
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(describeError(error, "No fue posible confirmar el pago de la reserva."));
    } finally {
      if (mountedRef.current) {
        setConfirming(false);
      }
    }
  };

  const handleOpenEmittedPass = (boletaCodigo?: string) => {
    if (boletaCodigo) {
      setSelectedWalletCode(boletaCodigo);
    }
    setActiveTab("mis-boletas");
    window.requestAnimationFrame(() => {
      passCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const handleCopyQr = async () => {
    if (!codigoQrEfectivo) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(codigoQrEfectivo);
        setCopyFeedback("Código QR firmado copiado al portapapeles.");
        return;
      }
    } catch {
      // Fallback seleccionando el campo de texto
    }
    if (qrCopyInputRef.current) {
      qrCopyInputRef.current.focus();
      qrCopyInputRef.current.select();
    }
    setCopyFeedback("Selecciona el código firmado en pantalla y presiona Ctrl/Cmd + C.");
  };

  const handleTransferTicket = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedWalletTicket) return;

    const sellerId = (selectedWalletTicket.propietario_id ?? compradorId).trim();
    const targetBuyer = transferBuyerId.trim();
    const numericPrice = Number(transferPrice);

    if (!targetBuyer) {
      setTransferError("Selecciona o escribe el comprador destinatario.");
      return;
    }
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setTransferError("Ingresa un valor en COP mayor a $0.");
      return;
    }

    const ticketCode = selectedWalletTicket.codigo;
    const eventTitle = selectedWalletEvent?.nombre ?? selectedWalletTicket.evento_id;

    setTransferring(true);
    setTransferError(null);
    setTransferBlockedCode(null);
    setTransferSuccess(null);

    try {
      const result = await request<Reventa>("/reventas/transferir", {
        method: "POST",
        body: {
          boletaCodigo: ticketCode,
          vendedorId: sellerId,
          compradorId: targetBuyer,
          precio: numericPrice,
        },
      });
      if (!mountedRef.current) return;

      setTransferSuccess({
        boletaCodigo: result.boletaCodigo,
        compradorId: result.compradorId,
        vendedorId: result.vendedorId,
        precio: result.precio,
        eventoNombre: eventTitle,
      });
      setResaleOpen(false);
      await loadBuyerTickets(true);
    } catch (error) {
      if (!mountedRef.current) return;
      if (isApiError(error)) {
        setTransferBlockedCode(error.codigo);
      }
      setTransferError(
        describeError(error, "La transferencia fue rechazada por las reglas de reventa protegida."),
      );
      void fetchTicketAccess(ticketCode);
      void fetchTicketQr(ticketCode);
    } finally {
      if (mountedRef.current) {
        setTransferring(false);
      }
    }
  };

  const heroBannerSrc = featuredTodayEvent
    ? getEventVisual(featuredTodayEvent).bannerUrl
    : HERO_BANNER_ASSET;

  const availabilityPct = useMemo(() => {
    if (!selectedEvent || availableTickets === null || selectedEvent.aforo <= 0) {
      return 100;
    }
    return Math.max(0, Math.min(100, Math.round((availableTickets / selectedEvent.aforo) * 100)));
  }, [selectedEvent, availableTickets]);

  const isTicketBlocked = Boolean(
    activeAccess?.bloqueada || activeQrErrorCode === "boleta_bloqueada",
  );
  const isTicketUsed = Boolean(
    selectedWalletTicket?.estado === "usada" ||
      activeAccess?.ingreso ||
      activeQrErrorCode === "boleta_ya_usada",
  );

  return (
    <section className="buyer-view" aria-labelledby="buyer-stage-title">
      {/* 1. STAGE HERO DE TIENDA OFICIAL */}
      <header className="ps-stage-banner">
        <img
          src={heroBannerSrc}
          alt=""
          className="ps-stage-banner__bg"
          aria-hidden="true"
        />
        <div className="ps-stage-banner__scrim" aria-hidden="true" />

        <div className="ps-stage-banner__inner">
          <div className="ps-stage-banner__copy">
            <span className="ps-kicker">PASE SEGURO LIVE · TIENDA OFICIAL</span>
            <h1 id="buyer-stage-title" className="ps-stage-title">
              Conciertos, festivales y artes escénicas en vivo
            </h1>
            <p className="ps-stage-subtitle">
              Compra a precio oficial, recibe tu pase QR con firma criptográfica al instante y
              transfiere con tope legal antifraude del {LEGAL_RESALE_CAP_PCT}%.
            </p>
          </div>

          <div className="ps-stage-actions">
            {featuredTodayEvent && (
              <button
                type="button"
                className="buyer-hero-spotlight"
                onClick={() => {
                  setActiveTab("cartelera");
                  handleSelectEvent(featuredTodayEvent.id);
                }}
                title="Seleccionar función destacada de hoy en cartelera"
              >
                <span className="buyer-hero-spotlight__dot" aria-hidden="true" />
                <span className="buyer-hero-spotlight__body">
                  <span className="buyer-hero-spotlight__kicker">
                    DESTACADO HOY · {getEventVisual(featuredTodayEvent).timeBogota}
                  </span>
                  <strong className="buyer-hero-spotlight__name">
                    {featuredTodayEvent.nombre}
                  </strong>
                </span>
              </button>
            )}

            <button
              type="button"
              className="ps-btn ps-btn--glass"
              onClick={() => void handleRefreshAll()}
              disabled={loadingEventos}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M20 11a8 8 0 1 0 2 5.3M20 4v7h-7"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {loadingEventos ? "Actualizando…" : "Recargar cartelera"}
            </button>
          </div>
        </div>
      </header>

      {/* FRANJA DE KPIs DE LA TIENDA */}
      <div className="ps-kpi-grid" aria-label="Resumen en vivo de tienda y billetera">
        <div className="ps-kpi-card">
          <span className="ps-kpi-card__label">Funciones en venta</span>
          <span className="ps-kpi-card__value">{activeEvents.length}</span>
          <span className="ps-kpi-card__meta">
            De {eventos.length} {eventos.length === 1 ? "evento publicado" : "eventos publicados"}
          </span>
        </div>

        <div className="ps-kpi-card ps-kpi-card--gold">
          <span className="ps-kpi-card__label">Cartelera hoy (Bogotá)</span>
          <span className="ps-kpi-card__value">{todayActiveEvents.length}</span>
          <span className="ps-kpi-card__meta">
            {todayActiveEvents.length > 0
              ? "Habilitadas para validación en puerta"
              : "Sin funciones programadas hoy"}
          </span>
        </div>

        <div className="ps-kpi-card ps-kpi-card--cyan">
          <span className="ps-kpi-card__label">Mis pases listos</span>
          <span className="ps-kpi-card__value">{activeWalletCount}</span>
          <span className="ps-kpi-card__meta">
            {walletTotal} {walletTotal === 1 ? "boleta total" : "boletas totales"} ·{" "}
            {activeBuyerDisplayName}
          </span>
        </div>

        <div className="ps-kpi-card ps-kpi-card--success">
          <span className="ps-kpi-card__label">Reventa protegida</span>
          <span className="ps-kpi-card__value">Máx. {LEGAL_RESALE_CAP_PCT}%</span>
          <span className="ps-kpi-card__meta">Tope legal automático y bloqueo de acaparamiento</span>
        </div>
      </div>

      {/* 2. BARRA DE PERFIL ACTIVO DEL COMPRADOR (1 CLIC + SESSIONSTORAGE) */}
      <section
        className="ps-surface-card buyer-profile-bar"
        aria-label="Perfil activo del comprador"
      >
        <div className="buyer-profile-bar__head">
          <div className="buyer-profile-bar__title-wrap">
            <span className="buyer-profile-bar__eyebrow">Comprador activo (cambio en 1 clic)</span>
            <p className="buyer-profile-bar__hint">
              Alterna entre perfiles con pases reales o usa otro identificador sin perder sesión al
              cambiar de vista.
            </p>
          </div>
          <span className="ps-badge ps-badge--brand">
            ID activo: <code>{compradorId.trim() || "—"}</code>
          </span>
        </div>

        <div className="buyer-profile-bar__chips" role="group" aria-label="Perfiles de demostración">
          {DEMO_BUYER_PROFILES.map((profile) => {
            const isSelected = !customBuyerOpen && compradorId.trim() === profile.id;
            return (
              <button
                key={profile.id}
                type="button"
                className={`buyer-profile-chip ${isSelected ? "is-active" : ""}`}
                aria-pressed={isSelected}
                title={profile.hint}
                onClick={() => handleSwitchBuyer(profile.id, false)}
              >
                <span className="buyer-profile-chip__avatar" aria-hidden="true">
                  {profile.initials}
                </span>
                <span className="buyer-profile-chip__info">
                  <span className="buyer-profile-chip__name">{profile.name}</span>
                  <span className="buyer-profile-chip__badge">{profile.badge}</span>
                </span>
              </button>
            );
          })}

          <button
            type="button"
            className={`buyer-profile-chip buyer-profile-chip--custom ${
              customBuyerOpen ? "is-active" : ""
            }`}
            aria-pressed={customBuyerOpen}
            onClick={() => handleSwitchBuyer(compradorId, true)}
          >
            <span className="buyer-profile-chip__avatar" aria-hidden="true">
              {customBuyerOpen ? getInitialsFromId(compradorId) : "+"}
            </span>
            <span className="buyer-profile-chip__info">
              <span className="buyer-profile-chip__name">Otro ID</span>
              <span className="buyer-profile-chip__badge">Personalizado</span>
            </span>
          </button>
        </div>

        {customBuyerOpen && (
          <div className="buyer-profile-bar__custom-row">
            <label htmlFor={customBuyerInputId} className="buyer-profile-bar__custom-label">
              Identificador de comprador personalizado:
            </label>
            <input
              ref={customBuyerInputRef}
              id={customBuyerInputId}
              type="text"
              value={compradorId}
              onChange={(e) => setCompradorId(e.target.value)}
              placeholder="Ej. comprador-laura, comprador-sofia..."
              maxLength={80}
              className="buyer-profile-bar__custom-input"
            />
          </div>
        )}
      </section>

      {/* 3. SUB-NAVEGACIÓN PRINCIPAL (.ps-subnav) */}
      <div className="buyer-nav-row">
        <div className="ps-subnav" role="tablist" aria-label="Secciones de tienda y billetera">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "cartelera"}
            className={`ps-subnav__btn ${activeTab === "cartelera" ? "is-active" : ""}`}
            onClick={() => setActiveTab("cartelera")}
          >
            <span>Explorar Cartelera</span>
            <span className="ps-count-pill">{activeEvents.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "mis-boletas"}
            className={`ps-subnav__btn ${activeTab === "mis-boletas" ? "is-active" : ""}`}
            onClick={() => setActiveTab("mis-boletas")}
          >
            <span>Mis Boletas y Pases QR</span>
            <span className="ps-count-pill">{walletTotal}</span>
          </button>
        </div>

        {activeProfile && (
          <p className="buyer-nav-row__context">
            <strong>{activeProfile.name}:</strong> {activeProfile.hint}
          </p>
        )}
      </div>

      {/* ALERTAS GLOBALES DE RED / OPERACIÓN */}
      {eventosError && (
        <div className="ps-alert ps-alert--danger buyer-banner-alert" role="alert">
          <span>{eventosError}</span>
          <button
            type="button"
            className="ps-btn ps-btn--secondary ps-btn--sm"
            onClick={() => void loadEventos()}
          >
            Reintentar
          </button>
        </div>
      )}

      {actionError && activeTab === "cartelera" && (
        <div className="ps-alert ps-alert--danger buyer-banner-alert" role="alert">
          <span>{actionError}</span>
          <button
            type="button"
            className="ps-btn ps-btn--secondary ps-btn--sm"
            onClick={() => setActionError(null)}
          >
            Cerrar
          </button>
        </div>
      )}

      {/* =====================================================================
          PESTAÑA 1: EXPLORAR CARTELERA + CHECKOUT LATERAL STICKY
          ===================================================================== */}
      {activeTab === "cartelera" ? (
        <div className="buyer-store-grid">
          {/* COLUMNA IZQUIERDA: BUSCADOR, FILTROS Y GRILLA 2 COLUMNAS */}
          <div className="buyer-billboard" aria-busy={loadingEventos}>
            <div className="ps-surface-card buyer-filter-bar">
              <div className="buyer-search-box">
                <label htmlFor={searchInputId} className="buyer-sr-only">
                  Buscar evento por nombre, categoría o recinto
                </label>
                <svg
                  className="buyer-search-box__icon"
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
                  <path
                    d="m20 20-3.8-3.8"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  id={searchInputId}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar artista, festival, teatro o recinto…"
                  className="buyer-search-box__input"
                />
              </div>

              <div className="buyer-filter-chips" role="group" aria-label="Filtrar funciones">
                {(
                  [
                    { key: "todos", label: "Todos", count: filterCounts.todos },
                    { key: "hoy", label: "Funciones de Hoy", count: filterCounts.hoy },
                    { key: "proximos", label: "Próximos", count: filterCounts.proximos },
                    {
                      key: "inactivos",
                      label: "Finalizados/Cancelados",
                      count: filterCounts.inactivos,
                    },
                  ] as const
                ).map((chip) => {
                  const active = eventFilter === chip.key;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      className={`buyer-filter-chip ${active ? "is-active" : ""}`}
                      aria-pressed={active}
                      onClick={() => setEventFilter(chip.key)}
                    >
                      <span>{chip.label}</span>
                      <span className="buyer-filter-chip__count">{chip.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {loadingEventos && eventos.length === 0 ? (
              <div className="ps-surface-card buyer-empty-card">
                <p className="buyer-empty-card__title">Cargando cartelera oficial…</p>
                <p className="buyer-empty-card__desc">
                  Sincronizando eventos, precios base y disponibilidad de aforo.
                </p>
              </div>
            ) : filteredEventos.length === 0 ? (
              <div className="ps-surface-card buyer-empty-card">
                <p className="buyer-empty-card__title">
                  No encontramos eventos con ese criterio
                </p>
                <p className="buyer-empty-card__desc">
                  Prueba limpiando la búsqueda o explora todas las fechas disponibles.
                </p>
                {(searchQuery || eventFilter !== "todos") && (
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary ps-btn--sm"
                    onClick={() => {
                      setSearchQuery("");
                      setEventFilter("todos");
                    }}
                  >
                    Restablecer filtros
                  </button>
                )}
              </div>
            ) : (
              <div className="buyer-event-grid">
                {filteredEventos.map((ev) => {
                  const visual = getEventVisual(ev);
                  const isSelected = ev.id === selectedEventId;
                  const isActive = ev.estado === "activo";

                  return (
                    <article
                      key={ev.id}
                      className={`ps-surface-card buyer-event-card ${
                        isSelected ? "is-selected" : ""
                      } ${!isActive ? "is-inactive" : ""}`}
                      onClick={() => handleSelectEvent(ev.id)}
                    >
                      <div className="buyer-event-card__media">
                        <img
                          src={visual.bannerUrl}
                          alt={ev.nombre}
                          className="buyer-event-card__img"
                          loading="lazy"
                        />
                        <div className="buyer-event-card__scrim" aria-hidden="true" />

                        <div className="buyer-event-card__badges">
                          <span className="ps-badge ps-badge--brand">{visual.category}</span>
                          {ev.estado === "cancelado" ? (
                            <span className="ps-badge ps-badge--danger">Cancelado</span>
                          ) : ev.estado === "finalizado" ? (
                            <span className="ps-badge ps-badge--neutral">Finalizado</span>
                          ) : visual.isTodayBogota ? (
                            <span className="ps-badge ps-badge--today">{visual.dateBadge}</span>
                          ) : (
                            <span className="buyer-event-card__date-pill">{visual.dateBadge}</span>
                          )}
                        </div>
                      </div>

                      <div className="buyer-event-card__body">
                        <h2 className="buyer-event-card__title">{ev.nombre}</h2>
                        <p className="buyer-event-card__venue">{ev.recinto}</p>
                        <p className="buyer-event-card__datetime">{visual.fullBogota}</p>

                        <div className="buyer-event-card__footer">
                          <div className="buyer-event-card__price-wrap">
                            <span className="buyer-event-card__price-label">Desde</span>
                            <strong className="buyer-event-card__price">
                              {formatCop(ev.precio_base)}
                            </strong>
                          </div>

                          <button
                            type="button"
                            className={`ps-btn ps-btn--sm ${
                              isSelected ? "ps-btn--primary" : "ps-btn--secondary"
                            }`}
                            aria-pressed={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectEvent(ev.id);
                            }}
                          >
                            {isSelected
                              ? "Seleccionado"
                              : isActive
                                ? "Elegir boletas"
                                : "Ver estado"}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* COLUMNA DERECHA: PANEL LATERAL STICKY DE CHECKOUT */}
          <aside className="ps-surface-card buyer-checkout" aria-label="Taquilla y resumen de compra">
            {!selectedEvent || !selectedEventVisual ? (
              <div className="buyer-checkout__empty">
                <p className="buyer-empty-card__title">Elige un espectáculo</p>
                <p className="buyer-empty-card__desc">
                  Selecciona cualquier tarjeta de la cartelera para consultar aforo en vivo y emitir
                  tus boletas QR.
                </p>
              </div>
            ) : (
              <>
                {/* Mini banner del evento seleccionado */}
                <div className="buyer-checkout__hero">
                  <img
                    src={selectedEventVisual.bannerUrl}
                    alt=""
                    className="buyer-checkout__hero-img"
                    aria-hidden="true"
                  />
                  <div className="buyer-checkout__hero-scrim" aria-hidden="true" />
                  <div className="buyer-checkout__hero-content">
                    <div className="buyer-checkout__hero-badges">
                      <span className="ps-badge ps-badge--brand">
                        {selectedEventVisual.category}
                      </span>
                      {selectedEvent.estado === "activo" && selectedEventVisual.isTodayBogota ? (
                        <span className="ps-badge ps-badge--today">
                          {selectedEventVisual.dateBadge}
                        </span>
                      ) : selectedEvent.estado !== "activo" ? (
                        <span className="ps-badge ps-badge--neutral">{selectedEvent.estado}</span>
                      ) : (
                        <span className="buyer-event-card__date-pill">
                          {selectedEventVisual.dateBadge}
                        </span>
                      )}
                    </div>
                    <h2 className="buyer-checkout__title">{selectedEvent.nombre}</h2>
                    <p className="buyer-checkout__venue">
                      {selectedEvent.recinto} · {selectedEventVisual.fullBogota}
                    </p>
                  </div>
                </div>

                <div className="buyer-checkout__body">
                  {/* Disponibilidad de aforo en vivo */}
                  <div className="buyer-stock-box">
                    <div className="buyer-stock-box__row">
                      <span className="buyer-stock-box__label">Disponibilidad en vivo</span>
                      <strong className="buyer-stock-box__value">
                        {loadingDetail
                          ? "Consultando…"
                          : availableTickets !== null
                            ? `${availableTickets} disponibles de ${selectedEvent.aforo}`
                            : `Aforo total: ${selectedEvent.aforo}`}
                      </strong>
                    </div>
                    <div
                      className="buyer-stock-bar"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={selectedEvent.aforo}
                      aria-valuenow={availableTickets ?? selectedEvent.aforo}
                    >
                      <span
                        className={`buyer-stock-bar__fill ${
                          availabilityPct <= 25 ? "is-low" : ""
                        }`}
                        style={{ width: `${availabilityPct}%` }}
                      />
                    </div>
                    {buyerTicketsForSelectedEvent > 0 && (
                      <p className="buyer-stock-box__owned">
                        Ya tienes <strong>{buyerTicketsForSelectedEvent}</strong>{" "}
                        {buyerTicketsForSelectedEvent === 1 ? "boleta" : "boletas"} en este evento
                        (máx. {MAX_CANTIDAD} por comprador).
                      </p>
                    )}
                  </div>

                  {/* Indicador visual de pasos */}
                  <div className="buyer-steps" aria-label="Progreso de compra">
                    <span
                      className={`buyer-steps__item ${
                        !reserva && !confirmacion ? "is-current" : "is-done"
                      }`}
                    >
                      1. Reservar boletas
                    </span>
                    <span
                      className={`buyer-steps__item ${
                        reserva && !confirmacion
                          ? "is-current"
                          : confirmacion
                            ? "is-done"
                            : ""
                      }`}
                    >
                      2. Confirmar pago y QR
                    </span>
                  </div>

                  {/* ESTADO 3: CELEBRACIÓN DE COMPRA CONFIRMADA */}
                  {confirmacion ? (
                    <div className="buyer-celebration" role="status" aria-live="polite">
                      <div className="buyer-celebration__badge-row">
                        <span className="ps-badge ps-badge--success">Pago confirmado · QR emitido</span>
                        <span className="buyer-celebration__ref">{confirmacion.referenciaPago}</span>
                      </div>

                      <h3 className="buyer-celebration__heading">
                        ¡Tus {confirmacion.boletas.length === 1 ? "pase está listo" : `${confirmacion.boletas.length} pases están listos`}!
                      </h3>
                      <p className="buyer-celebration__copy">
                        Se emitieron {confirmacion.boletas.length}{" "}
                        {confirmacion.boletas.length === 1 ? "boleta firmada" : "boletas firmadas"}{" "}
                        a nombre de <strong>{activeBuyerDisplayName}</strong> por{" "}
                        <strong>{formatCop(confirmacion.total)}</strong>.
                      </p>

                      <div className="buyer-celebration__codes">
                        {confirmacion.boletas.map((b, index) => (
                          <button
                            key={b.codigo}
                            type="button"
                            className="buyer-celebration__ticket-pill"
                            onClick={() => handleOpenEmittedPass(b.codigo)}
                          >
                            <span>Pase #{index + 1}</span>
                            <code>{shortUuid(b.codigo)}</code>
                            <span>Ver QR →</span>
                          </button>
                        ))}
                      </div>

                      <div className="buyer-celebration__actions">
                        <button
                          type="button"
                          className="ps-btn ps-btn--primary buyer-btn-full"
                          onClick={() => handleOpenEmittedPass(confirmacion.boletas[0]?.codigo)}
                        >
                          Abrir mi Pase QR en Billetera →
                        </button>

                        {confirmacion.boletas[0] && (
                          <button
                            type="button"
                            className="ps-btn ps-btn--secondary buyer-btn-full"
                            onClick={() =>
                              navigateToRoute("acceso", {
                                eventoId: confirmacion.eventoId,
                                qr: confirmacion.boletas[0].codigoQr,
                                puerta: "Principal",
                              })
                            }
                          >
                            Presentar directo en Control Puerta →
                          </button>
                        )}

                        <button
                          type="button"
                          className="buyer-link-btn"
                          onClick={() => {
                            setReserva(null);
                            setConfirmacion(null);
                          }}
                        >
                          Realizar otra compra en taquilla
                        </button>
                      </div>
                    </div>
                  ) : !reserva ? (
                    /* PASO 1: FORMULARIO DE RESERVA */
                    <form className="buyer-checkout__form" onSubmit={handleReserve}>
                      <div className="buyer-field">
                        <span className="buyer-field__label">
                          Cantidad de boletas (máx. {MAX_CANTIDAD})
                        </span>
                        <div className="buyer-qty-grid" role="group" aria-label="Cantidad de boletas">
                          {[1, 2, 3, 4].map((qty) => {
                            const outOfStock = availableTickets !== null && qty > availableTickets;
                            const isSelected = cantidad === qty;
                            return (
                              <button
                                key={qty}
                                type="button"
                                className={`buyer-qty-btn ${isSelected ? "is-active" : ""}`}
                                aria-pressed={isSelected}
                                disabled={selectedEvent.estado !== "activo" || outOfStock}
                                onClick={() => setCantidad(qty)}
                              >
                                <span className="buyer-qty-btn__num">{qty}</span>
                                <span className="buyer-qty-btn__sub">
                                  {qty === 1 ? "boleta" : "boletas"}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="buyer-field">
                        <span className="buyer-field__label">Medio de pago preferido</span>
                        <div
                          className="buyer-pay-grid"
                          role="group"
                          aria-label="Seleccionar medio de pago"
                        >
                          {PAYMENT_METHODS.map((method) => {
                            const active = method.id === paymentMethodId;
                            return (
                              <button
                                key={method.id}
                                type="button"
                                className={`buyer-pay-card ${active ? "is-active" : ""}`}
                                aria-pressed={active}
                                onClick={() => handleSelectPaymentMethod(method)}
                              >
                                <span className="buyer-pay-card__icon">
                                  <PaymentIcon methodId={method.id} />
                                </span>
                                <span className="buyer-pay-card__label">{method.label}</span>
                                <span className="buyer-pay-card__sub">{method.sublabel}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="buyer-summary-box">
                        <div className="buyer-summary-box__line">
                          <span>Titular de la compra</span>
                          <strong>{activeBuyerDisplayName}</strong>
                        </div>
                        <div className="buyer-summary-box__line">
                          <span>
                            {cantidad} × {formatCop(selectedEvent.precio_base)}
                          </span>
                          <span>{formatCop(estimatedSubtotal)}</span>
                        </div>
                        <div className="buyer-summary-box__line">
                          <span>Emisión QR criptográfico</span>
                          <span className="buyer-summary-box__free">Incluido</span>
                        </div>
                        <div className="buyer-summary-box__total">
                          <span>Total a pagar</span>
                          <strong>{formatCop(estimatedSubtotal)}</strong>
                        </div>
                      </div>

                      <button
                        type="submit"
                        className="ps-btn ps-btn--primary buyer-btn-full"
                        disabled={
                          reserving ||
                          selectedEvent.estado !== "activo" ||
                          (availableTickets !== null && availableTickets < cantidad)
                        }
                      >
                        {reserving
                          ? "Bloqueando boletas…"
                          : selectedEvent.estado !== "activo"
                            ? `Función ${selectedEvent.estado}`
                            : availableTickets === 0
                              ? "Agotado"
                              : `1. Reservar boletas · ${formatCop(estimatedSubtotal)}`}
                      </button>
                    </form>
                  ) : (
                    /* PASO 2: CONFIRMAR PAGO CON CUENTA REGRESIVA EN VIVO MM:SS */
                    <form className="buyer-checkout__form" onSubmit={handleConfirmPayment}>
                      <div
                        className={`buyer-countdown-card ${
                          isReservationExpired
                            ? "is-expired"
                            : reservationRemainingMs <= 120_000
                              ? "is-urgent"
                              : ""
                        }`}
                      >
                        <div className="buyer-countdown-card__info">
                          <span className="buyer-countdown-card__label">
                            {isReservationExpired
                              ? "Reserva vencida"
                              : "Boletas bloqueadas temporalmente"}
                          </span>
                          <span className="buyer-countdown-card__codes">
                            {reserva.boletas.length}{" "}
                            {reserva.boletas.length === 1 ? "boleta" : "boletas"}:{" "}
                            {reserva.boletas.map((b) => shortUuid(b.codigo)).join(", ")}
                          </span>
                        </div>
                        <span className="buyer-countdown-card__timer" aria-live="off">
                          {formatRemaining(reservationRemainingMs)}
                        </span>
                      </div>

                      {reserva.ticketmaster && (
                        <div className="buyer-tm-sync">
                          <span className="ps-badge ps-badge--brand">Ticketmaster Sync</span>
                          <span>{reserva.ticketmaster.nombre}</span>
                          {reserva.ticketmaster.url && (
                            <a
                              href={reserva.ticketmaster.url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Ficha externa ↗
                            </a>
                          )}
                        </div>
                      )}

                      <div className="buyer-field">
                        <span className="buyer-field__label">Pasarela de pago</span>
                        <div className="buyer-pay-grid" role="group" aria-label="Medio de pago">
                          {PAYMENT_METHODS.map((method) => {
                            const active = method.id === paymentMethodId;
                            return (
                              <button
                                key={method.id}
                                type="button"
                                className={`buyer-pay-card ${active ? "is-active" : ""}`}
                                aria-pressed={active}
                                onClick={() => handleSelectPaymentMethod(method)}
                              >
                                <span className="buyer-pay-card__icon">
                                  <PaymentIcon methodId={method.id} />
                                </span>
                                <span className="buyer-pay-card__label">{method.label}</span>
                                <span className="buyer-pay-card__sub">{method.sublabel}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="buyer-field">
                        <label htmlFor={paymentRefInputId} className="buyer-field__label">
                          Referencia de pago autogenerada ({selectedPaymentMethod.label})
                        </label>
                        <input
                          id={paymentRefInputId}
                          type="text"
                          value={referenciaPago}
                          onChange={(e) => setReferenciaPago(e.target.value)}
                          className="buyer-mono-input"
                          required
                        />
                      </div>

                      <div className="buyer-summary-box">
                        <div className="buyer-summary-box__total">
                          <span>Subtotal reservado</span>
                          <strong>{formatCop(reserva.total)}</strong>
                        </div>
                      </div>

                      <button
                        type="submit"
                        className="ps-btn ps-btn--primary buyer-btn-full"
                        disabled={confirming || isReservationExpired}
                      >
                        {confirming
                          ? "Confirmando pago y firmando QR…"
                          : isReservationExpired
                            ? "Reserva expirada · vuelve a reservar"
                            : "2. Confirmar pago y emitir QR"}
                      </button>

                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm buyer-btn-full"
                        disabled={confirming}
                        onClick={() => {
                          setReserva(null);
                          setActionError(null);
                        }}
                      >
                        Cambiar cantidad o evento
                      </button>
                    </form>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      ) : (
        /* =====================================================================
           PESTAÑA 2: MIS BOLETAS Y PASES QR (BILLETERA DIGITAL ESTILO WALLET)
           ===================================================================== */
        <div className="buyer-wallet-section">
          {transferSuccess && (
            <div className="ps-alert ps-alert--success buyer-transfer-banner" role="status">
              <div className="buyer-transfer-banner__copy">
                <strong>Transferencia protegida completada:</strong> la boleta{" "}
                <code>{shortUuid(transferSuccess.boletaCodigo)}</code> ({transferSuccess.eventoNombre})
                pasó a manos de <strong>{transferSuccess.compradorId}</strong> por{" "}
                <strong>{formatCop(transferSuccess.precio)}</strong>.
              </div>
              <div className="buyer-transfer-banner__actions">
                <button
                  type="button"
                  className="ps-btn ps-btn--primary ps-btn--sm"
                  onClick={() => {
                    const nextOwner = transferSuccess.compradorId;
                    const code = transferSuccess.boletaCodigo;
                    setTransferSuccess(null);
                    setSelectedWalletCode(code);
                    handleSwitchBuyer(
                      nextOwner,
                      !DEMO_BUYER_PROFILES.some((p) => p.id === nextOwner),
                    );
                  }}
                >
                  Ver billetera de {transferSuccess.compradorId} →
                </button>
                <button
                  type="button"
                  className="ps-btn ps-btn--secondary ps-btn--sm"
                  onClick={() =>
                    navigateToRoute("auditor", { boleta: transferSuccess.boletaCodigo })
                  }
                >
                  Ver en Auditoría →
                </button>
              </div>
            </div>
          )}

          {walletError && (
            <div className="ps-alert ps-alert--danger buyer-banner-alert" role="alert">
              <span>{walletError}</span>
              <button
                type="button"
                className="ps-btn ps-btn--secondary ps-btn--sm"
                onClick={() => void loadBuyerTickets()}
              >
                Reintentar
              </button>
            </div>
          )}

          {loadingWallet && walletTickets.length === 0 ? (
            <div className="ps-surface-card buyer-empty-card">
              <p className="buyer-empty-card__title">Abriendo billetera digital…</p>
              <p className="buyer-empty-card__desc">
                Consultando pases emitidos para {activeBuyerDisplayName}.
              </p>
            </div>
          ) : walletTickets.length === 0 ? (
            <div className="ps-surface-card buyer-empty-card buyer-empty-card--wallet">
              <span className="ps-badge ps-badge--neutral">Billetera sin boletas</span>
              <h2 className="buyer-empty-card__title">
                {activeBuyerDisplayName} aún no tiene boletas emitidas
              </h2>
              <p className="buyer-empty-card__desc">
                Compra tus entradas en la cartelera oficial o selecciona arriba el perfil de{" "}
                <strong>Camila Gómez</strong> o <strong>Andrés Pardo</strong> para inspeccionar pases
                QR activos hoy mismo.
              </p>
              <div className="buyer-empty-card__actions">
                <button
                  type="button"
                  className="ps-btn ps-btn--primary"
                  onClick={() => setActiveTab("cartelera")}
                >
                  Explorar Cartelera y comprar →
                </button>
                <button
                  type="button"
                  className="ps-btn ps-btn--secondary"
                  onClick={() => handleSwitchBuyer("comprador-camila", false)}
                >
                  Probar con Camila Gómez (1 pase hoy)
                </button>
              </div>
            </div>
          ) : (
            <div className="buyer-wallet-grid">
              {/* LISTA IZQUIERDA DE BOLETAS DEL COMPRADOR */}
              <div className="ps-surface-card buyer-wallet-list-card">
                <div className="buyer-wallet-list-card__head">
                  <div>
                    <h2 className="buyer-wallet-list-card__title">Mis Pases</h2>
                    <p className="buyer-wallet-list-card__sub">
                      Titular: <strong>{activeBuyerDisplayName}</strong>
                    </p>
                  </div>
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary ps-btn--sm"
                    onClick={() => void loadBuyerTickets()}
                  >
                    Sincronizar
                  </button>
                </div>

                <ul className="buyer-wallet-stack" role="list">
                  {walletTickets.map((boleta) => {
                    const ev = eventosById.get(boleta.evento_id);
                    const vis = ev
                      ? getEventVisual(ev)
                      : getEventVisual({ id: boleta.evento_id, nombre: boleta.evento_id });
                    const isSelected = selectedWalletTicket?.codigo === boleta.codigo;
                    const cachedAccess = accessMap[boleta.codigo];
                    const blocked = Boolean(cachedAccess?.bloqueada);
                    const used = boleta.estado === "usada" || Boolean(cachedAccess?.ingreso);

                    return (
                      <li key={boleta.codigo}>
                        <button
                          type="button"
                          className={`buyer-wallet-item ${isSelected ? "is-selected" : ""}`}
                          aria-pressed={isSelected}
                          onClick={() => {
                            setSelectedWalletCode(boleta.codigo);
                            setResaleOpen(false);
                          }}
                        >
                          <img
                            src={vis.bannerUrl}
                            alt=""
                            className="buyer-wallet-item__thumb"
                            aria-hidden="true"
                          />
                          <span className="buyer-wallet-item__body">
                            <span className="buyer-wallet-item__top">
                              {vis.isTodayBogota && ev?.estado === "activo" ? (
                                <span className="ps-badge ps-badge--today">{vis.dateBadge}</span>
                              ) : (
                                <span className="buyer-wallet-item__date">{vis.dateBadge}</span>
                              )}

                              {blocked ? (
                                <span className="ps-badge ps-badge--danger">Bloqueada</span>
                              ) : used ? (
                                <span className="ps-badge ps-badge--neutral">Usada</span>
                              ) : boleta.estado === "reservada" ? (
                                <span className="ps-badge ps-badge--warning">Reservada</span>
                              ) : (
                                <span className="ps-badge ps-badge--success">Activa</span>
                              )}
                            </span>

                            <strong className="buyer-wallet-item__name">
                              {ev?.nombre ?? boleta.evento_id}
                            </strong>

                            <span className="buyer-wallet-item__meta">
                              <code>{shortUuid(boleta.codigo)}</code>
                              <span>{formatCop(boleta.precio_pagado ?? ev?.precio_base)}</span>
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* DERECHA: PASE DIGITAL PERFORADO DE LUJO */}
              {selectedWalletTicket && selectedWalletVisual && (
                <div ref={passCardRef} className="buyer-pass-wrap">
                  <article className="buyer-pass-card" aria-label="Pase digital con código QR">
                    {/* CABECERA OSCURA --brand-navy */}
                    <header className="buyer-pass-card__header">
                      <img
                        src={selectedWalletVisual.bannerUrl}
                        alt=""
                        className="buyer-pass-card__bg"
                        aria-hidden="true"
                      />
                      <div className="buyer-pass-card__scrim" aria-hidden="true" />

                      <div className="buyer-pass-card__header-inner">
                        <div className="buyer-pass-card__top-row">
                          <span className="ps-kicker">PASE SEGURO LIVE · PASS OFICIAL</span>
                          <div className="buyer-pass-card__top-badges">
                            <span className="ps-badge ps-badge--brand">
                              {selectedWalletVisual.category}
                            </span>
                            {selectedWalletVisual.isTodayBogota && (
                              <span className="ps-badge ps-badge--today">
                                {selectedWalletVisual.dateBadge}
                              </span>
                            )}
                          </div>
                        </div>

                        <h2 className="buyer-pass-card__event-title">
                          {selectedWalletEvent?.nombre ?? selectedWalletTicket.evento_id}
                        </h2>

                        <div className="buyer-pass-card__sub-row">
                          <span>
                            {selectedWalletEvent?.recinto ?? "Recinto oficial Pase Seguro"}
                          </span>
                          <span>·</span>
                          <span>{selectedWalletVisual.fullBogota} (Bogotá)</span>
                        </div>
                      </div>
                    </header>

                    {/* LÍNEA PERFORADA AUTÉNTICA DE BOLETA */}
                    <div className="buyer-pass-perforation" aria-hidden="true">
                      <span className="buyer-pass-perforation__notch buyer-pass-perforation__notch--left" />
                      <span className="buyer-pass-perforation__line" />
                      <span className="buyer-pass-perforation__notch buyer-pass-perforation__notch--right" />
                    </div>

                    {/* CUERPO PRINCIPAL DEL PASE + TALÓN QR */}
                    <div className="buyer-pass-card__body">
                      <div className="buyer-pass-card__details">
                        <dl className="buyer-pass-specs">
                          <div className="buyer-pass-specs__item">
                            <dt>Titular actual</dt>
                            <dd>
                              <strong>{activeBuyerDisplayName}</strong>
                              <span className="buyer-pass-specs__sub">
                                {selectedWalletTicket.propietario_id ?? compradorId}
                              </span>
                            </dd>
                          </div>

                          <div className="buyer-pass-specs__item">
                            <dt>Precio pagado</dt>
                            <dd>
                              <strong>
                                {formatCop(
                                  selectedWalletTicket.precio_pagado ??
                                    selectedWalletEvent?.precio_base,
                                )}
                              </strong>
                              <span className="buyer-pass-specs__sub">Impuestos incluidos</span>
                            </dd>
                          </div>

                          <div className="buyer-pass-specs__item">
                            <dt>Estado en puerta (en vivo)</dt>
                            <dd>
                              {isLoadingAccess && !activeAccess ? (
                                <span className="ps-badge ps-badge--neutral">Verificando…</span>
                              ) : isTicketBlocked ? (
                                <span className="ps-badge ps-badge--danger">
                                  Bloqueada por reventa
                                </span>
                              ) : isTicketUsed ? (
                                <span className="ps-badge ps-badge--warning">
                                  Ya ingresó en puerta
                                </span>
                              ) : selectedWalletTicket.estado === "reservada" ? (
                                <span className="ps-badge ps-badge--warning">
                                  Reserva pendiente de pago
                                </span>
                              ) : (
                                <span className="ps-badge ps-badge--success">
                                  Ingreso pendiente · Habilitada
                                </span>
                              )}
                            </dd>
                          </div>

                          <div className="buyer-pass-specs__item">
                            <dt>Historial de reventas</dt>
                            <dd>
                              <strong>
                                {activeAccess ? activeAccess.transferencias : 0}{" "}
                                {activeAccess?.transferencias === 1
                                  ? "transferencia"
                                  : "transferencias"}
                              </strong>
                              <span className="buyer-pass-specs__sub">Máx. 2 permitidas</span>
                            </dd>
                          </div>

                          <div className="buyer-pass-specs__item buyer-pass-specs__item--wide">
                            <dt>Identificador único de boleta (UUID)</dt>
                            <dd>
                              <code className="buyer-pass-uuid">{selectedWalletTicket.codigo}</code>
                            </dd>
                          </div>
                        </dl>

                        {activeAccessError && (
                          <p className="buyer-inline-note buyer-inline-note--danger">
                            {activeAccessError}
                          </p>
                        )}

                        {/* Cadena firmada copiable */}
                        {codigoQrEfectivo && (
                          <div className="buyer-qr-string-box">
                            <label htmlFor={qrCopyInputId} className="buyer-qr-string-box__label">
                              Firma criptográfica del pase (<code>UUID.HMAC-SHA256</code>)
                            </label>
                            <input
                              ref={qrCopyInputRef}
                              id={qrCopyInputId}
                              type="text"
                              readOnly
                              value={codigoQrEfectivo}
                              onFocus={(e) => e.currentTarget.select()}
                              className="buyer-mono-input"
                            />
                            {copyFeedback && (
                              <span className="buyer-qr-string-box__feedback" role="status">
                                {copyFeedback}
                              </span>
                            )}
                          </div>
                        )}

                        {/* ACCIONES PRIMARIAS CONECTADAS AL ECOSISTEMA */}
                        <div className="buyer-pass-actions">
                          <button
                            type="button"
                            className="ps-btn ps-btn--primary buyer-btn-full"
                            disabled={!codigoQrEfectivo}
                            onClick={() =>
                              navigateToRoute("acceso", {
                                eventoId: selectedWalletTicket.evento_id,
                                qr: codigoQrEfectivo,
                                puerta: "Principal",
                              })
                            }
                          >
                            Presentar este QR en Control Puerta →
                          </button>

                          <div className="buyer-pass-actions__secondary">
                            <button
                              type="button"
                              className="ps-btn ps-btn--secondary ps-btn--sm"
                              disabled={!codigoQrEfectivo}
                              onClick={() => void handleCopyQr()}
                            >
                              Copiar código QR firmado
                            </button>

                            <button
                              type="button"
                              className="ps-btn ps-btn--secondary ps-btn--sm"
                              onClick={() =>
                                navigateToRoute("auditor", {
                                  boleta: selectedWalletTicket.codigo,
                                })
                              }
                            >
                              Ver trazabilidad en Auditoría →
                            </button>

                            <button
                              type="button"
                              className="ps-btn ps-btn--secondary ps-btn--sm"
                              disabled={isLoadingAccess || isLoadingQr}
                              onClick={() => {
                                void fetchTicketAccess(selectedWalletTicket.codigo);
                                void fetchTicketQr(selectedWalletTicket.codigo);
                              }}
                            >
                              Actualizar estado
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* TALÓN QR PNG REAL O ESTADO EXPLICATIVO */}
                      <div className="buyer-pass-qr-stub">
                        <div className="buyer-qr-stage">
                          {isLoadingQr ? (
                            <div className="buyer-qr-fallback">
                              <strong>Generando QR firmado…</strong>
                              <span>Verificando firma criptográfica de la boleta.</span>
                            </div>
                          ) : activeQrImageSrc ? (
                            <img
                              src={activeQrImageSrc}
                              alt={`Código QR oficial de la boleta ${shortUuid(selectedWalletTicket.codigo)}`}
                              className="buyer-qr-stage__img"
                            />
                          ) : isTicketBlocked ? (
                            <div className="buyer-qr-fallback buyer-qr-fallback--danger">
                              <span className="ps-badge ps-badge--danger">QR BLOQUEADO</span>
                              <strong>Invalidado por antifraude</strong>
                              <p>
                                Esta boleta registró actividad sospechosa de reventa. Puedes
                                presentarla en Control Puerta con el botón principal para verificar
                                el rechazo 403.
                              </p>
                            </div>
                          ) : isTicketUsed ? (
                            <div className="buyer-qr-fallback buyer-qr-fallback--used">
                              <span className="ps-badge ps-badge--warning">PASE YA ESCANEADO</span>
                              <strong>Ingreso registrado en puerta</strong>
                              <p>
                                El QR PNG de un solo uso ya fue consumido. Conservamos la cadena
                                firmada para que puedas probar el bloqueo 409 de re-escaneo en
                                Control Puerta.
                              </p>
                            </div>
                          ) : selectedWalletTicket.estado === "reservada" ? (
                            <div className="buyer-qr-fallback">
                              <span className="ps-badge ps-badge--warning">PAGO PENDIENTE</span>
                              <strong>QR aún no emitido</strong>
                              <p>
                                Confirma el pago de tu reserva en la pestaña de Cartelera para
                                activar el código QR.
                              </p>
                            </div>
                          ) : activeQr?.degradado ? (
                            <div className="buyer-qr-fallback">
                              <span className="ps-badge ps-badge--brand">MODO CONTINGENCIA</span>
                              <strong>QR textual activo</strong>
                              <p>
                                {activeQr.motivoDegradacion ??
                                  "Servicio de imagen PNG degradado temporalmente. La cadena firmada es 100% válida en puerta."}
                              </p>
                            </div>
                          ) : (
                            <div className="buyer-qr-fallback">
                              <strong>Imagen QR no disponible</strong>
                              <p>{activeQrError ?? "Reintenta la carga del pase digital."}</p>
                              <button
                                type="button"
                                className="ps-btn ps-btn--secondary ps-btn--sm"
                                onClick={() => void fetchTicketQr(selectedWalletTicket.codigo)}
                              >
                                Reintentar QR
                              </button>
                            </div>
                          )}
                        </div>

                        <p className="buyer-pass-qr-stub__caption">
                          {activeQrImageSrc
                            ? "Escaneo único garantizado · Protegido contra capturas duplicadas"
                            : "Respaldo criptográfico disponible para validación en torniquete"}
                        </p>
                      </div>
                    </div>
                  </article>

                  {/* SECCIÓN DESPLEGABLE: VENDER / TRANSFERIR BOLETA (REVENTA PROTEGIDA) */}
                  <section className="ps-surface-card buyer-resale-card">
                    <button
                      type="button"
                      className="buyer-resale-card__toggle"
                      aria-expanded={resaleOpen}
                      onClick={() => {
                        setResaleOpen((prev) => !prev);
                        setTransferError(null);
                      }}
                    >
                      <div className="buyer-resale-card__toggle-copy">
                        <span className="buyer-resale-card__title">
                          Vender / Transferir Boleta (Reventa Protegida)
                        </span>
                        <span className="buyer-resale-card__subtitle">
                          Cambio oficial de titularidad con tope legal máximo del{" "}
                          {LEGAL_RESALE_CAP_PCT}% ({formatCop(resaleMaxLegalPrice)})
                        </span>
                      </div>
                      <span className="ps-badge ps-badge--brand">
                        {resaleOpen ? "Ocultar −" : "Abrir +"}
                      </span>
                    </button>

                    {resaleOpen && (
                      <div className="buyer-resale-card__content">
                        <div className="buyer-resale-caps">
                          <div className="buyer-resale-caps__box">
                            <span>Precio base oficial del evento</span>
                            <strong>{formatCop(resaleBasePrice)}</strong>
                          </div>
                          <div className="buyer-resale-caps__box buyer-resale-caps__box--highlight">
                            <span>Tope legal máximo permitido ({LEGAL_RESALE_CAP_PCT}%)</span>
                            <strong>{formatCop(resaleMaxLegalPrice)}</strong>
                          </div>
                        </div>

                        {transferError && (
                          <div className="ps-alert ps-alert--danger buyer-resale-alert" role="alert">
                            <div>
                              <strong>Operación detenida por motor antifraude: </strong>
                              <span>{transferError}</span>
                            </div>
                            {transferBlockedCode === "reventa_bloqueada" && (
                              <button
                                type="button"
                                className="ps-btn ps-btn--secondary ps-btn--sm"
                                onClick={() =>
                                  navigateToRoute("auditor", {
                                    boleta: selectedWalletTicket.codigo,
                                  })
                                }
                              >
                                Ver alerta en Auditoría →
                              </button>
                            )}
                          </div>
                        )}

                        <form className="buyer-resale-form" onSubmit={handleTransferTicket}>
                          <div className="buyer-field">
                            <label htmlFor={transferTargetInputId} className="buyer-field__label">
                              Nuevo comprador destinatario
                            </label>
                            <div className="buyer-quick-targets">
                              {DEMO_BUYER_PROFILES.filter(
                                (p) =>
                                  p.id !== (selectedWalletTicket.propietario_id ?? compradorId.trim()),
                              ).map((p) => (
                                <button
                                  key={p.id}
                                  type="button"
                                  className={`buyer-mini-pill ${
                                    transferBuyerId === p.id ? "is-active" : ""
                                  }`}
                                  onClick={() => setTransferBuyerId(p.id)}
                                >
                                  {p.name}
                                </button>
                              ))}
                            </div>
                            <input
                              id={transferTargetInputId}
                              type="text"
                              value={transferBuyerId}
                              onChange={(e) => setTransferBuyerId(e.target.value)}
                              placeholder="ID del comprador destino (ej. comprador-demo-1)"
                              required
                            />
                          </div>

                          <div className="buyer-field">
                            <label htmlFor={transferPriceInputId} className="buyer-field__label">
                              Precio de transferencia en COP
                            </label>
                            {resaleBasePrice > 0 && (
                              <div className="buyer-quick-targets">
                                <button
                                  type="button"
                                  className={`buyer-mini-pill ${
                                    Number(transferPrice) === Math.round(resaleBasePrice)
                                      ? "is-active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    setTransferPrice(String(Math.round(resaleBasePrice)))
                                  }
                                >
                                  100% Base ({formatCop(resaleBasePrice)})
                                </button>
                                <button
                                  type="button"
                                  className={`buyer-mini-pill ${
                                    Number(transferPrice) === resaleMaxLegalPrice ? "is-active" : ""
                                  }`}
                                  onClick={() => setTransferPrice(String(resaleMaxLegalPrice))}
                                >
                                  Tope 110% ({formatCop(resaleMaxLegalPrice)})
                                </button>
                                <button
                                  type="button"
                                  className="buyer-mini-pill buyer-mini-pill--warn"
                                  onClick={() =>
                                    setTransferPrice(String(Math.round(resaleBasePrice * 1.25)))
                                  }
                                  title="Rellenar con 125% para verificar el rechazo automático 422 por sobreprecio"
                                >
                                  Probar sobreprecio 125%
                                </button>
                              </div>
                            )}
                            <input
                              id={transferPriceInputId}
                              type="number"
                              min={1}
                              step={1}
                              value={transferPrice}
                              onChange={(e) => setTransferPrice(e.target.value)}
                              required
                            />
                          </div>

                          <div className="buyer-resale-form__footer">
                            <p className="buyer-resale-form__rule">
                              Reglas activas: máximo {LEGAL_RESALE_CAP_PCT}% del valor facial, hasta
                              2 reventas por vendedor en 24h y máximo 2 transferencias por boleta.
                            </p>
                            <button
                              type="submit"
                              className="ps-btn ps-btn--primary"
                              disabled={
                                transferring || selectedWalletTicket.estado !== "vendida"
                              }
                            >
                              {transferring
                                ? "Validando y transfiriendo…"
                                : selectedWalletTicket.estado !== "vendida"
                                  ? `Boleta ${selectedWalletTicket.estado}`
                                  : "Confirmar transferencia protegida"}
                            </button>
                          </div>
                        </form>
                      </div>
                    )}
                  </section>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
