import { describe, expect, it } from "vitest";
import {
  clienteCreateSchema,
  clientesHref,
  cotizacionCreateSchema,
  cotizacionSaveSchema,
  cotizacionesHref,
  cotizarPreviewSchema,
  echoClienteDesdeParams,
  echoTarifasDesdeParams,
  esCandidatoAmbiguo,
  esEstadoCotizacion,
  esLatitudBase,
  esLongitudBase,
  esUuid,
  filtrarClientesPorNombre,
  isClienteRow,
  isCotizacionRow,
  isTarifasEnvioRow,
  mapRowToCliente,
  mapRowToCotizacion,
  mapRowToTarifasEnvio,
  mensajeErrorEnviosDesdeParams,
  mensajeOkEnviosDesdeParams,
  parseCotizacionResultado,
  parseEnviosParams,
  tarifasUpdateSchema,
  traducirErrorEnvio,
} from "./admin-envios";

/**
 * Tests de la parte PURA de la capa de datos de envíos (Fase A): los
 * esquemas zod (con la normalización de teléfono), el traductor de
 * errores de Postgres, los mensajes PRG del banner (?ok= / ?error=) con
 * echo-back, el parseo de searchParams y los guards/mapeos de filas.
 *
 * Sin red ni Supabase (mismo criterio que admin-products.test.ts): las
 * funciones que hablan con la base las cubre el E2E de protección y el
 * smoke del dueño contra el panel real.
 */

/** UUID válido para las fixtures de cotización. */
const UUID = "b019bd19-1111-4222-8333-444455556666";

/* ============================================================================
 * Esquemas zod
 * ==========================================================================*/

describe("clienteCreateSchema / clienteUpdateSchema", () => {
  it("acepta un cliente sano y normaliza el teléfono", () => {
    const resultado = clienteCreateSchema.parse({
      telefono: "+52 866 123 4567",
      nombre: "María",
      direccion: "Calle X 119",
    });
    expect(resultado.telefono).toBe("8661234567");
    expect(resultado.notas).toBe("");
  });

  it("aplica notas '' por defecto cuando no viene", () => {
    const resultado = clienteCreateSchema.parse({
      telefono: "8661234567",
      nombre: "María",
      direccion: "Calle X 119",
    });
    expect(resultado.notas).toBe("");
  });

  it("rechaza teléfonos que no quedan en 10 dígitos (letras, 9, 11, vacío)", () => {
    for (const telefono of ["abc", "866123456", "86612345678", ""]) {
      expect(
        clienteCreateSchema.safeParse({
          telefono,
          nombre: "María",
          direccion: "Calle X 119",
        }).success,
      ).toBe(false);
    }
  });

  it("rechaza nombre o dirección vacíos (o de solo espacios)", () => {
    expect(
      clienteCreateSchema.safeParse({
        telefono: "8661234567",
        nombre: "",
        direccion: "Calle X 119",
      }).success,
    ).toBe(false);
    expect(
      clienteCreateSchema.safeParse({
        telefono: "8661234567",
        nombre: "María",
        direccion: "   ",
      }).success,
    ).toBe(false);
  });
});

describe("tarifasUpdateSchema", () => {
  it("acepta tarifas sanas", () => {
    expect(
      tarifasUpdateSchema.safeParse({
        precioKm: 12,
        cargoBase: 0,
        direccionBase: "Presidente Carranza 119, Frontera",
      }).success,
    ).toBe(true);
  });

  it("rechaza precio o cargo base negativos", () => {
    expect(
      tarifasUpdateSchema.safeParse({
        precioKm: -1,
        cargoBase: 0,
        direccionBase: "X",
      }).success,
    ).toBe(false);
    expect(
      tarifasUpdateSchema.safeParse({
        precioKm: 12,
        cargoBase: -0.01,
        direccionBase: "X",
      }).success,
    ).toBe(false);
  });

  it("rechaza una dirección base vacía", () => {
    expect(
      tarifasUpdateSchema.safeParse({
        precioKm: 12,
        cargoBase: 0,
        direccionBase: "",
      }).success,
    ).toBe(false);
  });
});

