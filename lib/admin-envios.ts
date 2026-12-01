import { z } from "zod";
import { createSupabaseAuthClient } from "./supabase-auth-server";
import { normalizeSearchText } from "./admin-filters";
import { normalizarTelefono, type GeocodificacionCandidato } from "./envios";

/**
 * Capa de datos y validación del módulo de ENVÍOS a domicilio (Fase A).
 *
 * Espejo de lib/admin-categories.ts / lib/admin-products.ts, adaptado a
 * las tres tablas de la migración 3 (clientes, tarifas_envio, cotizaciones):
 *
 * - PARTE PURA (testeable con Vitest, cero red): los esquemas zod que
 *   validan en las Server Actions, los mensajes PRG del banner
 *   (?ok= / ?error=) con su allowlist y echo-back, el parseo de los
 *   searchParams del módulo (propio, sin tocar lib/admin-filters.ts), y el
 *   traductor de errores de Postgres (23505 → duplicado, …).
 * - PARTE DE RED (delgada, con el cliente autenticado de
 *   lib/supabase-auth-server): las lecturas y mutaciones contra la base.
 *   Como en productos: SIN fallback y SIN caché — el panel lee la base
 *   REAL fresca en cada llamada, y si no responde el error sube (la página
 *   lo muestra con reintento). Las filas malformadas se descartan con
 *   warn-and-skip, igual que listAdminProducts.
 *
 * LÍMITE DE DOMINIO (firmado por el dueño): este módulo NUNCA toca
 * productos, totales ni pagos. El total de la venta lo posee Microsip; acá
 * solo vive el costo del envío + el directorio de clientes + el historial
 * de cotizaciones.
 */

/* ============================================================================
 * Tipos de dominio (camelCase, lo que muestra el panel)
 * ==========================================================================*/

/** Estados del ciclo de vida de una cotización (adenda firmada). */
export const ESTADOS_COTIZACION = ["pendiente", "entregado", "cancelado"] as const;
export type EstadoCotizacion = (typeof ESTADOS_COTIZACION)[number];

/** ¿Un string es un estado de cotización válido? (guard puro). */
export function esEstadoCotizacion(value: string): value is EstadoCotizacion {
  return (ESTADOS_COTIZACION as readonly string[]).includes(value);
}

/** Cliente del directorio, tal como lo muestra el panel. */
export interface Cliente {
  id: string;
  /** Teléfono normalizado a 10 dígitos (llave natural de búsqueda). */
  telefono: string;
  nombre: string;
  direccion: string;
  notas: string;
  createdAt: string;
  updatedAt: string;
}

/** Configuración de envío (la fila única id = 1). */
export interface TarifasEnvio {
  id: number;
  /** Pesos por kilómetro. */
  precioKm: number;
  /** Cargo base en pesos (el piso por salir a repartir). */
  cargoBase: number;
  /** Dirección base del dueño (registro humano; se geocodifica solo si no
   *  hay coordenadas exactas). */
  direccionBase: string;
  /** Latitud EXACTA del negocio (migración 4). null = sin coords → se
   *  geocodifica la dirección de texto. */
  latBase: number | null;
  /** Longitud EXACTA del negocio (migración 4). null = sin coords → se
   *  geocodifica la dirección de texto. */
  lonBase: number | null;
  updatedAt: string;
}

/** Cotización, tal como la muestra el panel. */
export interface Cotizacion {
  id: string;
  clienteId: string;
  /** Dirección SNAPSHOT al momento de cotizar. */
  direccion: string;
  km: number;
  costo: number;
  estado: EstadoCotizacion;
  entregadoAt: string | null;
  createdAt: string;
}

/* ============================================================================
 * Validación zod (el gate de las actions, nunca se confía en el cliente)
 * ==========================================================================*/

/** El teléfono MX normalizado: 10 dígitos, sin lada ni +52. */
export const TELEFONO_DIGITOS = 10;

/** Longitudes sanas de un cliente. */
export const NOMBRE_CLIENTE_MAX = 120;
export const DIRECCION_CLIENTE_MAX = 300;
export const NOTAS_CLIENTE_MAX = 300;

