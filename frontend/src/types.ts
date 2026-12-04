export type DemoMode = "simulation" | "gateway";

export type ApiRequest = <T>(
  path: string,
  init?: { method?: string; body?: unknown },
) => Promise<T>;

export type DemoViewProps = {
  request: ApiRequest;
  mode: DemoMode;
};

export interface ErrorContrato {
  codigo: string;
  mensaje: string;
  detalle?: Record<string, unknown>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly codigo: string;
  readonly mensaje: string;
  readonly detalle: Record<string, unknown>;

  constructor(
    status: number,
    codigo: string,
    mensaje: string,
    detalle: Record<string, unknown> = {},
  ) {
    super(mensaje);
    this.name = "ApiError";
    this.status = status;
    this.codigo = codigo;
    this.mensaje = mensaje;
    this.detalle = detalle;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export type EstadoEvento = "activo" | "cancelado" | "finalizado";

export interface Evento {
  id: string;
  nombre: string;
  recinto: string;
  fecha_hora: string;
  aforo: number;
  precio_base: string;
  estado: EstadoEvento;
}

export interface DetalleEvento extends Evento {
  boletas_disponibles: number;
}

export interface CrearEventoInput {
  id: string;
  nombre: string;
  recinto: string;
  fecha_hora: string;
  aforo: number;
  precio_base: number | string;
}

export interface ActualizarEventoInput {
  nombre?: string | null;
  recinto?: string | null;
  fecha_hora?: string | null;
  precio_base?: number | string | null;
  estado?: EstadoEvento | null;
}

export interface PaginaEventos {
  items: Evento[];
  total: number;
  limit: number;
  offset: number;
}

export type EstadoBoleta = "disponible" | "reservada" | "vendida" | "usada";

export interface Boleta {
  codigo: string;
  evento_id: string;
  estado: EstadoBoleta;
  propietario_id: string | null;
  precio_pagado: string | null;
  reservada_hasta: string | null;
}

export interface PaginaBoletas {
  items: Boleta[];
  total: number;
  limit: number;
  offset: number;
}

export interface ActualizarPropietarioInput {
  propietario_id: string;
  precio_pagado: number | string;
}

export interface EstadoAccesoBoleta {
  boletaCodigo: string;
  ingreso: boolean;
  transferencias: number;
  bloqueada: boolean;
}

export interface QrBoletaResponse {
  boletaCodigo: string;
  codigoQr: string;
  formato: "image/png";
  imagenBase64: string | null;
  dataUrl: string | null;
  origenCache: boolean;
  degradado: boolean;
  motivoDegradacion?: string;
}

export interface SolicitudReserva {
  eventoId: string;
  compradorId: string;
  cantidad: number;
}

export interface BoletaReservada {
  codigo: string;
  estado: "reservada";
}

export interface EventoExterno {
  id: string;
  nombre: string;
  url: string | null;
  desactualizado: boolean;
}

export interface RespuestaReserva {
  id: string;
  eventoId: string;
  compradorId: string;
  estado: "pendiente";
  boletas: BoletaReservada[];
  total: number;
  venceEn: string;
  ticketmaster: EventoExterno | null;
}

export interface SolicitudConfirmacion {
  referenciaPago: string;
}

export interface BoletaConfirmada {
  codigo: string;
  codigoQr: string;
  estado: "vendida";
}

export interface RespuestaConfirmacion {
  id: string;
  eventoId: string;
  compradorId: string;
  estado: "confirmada";
  referenciaPago: string;
  boletas: BoletaConfirmada[];
  total: number;
}

export type ResultadoAcceso = "aceptado" | "rechazado";

export interface Acceso {
  id: string;
  boletaCodigo: string;
  eventoId: string;
  puerta: string;
  resultado: ResultadoAcceso;
  motivo: string | null;
  registradoEn: string;
}

export interface NuevoAccesoInput {
  boletaCodigo: string;
  eventoId: string;
  puerta: string;
  resultado: ResultadoAcceso;
  motivo?: string | null;
}

export interface PaginaAccesos {
  items: Acceso[];
  total: number;
  pagina: number;
  tamano: number;
}

export interface ValidarIngresoRequest {
  codigoQr: string;
  puerta: string;
  eventoId: string;
}

export interface ValidarIngresoResponse {
  resultado: "aceptado";
  accesoId: string;
  boletaCodigo: string;
  eventoId: string;
  puerta: string;
  registradoEn: string;
}

export type EstadoReventa = "pendiente" | "completada" | "cancelada" | "bloqueada";

export interface Reventa {
  id: string;
  boletaCodigo: string;
  vendedorId: string;
  compradorId: string;
  precio: number;
  estado: EstadoReventa;
  marcaSospechosa: boolean;
  registradaEn: string;
}

export interface NuevaTransferenciaRequest {
  boletaCodigo: string;
  vendedorId: string;
  compradorId: string;
  precio: number;
}

export interface GatewayConfigStatus {
  enabled: boolean;
  configured: boolean;
  gatewayUrl?: string;
  viaSsh?: boolean;
  reason?: string;
}
