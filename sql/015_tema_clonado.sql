-- ============================================================
-- Nucleo OS Detailing · schema 015
-- RDETAIL pidió clonar el diseño completo de su panel viejo (tipografía
-- condensada, el guión rojo "—" antes de cada título, tarjetas más rectas),
-- no solo el color. Esto es un paso más fuerte que color_primario/secundario
-- (sql/014), así que va atrás de su propia bandera: si tema_clonado es
-- false, el cliente sigue viendo nuestra tipografía/forma de tarjeta de
-- siempre aunque tenga color propio. Opt-in, cliente por cliente.
-- ============================================================

alter table public.clients
  add column if not exists tema_clonado boolean not null default false;

update public.clients
  set tema_clonado = true
  where id = '2ac7e34e-6f65-4d86-9baf-9394fe1f7c05'; -- RDETAIL

notify pgrst, 'reload schema';
