"use client";

import { useState } from "react";
import MapaCotizacion from "@/components/MapaCotizacion";
import type { PinMapa, PuntoCoordenada } from "@/lib/envios";
import {
  buscarMapaAction,
  cotizarMapaAction,
  guardarCotizacionAction,
} from "./actions";

/**
 * Formulario de cotización con mapa (Fase C), la pieza interactiva del flujo.
 *
 * El dueño tipea la dirección → "Buscar en el mapa" (geocodifica en el
 * SERVER) → el mapa pinta los candidatos como pines numerados → toca uno y
 * lo arrastra (o toca el mapa para colocarlo a mano) → "Cotizar" (ruta en el
 * server, base→pin) → km + costo → "Guardar cotización" (PRG, recalcula TODO
 * en el server). La clave del mapa jamás pasa por acá: solo coordenadas.
 *
 * El SAVE es un form POST a guardarCotizacionAction (PRG con banner). El km
 * tipeado a mano SIEMPRE está disponible (el dueño puede desconfiar de
 * cualquier punto); cuando hay pin y no se tocó el km, el server recalcula la
 * ruta y gana sobre lo tipeado.
 */

type Aviso = { tipo: "nota" | "error"; texto: string };

interface CotizarFormProps {
  clienteId: string;
  telefono: string;
  direccionInicial: string;
  direccionMax: number;
  kmMax: number;
}

const CLASE_INPUT =
  "w-full rounded-md border border-sand bg-white px-3.5 py-2.5 text-base text-green-900 transition-colors placeholder:text-green-800/70 focus:border-green-600";

const CLASE_BOTON_PRIMARIO =
  "inline-flex w-full items-center justify-center gap-2 rounded-full bg-terracotta-700 px-6 py-3 text-base font-semibold text-white shadow-md transition-colors hover:bg-terracotta-800 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto";

const CLASE_BOTON_SECUNDARIO =
  "inline-flex w-full items-center justify-center gap-2 rounded-full border border-green-300 bg-transparent px-6 py-3 text-base font-semibold text-green-800 transition-colors hover:border-green-400 hover:bg-green-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto";

function Spinner() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className="h-5 w-5 motion-safe:animate-spin"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}

