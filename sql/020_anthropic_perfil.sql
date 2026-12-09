-- ============================================================
-- Nucleo OS Detailing · schema 020
-- El checkbox "Ya creé el perfil de Anthropic" (sql/019) quedaba sin forma
-- de saber A CUÁL perfil se refiere. Esto suma el nombre/etiqueta de ese
-- perfil o API key tal como se lo puso en la Consola de Anthropic (ej.
-- "rdetail-prod") — no es un secreto, solo sirve para poder identificarlo
-- a simple vista el día que se arme el tablero de costos de IA por cliente.
-- La key real NUNCA va acá.
-- ============================================================

alter table public.clients
  add column if not exists anthropic_perfil_nombre text;

notify pgrst, 'reload schema';
