import type { Metadata } from "next";
import Link from "next/link";
import { BUSINESS } from "@/content/business";
import { getCategoryList, nombreDeCategoria } from "@/lib/categories";
import { parseCatalogQuery, searchCatalogProducts } from "@/lib/catalog-search";
import type { Categoria } from "@/lib/types";
import {
  getCategoriesWithCounts,
  getProducts,
  getProductsByCategory,
} from "@/lib/products";
import CategoryFilter from "@/components/CategoryFilter";
import Paginacion from "@/components/Paginacion";
import ProductCard from "@/components/ProductCard";
import SprigDivider from "@/components/SprigDivider";
import {
  buildPageHref,
  CATALOGO_POR_PAGINA,
  paginar,
  parsePageParam,
} from "@/lib/pagination";

/**
 * F2.5: la descripción deriva de la lista VIGENTE de familias (generateMetadata
 * puede hacer await): nunca queda una enumeración hardcodeada desactualizada,
 * y los nombres reales de las familias siguen siendo las palabras clave de
 * SEO local que siempre fueron.
 */
function descripcionDeCatalogo(categorias: readonly Categoria[]): string {
  const familias = new Intl.ListFormat("es-MX", {
    style: "long",
    type: "conjunction",
  }).format(
    categorias.map((categoria) => categoria.nombre.toLocaleLowerCase("es-MX")),
  );
  return `Catálogo de Herbario Del 7: ${familias}. Con asesoría tradicional en Frontera, Coahuila.`;
}

interface CatalogoPageProps {
  searchParams: Promise<{
    categoria?: string | string[];
    page?: string | string[];
    q?: string | string[];
  }>;
}

export async function generateMetadata({
  searchParams,
}: CatalogoPageProps): Promise<Metadata> {
  const [{ q: rawQuery }, categorias] = await Promise.all([
    searchParams,
    getCategoryList(),
  ]);
  const query = parseCatalogQuery(rawQuery);
  const descripcion = descripcionDeCatalogo(categorias);
  return {
    title: "Catálogo",
    description: descripcion,
    openGraph: {
      title: "Catálogo | Herbario Del 7",
      description: descripcion,
      url: "/catalogo",
    },
    ...(query !== ""
      ? {
          alternates: { canonical: "/catalogo" },
          robots: { index: false, follow: true },
        }
      : {}),
  };
}

/**
 * ISR: regenera la página cada hora para reflejar cambios del catálogo (en
 * modo Supabase) sin redeployar; en F2.3 pasará a revalidación bajo
 * demanda. Nota: esta página lee `searchParams` (el filtro por categoría),
 * así que Next la renderiza por request y este revalidate queda declarado
 * para cuando el filtro se mueva a cliente.
 */
export const revalidate = 3600;

/**
 * Valida el query param `categoria` contra la lista VIGENTE de categorías
 * (F2.5: llegó como parámetro porque ya no hay enum compilado que la
 * reemplace). Acepta `string | string[]` (si el parámetro se repite en la
 * URL llega como arreglo) y degrada a “Todas” ante cualquier valor
 * inválido, vacío o desconocido.
 */
function parseCategory(
  value: string | string[] | undefined,
  categorias: readonly Categoria[],
): string | null {
  if (typeof value !== "string") return null;
  return categorias.some((categoria) => categoria.slug === value)
    ? value
    : null;
}

