import { afterEach, describe, expect, it, vi } from "vitest";
import {
  baseEsDeterminista,
  calcularCostoEnvio,
  calcularDistanciaKm,
  construirQueryGeocodificacion,
  construirRectanguloLocal,
  coordenadaDesdeInput,
  esPuntoCoordenada,
  extraerDistanciaMetros,
  geocodificarDireccion,
  getEnviosMapConfig,
  mapearCandidatosGeocodificacion,
  normalizarTelefono,
  pinesDeCandidatos,
  resolverPuntoBase,
  SPAN_RECTANGULO_LOCAL_GRADOS,
} from "./envios";

/**
 * Tests del motor de envíos (Fase A): la parte PURA completa
 * (normalización de teléfono MX, fórmula de costo, parseo de los payloads
 * de geocodificación y distancia, y la lectura de config) más las dos
 * llamadas de red con fetch mockeado — el contrato de URL, headers y
 * cuerpo queda fijado (mismo criterio de mock que products.test.ts).
 *
 * El contrato "nunca revienta" se verifica acá: sin clave, con HTTP de
 * error o con payload roto, geocodificar/medir devuelven { ok: false } en
 * vez de lanzar.
 */

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ============================================================================
 * normalizarTelefono: la tabla de casos del mundo real MX
 * ==========================================================================*/

describe("normalizarTelefono", () => {
  it("normaliza los formatos reales del mostrador a 10 dígitos", () => {
    const casos: Array<[string, string]> = [
      ["866 123 4567", "8661234567"],
      ["866-123-4567", "8661234567"],
      ["+52 866 123 4567", "8661234567"],
      ["5218661647442", "8661647442"], // WhatsApp-style, como publica el dueño
      ["8661234567", "8661234567"], // ya normalizado: no se toca
      ["(866) 123-4567", "8661234567"], // paréntesis y guiones
    ];
    for (const [entrada, esperado] of casos) {
      expect(normalizarTelefono(entrada)).toBe(esperado);
    }
  });

  it("saca el +52 de un número de 12 dígitos (lada país)", () => {
    expect(normalizarTelefono("+528661234567")).toBe("8661234567");
  });

  it("rechaza con razón clara: 9 dígitos, 11 dígitos, vacío y letras", () => {
    for (const invalido of ["866123456", "86612345678", "", "abc", "   "]) {
      expect(() => normalizarTelefono(invalido)).toThrow(/10 dígitos/);
    }
  });

  it("rechaza 12 dígitos que no arrancan con 52 y 13 que no arrancan con 521", () => {
    expect(() => normalizarTelefono("558661234567")).toThrow(/10 dígitos/);
    expect(() => normalizarTelefono("5228661647442")).toThrow(/10 dígitos/);
  });
});

/* ============================================================================
 * calcularCostoEnvio: la fórmula firmada max(cargoBase, km × precioKm)
 * ==========================================================================*/

describe("calcularCostoEnvio", () => {
  it("sin km y sin cargo base da 0", () => {
    expect(calcularCostoEnvio(0, 12, 0)).toBe(0);
  });

  it("sin km pero con cargo base cobra el cargo base (el piso)", () => {
    expect(calcularCostoEnvio(0, 12, 30)).toBe(30);
  });

  it("gana el km cuando supera al cargo base", () => {
    // 5 km × 12 = 60 > 30.
    expect(calcularCostoEnvio(5, 12, 30)).toBe(60);
  });

  it("gana el cargo base cuando el km queda corto", () => {
    // 2 km × 12 = 24 < 50.
    expect(calcularCostoEnvio(2, 12, 50)).toBe(50);
  });

  it("redondea a pesos enteros (3.7 km × 12 = 44.4 → 44)", () => {
    expect(calcularCostoEnvio(3.7, 12, 0)).toBe(44);
  });

  it("nunca devuelve centavos: el resultado es siempre entero", () => {
    const muestras: Array<[number, number, number]> = [
      [0, 0, 0],
      [0, 12, 30],
      [5, 12, 30],
      [2, 12, 50],
      [3.7, 12, 0],
      [1.1, 12.5, 9.99],
    ];
    for (const [km, precio, cargo] of muestras) {
      const costo = calcularCostoEnvio(km, precio, cargo);
      expect(Number.isInteger(costo)).toBe(true);
      expect(costo).toBe(Math.round(Math.max(cargo, km * precio)));
    }
  });
});

/* ============================================================================
 * getEnviosMapConfig: lectura de env var (pura, re-leída por llamada)
 * ==========================================================================*/

