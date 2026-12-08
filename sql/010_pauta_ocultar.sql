-- ============================================================
-- Nucleo OS Detailing · schema 010
-- Desde System → Pauta, Núcleo tiene que poder ocultar campañas o
-- conjuntos de anuncios puntuales (de prueba, viejos, etc.) sin que eso
-- afecte lo que ve el cliente en su propio panel — por eso vive en
-- pauta_config (que ya es admin-only para escribir) y no se borra nada de
-- Meta, solo se deja de mostrar acá.
-- ============================================================

alter table public.pauta_config
  add column if not exists oculto_campanias jsonb not null default '[]'::jsonb,
  add column if not exists oculto_conjuntos  jsonb not null default '[]'::jsonb;

notify pgrst, 'reload schema';