/**
 * Tope de las tarifas: la columna es numeric(6,2), así que el techo real
 * es 9999.99 (un valor mayor desbordaría la columna en Postgres). Espejo
 * de MAX_PRICE en admin-schema.ts.
 */
export const TARIFA_MAX = 9999.99;

/**
 * Alta/edición de un cliente. El teléfono se NORMALIZA acá (vía
 * normalizarTelefono, que lanza con razón clara si no quedan 10 dígitos):
 * la base exige `telefono ~ '^[0-9]{10}$'` y es mejor fallar en el gate
 * que dejar a Postgres rechazar el insert.
 */
const clienteBaseSchema = z.object({
  telefono: z
    .string()
    .trim()
    .min(1, "El teléfono es obligatorio.")
    .transform((crudo, ctx) => {
      // normalizarTelefono LANZA con la razón; en zod 4 un transform que
      // lanza re-tira el Error en vez de devolver un ZodError, así que la
      // falla se reporta por ctx.addIssue (y z.NEVER corta el parse).
      try {
        return normalizarTelefono(crudo);
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          message: error instanceof Error ? error.message : "Teléfono inválido.",
        });
        return z.NEVER;
      }
    }),
  nombre: z
    .string()
    .trim()
    .min(1, "El nombre es obligatorio.")
    .max(
      NOMBRE_CLIENTE_MAX,
      `El nombre no debe pasar de ${NOMBRE_CLIENTE_MAX} caracteres.`,
    ),
  direccion: z
    .string()
    .trim()
    .min(1, "La dirección es obligatoria.")
    .max(
      DIRECCION_CLIENTE_MAX,
      `La dirección no debe pasar de ${DIRECCION_CLIENTE_MAX} caracteres.`,
    ),
  notas: z
    .string()
    .trim()
    .max(
      NOTAS_CLIENTE_MAX,
      `Las notas no deben pasar de ${NOTAS_CLIENTE_MAX} caracteres.`,
    )
    .default(""),
});

export const clienteCreateSchema = clienteBaseSchema;
export const clienteUpdateSchema = clienteBaseSchema;

/** Entrada ya validada de un cliente (la que las actions pasan a la capa de red). */
export type ClienteEntrada = z.infer<typeof clienteCreateSchema>;

/** Edición de tarifas: la palanca del dueño (precio por km + cargo base). */
export const tarifasUpdateSchema = z.object({
  precioKm: z
    .number()
    .min(0, "El precio por kilómetro no puede ser negativo.")
    .max(TARIFA_MAX, `El precio por kilómetro no debe pasar de ${TARIFA_MAX}.`),
  cargoBase: z
    .number()
    .min(0, "El cargo base no puede ser negativo.")
    .max(TARIFA_MAX, `El cargo base no debe pasar de ${TARIFA_MAX}.`),
  direccionBase: z
    .string()
    .trim()
    .min(1, "La dirección base es obligatoria."),
});

export type TarifasEntrada = z.infer<typeof tarifasUpdateSchema>;

/**
 * Alta de una cotización. El estado NO se acepta: nace 'pendiente' por
 * el default de la base (adenda firmada). Solo cliente + dirección
 * (snapshot) + km + costo del envío — jamás productos ni totales.
 */
export const cotizacionCreateSchema = z.object({
  clienteId: z.uuid("El cliente no es válido."),
  direccion: z
    .string()
    .trim()
    .min(1, "La dirección es obligatoria.")
    .max(
      DIRECCION_CLIENTE_MAX,
      `La dirección no debe pasar de ${DIRECCION_CLIENTE_MAX} caracteres.`,
    ),
  km: z.number().min(0, "Los kilómetros no pueden ser negativos."),
  costo: z.number().min(0, "El costo no puede ser negativo."),
});

export type CotizacionEntrada = z.infer<typeof cotizacionCreateSchema>;

/**
 * Tope de kilómetros de una cotización: 9999 km es absurdo para un reparto
 * en auto (y con precio_km ≤ TARIFA_MAX mantiene el costo dentro de la
 * columna numeric(10,2)). Espejo defensivo de TARIFA_MAX.
 */
export const KM_MAX = 9999;

/**
 * Gate del paso "Cotizar" (preview, SIN escritura): solo cliente + dirección.
 * El kilómetro no se acepta del cliente — lo calcula el motor o lo tipea el
 * dueño recién en el paso de guardar.
 */