export default async function CatalogoPage({
  searchParams,
}: CatalogoPageProps) {
  const { categoria, page, q: rawQuery } = await searchParams;
  const categorias = await getCategoryList();
  const active = parseCategory(categoria, categorias);
  const query = parseCatalogQuery(rawQuery);

  const allProducts = await getProducts();
  const categoriesWithCounts = await getCategoriesWithCounts();
  const categoryProducts = active
    ? await getProductsByCategory(active)
    : allProducts;

  // Composición firmada: categoría → q → paginación. Sin q no se ejecuta
  // ninguna búsqueda y products conserva la lista y el orden de siempre.
  const products =
    query !== ""
      ? searchCatalogProducts(categoryProducts, query, categorias)
      : categoryProducts;

  // Los chips refinan la búsqueda: sus conteos se calculan sobre TODOS los
  // resultados de q, no sobre la categoría activa ni sobre el catálogo global.
  const searchResults =
    query !== ""
      ? searchCatalogProducts(allProducts, query, categorias)
      : allProducts;
  const categoryOptions =
    query !== ""
      ? categoriesWithCounts.map((option) => ({
          ...option,
          count: searchResults.filter(
            (product) => product.category === option.category,
          ).length,
        }))
      : categoriesWithCounts;

  // Paginación (18 por página): el catálogo actual aún no llega a dos
  // páginas, así que el nav no se renderiza (null) — esto prepara el
  // crecimiento sin mostrar controles vacíos. El clamp vive dentro de
  // paginar: un ?page=99 renderiza la última página real, y tocar un
  // chip de categoría vuelve a la página 1 (los chips arman su URL sin
  // page, convención no-defaults).
  const { itemsPagina, totalPaginas, paginaActual } = paginar(
    products,
    parsePageParam(page),
    CATALOGO_POR_PAGINA,
  );

  const countLabel =
    query !== ""
      ? `${products.length} ${
          products.length === 1 ? "producto" : "productos"
        } para «${query}»${
          active ? ` en ${nombreDeCategoria(categorias, active)}` : ""
        }`
      : active
        ? `${products.length} ${
            products.length === 1 ? "producto" : "productos"
          } en ${nombreDeCategoria(categorias, active)}`
        : `${products.length} ${
            products.length === 1 ? "producto" : "productos"
          }`;

  const catalogBaseHref = active
    ? `/catalogo?categoria=${active}`
    : "/catalogo";
  const paginationBaseHref =
    query !== ""
      ? `${catalogBaseHref}${active ? "&" : "?"}q=${encodeURIComponent(query)}`
      : catalogBaseHref;

  return (
    <>
      <header className="mx-auto max-w-6xl px-4 pb-8 pt-10 sm:px-6 sm:pt-14 lg:px-8">
        <h1 className="font-display text-4xl font-semibold tracking-tight text-balance text-green-800 sm:text-5xl">
          Catálogo del herbolario
        </h1>
        <p className="mt-4 max-w-2xl text-pretty text-lg leading-relaxed text-green-800/80">
          La vitrina del mostrador ordenada por los rincones de la casa.
          Filtra por categoría o recorre todo de corrido.
        </p>
      </header>

      <section className="mx-auto max-w-6xl px-4 pb-14 sm:px-6 sm:pb-16 lg:px-8 lg:pb-20">
        <SprigDivider className="w-full" />

        <form
          method="get"
          action="/catalogo"
          role="search"
          className="mt-8 flex flex-col gap-3 sm:flex-row"
        >
          <label htmlFor="q-catalogo" className="sr-only">
            Buscar en el catálogo
          </label>
          <input
            id="q-catalogo"
            name="q"
            type="search"
            autoComplete="off"
            inputMode="search"
            enterKeyHint="search"
            placeholder="Buscar en el mostrador…"
            defaultValue={query}
            className="h-10 min-w-0 flex-1 rounded-full border border-sand bg-white px-4 text-base text-green-900 transition-colors placeholder:text-green-800/70 focus:border-green-600"
          />
          {active ? (
            <input type="hidden" name="categoria" value={active} />
          ) : null}
          <button
            type="submit"
            className="inline-flex h-10 shrink-0 touch-manipulation items-center justify-center rounded-full border border-green-300 bg-transparent px-5 text-sm font-semibold text-green-800 transition-colors hover:border-green-400 hover:bg-green-50"
          >
            Buscar
          </button>
        </form>

        <div className="mt-8">
          <CategoryFilter
            active={active}
            options={categoryOptions}
            totalCount={searchResults.length}
            categorias={categorias}
            query={query}
          />
        </div>

        <p className="mt-6 text-sm font-medium text-green-800/70">
          {countLabel}
        </p>

        {products.length > 0 ? (
          <ul className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {itemsPagina.map((product) => (
              <li key={product.slug} className="h-full">
                <ProductCard product={product} categorias={categorias} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-8 rounded-2xl border border-dashed border-sand bg-white/50 px-6 py-14 text-center sm:py-16">
            <p className="font-display text-xl font-semibold text-green-800">
              {query !== ""
                ? `No encontramos «${query}» en el mostrador`
                : active
                  ? "Esta familia está en descanso"
                  : "El mostrador está en reposición"}
            </p>
            <p className="mx-auto mt-3 max-w-md text-pretty text-sm leading-relaxed text-green-800/70">
              {query !== ""
                ? "Prueba con otra palabra o escríbenos: puede que lo tengamos en el mostrador aunque todavía no esté publicado."
                : active
                  ? `Por ahora no hay productos publicados en ${nombreDeCategoria(categorias, active)}. Vuelve pronto: el mostrador se surte seguido.`
                  : "Por ahora no hay productos publicados. Escríbenos por WhatsApp si buscas algo en particular y te decimos qué hay en mostrador."}
            </p>
            {query !== "" ? (
              <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-3">
                <a
                  href={BUSINESS.whatsapp.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-base font-semibold text-green-800 underline decoration-gold-500 decoration-2 underline-offset-[6px] transition-colors hover:text-green-700"
                >
                  Preguntar por WhatsApp
                </a>
                <Link
                  href="/catalogo"
                  className="text-base font-semibold text-green-800 underline decoration-gold-500 decoration-2 underline-offset-[6px] transition-colors hover:text-green-700"
                >
                  Ver todo el catálogo
                </Link>
              </div>
            ) : (
              <p className="mt-6">
                {active ? (
                  <Link
                    href="/catalogo"
                    className="text-base font-semibold text-green-800 underline decoration-gold-500 decoration-2 underline-offset-[6px] transition-colors hover:text-green-700"
                  >
                    Ver todo el catálogo
                  </Link>
                ) : (
                  <a
                    href={BUSINESS.whatsapp.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-base font-semibold text-green-800 underline decoration-gold-500 decoration-2 underline-offset-[6px] transition-colors hover:text-green-700"
                  >
                    Preguntar por WhatsApp
                  </a>
                )}
              </p>
            )}
          </div>
        )}

        {/* La base preserva categoría + q; page viaja solo desde la 2. */}
        <Paginacion
          paginaActual={paginaActual}
          totalPaginas={totalPaginas}
          buildHref={(p) => buildPageHref(paginationBaseHref, p)}
          className="mt-10"
        />
      </section>
    </>
  );
}