export default function CotizarForm({
  clienteId,
  telefono,
  direccionInicial,
  direccionMax,
  kmMax,
}: CotizarFormProps) {
  const [direccion, setDireccion] = useState(direccionInicial);
  const [direccionBuscada, setDireccionBuscada] = useState<string | null>(null);

  const [buscando, setBuscando] = useState(false);
  const [base, setBase] = useState<PuntoCoordenada | null>(null);
  const [pines, setPines] = useState<PinMapa[]>([]);
  const [seleccion, setSeleccion] = useState<PuntoCoordenada | null>(null);
  const [indiceSeleccionado, setIndiceSeleccionado] = useState<number | null>(
    null,
  );

  const [km, setKm] = useState("");
  const [kmManual, setKmManual] = useState(false);
  const [costo, setCosto] = useState<number | null>(null);
  const [cotizando, setCotizando] = useState(false);
  const [aviso, setAviso] = useState<Aviso | null>(null);

  /** Marca un pin como el punto de entrega y descarta números viejos. */
  function elegirPunto(punto: PuntoCoordenada, indice: number | null): void {
    setSeleccion(punto);
    setIndiceSeleccionado(indice);
    setKm("");
    setKmManual(false);
    setCosto(null);
    setAviso(null);
  }

  async function buscar(): Promise<void> {
    const texto = direccion.trim();
    if (texto === "") {
      setAviso({ tipo: "error", texto: "Escribí la dirección antes de buscar." });
      return;
    }

    setBuscando(true);
    setAviso(null);
    const resultado = await buscarMapaAction({ direccion: texto });
    setBuscando(false);

    if (!resultado.ok) {
      setAviso({ tipo: "error", texto: resultado.error });
      return;
    }

    setBase(resultado.base);
    setPines(resultado.pines);
    setDireccionBuscada(texto);
    setCosto(null);
    setKm("");
    setKmManual(false);

    // Arranca agarrando el primer candidato (lo que el dueño arrastra); si no
    // hay candidatos (modo manual), deja el pin sin colocar y el dueño toca
    // el mapa.
    if (resultado.pines.length > 0) {
      const primero = resultado.pines[0];
      setSeleccion({ lon: primero.lon, lat: primero.lat });
      setIndiceSeleccionado(primero.indice);
    } else {
      setSeleccion(null);
      setIndiceSeleccionado(null);
    }

    if (resultado.manual) {
      setAviso({
        tipo: "nota",
        texto:
          "No pudimos encontrar la dirección automáticamente — tocá el mapa para marcar el punto de entrega.",
      });
    }
  }

  async function cotizar(): Promise<void> {
    if (seleccion === null) {
      setAviso({
        tipo: "error",
        texto: "Marcá el punto de entrega en el mapa (o tocá un resultado).",
      });
      return;
    }

    setCotizando(true);
    setAviso(null);
    const resultado = await cotizarMapaAction({
      clienteId,
      direccion: direccion.trim(),
      lon: seleccion.lon,
      lat: seleccion.lat,
    });
    setCotizando(false);

    if (!resultado.ok) {
      setAviso({
        tipo: resultado.manual ? "nota" : "error",
        texto: resultado.error,
      });
      return;
    }

    setKm(String(resultado.km));
    setKmManual(false);
    setCosto(resultado.costo);
  }

  // Coordenadas que viajan al server: solo si hay pin, no se tocó el km a
  // mano y la dirección no cambió desde la búsqueda (si cambió, el pin es de
  // otra dirección y se descarta).
  const coordsValidas =
    seleccion !== null &&
    !kmManual &&
    direccionBuscada !== null &&
    direccion.trim() === direccionBuscada;
  const lonEnviado = coordsValidas ? String(seleccion.lon) : "";
  const latEnviado = coordsValidas ? String(seleccion.lat) : "";

  const sinOrigen = seleccion === null && km.trim() === "";

  // Validación liviana del km tipeado a mano (el gate real es el server, que
  // re-valida con cotizacionSaveSchema): un número raro no llega a un round
  // trip PRG para fracasar.
  const kmNum = km.trim() === "" ? null : Number(km);
  const kmInvalido =
    kmManual &&
    km.trim() !== "" &&
    (kmNum === null || !Number.isFinite(kmNum) || kmNum < 0 || kmNum > kmMax);

  return (
    <form
      action={guardarCotizacionAction}
      className="mt-4 flex flex-col gap-4 rounded-2xl border border-sand/80 bg-white/70 p-4 sm:p-5"
    >
      <div>
        <h2 className="font-display text-lg font-semibold text-green-800">
          Cotizar envío
        </h2>
        <p className="mt-1 text-pretty text-sm leading-relaxed text-green-800/65">
          Ajustá la dirección y ubicala en el mapa para calcular los
          kilómetros — o ingresalos a mano si ya los sabés.
        </p>
      </div>

      <input type="hidden" name="clienteId" value={clienteId} />
      <input type="hidden" name="telefono" value={telefono} />
      <input type="hidden" name="lon" value={lonEnviado} />
      <input type="hidden" name="lat" value={latEnviado} />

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
          maxLength={direccionMax}
          value={direccion}
          onChange={(e) => setDireccion(e.target.value)}
          className={CLASE_INPUT}
        />
      </div>

      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={buscar}
          disabled={buscando}
          className={CLASE_BOTON_SECUNDARIO}
        >
          {buscando ? (
            <>
              <Spinner />
              Buscando…
            </>
          ) : (
            "Buscar en el mapa"
          )}
        </button>
        <p className="text-xs leading-relaxed text-green-800/75">
          El mapa muestra dónde aterrizó la dirección. Tocá un resultado o el
          mapa, y arrastrá el punto para corregirlo.
        </p>
      </div>

      {base !== null ? (
        <>
          <MapaCotizacion
            base={base}
            pines={pines}
            seleccion={seleccion}
            indiceSeleccionado={indiceSeleccionado}
            onSeleccionar={(pin) =>
              elegirPunto({ lon: pin.lon, lat: pin.lat }, pin.indice)
            }
            onTocarMapa={(punto) => elegirPunto(punto, null)}
            onArrastrar={(punto) => elegirPunto(punto, indiceSeleccionado)}
          />

          {pines.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {pines.map((pin) => (
                <li key={pin.indice}>
                  <button
                    type="button"
                    onClick={() =>
                      elegirPunto({ lon: pin.lon, lat: pin.lat }, pin.indice)
                    }
                    aria-pressed={indiceSeleccionado === pin.indice}
                    className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left text-sm leading-relaxed transition-colors ${
                      indiceSeleccionado === pin.indice
                        ? "border-terracotta-600 bg-terracotta-50 text-green-900"
                        : "border-sand bg-white text-green-800/80 hover:border-green-300"
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        pin.ambiguo
                          ? "bg-gold-100 text-gold-900"
                          : "bg-terracotta-100 text-terracotta-900"
                      }`}
                    >
                      {pin.indice}
                    </span>
                    <span className="text-pretty">
                      {pin.label}
                      {pin.ambiguo ? " (aproximado)" : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {direccionBuscada !== null &&
          direccion.trim() !== direccionBuscada ? (
            <p role="note" className="text-sm text-gold-800">
              Cambiaste la dirección — volvé a tocar «Buscar en el mapa» para
              actualizar el punto.
            </p>
          ) : null}
        </>
      ) : null}

      {aviso !== null ? (
        <div
          role={aviso.tipo === "error" ? "alert" : "note"}
          className={`rounded-xl border px-4 py-3 text-pretty text-sm leading-relaxed ${
            aviso.tipo === "error"
              ? "border-terracotta-300 bg-terracotta-50 text-terracotta-900"
              : "border-sand bg-cream-dark/60 text-green-800/80"
          }`}
        >
          {aviso.texto}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="envio-km" className="text-sm font-semibold text-green-800">
          Kilómetros
        </label>
        <input
          id="envio-km"
          name="km"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="p. ej. 4.5"
          value={km}
          onChange={(e) => {
            setKm(e.target.value.replace(",", "."));
            setKmManual(true);
            setCosto(null);
          }}
          className="w-36 rounded-md border border-sand bg-white px-3.5 py-2.5 text-base tabular-nums text-green-900 transition-colors focus:border-green-600"
        />
        <p className="text-sm text-green-800/70">
          {kmInvalido ? (
            <span className="font-medium text-terracotta-800">
              Los kilómetros deben ser un número entre 0 y {kmMax}.
            </span>
          ) : costo !== null ? (
            <>
              Costo estimado:{" "}
              <span className="font-semibold text-gold-800">${costo} MXN</span>
            </>
          ) : (
            "Con un punto en el mapa, tocá «Cotizar» para calcularlo — o tipeá los kilómetros a mano."
          )}
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <button
          type="button"
          onClick={cotizar}
          disabled={cotizando || seleccion === null}
          className={CLASE_BOTON_SECUNDARIO}
        >
          {cotizando ? (
            <>
              <Spinner />
              Calculando…
            </>
          ) : (
            "Cotizar"
          )}
        </button>
        <button
          type="submit"
          disabled={sinOrigen || kmInvalido}
          className={CLASE_BOTON_PRIMARIO}
        >
          Guardar cotización
        </button>
      </div>

      {kmInvalido ? null : sinOrigen ? (
        <p className="text-xs leading-relaxed text-green-800/75">
          Para guardar necesitás un punto en el mapa o los kilómetros a mano.
        </p>
      ) : null}
    </form>
  );
}