export const cotizarPreviewSchema = z.object({
  clienteId: z.uuid("El cliente no es válido."),
  direccion: z
    .string()
    .trim()
    .min(1, "La dirección es obligatoria.")
    .max(
      DIRECCION_CLIENTE_MAX,
      `La dirección no debe pasar de ${DIRECCION_CLIENTE_MAX} caracteres.`,
    ),
});

export type CotizarPreviewEntrada = z.infer<typeof cotizarPreviewSchema>;

/**
 * Gate del paso "Guardar cotización": cliente + dirección (snapshot) + km.
 * El COSTO no se acepta del cliente: lo recalcula la action con las tarifas
 * vigentes (calcularCostoEnvio). El km sí viaja — es el número que el dueño
 * aceptó (del motor o tipeado a mano).
 */
export const cotizacionSaveSchema = z.object({
  clienteId: z.uuid("El cliente no es válido."),
  direccion: z
    .string()
    .trim()
    .min(1, "La dirección es obligatoria.")
    .max(
      DIRECCION_CLIENTE_MAX,
      `La dirección no debe pasar de ${DIRECCION_CLIENTE_MAX} caracteres.`,
    ),
  km: z
    .number()
    .min(0, "Los kilómetros no pueden ser negativos.")
    .max(KM_MAX, `Los kilómetros no deben pasar de ${KM_MAX}.`),
});

export type CotizacionSaveEntrada = z.infer<typeof cotizacionSaveSchema>;

/** Forma canónica de un UUID (los ids de clientes y cotizaciones). */
const PATRON_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ¿El string tiene forma de UUID v4? (guard puro de ids de la URL/form). */
export function esUuid(value: string): boolean {
  return PATRON_UUID.test(value);
}

/**
 * ¿Un candidato de geocodificación es AMBIGUO? Las señales de Pelias que la
 * UI de "Cotizar" muestra como "verificá que el punto sea el correcto": un
 * match por fallback (no por calle exacta), una precisión de centroide
 * (centro de la calle/colonia, no la puerta) o una capa de localidad
 * (matcheó el pueblo, no el domicilio).
 */
export function esCandidatoAmbiguo(
  candidato: Pick<
    GeocodificacionCandidato,
    "matchType" | "accuracy" | "layer"
  >,
): boolean {
  return (
    candidato.matchType === "fallback" ||
    candidato.accuracy === "centroid" ||
    candidato.layer === "locality"
  );
}

/* ============================================================================
 * Traducción de errores de Postgres → clave de banner (espejo de
 * traducirErrorCategoria en app/admin/categorias/actions.ts)
 * ==========================================================================*/

/**
 * Traduce un error de Postgres a la clave de banner (?error=…). Espejo
 * del traductor de categorías: 23505 es la colisión de UNIQUE (teléfono
 * duplicado), 23514 el CHECK de la base (defensa del último muro), 23503
 * una referencia que ya no existe, y el resto cae a un fallo genérico.
 */
export function traducirErrorEnvio(error: { code?: string | null }): string {
  if (error.code === "23505") {
    // unique_violation: dos clientes con el mismo teléfono.
    return "duplicado";
  }
  if (error.code === "23514") {
    // check_violation: un CHECK de la tabla (teléfono, km, costo, estado).
    return "datos-invalidos";
  }
  if (error.code === "23503") {
    // foreign_key_violation: el registro referenciado ya no existe.
    return "no-existe";
  }
  return "no-guardado";
}

/** Error de la capa de red que arrastra el código de Postgres para que la
 *  action lo traduzca con traducirErrorEnvio (sin perder el 23505). */
export class ErrorDatosEnvios extends Error {
  readonly codigo: string | null;

  constructor(message: string, codigo: string | null = null) {
    super(message);
    this.name = "ErrorDatosEnvios";
    this.codigo = codigo;
  }
}

/* ============================================================================
 * Mensajes PRG del banner (?ok= / ?error=) — el "0 JS" de los formularios
 * ==========================================================================*/