describe("cotizacionCreateSchema", () => {
  it("acepta una cotización sana (sin estado: nace pendiente en la base)", () => {
    const resultado = cotizacionCreateSchema.parse({
      clienteId: UUID,
      direccion: "Calle X 119",
      km: 3.7,
      costo: 44,
    });
    expect(resultado.clienteId).toBe(UUID);
    expect(resultado.costo).toBe(44);
  });

  it("rechaza clienteId que no es UUID", () => {
    expect(
      cotizacionCreateSchema.safeParse({
        clienteId: "no-es-uuid",
        direccion: "X",
        km: 1,
        costo: 12,
      }).success,
    ).toBe(false);
  });

  it("rechaza km o costo negativos", () => {
    expect(
      cotizacionCreateSchema.safeParse({
        clienteId: UUID,
        direccion: "X",
        km: -1,
        costo: 12,
      }).success,
    ).toBe(false);
    expect(
      cotizacionCreateSchema.safeParse({
        clienteId: UUID,
        direccion: "X",
        km: 1,
        costo: -12,
      }).success,
    ).toBe(false);
  });

  it("rechaza dirección vacía", () => {
    expect(
      cotizacionCreateSchema.safeParse({
        clienteId: UUID,
        direccion: "",
        km: 1,
        costo: 12,
      }).success,
    ).toBe(false);
  });
});

/* ============================================================================
 * Traducción de errores de Postgres y guard de estado
 * ==========================================================================*/

describe("traducirErrorEnvio", () => {
  it("23505 (teléfono duplicado) → duplicado", () => {
    expect(traducirErrorEnvio({ code: "23505" })).toBe("duplicado");
  });

  it("23514 (CHECK de la base) → datos-invalidos", () => {
    expect(traducirErrorEnvio({ code: "23514" })).toBe("datos-invalidos");
  });

  it("23503 (referencia inexistente) → no-existe", () => {
    expect(traducirErrorEnvio({ code: "23503" })).toBe("no-existe");
  });

  it("cualquier otro código o ausente → no-guardado", () => {
    expect(traducirErrorEnvio({ code: "22001" })).toBe("no-guardado");
    expect(traducirErrorEnvio({ code: null })).toBe("no-guardado");
    expect(traducirErrorEnvio({})).toBe("no-guardado");
  });
});

describe("esEstadoCotizacion", () => {
  it("acepta los tres estados del ciclo", () => {
    expect(esEstadoCotizacion("pendiente")).toBe(true);
    expect(esEstadoCotizacion("entregado")).toBe(true);
    expect(esEstadoCotizacion("cancelado")).toBe(true);
  });

  it("rechaza estados inventados", () => {
    expect(esEstadoCotizacion("borrador")).toBe(false);
    expect(esEstadoCotizacion("")).toBe(false);
  });
});

/* ============================================================================
 * Mensajes PRG del banner (allowlist)
 * ==========================================================================*/

describe("mensajeOkEnviosDesdeParams / mensajeErrorEnviosDesdeParams", () => {
  it("traduce las claves de éxito", () => {
    expect(mensajeOkEnviosDesdeParams({ ok: "cliente-creado" })).toContain(
      "Cliente guardado",
    );
    expect(mensajeOkEnviosDesdeParams({ ok: "tarifas-guardadas" })).toContain(
      "Tarifas guardadas",
    );
  });

  it("traduce las claves de error", () => {
    expect(mensajeErrorEnviosDesdeParams({ error: "duplicado" })).toContain(
      "Ya existe un cliente",
    );
    expect(mensajeErrorEnviosDesdeParams({ error: "red" })).toContain(
      "conectar",
    );
  });

  it("ignora claves basura (allowlist)", () => {
    expect(mensajeOkEnviosDesdeParams({ ok: "cualquier-cosa" })).toBeNull();
    expect(mensajeOkEnviosDesdeParams({})).toBeNull();
    expect(mensajeErrorEnviosDesdeParams({ error: "no-se-que" })).toBeNull();
    expect(mensajeErrorEnviosDesdeParams({})).toBeNull();
  });
});

