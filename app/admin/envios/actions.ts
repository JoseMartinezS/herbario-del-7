"use server";

import { redirect } from "next/navigation";
import { ADMIN_LOGIN_PATH, getSupabaseAuthConfig } from "@/lib/supabase-auth";
import { getAuthenticatedUser } from "@/lib/supabase-auth-server";
import {
  calcularCostoEnvio,
  calcularDistanciaKm,
  coordenadaDesdeInput,
  esPuntoCoordenada,
  geocodificarDireccion,
  pinesDeCandidatos,
  type PinMapa,
  type PuntoCoordenada,
} from "@/lib/envios";
import {
  DIRECCION_CLIENTE_MAX,
  NOMBRE_CLIENTE_MAX,
  NOTAS_CLIENTE_MAX,
  actualizarCliente,
  actualizarTarifas,
  clienteCreateSchema,
  clienteUpdateSchema,
  cotizacionSaveSchema,
  cotizarPreviewSchema,
  crearCliente,
  crearCotizacion,
  esCandidatoAmbiguo,
  esEstadoCotizacion,
  esUuid,
  marcarCotizacion,
  obtenerTarifas,
  tarifasUpdateSchema,
  traducirErrorEnvio,
  ErrorDatosEnvios,
  type TarifasEnvio,
} from "@/lib/admin-envios";

/**
 * Server Actions del módulo de ENVÍOS (Fase B), espejo de
 * app/admin/categorias/actions.ts:
 *
 * - Formularios HTML planos (0 JS): las actions reciben FormData y el
 *   feedback viaja por PRG — POST → redirect con clave en la URL, la página
 *   traduce la clave a banner y re-llena lo tipeado (echo-back). La acción
 *   JAMÁS renderiza ella misma.
 * - La sesión se verifica ADENTRO de cada action (una action es un endpoint
 *   más; el proxy ya frenó el 99%).
 * - zod valida en el servidor (nunca se confía en el cliente).
 * - El redirect de ÉXITO va FUERA del try/catch (redirect() lanza una señal
 *   interna de Next que no debe tragarse un catch).
 *
 * "Cotizar" (cotizarAction) es un PREVIEW sin escritura: geocodifica la base
 * (con un memo por proceso, cambia ~nunca) y el domicilio (SIEMPRE fresco),
 * mide los km y calcula el costo — y redirige con el resultado en la URL. Si
 * el motor no puede (sin clave o fallo de red) redirige con `manual=1` para
 * que el dueño ingrese los km a mano: NUNCA un callejón sin salida.
 *
 * El COSTO jamás se acepta del cliente: guardarCotizacionAction lo recalcula
 * con las tarifas vigentes (calcularCostoEnvio) desde el km que viajó.
 */

const RUTA_ENVIOS = "/admin/envios";
const RUTA_CLIENTES = "/admin/envios/clientes";
const RUTA_TARIFAS = "/admin/envios/tarifas";
const RUTA_COTIZACIONES = "/admin/envios/cotizaciones";

/** Foco aproximado de Frontera, Coahuila (sesga la geocodificación de la
 *  base del dueño; el string de la dirección domina, esto solo desempata
 *  homónimos de otros estados). */
const PUNTO_FOCO_BASE: PuntoCoordenada = { lon: -101.4521, lat: 26.9267 };

/** Memo por proceso SOLO de la geocodificación de la base (la dirección base
 *  cambia ~nunca). El domicilio del cliente se geocodifica SIEMPRE fresco. */
let cacheBase: { direccionBase: string; punto: PuntoCoordenada } | null = null;