const MENSAJES_OK_ENVIOS: Record<string, string> = {
  "cliente-creado": "Cliente guardado: ya podés cotizarle un envío.",
  "cliente-actualizado": "Datos del cliente actualizados.",
  "tarifas-guardadas": "Tarifas guardadas: las próximas cotizaciones usan los valores nuevos.",
  "cotizacion-creada": "Cotización guardada como pendiente.",
  "cotizacion-marcada": "Estado de la cotización actualizado.",
};

const MENSAJES_ERROR_ENVIOS: Record<string, string> = {
  "sin-config":
    "El acceso al panel no está configurado en este entorno. Revisa las variables de entorno de Supabase del proyecto.",
  "datos-invalidos": "Algún dato no pasa la validación. Revisá los campos e intentá de nuevo.",
  duplicado: "Ya existe un cliente con ese teléfono — buscá por teléfono y editalo en vez de crear otro.",
  "no-guardado": "No pudimos guardar. Inténtalo de nuevo en unos minutos.",
  "no-existe": "Ese registro ya no existe. Volvé a la lista y recargá.",
  red: "No pudimos conectar con la base. Revisá tu conexión e inténtalo de nuevo.",
  "sin-tarifas":
    "No hay tarifas de envío configuradas todavía. Corré la migración 3 en Supabase (SQL Editor) para sembrarlas; sin ellas no se puede calcular el costo.",
};

/** Toma el primer valor de un parámetro (por si viene repetido en la URL). */
function primerValor(valor: string | string[] | undefined): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}

/** Banner ?ok= del módulo de envíos: allowlist, basura en la URL → null. */
export function mensajeOkEnviosDesdeParams(
  params: Record<string, string | string[] | undefined>,
): string | null {
  const clave = primerValor(params.ok);
  if (clave === undefined) {
    return null;
  }
  return MENSAJES_OK_ENVIOS[clave] ?? null;
}

/** Banner ?error= del módulo de envíos: allowlist, basura → null. */
export function mensajeErrorEnviosDesdeParams(
  params: Record<string, string | string[] | undefined>,
): string | null {
  const clave = primerValor(params.error);
  if (clave === undefined) {
    return null;
  }
  return MENSAJES_ERROR_ENVIOS[clave] ?? null;
}

/* ============================================================================
 * Echo-back del formulario (puro): lo tipeado vuelve a los inputs tras un
 * error. Los topes son los del zod — una URL gigante no entra al render.
 * ==========================================================================*/

/** Eco del formulario de cliente (alta/edición). */
export interface EchoCliente {
  telefono: string;
  nombre: string;
  direccion: string;
  notas: string;
}

export function echoClienteDesdeParams(
  params: Record<string, string | string[] | undefined>,
): EchoCliente {
  return {
    telefono: (primerValor(params.telefono) ?? "").slice(0, 24),
    nombre: (primerValor(params.nombre) ?? "").slice(0, NOMBRE_CLIENTE_MAX),
    direccion: (primerValor(params.direccion) ?? "").slice(
      0,
      DIRECCION_CLIENTE_MAX,
    ),
    notas: (primerValor(params.notas) ?? "").slice(0, NOTAS_CLIENTE_MAX),
  };
}

/** Eco del formulario de tarifas. */
export interface EchoTarifas {
  precioKm: string;
  cargoBase: string;
  direccionBase: string;
}

export function echoTarifasDesdeParams(
  params: Record<string, string | string[] | undefined>,
): EchoTarifas {
  return {
    precioKm: (primerValor(params.precio_km) ?? "").slice(0, 16),
    cargoBase: (primerValor(params.cargo_base) ?? "").slice(0, 16),
    direccionBase: (primerValor(params.direccion_base) ?? "").slice(0, 300),
  };
}

/* ============================================================================
 * Parseo de searchParams del módulo (propio; lib/admin-filters.ts no se toca)
 * ==========================================================================*/

/** Filtro de estado de la lista de cotizaciones (los valores de la URL). */
export type EstadoFiltroCotizaciones = "todas" | EstadoCotizacion;

/** Tope defensivo de la búsqueda de clientes por nombre (espejo de
 *  SEARCH_MAX_CHARS de admin-filters: una URL gigante no entra al render). */
const BUSQUEDA_CLIENTES_MAX = 100;

