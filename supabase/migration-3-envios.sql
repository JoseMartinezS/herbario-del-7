-- ============================================================================
-- Herbario Del 7 — Migración 3: envíos a domicilio (Fase A)
-- ============================================================================
--
-- QUÉ HACE ESTE ARCHIVO (en orden):
--   1. Crea la tabla `public.clientes`: el directorio de clientes del
--      envío a domicilio. Llave natural de búsqueda = teléfono (10
--      dígitos MX, normalizado y único).
--   2. Crea la tabla `public.tarifas_envio`: configuración de UNA fila
--      (id = 1 fijo) con el precio por km, el cargo base y la dirección
--      base del dueño. Es "la palanca" que edita el panel.
--   3. Crea la tabla `public.cotizaciones`: el historial de cotizaciones
--      con SNAPSHOT de la dirección al momento de cotizar. NUNCA lleva
--      productos, totales ni pagos: ese es territorio de Microsip.
--   4. Activa Row Level Security en las tres. ES LA PRIMERA FAMILIA DEL
--      REPO SIN política anónima: teléfono + nombre + dirección son datos
--      personales, así que solo los usuarios con sesión leen/escriben.
--   5. Siembra la fila única de tarifas_envio con la dirección base
--      firmada por el dueño (Presidente Carranza 119, Frontera, Coahuila).
--
-- CÓMO CORRERLO (el dueño, una sola vez por base):
--   Dashboard de Supabase → tu proyecto → SQL Editor → New query →
--   pegar TODO este archivo → Run. Duración: segundos.
--   Correrlo DESPUÉS de supabase/migration.sql y de
--   supabase/migration-2-categorias.sql (así las tres tablas viven juntas
--   en la misma base). No depende de datos de esas dos, pero el dueño las
--   corre en orden para tener un solo punto de partida.
--
-- ES IDEMPOTENTE: se puede correr más de una vez sin romper nada
--   (if not exists / on conflict do nothing / drop policy if exists).
--   Re-correrlo NO actualiza datos existentes: un cliente o una tarifa
--   editada a mano en el dashboard no se toca (mismo criterio que
--   migration.sql y migration-2).
--
-- POR QUÉ RLS SIN POLÍTICA ANÓNIMA (decisión de diseño, firmada):
--   products y categories son catálogo PÚBLICO: el sitio las lee sin
--   login (to anon, authenticated). Estas tres NO: guardan teléfonos,
--   nombres y direcciones de clientes. Con RLS activado y SIN política
--   para `anon`, la key pública no lee NADA por defecto — el panel
--   administra con sesión, y el público jamás ve un dato personal.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Directorio de clientes
-- ----------------------------------------------------------------------------
create table if not exists public.clientes (
  id uuid primary key default gen_random_uuid(),
  -- Teléfono normalizado a 10 dígitos (MX): sin lada, sin +52, sin
  -- espacios ni guiones. Es la llave natural del flujo "teléfono →
  -- cliente" (el dueño atiende por WhatsApp y arranca por el número).
  telefono text not null unique
    check (telefono ~ '^[0-9]{10}$'),
  -- Nombre como lo dice el cliente (puede ser solo el de pila).
  nombre text not null,
  -- Dirección de entrega (calle y número). Es la dirección VIGENTE del
  -- cliente; la cotización guarda su propia copia (snapshot).
  direccion text not null,
  -- Notas libres del barrio: "entre qué calles", referencias para el
  -- repartidor. Vacío por defecto — la mayoría no tiene.
  notas text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.clientes is
  'Directorio de clientes del envío a domicilio. La llave natural de búsqueda es el teléfono (10 dígitos MX normalizados, único). Solo el panel autenticado lo lee: son datos personales.';

comment on column public.clientes.telefono is
  'Teléfono normalizado a 10 dígitos (sin lada ni +52). Único: un teléfono identifica a un cliente.';

comment on column public.clientes.notas is
  'Referencias del barrio ("entre qué calles", puntos de referencia). Libre, vacío por defecto.';

-- ----------------------------------------------------------------------------
-- 2. Tarifas de envío (configuración de UNA fila)
-- ----------------------------------------------------------------------------
create table if not exists public.tarifas_envio (
  -- Fila única por construcción: id siempre 1. El panel edita esta fila
  -- y nadie más — no hay "varias tarifas", es la palanca del dueño.
  id integer primary key default 1
    check (id = 1),
  -- Precio por kilómetro recorrido (pesos). El costo del envío es
  -- max(cargo_base, km × precio_km).
  precio_km numeric(6,2) not null
    check (precio_km >= 0),
  -- Cargo base en pesos: el piso que cobra el dueño por salir a repartir,
  -- sin importar lo cerca que quede el cliente.
  cargo_base numeric(6,2) not null default 0
    check (cargo_base >= 0),
  -- Dirección base del dueño (origen del viaje). Se geocodifica para
  -- medir los kilómetros al domicilio del cliente.
  direccion_base text not null,
  updated_at timestamptz not null default now()
);

comment on table public.tarifas_envio is
  'Configuración de envío de UNA fila (id = 1 fijo): precio por km, cargo base y dirección base del dueño. Es la palanca que edita el panel.';

comment on column public.tarifas_envio.direccion_base is
  'Dirección base del dueño (origen del viaje). Se usa para medir los kilómetros de cada cotización.';

-- ----------------------------------------------------------------------------
-- 3. Cotizaciones (historial de envíos cotizados)
-- ----------------------------------------------------------------------------
create table if not exists public.cotizaciones (
  id uuid primary key default gen_random_uuid(),
  -- Cliente de la cotización. ON DELETE CASCADE: si el dueño borra un
  -- cliente, sus cotizaciones caen con él (el historial es de la persona,
  -- no un archivo independiente).
  cliente_id uuid not null references public.clientes (id) on delete cascade,
  -- Dirección SNAPSHOT al momento de cotizar: si el cliente cambia su
  -- dirección después, la cotización conserva la de entonces (el costo
  -- depende de ESA distancia, no de la dirección vigente hoy).
  direccion text not null,
  -- Kilómetros recorridos (origen base → domicilio), con 2 decimales.
  km numeric(8,2) not null
    check (km >= 0),
  -- Costo del envío en pesos (max(cargo_base, km × precio_km), redondeado
  -- a pesos enteros por la app). Solo el COSTO DEL ENVÍO: el total de la
  -- venta vive en Microsip y jamás entra acá.
  costo numeric(10,2) not null
    check (costo >= 0),
  -- Ciclo de vida de la cotización. Nace 'pendiente' (adenda firmada);
  -- el dueño la pasa a 'entregado' o 'cancelado' desde el panel.
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'entregado', 'cancelado')),
  -- Marca de cuándo se marcó como entregada (null hasta ese momento).
  entregado_at timestamptz null,
  created_at timestamptz not null default now()
);

