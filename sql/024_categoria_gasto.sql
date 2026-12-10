-- ============================================================
-- Nucleo OS Detailing · schema 024
-- Categorías fijas de gasto. Hasta ahora `categoria` era 100% texto libre
-- (motivo de por qué se cargó, ej. "Alquiler de diciembre"). Esto suma un
-- campo aparte, de un set cerrado, para que todo gasto quede clasificado
-- igual sin importar quién lo carga (el panel o el bot) — `categoria` sigue
-- siendo el motivo, `categoria_gasto` es el balde fijo.
-- ============================================================

alter table public.movimientos_negocio
  add column if not exists categoria_gasto text
  check (categoria_gasto in ('Alquiler y Servicio', 'Sueldos', 'Publicidad', 'Insumos', 'Extras'));

alter table public.gastos_fijos
  add column if not exists categoria_gasto text
  check (categoria_gasto in ('Alquiler y Servicio', 'Sueldos', 'Publicidad', 'Insumos', 'Extras'));

notify pgrst, 'reload schema';
