import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  isApiError,
  subscribeSimulationChanges,
  type Boleta,
  type DemoViewProps,
  type DetalleEvento,
  type EstadoBoleta,
  type EstadoEvento,
  type Evento,
  type PaginaBoletas,
  type PaginaEventos,
} from '../api';
import {
  HERO_BANNER_ASSET,
  formatCop,
  getEventVisual,
  shortUuid,
  slugifyEventId,
} from '../eventMedia';
import { navigateToRoute, parseHashQueryParams } from '../routing';
import './OrganizerView.css';

type FiltroEstadoEvento = 'todos' | EstadoEvento;
type FiltroEstadoBoleta = 'todas' | EstadoBoleta;
type PanelMode = 'detail' | 'create' | 'edit';

interface EventFormState {
  id: string;
  nombre: string;
  recinto: string;
  fechaHoraBogota: string;
  aforo: string;
  precioBase: string;
  estado: 'activo' | 'finalizado';
}

interface EditInitialSnapshot {
  nombre: string;
  recinto: string;
  fechaHoraBogota: string;
  precioBaseNum: number;
  estado: EstadoEvento;
}

interface CarteleraSummary {
  todos: number;
  activos: number;
  finalizados: number;
  cancelados: number;
  loaded: boolean;
}

interface TicketInventoryStats {
  total: number;
  disponible: number;
  reservada: number;
  vendida: number;
  usada: number;
  recaudoConfirmado: number;
  esEstimado: boolean;
  loaded: boolean;
}

const EVENTS_PAGE_SIZE = 6;
const TICKETS_PAGE_SIZE = 8;
const BOGOTA_TIMEZONE = 'America/Bogota';
const BOGOTA_OFFSET = '-05:00';
const EVENT_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

const ISO_HAS_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const ISO_NAIVE_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

const EVENT_STATUS_FILTERS: ReadonlyArray<{ value: FiltroEstadoEvento; label: string }> = [
  { value: 'todos', label: 'Todos' },
  { value: 'activo', label: 'Activos' },
  { value: 'finalizado', label: 'Finalizados' },
  { value: 'cancelado', label: 'Cancelados' },
];

const TICKET_STATUS_FILTERS: ReadonlyArray<{ value: FiltroEstadoBoleta; label: string }> = [
  { value: 'todas', label: 'Todas' },
  { value: 'disponible', label: 'Disponibles' },
  { value: 'reservada', label: 'Reservadas' },
  { value: 'vendida', label: 'Vendidas' },
  { value: 'usada', label: 'Usadas' },
];

const EVENT_STATUS_LABELS: Record<EstadoEvento, string> = {
  activo: 'Activo',
  finalizado: 'Finalizado',
  cancelado: 'Cancelado',
};

const TICKET_STATUS_LABELS: Record<EstadoBoleta, string> = {
  disponible: 'Disponible',
  reservada: 'Reservada',
  vendida: 'Vendida',
  usada: 'Usada',
};

const SUGGESTED_PRICES: ReadonlyArray<{ value: number; label: string }> = [
  { value: 50000, label: '$50.000' },
  { value: 85000, label: '$85.000' },
  { value: 120000, label: '$120.000' },
  { value: 180000, label: '$180.000' },
];

const SUGGESTED_CAPACITIES: readonly number[] = [20, 50, 100, 250];

const SUGGESTED_VENUES: readonly string[] = [
  'Movistar Arena',
  'Teatro Mayor Julio Mario Santo Domingo',
  'Parque Simón Bolívar',
  'Teatro Colón de Bogotá',
];