/* ============================================================================
 * Echo-back del formulario
 * ==========================================================================*/

describe("echoClienteDesdeParams", () => {
  it("recupera lo tipeado para re-llenar el formulario", () => {
    expect(
      echoClienteDesdeParams({
        telefono: "866 123 4567",
        nombre: "María",
        direccion: "Calle X 119",
        notas: "entre López y Juárez",
      }),
    ).toEqual({
      telefono: "866 123 4567",
      nombre: "María",
      direccion: "Calle X 119",
      notas: "entre López y Juárez",
    });
  });

  it("sin parámetros vuelve todo vacío", () => {
    expect(echoClienteDesdeParams({})).toEqual({
      telefono: "",
      nombre: "",
      direccion: "",
      notas: "",
    });
  });

  it("recorta a los topes del zod (URL gigante no entra al render)", () => {
    const eco = echoClienteDesdeParams({
      nombre: "x".repeat(500),
      direccion: "y".repeat(2000),
    });
    expect(eco.nombre).toHaveLength(120);
    expect(eco.direccion).toHaveLength(300);
  });
});

describe("echoTarifasDesdeParams", () => {
  it("recupera los valores de tarifas", () => {
    expect(
      echoTarifasDesdeParams({
        precio_km: "12",
        cargo_base: "0",
        direccion_base: "Presidente Carranza 119",
      }),
    ).toEqual({
      precioKm: "12",
      cargoBase: "0",
      direccionBase: "Presidente Carranza 119",
    });
  });
});

/* ============================================================================
 * parseEnviosParams (searchParams propios del módulo)
 * ==========================================================================*/

describe("parseEnviosParams", () => {
  it("estado válido se respeta, basura cae al default (pendiente)", () => {
    expect(parseEnviosParams({ estado: "entregado" })).toEqual({
      estado: "entregado",
      q: "",
    });
    expect(parseEnviosParams({ estado: "cancelado" })).toEqual({
      estado: "cancelado",
      q: "",
    });
    expect(parseEnviosParams({ estado: "todas" })).toEqual({
      estado: "todas",
      q: "",
    });
    expect(parseEnviosParams({ estado: "borrador" })).toEqual({
      estado: "pendiente",
      q: "",
    });
    expect(parseEnviosParams({})).toEqual({ estado: "pendiente", q: "" });
  });

  it("q se trimea y recorta; sin q queda vacío", () => {
    expect(parseEnviosParams({ q: "  María  " })).toEqual({
      estado: "pendiente",
      q: "María",
    });
    expect(parseEnviosParams({ q: "x".repeat(200) }).q).toHaveLength(100);
    expect(parseEnviosParams({}).q).toBe("");
  });
});

/* ============================================================================
 * Gates de cotización (preview + guardar) y guards puros nuevos (Fase B)
 * ==========================================================================*/

describe("cotizarPreviewSchema / cotizacionSaveSchema", () => {
  it("cotizarPreviewSchema acepta cliente y dirección sanos (sin km)", () => {
    const resultado = cotizarPreviewSchema.parse({
      clienteId: UUID,
      direccion: "Calle X 119",
    });
    expect(resultado.direccion).toBe("Calle X 119");
  });

  it("cotizarPreviewSchema rechaza clienteId no UUID o dirección vacía", () => {
    expect(
      cotizarPreviewSchema.safeParse({ clienteId: "no", direccion: "X" })
        .success,
    ).toBe(false);
    expect(
      cotizarPreviewSchema.safeParse({ clienteId: UUID, direccion: "" })
        .success,
    ).toBe(false);
  });

  it("cotizacionSaveSchema acepta km ≥ 0 y rechaza negativos o fuera de tope", () => {
    expect(
      cotizacionSaveSchema.safeParse({ clienteId: UUID, direccion: "X", km: 3.7 })
        .success,
    ).toBe(true);
    expect(
      cotizacionSaveSchema.safeParse({ clienteId: UUID, direccion: "X", km: 0 })
        .success,
    ).toBe(true);
    expect(
      cotizacionSaveSchema.safeParse({ clienteId: UUID, direccion: "X", km: -1 })
        .success,
    ).toBe(false);
    expect(
      cotizacionSaveSchema.safeParse({ clienteId: UUID, direccion: "X", km: 10000 })
        .success,
    ).toBe(false);
  });
});

