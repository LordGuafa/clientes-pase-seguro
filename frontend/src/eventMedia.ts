export const LOGO_ASSET = "/assets/logo.jpg";
export const HERO_BANNER_ASSET = "/assets/hero-banner.jpg";

export const EVENT_BANNERS = {
  filarmonica: "/assets/filarmonica.jpg",
  jazz: "/assets/jazz.jpg",
  cordillera: "/assets/cordillera.jpg",
  teatro: "/assets/teatro.jpg",
  hero: "/assets/hero-banner.jpg",
} as const;

const ROTATING_BANNERS = [
  EVENT_BANNERS.hero,
  EVENT_BANNERS.cordillera,
  EVENT_BANNERS.filarmonica,
  EVENT_BANNERS.jazz,
  EVENT_BANNERS.teatro,
] as const;

export interface EventVisualMeta {
  bannerUrl: string;
  category: string;
  isTodayBogota: boolean;
  dateBadge: string;
  dayShort: string;
  monthShort: string;
  timeBogota: string;
  fullBogota: string;
}

export interface DemoBuyerProfile {
  id: string;
  name: string;
  badge: string;
  hint: string;
  initials: string;
}

export const DEMO_BUYER_PROFILES: readonly DemoBuyerProfile[] = [
  {
    id: "comprador-camila",
    name: "Camila Gómez",
    badge: "Con pase hoy",
    hint: "Tiene 1 boleta activa para Filarmónica hoy",
    initials: "CG",
  },
  {
    id: "comprador-demo-1",
    name: "Valentina Soto",
    badge: "Taquilla nueva",
    hint: "Perfil limpio para comprar desde cero",
    initials: "VS",
  },
  {
    id: "comprador-mateo",
    name: "Mateo Ríos",
    badge: "Con pase hoy",
    hint: "Tiene 1 boleta activa para Filarmónica hoy",
    initials: "MR",
  },
  {
    id: "comprador-andres",
    name: "Andrés Pardo",
    badge: "Reventa legítima",
    hint: "Recibió 1 boleta transferida de Jazz hoy",
    initials: "AP",
  },
  {
    id: "vendedor-frecuente",
    name: "Carlos Vega",
    badge: "Prueba antifraude",
    hint: "Lleva 2 reventas en 24h (3ra se bloquea)",
    initials: "CV",
  },
];

export const GATE_PRESETS = ["Principal", "Norte-1", "Sur-2", "VIP-Oriental"] as const;

export interface SimulatedPaymentMethod {
  id: "pse" | "card" | "nequi";
  label: string;
  sublabel: string;
  prefix: string;
}

export const PAYMENT_METHODS: readonly SimulatedPaymentMethod[] = [
  { id: "pse", label: "PSE", sublabel: "Débito bancario", prefix: "PSE" },
  { id: "card", label: "Tarjeta", sublabel: "Crédito / Débito", prefix: "TC" },
  { id: "nequi", label: "Nequi", sublabel: "Pago inmediato", prefix: "NEQ" },
];

const copFormatter = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  maximumFractionDigits: 0,
});

export function formatCop(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const num = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  if (!Number.isFinite(num)) return String(value);
  return copFormatter.format(num);
}

export function shortUuid(code: string, prefixLen = 8, suffixLen = 4): string {
  const trimmed = code.trim();
  if (trimmed.length <= prefixLen + suffixLen + 3) return trimmed;
  return `${trimmed.slice(0, prefixLen)}…${trimmed.slice(-suffixLen)}`;
}

export function slugifyEventId(rawName: string): string {
  const clean = rawName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return clean ? `evt-${clean}` : "";
}

function bogotaDayKey(date: Date): string {
  return date.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function getEventVisual(evento: {
  id: string;
  nombre: string;
  recinto?: string;
  fecha_hora?: string;
  estado?: string;
}): EventVisualMeta {
  const haystack = `${evento.id} ${evento.nombre} ${evento.recinto ?? ""}`.toLowerCase();

  let bannerUrl: string = ROTATING_BANNERS[hashString(evento.id) % ROTATING_BANNERS.length];
  let category = "Concierto en Vivo";

  if (/filarm|sinf[oó]n|orquesta|cl[aá]sic|gala/.test(haystack)) {
    bannerUrl = EVENT_BANNERS.filarmonica;
    category = "Sinfónico & Gala";
  } else if (/jazz|blues|sax|ac[uú]stic/.test(haystack)) {
    bannerUrl = EVENT_BANNERS.jazz;
    category = "Jazz en Vivo";
  } else if (/cordillera|festival|parque|rock|indie|electr/.test(haystack)) {
    bannerUrl = EVENT_BANNERS.cordillera;
    category = "Festival";
  } else if (/teatro|esc[eé]nic|drama|col[oó]n|[oó]pera|danza/.test(haystack)) {
    bannerUrl = EVENT_BANNERS.teatro;
    category = "Teatro & Escena";
  }

  const parsed = evento.fecha_hora ? new Date(evento.fecha_hora) : new Date(NaN);
  if (Number.isNaN(parsed.getTime())) {
    return {
      bannerUrl,
      category,
      isTodayBogota: false,
      dateBadge: "Fecha por confirmar",
      dayShort: "--",
      monthShort: "---",
      timeBogota: "",
      fullBogota: evento.fecha_hora ?? "—",
    };
  }

  const now = new Date();
  const isTodayBogota = bogotaDayKey(parsed) === bogotaDayKey(now);

  const dayShort = new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    timeZone: "America/Bogota",
  }).format(parsed);

  const monthShort = new Intl.DateTimeFormat("es-CO", {
    month: "short",
    timeZone: "America/Bogota",
  })
    .format(parsed)
    .replace(".", "")
    .toUpperCase();

  const timeBogota = new Intl.DateTimeFormat("es-CO", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "America/Bogota",
  }).format(parsed);

  const fullBogota = new Intl.DateTimeFormat("es-CO", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "America/Bogota",
  }).format(parsed);

  let dateBadge = `${dayShort} ${monthShort} · ${timeBogota}`;
  if (evento.estado === "cancelado") {
    dateBadge = "Cancelado";
  } else if (evento.estado === "finalizado") {
    dateBadge = "Finalizado";
  } else if (isTodayBogota) {
    dateBadge = `HOY · ${timeBogota}`;
  }

  return {
    bannerUrl,
    category,
    isTodayBogota,
    dateBadge,
    dayShort,
    monthShort,
    timeBogota,
    fullBogota,
  };
}