const bogotaDisplayFormatter = new Intl.DateTimeFormat('es-CO', {
  timeZone: BOGOTA_TIMEZONE,
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const bogotaShortTimeFormatter = new Intl.DateTimeFormat('es-CO', {
  timeZone: BOGOTA_TIMEZONE,
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const bogotaPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BOGOTA_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function parseDecimalValue(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const numeric =
    typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(numeric) ? numeric : null;
}

function formatDecimalForInput(value: string | number): string {
  const numeric = parseDecimalValue(value);
  if (numeric === null) {
    return '';
  }
  return Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(2);
}

/**
 * Normaliza cadenas ISO sin zona horaria provenientes de PostgreSQL DateTime a UTC ('Z')
 * antes de convertirlas a hora oficial de Bogotá (UTC-05:00).
 */
function normalizeServiceIso(isoString: string): string {
  const trimmed = isoString.trim();
  if (!trimmed) {
    return '';
  }
  return !ISO_HAS_TZ_RE.test(trimmed) && ISO_NAIVE_DATETIME_RE.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
}

function parseServiceIsoToTimestamp(isoString: string): number {
  const normalized = normalizeServiceIso(isoString);
  if (!normalized) {
    return Number.NaN;
  }
  return Date.parse(normalized);
}

function formatBogotaDateTime(isoString: string | null | undefined): string {
  if (!isoString) {
    return '—';
  }
  const timestamp = parseServiceIsoToTimestamp(isoString);
  if (Number.isNaN(timestamp)) {
    return isoString;
  }
  return `${bogotaDisplayFormatter.format(new Date(timestamp))} · Bogotá`;
}

function formatBogotaCompact(isoString: string | null | undefined): string {
  if (!isoString) {
    return '—';
  }
  const timestamp = parseServiceIsoToTimestamp(isoString);
  if (Number.isNaN(timestamp)) {
    return isoString;
  }
  return bogotaShortTimeFormatter.format(new Date(timestamp));
}

function isoToBogotaInputValue(isoString: string): string {
  const timestamp = parseServiceIsoToTimestamp(isoString);
  if (Number.isNaN(timestamp)) {
    return '';
  }
  const parts = bogotaPartsFormatter.formatToParts(new Date(timestamp));
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  const year = getPart('year');
  const month = getPart('month');
  const day = getPart('day');
  const hour = getPart('hour');
  const minute = getPart('minute');
  return year && month && day && hour && minute ? `${year}-${month}-${day}T${hour}:${minute}` : '';
}

function bogotaInputToIso(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    return null;
  }
  const withSeconds = trimmed.length === 16 ? `${trimmed}:00` : trimmed;
  const iso = `${withSeconds}${BOGOTA_OFFSET}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

function createBogotaPresetInput(daysAhead: number, fixedHourBogota?: number, fixedMinute = 0): string {
  if (fixedHourBogota === undefined) {
    const shifted = new Date(Date.now() + 3 * 60 * 60 * 1000);
    shifted.setUTCMinutes(0, 0, 0);
    return isoToBogotaInputValue(shifted.toISOString());
  }
  const future = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const datePart = future.toLocaleDateString('en-CA', { timeZone: BOGOTA_TIMEZONE });
  const hh = String(fixedHourBogota).padStart(2, '0');
  const mm = String(fixedMinute).padStart(2, '0');
  return `${datePart}T${hh}:${mm}`;
}

function createDefaultFormState(): EventFormState {
  return {
    id: '',
    nombre: '',
    recinto: '',
    fechaHoraBogota: createBogotaPresetInput(1, 20, 0),
    aforo: '100',
    precioBase: '85000',
    estado: 'activo',
  };
}

function isValidPriceInput(raw: string): { valid: boolean; value: number } {
  const normalized = raw.trim().replace(',', '.');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(normalized)) {
    return { valid: false, value: Number.NaN };
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { valid: false, value: Number.NaN };
  }
  return { valid: true, value: Number(parsed.toFixed(2)) };
}

function getApiErrorMessage(error: unknown, fallback: string): string {
  if (isApiError(error)) {
    const rawDetail = error.detalle?.detail;
    if (Array.isArray(rawDetail) && rawDetail.length > 0) {
      const first = rawDetail[0] as { msg?: unknown; loc?: unknown } | null;
      if (first && typeof first.msg === 'string') {
        const loc = Array.isArray(first.loc) ? first.loc.join('.') : '';
        return loc ? `${loc}: ${first.msg}` : first.msg;
      }
    }
    return error.mensaje || fallback;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return fallback;
}

function formatRangeLabel(total: number, offset: number, count: number): string {
  if (total === 0 || count === 0) {
    return '0 de 0';
  }
  return `${offset + 1}–${Math.min(offset + count, total)} de ${total}`;
}

function getEventBadgeVariant(estado: EstadoEvento, isTodayBogota: boolean): string {
  if (estado === 'cancelado') return 'ps-badge ps-badge--danger';
  if (estado === 'finalizado') return 'ps-badge ps-badge--neutral';
  if (isTodayBogota) return 'ps-badge ps-badge--today';
  return 'ps-badge ps-badge--success';
}

function getTicketBadgeVariant(estado: EstadoBoleta): string {
  switch (estado) {
    case 'vendida':
      return 'ps-badge ps-badge--success';
    case 'usada':
      return 'ps-badge ps-badge--brand';
    case 'reservada':
      return 'ps-badge ps-badge--warning';
    default:
      return 'ps-badge ps-badge--neutral';
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for restricted clipboard contexts
  }

  try {
    if (typeof document === 'undefined') {
      return false;
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function validateEventForm(
  form: EventFormState,
  isCreate: boolean,
  editInitial: EditInitialSnapshot | null,
  isSimulation: boolean,
): {
  errors: string[];
  nombre: string;
  recinto: string;
  id: string;
  aforoNum: number;
  priceValue: number;
  dateChanged: boolean;
  isoDate: string | null;
} {
  const errors: string[] = [];
  const id = form.id.trim();
  const nombre = form.nombre.trim();
  const recinto = form.recinto.trim();
  const aforoTrim = form.aforo.trim();
  const priceCheck = isValidPriceInput(form.precioBase);
  const dateChanged = isCreate || !editInitial || form.fechaHoraBogota !== editInitial.fechaHoraBogota;
  const isoDate = dateChanged ? bogotaInputToIso(form.fechaHoraBogota) : null;

  if (isCreate) {
    if (!id) {
      errors.push('El identificador (slug) del evento es obligatorio.');
    } else if (id.length > 100) {
      errors.push('El identificador no puede superar 100 caracteres.');
    } else if (!EVENT_ID_PATTERN.test(id)) {
      errors.push(
        'El identificador solo admite letras, números, guiones (-), guiones bajos (_) y puntos (.).',
      );
    }
  }

  if (!nombre) {
    errors.push('El nombre del espectáculo es obligatorio.');
  } else if (nombre.length > 200) {
    errors.push('El nombre no puede superar 200 caracteres.');
  }

  if (!recinto) {
    errors.push('El recinto es obligatorio.');
  } else if (recinto.length > 200) {
    errors.push('El recinto no puede superar 200 caracteres.');
  }

  if (dateChanged) {
    if (!isoDate) {
      errors.push('Indica una fecha y hora válida en zona horaria de Bogotá (UTC-05:00).');
    } else if (Date.parse(isoDate) <= Date.now()) {
      errors.push('La fecha y hora del evento debe estar en el futuro (hora de Bogotá).');
    }
  }

  if (isCreate) {
    if (!/^\d+$/.test(aforoTrim) || Number(aforoTrim) < 1) {
      errors.push('El aforo debe ser un número entero mayor o igual a 1.');
    } else if (isSimulation && Number(aforoTrim) > 2000) {
      errors.push('En modo simulación interactiva el aforo máximo por evento es de 2.000 boletas.');
    }
  }

  if (!priceCheck.valid) {
    errors.push('El precio base debe ser mayor a 0 con hasta 2 decimales.');
  }

  return {
    errors,
    nombre,
    recinto,
    id,
    aforoNum: Number(aforoTrim),
    priceValue: priceCheck.value,
    dateChanged,
    isoDate,
  };
}

const EMPTY_INVENTORY_STATS: TicketInventoryStats = {
  total: 0,
  disponible: 0,
  reservada: 0,
  vendida: 0,
  usada: 0,
  recaudoConfirmado: 0,
  esEstimado: false,
  loaded: false,
};

export default function OrganizerView({ request, mode }: DemoViewProps) {
  // Resumen global de cartelera para KPIs y píldoras de conteo
  const [summaryStats, setSummaryStats] = useState<CarteleraSummary>({
    todos: 0,
    activos: 0,
    finalizados: 0,
    cancelados: 0,
    loaded: false,
  });

  // Catálogo paginado y buscador rápido en página
  const [events, setEvents] = useState<Evento[]>([]);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [eventsOffset, setEventsOffset] = useState(0);
  const [statusFilter, setStatusFilter] = useState<FiltroEstadoEvento>('todos');
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);

  // Evento seleccionado y detalle
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<DetalleEvento | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Desglose agregado del inventario del evento activo + tabla paginada de boletas
  const [ticketInventory, setTicketInventory] =
    useState<TicketInventoryStats>(EMPTY_INVENTORY_STATS);
  const [tickets, setTickets] = useState<Boleta[]>([]);
  const [ticketsTotal, setTicketsTotal] = useState(0);
  const [ticketsOffset, setTicketsOffset] = useState(0);
  const [ticketFilter, setTicketFilter] = useState<FiltroEstadoBoleta>('todas');
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Panel derecho: detalle, formulario asistido y cancelación con confirmación
  const [panelMode, setPanelMode] = useState<PanelMode>('detail');
  const [formState, setFormState] = useState<EventFormState>(createDefaultFormState);
  const [idManuallyEdited, setIdManuallyEdited] = useState(false);
  const [editInitial, setEditInitial] = useState<EditInitialSnapshot | null>(null);
  const [submittingForm, setSubmittingForm] = useState(false);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelConflict409, setCancelConflict409] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Llaves de recarga
  const [summaryReloadKey, setSummaryReloadKey] = useState(0);
  const [eventsReloadKey, setEventsReloadKey] = useState(0);
  const [detailReloadKey, setDetailReloadKey] = useState(0);
  const [ticketsReloadKey, setTicketsReloadKey] = useState(0);

  // Secuencias de petición y referencias mutables
  const summarySeqRef = useRef(0);
  const eventsSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const inventorySeqRef = useRef(0);
  const ticketsSeqRef = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  const preferredSelectionRef = useRef<string | null | undefined>(
    parseHashQueryParams().get('eventoId') || undefined,
  );
  const panelHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const prevModeRef = useRef(mode);
  const isMutatingRef = useRef(false);

  selectedIdRef.current = selectedEventId;
  const isMutating = submittingForm || cancelling;
  isMutatingRef.current = isMutating;
  const isModeChanging = prevModeRef.current !== mode;

  // Limpieza del temporizador de copiado
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Transición limpia de evento seleccionado
  const transitionSelectedEvent = useCallback((nextId: string | null) => {
    const changed = nextId !== selectedIdRef.current;
    selectedIdRef.current = nextId;
    setSelectedEventId(nextId);

    if (changed || nextId === null) {
      detailSeqRef.current += 1;
      inventorySeqRef.current += 1;
      ticketsSeqRef.current += 1;
      setSelectedDetail(null);
      setDetailError(null);
      setLoadingDetail(nextId !== null);
      setTicketInventory(EMPTY_INVENTORY_STATS);
      setTickets([]);
      setTicketsTotal(0);
      setTicketsOffset(0);
      setTicketFilter('todas');
      setTicketsError(null);
      setLoadingTickets(nextId !== null);
      setConfirmingCancel(false);
      setCancelConflict409(false);
      setCancelError(null);
    }
  }, []);

  // Sincronización con query param ?eventoId=... en el hash
  useEffect(() => {
    const handleHashSync = () => {
      const targetId = parseHashQueryParams().get('eventoId');
      if (targetId && targetId !== selectedIdRef.current) {
        preferredSelectionRef.current = targetId;
        setPanelMode('detail');
        transitionSelectedEvent(targetId);
      }
    };
    window.addEventListener('hashchange', handleHashSync);
    return () => window.removeEventListener('hashchange', handleHashSync);
  }, [transitionSelectedEvent]);

  // Suscripción en tiempo real a cambios de simulación (compras, reservas, ingresos o reinicio)
  useEffect(() => {
    if (mode !== 'simulation') {
      return;
    }
    return subscribeSimulationChanges(() => {
      if (isMutatingRef.current) {
        return;
      }
      setSummaryReloadKey((k) => k + 1);
      setEventsReloadKey((k) => k + 1);
      if (selectedIdRef.current) {
        setDetailReloadKey((k) => k + 1);
        setTicketsReloadKey((k) => k + 1);
      }
    });
  }, [mode]);

  // Reinicio al alternar modo simulación <-> gateway
  useEffect(() => {
    if (isModeChanging) {
      prevModeRef.current = mode;
      summarySeqRef.current += 1;
      eventsSeqRef.current += 1;
      preferredSelectionRef.current = undefined;
      setStatusFilter('todos');
      setSearchQuery('');
      setEventsOffset(0);
      setEvents([]);
      setEventsTotal(0);
      setEventsError(null);
      setSummaryStats({
        todos: 0,
        activos: 0,
        finalizados: 0,
        cancelados: 0,
        loaded: false,
      });
      transitionSelectedEvent(null);
      setPanelMode('detail');
      setFormErrors([]);
      setNotice(null);
      setSummaryReloadKey((k) => k + 1);
      setEventsReloadKey((k) => k + 1);
    }
  }, [isModeChanging, mode, transitionSelectedEvent]);

  // Carga del resumen ejecutivo de cartelera (conteos por estado)
  useEffect(() => {
    if (isModeChanging) {
      return;
    }
    const seq = ++summarySeqRef.current;

    void (async () => {
      try {
        const snapshot = await request<PaginaEventos>('/eventos?limit=100&offset=0');
        if (seq !== summarySeqRef.current) {
          return;
        }
        const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
        const total = typeof snapshot?.total === 'number' ? snapshot.total : items.length;

        if (items.length >= total) {
          let activos = 0;
          let finalizados = 0;
          let cancelados = 0;
          for (const ev of items) {
            if (ev.estado === 'activo') activos += 1;
            else if (ev.estado === 'finalizado') finalizados += 1;
            else if (ev.estado === 'cancelado') cancelados += 1;
          }
          setSummaryStats({
            todos: total,
            activos,
            finalizados,
            cancelados,
            loaded: true,
          });
          return;
        }

        const [actResp, finResp, canResp] = await Promise.all([
          request<PaginaEventos>('/eventos?estado=activo&limit=1&offset=0'),
          request<PaginaEventos>('/eventos?estado=finalizado&limit=1&offset=0'),
          request<PaginaEventos>('/eventos?estado=cancelado&limit=1&offset=0'),
        ]);
        if (seq !== summarySeqRef.current) {
          return;
        }
        setSummaryStats({
          todos: total,
          activos: actResp?.total ?? 0,
          finalizados: finResp?.total ?? 0,
          cancelados: canResp?.total ?? 0,
          loaded: true,
        });
      } catch {
        // Silencioso: el listado principal expone su propio bloque de error con reintento
      }
    })();
  }, [request, mode, isModeChanging, summaryReloadKey]);

  // Carga del catálogo paginado de eventos
  useEffect(() => {
    if (isModeChanging) {
      return;
    }
    const seq = ++eventsSeqRef.current;
    const preferredSelection = preferredSelectionRef.current;
    preferredSelectionRef.current = undefined;

    setLoadingEvents(true);
    setEventsError(null);

    const params = new URLSearchParams({
      limit: String(EVENTS_PAGE_SIZE),
      offset: String(eventsOffset),
    });
    if (statusFilter !== 'todos') {
      params.set('estado', statusFilter);
    }

    void (async () => {
      try {
        const response = await request<PaginaEventos>(`/eventos?${params.toString()}`);
        if (seq !== eventsSeqRef.current) {
          return;
        }

        const items = Array.isArray(response?.items) ? response.items : [];
        const total = typeof response?.total === 'number' ? response.total : items.length;

        if (items.length === 0 && eventsOffset > 0 && total > 0) {
          setEventsOffset(Math.max(0, eventsOffset - EVENTS_PAGE_SIZE));
          return;
        }

        setEvents(items);
        setEventsTotal(total);

        if (preferredSelection !== undefined) {
          transitionSelectedEvent(preferredSelection);
        } else if (items.length === 0) {
          transitionSelectedEvent(null);
        } else {
          const currentId = selectedIdRef.current;
          const stillInPage = currentId ? items.some((item) => item.id === currentId) : false;
          if (!currentId || !stillInPage) {
            transitionSelectedEvent(items[0].id);
          }
        }
      } catch (err) {
        if (seq !== eventsSeqRef.current) {
          return;
        }
        setEventsError(getApiErrorMessage(err, 'No se pudo cargar la cartelera de eventos.'));
        setEvents([]);
        setEventsTotal(0);
      } finally {
        if (seq === eventsSeqRef.current) {
          setLoadingEvents(false);
        }
      }
    })();
  }, [
    request,
    statusFilter,
    eventsOffset,
    eventsReloadKey,
    mode,
    isModeChanging,
    transitionSelectedEvent,
  ]);

  // Carga del detalle del evento activo
  useEffect(() => {
    if (!selectedEventId || isModeChanging) {
      return;
    }
    const seq = ++detailSeqRef.current;
    setLoadingDetail(true);
    setDetailError(null);

    void (async () => {
      try {
        const detail = await request<DetalleEvento>(
          `/eventos/${encodeURIComponent(selectedEventId)}`,
        );
        if (seq !== detailSeqRef.current) {
          return;
        }
        setSelectedDetail(detail);
      } catch (err) {
        if (seq !== detailSeqRef.current) {
          return;
        }
        setDetailError(getApiErrorMessage(err, 'No se pudo consultar el detalle del evento.'));
        setSelectedDetail(null);
      } finally {
        if (seq === detailSeqRef.current) {
          setLoadingDetail(false);
        }
      }
    })();
  }, [request, selectedEventId, detailReloadKey, mode, isModeChanging]);

  // Carga del desglose completo de ocupación y recaudo del evento activo
  useEffect(() => {
    if (!selectedEventId || isModeChanging) {
      return;
    }
    const seq = ++inventorySeqRef.current;
    const precioFallback = parseDecimalValue(selectedDetail?.precio_base) ?? 0;

    void (async () => {
      try {
        const snapshot = await request<PaginaBoletas>(
          `/boletas?eventoId=${encodeURIComponent(selectedEventId)}&limit=100&offset=0`,
        );
        if (seq !== inventorySeqRef.current) {
          return;
        }

        const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
        const total = typeof snapshot?.total === 'number' ? snapshot.total : items.length;

        if (items.length >= total) {
          let disponible = 0;
          let reservada = 0;
          let vendida = 0;
          let usada = 0;
          let recaudoConfirmado = 0;

          for (const b of items) {
            if (b.estado === 'disponible') {
              disponible += 1;
            } else if (b.estado === 'reservada') {
              reservada += 1;
            } else if (b.estado === 'vendida') {
              vendida += 1;
              recaudoConfirmado += parseDecimalValue(b.precio_pagado) ?? precioFallback;
            } else if (b.estado === 'usada') {
              usada += 1;
              recaudoConfirmado += parseDecimalValue(b.precio_pagado) ?? precioFallback;
            }
          }

          setTicketInventory({
            total,
            disponible,
            reservada,
            vendida,
            usada,
            recaudoConfirmado,
            esEstimado: false,
            loaded: true,
          });
          return;
        }

        const encId = encodeURIComponent(selectedEventId);
        const [dispResp, resResp, vendResp, usaResp] = await Promise.all([
          request<PaginaBoletas>(`/boletas?eventoId=${encId}&estado=disponible&limit=1&offset=0`),
          request<PaginaBoletas>(`/boletas?eventoId=${encId}&estado=reservada&limit=1&offset=0`),
          request<PaginaBoletas>(`/boletas?eventoId=${encId}&estado=vendida&limit=1&offset=0`),
          request<PaginaBoletas>(`/boletas?eventoId=${encId}&estado=usada&limit=1&offset=0`),
        ]);
        if (seq !== inventorySeqRef.current) {
          return;
        }
        const vendida = vendResp?.total ?? 0;
        const usada = usaResp?.total ?? 0;
        setTicketInventory({
          total,
          disponible: dispResp?.total ?? 0,
          reservada: resResp?.total ?? 0,
          vendida,
          usada,
          recaudoConfirmado: (vendida + usada) * precioFallback,
          esEstimado: true,
          loaded: true,
        });
      } catch {
        // El explorador de boletas muestra su propio error en caso de fallo de red
      }
    })();
  }, [
    request,
    selectedEventId,
    selectedDetail?.precio_base,
    ticketsReloadKey,
    detailReloadKey,
    mode,
    isModeChanging,
  ]);

  // Carga de la página activa del explorador de boletas
  useEffect(() => {
    if (!selectedEventId || isModeChanging) {
      return;
    }
    const seq = ++ticketsSeqRef.current;
    setLoadingTickets(true);
    setTicketsError(null);

    const params = new URLSearchParams({
      eventoId: selectedEventId,
      limit: String(TICKETS_PAGE_SIZE),
      offset: String(ticketsOffset),
    });
    if (ticketFilter !== 'todas') {
      params.set('estado', ticketFilter);
    }

    void (async () => {
      try {
        const response = await request<PaginaBoletas>(`/boletas?${params.toString()}`);
        if (seq !== ticketsSeqRef.current) {
          return;
        }
        const items = Array.isArray(response?.items) ? response.items : [];
        const total = typeof response?.total === 'number' ? response.total : items.length;
        setTickets(items);
        setTicketsTotal(total);
      } catch (err) {
        if (seq !== ticketsSeqRef.current) {
          return;
        }
        setTicketsError(getApiErrorMessage(err, 'No se pudo consultar el explorador de boletas.'));
        setTickets([]);
        setTicketsTotal(0);
      } finally {
        if (seq === ticketsSeqRef.current) {
          setLoadingTickets(false);
        }
      }
    })();
  }, [
    request,
    selectedEventId,
    ticketFilter,
    ticketsOffset,
    ticketsReloadKey,
    mode,
    isModeChanging,
  ]);

  // Enfocar título del panel derecho al abrir el formulario
  useEffect(() => {
    if (panelMode === 'create' || panelMode === 'edit') {
      panelHeadingRef.current?.focus();
    }
  }, [panelMode]);

  // Eventos visibles filtrados por el buscador rápido en página
  const filteredPageEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return events;
    }
    return events.filter((ev) => {
      const visual = getEventVisual({
        ...ev,
        fecha_hora: normalizeServiceIso(ev.fecha_hora),
      });
      const haystack = `${ev.nombre} ${ev.recinto} ${ev.id} ${visual.category}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [events, searchQuery]);

  // Evento activo de referencia para visuales y métricas rápidas
  const selectedListEvent = useMemo(
    () => events.find((ev) => ev.id === selectedEventId) ?? null,
    [events, selectedEventId],
  );
  const activeEventRef = selectedDetail ?? selectedListEvent;

  const activeVisual = useMemo(() => {
    if (!activeEventRef) {
      return null;
    }
    return getEventVisual({
      ...activeEventRef,
      fecha_hora: normalizeServiceIso(activeEventRef.fecha_hora),
    });
  }, [activeEventRef]);

  // Previsualización en vivo cuando el formulario está abierto
  const formPreviewVisual = useMemo(() => {
    const previewIso = bogotaInputToIso(formState.fechaHoraBogota) ?? undefined;
    return getEventVisual({
      id: formState.id.trim() || 'evt-nuevo-espectaculo',
      nombre: formState.nombre.trim() || 'Nuevo espectáculo en vivo',
      recinto: formState.recinto.trim() || 'Recinto por confirmar',
      fecha_hora: previewIso,
      estado: panelMode === 'create' ? 'activo' : formState.estado,
    });
  }, [formState.id, formState.nombre, formState.recinto, formState.fechaHoraBogota, formState.estado, panelMode]);

  const stageBannerUrl =
    panelMode === 'create' && (formState.nombre.trim() || formState.recinto.trim())
      ? formPreviewVisual.bannerUrl
      : activeVisual?.bannerUrl ?? HERO_BANNER_ASSET;

  // Cálculos ejecutivos para la fila de 4 KPIs y barra multicolor
  const aforoEvento = selectedDetail?.aforo ?? activeEventRef?.aforo ?? 0;
  const disponiblesEvento = ticketInventory.loaded
    ? ticketInventory.disponible
    : (selectedDetail?.boletas_disponibles ?? 0);
  const colocadasEvento = ticketInventory.loaded
    ? ticketInventory.vendida + ticketInventory.usada
    : Math.max(0, aforoEvento - disponiblesEvento);
  const reservadasEvento = ticketInventory.loaded ? ticketInventory.reservada : 0;
  const ocupadasEvento = Math.min(
    aforoEvento,
    ticketInventory.loaded
      ? ticketInventory.vendida + ticketInventory.usada + ticketInventory.reservada
      : Math.max(0, aforoEvento - disponiblesEvento),
  );

  const ocupacionPct = aforoEvento > 0 ? Math.min(100, Math.round((ocupadasEvento / aforoEvento) * 100)) : 0;
  const disponibilidadPct =
    aforoEvento > 0 ? Math.min(100, Math.max(0, 100 - ocupacionPct)) : 0;

  const usadaPct =
    aforoEvento > 0 && ticketInventory.loaded
      ? Math.min(100, (ticketInventory.usada / aforoEvento) * 100)
      : 0;
  const vendidaPct =
    aforoEvento > 0
      ? ticketInventory.loaded
        ? Math.min(100 - usadaPct, (ticketInventory.vendida / aforoEvento) * 100)
        : ocupacionPct
      : 0;
  const reservadaPct =
    aforoEvento > 0 && ticketInventory.loaded
      ? Math.min(100 - usadaPct - vendidaPct, (ticketInventory.reservada / aforoEvento) * 100)
      : 0;

  const precioBaseActivo = parseDecimalValue(activeEventRef?.precio_base) ?? 0;
  const potencialEventoCop = aforoEvento * precioBaseActivo;
  const recaudoEventoCop = ticketInventory.loaded
    ? ticketInventory.recaudoConfirmado
    : colocadasEvento * precioBaseActivo;

  const aforoEnVista = useMemo(
    () => events.reduce((acc, item) => acc + item.aforo, 0),
    [events],
  );
  const potencialEnVistaCop = useMemo(
    () =>
      events.reduce(
        (acc, item) => acc + item.aforo * (parseDecimalValue(item.precio_base) ?? 0),
        0,
      ),
    [events],
  );

  const handleSelectEvent = (eventoId: string) => {
    if (isMutating) {
      return;
    }
    setNotice(null);
    setFormErrors([]);
    if (panelMode !== 'detail') {
      setPanelMode('detail');
    }
    if (eventoId !== selectedEventId) {
      transitionSelectedEvent(eventoId);
    }
  };

  const handleStatusFilterChange = (nextFilter: FiltroEstadoEvento) => {
    if (isMutating || nextFilter === statusFilter) {
      return;
    }
    setStatusFilter(nextFilter);
    setEventsOffset(0);
    setSearchQuery('');
  };

  const handleTicketFilterChange = (nextFilter: FiltroEstadoBoleta) => {
    if (isMutating || nextFilter === ticketFilter) {
      return;
    }
    setTicketFilter(nextFilter);
    setTicketsOffset(0);
  };

  const handleRefreshAll = () => {
    if (isMutating) {
      return;
    }
    setNotice(null);
    setSummaryReloadKey((k) => k + 1);
    setEventsReloadKey((k) => k + 1);
    if (selectedEventId) {
      setDetailReloadKey((k) => k + 1);
      setTicketsReloadKey((k) => k + 1);
    }
  };

  const handleCopyTicketCode = async (codigo: string) => {
    const ok = await copyTextToClipboard(codigo);
    if (ok) {
      setCopiedCode(codigo);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedCode((current) => (current === codigo ? null : current));
      }, 1800);
    }
  };

  const openCreateForm = () => {
    if (isMutating) {
      return;
    }
    setNotice(null);
    setFormErrors([]);
    setConfirmingCancel(false);
    setCancelConflict409(false);
    setCancelError(null);
    setEditInitial(null);
    setIdManuallyEdited(false);
    setFormState(createDefaultFormState());
    setPanelMode('create');
  };

  const openEditForm = () => {
    if (isMutating || !selectedDetail) {
      return;
    }
    setNotice(null);
    setFormErrors([]);
    setConfirmingCancel(false);
    setCancelConflict409(false);
    setCancelError(null);

    const bogotaInput = isoToBogotaInputValue(selectedDetail.fecha_hora);
    const precioNumeric = parseDecimalValue(selectedDetail.precio_base) ?? 0;
    const estadoEditable: 'activo' | 'finalizado' =
      selectedDetail.estado === 'activo' ? 'activo' : 'finalizado';

    setFormState({
      id: selectedDetail.id,
      nombre: selectedDetail.nombre,
      recinto: selectedDetail.recinto,
      fechaHoraBogota: bogotaInput,
      aforo: String(selectedDetail.aforo),
      precioBase: formatDecimalForInput(selectedDetail.precio_base),
      estado: estadoEditable,
    });
    setEditInitial({
      nombre: selectedDetail.nombre,
      recinto: selectedDetail.recinto,
      fechaHoraBogota: bogotaInput,
      precioBaseNum: precioNumeric,
      estado: selectedDetail.estado,
    });
    setIdManuallyEdited(true);
    setPanelMode('edit');
  };

  const closeForm = () => {
    if (submittingForm) {
      return;
    }
    setFormErrors([]);
    setPanelMode('detail');
  };

  const handleNombreChange = (nextNombre: string) => {
    setFormState((prev) => ({
      ...prev,
      nombre: nextNombre,
      id: panelMode === 'create' && !idManuallyEdited ? slugifyEventId(nextNombre) : prev.id,
    }));
  };

  const handleRegenerateSlug = () => {
    const generated = slugifyEventId(formState.nombre);
    setIdManuallyEdited(false);
    setFormState((prev) => ({ ...prev, id: generated }));
  };

  const handleFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const isCreate = panelMode === 'create';
    if (!isCreate && (!selectedDetail || !editInitial)) {
      return;
    }

    setFormErrors([]);
    setNotice(null);

    const validated = validateEventForm(formState, isCreate, editInitial, mode === 'simulation');
    if (validated.errors.length > 0) {
      setFormErrors(validated.errors);
      return;
    }

    if (isCreate) {
      setSubmittingForm(true);
      try {
        const created = await request<Evento>('/eventos', {
          method: 'POST',
          body: {
            id: validated.id,
            nombre: validated.nombre,
            recinto: validated.recinto,
            fecha_hora: validated.isoDate,
            aforo: validated.aforoNum,
            precio_base: validated.priceValue,
          },
        });

        const createdId = created?.id ?? validated.id;
        const nextFilter: FiltroEstadoEvento =
          statusFilter === 'cancelado' || statusFilter === 'finalizado' ? 'todos' : statusFilter;

        preferredSelectionRef.current = createdId;
        transitionSelectedEvent(createdId);
        setPanelMode('detail');
        setSearchQuery('');
        setNotice(
          `Evento «${created?.nombre ?? validated.nombre}» publicado en cartelera con ${created?.aforo ?? validated.aforoNum} boletas listas para venta.`,
        );

        setSummaryReloadKey((k) => k + 1);
        if (nextFilter !== statusFilter) {
          setStatusFilter(nextFilter);
        }
        if (eventsOffset !== 0) {
          setEventsOffset(0);
        }
        if (nextFilter === statusFilter && eventsOffset === 0) {
          setEventsReloadKey((k) => k + 1);
        }
      } catch (err) {
        if (
          isApiError(err) &&
          (err.status === 409 ||
            err.codigo === 'evento_ya_existe' ||
            err.codigo === 'evento_duplicado')
        ) {
          setFormErrors([
            `Ya existe un evento con el identificador «${validated.id}». Edita el slug o agrega un sufijo de fecha.`,
          ]);
        } else {
          setFormErrors([getApiErrorMessage(err, 'No se pudo publicar el nuevo evento.')]);
        }
      } finally {
        setSubmittingForm(false);
      }
      return;
    }

    // Actualización parcial mediante PUT /eventos/{id}
    const target = selectedDetail!;
    const initial = editInitial!;
    const payload: Record<string, unknown> = {};
    if (validated.nombre !== initial.nombre) {
      payload.nombre = validated.nombre;
    }
    if (validated.recinto !== initial.recinto) {
      payload.recinto = validated.recinto;
    }
    if (validated.dateChanged && validated.isoDate) {
      payload.fecha_hora = validated.isoDate;
    }
    if (validated.priceValue !== initial.precioBaseNum) {
      payload.precio_base = validated.priceValue;
    }
    if (initial.estado === 'activo' && formState.estado === 'finalizado') {
      payload.estado = 'finalizado';
    }

    if (Object.keys(payload).length === 0) {
      setFormErrors(['Modifica al menos un campo antes de guardar los cambios del evento.']);
      return;
    }

    setSubmittingForm(true);
    try {
      const updated = await request<Evento>(`/eventos/${encodeURIComponent(target.id)}`, {
        method: 'PUT',
        body: payload,
      });

      const nextStatus: EstadoEvento =
        updated?.estado ?? (payload.estado === 'finalizado' ? 'finalizado' : target.estado);
      const stillMatchesFilter = statusFilter === 'todos' || statusFilter === nextStatus;

      setPanelMode('detail');
      setNotice(`Cambios guardados en «${updated?.nombre ?? validated.nombre}».`);
      setSummaryReloadKey((k) => k + 1);

      if (!stillMatchesFilter) {
        setEvents((prev) => prev.filter((item) => item.id !== target.id));
        setEventsReloadKey((k) => k + 1);
      } else {
        preferredSelectionRef.current = target.id;
        setEventsReloadKey((k) => k + 1);
        setDetailReloadKey((k) => k + 1);
        setTicketsReloadKey((k) => k + 1);
      }
    } catch (err) {
      setFormErrors([getApiErrorMessage(err, 'No se pudo actualizar el evento.')]);
    } finally {
      setSubmittingForm(false);
    }
  };

  const handleConfirmCancelEvent = async () => {
    if (!selectedDetail) {
      return;
    }
    const target = selectedDetail;

    setCancelling(true);
    setCancelConflict409(false);
    setCancelError(null);
    setNotice(null);

    try {
      await request<void>(`/eventos/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
      });

      const stillMatchesFilter = statusFilter === 'todos' || statusFilter === 'cancelado';
      setConfirmingCancel(false);
      setNotice(`Evento «${target.nombre}» marcado como cancelado.`);
      setSummaryReloadKey((k) => k + 1);

      if (!stillMatchesFilter) {
        setEvents((prev) => prev.filter((item) => item.id !== target.id));
        setEventsReloadKey((k) => k + 1);
      } else {
        preferredSelectionRef.current = target.id;
        setEventsReloadKey((k) => k + 1);
        setDetailReloadKey((k) => k + 1);
        setTicketsReloadKey((k) => k + 1);
      }
    } catch (err) {
      const message = getApiErrorMessage(err, 'No se pudo cancelar el evento.');
      if (isApiError(err) && (err.status === 409 || err.codigo === 'evento_con_boletas_vendidas')) {
        setCancelConflict409(true);
        setCancelError(message);
      } else {
        setCancelConflict409(false);
        setCancelError(message);
      }
    } finally {
      setCancelling(false);
    }
  };

  const getEventFilterCount = (filter: FiltroEstadoEvento): number | null => {
    if (!summaryStats.loaded) {
      return filter === statusFilter && !loadingEvents ? eventsTotal : null;
    }
    switch (filter) {
      case 'todos':
        return summaryStats.todos;
      case 'activo':
        return summaryStats.activos;
      case 'finalizado':
        return summaryStats.finalizados;
      case 'cancelado':
        return summaryStats.cancelados;
    }
  };

  const getTicketFilterCount = (filter: FiltroEstadoBoleta): number | null => {
    if (!ticketInventory.loaded) {
      return filter === ticketFilter && !loadingTickets ? ticketsTotal : null;
    }
    switch (filter) {
      case 'todas':
        return ticketInventory.total;
      case 'disponible':
        return ticketInventory.disponible;
      case 'reservada':
        return ticketInventory.reservada;
      case 'vendida':
        return ticketInventory.vendida;
      case 'usada':
        return ticketInventory.usada;
    }
  };

  const hasPrevEvents = eventsOffset > 0;
  const hasNextEvents = eventsOffset + EVENTS_PAGE_SIZE < eventsTotal;
  const hasPrevTickets = ticketsOffset > 0;
  const hasNextTickets = ticketsOffset + TICKETS_PAGE_SIZE < ticketsTotal;
  const isCreateMode = panelMode === 'create';

  const formPriceNum = parseDecimalValue(formState.precioBase) ?? 0;
  const formAforoNum = /^\d+$/.test(formState.aforo.trim()) ? Number(formState.aforo.trim()) : 0;
  const formPotencialCop =
    (isCreateMode ? formAforoNum : selectedDetail?.aforo ?? 0) * formPriceNum;

  return (
    <section className="organizer-view" aria-labelledby="organizer-heading">
      {/* 1. STAGE HERO DE ORGANIZADOR */}
      <header className="ps-stage-banner ov-stage-banner">
        <img
          className="ps-stage-banner__bg"
          src={stageBannerUrl}
          alt=""
          aria-hidden="true"
        />
        <div className="ps-stage-banner__scrim" />
        <div className="ps-stage-banner__inner">
          <div className="ps-stage-banner__copy">
            <span className="ps-kicker">PASE SEGURO LIVE · ESTUDIO DE ORGANIZADOR</span>
            <h1 id="organizer-heading" className="ps-stage-title">
              Gestión de Cartelera, Aforos e Inventario
            </h1>
            <p className="ps-stage-subtitle">
              Consola operativa TM1 en zona horaria oficial de Bogotá (<code>UTC-05:00</code>) ·{' '}
              {mode === 'simulation'
                ? 'Sincronización instantánea con Taquilla, Control Puerta y Auditoría.'
                : 'Conectada en tiempo real al API Gateway KrakenD local.'}
            </p>
          </div>

          <div className="ps-stage-actions">
            <button
              type="button"
              className="ps-btn ps-btn--glass"
              onClick={handleRefreshAll}
              disabled={loadingEvents || isMutating}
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
              Actualizar
            </button>
            <button
              type="button"
              className="ps-btn ps-btn--primary"
              onClick={openCreateForm}
              disabled={isMutating}
            >
              + Publicar nuevo evento
            </button>
          </div>
        </div>
      </header>

      {/* AVISO ACCESIBLE */}
      <div className="ov-live-region" aria-live="polite" aria-atomic="true">
        {notice && (
          <div className="ps-alert ps-alert--success ov-notice-alert" role="status">
            <span className="ov-notice-alert__text">{notice}</span>
            <button
              type="button"
              className="ps-btn ps-btn--secondary ps-btn--sm"
              onClick={() => setNotice(null)}
            >
              Cerrar
            </button>
          </div>
        )}
      </div>

      {/* 2. FILA DE 4 KPIs EJECUTIVOS */}
      <div className="ps-kpi-grid" aria-label="Indicadores ejecutivos de cartelera">
        <article className="ps-kpi-card">
          <span className="ps-kpi-card__label">Eventos en cartelera</span>
          <strong className="ps-kpi-card__value">
            {summaryStats.loaded
              ? `${summaryStats.activos} / ${summaryStats.todos}`
              : loadingEvents
                ? '…'
                : String(eventsTotal)}
          </strong>
          <span className="ps-kpi-card__meta">
            {summaryStats.loaded
              ? `${summaryStats.activos} activos · ${summaryStats.finalizados} finalizados · ${summaryStats.cancelados} cancelados`
              : 'Cartelera general registrada'}
          </span>
        </article>

        <article className="ps-kpi-card ps-kpi-card--cyan">
          <span className="ps-kpi-card__label">
            {activeEventRef ? 'Aforo evento activo' : 'Aforo total en vista'}
          </span>
          <strong className="ps-kpi-card__value">
            {activeEventRef
              ? `${aforoEvento.toLocaleString('es-CO')} pases`
              : `${aforoEnVista.toLocaleString('es-CO')} pases`}
          </strong>
          <span className="ps-kpi-card__meta ov-truncate">
            {activeEventRef
              ? `${activeEventRef.nombre} · Base ${formatCop(activeEventRef.precio_base)}`
              : `Capacidad combinada de ${events.length} eventos en página`}
          </span>
        </article>

        <article className="ps-kpi-card ps-kpi-card--success">
          <span className="ps-kpi-card__label">Boletas colocadas vs libres</span>
          <strong className="ps-kpi-card__value">
            {selectedDetail
              ? `${ocupadasEvento} / ${aforoEvento} (${ocupacionPct}%)`
              : '—'}
          </strong>
          <span className="ps-kpi-card__meta">
            {selectedDetail
              ? `${disponiblesEvento} disponibles · ${colocadasEvento} vendidas/usadas${reservadasEvento > 0 ? ` · ${reservadasEvento} reservadas` : ''}`
              : 'Selecciona un evento para inspeccionar su ocupación'}
          </span>
        </article>

        <article className="ps-kpi-card ps-kpi-card--gold">
          <span className="ps-kpi-card__label">
            {selectedDetail
              ? ticketInventory.esEstimado
                ? 'Recaudo estimado (COP)'
                : 'Recaudo colocado (COP)'
              : 'Potencial en vista (COP)'}
          </span>
          <strong className="ps-kpi-card__value">
            {selectedDetail ? formatCop(recaudoEventoCop) : formatCop(potencialEnVistaCop)}
          </strong>
          <span className="ps-kpi-card__meta">
            {selectedDetail
              ? `Potencial aforo lleno: ${formatCop(potencialEventoCop)}`
              : 'Taquilla bruta proyectada en página'}
          </span>
        </article>
      </div>

      {/* 3. WORKSPACE DE 2 COLUMNAS */}
      <div className="ov-workspace">
        {/* COLUMNA IZQUIERDA: CATÁLOGO VISUAL DE EVENTOS */}
        <section
          className="ps-surface-card ov-catalog-card"
          aria-labelledby="ov-events-list-heading"
        >
          <div className="ov-catalog-header">
            <div className="ov-catalog-title-row">
              <div>
                <h2 id="ov-events-list-heading" className="ov-card-title">
                  Catálogo de Espectáculos
                </h2>
                <p className="ov-card-subtitle">
                  {loadingEvents
                    ? 'Sincronizando cartelera…'
                    : `Mostrando ${formatRangeLabel(eventsTotal, eventsOffset, events.length)}`}
                </p>
              </div>

              <div className="ov-search-box">
                <svg
                  className="ov-search-box__icon"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
                  <path
                    d="m20 20-3.5-3.5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  type="search"
                  className="ov-search-box__input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filtrar en página por nombre, ID o recinto…"
                  aria-label="Filtrar eventos en página por nombre, identificador o recinto"
                />
              </div>
            </div>

            <div className="ps-subnav ov-subnav-full" role="group" aria-label="Filtrar cartelera por estado">
              {EVENT_STATUS_FILTERS.map((item) => {
                const count = getEventFilterCount(item.value);
                const isActive = statusFilter === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    className={`ps-subnav__btn ${isActive ? 'is-active' : ''}`}
                    aria-pressed={isActive}
                    disabled={isMutating}
                    onClick={() => handleStatusFilterChange(item.value)}
                  >
                    <span>{item.label}</span>
                    {count !== null && <span className="ps-count-pill">{count}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          {eventsError && (
            <div className="ps-alert ps-alert--danger ov-inline-alert" role="alert">
              <span>{eventsError}</span>
              <button
                type="button"
                className="ps-btn ps-btn--secondary ps-btn--sm"
                onClick={() => setEventsReloadKey((k) => k + 1)}
                disabled={isMutating}
              >
                Reintentar
              </button>
            </div>
          )}

          {loadingEvents && events.length === 0 ? (
            <div className="ov-empty-state" role="status">
              <div className="ov-skeleton-list" aria-hidden="true">
                <div className="ov-skeleton-row" />
                <div className="ov-skeleton-row" />
                <div className="ov-skeleton-row" />
              </div>
              <p>Cargando cartelera de eventos…</p>
            </div>
          ) : !eventsError && events.length === 0 ? (
            <div className="ov-empty-state">
              <h3 className="ov-empty-state__title">
                {statusFilter === 'todos'
                  ? 'Aún no hay espectáculos publicados'
                  : `Sin eventos en estado «${EVENT_STATUS_LABELS[statusFilter]}»`}
              </h3>
              <p className="ov-empty-state__copy">
                Publica un nuevo espectáculo con aforo y tarifa en COP para habilitar la venta de
                pases QR en Taquilla.
              </p>
              <div className="ov-empty-state__actions">
                {statusFilter !== 'todos' && (
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary ps-btn--sm"
                    onClick={() => handleStatusFilterChange('todos')}
                    disabled={isMutating}
                  >
                    Ver toda la cartelera
                  </button>
                )}
                <button
                  type="button"
                  className="ps-btn ps-btn--primary ps-btn--sm"
                  onClick={openCreateForm}
                  disabled={isMutating}
                >
                  + Publicar nuevo evento
                </button>
              </div>
            </div>
          ) : !eventsError && filteredPageEvents.length === 0 ? (
            <div className="ov-empty-state">
              <h3 className="ov-empty-state__title">Sin coincidencias en esta página</h3>
              <p className="ov-empty-state__copy">
                Ningún evento de la página actual coincide con «{searchQuery.trim()}».
              </p>
              <div className="ov-empty-state__actions">
                <button
                  type="button"
                  className="ps-btn ps-btn--secondary ps-btn--sm"
                  onClick={() => setSearchQuery('')}
                >
                  Limpiar búsqueda
                </button>
              </div>
            </div>
          ) : (
            <div className={`ov-event-list ${loadingEvents ? 'is-loading' : ''}`}>
              {filteredPageEvents.map((ev) => {
                const isSelected = ev.id === selectedEventId;
                const visual = getEventVisual({
                  ...ev,
                  fecha_hora: normalizeServiceIso(ev.fecha_hora),
                });
                const isTodayActive = visual.isTodayBogota && ev.estado === 'activo';

                return (
                  <button
                    key={ev.id}
                    type="button"
                    className={`ov-event-card ${isSelected ? 'is-selected' : ''}`}
                    aria-current={isSelected ? 'true' : undefined}
                    disabled={isMutating}
                    onClick={() => handleSelectEvent(ev.id)}
                  >
                    <div className="ov-event-card__media">
                      <img
                        src={visual.bannerUrl}
                        alt=""
                        className="ov-event-card__img"
                        loading="lazy"
                      />
                      <div className="ov-event-card__scrim" />
                      <div className="ov-event-card__date-pill" aria-hidden="true">
                        <span className="ov-event-card__day">{visual.dayShort}</span>
                        <span className="ov-event-card__month">{visual.monthShort}</span>
                      </div>
                    </div>

                    <div className="ov-event-card__body">
                      <div className="ov-event-card__badges">
                        <span className="ps-badge ps-badge--brand">{visual.category}</span>
                        <span className={getEventBadgeVariant(ev.estado, isTodayActive)}>
                          {isTodayActive ? 'HOY · Activo' : EVENT_STATUS_LABELS[ev.estado]}
                        </span>
                      </div>

                      <h3 className="ov-event-card__title">{ev.nombre}</h3>

                      <p className="ov-event-card__venue">
                        <span>{ev.recinto}</span>
                        <span className="ov-dot-sep" aria-hidden="true">
                          ·
                        </span>
                        <code className="ov-id-inline">{ev.id}</code>
                      </p>

                      <div className="ov-event-card__footer">
                        <span className="ov-event-card__schedule">
                          {visual.fullBogota} (UTC-05)
                        </span>
                        <span className="ov-event-card__pricing">
                          <span className="ov-event-card__aforo">
                            Aforo {ev.aforo.toLocaleString('es-CO')}
                          </span>
                          <strong className="ov-event-card__price">
                            {formatCop(ev.precio_base)}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          <nav className="ov-pagination" aria-label="Paginación del catálogo de eventos">
            <span className="ov-pagination__info">
              {searchQuery.trim()
                ? `${filteredPageEvents.length} filtrados en página (${formatRangeLabel(eventsTotal, eventsOffset, events.length)})`
                : formatRangeLabel(eventsTotal, eventsOffset, events.length)}
            </span>
            <div className="ov-pagination__controls">
              <button
                type="button"
                className="ps-btn ps-btn--secondary ps-btn--sm"
                disabled={!hasPrevEvents || loadingEvents || isMutating}
                onClick={() => setEventsOffset((prev) => Math.max(0, prev - EVENTS_PAGE_SIZE))}
              >
                ← Anterior
              </button>
              <button
                type="button"
                className="ps-btn ps-btn--secondary ps-btn--sm"
                disabled={!hasNextEvents || loadingEvents || isMutating}
                onClick={() => setEventsOffset((prev) => prev + EVENTS_PAGE_SIZE)}
              >
                Siguiente →
              </button>
            </div>
          </nav>
        </section>

        {/* COLUMNA DERECHA: DETALLE VISUAL, INVENTARIO Y FORMULARIO ASISTIDO */}
        <aside
          className="ps-surface-card ov-studio-card"
          aria-label="Estudio de detalle, inventario y publicación"
        >
          {/* MODO CREAR / EDITAR EVENTO */}
          {(panelMode === 'create' || (panelMode === 'edit' && selectedDetail)) && (
            <div className="ov-studio-pane">
              <div className="ov-form-topbar">
                <div>
                  <span className="ps-badge ps-badge--brand">
                    {isCreateMode ? 'Asistente de publicación TM1' : 'Edición de cartelera'}
                  </span>
                  <h2 ref={panelHeadingRef} tabIndex={-1} className="ov-studio-heading">
                    {isCreateMode ? 'Publicar nuevo espectáculo' : 'Editar datos del evento'}
                  </h2>
                </div>
                <button
                  type="button"
                  className="ps-btn ps-btn--secondary ps-btn--sm"
                  onClick={closeForm}
                  disabled={submittingForm}
                >
                  Volver al detalle
                </button>
              </div>

              {/* Tarjeta de vista previa en vivo */}
              <div className="ov-preview-banner" aria-label="Vista previa en cartelera">
                <img
                  src={formPreviewVisual.bannerUrl}
                  alt=""
                  className="ov-preview-banner__bg"
                  aria-hidden="true"
                />
                <div className="ov-preview-banner__scrim" />
                <div className="ov-preview-banner__content">
                  <div className="ov-preview-banner__badges">
                    <span className="ps-badge ps-badge--brand">{formPreviewVisual.category}</span>
                    <span className="ps-badge ps-badge--today">{formPreviewVisual.dateBadge}</span>
                  </div>
                  <strong className="ov-preview-banner__title">
                    {formState.nombre.trim() || 'Nombre del espectáculo en vivo'}
                  </strong>
                  <span className="ov-preview-banner__meta">
                    {formState.recinto.trim() || 'Recinto oficial'} · Potencial bruto:{' '}
                    <strong>{formPotencialCop > 0 ? formatCop(formPotencialCop) : '—'}</strong>
                  </span>
                </div>
              </div>

              {formErrors.length > 0 && (
                <div className="ps-alert ps-alert--danger ov-error-list-box" role="alert">
                  <strong className="ov-error-list-box__title">
                    {isCreateMode
                      ? 'Corrige los siguientes campos antes de publicar:'
                      : 'No fue posible guardar los cambios:'}
                  </strong>
                  <ul className="ov-error-list">
                    {formErrors.map((errMsg, index) => (
                      <li key={index}>{errMsg}</li>
                    ))}
                  </ul>
                </div>
              )}

              <form className="ov-form" onSubmit={(e) => void handleFormSubmit(e)} noValidate>
                <div className="ov-field">
                  <label htmlFor="ov-form-nombre">Nombre del espectáculo</label>
                  <input
                    id="ov-form-nombre"
                    name="nombre"
                    type="text"
                    required
                    maxLength={200}
                    value={formState.nombre}
                    onChange={(e) => handleNombreChange(e.target.value)}
                    placeholder="Ej. Festival Sinfónico Rock al Parque"
                  />
                  <span className="ov-field-hint">
                    El motor visual asigna portada automática según género (Sinfónico, Jazz,
                    Festival o Teatro).
                  </span>
                </div>

                {isCreateMode ? (
                  <div className="ov-field">
                    <div className="ov-field-label-row">
                      <label htmlFor="ov-form-id">Identificador único (slug)</label>
                      <button
                        type="button"
                        className="ov-link-btn"
                        onClick={handleRegenerateSlug}
                        disabled={!formState.nombre.trim() || submittingForm}
                      >
                        Regenerar slug
                      </button>
                    </div>
                    <input
                      id="ov-form-id"
                      name="id"
                      type="text"
                      required
                      maxLength={100}
                      value={formState.id}
                      onChange={(e) => {
                        setIdManuallyEdited(true);
                        setFormState((prev) => ({ ...prev, id: e.target.value }));
                      }}
                      placeholder="evt-festival-sinfonico-rock"
                    />
                    <span className="ov-field-hint">
                      {idManuallyEdited
                        ? 'Slug personalizado activo. Usa «Regenerar slug» para sincronizarlo con el nombre.'
                        : 'Autogenerado en tiempo real a partir del nombre del evento (inmutable tras publicar).'}
                    </span>
                  </div>
                ) : (
                  <div className="ov-immutable-strip">
                    <div>
                      <span className="ov-immutable-strip__label">ID del evento</span>
                      <code className="ov-id-chip">{selectedDetail!.id}</code>
                    </div>
                    <div>
                      <span className="ov-immutable-strip__label">Aforo emitido (inmutable)</span>
                      <strong>{selectedDetail!.aforo.toLocaleString('es-CO')} boletas</strong>
                    </div>
                  </div>
                )}

                <div className="ov-field">
                  <label htmlFor="ov-form-recinto">Recinto / Escenario</label>
                  <input
                    id="ov-form-recinto"
                    name="recinto"
                    type="text"
                    required
                    maxLength={200}
                    value={formState.recinto}
                    onChange={(e) => setFormState((prev) => ({ ...prev, recinto: e.target.value }))}
                    placeholder="Ej. Movistar Arena"
                  />
                  <div className="ov-preset-row" role="group" aria-label="Recintos frecuentes en Bogotá">
                    {SUGGESTED_VENUES.map((venue) => (
                      <button
                        key={venue}
                        type="button"
                        className={`ov-preset-chip ${formState.recinto === venue ? 'is-selected' : ''}`}
                        onClick={() => setFormState((prev) => ({ ...prev, recinto: venue }))}
                        disabled={submittingForm}
                      >
                        {venue}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ov-field">
                  <div className="ov-field-label-row">
                    <label htmlFor="ov-form-fecha">
                      Fecha y hora oficial (Bogotá · UTC-05:00)
                    </label>
                  </div>
                  <input
                    id="ov-form-fecha"
                    name="fecha_hora"
                    type="datetime-local"
                    required
                    value={formState.fechaHoraBogota}
                    onChange={(e) =>
                      setFormState((prev) => ({ ...prev, fechaHoraBogota: e.target.value }))
                    }
                  />
                  <div className="ov-preset-row" role="group" aria-label="Atajos rápidos de fecha en Bogotá">
                    <button
                      type="button"
                      className="ov-preset-chip"
                      onClick={() =>
                        setFormState((prev) => ({
                          ...prev,
                          fechaHoraBogota: createBogotaPresetInput(0),
                        }))
                      }
                      disabled={submittingForm}
                    >
                      Hoy +3h (prueba puerta)
                    </button>
                    <button
                      type="button"
                      className="ov-preset-chip"
                      onClick={() =>
                        setFormState((prev) => ({
                          ...prev,
                          fechaHoraBogota: createBogotaPresetInput(1, 20, 0),
                        }))
                      }
                      disabled={submittingForm}
                    >
                      Mañana 20:00
                    </button>
                    <button
                      type="button"
                      className="ov-preset-chip"
                      onClick={() =>
                        setFormState((prev) => ({
                          ...prev,
                          fechaHoraBogota: createBogotaPresetInput(7, 19, 30),
                        }))
                      }
                      disabled={submittingForm}
                    >
                      +7 días · 19:30
                    </button>
                    <button
                      type="button"
                      className="ov-preset-chip"
                      onClick={() =>
                        setFormState((prev) => ({
                          ...prev,
                          fechaHoraBogota: createBogotaPresetInput(15, 16, 0),
                        }))
                      }
                      disabled={submittingForm}
                    >
                      +15 días · 16:00
                    </button>
                  </div>
                </div>

                <div className="ov-field-grid">
                  {isCreateMode && (
                    <div className="ov-field">
                      <label htmlFor="ov-form-aforo">Aforo oficial (boletas)</label>
                      <input
                        id="ov-form-aforo"
                        name="aforo"
                        type="number"
                        min={1}
                        max={mode === 'simulation' ? 2000 : undefined}
                        step={1}
                        required
                        value={formState.aforo}
                        onChange={(e) =>
                          setFormState((prev) => ({ ...prev, aforo: e.target.value }))
                        }
                      />
                      <div className="ov-preset-row" role="group" aria-label="Aforos sugeridos">
                        {SUGGESTED_CAPACITIES.map((cap) => (
                          <button
                            key={cap}
                            type="button"
                            className={`ov-preset-chip ${Number(formState.aforo) === cap ? 'is-selected' : ''}`}
                            onClick={() =>
                              setFormState((prev) => ({ ...prev, aforo: String(cap) }))
                            }
                            disabled={submittingForm}
                          >
                            {cap} pases
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="ov-field">
                    <label htmlFor="ov-form-precio">Precio base (COP)</label>
                    <input
                      id="ov-form-precio"
                      name="precio_base"
                      type="number"
                      min="0.01"
                      step="0.01"
                      required
                      value={formState.precioBase}
                      onChange={(e) =>
                        setFormState((prev) => ({ ...prev, precioBase: e.target.value }))
                      }
                    />
                    <div className="ov-preset-row" role="group" aria-label="Tarifas sugeridas en COP">
                      {SUGGESTED_PRICES.map((preset) => (
                        <button
                          key={preset.value}
                          type="button"
                          className={`ov-preset-chip ${formPriceNum === preset.value ? 'is-selected' : ''}`}
                          onClick={() =>
                            setFormState((prev) => ({
                              ...prev,
                              precioBase: String(preset.value),
                            }))
                          }
                          disabled={submittingForm}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {!isCreateMode && selectedDetail && (
                    <div className="ov-field">
                      <label htmlFor="ov-form-estado">Estado del espectáculo</label>
                      {selectedDetail.estado === 'activo' ? (
                        <>
                          <select
                            id="ov-form-estado"
                            name="estado"
                            value={formState.estado}
                            onChange={(e) =>
                              setFormState((prev) => ({
                                ...prev,
                                estado: e.target.value as 'activo' | 'finalizado',
                              }))
                            }
                          >
                            <option value="activo">Activo en cartelera</option>
                            <option value="finalizado">Finalizado (cierre de función)</option>
                          </select>
                          <span className="ov-field-hint">
                            Para anular por completo la función usa «Cancelar evento» en la vista de
                            detalle.
                          </span>
                        </>
                      ) : (
                        <>
                          <input
                            id="ov-form-estado"
                            type="text"
                            value={EVENT_STATUS_LABELS[selectedDetail.estado]}
                            readOnly
                            disabled
                          />
                          <span className="ov-field-hint">
                            Estado terminal: los eventos finalizados o cancelados no se reactivan.
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="ov-form-footer">
                  <button
                    type="submit"
                    className="ps-btn ps-btn--primary"
                    disabled={submittingForm}
                  >
                    {submittingForm
                      ? isCreateMode
                        ? 'Publicando y emitiendo boletas…'
                        : 'Guardando cambios…'
                      : isCreateMode
                        ? 'Publicar evento y generar inventario'
                        : 'Guardar cambios del evento'}
                  </button>
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary"
                    onClick={closeForm}
                    disabled={submittingForm}
                  >
                    Cancelar
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* MODO DETALLE VISUAL E INVENTARIO */}
          {panelMode === 'detail' && (
            <div className="ov-studio-pane">
              {!selectedEventId ? (
                <div className="ov-empty-state ov-empty-state--tall">
                  <h2 className="ov-empty-state__title">Selecciona un espectáculo del catálogo</h2>
                  <p className="ov-empty-state__copy">
                    Haz clic en cualquier tarjeta de la izquierda para inspeccionar su portada,
                    ocupación en tiempo real, recaudo y explorador individual de boletas, o publica
                    un nuevo evento.
                  </p>
                  <button
                    type="button"
                    className="ps-btn ps-btn--primary"
                    onClick={openCreateForm}
                    disabled={isMutating}
                  >
                    + Publicar nuevo evento
                  </button>
                </div>
              ) : loadingDetail && !selectedDetail ? (
                <div className="ov-empty-state ov-empty-state--tall" role="status">
                  <div className="ov-skeleton-list" aria-hidden="true">
                    <div className="ov-skeleton-hero" />
                    <div className="ov-skeleton-row" />
                  </div>
                  <p>Consultando ficha e inventario del espectáculo…</p>
                </div>
              ) : detailError ? (
                <div className="ps-alert ps-alert--danger ov-inline-alert" role="alert">
                  <span>{detailError}</span>
                  <button
                    type="button"
                    className="ps-btn ps-btn--secondary ps-btn--sm"
                    onClick={() => setDetailReloadKey((k) => k + 1)}
                    disabled={isMutating}
                  >
                    Reintentar
                  </button>
                </div>
              ) : selectedDetail && activeVisual ? (
                <>
                  {/* CABECERA PANORÁMICA DEL EVENTO SELECCIONADO */}
                  <div className="ov-detail-hero">
                    <img
                      src={activeVisual.bannerUrl}
                      alt=""
                      className="ov-detail-hero__bg"
                      aria-hidden="true"
                    />
                    <div className="ov-detail-hero__scrim" />
                    <div className="ov-detail-hero__content">
                      <div className="ov-detail-hero__top">
                        <div className="ov-detail-hero__badges">
                          <span className="ps-badge ps-badge--brand">{activeVisual.category}</span>
                          <span
                            className={getEventBadgeVariant(
                              selectedDetail.estado,
                              activeVisual.isTodayBogota && selectedDetail.estado === 'activo',
                            )}
                          >
                            {activeVisual.isTodayBogota && selectedDetail.estado === 'activo'
                              ? 'HOY EN BOGOTÁ · Activo'
                              : EVENT_STATUS_LABELS[selectedDetail.estado]}
                          </span>
                        </div>
                        <code className="ov-detail-hero__id">{selectedDetail.id}</code>
                      </div>

                      <div className="ov-detail-hero__bottom">
                        <div className="ov-detail-hero__info">
                          <h2 className="ov-detail-hero__title">{selectedDetail.nombre}</h2>
                          <p className="ov-detail-hero__meta">
                            <span>{selectedDetail.recinto}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatBogotaDateTime(selectedDetail.fecha_hora)}</span>
                          </p>
                        </div>
                        <div className="ov-detail-hero__price-box">
                          <span className="ov-detail-hero__price-label">Tarifa base</span>
                          <strong className="ov-detail-hero__price-value">
                            {formatCop(selectedDetail.precio_base)}
                          </strong>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* BARRA DE ACCIONES RÁPIDAS */}
                  <div className="ov-quick-actions" role="group" aria-label="Acciones rápidas del evento">
                    <div className="ov-quick-actions__nav">
                      <button
                        type="button"
                        className="ps-btn ps-btn--primary ps-btn--sm"
                        onClick={() =>
                          navigateToRoute('comprador', { eventoId: selectedDetail.id })
                        }
                      >
                        Ver en Taquilla →
                      </button>
                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm"
                        onClick={() =>
                          navigateToRoute('acceso', { eventoId: selectedDetail.id })
                        }
                      >
                        Abrir Puerta →
                      </button>
                    </div>

                    <div className="ov-quick-actions__manage">
                      <button
                        type="button"
                        className="ps-btn ps-btn--secondary ps-btn--sm"
                        onClick={openEditForm}
                        disabled={isMutating}
                      >
                        Editar evento
                      </button>
                      {selectedDetail.estado !== 'cancelado' && (
                        <button
                          type="button"
                          className="ps-btn ps-btn--danger ps-btn--sm"
                          onClick={() => {
                            setCancelConflict409(false);
                            setCancelError(null);
                            setConfirmingCancel(true);
                          }}
                          disabled={confirmingCancel || isMutating}
                        >
                          Cancelar evento
                        </button>
                      )}
                    </div>
                  </div>

                  {/* CONFIRMACIÓN INLINE DE CANCELACIÓN Y MANEJO AMIGABLE DE 409 */}
                  {confirmingCancel && (
                    <div
                      className="ov-cancel-panel"
                      role="region"
                      aria-label="Confirmar cancelación del evento"
                    >
                      <div className="ov-cancel-panel__head">
                        <span className="ps-badge ps-badge--danger">Operación irreversible</span>
                        <h3 className="ov-cancel-panel__title">
                          ¿Confirmas cancelar «{selectedDetail.nombre}»?
                        </h3>
                      </div>
                      <p className="ov-cancel-panel__copy">
                        Se enviará <code>DELETE /eventos/{selectedDetail.id}</code> para retirar el
                        evento de la venta activa conservando la trazabilidad del inventario.
                      </p>

                      {cancelError && (
                        <div className="ps-alert ps-alert--danger ov-cancel-conflict" role="alert">
                          {cancelConflict409 ? (
                            <>
                              <strong>
                                Protección al comprador activada (HTTP 409 ·
                                evento_con_boletas_vendidas)
                              </strong>
                              <p>
                                {cancelError} Este espectáculo ya registra boletas pagadas o
                                ingresadas ({colocadasEvento} pases). Por regla de negocio no puede
                                cancelarse directamente: puedes marcarlo como{' '}
                                <strong>Finalizado</strong> desde «Editar evento» o auditar sus
                                pases abajo.
                              </p>
                            </>
                          ) : (
                            <p>{cancelError}</p>
                          )}
                        </div>
                      )}

                      <div className="ov-cancel-panel__actions">
                        <button
                          type="button"
                          className="ps-btn ps-btn--danger ps-btn--sm"
                          onClick={() => void handleConfirmCancelEvent()}
                          disabled={cancelling}
                        >
                          {cancelling ? 'Procesando cancelación…' : 'Sí, cancelar evento'}
                        </button>
                        {cancelConflict409 && selectedDetail.estado === 'activo' && (
                          <button
                            type="button"
                            className="ps-btn ps-btn--secondary ps-btn--sm"
                            onClick={openEditForm}
                            disabled={cancelling}
                          >
                            Ir a Editar (marcar Finalizado)
                          </button>
                        )}
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          onClick={() => {
                            setConfirmingCancel(false);
                            setCancelConflict409(false);
                            setCancelError(null);
                          }}
                          disabled={cancelling}
                        >
                          Conservar evento
                        </button>
                      </div>
                    </div>
                  )}

                  {/* BARRA DE OCUPACIÓN MULTICOLOR Y MÉTRICAS DE INVENTARIO */}
                  <section className="ov-occupancy-box" aria-labelledby="ov-inventory-heading">
                    <div className="ov-occupancy-box__head">
                      <div>
                        <h3 id="ov-inventory-heading" className="ov-section-title">
                          Ocupación y Pulso de Inventario
                        </h3>
                        <p className="ov-occupancy-box__sub">
                          Aforo total: <strong>{aforoEvento}</strong> boletas · Recaudo colocado:{' '}
                          <strong>{formatCop(recaudoEventoCop)}</strong> de{' '}
                          {formatCop(potencialEventoCop)}
                        </p>
                      </div>
                      <div className="ov-occupancy-box__pills">
                        <span className="ps-badge ps-badge--brand">{ocupacionPct}% ocupado</span>
                        <span className="ps-badge ps-badge--success">
                          {disponibilidadPct}% disponible
                        </span>
                      </div>
                    </div>

                    <div
                      className="ov-multicolor-bar"
                      role="progressbar"
                      aria-label="Porcentaje de ocupación del aforo"
                      aria-valuenow={ocupacionPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      {usadaPct > 0 && (
                        <div
                          className="ov-multicolor-bar__seg ov-multicolor-bar__seg--used"
                          style={{ width: `${usadaPct}%` }}
                          title={`En sala / Usadas: ${ticketInventory.usada}`}
                        />
                      )}
                      {vendidaPct > 0 && (
                        <div
                          className="ov-multicolor-bar__seg ov-multicolor-bar__seg--sold"
                          style={{ width: `${vendidaPct}%` }}
                          title={`Vendidas: ${ticketInventory.loaded ? ticketInventory.vendida : colocadasEvento}`}
                        />
                      )}
                      {reservadaPct > 0 && (
                        <div
                          className="ov-multicolor-bar__seg ov-multicolor-bar__seg--reserved"
                          style={{ width: `${reservadaPct}%` }}
                          title={`Reservadas temporalmente: ${ticketInventory.reservada}`}
                        />
                      )}
                    </div>

                    <div className="ov-breakdown-grid">
                      <button
                        type="button"
                        className={`ov-breakdown-item ${ticketFilter === 'disponible' ? 'is-active' : ''}`}
                        onClick={() => handleTicketFilterChange('disponible')}
                      >
                        <span className="ov-breakdown-dot ov-breakdown-dot--available" />
                        <span className="ov-breakdown-label">Disponibles</span>
                        <strong className="ov-breakdown-val">{disponiblesEvento}</strong>
                      </button>

                      <button
                        type="button"
                        className={`ov-breakdown-item ${ticketFilter === 'reservada' ? 'is-active' : ''}`}
                        onClick={() => handleTicketFilterChange('reservada')}
                      >
                        <span className="ov-breakdown-dot ov-breakdown-dot--reserved" />
                        <span className="ov-breakdown-label">Reservadas</span>
                        <strong className="ov-breakdown-val">
                          {ticketInventory.loaded ? ticketInventory.reservada : '—'}
                        </strong>
                      </button>

                      <button
                        type="button"
                        className={`ov-breakdown-item ${ticketFilter === 'vendida' ? 'is-active' : ''}`}
                        onClick={() => handleTicketFilterChange('vendida')}
                      >
                        <span className="ov-breakdown-dot ov-breakdown-dot--sold" />
                        <span className="ov-breakdown-label">Vendidas</span>
                        <strong className="ov-breakdown-val">
                          {ticketInventory.loaded ? ticketInventory.vendida : colocadasEvento}
                        </strong>
                      </button>

                      <button
                        type="button"
                        className={`ov-breakdown-item ${ticketFilter === 'usada' ? 'is-active' : ''}`}
                        onClick={() => handleTicketFilterChange('usada')}
                      >
                        <span className="ov-breakdown-dot ov-breakdown-dot--used" />
                        <span className="ov-breakdown-label">En sala (Usadas)</span>
                        <strong className="ov-breakdown-val">
                          {ticketInventory.loaded ? ticketInventory.usada : '—'}
                        </strong>
                      </button>
                    </div>
                  </section>

                  {/* EXPLORADOR DE BOLETAS DEL EVENTO */}
                  <section className="ov-tickets-section" aria-labelledby="ov-tickets-heading">
                    <div className="ov-tickets-toolbar">
                      <div className="ov-tickets-heading-row">
                        <h3 id="ov-tickets-heading" className="ov-section-title">
                          Explorador de Boletas Emitidas
                        </h3>
                        <span className="ov-tickets-range">
                          {loadingTickets
                            ? 'Consultando boletas…'
                            : formatRangeLabel(ticketsTotal, ticketsOffset, tickets.length)}
                        </span>
                      </div>

                      <div
                        className="ps-subnav ov-subnav-tickets"
                        role="group"
                        aria-label="Filtrar boletas del evento por estado"
                      >
                        {TICKET_STATUS_FILTERS.map((item) => {
                          const count = getTicketFilterCount(item.value);
                          const isActive = ticketFilter === item.value;
                          return (
                            <button
                              key={item.value}
                              type="button"
                              className={`ps-subnav__btn ${isActive ? 'is-active' : ''}`}
                              aria-pressed={isActive}
                              disabled={isMutating}
                              onClick={() => handleTicketFilterChange(item.value)}
                            >
                              <span>{item.label}</span>
                              {count !== null && <span className="ps-count-pill">{count}</span>}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {ticketsError && (
                      <div className="ps-alert ps-alert--danger ov-inline-alert" role="alert">
                        <span>{ticketsError}</span>
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          onClick={() => setTicketsReloadKey((k) => k + 1)}
                          disabled={isMutating}
                        >
                          Reintentar
                        </button>
                      </div>
                    )}

                    {loadingTickets && tickets.length === 0 ? (
                      <div className="ov-empty-state" role="status">
                        <p>Cargando inventario de boletas…</p>
                      </div>
                    ) : !ticketsError && tickets.length === 0 ? (
                      <div className="ov-empty-state">
                        <p className="ov-empty-state__copy">
                          {ticketFilter === 'todas'
                            ? 'Este evento aún no registra boletas en el sistema.'
                            : `No hay boletas en estado «${TICKET_STATUS_LABELS[ticketFilter]}» para este evento.`}
                        </p>
                        {ticketFilter !== 'todas' && (
                          <button
                            type="button"
                            className="ps-btn ps-btn--secondary ps-btn--sm"
                            onClick={() => handleTicketFilterChange('todas')}
                          >
                            Mostrar todas las boletas
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className={`ov-tickets-table-wrap ${loadingTickets ? 'is-loading' : ''}`}>
                        <table className="ov-tickets-table">
                          <thead>
                            <tr>
                              <th scope="col">Boleta (UUID)</th>
                              <th scope="col">Estado</th>
                              <th scope="col">Titular</th>
                              <th scope="col">Tarifa / Reserva</th>
                              <th scope="col" className="ov-col-right">
                                Trazabilidad
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {tickets.map((ticket) => {
                              const isCopied = copiedCode === ticket.codigo;
                              return (
                                <tr key={ticket.codigo}>
                                  <td>
                                    <div className="ov-code-cell">
                                      <code className="ov-code-short" title={ticket.codigo}>
                                        {shortUuid(ticket.codigo, 8, 4)}
                                      </code>
                                      <button
                                        type="button"
                                        className={`ov-copy-btn ${isCopied ? 'is-copied' : ''}`}
                                        onClick={() => void handleCopyTicketCode(ticket.codigo)}
                                        title={`Copiar UUID completo: ${ticket.codigo}`}
                                        aria-label={`Copiar código de boleta ${ticket.codigo}`}
                                      >
                                        {isCopied ? 'Copiado' : 'Copiar'}
                                      </button>
                                    </div>
                                  </td>
                                  <td>
                                    <span className={getTicketBadgeVariant(ticket.estado)}>
                                      {TICKET_STATUS_LABELS[ticket.estado]}
                                    </span>
                                  </td>
                                  <td>
                                    {ticket.propietario_id ? (
                                      <span className="ov-owner-chip">{ticket.propietario_id}</span>
                                    ) : (
                                      <span className="ov-muted-cell">Libre en taquilla</span>
                                    )}
                                  </td>
                                  <td className="ov-tabular-cell">
                                    {ticket.precio_pagado !== null ? (
                                      <strong>{formatCop(ticket.precio_pagado)}</strong>
                                    ) : ticket.reservada_hasta ? (
                                      <span className="ov-expiry-tag">
                                        Vence {formatBogotaCompact(ticket.reservada_hasta)}
                                      </span>
                                    ) : (
                                      <span className="ov-muted-cell">
                                        Base {formatCop(selectedDetail.precio_base)}
                                      </span>
                                    )}
                                  </td>
                                  <td className="ov-col-right">
                                    <button
                                      type="button"
                                      className="ps-btn ps-btn--secondary ps-btn--sm"
                                      onClick={() =>
                                        navigateToRoute('auditor', { boleta: ticket.codigo })
                                      }
                                    >
                                      Auditar
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    <nav className="ov-pagination" aria-label="Paginación de boletas del evento">
                      <span className="ov-pagination__info">
                        {formatRangeLabel(ticketsTotal, ticketsOffset, tickets.length)}
                      </span>
                      <div className="ov-pagination__controls">
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          disabled={!hasPrevTickets || loadingTickets || isMutating}
                          onClick={() =>
                            setTicketsOffset((prev) => Math.max(0, prev - TICKETS_PAGE_SIZE))
                          }
                        >
                          ← Anterior
                        </button>
                        <button
                          type="button"
                          className="ps-btn ps-btn--secondary ps-btn--sm"
                          disabled={!hasNextTickets || loadingTickets || isMutating}
                          onClick={() => setTicketsOffset((prev) => prev + TICKETS_PAGE_SIZE)}
                        >
                          Siguiente →
                        </button>
                      </div>
                    </nav>
                  </section>
                </>
              ) : null}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