async function obtenerPuntoBase(
  direccionBase: string,
): Promise<PuntoCoordenada | null> {
  if (cacheBase !== null && cacheBase.direccionBase === direccionBase) {
    return cacheBase.punto;
  }
  const resultado = await geocodificarDireccion(direccionBase, PUNTO_FOCO_BASE);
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

/**
 * Arma la URL de resultado con SOLO los parámetros con valor (los éxitos
 * llevan ?ok=…, los fallos ?error=… + el echo-back de lo tipeado).
 */
function urlConResultado(
  base: string,
  params: Record<string, string | number | null>,
): string {
  const search = new URLSearchParams();
  for (const [clave, valor] of Object.entries(params)) {
    if (valor !== null && valor !== "") {
      search.set(clave, String(valor));
    }
  }
  const query = search.toString();
  return query === "" ? base : `${base}?${query}`;
}

/**
 * Traduce un error de la capa de datos al código de banner (?error=). Las
 * acciones de escritura de Fase A lanzan ErrorDatosEnvios con `codigo`; el
 * traductor de Fase A lee `code`, así que acá se hace el puente.
 */
function traducirErrorEnvioAction(error: unknown): string {
  const codigo = error instanceof ErrorDatosEnvios ? error.codigo : null;
  return traducirErrorEnvio({ code: codigo });
}

/** Número desde un input, o NaN si está vacío (un campo vacío NO es 0). */
function numeroDesdeInput(raw: string): number {
  const valor = raw.trim();
  return valor === "" ? NaN : Number(valor);
}

/** Echo del teléfono para la URL: defensivo contra una URL gigante. */
function echoTelefono(raw: string): string {
  return raw.slice(0, 24);
}

/* ============================================================================
 * CRUD de clientes
 * ==========================================================================*/

/** Alta de un cliente desde el paso "no lo encontramos" de Cotizar. En éxito
 *  vuelve a Cotizar con el teléfono cargado (estado b) y el ok del alta. */
export async function crearClienteAction(formData: FormData): Promise<void> {
  if ((await getAuthenticatedUser()) === null) {
    redirect(ADMIN_LOGIN_PATH);
  }
  if (getSupabaseAuthConfig() === null) {
    redirect(urlConResultado(RUTA_ENVIOS, { error: "sin-config" }));
  }

  const telefonoCrudo = String(formData.get("telefono") ?? "");
  const nombreCrudo = String(formData.get("nombre") ?? "");
  const direccionCruda = String(formData.get("direccion") ?? "");
  const notasCrudas = String(formData.get("notas") ?? "");

  const campos = clienteCreateSchema.safeParse({
    telefono: telefonoCrudo,
    nombre: nombreCrudo,
    direccion: direccionCruda,
    notas: notasCrudas,
  });
  if (!campos.success) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "datos-invalidos",
        tel: echoTelefono(telefonoCrudo),
        nombre: nombreCrudo.slice(0, NOMBRE_CLIENTE_MAX),
        direccion: direccionCruda.slice(0, DIRECCION_CLIENTE_MAX),
        notas: notasCrudas.slice(0, NOTAS_CLIENTE_MAX),
      }),
    );
  }

  let fallo: string | null = null;
  try {
    await crearCliente(campos.data);
  } catch (error) {
    fallo = traducirErrorEnvioAction(error);
  }

  if (fallo !== null) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: fallo,
        tel: echoTelefono(campos.data.telefono),
        nombre: campos.data.nombre,
        direccion: campos.data.direccion,
        notas: campos.data.notas,
      }),
    );
  }

  redirect(
    urlConResultado(RUTA_ENVIOS, {
      tel: echoTelefono(campos.data.telefono),
      ok: "cliente-creado",
    }),
  );
}

/** Guarda los cambios de un cliente existente (desde su página de edición). */
export async function actualizarClienteAction(
  formData: FormData,
): Promise<void> {
  if ((await getAuthenticatedUser()) === null) {
    redirect(ADMIN_LOGIN_PATH);
  }
  if (getSupabaseAuthConfig() === null) {
    redirect(urlConResultado(RUTA_CLIENTES, { error: "sin-config" }));
  }

  const id = String(formData.get("id") ?? "");
  if (!esUuid(id)) {
    redirect(urlConResultado(RUTA_CLIENTES, { error: "no-existe" }));
  }

  const telefonoCrudo = String(formData.get("telefono") ?? "");
  const nombreCrudo = String(formData.get("nombre") ?? "");
  const direccionCruda = String(formData.get("direccion") ?? "");
  const notasCrudas = String(formData.get("notas") ?? "");

  const campos = clienteUpdateSchema.safeParse({
    telefono: telefonoCrudo,
    nombre: nombreCrudo,
    direccion: direccionCruda,
    notas: notasCrudas,
  });
  if (!campos.success) {
    redirect(
      urlConResultado(`/admin/envios/clientes/${id}`, {
        error: "datos-invalidos",
        telefono: echoTelefono(telefonoCrudo),
        nombre: nombreCrudo.slice(0, NOMBRE_CLIENTE_MAX),
        direccion: direccionCruda.slice(0, DIRECCION_CLIENTE_MAX),
        notas: notasCrudas.slice(0, NOTAS_CLIENTE_MAX),
      }),
    );
  }

  let fallo: string | null = null;
  try {
    await actualizarCliente(id, campos.data);
  } catch (error) {
    fallo = traducirErrorEnvioAction(error);
  }

  if (fallo !== null) {
    redirect(
      urlConResultado(`/admin/envios/clientes/${id}`, {
        error: fallo,
        telefono: campos.data.telefono,
        nombre: campos.data.nombre,
        direccion: campos.data.direccion,
        notas: campos.data.notas,
      }),
    );
  }

  redirect(urlConResultado(RUTA_CLIENTES, { ok: "cliente-actualizado" }));
}

