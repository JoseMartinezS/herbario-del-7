import { describe, expect, it } from "vitest";
import {
  clienteCreateSchema,
  cotizacionCreateSchema,
  echoClienteDesdeParams,
  echoTarifasDesdeParams,
  esEstadoCotizacion,
  isClienteRow,
  isCotizacionRow,
  isTarifasEnvioRow,
  mapRowToCliente,
  mapRowToCotizacion,
  mapRowToTarifasEnvio,
  mensajeErrorEnviosDesdeParams,
  mensajeOkEnviosDesdeParams,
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

  it("cualquier otro código o ausente → no-guardado", () => {
    expect(traducirErrorEnvio({ code: "23503" })).toBe("no-guardado");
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
  it("estado válido se respeta, basura cae a todas", () => {
    expect(parseEnviosParams({ estado: "entregado" })).toEqual({
      estado: "entregado",
    });
    expect(parseEnviosParams({ estado: "borrador" })).toEqual({
      estado: "todas",
    });
    expect(parseEnviosParams({})).toEqual({ estado: "todas" });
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
      updatedAt: "2026-11-04T12:00:00.000Z",
    });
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
