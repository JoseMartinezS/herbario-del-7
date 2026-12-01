/**
 * Formateo de fechas para el panel de administración de envíos.
 *
 * La zona horaria va FIJA a "America/Monterrey" (Coahuila, México, UTC-6 sin
 * DST desde 2022): los valores se guardan en `timestamptz` (UTC) y Vercel
 * corre serverless en UTC, así que si no clavamos la zona el panel muestra
 * TODO 6 horas adelantado. No "simplificar" quitando `timeZone`.
 */
export function formatoFecha(iso: string): string {
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) {
    return iso;
  }
  return fecha.toLocaleString("es-MX", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Monterrey",
  });
}
