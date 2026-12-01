import Link from "next/link";

/**
 * Mini-nav del panel (B4): una fila de chips 0-JS con las tres secciones.
 *
 * Reutiliza el mismo lenguaje de píldoras que los chips de filtros del panel
 * (CLASE_CHIP de app/admin/page.tsx): activa verde sólido, inactiva quieta
 * que se enciende al dorado en hover. La sección actual se marca con
 * `aria-current="page"` (y el verde sólido) — sin JS, sin estado local: cada
 * chip es un <Link> común.
 */

const SECCIONES = [
  { href: "/admin", seccion: "catalogo", etiqueta: "Catálogo" },
  { href: "/admin/categorias", seccion: "categorias", etiqueta: "Categorías" },
  { href: "/admin/envios", seccion: "envios", etiqueta: "Envíos" },
] as const;

/** Identificador de sección, para marcar el chip activo desde cada página. */
export type SeccionAdminNav = (typeof SECCIONES)[number]["seccion"];

const CLASE_CHIP =
  "inline-flex min-w-0 touch-manipulation items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm transition-colors";

function claseChip(activo: boolean): string {
  return activo
    ? `${CLASE_CHIP} border-green-700 bg-green-700 font-semibold text-white`
    : `${CLASE_CHIP} border-sand bg-white font-medium text-green-800 hover:border-gold-400 hover:bg-gold-50`;
}

export default function AdminNav({ seccion }: { seccion?: SeccionAdminNav }) {
  return (
    <nav aria-label="Secciones del panel" className="flex flex-wrap gap-2">
      {SECCIONES.map((item) => {
        const activo = item.seccion === seccion;
        return (
          <Link
            key={item.seccion}
            href={item.href}
            aria-current={activo ? "page" : undefined}
            className={claseChip(activo)}
          >
            {item.etiqueta}
          </Link>
        );
      })}
    </nav>
  );
}