describe("esUuid", () => {
  it("acepta UUID y rechaza basura", () => {
    expect(esUuid(UUID)).toBe(true);
    expect(esUuid("12345678-1234-1234-1234-123456789012")).toBe(true);
    expect(esUuid("no-es-uuid")).toBe(false);
    expect(esUuid("")).toBe(false);
  });
});

describe("esCandidatoAmbiguo", () => {
  const limpio = { matchType: "exact", accuracy: "point", layer: "address" };

  it("un match limpio NO es ambiguo", () => {
    expect(esCandidatoAmbiguo(limpio)).toBe(false);
  });

  it("fallback, centroid o locality son ambiguos", () => {
    expect(esCandidatoAmbiguo({ ...limpio, matchType: "fallback" })).toBe(true);
    expect(esCandidatoAmbiguo({ ...limpio, accuracy: "centroid" })).toBe(true);
    expect(esCandidatoAmbiguo({ ...limpio, layer: "locality" })).toBe(true);
  });
});

describe("filtrarClientesPorNombre", () => {
  function clientesFixture() {
    return [
      mapRowToCliente(filaCliente),
      mapRowToCliente({
        ...filaCliente,
        id: "00000000-0000-0000-0000-000000000001",
        telefono: "8660000001",
        nombre: "Juana López",
      }),
    ];
  }

  it("sin búsqueda devuelve todo (copia nueva)", () => {
    expect(filtrarClientesPorNombre(clientesFixture(), "")).toHaveLength(2);
    expect(filtrarClientesPorNombre(clientesFixture(), "   ")).toHaveLength(2);
  });

  it("matchea sin acentos ni mayúsculas", () => {
    const resultado = filtrarClientesPorNombre(clientesFixture(), "juaNa");
    expect(resultado).toHaveLength(1);
    expect(resultado[0].nombre).toBe("Juana López");
  });

  it("sin coincidencias devuelve []", () => {
    expect(filtrarClientesPorNombre(clientesFixture(), "zzz")).toHaveLength(0);
  });
});

describe("clientesHref / cotizacionesHref", () => {
  it("clientesHref: sin búsqueda es la URL pelada; con búsqueda codifica %20", () => {
    expect(clientesHref("")).toBe("/admin/envios/clientes");
    expect(clientesHref("Maria Lopez")).toBe(
      "/admin/envios/clientes?q=Maria%20Lopez",
    );
  });

  it("cotizacionesHref: el default pendiente va pelado; el resto lleva estado", () => {
    expect(cotizacionesHref("pendiente")).toBe("/admin/envios/cotizaciones");
    expect(cotizacionesHref("entregado")).toBe(
      "/admin/envios/cotizaciones?estado=entregado",
    );
    expect(cotizacionesHref("todas")).toBe(
      "/admin/envios/cotizaciones?estado=todas",
    );
  });
});

describe("parseCotizacionResultado", () => {
  it("parsea km, costo y las banderas aviso/manual", () => {
    expect(
      parseCotizacionResultado({
        km: "3.7",
        costo: "44",
        aviso: "1",
        lugar: "Calle X",
        manual: "1",
      }),
    ).toEqual({ km: 3.7, costo: 44, aviso: true, lugar: "Calle X", manual: true });
  });

  it("basura cae a null/false sin error", () => {
    expect(parseCotizacionResultado({ km: "abc", costo: "-1", aviso: "si" })).toEqual({
      km: null,
      costo: null,
      aviso: false,
      lugar: "",
      manual: false,
    });
    expect(parseCotizacionResultado({})).toEqual({
      km: null,
      costo: null,
      aviso: false,
      lugar: "",
      manual: false,
    });
  });

  it("lugar se recorta a 200 caracteres", () => {
    expect(parseCotizacionResultado({ lugar: "x".repeat(500) }).lugar).toHaveLength(
      200,
    );
  });
});

