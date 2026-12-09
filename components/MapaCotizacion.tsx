"use client";

import { useEffect, useRef, useState } from "react";
import type {
  LayerGroup,
  Map as LeafletMap,
  Marker as LeafletMarker,
} from "leaflet";
import type { PinMapa, PuntoCoordenada } from "@/lib/envios";
import "leaflet/dist/leaflet.css";

/**
 * Mapa de la cotización (Fase C): el mapa ES la estrella del flujo.
 *
 * Muestra la base del dueño, los candidatos de la geocodificación como pines
 * numerados y el pin de entrega (arrastrable). El dueño toca un candidato
 * para agarrarlo, lo arrastra para corregirlo, o toca el mapa para colocar
 * el punto a mano — las coordenadas finales se levantan por callbacks hacia
 * el formulario (que las manda al server).
 *
 * THIN por doctrina del repo: toda la lógica pura (rect local, validación de
 * coordenadas, mapeo candidato→pin) vive en lib/envios.ts. Acá solo queda el
 * ciclo de vida de Leaflet: crear el mapa una vez, re-dibujar marcadores
 * cuando cambian los props y levantar coords. Leaflet se importa DINÁMICO
 * dentro del effect (solo navegador, sin tocar el SSR) y los tiles salen del
 * host declarado en la CSP (next.config.ts img-src).
 *
 * Todo lo que llega al navegador son COORDENADAS: la clave de
 * OpenRouteService jamás se acerca al cliente (regla firme del módulo).
 */

/** Host de tiles OSM (un solo host, sin subdominios: coincide 1:1 con la CSP). */
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

/* --- Colores del panel (var(--color-*) de globals.css, fijos acá porque los
 *     marcadores se pintan con HTML inline, fuera del alcance de Tailwind). --- */
const VERDE_OSCURO = "#2a4a34";
const TERRACOTA = "#c4763b";
const TERRACOTA_OSCURO = "#6f3f20";
const ORO = "#c08d31";
const BLANCO = "#ffffff";

interface MapaCotizacionProps {
  /** Punto de la base del dueño (origen). null = aún sin resolver. */
  base: PuntoCoordenada | null;
  /** Candidatos numerados de la geocodificación (pines). */
  pines: PinMapa[];
  /** Pin de entrega (arrastrable). null = todavía no colocado. */
  seleccion: PuntoCoordenada | null;
  /** Índice 1-based del candidato agarrado (para esconder su globo estático). */
  indiceSeleccionado: number | null;
  /** El dueño tocó un candidato (lo agarra para arrastrar). */
  onSeleccionar: (pin: PinMapa) => void;
  /** El dueño tocó el mapa (coloca el pin a mano, sin candidato). */
  onTocarMapa: (punto: PuntoCoordenada) => void;
  /** El dueño soltó el pin tras arrastrarlo: coords finales. */
  onArrastrar: (punto: PuntoCoordenada) => void;
}

/** Badge circular numerado de un candidato (estático, tocable). */
function htmlPinCandidato(pin: PinMapa): string {
  const borde = pin.ambiguo ? ORO : TERRACOTA;
  return [
    `<div style="width:30px;height:30px;border-radius:50%;background:${BLANCO};border:2.5px solid ${borde};display:flex;align-items:center;justify-content:center;box-shadow:0 1px 3px rgba(0,0,0,.35);font-weight:700;font-size:14px;color:${TERRACOTA_OSCURO};line-height:1">`,
    String(pin.indice),
    "</div>",
  ].join("");
}

/** Globo de la base del dueño (verde, estático). */
function htmlPinBase(): string {
  return [
    `<div style="width:18px;height:18px;border-radius:50%;background:${VERDE_OSCURO};border:3px solid ${BLANCO};box-shadow:0 1px 3px rgba(0,0,0,.4)"></div>`,
  ].join("");
}