/* ============================================================================
 * Cotizar: geocodificar + medir + calcular (PREVIEW, sin escritura)
 * ==========================================================================*/

export async function cotizarAction(formData: FormData): Promise<void> {
  if ((await getAuthenticatedUser()) === null) {
    redirect(ADMIN_LOGIN_PATH);
  }
  if (getSupabaseAuthConfig() === null) {
    redirect(urlConResultado(RUTA_ENVIOS, { error: "sin-config" }));
  }

  const telefono = String(formData.get("telefono") ?? "");
  const direccionCruda = String(formData.get("direccion") ?? "");
  const clienteId = String(formData.get("clienteId") ?? "");

  const campos = cotizarPreviewSchema.safeParse({
    clienteId,
    direccion: direccionCruda,
  });
  if (!campos.success) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "datos-invalidos",
        tel: echoTelefono(telefono),
        direccion: direccionCruda.slice(0, DIRECCION_CLIENTE_MAX),
      }),
    );
  }

  // Las tarifas dan la dirección base (origen) y la fórmula del costo. Sin
  // semilla no hay nada que medir: aviso claro, jamás un dead-end.
  let tarifas: TarifasEnvio | null = null;
  try {
    tarifas = await obtenerTarifas();
  } catch {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "red",
        tel: echoTelefono(telefono),
        direccion: campos.data.direccion,
      }),
    );
  }
  if (tarifas === null) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "sin-tarifas",
        tel: echoTelefono(telefono),
        direccion: campos.data.direccion,
      }),
    );
  }

  // Motor: base (memo) → domicilio (fresco) → distancia. Ninguna de estas
  // lanza; un fallo cae al camino manual (manual=1), nunca un dead-end.
  let vista: {
    km: number;
    costo: number;
    ambiguo: boolean;
    lugar: string;
  } | null = null;
  try {
    const base = await obtenerPuntoBase(tarifas.direccionBase);
    if (base !== null) {
      const geo = await geocodificarDireccion(campos.data.direccion, base);
      if (geo.ok && geo.candidatos.length > 0) {
        const candidato = geo.candidatos[0];
        const dist = await calcularDistanciaKm(base, {
          lon: candidato.lon,
          lat: candidato.lat,
        });
        if (dist.ok) {
          const km = Math.round(dist.km * 100) / 100;
          vista = {
            km,
            costo: calcularCostoEnvio(
              km,
              tarifas.precioKm,
              tarifas.cargoBase,
            ),
            ambiguo: esCandidatoAmbiguo(candidato),
            lugar: candidato.label,
          };
        }
      }
    }
  } catch {
    vista = null;
  }

  if (vista === null) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        tel: echoTelefono(telefono),
        direccion: campos.data.direccion,
        manual: "1",
      }),
    );
  }

  redirect(
    urlConResultado(RUTA_ENVIOS, {
      tel: echoTelefono(telefono),
      direccion: campos.data.direccion,
      km: String(vista.km),
      costo: String(vista.costo),
      ...(vista.ambiguo ? { aviso: "1", lugar: vista.lugar.slice(0, 200) } : {}),
    }),
  );
}

/* ============================================================================
 * Mapa de cotización (Fase C): buscar + cotizar con coordenadas.
 *
 * A diferencia del PRG de Fase B, estos dos pasos usan el patrón
 * client-action-returns-value (como AdminProductForm): devuelven un
 * resultado TIPADO en vez de redirigir, porque el flujo del mapa es
 * interactivo (geocodificar → ver pines → arrastrar → recalcular). El SAVE
 * sigue siendo PRG con banners (guardarCotizacionAction).
 *
 * Regla firme que NO cambia: la clave de OpenRouteService jamás llega al
 * cliente. Estas actions corren en el server y devuelven SOLO coordenadas
 * (base + pines) y números (km/costo). El navegador no habla con el mapa.
 * ==========================================================================*/

