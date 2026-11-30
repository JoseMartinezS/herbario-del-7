import { expect, test } from "@playwright/test";

/**
 * Panel admin (F2.2): protección con middleware + Supabase Auth, y el
 * aviso de sesión cerrada por inactividad (Polish del panel).
 *
 * CI corre esta suite SIN credenciales reales y SIN env vars de Supabase:
 * el middleware es fail-closed, así que sin sesión (con o sin config) el
 * redirect a /admin/login se cumple igual. El login con credenciales
 * reales queda como SMOKE TEST DEL DUEÑO: se activa solo si el entorno
 * tiene ADMIN_EMAIL y ADMIN_PASSWORD (ver el último test).
 */

test.describe("Panel admin (protegido)", () => {
  test("GET /admin sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    // Sin maxRedirects: 0 el contexto seguiría el redirect y veríamos el
    // 200 final; acá queremos ver el redirect DEL PORTERO tal cual es.
    const respuesta = await request.get("/admin", { maxRedirects: 0 });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
    // El redirect SIN sesión no lleva ?expired: ese aviso es exclusivo de
    // la expiración por inactividad (regresión del Polish del panel).
    expect(respuesta.headers()["location"]).not.toContain("expired=");
  });

  test("GET /admin/productos/nuevo sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    const respuesta = await request.get("/admin/productos/nuevo", {
      maxRedirects: 0,
    });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
    // El portero preserva la ruta original en ?next para volver tras el login.
    expect(respuesta.headers()["location"]).toContain(
      "next=%2Fadmin%2Fproductos%2Fnuevo",
    );
  });

  test("GET /admin/productos/<id> sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    // Cualquier id (ni siquiera UUID): el portero frena antes de que la
    // ruta exista como página.
    const respuesta = await request.get(
      "/admin/productos/00000000-0000-0000-0000-000000000000",
      { maxRedirects: 0 },
    );
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
  });

  test("GET /admin/categorias sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    // F2.5: la gestión de familias es parte del panel — mismo portero,
    // mismo contrato (fail-closed con o sin env vars de Supabase).
    const respuesta = await request.get("/admin/categorias", {
      maxRedirects: 0,
    });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
  });

  test("GET /admin/categorias/<slug> sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    // Cualquier slug (no tiene que existir): el portero frena antes de
    // que la página se renderice.
    const respuesta = await request.get("/admin/categorias/cualquier-slug", {
      maxRedirects: 0,
    });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
  });

  test("GET /admin/envios sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    // Fase B: el módulo de envíos es parte del panel — mismo portero, mismo
    // contrato (fail-closed con o sin env vars de Supabase).
    const respuesta = await request.get("/admin/envios", { maxRedirects: 0 });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
  });

  test("GET /admin/envios/clientes sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    const respuesta = await request.get("/admin/envios/clientes", {
      maxRedirects: 0,
    });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
  });

  test("GET /admin/envios/tarifas sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    const respuesta = await request.get("/admin/envios/tarifas", {
      maxRedirects: 0,
    });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
  });

  test("GET /admin/envios/cotizaciones sin sesión responde 307 hacia /admin/login", async ({
    request,
  }) => {
    const respuesta = await request.get("/admin/envios/cotizaciones", {
      maxRedirects: 0,
    });
    expect(respuesta.status()).toBe(307);
    expect(respuesta.headers()["location"]).toContain("/admin/login");
  });

  test("el redirect preserva la ruta original en ?next para volver tras el login", async ({
    page,
  }) => {
    await page.goto("/admin");
    // page.goto siguió el 307: terminamos en la puerta.
    await expect(page).toHaveURL(/\/admin\/login/);
    const url = new URL(page.url());
    expect(url.searchParams.get("next")).toBe("/admin");
    await expect(
      page.getByRole("heading", { level: 1, name: "Entrar al panel" }),
    ).toBeVisible();
  });

  test("GET /admin/login responde 200 con el formulario de acceso", async ({
    page,
  }) => {
    const respuesta = await page.goto("/admin/login");
    expect(respuesta?.status()).toBe(200);
    await expect(page.getByLabel("Correo electrónico")).toBeVisible();
    await expect(page.getByLabel("Contraseña")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Entrar" }),
    ).toBeEnabled();
  });

  test("GET /admin/login?expired=1 responde 200 con el aviso de inactividad", async ({
    page,
  }) => {
    // Lo que ve el dueño cuando el middleware cierra su sesión tras 5 horas
    // sin tocar el panel: la puerta con un aviso amable arriba del form.
    const respuesta = await page.goto("/admin/login?expired=1");
    expect(respuesta?.status()).toBe(200);
    await expect(
      page.getByText("Tu sesión se cerró por inactividad. Vuelve a entrar para continuar."),
    ).toBeVisible();
    // El aviso no estorba el flujo: el form sigue ahí, operativo.
    await expect(page.getByLabel("Correo electrónico")).toBeVisible();
    await expect(page.getByRole("button", { name: "Entrar" })).toBeEnabled();
  });

  test("el aviso de inactividad solo aparece con expired=1 exacto (basura no avisa)", async ({
    page,
  }) => {
    // Cualquier valor raro en ?expired= es ruido de URL, no un aviso.
    await page.goto("/admin/login?expired=sesion");
    await expect(
      page.getByText(/se cerró por inactividad/i),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Entrar" })).toBeEnabled();
  });

  test("las páginas de admin se marcan noindex para buscadores", async ({
    page,
  }) => {
    // La puerta es lo único servible sin sesión; el interior hereda el
    // mismo noindex en sus metadatos (y robots.txt lo bloquea aparte).
    await page.goto("/admin/login");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
    );
  });

  test("la puerta no muestra registro ni recuperación de contraseña", async ({
    page,
  }) => {
    await page.goto("/admin/login");
    // Una sola cuenta, creada desde el dashboard de Supabase (README).
    await expect(
      page.getByRole("link", { name: /registr|contraseña|recuper/i }),
    ).toHaveCount(0);
  });
});