/** Pin de entrega (terracota, arrastrable): el protagonista. */
function htmlPinEntrega(indice: number | null): string {
  const centro = indice === null
    ? `<div style="width:10px;height:10px;border-radius:50%;background:${BLANCO}"></div>`
    : `<span style="color:${BLANCO};font-weight:800;font-size:16px;line-height:1">${indice}</span>`;
  return [
    `<div style="width:38px;height:38px;border-radius:50%;background:${TERRACOTA};border:3px solid ${BLANCO};box-shadow:0 2px 5px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;position:relative">`,
    centro,
    `<div style="position:absolute;inset:-6px;border:2px dashed ${TERRACOTA};border-radius:50%;opacity:.55"></div>`,
    "</div>",
  ].join("");
}

function opcionesDivIcon(
  html: string,
  tamano: number,
  ancla: number,
): {
  className: string;
  html: string;
  iconSize: [number, number];
  iconAnchor: [number, number];
} {
  return {
    className: "", // sin clase propia: todo el estilo va inline en el HTML
    html,
    iconSize: [tamano, tamano],
    iconAnchor: [ancla, ancla],
  };
}

export default function MapaCotizacion({
  base,
  pines,
  seleccion,
  indiceSeleccionado,
  onSeleccionar,
  onTocarMapa,
  onArrastrar,
}: MapaCotizacionProps) {
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const mapaRef = useRef<LeafletMap | null>(null);
  const capaRef = useRef<LayerGroup | null>(null);
  // Clave del "conjunto de puntos" (base + candidatos): solo se re-encuadra
  // cuando cambia, para que arrastrar el pin NO dispare un re-zoom.
  const ultimoAjusteRef = useRef<string | null>(null);

  // Callbacks en refs: el handler de "click" del mapa se registra UNA vez
  // (al crear el mapa) y debe leer la versión más fresca de los callbacks.
  const onSeleccionarRef = useRef(onSeleccionar);
  const onTocarMapaRef = useRef(onTocarMapa);
  const onArrastrarRef = useRef(onArrastrar);

  useEffect(() => {
    onSeleccionarRef.current = onSeleccionar;
    onTocarMapaRef.current = onTocarMapa;
    onArrastrarRef.current = onArrastrar;
  });

  // Leaflet solo existe en el navegador; cargarlo en el effect (y guardar el
  // módulo) evita tocarlo durante el SSR. `listo` gatilla el dibujo inicial.
  const [listo, setListo] = useState(false);

  /* --- Crear el mapa UNA vez (tiles + capa de marcadores) ----------------- */
  useEffect(() => {
    if (contenedorRef.current === null) {
      return;
    }
    let cancelado = false;
    let mapa: LeafletMap | null = null;

    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelado || contenedorRef.current === null) {
        return;
      }
      mapa = L.map(contenedorRef.current, {
        // El mapa vive dentro de un formulario: el scroll de la rueda no debe
        // secuestrar el scroll de la página (en el celular va el pinch).
        scrollWheelZoom: false,
        // Con "reduce motion" activo, los vuelos de zoom/fade de Leaflet son
        // puro movimiento decorativo (WCAG 2.3.3): se apagan de raíz.
        ...(typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? { zoomAnimation: false, fadeAnimation: false }
          : {}),
      });
      L.tileLayer(TILE_URL, {
        attribution: TILE_ATTRIBUTION,
        maxZoom: 19,
      }).addTo(mapa);
      capaRef.current = L.layerGroup().addTo(mapa);
      mapaRef.current = mapa;

      // Tocar el fondo del mapa coloca el pin a mano (sin candidato).
      mapa.on("click", (e: { latlng: { lng: number; lat: number } }) => {
        onTocarMapaRef.current({ lon: e.latlng.lng, lat: e.latlng.lat });
      });

      setListo(true);
    })();

    return () => {
      cancelado = true;
      mapaRef.current?.remove();
      mapaRef.current = null;
      capaRef.current = null;
    };
  }, []);

  /* --- Re-dibujar marcadores cuando cambian los props ---------------------- */
  useEffect(() => {
    if (!listo) {
      return;
    }
    const mapa = mapaRef.current;
    const capa = capaRef.current;
    if (mapa === null || capa === null) {
      return;
    }

    // Leaflet se importa de nuevo acá solo para construir marcadores; el
    // bundle lo resuelve del mismo chunk (ya cargado) sin costo real.
    let cancelado = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelado) {
        return;
      }

      capa.clearLayers();
      const puntos: PuntoCoordenada[] = [];

      if (base !== null) {
        puntos.push(base);
        L.marker([base.lat, base.lon], {
          icon: L.divIcon(opcionesDivIcon(htmlPinBase(), 18, 9)),
          keyboard: false,
          bubblingMouseEvents: false,
          title: "Base (origen)",
        }).addTo(capa);
      }

      for (const pin of pines) {
        // El candidato agarrado se "asciende" al pin de entrega: no se dibuja
        // su globo estático para no superponer dos marcas.
        if (pin.indice === indiceSeleccionado) {
          continue;
        }
        puntos.push({ lon: pin.lon, lat: pin.lat });
        L.marker([pin.lat, pin.lon], {
          icon: L.divIcon(opcionesDivIcon(htmlPinCandidato(pin), 30, 15)),
          keyboard: false,
          bubblingMouseEvents: false,
          title: `${pin.indice}. ${pin.label}${pin.ambiguo ? " (aproximado)" : ""}`,
        })
          .on("click", () => onSeleccionarRef.current(pin))
          .addTo(capa);
      }

      if (seleccion !== null) {
        puntos.push(seleccion);
        const marcador = L.marker([seleccion.lat, seleccion.lon], {
          icon: L.divIcon(opcionesDivIcon(htmlPinEntrega(indiceSeleccionado), 38, 19)),
          draggable: true,
          keyboard: false,
          bubblingMouseEvents: false,
          title: "Punto de entrega — arrastrá para ajustarlo",
        });
        marcador.on("dragend", (e: { target: LeafletMarker }) => {
          const latlng = e.target.getLatLng();
          onArrastrarRef.current({ lon: latlng.lng, lat: latlng.lat });
        });
        marcador.addTo(capa);
      }

      // Encuadrar la vista solo cuando cambia el CONJUNTO (base + candidatos),
      // no al arrastrar/tocar: el pin no debe disparar un re-zoom. Un solo
      // punto (solo la base, en modo manual) se centra con un zoom de ciudad
      // (un fitBounds degenerado saltaría al zoom máximo).
      const ajusteKey = `${base?.lon ?? ""},${base?.lat ?? ""}|${pines
        .map((p) => `${p.indice}:${p.lon},${p.lat}`)
        .join(";")}`;
      if (ultimoAjusteRef.current !== ajusteKey) {
        ultimoAjusteRef.current = ajusteKey;
        if (puntos.length === 1) {
          mapa.setView([puntos[0].lat, puntos[0].lon], 14);
        } else if (puntos.length > 1) {
          mapa.fitBounds(
            puntos.map((p) => [p.lat, p.lon] as [number, number]),
            { padding: [32, 32], maxZoom: 17 },
          );
        }
      }
    })();

    return () => {
      cancelado = true;
    };
  }, [listo, base, pines, seleccion, indiceSeleccionado]);

  return (
    <div>
      <div
        ref={contenedorRef}
        role="application"
        aria-label="Mapa de la cotización: tocá un resultado o el mapa para colocar el punto de entrega, y arrastralo para ajustarlo."
        className="z-0 h-[380px] w-full overflow-hidden rounded-xl border border-sand bg-cream-dark sm:h-[440px]"
      />
      <p className="mt-2 text-xs leading-relaxed text-green-800/65">
        <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ backgroundColor: VERDE_OSCURO }} />
        Base&nbsp;&nbsp;
        <span className="mr-1 inline-block h-3 w-3 rounded-full border-2 align-middle" style={{ borderColor: TERRACOTA }} />
        resultados de la búsqueda&nbsp;&nbsp;
        <span className="mr-1 inline-block h-3 w-3 rounded-full border-2 align-middle" style={{ backgroundColor: TERRACOTA, borderColor: BLANCO }} />
        punto de entrega (arrastralo)
      </p>
    </div>
  );
}