describe("getEnviosMapConfig", () => {
  it("sin clave devuelve null (modo manual, por diseño)", () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "");
    expect(getEnviosMapConfig()).toBeNull();
  });

  it("con clave devuelve la config con la clave recortada", () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "  clave-de-prueba  ");
    expect(getEnviosMapConfig()).toEqual({ apiKey: "clave-de-prueba" });
  });
});

/* ============================================================================
 * Mapeo de payloads (puro): geocodificación y distancia
 * ==========================================================================*/

describe("mapearCandidatosGeocodificacion", () => {
  it("mapea features de Pelias con las señales de ambigüedad", () => {
    const candidatos = mapearCandidatosGeocodificacion({
      features: [
        {
          geometry: { coordinates: [-101.45, 26.9] },
          properties: {
            label: "Calle X 119, Frontera, Coahuila, México",
            match_type: "exact",
            accuracy: "point",
            layer: "address",
          },
        },
      ],
    });
    expect(candidatos).toHaveLength(1);
    expect(candidatos[0]).toEqual({
      label: "Calle X 119, Frontera, Coahuila, México",
      matchType: "exact",
      accuracy: "point",
      layer: "address",
      lon: -101.45,
      lat: 26.9,
    });
  });

  it("descarta features sin coordenadas o sin propiedades", () => {
    const candidatos = mapearCandidatosGeocodificacion({
      features: [
        { properties: { label: "sin geometría" } },
        { geometry: { coordinates: ["no", "numeros"] } },
        { geometry: { coordinates: [-101.45, 26.9] } },
        "basura",
      ],
    });
    // La tercera no trae properties (label vacío), pero sí coordenadas: sirve.
    expect(candidatos).toHaveLength(1);
    expect(candidatos[0].lon).toBe(-101.45);
  });

  it("devuelve [] si el payload no es lo esperado", () => {
    expect(mapearCandidatosGeocodificacion(null)).toEqual([]);
    expect(mapearCandidatosGeocodificacion({ features: "nope" })).toEqual([]);
    expect(mapearCandidatosGeocodificacion({ features: [] })).toEqual([]);
  });
});

describe("extraerDistanciaMetros", () => {
  it("extrae routes[0].summary.distance en metros", () => {
    expect(
      extraerDistanciaMetros({
        routes: [{ summary: { distance: 3456.7 } }],
      }),
    ).toBe(3456.7);
  });

  it("devuelve null si no hay ruta o la distancia no es numérica", () => {
    expect(extraerDistanciaMetros(null)).toBeNull();
    expect(extraerDistanciaMetros({ routes: [] })).toBeNull();
    expect(extraerDistanciaMetros({ routes: [{ summary: {} }] })).toBeNull();
    expect(
      extraerDistanciaMetros({ routes: [{ summary: { distance: "3.4" } }] }),
    ).toBeNull();
    expect(
      extraerDistanciaMetros({ routes: [{ summary: { distance: Infinity } }] }),
    ).toBeNull();
  });
});

/* ============================================================================
 * Zona de reparto + validación de coordenadas + pines (Fase C, puro)
 * ==========================================================================*/

describe("construirRectanguloLocal", () => {
  it("arma el rectángulo alrededor de la base con el span pedido", () => {
    expect(construirRectanguloLocal({ lon: -101.45, lat: 26.9 }, 0.6)).toEqual({
      minLon: -102.05,
      minLat: 26.3,
      maxLon: -100.85,
      maxLat: 27.5,
    });
  });

  it("con span 0 devuelve las 4 esquinas en la propia base", () => {
    expect(construirRectanguloLocal({ lon: -101.45, lat: 26.9 }, 0)).toEqual({
      minLon: -101.45,
      minLat: 26.9,
      maxLon: -101.45,
      maxLat: 26.9,
    });
  });

  it("el span firmado da un radio local (~0.6°)", () => {
    expect(SPAN_RECTANGULO_LOCAL_GRADOS).toBe(0.6);
  });
});

