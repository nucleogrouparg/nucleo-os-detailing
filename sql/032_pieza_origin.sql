-- ============================================================
-- El buzón de crudo (VIDEOS MEGACRUDOS, ver api/_lib/drive-buzon.js) crea
-- piezas directo desde una carpeta que alguien dejó en Drive, sin pasar por
-- ningún formulario. `origin` distingue esas ('team', nace sin que nadie
-- haya cargado nada en el panel) de las que sí se van a cargar desde un
-- panel más adelante ('client') -- mismo campo que ya usa Nucleo OS.
-- ============================================================

alter table public.content_pieces
  add column if not exists origin text not null default 'team'
    check (origin in ('team', 'client'));
