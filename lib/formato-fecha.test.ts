import { describe, expect, it } from "vitest";
import { formatoFecha } from "./formato-fecha";

/**
 * El helper clava la zona a America/Monterrey (UTC-6): un timestamp UTC de la
 * madrugada del 1/12 debe renderizarse como la noche del 30/11. Si se pierde
 * el `timeZone`, el panel corre en UTC y adelanta todo 6 horas.
 *
 * Se afirma sobre el día/mes y la hora local (no el año, cuyo ancho "26" vs
 * "2026" varía entre versiones de ICU) para que el test sea determinista en
 * cualquier máquina, esté o no en UTC.
 */
describe("formatoFecha", () => {
  it("ancla la fecha a America/Monterrey y no a UTC", () => {
    // 2026-12-01T04:01Z → en Monterrey es 2026-11-30 22:01 (10:01 p.m.).
    const resultado = formatoFecha("2026-12-01T04:01:00Z");

    expect(resultado).toContain("30/11");
    expect(resultado).toContain("10:01");
    expect(resultado).not.toContain("1/12");
    expect(resultado).not.toContain("4:01");
  });

  it("devuelve el valor tal cual si no es una fecha válida", () => {
    expect(formatoFecha("no-es-fecha")).toBe("no-es-fecha");
  });
});
