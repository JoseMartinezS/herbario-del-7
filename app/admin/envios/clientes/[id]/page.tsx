import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AdminNav from "@/components/AdminNav";
import { IconArrowLeft } from "@/components/icons";
import { ADMIN_LOGIN_PATH } from "@/lib/supabase-auth";
import { getAuthenticatedUser } from "@/lib/supabase-auth-server";
import {
  DIRECCION_CLIENTE_MAX,
  NOMBRE_CLIENTE_MAX,
  NOTAS_CLIENTE_MAX,
  echoClienteDesdeParams,
  esUuid,
  listarClientes,
  mensajeErrorEnviosDesdeParams,
  type Cliente,
} from "@/lib/admin-envios";
import { actualizarClienteAction } from "../../actions";

/**
 * Editar un cliente (B3): carga la fila por id desde la lista y renderiza
 * el formulario PRG. Sin fila (id que no es UUID o cliente borrado desde el
 * dashboard) se muestra un aviso DENTRO del panel con vuelta a la lista — no
 * la 404 pública (mismo criterio que productos/categorías).
 */

export const metadata: Metadata = {
  title: "Editar cliente",
  robots: { index: false, follow: false },
};

export default async function EditarClientePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getAuthenticatedUser();
  if (user === null) {
    redirect(ADMIN_LOGIN_PATH);
  }

  const { id } = await params;
  const search = await searchParams;
  const mensajeError = mensajeErrorEnviosDesdeParams(search);
  const eco = echoClienteDesdeParams(search);
  const huboError = mensajeError !== null;

  let cliente: Cliente | undefined;
  let falloCarga = false;
  if (esUuid(id)) {
    try {
      cliente = (await listarClientes()).find((item) => item.id === id);
    } catch (error: unknown) {
      console.warn(
        `[envíos] no se pudo cargar el cliente ${id} (${
          error instanceof Error ? error.message : "sin detalle"
        }).`,
      );
      falloCarga = true;
    }
  }

  const volver = (
    <Link
      href="/admin/envios/clientes"
      className="inline-flex items-center gap-2 text-sm font-semibold text-green-800/80 underline-offset-4 transition-colors hover:text-green-800 hover:underline"
    >
      <IconArrowLeft className="h-4 w-4" />
      Volver a clientes
    </Link>
  );

  if (falloCarga || cliente === undefined) {
    return (
      <section className="mx-auto max-w-xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
        <AdminNav seccion="envios" />
        <div className="mt-5">{volver}</div>
        <div className="mt-5 rounded-2xl border-2 border-gold-600/60 p-1.5">
          <div className="rounded-xl p-6 ring-1 ring-inset ring-gold-600/40 sm:p-8">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-balance text-green-800">
              {falloCarga ? "No pudimos cargar el cliente" : "Ese cliente no existe"}
            </h1>
            <p className="mt-3 max-w-prose text-pretty text-sm leading-relaxed text-green-800/75">
              {falloCarga
                ? "Revisa tu conexión y vuelve a intentar desde la lista."
                : "Puede que lo hayan borrado desde el dashboard de Supabase. Vuelve a la lista y recarga: lo que exista ahí es lo vigente."}
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
      <AdminNav seccion="envios" />
      <div className="mt-5">{volver}</div>

      <div className="mt-5 rounded-2xl border-2 border-gold-600/60 p-1.5">
        <div className="rounded-xl p-5 ring-1 ring-inset ring-gold-600/40 sm:p-7">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-balance text-green-800 sm:text-3xl">
            Editar cliente
          </h1>
          <p className="mt-2 text-pretty text-sm leading-relaxed text-green-800/75">
            Los cambios aplican ya: la próxima búsqueda por teléfono usa estos
            datos. Las cotizaciones guardadas no se tocan (conservan la
            dirección con la que se cotizaron).
          </p>

          {mensajeError !== null ? (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-terracotta-300 bg-terracotta-50 px-4 py-3.5 text-pretty text-sm leading-relaxed text-terracotta-900"
            >
              <p>{mensajeError}</p>
            </div>
          ) : null}

          <form
            action={actualizarClienteAction}
            className="mt-6 flex flex-col gap-6"
          >
            <input type="hidden" name="id" value={cliente.id} />

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="cliente-telefono"
                className="text-sm font-semibold text-green-800"
              >
                Teléfono
              </label>
              <input
                id="cliente-telefono"
                name="telefono"
                type="tel"
                required
                maxLength={24}
                autoComplete="off"
                inputMode="tel"
                placeholder="866 123 4567"
                defaultValue={huboError ? eco.telefono : cliente.telefono}
                className="w-full rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/70 focus:border-green-600"
              />
              <p className="text-xs leading-relaxed text-green-800/65">
                Queda en 10 dígitos (sin lada). Si cambiás el número, la
                búsqueda del mostrador lo encuentra con el nuevo.
              </p>
            </div>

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
                defaultValue={huboError ? eco.nombre : cliente.nombre}
                className="w-full rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/70 focus:border-green-600"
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
                defaultValue={huboError ? eco.direccion : cliente.direccion}
                className="w-full rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/70 focus:border-green-600"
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
                defaultValue={huboError ? eco.notas : cliente.notas}
                className="w-full resize-y rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/70 focus:border-green-600"
              />
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center rounded-full bg-terracotta-700 px-6 py-3.5 text-base font-semibold text-white shadow-md transition-colors hover:bg-terracotta-800 sm:w-auto"
              >
                Guardar cambios
              </button>
              <Link
                href="/admin/envios/clientes"
                className="inline-flex w-full items-center justify-center rounded-full border border-green-300 bg-transparent px-6 py-3 text-base font-semibold text-green-800 transition-colors hover:border-green-400 hover:bg-green-50 sm:w-auto"
              >
                Cancelar
              </Link>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
