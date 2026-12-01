-- ============================================================================
-- Herbario Del 7 — Migración 4: coordenadas exactas de la base de envíos
-- ============================================================================
--
-- QUÉ HACE ESTE ARCHIVO:
--   1. Agrega a `public.tarifas_envio` dos columnas NULAS: `lat_base` y
--      `lon_base` (numeric(9,6)) — las coordenadas EXACTAS del negocio del
--      dueño, tomadas de Google Maps. La base deja de depender del
--      geocodificador: el origen de TODA ruta pasa a ser un punto fijo, no
--      la suerte de geocodificar un texto de dirección.
--   2. Siembra (idempotente) la fila única id = 1 con esas coordenadas:
--      lat 26.9172097, lon -101.4583119 (Presidente Carranza 119, CP 25680,
--      Frontera, Coahuila).
--
-- CÓMO CORRERLO (el dueño, una sola vez por base):
--   Dashboard de Supabase → tu proyecto → SQL Editor → New query →
--   pegar TODO este archivo → Run. Duración: segundos.
--   Correrlo DESPUÉS de supabase/migration-3-envios.sql (agrega columnas a
--   `tarifas_envio`, que esa migración crea).
--
-- ES IDEMPOTENTE: se puede correr más de una vez sin romper nada
--   (add column if not exists / update condicional). Re-correrlo NO pisa
--   una coordenada que el dueño haya editado a mano: el UPDATE solo corre
--   si la columna está todavía vacía (mismo criterio que las migraciones
--   anteriores).
--
-- POR QUÉ COORDENADAS Y NO TEXTO (decisión de diseño, firmada):
--   La dirección de texto ("Presidente Carranza 119, …") la resuelve
--   Pelias/OpenRouteService y el resultado es "lo que el geocoder cree",
--   no el negocio real: en el smoke el pin de la base aterrizó en un punto
--   equivocado. Guardando lat/lon exactos, la base es DETERMINISTA y el
--   cálculo de TODA ruta arranca del punto correcto, sin depender de una
--   API ni de la suerte de un string. La dirección de texto sigue viviendo
--   en `direccion_base` como registro humano, pero ya NO se geocodifica
--   cuando hay coordenadas (el motor las prefiere).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Columnas de coordenadas (nulas: sin ellas, el motor geocodifica la
--    dirección como antes — el despliegue no rompe si todavía no se siembran).
-- ----------------------------------------------------------------------------
alter table public.tarifas_envio
  add column if not exists lat_base numeric(9,6)
    check (lat_base is null or (lat_base >= -90 and lat_base <= 90)),
  add column if not exists lon_base numeric(9,6)
    check (lon_base is null or (lon_base >= -180 and lon_base <= 180));

comment on column public.tarifas_envio.lat_base is
  'Latitud exacta del negocio (base de TODA ruta). Nula = se geocodifica la dirección de texto. La base NO se geocodifica cuando hay coordenadas.';

comment on column public.tarifas_envio.lon_base is
  'Longitud exacta del negocio (base de TODA ruta). Nula = se geocodifica la dirección de texto. La base NO se geocodifica cuando hay coordenadas.';

-- ----------------------------------------------------------------------------
-- 2. Semilla idempotente: las coordenadas exactas del dueño (Google Maps).
--    El UPDATE solo toca la fila si la coordenada está vacía, así que no
--    pisa una edición a mano (mismo criterio que las migraciones anteriores).
-- ----------------------------------------------------------------------------
update public.tarifas_envio
set
  lat_base = 26.9172097,
  lon_base = -101.4583119
where id = 1
  and (lat_base is null or lon_base is null);