/** Mensajes inline del flujo de mapa (el SAVE usa los banners PRG de siempre). */
const MENSAJE_MAPA_NO_SESION =
  "Tu sesión expiró. Vuelve a entrar e inténtalo de nuevo.";
const MENSAJE_MAPA_SIN_CONFIG =
  "El acceso al panel no está configurado en este entorno. Revisa las variables de Supabase.";
const MENSAJE_MAPA_SIN_TARIFAS =
  "No hay tarifas de envío configuradas todavía. Corré la migración 3 en Supabase.";
const MENSAJE_MAPA_RED =
  "No pudimos conectar con la base. Revisá tu conexión e inténtalo de nuevo.";
const MENSAJE_MAPA_DATOS =
  "Algún dato no pasa la validación. Revisá los campos e intentá de nuevo.";
const MENSAJE_MAPA_MANUAL =
  "No pudimos calcular la distancia automáticamente — marcá el punto en el mapa o ingresá los kilómetros a mano.";

/** Resultado de "Buscar en el mapa": base + pines numerados (o camino manual). */
export type BuscarMapaResultado =
  | {
      ok: true;
      /** Punto de la base del dueño (origen), para centrar el mapa. */
      base: PuntoCoordenada;
      /** Candidatos de la geocodificación, ya numerados para los globos. */
      pines: PinMapa[];
      /** true = sin clave / geocodificación falló: el dueño coloca el pin a mano. */
      manual: boolean;
    }
  | { ok: false; error: string };

/** Resultado de "Cotizar" con coordenadas finales (km + costo del preview). */
export type CotizarMapaResultado =
  | { ok: true; km: number; costo: number }
  | { ok: false; error: string; manual: boolean };

/**
 * Geocodifica la dirección tipeada y devuelve la base + los candidatos para
 * que el mapa los pinte. El mapa se renderiza SIEMPRE: sin clave o sin
 * candidatos devuelve { ok: true, manual: true } con la base de respaldo
 * (Frontera), y el dueño coloca el pin a mano — jamás un callejón sin salida.
 */
export async function buscarMapaAction(
  input: { direccion: string },
): Promise<BuscarMapaResultado> {
  if ((await getAuthenticatedUser()) === null) {
    return { ok: false, error: MENSAJE_MAPA_NO_SESION };
  }
  if (getSupabaseAuthConfig() === null) {
    return { ok: false, error: MENSAJE_MAPA_SIN_CONFIG };
  }

  const direccion = input.direccion.trim();
  if (direccion === "" || direccion.length > DIRECCION_CLIENTE_MAX) {
    return { ok: false, error: MENSAJE_MAPA_DATOS };
  }

  let tarifas: TarifasEnvio | null = null;
  try {
    tarifas = await obtenerTarifas();
  } catch {
    return { ok: false, error: MENSAJE_MAPA_RED };
  }
  if (tarifas === null) {
    return { ok: false, error: MENSAJE_MAPA_SIN_TARIFAS };
  }

  // Base para el mapa: la geocodificada, con respaldo al foco de Frontera si
  // no hay clave o la dirección base no geocodifica. El mapa no depende de la
  // clave para centrarse (los km a mano siguen disponibles).
  const base =
    (await obtenerPuntoBase(tarifas.direccionBase)) ?? PUNTO_FOCO_BASE;

  const geo = await geocodificarDireccion(direccion, base);
  if (!geo.ok) {
    return { ok: true, base, pines: [], manual: true };
  }
  const pines = pinesDeCandidatos(geo.candidatos, esCandidatoAmbiguo);
  return { ok: true, base, pines, manual: pines.length === 0 };
}

/**
 * Mide la ruta base → coordenadas finales del pin y devuelve el preview
 * km + costo. El costo se calcula ACÁ con las tarifas vigentes (nunca se
 * confía en el cliente). Sin clave / sin ruta → { ok: false, manual: true }
 * para que el dueño ingrese los km a mano.
 */
