/**
 * Motor de distancia y costo del módulo de envíos (Fase A) + helpers puros.
 *
 * Solo para código del SERVIDOR: la clave del mapa vive en
 * `OPENROUTESERVICE_API_KEY` (SIN prefijo NEXT_PUBLIC_), así que jamás
 * llega al bundle del cliente. Nada de este módulo se importa desde un
 * componente cliente — el costo y la geocodificación se calculan en Server
 * Actions / RSC, y el navegador solo recibe el resultado.
 *
 * Dos mitades, igual que lib/admin-categories.ts:
 *
 * - PARTE PURA (testeable con Vitest, cero red): `normalizarTelefono` (la
 *   normalización MX que la base exige: 10 dígitos) y `calcularCostoEnvio`
 *   (la fórmula firmada max(cargoBase, km × precioKm) redondeada a pesos).
 * - PARTE DE RED (delgada, contra OpenRouteService/HeiGIT): geocodificar
 *   una dirección (Pelias) y medir kilómetros por ruta de auto (ORS).
 *
 * Contrato "nunca revienta": las dos llamadas de red devuelven un
 * resultado TIPADO ({ ok: true, ... } | { ok: false, error }) en vez de
 * lanzar. Timeout, HTTP != 2xx, JSON raro o red caída → { ok: false }, y
 * la UI de Fase B lo muestra como "usá km manual". El modo manual NO es
 * un error: la clave de OpenRouteService es OPCIONAL (free tier), y sin
 * ella el dueño tipea los kilómetros a mano.
 *
 * La clave se lee EN CADA llamada (no al importar) — mismo criterio que
 * getSupabaseCatalogConfig — para reaccionar a cambios de entorno y que
 * los tests puedan simular ambos modos.
 */

/** Timeout del fetch: si el mapa no responde, caemos a km manual rápido. */
const REQUEST_TIMEOUT_MS = 5_000;

/** Host de geocodificación (Pelias de HeiGIT/OpenRouteService). */
const GEOCODING_URL = "https://api.heigit.org/pelias/v1/search";

/** Host de ruteo de auto (OpenRouteService v2). */
const DIRECTIONS_URL =
  "https://api.heigit.org/openrouteservice/v2/directions/driving-car";

/** Un punto en coordenadas (lon, lat), el orden que espera OpenRouteService. */
export interface PuntoCoordenada {
  lon: number;
  lat: number;
}

/* ============================================================================
 * Config del mapa (puro: una lectura de env var, re-leída por llamada)
 * ==========================================================================*/

/** Config para hablar con OpenRouteService; null si falta la clave (modo manual). */
export interface EnviosMapConfig {
  /** Clave del free tier de OpenRouteService (HeiGIT). SERVER-ONLY. */
  apiKey: string;
}

/**
 * Lee la clave de OpenRouteService. Devuelve null (→ modo km manual) si no
 * está o está vacía: la activación del mapa es consciente, nunca un error.
 * Se lee EN CADA llamada (no al importar), como getSupabaseCatalogConfig.
 */
export function getEnviosMapConfig(): EnviosMapConfig | null {
  const apiKey = process.env.OPENROUTESERVICE_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  return { apiKey };
}

/* ============================================================================
 * Coordenadas y zona de reparto (puro)
 * ==========================================================================*/

/**
 * Margen del rectángulo de búsqueda local, en GRADOS, alrededor de la base
 * del dueño. 0.6° ≈ 66 km de radio (unos ~130 km de lado): lo bastante
 * amplio para cubrir toda la zona de reparto (Frontera y alrededores) y lo
 * bastante chico para matar los homónimos de otras ciudades — la queja
 * firmada del dueño: "es un dolor de cabeza estar buscando y buscando".
 * Tunable en UN solo lugar.
 */
export const SPAN_RECTANGULO_LOCAL_GRADOS = 0.6;

