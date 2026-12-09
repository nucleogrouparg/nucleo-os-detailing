-- ============================================================
-- Nucleo OS Detailing · schema 016
-- El monto de costos fijos mensuales (sql/012) queda sin contexto de a qué
-- corresponde (alquiler, sueldos, etc.). Se suma una etiqueta libre, de texto,
-- para anotarlo. La política de update ya cubre toda la fila de clients, no
-- hace falta una policy nueva.
-- ============================================================

alter table public.clients add column if not exists costos_fijos_categoria text;

notify pgrst, 'reload schema';
