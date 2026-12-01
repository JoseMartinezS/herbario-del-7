import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AdminNav from "@/components/AdminNav";
import { IconLeaf, IconMapPin, IconPhone } from "@/components/icons";
import { ADMIN_LOGIN_PATH } from "@/lib/supabase-auth";
import { getAuthenticatedUser } from "@/lib/supabase-auth-server";
import { normalizarTelefono } from "@/lib/envios";
import {
  DIRECCION_CLIENTE_MAX,
  KM_MAX,
  NOMBRE_CLIENTE_MAX,
  NOTAS_CLIENTE_MAX,
  echoClienteDesdeParams,
  listarCotizaciones,
  mensajeErrorEnviosDesdeParams,
  mensajeOkEnviosDesdeParams,
  obtenerClientePorTelefono,
  parseCotizacionResultado,
  type Cliente,
} from "@/lib/admin-envios";
import {
  cotizarAction,
  crearClienteAction,
  guardarCotizacionAction,
} from "./actions";

/**
 * "Cotizar" — el hogar del módulo de envíos (B1).
 *
 * 0 JS, como la familia de categorías: el flujo vive en la URL (searchParams)
 * y en Server Actions con PRG. Estados:
 *   (a) sin teléfono → el formulario de búsqueda por número + el contador de
 *       pendientes (el dueño los ve de un vistazo, adenda firmada).
 *   (b) teléfono válido + cliente encontrado → ficha del cliente + formulario
 *       de cotización: dirección editable, "Cotizar" (preview por motor) y
 *       "Guardar cotización" (km a mano siempre disponible).
 *   (c) teléfono válido + sin cliente → alta inline (nombre, dirección, notas).
 *
 * El costo se RECALCULA en el server (guardarCotizacionAction): nunca se
 * confía en lo que trae el navegador.
 */

export const metadata: Metadata = {
  title: "Envíos a domicilio",
  robots: { index: false, follow: false },
};

/** Toma el primer valor de un parámetro (por si viene repetido en la URL). */
function primerParametro(
  valor: string | string[] | undefined,
): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}

const CLASE_INPUT =
  "w-full rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/40 focus:border-green-600";

const CLASE_BOTON_PRIMARIO =
  "inline-flex w-full items-center justify-center rounded-full bg-terracotta-600 px-6 py-3 text-base font-semibold text-white shadow-md transition-colors hover:bg-terracotta-700 sm:w-auto";

const CLASE_BOTON_SECUNDARIO =
  "inline-flex w-full items-center justify-center rounded-full border border-green-300 bg-transparent px-6 py-3 text-base font-semibold text-green-800 transition-colors hover:border-green-400 hover:bg-green-50 sm:w-auto";