/* ============================================================================
 * Guards y mapeos de filas (snake → camel)
 * ==========================================================================*/

const filaCliente = {
  id: UUID,
  telefono: "8661234567",
  nombre: "María",
  direccion: "Calle X 119",
  notas: "",
  created_at: "2026-11-04T12:00:00.000Z",
  updated_at: "2026-11-04T12:00:00.000Z",
};

const filaTarifas = {
  id: 1,
  precio_km: 12,
  cargo_base: 0,
  direccion_base: "Presidente Carranza 119, Frontera",
  updated_at: "2026-11-04T12:00:00.000Z",
};

const filaCotizacion = {
  id: UUID,
  cliente_id: UUID,
  direccion: "Calle X 119",
  km: 3.7,
  costo: 44,
  estado: "pendiente" as const,
  entregado_at: null,
  created_at: "2026-11-04T12:00:00.000Z",
};

describe("isClienteRow", () => {
  it("acepta una fila válida", () => {
    expect(isClienteRow(filaCliente)).toBe(true);
  });

  it("rechaza teléfonos que no son 10 dígitos o filas malformadas", () => {
    expect(isClienteRow({ ...filaCliente, telefono: "+52 866" })).toBe(false);
    expect(isClienteRow({ ...filaCliente, nombre: "" })).toBe(false);
    expect(isClienteRow({ ...filaCliente, direccion: "" })).toBe(false);
    expect(isClienteRow(null)).toBe(false);
  });
});

describe("isTarifasEnvioRow", () => {
  it("acepta una fila válida", () => {
    expect(isTarifasEnvioRow(filaTarifas)).toBe(true);
  });

  it("rechaza tarifas negativas o filas malformadas", () => {
    expect(isTarifasEnvioRow({ ...filaTarifas, precio_km: -1 })).toBe(false);
    expect(isTarifasEnvioRow({ ...filaTarifas, direccion_base: "" })).toBe(
      false,
    );
    expect(isTarifasEnvioRow(null)).toBe(false);
  });

  it("NO rechaza la fila por coordenadas ausentes o malformadas (se anulan en el mapeo)", () => {
    expect(isTarifasEnvioRow(filaTarifas)).toBe(true);
    expect(
      isTarifasEnvioRow({ ...filaTarifas, lat_base: "basura", lon_base: 999 }),
    ).toBe(true);
  });
});

describe("esLatitudBase / esLongitudBase", () => {
  it("aceptan números finitos dentro de rango", () => {
    expect(esLatitudBase(26.9172097)).toBe(true);
    expect(esLatitudBase(-90)).toBe(true);
    expect(esLatitudBase(90)).toBe(true);
    expect(esLongitudBase(-101.4583119)).toBe(true);
    expect(esLongitudBase(-180)).toBe(true);
    expect(esLongitudBase(180)).toBe(true);
  });

  it("rechazan null, strings, NaN, Infinity y rangos fuera", () => {
    expect(esLatitudBase(null)).toBe(false);
    expect(esLatitudBase("26.9")).toBe(false);
    expect(esLatitudBase(NaN)).toBe(false);
    expect(esLatitudBase(91)).toBe(false);
    expect(esLongitudBase(null)).toBe(false);
    expect(esLongitudBase("-101.45")).toBe(false);
    expect(esLongitudBase(Infinity)).toBe(false);
    expect(esLongitudBase(-181)).toBe(false);
  });
});

