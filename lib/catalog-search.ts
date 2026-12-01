import type { Categoria, Product } from "./types";

/**
 * Búsqueda pública del catálogo: funciones PURAS sobre la lista ya cargada
 * por lib/products.ts. No hay React, red ni consultas extra a Supabase.
 *
 * El contrato es deliberadamente independiente de lib/admin-filters.ts:
 * comparte la normalización NFD como filosofía, pero el público busca en
 * nombre, descripciones y nombre de categoría (NUNCA en slug), aplica AND
 * entre términos y ordena por relevancia con empates estables.
 */

/** Tope defensivo para una URL editada a mano. */
const SEARCH_MAX_CHARS = 100;

/** Minúsculas + NFD + strip de diacríticos: "sabila" encuentra "sábila". */
function normalizeSearchText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Parsea `q` con la misma tolerancia de parsePageParam: primer valor si el
 * parámetro viene repetido, trim y recorte a 100 caracteres. Vacío o basura
 * estructural (undefined / array vacío) significa "sin búsqueda"; nunca throw.
 */
export function parseCatalogQuery(
  value: string | string[] | undefined,
): string {
  const firstValue = Array.isArray(value) ? value[0] : value;
  return firstValue?.trim().slice(0, SEARCH_MAX_CHARS) ?? "";
}

/**
 * Prioridad del nombre: exacto > empieza con > contiene > otros campos.
 * Para una búsqueda de varios términos, un nombre que los contiene todos
 * también pertenece al tier "contiene", aunque no sean una frase contigua.
 */
function nameScore(name: string, query: string, terms: readonly string[]): number {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query) || terms.every((term) => name.includes(term))) {
    return 2;
  }
  return 3;
}

/**
 * Filtra y ordena una lista ya resuelta por la capa de datos.
 *
 * Cada término debe aparecer en ALGÚN campo buscable (AND), con substring
 * case-insensitive y sin diacríticos. Los campos son name, shortDescription,
 * description y el NOMBRE legible de la categoría; slug, price e image quedan
 * afuera a propósito. El desempate por índice conserva el orden curado original.
 *
 * Sin búsqueda devuelve la MISMA lista, sin copiar ni ordenar: el catálogo de
 * siempre conserva identidad, contenido y orden.
 */
export function searchCatalogProducts(
  products: readonly Product[],
  rawQuery: string,
  categorias: readonly Categoria[],
): readonly Product[] {
  const normalizedQuery = normalizeSearchText(parseCatalogQuery(rawQuery));
  if (normalizedQuery === "") return products;

  const terms = normalizedQuery.split(/\s+/);
  const query = terms.join(" ");
  const categoryNames = new Map(
    categorias.map((categoria) => [
      categoria.slug,
      normalizeSearchText(categoria.nombre),
    ]),
  );

  return products
    .map((product, index) => {
      const name = normalizeSearchText(product.name);
      return {
        product,
        index,
        name,
        fields: [
          name,
          normalizeSearchText(product.shortDescription),
          normalizeSearchText(product.description),
          categoryNames.get(product.category) ?? "",
        ],
      };
    })
    .filter(({ fields }) =>
      terms.every((term) => fields.some((field) => field.includes(term))),
    )
    .sort(
      (a, b) =>
        nameScore(a.name, query, terms) - nameScore(b.name, query, terms) ||
        a.index - b.index,
    )
    .map(({ product }) => product);
}
