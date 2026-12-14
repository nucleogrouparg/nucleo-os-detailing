-- ============================================================
-- Vidriera de Marketing: el tablero de la pestaña Marketing deja de ser
-- un Kanban propio (nadie lo usaba, content_pieces acá siempre quedó en
-- 0) y pasa a mostrar, de solo lectura, lo que ya existe en Nucleo OS
-- (el sistema de contenido real, con IA/Drive/Metricool, otro proyecto
-- de Supabase). Subir y producir sigue pasando únicamente allá.
--
-- marketing_client_id guarda el id de `clients` DEL OTRO proyecto
-- (nucleo-os) que corresponde a este cliente. No es FK (otra base) y
-- queda null hasta que un admin lo carga a mano, una vez por cliente,
-- desde Editar cliente.
-- ============================================================

alter table public.clients
  add column if not exists marketing_client_id uuid;
