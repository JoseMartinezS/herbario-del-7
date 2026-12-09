import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AdminNav from "@/components/AdminNav";
import Paginacion from "@/components/Paginacion";
import { IconArrowLeft, IconLeaf, IconMapPin, IconPhone } from "@/components/icons";
import { ADMIN_LOGIN_PATH } from "@/lib/supabase-auth";
import { getAuthenticatedUser } from "@/lib/supabase-auth-server";
import {
  ADMIN_POR_PAGINA,
  buildPageHref,
  paginar,
  parsePageParam,
} from "@/lib/pagination";
import {
  clientesHref,
  filtrarClientesPorNombre,
  listarClientes,
  mensajeErrorEnviosDesdeParams,
  mensajeOkEnviosDesdeParams,
  parseEnviosParams,
  type Cliente,
} from "@/lib/admin-envios";

/**
 * Directorio de clientes del módulo de envíos (B3): lista + búsqueda por
 * nombre + paginación en memoria (12 por página, el mismo patrón del panel).
 *
 * 0 JS: la búsqueda es un <form method="get"> y la vista vive en la URL.
 * Las filas son <Link> enteros a la edición (tap generoso desde el teléfono).
 */

export const metadata: Metadata = {
  title: "Clientes",
  robots: { index: false, follow: false },
};

export default async function ClientesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getAuthenticatedUser();
  if (user === null) {
    redirect(ADMIN_LOGIN_PATH);
  }

  const params = await searchParams;
  const { q } = parseEnviosParams(params);
  const mensajeError = mensajeErrorEnviosDesdeParams(params);
  const mensajeOk =
    mensajeError === null ? mensajeOkEnviosDesdeParams(params) : null;

  let clientes: Cliente[] = [];
  let falloCarga = false;
  try {
    clientes = await listarClientes();
  } catch (error: unknown) {
    console.warn(
      `[envíos] no se pudo listar los clientes (${
        error instanceof Error ? error.message : "sin detalle"
      }).`,
    );
    falloCarga = true;
  }

  const visibles = filtrarClientesPorNombre(clientes, q);
  const { itemsPagina, totalPaginas, paginaActual } = paginar(
    visibles,
    parsePageParam(params.page),
    ADMIN_POR_PAGINA,
  );
  const hayBusqueda = q !== "";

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
          Clientes
        </h1>
        <p className="text-sm text-green-800/75">
          {falloCarga
            ? "—"
            : `${clientes.length} ${clientes.length === 1 ? "cliente" : "clientes"}`}
        </p>
      </div>
      <p className="mt-2 max-w-prose text-pretty text-sm leading-relaxed text-green-800/75">
        El directorio del reparto: buscá por nombre y editá la dirección o las
        notas. Cada cotización guarda su propia copia de la dirección.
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

      {falloCarga ? (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-terracotta-300 bg-terracotta-50 px-4 py-4 text-pretty text-sm leading-relaxed text-terracotta-900"
        >
          <p className="font-semibold">No pudimos cargar los clientes.</p>
          <p className="mt-1">
            Revisa tu conexión y{" "}
            <Link
              href="/admin/envios/clientes"
              className="font-semibold underline underline-offset-4"
            >
              vuelve a intentar
            </Link>
            .
          </p>
        </div>
      ) : clientes.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-sand bg-white/50 px-6 py-12 text-center">
          <p className="font-display text-xl font-semibold text-green-800">
            Todavía no hay clientes
          </p>
          <p className="mx-auto mt-2 max-w-md text-pretty text-sm leading-relaxed text-green-800/70">
            El primer cliente se da de alta al cotizar: buscá un teléfono
            desde Envíos y, si no está, el alta sale al paso.
          </p>
          <Link
            href="/admin/envios"
            className="mt-5 inline-flex items-center justify-center rounded-full bg-terracotta-700 px-6 py-3 text-base font-semibold text-white shadow-md transition-colors hover:bg-terracotta-800"
          >
            Ir a cotizar
          </Link>
        </div>
      ) : (
        <>
          <form
            method="get"
            action="/admin/envios/clientes"
            role="search"
            className="mt-4 flex gap-2"
          >
            <label htmlFor="cliente-q" className="sr-only">
              Buscar cliente
            </label>
            <input
              id="cliente-q"
              name="q"
              type="search"
              autoComplete="off"
              inputMode="search"
              enterKeyHint="search"
              placeholder="Buscar por nombre…"
              defaultValue={q}
              className="min-w-0 flex-1 rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/70 focus:border-green-600"
            />
            <button
              type="submit"
              className="inline-flex shrink-0 items-center justify-center rounded-full border border-green-300 bg-transparent px-5 py-2.5 text-base font-semibold text-green-800 transition-colors hover:border-green-400 hover:bg-green-50"
            >
              Buscar
            </button>
          </form>

          <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="text-sm font-medium text-green-800/70">
              {hayBusqueda
                ? `${visibles.length} de ${clientes.length} ${
                    clientes.length === 1 ? "cliente" : "clientes"
                  }`
                : ""}
            </p>
            {hayBusqueda ? (
              <Link
                href={clientesHref("")}
                className="text-sm font-semibold text-green-800 underline underline-offset-4 transition-colors hover:text-green-700"
              >
                Limpiar búsqueda
              </Link>
            ) : null}
          </div>

          {visibles.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-dashed border-sand bg-white/50 px-6 py-10 text-center">
              <p className="font-display text-xl font-semibold text-green-800">
                Ningún cliente coincide
              </p>
              <p className="mx-auto mt-2 max-w-md text-pretty text-sm leading-relaxed text-green-800/70">
                Probá con otra palabra, o limpiá la búsqueda para ver todo el
                directorio.
              </p>
            </div>
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {itemsPagina.map((cliente) => (
                <li key={cliente.id}>
                  <Link
                    href={`/admin/envios/clientes/${cliente.id}`}
                    aria-label={`Editar ${cliente.nombre}`}
                    className="flex items-start gap-3 rounded-xl border border-sand/80 bg-white p-4 transition-colors hover:border-gold-400"
                  >
                    <div className="min-w-0 flex-1">
                      <h2 className="font-display text-base font-semibold leading-snug text-green-800">
                        {cliente.nombre}
                      </h2>
                      <p
                        className="mt-1 flex items-center gap-1.5 text-sm text-green-800/70"
                        translate="no"
                      >
                        <IconPhone className="h-4 w-4 shrink-0 text-green-600" />
                        {cliente.telefono}
                      </p>
                      <p className="mt-0.5 flex items-start gap-1.5 text-sm leading-relaxed text-green-800/70">
                        <IconMapPin className="mt-0.5 h-4 w-4 shrink-0 text-green-600" />
                        {cliente.direccion}
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          <Paginacion
            paginaActual={paginaActual}
            totalPaginas={totalPaginas}
            buildHref={(p) => buildPageHref(clientesHref(q), p)}
            className="mt-6"
          />
        </>
      )}
    </section>
  );
}