/**
 * SMOKE TEST DEL DUEÑO (no corre en CI): login real contra Supabase Auth,
 * la LISTA del catálogo en el interior, un vistazo al formulario de
 * edición y cierre de sesión.
 *
 * Para correrlo localmente (con las env vars de Supabase activas en
 * .env.local y el dev server de Playwright):
 *
 *   $env:ADMIN_EMAIL = "la cuenta del dashboard"
 *   $env:ADMIN_PASSWORD = "su contraseña"
 *   npx playwright test tests/e2e/admin.spec.ts
 *
 * La cuenta es la única que existe: la creada en el dashboard de Supabase
 * (Authentication → Users). Si ese usuario no tiene el email confirmado,
 * el login falla con "Email not confirmed" — el fix también es desde el
 * dashboard (ver README, sección "Panel de administración").
 *
 * DELIBERADAMENTE READ-ONLY (F2.3): .env.local apunta al MISMO proyecto
 * de Supabase que sirve el sitio en producción, así que un smoke que
 * cree/edite/retire productos escribiría en la base del sitio real (y
 * crear una ficha de prueba dejaría una fila para siempre: el borrado
 * físico no existe en esta fase). El CRUD completo queda como checklist
 * manual del dueño (documentada en el README); acá se valida que el
 * panel carga: lista, botón de crear y formulario de edición prefilled.
 */
const emailAdmin = process.env.ADMIN_EMAIL;
const passwordAdmin = process.env.ADMIN_PASSWORD;

test.describe("Smoke del dueño: login real (requiere credenciales)", () => {
  test.skip(
    !emailAdmin || !passwordAdmin,
    "requiere ADMIN_EMAIL y ADMIN_PASSWORD en el entorno",
  );

  test("entrar con la cuenta real, ver la lista del panel, abrir una ficha y cerrar sesión", async ({
    page,
  }) => {
    await page.goto("/admin/login");
    await page
      .getByLabel("Correo electrónico")
      .fill(emailAdmin ?? "");
    await page.getByLabel("Contraseña").fill(passwordAdmin ?? "");
    await page.getByRole("button", { name: "Entrar" }).click();

    // Interior post-login (F2.3): saludo + lista del catálogo.
    await expect(
      page.getByRole("heading", { level: 1, name: "Panel de administración" }),
    ).toBeVisible();
    await expect(page.getByText(emailAdmin ?? "")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Nuevo producto" }),
    ).toBeVisible();

    // La lista muestra las fichas del catálogo (15 líneas sembradas).
    await expect(
      page.getByRole("link", { name: /^Editar / }).first(),
    ).toBeVisible();

    // Abrir la primera ficha: el formulario llega prefilled con su nombre.
    await page.getByRole("link", { name: /^Editar / }).first().click();
    await expect(page).toHaveURL(/\/admin\/productos\//);
    await expect(
      page.getByRole("heading", { level: 1, name: "Editar producto" }),
    ).toBeVisible();
    const primerNombre = await page
      .getByRole("textbox", { name: "Nombre" })
      .inputValue();
    expect(primerNombre.length).toBeGreaterThan(0);

    // Volver y cerrar sesión: a la puerta, y la sesión quedó muerta.
    await page.getByRole("link", { name: "Volver al panel" }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(page).toHaveURL(/\/admin\/login/);
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/login/);
  });
});
