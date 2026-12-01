import { afterEach, describe, expect, it, vi } from "vitest";
import {
  calcularCostoEnvio,
  calcularDistanciaKm,
  extraerDistanciaMetros,
  geocodificarDireccion,
  getEnviosMapConfig,
  mapearCandidatosGeocodificacion,
  normalizarTelefono,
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