describe("esPuntoCoordenada / coordenadaDesdeInput", () => {
  it("acepta un punto válido y rechaza rangos fuera de lat/lon", () => {
    expect(esPuntoCoordenada({ lon: -101.45, lat: 26.9 })).toBe(true);
    expect(esPuntoCoordenada({ lon: 0, lat: 0 })).toBe(true);
    expect(esPuntoCoordenada({ lon: -180, lat: -90 })).toBe(true);
    expect(esPuntoCoordenada({ lon: 180, lat: 90 })).toBe(true);

    expect(esPuntoCoordenada({ lon: -181, lat: 0 })).toBe(false);
    expect(esPuntoCoordenada({ lon: 181, lat: 0 })).toBe(false);
    expect(esPuntoCoordenada({ lon: 0, lat: -91 })).toBe(false);
    expect(esPuntoCoordenada({ lon: 0, lat: 91 })).toBe(false);
  });

  it("rechaza no-números, NaN, Infinity y formas rotas", () => {
    expect(esPuntoCoordenada(null)).toBe(false);
    expect(esPuntoCoordenada("basura")).toBe(false);
    expect(esPuntoCoordenada({ lon: "x", lat: 1 })).toBe(false);
    expect(esPuntoCoordenada({ lon: NaN, lat: 0 })).toBe(false);
    expect(esPuntoCoordenada({ lon: Infinity, lat: 0 })).toBe(false);
    expect(esPuntoCoordenada({ lon: 1 })).toBe(false); // sin lat
  });

  it("coordenadaDesdeInput parsea strings válidos y rechaza vacíos/basura", () => {
    expect(coordenadaDesdeInput("-101.45", "26.9")).toEqual({
      lon: -101.45,
      lat: 26.9,
    });
    expect(coordenadaDesdeInput("", "26.9")).toBeNull();
    expect(coordenadaDesdeInput("-101.45", "")).toBeNull();
    expect(coordenadaDesdeInput("abc", "26.9")).toBeNull();
    expect(coordenadaDesdeInput("-101.45", "999")).toBeNull(); // lat fuera de rango
  });
});

describe("pinesDeCandidatos", () => {
  const candidatos = [
    { label: "Calle A", matchType: "exact", accuracy: "point", layer: "address", lon: -101.45, lat: 26.9 },
    { label: "Colonia B", matchType: "fallback", accuracy: "centroid", layer: "locality", lon: -101.5, lat: 26.95 },
  ];

  it("numera 1-based y aplana label + coordenadas", () => {
    const pines = pinesDeCandidatos(candidatos, () => false);
    expect(pines).toHaveLength(2);
    expect(pines[0]).toEqual({
      indice: 1,
      label: "Calle A",
      lon: -101.45,
      lat: 26.9,
      ambiguo: false,
    });
    expect(pines[1].indice).toBe(2);
  });

  it("deja la decisión de ambigüedad al predicado del llamador", () => {
    const pines = pinesDeCandidatos(candidatos, (c) => c.matchType === "fallback");
    expect(pines[0].ambiguo).toBe(false);
    expect(pines[1].ambiguo).toBe(true);
  });

  it("devuelve [] sin candidatos", () => {
    expect(pinesDeCandidatos([], () => false)).toEqual([]);
  });
});

describe("construirQueryGeocodificacion", () => {
  it("incluye focus.point, country y el rect local derivado de la base", () => {
    const query = construirQueryGeocodificacion("Calle X 119", { lon: -101.45, lat: 26.9 }, 5);
    expect(query).toContain("text=Calle+X+119");
    expect(query).toContain("boundary.country=MX");
    expect(query).toContain("focus.point=-101.45%2C26.9");
    expect(query).toContain("boundary.rect.min_lon=-102.05");
    expect(query).toContain("boundary.rect.min_lat=26.3");
    expect(query).toContain("boundary.rect.max_lon=-100.85");
    expect(query).toContain("boundary.rect.max_lat=27.5");
    expect(query).toContain("size=5");
  });
});

/* ============================================================================
 * Base determinista: preferencia de coordenadas exactas (migración 4)
 * ==========================================================================*/

describe("baseEsDeterminista", () => {
  it("devuelve el punto cuando hay coordenadas exactas válidas", () => {
    expect(
      baseEsDeterminista({ latBase: 26.9172097, lonBase: -101.4583119 }),
    ).toEqual({ lon: -101.4583119, lat: 26.9172097 });
  });

  it("devuelve null si falta lat, lon o ambos", () => {
    expect(baseEsDeterminista({ latBase: null, lonBase: null })).toBeNull();
    expect(baseEsDeterminista({ latBase: 26.9, lonBase: null })).toBeNull();
    expect(baseEsDeterminista({ latBase: null, lonBase: -101.45 })).toBeNull();
  });

  it("trata coordenadas fuera de rango o no finitas como null", () => {
    expect(baseEsDeterminista({ latBase: 91, lonBase: -101.45 })).toBeNull();
    expect(baseEsDeterminista({ latBase: 26.9, lonBase: -181 })).toBeNull();
    expect(baseEsDeterminista({ latBase: NaN, lonBase: -101.45 })).toBeNull();
    expect(baseEsDeterminista({ latBase: 26.9, lonBase: Infinity })).toBeNull();
  });
});

