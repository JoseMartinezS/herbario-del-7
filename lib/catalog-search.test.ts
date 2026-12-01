import { describe, expect, it } from "vitest";
import { parseCatalogQuery, searchCatalogProducts } from "./catalog-search";
import type { Categoria, Product } from "./types";

/** Funciones puras: fixtures planos del seed, cero React y cero red. */
const CATEGORIAS: readonly Categoria[] = [
  {
    slug: "sahumerios-e-inciensos",
    nombre: "Sahumerios e Inciensos",
    descripcion: "Resinas e inciensos del mostrador.",
    posicion: 1,
  },
  {
    slug: "aguas-y-riegos",
    nombre: "Aguas y riegos",
    descripcion: "Aguas y preparados de limpieza.",
    posicion: 2,
  },
  {
    slug: "cuidado-personal",
    nombre: "Cuidado personal",
    descripcion: "Productos de tocador.",
    posicion: 3,
  },
];

function producto(overrides: Partial<Product> & Pick<Product, "name">): Product {
  return {
    slug: "producto-de-prueba",
    shortDescription: "",
    description: "",
    category: "sahumerios-e-inciensos",
    price: null,
    image: "/images/products/producto-de-prueba.jpg",
    ...overrides,
  };
}

const PRODUCTOS_SEMILLA: readonly Product[] = [
  producto({
    slug: "copal-blanco",
    name: "Copal para Sahumerio",
    shortDescription: "Copal en grano para sahumerios y ceremonias.",
    description: "Resina ceremonial para sahumar espacios.",
  }),
  producto({
    slug: "lagrimas-de-maria",
    name: "Lágrimas de María",
    shortDescription: "Resina de lágrimas de María para protección.",
    description: "Resina aromática de la tradición devocional mexicana.",
  }),
  producto({
    slug: "banos-espirituales",
    name: "Baños Espirituales",
    shortDescription: "Baños espirituales preparados para despojar.",
    description: "Se preparan con hierbas, esencias y flores.",
    category: "aguas-y-riegos",
  }),
  producto({
    slug: "shampoos-y-acondicionadores",
    name: "Shampoos y Acondicionadores",
    shortDescription: "Productos de hierbas para el cuidado del cabello.",
    description: "Fórmulas de sábila, romero y otras plantas clásicas.",
    category: "cuidado-personal",
  }),
];

function nombres(products: readonly Product[]): string[] {
  return products.map((product) => product.name);
}

describe("parseCatalogQuery", () => {
  it("sin parámetro, vacío o solo espacios devuelve búsqueda vacía", () => {
    expect(parseCatalogQuery(undefined)).toBe("");
    expect(parseCatalogQuery("")).toBe("");
    expect(parseCatalogQuery("   \t  ")).toBe("");
    expect(parseCatalogQuery([])).toBe("");
  });

  it("recorta los extremos y usa el primer valor repetido", () => {
    expect(parseCatalogQuery("  Lágrimas de María  ")).toBe(
      "Lágrimas de María",
    );
    expect(parseCatalogQuery(["copal", "baños"])).toBe("copal");
    expect(parseCatalogQuery(["", "copal"])).toBe("");
  });

  it("recorta la entrada a 100 caracteres después del trim", () => {
    expect(parseCatalogQuery(`  ${"a".repeat(120)}  `)).toBe("a".repeat(100));
  });
});

describe("searchCatalogProducts", () => {
  it("sin q devuelve la lista intacta, con la misma identidad y orden", () => {
    expect(searchCatalogProducts(PRODUCTOS_SEMILLA, "", CATEGORIAS)).toBe(
      PRODUCTOS_SEMILLA,
    );
    expect(searchCatalogProducts(PRODUCTOS_SEMILLA, "   ", CATEGORIAS)).toBe(
      PRODUCTOS_SEMILLA,
    );
    expect(nombres(searchCatalogProducts(PRODUCTOS_SEMILLA, "", CATEGORIAS))).toEqual(
      nombres(PRODUCTOS_SEMILLA),
    );
  });

  it("pliega diacríticos y mayúsculas: sabila encuentra sábila", () => {
    expect(nombres(searchCatalogProducts(PRODUCTOS_SEMILLA, "SABILA", CATEGORIAS))).toEqual([
      "Shampoos y Acondicionadores",
    ]);
    expect(
      nombres(searchCatalogProducts(PRODUCTOS_SEMILLA, "lagrimas maria", CATEGORIAS)),
    ).toEqual(["Lágrimas de María"]);
  });

  it("exige todos los términos (AND), aunque estén en campos distintos", () => {
    expect(nombres(searchCatalogProducts(PRODUCTOS_SEMILLA, "copal sahumerio", CATEGORIAS))).toEqual([
      "Copal para Sahumerio",
    ]);
    expect(nombres(searchCatalogProducts(PRODUCTOS_SEMILLA, "baños flores", CATEGORIAS))).toEqual([
      "Baños Espirituales",
    ]);
    expect(searchCatalogProducts(PRODUCTOS_SEMILLA, "copal baños", CATEGORIAS)).toEqual([]);
  });

  it("ordena por nombre exacto, prefijo, contenido y descripción", () => {
    const products = [
      producto({
        name: "Resina ceremonial",
        description: "Se usa con copal en las ceremonias.",
      }),
      producto({ name: "Resina de Copal Blanca" }),
      producto({ name: "Copal para Sahumerio" }),
      producto({ name: "copal" }),
    ];

    expect(nombres(searchCatalogProducts(products, "COPAL", CATEGORIAS))).toEqual([
      "copal",
      "Copal para Sahumerio",
      "Resina de Copal Blanca",
      "Resina ceremonial",
    ]);
  });

  it("mantiene el orden original cuando dos resultados empatan", () => {
    const products = [
      producto({ name: "Copal en grano" }),
      producto({ name: "Copal para Sahumerio" }),
      producto({ name: "Copal blanco" }),
    ];

    expect(nombres(searchCatalogProducts(products, "copal", CATEGORIAS))).toEqual([
      "Copal en grano",
      "Copal para Sahumerio",
      "Copal blanco",
    ]);
  });

  it("busca por nombre legible de categoría, pero nunca por slug", () => {
    const porCategoria = producto({
      slug: "resina-neutra",
      name: "Resina neutra",
      description: "Texto sin la familia del producto.",
    });
    expect(
      searchCatalogProducts([porCategoria], "Sahumerios e Inciensos", CATEGORIAS),
    ).toEqual([porCategoria]);

    const soloSlug = producto({
      slug: "copal-escondido",
      name: "Resina neutra",
      category: "cuidado-personal",
    });
    expect(searchCatalogProducts([soloSlug], "copal", CATEGORIAS)).toEqual([]);
  });
});