/** Rectángulo de búsqueda local (los 4 lados del boundary.rect de Pelias). */
export interface RectanguloLocal {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

/**
 * Construye el rectángulo de búsqueda de Pelias alrededor de la base del
 * dueño (puro). Los 4 valores son los que Pelias espera como
 * boundary.rect.min_lon / min_lat / max_lon / max_lat. No valida el span:
 * el llamador usa la constante firmada (o un span válido en tests).
 */
export function construirRectanguloLocal(
  base: PuntoCoordenada,
  spanGrados: number,
): RectanguloLocal {
  // Redondeo a 6 decimales (~0.1 m): mata el ruido de punto flotante
  // (26.9 - 0.6 = 26.299999999999997) sin perder precisión real.
  const redondear = (valor: number) => Math.round(valor * 1_000_000) / 1_000_000;
  return {
    minLon: redondear(base.lon - spanGrados),
    minLat: redondear(base.lat - spanGrados),
    maxLon: redondear(base.lon + spanGrados),
    maxLat: redondear(base.lat + spanGrados),
  };
}

/**
 * ¿Un valor tiene forma de PuntoCoordenada válido? (guard puro del gate de
 * las actions). lat ∈ [-90, 90], lon ∈ [-180, 180], ambos finitos.
 */
export function esPuntoCoordenada(valor: unknown): valor is PuntoCoordenada {
  if (typeof valor !== "object" || valor === null) {
    return false;
  }
  const p = valor as Record<string, unknown>;
  return (
    typeof p.lon === "number" &&
    Number.isFinite(p.lon) &&
    p.lon >= -180 &&
    p.lon <= 180 &&
    typeof p.lat === "number" &&
    Number.isFinite(p.lat) &&
    p.lat >= -90 &&
    p.lat <= 90
  );
}

/**
 * Parseo defensivo de coordenadas que viajan como strings del formulario
 * (hidden inputs lon/lat). Devuelve un PuntoCoordenada o null si no cierran:
 * un NaN, un vacío o un rango inválido nunca llega al motor de ruta.
 */
export function coordenadaDesdeInput(
  lonCrudo: string,
  latCrudo: string,
): PuntoCoordenada | null {
  const lonTexto = lonCrudo.trim();
  const latTexto = latCrudo.trim();
  // Number("") es 0, no NaN: un campo vacío NO es una coordenada.
  if (lonTexto === "" || latTexto === "") {
    return null;
  }
  const punto = { lon: Number(lonTexto), lat: Number(latTexto) };
  return esPuntoCoordenada(punto) ? punto : null;
}

/**
 * ¿La fila de tarifas lleva coordenadas EXACTAS de la base del dueño?
 * (puro). Si latBase y lonBase forman un PuntoCoordenada válido, devuelve
 * ese punto: la base es DETERMINISTA y se usa directo, sin geocodificar (la
 * dirección de texto es solo el registro humano). Si falta alguno o está
 * fuera de rango, devuelve null → el llamador cae al geocodificador.
 */
export function baseEsDeterminista(
  tarifas: { latBase: number | null; lonBase: number | null },
): PuntoCoordenada | null {
  const punto = { lon: tarifas.lonBase ?? NaN, lat: tarifas.latBase ?? NaN };
  return esPuntoCoordenada(punto) ? punto : null;
}

/* ============================================================================
 * Normalización de teléfono MX (puro)
 * ==========================================================================*/

/**
 * Normaliza un teléfono MX a sus 10 dígitos locales.
 *
 * Reglas (el mundo real de un mostrador que atiende por WhatsApp):
 *   1. saca todo lo que no sea dígito;
 *   2. 12 dígitos que arrancan con "52" (lada país) → saca los 2 primeros;
 *   3. 13 dígitos que arrancan con "521" (WhatsApp-style, como publica su
 *      número el propio dueño: 5218661647442) → saca los 3 primeros;
 *   4. el resultado tiene que quedar en EXACTAMENTE 10 dígitos.
 *
 * Casos cubiertos: "866 123 4567", "866-123-4567", "+52 866 123 4567",
 * "5218661647442". Si no se puede (menos/más dígitos, solo letras, vacío)
 * LANZA con una razón clara: la base tiene un CHECK de 10 dígitos y es
 * mejor fallar acá, antes de insertar, que dejar a Postgres rechazar.
 */
export function normalizarTelefono(entrada: string): string {
  const digitos = entrada.replace(/\D/g, "");

  if (digitos.length === 12 && digitos.startsWith("52")) {
    return digitos.slice(2);
  }
  if (digitos.length === 13 && digitos.startsWith("521")) {
    return digitos.slice(3);
  }
  if (digitos.length === 10) {
    return digitos;
  }

  throw new Error(
    `El teléfono debe quedar en 10 dígitos (se encontraron ${digitos.length} en "${entrada}").`,
  );
}

/* ============================================================================
 * Costo del envío (puro)
 * ==========================================================================*/

/**
 * Costo del envío según la fórmula firmada por el dueño:
 *   costo = max(cargoBase, km × precioKm)
 * redondeado a PESOS ENTEROS con Math.round (nunca devuelve centavos).
 *
 * El cargo base es el piso "por salir a repartir": aunque el cliente quede
 * a la vuelta, se cobra al menos eso.
 */
export function calcularCostoEnvio(
  km: number,
  precioKm: number,
  cargoBase: number,
): number {
  return Math.round(Math.max(cargoBase, km * precioKm));
}

/* ============================================================================
 * Geocodificación (red, nunca revienta)
 * ==========================================================================*/

/**
 * Un candidato de geocodificación, con las señales de ambigüedad de Pelias
 * que la UI de Fase B usa para avisar ("esto matchea por localidad, no por
 * domicilio — revisá").
 */
export interface GeocodificacionCandidato {
  /** Etiqueta legible ("Calle X 119, Frontera, Coahuila, México"). */
  label: string;
  /** Cómo matcheó: "exact", "fallback", "interpolated", … */
  matchType: string;
  /** Precisión: "point" (puerta) vs "centroid" (centro de la calle/colonia). */
  accuracy: string;
  /** Capa geográfica: "address", "street", "locality", "venue", … */
  layer: string;
  lon: number;
  lat: number;
}

/** Resultado tipado de geocodificar: nunca lanza, el error va en el union. */
export type GeocodificacionResultado =
  | { ok: true; candidatos: GeocodificacionCandidato[] }
  | { ok: false; error: string };

/** Un candidato ya numerado y aplanado para el mapa del cliente (un pin). */
export interface PinMapa {
  /** Número de orden (1-based) para el globo del mapa. */
  indice: number;
  /** Etiqueta legible del candidato (tooltip/accesibilidad). */
  label: string;
  lon: number;
  lat: number;
  /** ¿Es un candidato aproximado (centroide/localidad/fallback)? */
  ambiguo: boolean;
}

/**
 * Convierte candidatos de geocodificación en pines numerados para el mapa
 * (puro). El índice es 1-based (lo que ve el dueño en el globo); la
 * ambigüedad la decide el predicado que pasa el llamador (esCandidatoAmbiguo
 * de la capa de datos). No filtra: todo candidato con coordenadas válidas
 * pasa tal cual.
 */
export function pinesDeCandidatos(
  candidatos: readonly GeocodificacionCandidato[],
  esAmbiguo: (candidato: GeocodificacionCandidato) => boolean,
): PinMapa[] {
  return candidatos.map((candidato, indice) => ({
    indice: indice + 1,
    label: candidato.label,
    lon: candidato.lon,
    lat: candidato.lat,
    ambiguo: esAmbiguo(candidato),
  }));
}

/**
 * Query de geocodificación de Pelias (puro): el string de la dirección
 * domina, y la base del dueño sesga TRES veces — focus.point (pesa el
 * barrio), boundary.country (México) y boundary.rect (mata los homónimos de
 * otras ciudades, la queja firmada del dueño). Testeable sin fetch.
 */
export function construirQueryGeocodificacion(
  direccion: string,
  base: PuntoCoordenada,
  size: number,
): string {
  const rect = construirRectanguloLocal(base, SPAN_RECTANGULO_LOCAL_GRADOS);
  const query = new URLSearchParams({
    text: direccion,
    "boundary.country": "MX",
    "focus.point": `${base.lon},${base.lat}`,
    "boundary.rect.min_lon": String(rect.minLon),
    "boundary.rect.min_lat": String(rect.minLat),
    "boundary.rect.max_lon": String(rect.maxLon),
    "boundary.rect.max_lat": String(rect.maxLat),
    size: String(size),
  });
  return query.toString();
}

/**
 * Busca una dirección MX contra Pelias (HeiGIT), enfocando cerca de la
 * base del dueño para que el barrio gane sobre homónimos de otros estados.
 *
 * Devuelve los candidatos con sus señales de ambigüedad (match_type,
 * accuracy, layer) SIN elegir por la app: la elección (y el aviso de
 * "matcheó por centroide/locality") es de la UI de Fase B. Nunca revienta:
 * sin clave, timeout, HTTP != 2xx o payload raro → { ok: false, error },
 * que el llamador muestra como "usá km manual".
 */
export async function geocodificarDireccion(
  direccion: string,
  base: PuntoCoordenada,
): Promise<GeocodificacionResultado> {
  const config = getEnviosMapConfig();
  if (config === null) {
    return {
      ok: false,
      error: "OPENROUTESERVICE_API_KEY no está configurada (modo km manual).",
    };
  }

  const endpoint = `${GEOCODING_URL}?${construirQueryGeocodificacion(direccion, base, 5)}`;

  try {
    const response = await fetch(endpoint, {
      headers: {
        // HeiGIT espera la clave CRUDA (sin el prefijo "Bearer").
        Authorization: config.apiKey,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      console.warn(
        `[envíos] geocodificación respondió HTTP ${response.status}.`,
      );
      return { ok: false, error: `HTTP ${response.status}` };
    }
    const payload: unknown = await response.json();
    const candidatos = mapearCandidatosGeocodificacion(payload);
    if (candidatos.length === 0) {
      console.warn(
        "[envíos] la geocodificación no devolvió candidatos servibles.",
      );
      return { ok: false, error: "la geocodificación no devolvió candidatos." };
    }
    return { ok: true, candidatos };
  } catch (error: unknown) {
    console.warn(
      `[envíos] geocodificación falló (${aMensaje(error)}); se ofrece km manual.`,
    );
    return { ok: false, error: aMensaje(error) };
  }
}

/**
 * Mapea la respuesta cruda de Pelias a candidatos TIPADOS (puro, testeable).
 * Una feature sin coordenadas o sin propiedades se descarta: solo interesan
 * candidatos servibles. Devuelve [] si el payload no es lo esperado.
 */
export function mapearCandidatosGeocodificacion(
  payload: unknown,
): GeocodificacionCandidato[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const raiz = payload as { features?: unknown };
  if (!Array.isArray(raiz.features)) {
    return [];
  }
  const candidatos: GeocodificacionCandidato[] = [];
  for (const feature of raiz.features) {
    if (typeof feature !== "object" || feature === null) {
      continue;
    }
    const f = feature as {
      geometry?: { coordinates?: unknown };
      properties?: Record<string, unknown>;
    };
    const coordenadas = f.geometry?.coordinates;
    if (!Array.isArray(coordenadas) || coordenadas.length < 2) {
      continue;
    }
    const [lon, lat] = coordenadas;
    if (typeof lon !== "number" || typeof lat !== "number") {
      continue;
    }
    const props = f.properties ?? {};
    candidatos.push({
      label: typeof props.label === "string" ? props.label : "",
      matchType:
        typeof props.match_type === "string" ? props.match_type : "",
      accuracy: typeof props.accuracy === "string" ? props.accuracy : "",
      layer: typeof props.layer === "string" ? props.layer : "",
      lon,
      lat,
    });
  }
  return candidatos;
}

/* ============================================================================
 * Resolución del punto base (preferencia de coordenadas + fallback geocoder)
 * ==========================================================================*/

/** Memo por proceso SOLO del fallback de geocodificación de la base (la
 *  dirección base cambia ~nunca). Las coordenadas exactas no se memoizan:
 *  son deterministas y ni tocan la red. */
let cacheBase: { direccionBase: string; punto: PuntoCoordenada } | null = null;

/**
 * Resuelve el punto base del dueño con PREFERENCIA de coordenadas exactas:
 * si la fila lleva latBase/lonBase válidos, los usa DIRECTOS (determinista,
 * sin red — la base NO se geocodifica). Solo si faltan, geocodifica la
 * dirección de texto con el foco (fallback, memoizado por dirección base).
 * Nunca revienta: sin coords y sin geocodificador devuelve null, y el
 * llamador ofrece km manual.
 */
export async function resolverPuntoBase(
  tarifas: {
    latBase: number | null;
    lonBase: number | null;
    direccionBase: string;
  },
  focoBase: PuntoCoordenada,
): Promise<PuntoCoordenada | null> {
  const determinista = baseEsDeterminista(tarifas);
  if (determinista !== null) {
    return determinista;
  }

  const { direccionBase } = tarifas;
  if (cacheBase !== null && cacheBase.direccionBase === direccionBase) {
    return cacheBase.punto;
  }

  const resultado = await geocodificarDireccion(direccionBase, focoBase);
  if (!resultado.ok || resultado.candidatos.length === 0) {
    return null;
  }
  const punto = {
    lon: resultado.candidatos[0].lon,
    lat: resultado.candidatos[0].lat,
  };
  cacheBase = { direccionBase, punto };
  return punto;
}

/* ============================================================================
 * Distancia por ruta (red, nunca revienta)
 * ==========================================================================*/

/** Resultado tipado de medir distancia: nunca lanza, el error va en el union. */
export type DistanciaResultado =
  | { ok: true; km: number; metros: number }
  | { ok: false; error: string };

/**
 * Kilómetros de ruta en auto entre dos puntos (OpenRouteService v2).
 *
 * El host es api.heigit.org — el viejo api.openrouteservice.org está
 * muerto. Nunca revienta: sin clave, timeout, HTTP != 2xx o payload raro
 * → { ok: false, error }, que el llamador muestra como "usá km manual".
 */
export async function calcularDistanciaKm(
  origen: PuntoCoordenada,
  destino: PuntoCoordenada,
): Promise<DistanciaResultado> {
  const config = getEnviosMapConfig();
  if (config === null) {
    return {
      ok: false,
      error: "OPENROUTESERVICE_API_KEY no está configurada (modo km manual).",
    };
  }

  try {
    const response = await fetch(DIRECTIONS_URL, {
      method: "POST",
      headers: {
        Authorization: config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        coordinates: [
          [origen.lon, origen.lat],
          [destino.lon, destino.lat],
        ],
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!response.ok) {
      console.warn(
        `[envíos] direcciones respondieron HTTP ${response.status}.`,
      );
      return { ok: false, error: `HTTP ${response.status}` };
    }
    const payload: unknown = await response.json();
    const distancia = extraerDistanciaMetros(payload);
    if (distancia === null) {
      console.warn("[envíos] la respuesta de direcciones no trajo una distancia.");
      return { ok: false, error: "la respuesta no trajo una distancia." };
    }
    return { ok: true, km: distancia / 1000, metros: distancia };
  } catch (error: unknown) {
    console.warn(
      `[envíos] direcciones fallaron (${aMensaje(error)}); se ofrece km manual.`,
    );
    return { ok: false, error: aMensaje(error) };
  }
}

/**
 * Extrae `routes[0].summary.distance` (metros) de la respuesta de ORS
 * (puro, testeable). Devuelve null si el payload no trae una distancia
 * numérica finita.
 */
export function extraerDistanciaMetros(payload: unknown): number | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const raiz = payload as { routes?: unknown };
  if (!Array.isArray(raiz.routes) || raiz.routes.length === 0) {
    return null;
  }
  const primera = raiz.routes[0] as { summary?: { distance?: unknown } };
  const distancia = primera?.summary?.distance;
  if (typeof distancia !== "number" || !Number.isFinite(distancia)) {
    return null;
  }
  return distancia;
}

/** Mensaje de un error desconocido, sin depender del tipo (catalog style). */
function aMensaje(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