describe("isCotizacionRow", () => {
  it("acepta una fila válida (pendiente, sin entregado_at)", () => {
    expect(isCotizacionRow(filaCotizacion)).toBe(true);
  });

  it("acepta entregado_at como string (cuando está sellada)", () => {
    expect(
      isCotizacionRow({
        ...filaCotizacion,
        estado: "entregado",
        entregado_at: "2026-11-04T13:00:00.000Z",
      }),
    ).toBe(true);
  });

  it("rechaza estados inventados, km/costo negativos o filas malformadas", () => {
    expect(isCotizacionRow({ ...filaCotizacion, estado: "borrador" })).toBe(
      false,
    );
    expect(isCotizacionRow({ ...filaCotizacion, km: -1 })).toBe(false);
    expect(isCotizacionRow({ ...filaCotizacion, costo: -1 })).toBe(false);
    expect(isCotizacionRow(null)).toBe(false);
  });
});

describe("mapeos snake → camel", () => {
  it("mapRowToCliente conserva id, telefono y fechas", () => {
    expect(mapRowToCliente(filaCliente)).toEqual({
      id: UUID,
      telefono: "8661234567",
      nombre: "María",
      direccion: "Calle X 119",
      notas: "",
      createdAt: "2026-11-04T12:00:00.000Z",
      updatedAt: "2026-11-04T12:00:00.000Z",
    });
  });

  it("mapRowToTarifasEnvio mapea precioKm/cargoBase/direccionBase", () => {
    expect(mapRowToTarifasEnvio(filaTarifas)).toEqual({
      id: 1,
      precioKm: 12,
      cargoBase: 0,
      direccionBase: "Presidente Carranza 119, Frontera",
      latBase: null,
      lonBase: null,
      updatedAt: "2026-11-04T12:00:00.000Z",
    });
  });

  it("mapRowToTarifasEnvio conserva coordenadas exactas válidas", () => {
    expect(
      mapRowToTarifasEnvio({
        ...filaTarifas,
        lat_base: 26.9172097,
        lon_base: -101.4583119,
      }),
    ).toMatchObject({
      latBase: 26.9172097,
      lonBase: -101.4583119,
    });
  });

  it("mapRowToTarifasEnvio trata coordenadas malformadas como null", () => {
    expect(
      mapRowToTarifasEnvio({
        ...filaTarifas,
        lat_base: "26.9",
        lon_base: -101.4583119,
      }),
    ).toMatchObject({ latBase: null, lonBase: -101.4583119 });
    expect(
      mapRowToTarifasEnvio({
        ...filaTarifas,
        lat_base: 999,
        lon_base: -101.4583119,
      }),
    ).toMatchObject({ latBase: null, lonBase: -101.4583119 });
    expect(
      mapRowToTarifasEnvio({ ...filaTarifas, lat_base: 26.9, lon_base: -181 }),
    ).toMatchObject({ latBase: 26.9, lonBase: null });
  });

  it("mapRowToCotizacion mapea clienteId y entregadoAt null", () => {
    expect(mapRowToCotizacion(filaCotizacion)).toEqual({
      id: UUID,
      clienteId: UUID,
      direccion: "Calle X 119",
      km: 3.7,
      costo: 44,
      estado: "pendiente",
      entregadoAt: null,
      createdAt: "2026-11-04T12:00:00.000Z",
    });
  });
});

describe("límite de dominio Microsip", () => {
  it("las cotizaciones NO llevan columnas de productos ni totales", () => {
    // El contrato firmado: la cotización solo conoce el costo del ENVÍO.
    // El guard ni siquiera aceptaría una fila con esas claves (las ignora).
    const conTotales = { ...filaCotizacion, total: 999, productos: [] };
    expect(isCotizacionRow(conTotales)).toBe(true); // las ignora por completo
    expect(Object.keys(mapRowToCotizacion(conTotales))).toEqual([
      "id",
      "clienteId",
      "direccion",
      "km",
      "costo",
      "estado",
      "entregadoAt",
      "createdAt",
    ]);
  });
});
