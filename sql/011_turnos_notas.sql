-- ============================================================
-- Nucleo OS Detailing · schema 011
-- Un turno sin teléfono nunca crea ni vincula un cliente (ver
-- api/_lib/telefono.js) — pero el nombre con el que se cargó no tiene por
-- qué perderse. "notas" es texto libre, nunca identidad: no se usa para
-- matchear ni se muestra como si fuera un cliente confirmado.
-- ============================================================

alter table public.turnos add column if not exists notas text;

notify pgrst, 'reload schema';