export default async function EnviosPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Defensivo (el proxy ya exige sesión para /admin/*).
  const user = await getAuthenticatedUser();
  if (user === null) {
    redirect(ADMIN_LOGIN_PATH);
  }

  const params = await searchParams;
  const mensajeError = mensajeErrorEnviosDesdeParams(params);
  const mensajeOk =
    mensajeError === null ? mensajeOkEnviosDesdeParams(params) : null;
  const eco = echoClienteDesdeParams(params);
  const huboError = mensajeError !== null;

  // Teléfono de la búsqueda: se normaliza acá (mismo gate de Fase A) para
  // mostrar feedback del valor normalizado y un error claro si no cierra.
  const telCrudo = primerParametro(params.tel);
  let telefono: string | null = null;
  let errorTelefono: string | null = null;
  if (telCrudo !== undefined && telCrudo.trim() !== "") {
    try {
      telefono = normalizarTelefono(telCrudo);
    } catch (error) {
      errorTelefono =
        error instanceof Error ? error.message : "Teléfono inválido.";
    }
  }

  // Contador de pendientes (best-effort: si la base no responde, se oculta).
  let pendientes: number | null = null;
  try {
    pendientes = (await listarCotizaciones("pendiente")).length;
  } catch (error: unknown) {
    console.warn(
      `[envíos] no se pudo contar los pendientes (${
        error instanceof Error ? error.message : "sin detalle"
      }).`,
    );
  }

  // Cliente por teléfono (fresh read, sin TTL).
  let cliente: Cliente | null = null;
  let falloCliente = false;
  if (telefono !== null) {
    try {
      cliente = await obtenerClientePorTelefono(telefono);
    } catch (error: unknown) {
      console.warn(
        `[envíos] no se pudo buscar el cliente ${telefono} (${
          error instanceof Error ? error.message : "sin detalle"
        }).`,
      );
      falloCliente = true;
    }
  }

  // Resultado de "Cotizar" (km/costo + aviso de ambigüedad + camino manual).
  const resultado = parseCotizacionResultado(params);
  const direccionEco = (primerParametro(params.direccion) ?? "").slice(
    0,
    DIRECCION_CLIENTE_MAX,
  );
  const direccionVista =
    cliente !== null
      ? direccionEco !== ""
        ? direccionEco
        : cliente.direccion
      : "";

  return (
    <section className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <AdminNav seccion="envios" />

      <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-balance text-green-800 sm:text-3xl">
          Envíos a domicilio
        </h1>
        {pendientes !== null ? (
          <Link
            href="/admin/envios/cotizaciones"
            className="inline-flex items-center gap-1.5 rounded-full border border-terracotta-300 bg-terracotta-50 px-3.5 py-1.5 text-sm font-semibold text-terracotta-900 transition-colors hover:bg-terracotta-100"
          >
            Pendientes: {pendientes}
          </Link>
        ) : null}
      </div>
      <p className="mt-2 max-w-prose text-pretty text-sm leading-relaxed text-green-800/75">
        Cotizá el envío desde el teléfono del cliente: buscás por número y, si
        no está, lo das de alta al paso. El costo sale de los kilómetros desde
        la base y las tarifas que configuraste.
      </p>

      {mensajeError !== null ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-terracotta-300 bg-terracotta-50 px-4 py-3.5 text-pretty text-sm leading-relaxed text-terracotta-900"
        >
          <p>{mensajeError}</p>
        </div>
      ) : mensajeOk !== null ? (
        <div
          role="status"
          className="mt-4 flex items-start gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3.5 text-pretty text-sm leading-relaxed text-green-800"
        >
          <IconLeaf className="mt-0.5 h-5 w-5 shrink-0 text-green-600" />
          <p>{mensajeOk}</p>
        </div>
      ) : null}

      {telefono === null ? (
        /* --- (a) búsqueda por teléfono (con aviso si el número no cierra) --- */
        <div className="mt-5 rounded-2xl border border-sand/80 bg-white/70 p-4 sm:p-6">
          <h2 className="font-display text-lg font-semibold text-green-800">
            Buscar cliente
          </h2>
          <p className="mt-1 text-pretty text-sm leading-relaxed text-green-800/65">
            Arrancá por el teléfono (10 dígitos, sin lada). Si el número ya
            está en el directorio, cargamos su dirección al toque.
          </p>
          {errorTelefono !== null ? (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-terracotta-300 bg-terracotta-50 px-3.5 py-2.5 text-sm leading-relaxed text-terracotta-900"
            >
              {errorTelefono}
            </p>
          ) : null}
          <form
            method="get"
            action="/admin/envios"
            role="search"
            className="mt-4 flex flex-col gap-2 sm:flex-row"
          >
            <label htmlFor="envio-tel" className="sr-only">
              Teléfono del cliente
            </label>
            <input
              id="envio-tel"
              name="tel"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              enterKeyHint="search"
              placeholder="866 123 4567"
              defaultValue={errorTelefono !== null ? (telCrudo ?? "") : ""}
              className={`${CLASE_INPUT} sm:flex-1`}
            />
            <button type="submit" className={CLASE_BOTON_PRIMARIO}>
              Buscar
            </button>
          </form>
        </div>
      ) : falloCliente ? (
        /* --- búsqueda del cliente fallida (red) --- */
        <div
          role="alert"
          className="mt-5 rounded-xl border border-terracotta-300 bg-terracotta-50 px-4 py-4 text-pretty text-sm leading-relaxed text-terracotta-900"
        >
          <p className="font-semibold">No pudimos buscar el cliente.</p>
          <p className="mt-1">
            Revisa tu conexión y{" "}
            <Link
              href={`/admin/envios?tel=${telefono}`}
              className="font-semibold underline underline-offset-4"
            >
              volvé a intentar
            </Link>
            .
          </p>
        </div>
      ) : cliente !== null ? (
        /* --- (b) cliente encontrado: ficha + cotización --- */
        <>
          <div className="mt-5 rounded-xl border border-sand/80 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="font-display text-lg font-semibold leading-snug text-green-800">
                {cliente.nombre}
              </h2>
              <Link
                href={`/admin/envios/clientes/${cliente.id}`}
                className="text-sm font-semibold text-green-800 underline underline-offset-4 transition-colors hover:text-green-700"
              >
                Editar
              </Link>
            </div>
            <p className="mt-1 flex items-start gap-1.5 text-sm leading-relaxed text-green-800/75">
              <IconMapPin className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
              {cliente.direccion}
            </p>
            <p
              className="mt-0.5 flex items-center gap-1.5 text-sm text-green-800/75"
              translate="no"
            >
              <IconPhone className="h-4 w-4 shrink-0 text-green-600" />
              {cliente.telefono}
            </p>
            {cliente.notas !== "" ? (
              <p className="mt-2 text-pretty text-sm leading-relaxed text-green-800/70">
                {cliente.notas}
              </p>
            ) : null}
          </div>

          <form
            action={guardarCotizacionAction}
            className="mt-4 flex flex-col gap-4 rounded-2xl border border-sand/80 bg-white/70 p-4 sm:p-5"
          >
            <div>
              <h2 className="font-display text-lg font-semibold text-green-800">
                Cotizar envío
              </h2>
              <p className="mt-1 text-pretty text-sm leading-relaxed text-green-800/65">
                Ajustá la dirección y calculá los kilómetros — o ingresalos a
                mano si ya los sabés.
              </p>
            </div>

            <input type="hidden" name="clienteId" value={cliente.id} />
            <input type="hidden" name="telefono" value={cliente.telefono} />

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="envio-direccion"
                className="text-sm font-semibold text-green-800"
              >
                Dirección de entrega
              </label>
              <input
                id="envio-direccion"
                name="direccion"
                type="text"
                required
                maxLength={DIRECCION_CLIENTE_MAX}
                defaultValue={direccionVista}
                className={CLASE_INPUT}
              />
            </div>

            {resultado.aviso && resultado.lugar !== "" ? (
              <div
                role="note"
                className="rounded-xl border border-gold-300 bg-gold-50 px-4 py-3 text-pretty text-sm leading-relaxed text-gold-900"
              >
                <p className="font-semibold">
                  Verificá que el punto sea el correcto.
                </p>
                <p className="mt-0.5">
                  El mapa matcheó por aproximación: {resultado.lugar}
                </p>
              </div>
            ) : null}

            {resultado.manual ? (
              <div
                role="note"
                className="rounded-xl border border-sand bg-cream-dark/60 px-4 py-3 text-pretty text-sm leading-relaxed text-green-800/75"
              >
                No pudimos calcular la distancia automáticamente — ingresá los
                kilómetros.
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="envio-km"
                className="text-sm font-semibold text-green-800"
              >
                Kilómetros
              </label>
              <input
                id="envio-km"
                name="km"
                type="number"
                inputMode="decimal"
                min={0}
                max={KM_MAX}
                step="0.01"
                defaultValue={resultado.km !== null ? String(resultado.km) : ""}
                className="w-36 rounded-md border border-sand bg-white px-3.5 py-2.5 text-base tabular-nums text-green-900 transition-colors focus:border-green-600"
              />
              {resultado.costo !== null ? (
                <p className="text-sm text-green-800/75">
                  Costo estimado:{" "}
                  <span className="font-semibold text-gold-800">
                    ${resultado.costo} MXN
                  </span>
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="submit"
                formAction={cotizarAction}
                className={CLASE_BOTON_SECUNDARIO}
              >
                Cotizar (calcular km)
              </button>
              <button type="submit" className={CLASE_BOTON_PRIMARIO}>
                Guardar cotización
              </button>
            </div>
          </form>
        </>
      ) : (
        /* --- (c) sin cliente: alta inline --- */
        <div className="mt-5 rounded-2xl border-2 border-gold-600/60 p-1.5">
          <div className="rounded-xl p-4 ring-1 ring-inset ring-gold-600/40 sm:p-6">
            <h2 className="font-display text-lg font-semibold text-green-800">
              Cliente nuevo
            </h2>
            <p className="mt-1 text-pretty text-sm leading-relaxed text-green-800/65">
              No encontramos el teléfono{" "}
              <strong translate="no">{telefono}</strong>. Dalo de alta para
              poder cotizarle.
            </p>

            <form
              action={crearClienteAction}
              className="mt-4 flex flex-col gap-4"
            >
              <input type="hidden" name="telefono" value={telefono} />

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="cliente-nombre"
                  className="text-sm font-semibold text-green-800"
                >
                  Nombre
                </label>
                <input
                  id="cliente-nombre"
                  name="nombre"
                  type="text"
                  required
                  maxLength={NOMBRE_CLIENTE_MAX}
                  autoComplete="off"
                  placeholder="p. ej. María"
                  defaultValue={huboError ? eco.nombre : ""}
                  className={CLASE_INPUT}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="cliente-direccion"
                  className="text-sm font-semibold text-green-800"
                >
                  Dirección
                </label>
                <input
                  id="cliente-direccion"
                  name="direccion"
                  type="text"
                  required
                  maxLength={DIRECCION_CLIENTE_MAX}
                  autoComplete="off"
                  placeholder="Calle y número, colonia"
                  defaultValue={huboError ? eco.direccion : ""}
                  className={CLASE_INPUT}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="cliente-notas"
                  className="text-sm font-semibold text-green-800"
                >
                  Notas (opcional)
                </label>
                <textarea
                  id="cliente-notas"
                  name="notas"
                  rows={2}
                  maxLength={NOTAS_CLIENTE_MAX}
                  placeholder="Referencias del barrio para el repartidor."
                  defaultValue={huboError ? eco.notas : ""}
                  className="w-full resize-y rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/40 focus:border-green-600"
                />
              </div>

              <div>
                <button type="submit" className={CLASE_BOTON_PRIMARIO}>
                  Guardar cliente
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