export async function cotizarMapaAction(input: {
  clienteId: string;
  direccion: string;
  lon: number;
  lat: number;
}): Promise<CotizarMapaResultado> {
  if ((await getAuthenticatedUser()) === null) {
    return { ok: false, error: MENSAJE_MAPA_NO_SESION, manual: false };
  }
  if (getSupabaseAuthConfig() === null) {
    return { ok: false, error: MENSAJE_MAPA_SIN_CONFIG, manual: false };
  }

  if (!esUuid(input.clienteId)) {
    return { ok: false, error: MENSAJE_MAPA_DATOS, manual: false };
  }
  const direccion = input.direccion.trim();
  if (direccion === "" || direccion.length > DIRECCION_CLIENTE_MAX) {
    return { ok: false, error: MENSAJE_MAPA_DATOS, manual: false };
  }
  const destino = { lon: input.lon, lat: input.lat };
  if (!esPuntoCoordenada(destino)) {
    return { ok: false, error: MENSAJE_MAPA_DATOS, manual: false };
  }

  let tarifas: TarifasEnvio | null = null;
  try {
    tarifas = await obtenerTarifas();
  } catch {
    return { ok: false, error: MENSAJE_MAPA_RED, manual: false };
  }
  if (tarifas === null) {
    return { ok: false, error: MENSAJE_MAPA_SIN_TARIFAS, manual: false };
  }

  const base = await obtenerPuntoBase(tarifas.direccionBase);
  if (base === null) {
    return { ok: false, error: MENSAJE_MAPA_MANUAL, manual: true };
  }

  const dist = await calcularDistanciaKm(base, destino);
  if (!dist.ok) {
    return { ok: false, error: MENSAJE_MAPA_MANUAL, manual: true };
  }
  const km = Math.round(dist.km * 100) / 100;
  return {
    ok: true,
    km,
    costo: calcularCostoEnvio(km, tarifas.precioKm, tarifas.cargoBase),
  };
}

/** Guarda la cotización (nace pendiente). El costo se RECALCULA acá con las
 *  tarifas vigentes: el cliente solo aporta km + dirección + cliente. */
export async function guardarCotizacionAction(
  formData: FormData,
): Promise<void> {
  if ((await getAuthenticatedUser()) === null) {
    redirect(ADMIN_LOGIN_PATH);
  }
  if (getSupabaseAuthConfig() === null) {
    redirect(urlConResultado(RUTA_ENVIOS, { error: "sin-config" }));
  }

  const clienteId = String(formData.get("clienteId") ?? "");
  const telefono = String(formData.get("telefono") ?? "");
  const direccionCruda = String(formData.get("direccion") ?? "");
  const kmCrudo = String(formData.get("km") ?? "");

  // Coordenadas finales del pin (opcionales). Si vienen válidas, el km se
  // RECALCULA por ruta en el server — el costo jamás se confía al cliente.
  const destino = coordenadaDesdeInput(
    String(formData.get("lon") ?? ""),
    String(formData.get("lat") ?? ""),
  );

  // Gate de cliente + dirección (el km se resuelve después: depende de si
  // hay coordenadas). Misma forma de validación que cotizacionSaveSchema.
  if (!esUuid(clienteId)) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "datos-invalidos",
        tel: echoTelefono(telefono),
        direccion: direccionCruda.slice(0, DIRECCION_CLIENTE_MAX),
      }),
    );
  }
  const direccion = direccionCruda.trim();
  if (direccion === "" || direccion.length > DIRECCION_CLIENTE_MAX) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "datos-invalidos",
        tel: echoTelefono(telefono),
        direccion: direccionCruda.slice(0, DIRECCION_CLIENTE_MAX),
      }),
    );
  }

  let tarifas: TarifasEnvio | null = null;
  try {
    tarifas = await obtenerTarifas();
  } catch {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "red",
        tel: echoTelefono(telefono),
        direccion,
      }),
    );
  }
  if (tarifas === null) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "sin-tarifas",
        tel: echoTelefono(telefono),
        direccion,
      }),
    );
  }

  // km final: coordenadas (ruta server) si vienen; si no, el km tipeado. Si
  // la ruta falla con coordenadas presentes, se cae al km tipeado (manual),
  // igual que el flujo sin mapa — jamás un callejón sin salida.
  let km: number;
  if (destino !== null) {
    const base = await obtenerPuntoBase(tarifas.direccionBase);
    if (base === null) {
      km = numeroDesdeInput(kmCrudo);
    } else {
      const dist = await calcularDistanciaKm(base, destino);
      km = dist.ok
        ? Math.round(dist.km * 100) / 100
        : numeroDesdeInput(kmCrudo);
    }
  } else {
    km = numeroDesdeInput(kmCrudo);
  }

  // Gate final con el schema completo (cliente + dirección + km ya resuelto).
  const campos = cotizacionSaveSchema.safeParse({ clienteId, direccion, km });
  if (!campos.success) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: "datos-invalidos",
        tel: echoTelefono(telefono),
        direccion,
        km: kmCrudo.slice(0, 16),
      }),
    );
  }

  // km redondeado a 2 decimales (la columna es numeric(8,2)) y costo con la
  // fórmula firmada sobre las tarifas vigentes.
  const kmRedondeado = Math.round(campos.data.km * 100) / 100;
  const costo = calcularCostoEnvio(
    kmRedondeado,
    tarifas.precioKm,
    tarifas.cargoBase,
  );

  let fallo: string | null = null;
  try {
    await crearCotizacion({
      clienteId: campos.data.clienteId,
      direccion: campos.data.direccion,
      km: kmRedondeado,
      costo,
    });
  } catch (error) {
    fallo = traducirErrorEnvioAction(error);
  }

  if (fallo !== null) {
    redirect(
      urlConResultado(RUTA_ENVIOS, {
        error: fallo,
        tel: echoTelefono(telefono),
        direccion: campos.data.direccion,
        km: String(campos.data.km),
      }),
    );
  }

  redirect(
    urlConResultado(RUTA_ENVIOS, {
      tel: echoTelefono(telefono),
      ok: "cotizacion-creada",
    }),
  );
}

