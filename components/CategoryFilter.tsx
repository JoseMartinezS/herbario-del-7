import Link from "next/link";
import { estiloDeCategoria } from "@/lib/categories";
import type { Categoria } from "@/lib/types";

/**
 * Filtro de catálogo por categoría: píldoras-enlace (server-side, cero JS).
 *
 * Cada chip es un `<Link>` porque navega a una vista distinta de la URL
 * (guideline: el estado vive en el query param `?categoria=`), y el chip
 * activo marca `aria-current="page"`. El focus-visible lo resuelve el
 * outline terracota global de globals.css; el tinte del chip activo sale
 * de estiloDeCategoria (el mismo lenguaje cromático de los badges de
 * familia de ProductCard).
 */

/** Entrada de categoría con conteo (forma de getCategoriesWithCounts). */
interface CategoryFilterOption {
  category: string;
  name: string;
  count: number;
}

interface CategoryFilterProps {
  /** Categoría activa; `null` significa “Todas”. */
  active: string | null;
  /** Categorías con al menos un producto. */
  options: CategoryFilterOption[];
  /** Total del catálogo, para el conteo del chip “Todas”. */
  totalCount: number;
  /** Categorías vigentes: el tinte del chip activo (estiloDeCategoria). */
  categorias: readonly Categoria[];
  /** Búsqueda vigente: viaja en cada chip y cambiar de familia vuelve a página 1. */
  query: string;
}

/** Base común de cada chip: mismo grosor de borde activo/inactivo para
    que el cambio de tinte no mueva el layout. */
const CHIP_BASE =
  "inline-flex items-center gap-2 rounded-full border-2 px-4 py-2 text-sm transition-colors motion-reduce:transition-none";

/** Chip inactivo: neutro sobre crema, se enciende al dorado en hover. */
const CHIP_IDLE =
  "border-sand/80 bg-white/70 font-medium text-green-800/75 hover:border-gold-400 hover:bg-white hover:text-green-800";

/** Conteo pequeño alineado (tabular para que las cifras no bailen). */
function ChipCount({ count }: { count: number }) {
  return (
    <span className="text-xs font-semibold leading-none tabular-nums opacity-70">
      {count}
    </span>
  );
}

/** URL sin page: refinar una búsqueda siempre arranca en la primera página. */
function categoryHref(category: string | null, query: string): string {
  const base = category === null ? "/catalogo" : `/catalogo?categoria=${category}`;
  if (query === "") return base;
  return `${base}${category === null ? "?" : "&"}q=${encodeURIComponent(query)}`;
}

export default function CategoryFilter({
  active,
  options,
  totalCount,
  categorias,
  query,
}: CategoryFilterProps) {
  return (
    <nav aria-label="Filtrar catálogo por categoría">
      <ul className="flex flex-wrap gap-2.5">
        <li>
          <Link
            href={categoryHref(null, query)}
            aria-current={active === null ? "page" : undefined}
            className={
              active === null
                ? `${CHIP_BASE} border-green-700 bg-green-700 font-semibold text-cream`
                : `${CHIP_BASE} ${CHIP_IDLE}`
            }
          >
            Todas
            <ChipCount count={totalCount} />
          </Link>
        </li>
        {options.map(({ category, name, count }) => {
          const isActive = active === category;
          return (
            <li key={category}>
              <Link
                href={categoryHref(category, query)}
                aria-current={isActive ? "page" : undefined}
                className={
                  isActive
                    ? `${CHIP_BASE} ${estiloDeCategoria(categorias, category)} font-semibold`
                    : `${CHIP_BASE} ${CHIP_IDLE}`
                }
              >
                {name}
                <ChipCount count={count} />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