describe("resolverPuntoBase", () => {
  const FOCO = { lon: -101.4583119, lat: 26.9172097 };

  it("con coordenadas exactas devuelve el punto y NUNCA llama a fetch", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "clave");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const punto = await resolverPuntoBase(
      { latBase: 26.9172097, lonBase: -101.4583119, direccionBase: "X" },
      FOCO,
    );

    expect(punto).toEqual({ lon: -101.4583119, lat: 26.9172097 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sin coordenadas cae al geocodificador (mock fetch) y devuelve el candidato", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "clave");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [-101.45, 26.9] },
              properties: {
                label: "Calle X 119, Frontera, Coahuila, México",
                match_type: "exact",
                accuracy: "point",
                layer: "address",
              },
            },
          ],
        }),
      } as unknown as Response),
    );

    const punto = await resolverPuntoBase(
      { latBase: null, lonBase: null, direccionBase: "SinCoords-1" },
      FOCO,
    );

    expect(punto).toEqual({ lon: -101.45, lat: 26.9 });
  });

  it("coordenadas malformadas (fuera de rango) se tratan como null → geocodifica", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "clave");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        features: [
          {
            geometry: { coordinates: [-101.45, 26.9] },
            properties: {
              label: "Calle X 119",
              match_type: "exact",
              accuracy: "point",
              layer: "address",
            },
          },
        ],
      }),
    } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    const punto = await resolverPuntoBase(
      { latBase: 999, lonBase: -101.45, direccionBase: "MalFormada-1" },
      FOCO,
    );

    expect(punto).toEqual({ lon: -101.45, lat: 26.9 });
    expect(fetchMock).toHaveBeenCalled();
  });
});

/* ============================================================================
 * Llamadas de red con fetch mockeado: contrato "nunca revienta"
 * ==========================================================================*/

describe("geocodificarDireccion", () => {
  it("sin clave devuelve { ok: false } sin llamar a fetch", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const resultado = await geocodificarDireccion("Calle X 119", {
      lon: -101.45,
      lat: 26.9,
    });

    expect(resultado).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("con HTTP de error devuelve { ok: false } y avisa", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "clave");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 401 } as unknown as Response),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const resultado = await geocodificarDireccion("Calle X 119", {
      lon: -101.45,
      lat: 26.9,
    });

    expect(resultado).toEqual({ ok: false, error: "HTTP 401" });
    expect(warn).toHaveBeenCalled();
  });

  it("con respuesta válida devuelve los candidatos y fija el contrato de la llamada", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "clave-de-prueba");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        features: [
          {
            geometry: { coordinates: [-101.45, 26.9] },
            properties: {
              label: "Calle X 119, Frontera, Coahuila, México",
              match_type: "exact",
              accuracy: "point",
              layer: "address",
            },
          },
        ],
      }),
    } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    const resultado = await geocodificarDireccion("Calle X 119", {
      lon: -101.45,
      lat: 26.9,
    });

    expect(resultado).toMatchObject({ ok: true });
    if (resultado.ok) {
      expect(resultado.candidatos).toHaveLength(1);
      expect(resultado.candidatos[0].layer).toBe("address");
    }
    const [url, opciones] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("https://api.heigit.org/pelias/v1/search?");
    expect(url).toContain("boundary.country=MX");
    expect(url).toContain("boundary.rect.min_lon=");
    expect(url).toContain("size=5");
    // HeiGIT espera la clave CRUDA (sin "Bearer").
    expect(opciones.headers).toMatchObject({ Authorization: "clave-de-prueba" });
  });
});

describe("calcularDistanciaKm", () => {
  it("sin clave devuelve { ok: false } sin llamar a fetch", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const resultado = await calcularDistanciaKm(
      { lon: -101.45, lat: 26.9 },
      { lon: -101.47, lat: 26.95 },
    );

    expect(resultado).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("con respuesta válida convierte metros a km y fija host + body", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "clave-de-prueba");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ routes: [{ summary: { distance: 3456 } }] }),
    } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    const resultado = await calcularDistanciaKm(
      { lon: -101.45, lat: 26.9 },
      { lon: -101.47, lat: 26.95 },
    );

    expect(resultado).toEqual({ ok: true, km: 3.456, metros: 3456 });
    const [url, opciones] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://api.heigit.org/openrouteservice/v2/directions/driving-car",
    );
    expect(opciones.method).toBe("POST");
    expect(JSON.parse(opciones.body as string)).toEqual({
      coordinates: [
        [-101.45, 26.9],
        [-101.47, 26.95],
      ],
    });
  });

  it("con payload roto devuelve { ok: false } y avisa", async () => {
    vi.stubEnv("OPENROUTESERVICE_API_KEY", "clave");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ routes: [] }),
      } as unknown as Response),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const resultado = await calcularDistanciaKm(
      { lon: -101.45, lat: 26.9 },
      { lon: -101.47, lat: 26.95 },
    );

    expect(resultado).toMatchObject({ ok: false });
    expect(warn).toHaveBeenCalled();
  });
});