comment on table public.cotizaciones is
  'Historial de cotizaciones de envío. Guarda la dirección como SNAPSHOT al cotizar y SOLO el costo del envío: productos, totales y pagos viven en Microsip (límite de dominio firmado) y jamás entran acá.';

comment on column public.cotizaciones.direccion is
  'Dirección de entrega tal como se cotizó (snapshot). No cambia si el cliente edita su dirección después.';

comment on column public.cotizaciones.estado is
  'Ciclo de vida: pendiente (nace así), entregado o cancelado.';

comment on column public.cotizaciones.entregado_at is
  'Timestamp de cuándo se marcó entregada; null mientras no lo esté.';

-- ----------------------------------------------------------------------------
-- 4. Row Level Security: autenticado SOLO (sin política anónima)
--    Teléfono + nombre + dirección = datos personales. La key anon del
--    sitio NO lee nada de estas tablas; la escritura y la lectura son
--    exclusivas del panel (sesión iniciada). Misma forma de política que
--    migration.sql, pero con `to authenticated` y SIN el par anon.
-- ----------------------------------------------------------------------------

-- 4.1 clientes
alter table public.clientes enable row level security;

drop policy if exists "clientes_select_autenticado" on public.clientes;
create policy "clientes_select_autenticado"
  on public.clientes
  for select
  to authenticated
  using (true);

drop policy if exists "clientes_insert_autenticado" on public.clientes;
create policy "clientes_insert_autenticado"
  on public.clientes
  for insert
  to authenticated
  with check (true);

drop policy if exists "clientes_update_autenticado" on public.clientes;
create policy "clientes_update_autenticado"
  on public.clientes
  for update
  to authenticated
  using (true)
  with check (true);

drop policy if exists "clientes_delete_autenticado" on public.clientes;
create policy "clientes_delete_autenticado"
  on public.clientes
  for delete
  to authenticated
  using (true);

-- 4.2 tarifas_envio
alter table public.tarifas_envio enable row level security;

drop policy if exists "tarifas_envio_select_autenticado" on public.tarifas_envio;
create policy "tarifas_envio_select_autenticado"
  on public.tarifas_envio
  for select
  to authenticated
  using (true);

drop policy if exists "tarifas_envio_insert_autenticado" on public.tarifas_envio;
create policy "tarifas_envio_insert_autenticado"
  on public.tarifas_envio
  for insert
  to authenticated
  with check (true);

drop policy if exists "tarifas_envio_update_autenticado" on public.tarifas_envio;
create policy "tarifas_envio_update_autenticado"
  on public.tarifas_envio
  for update
  to authenticated
  using (true)
  with check (true);

drop policy if exists "tarifas_envio_delete_autenticado" on public.tarifas_envio;
create policy "tarifas_envio_delete_autenticado"
  on public.tarifas_envio
  for delete
  to authenticated
  using (true);

-- 4.3 cotizaciones
alter table public.cotizaciones enable row level security;

drop policy if exists "cotizaciones_select_autenticado" on public.cotizaciones;
create policy "cotizaciones_select_autenticado"
  on public.cotizaciones
  for select
  to authenticated
  using (true);

drop policy if exists "cotizaciones_insert_autenticado" on public.cotizaciones;
create policy "cotizaciones_insert_autenticado"
  on public.cotizaciones
  for insert
  to authenticated
  with check (true);

drop policy if exists "cotizaciones_update_autenticado" on public.cotizaciones;
create policy "cotizaciones_update_autenticado"
  on public.cotizaciones
  for update
  to authenticated
  using (true)
  with check (true);

drop policy if exists "cotizaciones_delete_autenticado" on public.cotizaciones;
create policy "cotizaciones_delete_autenticado"
  on public.cotizaciones
  for delete
  to authenticated
  using (true);

-- ----------------------------------------------------------------------------
-- 5. Semilla: la fila única de tarifas. precio_km y cargo_base arrancan
--    en los valores firmados (12.00 por km, sin cargo base) y la
--    dirección base es la del dueño. on conflict (id) do nothing: si la
--    fila ya existe (o el dueño ya editó la tarifa), no se toca.
-- ----------------------------------------------------------------------------
insert into public.tarifas_envio
  (id, precio_km, cargo_base, direccion_base)
values
  (1, 12.00, 0.00, 'Presidente Carranza 119, Guadalupe Borja, Frontera, Coahuila, México')
on conflict (id) do nothing;
