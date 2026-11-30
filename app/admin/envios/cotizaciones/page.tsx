import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AdminNav from "@/components/AdminNav";
import Paginacion from "@/components/Paginacion";
import { IconArrowLeft, IconLeaf, IconMapPin } from "@/components/icons";
import { ADMIN_LOGIN_PATH } from "@/lib/supabase-auth";
import { getAuthenticatedUser } from "@/lib/supabase-auth-server";
import {
  ADMIN_POR_PAGINA,
  buildPageHref,
  paginar,
  parsePageParam,
} from "@/lib/pagination";
import {
  cotizacionesHref,
  listarCotizaciones,
  mensajeErrorEnviosDesdeParams,
  mensajeOkEnviosDesdeParams,
  parseEnviosParams,
  type Cotizacion,
  type EstadoCotizacion,
  type EstadoFiltroCotizaciones,
} from "@/lib/admin-envios";
import { marcarCotizacionAction } from "../actions";

/**
 * Historial de cotizaciones (B3): más reciente primero, filtro de estado por
 * chips (los PENDIENTES son la vista de entrada — la adenda firmada) y
 * acciones de ciclo de vida con confirmación <details> CSS-only.
 *
 * La dirección es el SNAPSHOT al momento de cotizar: es el ancla de
 * verificación del reparto (no cambia si el cliente edita su dirección).
 */

export const metadata: Metadata = {
  title: "Cotizaciones",
  robots: { index: false, follow: false },
};

const OPCIONES_ESTADO: ReadonlyArray<{
  valor: EstadoFiltroCotizaciones;
  etiqueta: string;
}> = [
  { valor: "pendiente", etiqueta: "Pendientes" },
  { valor: "entregado", etiqueta: "Entregadas" },
  { valor: "cancelado", etiqueta: "Canceladas" },
  { valor: "todas", etiqueta: "Todas" },
];

const CLASE_CHIP =
  "inline-flex min-w-0 touch-manipulation items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm transition-colors";

function claseChip(activo: boolean): string {
  return activo
    ? `${CLASE_CHIP} border-green-700 bg-green-700 font-semibold text-white`
    : `${CLASE_CHIP} border-sand bg-white font-medium text-green-800 hover:border-gold-400 hover:bg-gold-50`;
}

const ETIQUETA_ESTADO: Record<EstadoCotizacion, string> = {
  pendiente: "Pendiente",
  entregado: "Entregado",
  cancelado: "Cancelado",
};

/** Peso visual diferenciado: el pendiente es lo que el dueño tiene que
 *  despachar, así que es el más saliente (sólido terracota). */
function badgeEstado(estado: EstadoCotizacion): {
  label: string;
  className: string;
} {
  switch (estado) {
    case "pendiente":
      return {
        label: ETIQUETA_ESTADO.pendiente,
        className:
          "rounded-full bg-terracotta-600 px-2 py-0.5 text-xs font-semibold text-white",
      };
    case "entregado":
      return {
        label: ETIQUETA_ESTADO.entregado,
        className:
          "rounded-full border border-green-200 bg-green-50 px-2 py-0.5 text-xs font-medium text-green-700",
      };
    case "cancelado":
      return {
        label: ETIQUETA_ESTADO.cancelado,
        className:
          "rounded-full border border-sand bg-cream-dark px-2 py-0.5 text-xs font-medium text-green-800/60",
      };
  }
}

