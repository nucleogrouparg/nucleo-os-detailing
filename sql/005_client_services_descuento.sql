-- ============================================================
-- Nucleo OS Detailing · schema 005
-- Descuento por servicio: la landing y el formulario de turno tienen que
-- mostrar el mismo precio final, que sale de acá — nunca se carga el
-- descuento a mano en dos lugares.
-- ============================================================

alter table public.client_services
  add column if not exists descuento_pct numeric(5,2) not null default 0 check (descuento_pct >= 0 and descuento_pct <= 100);

notify pgrst, 'reload schema';