/** Parámetros del módulo de envíos, ya parseados y con defaults sanos. */
export interface EnviosParams {
  /** Filtro de estado de la lista de cotizaciones. Default: "pendiente"
   *  (los pendientes son lo que el dueño ve al entrar — la adenda firmada
   *  "ver los pendientes de un vistazo"). "todas" viaja explícita. */
  estado: EstadoFiltroCotizaciones;
  /** Búsqueda de clientes por nombre (lista de clientes). "" = sin filtro. */
  q: string;
}

/**
 * Parsea los searchParams propios del módulo de envíos. Igual que
 * parseAdminFilters: todo valor inválido cae a su default sin error. El
 * default de `estado` es "pendiente" (la vista de entrada del historial);
 * "todas" y los estados del ciclo viajan explícitos en la URL.
 */
export function parseEnviosParams(
  params: Record<string, string | string[] | undefined>,
): EnviosParams {
  const estado = primerValor(params.estado);
  const estadoValido: EstadoFiltroCotizaciones =
    estado !== undefined &&
    (estado === "todas" || esEstadoCotizacion(estado))
      ? estado
      : "pendiente";
  const q = (primerValor(params.q) ?? "").trim().slice(0, BUSQUEDA_CLIENTES_MAX);
  return { estado: estadoValido, q };
}

/**
 * Filtra el directorio por nombre (acentos y mayúsculas a la vista, misma
 * normalización que el buscador del catálogo). Puro sobre la lista ya
 * cargada; la paginación la arma la UI de Fase B.
 */
export function filtrarClientesPorNombre(
  clientes: readonly Cliente[],
  q: string,
): Cliente[] {
  const query = normalizeSearchText(q);
  if (query === "") {
    return [...clientes];
  }
  return clientes.filter((cliente) =>
    normalizeSearchText(cliente.nombre).includes(query),
  );
}

/**
 * URL de la lista de clientes con SOLO la búsqueda no vacía (convención
 * no-defaults del repo: sin filtro la URL es la pelada). Los espacios se
 * codifican %20, como adminProductsHref.
 */
export function clientesHref(q: string): string {
  const params = new URLSearchParams();
  if (q !== "") {
    params.set("q", q);
  }
  const query = params.toString();
  return query === ""
    ? "/admin/envios/clientes"
    : `/admin/envios/clientes?${query.replace(/\+/g, "%20")}`;
}

/**
 * URL de la lista de cotizaciones: `estado` viaja SOLO cuando no es el
 * default ("pendiente" — la vista de entrada). "Todas" sí viaja explícita
 * porque no es el default.
 */
export function cotizacionesHref(estado: EstadoFiltroCotizaciones): string {
  const params = new URLSearchParams();
  if (estado !== "pendiente") {
    params.set("estado", estado);
  }
  const query = params.toString();
  return query === ""
    ? "/admin/envios/cotizaciones"
    : `/admin/envios/cotizaciones?${query}`;
}

/** Resultado de la vista "Cotizar" (km/costo + aviso de ambigüedad), ya parseado. */
export interface CotizacionResultadoParams {
  /** Kilómetros calculados por el motor; null si no hay vista armada. */
  km: number | null;
  /** Costo calculado (max(cargoBase, km × precioKm)); null si no hay vista. */
  costo: number | null;
  /** ¿El candidato de geocodificación era ambiguo (aviso de confirmación)? */
  aviso: boolean;
  /** Etiqueta del candidato ambiguo (para que el dueño confirme el punto). */
  lugar: string;
  /** ¿El motor no pudo calcular y hay que ingresar km a mano? */
  manual: boolean;
}

/** Número no negativo desde un param, o null si no parsea (basura de URL). */
function numeroPositivoDesdeParam(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") {
    return null;
  }
  const numero = Number(raw);
  return Number.isFinite(numero) && numero >= 0 ? numero : null;
}

/**
 * Parsea los searchParams del resultado de "Cotizar". Todo valor inválido
 * (km "abc", costo negativo, aviso basura) cae a null/false sin error: una
 * URL editada a mano jamás rompe la página.
 */
