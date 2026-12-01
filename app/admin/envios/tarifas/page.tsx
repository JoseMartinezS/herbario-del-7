import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import AdminNav from "@/components/AdminNav";
import { IconArrowLeft, IconLeaf } from "@/components/icons";
import { ADMIN_LOGIN_PATH } from "@/lib/supabase-auth";
import { getAuthenticatedUser } from "@/lib/supabase-auth-server";
import {
  TARIFA_MAX,
  echoTarifasDesdeParams,
  mensajeErrorEnviosDesdeParams,
  mensajeOkEnviosDesdeParams,
  obtenerTarifas,
  type TarifasEnvio,
} from "@/lib/admin-envios";
import { actualizarTarifasAction } from "../actions";

/**
 * Tarifas de envío (B3): la palanca del dueño — precio por km, cargo base y
 * dirección base (origen del viaje). Una sola fila, prefilled con los valores
 * vigentes y guardado por PRG.
 *
 * Honestidad de copia (lección obs #147): las tarifas se leen FRESCAS en cada
 * request (sin TTL), así que "aplica ya" es cierto y se puede decir.
 */

export const metadata: Metadata = {
  title: "Tarifas de envío",
  robots: { index: false, follow: false },
};

export default async function TarifasPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getAuthenticatedUser();
  if (user === null) {
    redirect(ADMIN_LOGIN_PATH);
  }

  const params = await searchParams;
  const mensajeError = mensajeErrorEnviosDesdeParams(params);
  const mensajeOk =
    mensajeError === null ? mensajeOkEnviosDesdeParams(params) : null;
  const eco = echoTarifasDesdeParams(params);
  const huboError = mensajeError !== null;

  let tarifas: TarifasEnvio | null = null;
  let falloCarga = false;
  try {
    tarifas = await obtenerTarifas();
  } catch (error: unknown) {
    console.warn(
      `[envíos] no se pudo leer las tarifas (${
        error instanceof Error ? error.message : "sin detalle"
      }).`,
    );
    falloCarga = true;
  }

  return (
    <section className="mx-auto max-w-xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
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
          Tarifas de envío
        </h1>
      </div>
      <p className="mt-2 max-w-prose text-pretty text-sm leading-relaxed text-green-800/75">
        El precio por kilómetro y el cargo base fijan cuánto cobrás por
        repartir. La dirección base es de dónde salís a medir.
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
          <p className="font-semibold">No pudimos cargar las tarifas.</p>
          <p className="mt-1">
            Revisa tu conexión y{" "}
            <Link
              href="/admin/envios/tarifas"
              className="font-semibold underline underline-offset-4"
            >
              vuelve a intentar
            </Link>
            .
          </p>
        </div>
      ) : tarifas === null ? (
        <div className="mt-4 rounded-2xl border-2 border-gold-600/60 p-1.5">
          <div className="rounded-xl p-6 ring-1 ring-inset ring-gold-600/40 sm:p-8">
            <h2 className="font-display text-xl font-semibold text-green-800">
              Todavía no hay tarifas sembradas
            </h2>
            <p className="mt-3 max-w-prose text-pretty text-sm leading-relaxed text-green-800/75">
              La fila de tarifas se crea con la migración 3 (Supabase → SQL
              Editor → pegar{" "}
              <span className="font-mono" translate="no">
                supabase/migration-3-envios.sql
              </span>{" "}
              → Run). Sin ella no se puede calcular el costo del envío.
            </p>
          </div>
        </div>
      ) : (
        <form
          action={actualizarTarifasAction}
          className="mt-4 flex flex-col gap-6 rounded-2xl border border-sand/80 bg-white/70 p-4 sm:p-6"
        >
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="tarifa-precio-km"
              className="text-sm font-semibold text-green-800"
            >
              Precio por kilómetro (MXN)
            </label>
            <input
              id="tarifa-precio-km"
              name="precio_km"
              type="number"
              required
              min={0}
              max={TARIFA_MAX}
              step="0.01"
              inputMode="decimal"
              defaultValue={huboError ? eco.precioKm : String(tarifas.precioKm)}
              className="w-40 rounded-md border border-sand bg-white px-3.5 py-2.5 text-base tabular-nums text-green-900 transition-colors focus:border-green-600"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="tarifa-cargo-base"
              className="text-sm font-semibold text-green-800"
            >
              Cargo base (MXN)
            </label>
            <input
              id="tarifa-cargo-base"
              name="cargo_base"
              type="number"
              required
              min={0}
              max={TARIFA_MAX}
              step="0.01"
              inputMode="decimal"
              defaultValue={huboError ? eco.cargoBase : String(tarifas.cargoBase)}
              className="w-40 rounded-md border border-sand bg-white px-3.5 py-2.5 text-base tabular-nums text-green-900 transition-colors focus:border-green-600"
            />
            <p className="text-xs leading-relaxed text-green-800/65">
              El piso por salir a repartir, aunque el cliente quede a la
              vuelta. El costo es el mayor entre este cargo y (km × precio).
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="tarifa-direccion-base"
              className="text-sm font-semibold text-green-800"
            >
              Dirección base
            </label>
            <input
              id="tarifa-direccion-base"
              name="direccion_base"
              type="text"
              required
              autoComplete="off"
              defaultValue={
                huboError ? eco.direccionBase : tarifas.direccionBase
              }
              className="w-full rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/40 focus:border-green-600"
            />
            <p className="text-xs leading-relaxed text-green-800/65">
              El punto de partida de cada viaje: de acá se miden los
              kilómetros hasta el domicilio.
            </p>
            {tarifas.latBase !== null && tarifas.lonBase !== null ? (
              <p className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-full bg-green-100 px-2.5 py-1 text-xs font-semibold text-green-800">
                Base fijada por coordenadas exactas
              </p>
            ) : null}
          </div>

          <div>
            <button
              type="submit"
              className="inline-flex items-center justify-center rounded-full bg-terracotta-600 px-6 py-3 text-base font-semibold text-white shadow-md transition-colors hover:bg-terracotta-700"
            >
              Guardar tarifas
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