function formatoFecha(iso: string): string {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) {
    return iso;
  }
  return fecha.toLocaleString("es-MX", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

const CLASE_SUMMARY =
  "inline-flex cursor-pointer list-none items-center rounded-full border px-4 py-2.5 text-sm font-semibold transition-colors [&::-webkit-details-marker]:hidden";

export default async function CotizacionesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getAuthenticatedUser();
  if (user === null) {
    redirect(ADMIN_LOGIN_PATH);
  }

  const params = await searchParams;
  const { estado } = parseEnviosParams(params);
  const mensajeError = mensajeErrorEnviosDesdeParams(params);
  const mensajeOk =
    mensajeError === null ? mensajeOkEnviosDesdeParams(params) : null;

  let cotizaciones: Cotizacion[] | null = null;
  let falloCarga = false;
  try {
    cotizaciones = await listarCotizaciones(
      estado === "todas" ? undefined : estado,
    );
  } catch (error: unknown) {
    console.warn(
      `[envíos] no se pudo listar las cotizaciones (${
        error instanceof Error ? error.message : "sin detalle"
      }).`,
    );
    falloCarga = true;
  }

  const visibles = cotizaciones ?? [];
  const { itemsPagina, totalPaginas, paginaActual } = paginar(
    visibles,
    parsePageParam(params.page),
    ADMIN_POR_PAGINA,
  );

  const textoVacio: Record<EstadoFiltroCotizaciones, string> = {
    pendiente: "No hay envíos pendientes",
    entregado: "Todavía no hay envíos entregados",
    cancelado: "No hay envíos cancelados",
    todas: "Todavía no hay cotizaciones",
  };

  return (
    <section className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <AdminNav seccion="envios" />

      <Link
        href="/admin/envios"
        className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-green-800/80 underline-offset-4 transition-colors hover:text-green-800 hover:underline"
      >
        <IconArrowLeft className="h-4 w-4" />
        Volver a envíos
      </Link>

      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-balance text-green-800 sm:text-3xl">
          Cotizaciones
        </h1>
        <p className="text-sm text-green-800/60">
          {cotizaciones === null
            ? "—"
            : `${cotizaciones.length} ${
                cotizaciones.length === 1 ? "envío" : "envíos"
              }`}
        </p>
      </div>
      <p className="mt-2 max-w-prose text-pretty text-sm leading-relaxed text-green-800/75">
        El historial del reparto. Cada fila guarda la dirección tal como se
        cotizó; marcás entregado o cancelado cuando cierra el viaje.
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

      {/* Chips de estado (Pendientes = default, la vista de entrada). */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-green-800/60">Estado</span>
        {OPCIONES_ESTADO.map((opcion) => (
          <Link
            key={opcion.valor}
            href={cotizacionesHref(opcion.valor)}
            aria-current={estado === opcion.valor ? "true" : undefined}
            className={claseChip(estado === opcion.valor)}
          >
            {opcion.etiqueta}
          </Link>
        ))}
      </div>

      {falloCarga ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-terracotta-300 bg-terracotta-50 px-4 py-4 text-pretty text-sm leading-relaxed text-terracotta-900"
        >
          <p className="font-semibold">No pudimos cargar el historial.</p>
          <p className="mt-1">
            Revisa tu conexión y{" "}
            <Link
              href="/admin/envios/cotizaciones"
              className="font-semibold underline underline-offset-4"
            >
              vuelve a intentar
            </Link>
            .
          </p>
        </div>
      ) : visibles.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-sand bg-white/50 px-6 py-12 text-center">
          <p className="font-display text-xl font-semibold text-green-800">
            {textoVacio[estado]}
          </p>
          <p className="mx-auto mt-2 max-w-md text-pretty text-sm leading-relaxed text-green-800/70">
            Cuando coticés un envío desde Envíos, aparece acá para darle
            seguimiento.
          </p>
          <Link
            href="/admin/envios"
            className="mt-5 inline-flex items-center justify-center rounded-full bg-terracotta-600 px-6 py-3 text-base font-semibold text-white shadow-md transition-colors hover:bg-terracotta-700"
          >
            Ir a cotizar
          </Link>
        </div>
      ) : (
        <>
          <ul className="mt-4 flex flex-col gap-3">
            {itemsPagina.map((cotizacion) => {
              const badge = badgeEstado(cotizacion.estado);
              return (
                <li
                  key={cotizacion.id}
                  className="rounded-xl border border-sand/80 bg-white p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={badge.className}>{badge.label}</span>
                    <span className="text-xs text-green-800/50">
                      {formatoFecha(cotizacion.createdAt)}
                    </span>
                  </div>

                  <p className="mt-2 flex items-start gap-1.5 text-sm leading-relaxed text-green-800/80">
                    <IconMapPin className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
                    {cotizacion.direccion}
                  </p>
                  <p className="mt-1 text-sm text-green-800/70">
                    {cotizacion.km} km ·{" "}
                    <span className="font-semibold text-gold-800">
                      ${cotizacion.costo} MXN
                    </span>
                  </p>
                  {cotizacion.entregadoAt !== null ? (
                    <p className="mt-1 text-xs text-green-800/55">
                      Entregado el {formatoFecha(cotizacion.entregadoAt)}
                    </p>
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {cotizacion.estado === "pendiente" ? (
                      <>
                        <details className="group">
                          <summary
                            className={`${CLASE_SUMMARY} border-green-300 bg-white text-green-800 hover:bg-green-50`}
                          >
                            Marcar entregado
                          </summary>
                          <div className="mt-2 max-w-md rounded-xl border border-green-200 bg-green-50 p-3.5">
                            <p className="text-sm leading-relaxed text-green-800">
                              ¿Marcar como entregado? Se sella con la fecha y
                              hora de ahora.
                            </p>
                            <form
                              action={marcarCotizacionAction}
                              className="mt-3"
                            >
                              <input
                                type="hidden"
                                name="id"
                                value={cotizacion.id}
                              />
                              <input
                                type="hidden"
                                name="estado"
                                value="entregado"
                              />
                              <button
                                type="submit"
                                className="inline-flex items-center justify-center rounded-full bg-green-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-green-800"
                              >
                                Marcar entregado
                              </button>
                            </form>
                          </div>
                        </details>

                        <details className="group">
                          <summary
                            className={`${CLASE_SUMMARY} border-terracotta-300 bg-white text-terracotta-800 hover:bg-terracotta-50`}
                          >
                            Cancelar
                          </summary>
                          <div className="mt-2 max-w-md rounded-xl border border-terracotta-200 bg-terracotta-50 p-3.5">
                            <p className="text-sm leading-relaxed text-terracotta-900">
                              ¿Cancelar este envío? Queda fuera de los
                              pendientes (se puede reabrir).
                            </p>
                            <form
                              action={marcarCotizacionAction}
                              className="mt-3"
                            >
                              <input
                                type="hidden"
                                name="id"
                                value={cotizacion.id}
                              />
                              <input
                                type="hidden"
                                name="estado"
                                value="cancelado"
                              />
                              <button
                                type="submit"
                                className="inline-flex items-center justify-center rounded-full bg-terracotta-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-terracotta-700"
                              >
                                Cancelar envío
                              </button>
                            </form>
                          </div>
                        </details>
                      </>
                    ) : (
                      <details className="group">
                        <summary
                          className={`${CLASE_SUMMARY} border-green-300 bg-white text-green-800 hover:bg-green-50`}
                        >
                          Reabrir
                        </summary>
                        <div className="mt-2 max-w-md rounded-xl border border-green-200 bg-green-50 p-3.5">
                          <p className="text-sm leading-relaxed text-green-800">
                            ¿Reabrir? Vuelve a la lista de pendientes (se le
                            quita el sello de entregado si lo tenía).
                          </p>
                          <form
                            action={marcarCotizacionAction}
                            className="mt-3"
                          >
                            <input
                              type="hidden"
                              name="id"
                              value={cotizacion.id}
                            />
                            <input
                              type="hidden"
                              name="estado"
                              value="pendiente"
                            />
                            <button
                              type="submit"
                              className="inline-flex items-center justify-center rounded-full bg-green-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-green-800"
                            >
                              Reabrir envío
                            </button>
                          </form>
                        </div>
                      </details>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <Paginacion
            paginaActual={paginaActual}
            totalPaginas={totalPaginas}
            buildHref={(p) => buildPageHref(cotizacionesHref(estado), p)}
            className="mt-6"
          />
        </>
      )}
    </section>
  );
}