export function parseCotizacionResultado(
  params: Record<string, string | string[] | undefined>,
): CotizacionResultadoParams {
  return {
    km: numeroPositivoDesdeParam(primerValor(params.km)),
    costo: numeroPositivoDesdeParam(primerValor(params.costo)),
    aviso: primerValor(params.aviso) === "1",
    lugar: (primerValor(params.lugar) ?? "").slice(0, 200),
    manual: primerValor(params.manual) === "1",
  };
}

/* ============================================================================
 * Lecturas y mutaciones con el cliente autenticado (espejo de
 * lib/admin-products.ts — sin fallback, sin caché, fresh-read)
 * ==========================================================================*/

/** Columnas exactas que pide el panel (el contrato de la respuesta). */
const CLIENTES_SELECT = [
  "id",
  "telefono",
  "nombre",
  "direccion",
  "notas",
  "created_at",
  "updated_at",
].join(",");

const TARIFAS_ENVIO_SELECT = [
  "id",
  "precio_km",
  "cargo_base",
  "direccion_base",
  "lat_base",
  "lon_base",
  "updated_at",
].join(",");

const COTIZACIONES_SELECT = [
  "id",
  "cliente_id",
  "direccion",
  "km",
  "costo",
  "estado",
  "entregado_at",
  "created_at",
].join(",");

/* --- Filas (snake_case, como las devuelve PostgREST) --- */

interface ClienteRow {
  id: string;
  telefono: string;
  nombre: string;
  direccion: string;
  notas: string;
  created_at: string;
  updated_at: string;
}

interface TarifasEnvioRow {
  id: number;
  precio_km: number;
  cargo_base: number;
  direccion_base: string;
  lat_base?: unknown;
  lon_base?: unknown;
  updated_at: string;
}

interface CotizacionRow {
  id: string;
  cliente_id: string;
  direccion: string;
  km: number;
  costo: number;
  estado: EstadoCotizacion;
  entregado_at: string | null;
  created_at: string;
}

/** Un número finito y no negativo (km, costo, tarifas). */
function esNumeroNoNegativo(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** ¿Un valor es una latitud de base válida (number finito en [-90, 90])? */
export function esLatitudBase(valor: unknown): valor is number {
  return (
    typeof valor === "number" &&
    Number.isFinite(valor) &&
    valor >= -90 &&
    valor <= 90
  );
}

/** ¿Un valor es una longitud de base válida (number finito en [-180, 180])? */
export function esLongitudBase(valor: unknown): valor is number {
  return (
    typeof valor === "number" &&
    Number.isFinite(valor) &&
    valor >= -180 &&
    valor <= 180
  );
}

/** Validación estructural de una fila de clientes (tipos y formas). */
export function isClienteRow(row: unknown): row is ClienteRow {
  if (typeof row !== "object" || row === null) {
    return false;
  }
  const r = row as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    r.id.length > 0 &&
    typeof r.telefono === "string" &&
    /^[0-9]{10}$/.test(r.telefono) &&
    typeof r.nombre === "string" &&
    r.nombre.length > 0 &&
    typeof r.direccion === "string" &&
    r.direccion.length > 0 &&
    typeof r.notas === "string" &&
    typeof r.created_at === "string" &&
    typeof r.updated_at === "string"
  );
}

/** Validación estructural de la fila única de tarifas. */
export function isTarifasEnvioRow(row: unknown): row is TarifasEnvioRow {
  if (typeof row !== "object" || row === null) {
    return false;
  }
  const r = row as Record<string, unknown>;
  return (
    typeof r.id === "number" &&
    esNumeroNoNegativo(r.precio_km) &&
    esNumeroNoNegativo(r.cargo_base) &&
    typeof r.direccion_base === "string" &&
    r.direccion_base.length > 0 &&
    typeof r.updated_at === "string"
  );
}

/** Validación estructural de una fila de cotizaciones. */
export function isCotizacionRow(row: unknown): row is CotizacionRow {
  if (typeof row !== "object" || row === null) {
    return false;
  }
  const r = row as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    r.id.length > 0 &&
    typeof r.cliente_id === "string" &&
    r.cliente_id.length > 0 &&
    typeof r.direccion === "string" &&
    r.direccion.length > 0 &&
    esNumeroNoNegativo(r.km) &&
    esNumeroNoNegativo(r.costo) &&
    typeof r.estado === "string" &&
    esEstadoCotizacion(r.estado) &&
    (r.entregado_at === null || typeof r.entregado_at === "string") &&
    typeof r.created_at === "string"
  );
}