/* ============================================================================
 * Ciclo de vida de la cotización (entregar / cancelar / reabrir)
 * ==========================================================================*/

/** Transición de estado desde el historial. "Reabrir" viaja como estado
 *  "pendiente"; "Cancelar" como "cancelado"; "Entregar" como "entregado". */
export async function marcarCotizacionAction(
  formData: FormData,
): Promise<void> {
  if ((await getAuthenticatedUser()) === null) {
    redirect(ADMIN_LOGIN_PATH);
  }
  if (getSupabaseAuthConfig() === null) {
    redirect(urlConResultado(RUTA_COTIZACIONES, { error: "sin-config" }));
  }

  const id = String(formData.get("id") ?? "");
  const estado = String(formData.get("estado") ?? "");
  if (!esUuid(id)) {
    redirect(urlConResultado(RUTA_COTIZACIONES, { error: "no-existe" }));
  }
  if (!esEstadoCotizacion(estado)) {
    redirect(urlConResultado(RUTA_COTIZACIONES, { error: "datos-invalidos" }));
  }

  let fallo: string | null = null;
  try {
    await marcarCotizacion(id, estado);
  } catch (error) {
    fallo = traducirErrorEnvioAction(error);
  }

  if (fallo !== null) {
    redirect(urlConResultado(RUTA_COTIZACIONES, { error: fallo }));
  }

  redirect(urlConResultado(RUTA_COTIZACIONES, { ok: "cotizacion-marcada" }));
}

/* ============================================================================
 * Tarifas (la palanca del dueño)
 * ==========================================================================*/

export async function actualizarTarifasAction(
  formData: FormData,
): Promise<void> {
  if ((await getAuthenticatedUser()) === null) {
    redirect(ADMIN_LOGIN_PATH);
  }
  if (getSupabaseAuthConfig() === null) {
    redirect(urlConResultado(RUTA_TARIFAS, { error: "sin-config" }));
  }

  const precioKmCrudo = String(formData.get("precio_km") ?? "");
  const cargoBaseCrudo = String(formData.get("cargo_base") ?? "");
  const direccionBaseCruda = String(formData.get("direccion_base") ?? "");

  const campos = tarifasUpdateSchema.safeParse({
    precioKm: numeroDesdeInput(precioKmCrudo),
    cargoBase: numeroDesdeInput(cargoBaseCrudo),
    direccionBase: direccionBaseCruda,
  });
  if (!campos.success) {
    redirect(
      urlConResultado(RUTA_TARIFAS, {
        error: "datos-invalidos",
        precio_km: precioKmCrudo.slice(0, 16),
        cargo_base: cargoBaseCrudo.slice(0, 16),
        direccion_base: direccionBaseCruda.slice(0, 300),
      }),
    );
  }

  let fallo: string | null = null;
  try {
    await actualizarTarifas(campos.data);
  } catch (error) {
    fallo = traducirErrorEnvioAction(error);
  }

  if (fallo !== null) {
    redirect(
      urlConResultado(RUTA_TARIFAS, {
        error: fallo,
        precio_km: String(campos.data.precioKm),
        cargo_base: String(campos.data.cargoBase),
        direccion_base: campos.data.direccionBase,
      }),
    );
  }

  redirect(urlConResultado(RUTA_TARIFAS, { ok: "tarifas-guardadas" }));
}