/* --- Mapeo snake_case → camelCase --- */

export function mapRowToCliente(row: ClienteRow): Cliente {
  return {
    id: row.id,
    telefono: row.telefono,
    nombre: row.nombre,
    direccion: row.direccion,
    notas: row.notas,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRowToTarifasEnvio(row: TarifasEnvioRow): TarifasEnvio {
  return {
    id: row.id,
    precioKm: row.precio_km,
    cargoBase: row.cargo_base,
    direccionBase: row.direccion_base,
    latBase: esLatitudBase(row.lat_base) ? row.lat_base : null,
    lonBase: esLongitudBase(row.lon_base) ? row.lon_base : null,
    updatedAt: row.updated_at,
  };
}

export function mapRowToCotizacion(row: CotizacionRow): Cotizacion {
  return {
    id: row.id,
    clienteId: row.cliente_id,
    direccion: row.direccion,
    km: row.km,
    costo: row.costo,
    estado: row.estado,
    entregadoAt: row.entregado_at,
    createdAt: row.created_at,
  };
}

/* --- Lecturas --- */

/** Cliente por teléfono (la llave natural del flujo), o null si no existe. */
export async function obtenerClientePorTelefono(
  telefono: string,
): Promise<Cliente | null> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("clientes")
    .select(CLIENTES_SELECT)
    .eq("telefono", telefono)
    .maybeSingle();
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos leer el cliente (GET clientes?telefono=…: ${error.message})`,
      error.code,
    );
  }
  if (data === null || !isClienteRow(data)) {
    return null;
  }
  return mapRowToCliente(data);
}

/** Todo el directorio, más reciente primero. La paginación es en memoria
 *  (la arma la UI de Fase B), así que acá se devuelve la lista completa. */
export async function listarClientes(): Promise<Cliente[]> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("clientes")
    .select(CLIENTES_SELECT)
    .order("created_at", { ascending: false });
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos leer los clientes (GET clientes: ${error.message})`,
      error.code,
    );
  }
  const clientes: Cliente[] = [];
  for (const [index, row] of (data as unknown[]).entries()) {
    if (!isClienteRow(row)) {
      console.warn(
        `[envíos] fila de cliente #${index + 1} ignorada: no pasa la validación (revisa la tabla en el dashboard).`,
      );
      continue;
    }
    clientes.push(mapRowToCliente(row));
  }
  return clientes;
}

/** La fila única de tarifas (id = 1), o null si no existe (base sin semilla). */
export async function obtenerTarifas(): Promise<TarifasEnvio | null> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("tarifas_envio")
    .select(TARIFAS_ENVIO_SELECT)
    .eq("id", 1)
    .maybeSingle();
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos leer las tarifas (GET tarifas_envio: ${error.message})`,
      error.code,
    );
  }
  if (data === null || !isTarifasEnvioRow(data)) {
    return null;
  }
  return mapRowToTarifasEnvio(data);
}

/**
 * Historial de cotizaciones, más reciente primero, con filtro de estado
 * opcional. La paginación es en memoria (la arma la UI de Fase B).
 */
export async function listarCotizaciones(
  estado?: EstadoCotizacion,
): Promise<Cotizacion[]> {
  const supabase = await createSupabaseAuthClient();
  let query = supabase
    .from("cotizaciones")
    .select(COTIZACIONES_SELECT)
    .order("created_at", { ascending: false });
  if (estado !== undefined) {
    query = query.eq("estado", estado);
  }
  const { data, error } = await query;
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos leer las cotizaciones (GET cotizaciones: ${error.message})`,
      error.code,
    );
  }
  const cotizaciones: Cotizacion[] = [];
  for (const [index, row] of (data as unknown[]).entries()) {
    if (!isCotizacionRow(row)) {
      console.warn(
        `[envíos] fila de cotización #${index + 1} ignorada: no pasa la validación (revisa la tabla en el dashboard).`,
      );
      continue;
    }
    cotizaciones.push(mapRowToCotizacion(row));
  }
  return cotizaciones;
}

/* --- Mutaciones --- */

/** Alta de un cliente. Devuelve el cliente creado (con su id). */
export async function crearCliente(entrada: ClienteEntrada): Promise<Cliente> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("clientes")
    .insert({
      telefono: entrada.telefono,
      nombre: entrada.nombre,
      direccion: entrada.direccion,
      notas: entrada.notas,
    })
    .select(CLIENTES_SELECT)
    .single();
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos crear el cliente (INSERT clientes: ${error.message})`,
      error.code,
    );
  }
  if (!isClienteRow(data)) {
    throw new ErrorDatosEnvios(
      "la base devolvió un cliente malformado tras el alta.",
    );
  }
  return mapRowToCliente(data);
}

/** Actualiza un cliente por id. Devuelve el cliente actualizado. */
export async function actualizarCliente(
  id: string,
  entrada: ClienteEntrada,
): Promise<Cliente> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("clientes")
    .update({
      telefono: entrada.telefono,
      nombre: entrada.nombre,
      direccion: entrada.direccion,
      notas: entrada.notas,
    })
    .eq("id", id)
    .select(CLIENTES_SELECT)
    .maybeSingle();
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos actualizar el cliente (UPDATE clientes: ${error.message})`,
      error.code,
    );
  }
  if (data === null || !isClienteRow(data)) {
    throw new ErrorDatosEnvios(
      "el cliente ya no existe (lo borraron con la edición abierta).",
    );
  }
  return mapRowToCliente(data);
}

/** Guarda la palanca de tarifas (fila única id = 1). */
export async function actualizarTarifas(
  entrada: TarifasEntrada,
): Promise<TarifasEnvio> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("tarifas_envio")
    .update({
      precio_km: entrada.precioKm,
      cargo_base: entrada.cargoBase,
      direccion_base: entrada.direccionBase,
    })
    .eq("id", 1)
    .select(TARIFAS_ENVIO_SELECT)
    .maybeSingle();
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos guardar las tarifas (UPDATE tarifas_envio: ${error.message})`,
      error.code,
    );
  }
  if (data === null || !isTarifasEnvioRow(data)) {
    throw new ErrorDatosEnvios(
      "no existe la fila de tarifas (corré migration-3 para sembrarla).",
    );
  }
  return mapRowToTarifasEnvio(data);
}

/**
 * Alta de una cotización. El estado NO se envía: la base lo pone en
 * 'pendiente' por default (adenda firmada). Solo cliente + dirección
 * (snapshot) + km + costo del envío.
 */
export async function crearCotizacion(
  entrada: CotizacionEntrada,
): Promise<Cotizacion> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("cotizaciones")
    .insert({
      cliente_id: entrada.clienteId,
      direccion: entrada.direccion,
      km: entrada.km,
      costo: entrada.costo,
    })
    .select(COTIZACIONES_SELECT)
    .single();
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos crear la cotización (INSERT cotizaciones: ${error.message})`,
      error.code,
    );
  }
  if (!isCotizacionRow(data)) {
    throw new ErrorDatosEnvios(
      "la base devolvió una cotización malformada tras el alta.",
    );
  }
  return mapRowToCotizacion(data);
}

/**
 * Transición de estado de una cotización. Al marcar 'entregado' se sella
 * el `entregado_at` con now(); para 'pendiente' o 'cancelado' se deja en
 * null (el ciclo es reversible y el sello solo acompaña al entregado).
 */
export async function marcarCotizacion(
  id: string,
  estado: EstadoCotizacion,
): Promise<Cotizacion> {
  const supabase = await createSupabaseAuthClient();
  const { data, error } = await supabase
    .from("cotizaciones")
    .update({
      estado,
      entregado_at: estado === "entregado" ? new Date().toISOString() : null,
    })
    .eq("id", id)
    .select(COTIZACIONES_SELECT)
    .maybeSingle();
  if (error !== null) {
    throw new ErrorDatosEnvios(
      `no pudimos actualizar la cotización (UPDATE cotizaciones: ${error.message})`,
      error.code,
    );
  }
  if (data === null || !isCotizacionRow(data)) {
    throw new ErrorDatosEnvios(
      "la cotización ya no existe (la borraron con la edición abierta).",
    );
  }
  return mapRowToCotizacion(data);
}
