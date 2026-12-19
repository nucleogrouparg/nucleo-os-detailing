-- ============================================================
-- Nucleo OS Detailing · schema 031
-- Fase 1 de la migración del pipeline de contenido (Drive + Metricool)
-- desde Nucleo OS hacia acá, para centralizar a los clientes de
-- detailing (piloto: RDETAIL). Solo esquema -- la automatización en sí
-- (carpetas de Drive, programación en Metricool, cron jobs) se porta en
-- fases siguientes.
--
-- 1) Reemplaza el `content_pieces` viejo (sql/004_marketing.sql): era el
--    tablero propio de Marketing, nunca se usó (confirmado -- la pestaña
--    siempre mostró 0, y el frontend que le escribía ya no corre en
--    main). Se dropea entero -- no hay filas reales que migrar acá
--    adentro; lo que sí hay que migrar es el contenido real, que vive en
--    Nucleo OS y se trae aparte, por cliente, en una fase posterior.
-- 2) Crea el `content_pieces` real, mismo shape que ya tiene Nucleo OS
--    (9 etapas del pipeline, Metricool, Drive) para poder portar su
--    lógica sin tener que traducir columnas.
-- 3) Crea `drive_folders`, cache de rutas ya resueltas (mismo uso que en
--    Nucleo OS: evita preguntarle a Drive en cada request y resuelve la
--    carrera de dos requests creando la misma carpeta a la vez).
-- 4) Suma a `clients` las columnas que necesita la automatización.
--
-- RLS: solo admin por ahora (public.is_admin(), mismo patrón que el
-- resto del repo). Nada de policy para "dueño ve sus piezas" todavía --
-- no hay portal de cliente construido sobre esta tabla, y ya tuvimos un
-- incidente (sql/012/030) por dejar una policy viva para una pantalla
-- que ya no existe. Se agrega cuando el portal de aprobación del cliente
-- esté construido, no antes.
-- ============================================================

drop policy if exists "admin maneja todas las piezas" on public.content_pieces;
drop policy if exists "cliente ve sus piezas" on public.content_pieces;
drop table if exists public.content_pieces;

create table public.content_pieces (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.clients(id) on delete cascade,

  title        text not null,
  copy_body    text,
  hashtags     text,
  platform     text check (platform in (
                 'ig_post', 'ig_reel', 'ig_story',
                 'linkedin', 'facebook',
                 'tiktok', 'youtube_short'
               )),
  status       text not null default 'idea' check (status in (
                 'idea', 'production', 'internal_review', 'corrections',
                 'rev_corrections', 'client_review', 'approved',
                 'scheduled', 'published'
               )),
  corrections_notes  text,
  corrections_origen text check (corrections_origen is null or corrections_origen in ('cliente', 'nucleo')),

  scheduled_for      timestamptz,
  published_at       timestamptz,

  asset_url          text,
  asset_portada_url  text,
  slides_count       integer not null default 1,
  slides             jsonb not null default '[]'::jsonb,
  production_brief   jsonb not null default '{}'::jsonb,
  metrics            jsonb,

  metricool_post_id   text,
  metricool_status    text,
  metricool_error     text,
  metricool_synced_at timestamptz,

  drive_pieza_folder_id     text,
  drive_pieza_folder_url    text,
  drive_crudo_folder_id     text,
  drive_crudo_folder_url    text,
  drive_editado_folder_id   text,
  drive_editado_folder_url  text,
  drive_ruta                text,
  drive_nombre              text,
  drive_editado_file_id     text,
  drive_portada_file_id     text,
  drive_origen_folder_id    text,
  drive_error               text,

  created_at   timestamptz default now(),
  updated_at   timestamptz default now()
);

create index on public.content_pieces (client_id);
create index on public.content_pieces (client_id, status);
create index on public.content_pieces (scheduled_for);
create index on public.content_pieces (client_id, metricool_status);
create unique index on public.content_pieces (drive_origen_folder_id) where drive_origen_folder_id is not null;

alter table public.content_pieces enable row level security;

create policy "admin maneja todas las piezas" on public.content_pieces
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

create table public.drive_folders (
  id         bigserial primary key,
  path       text not null unique,
  folder_id  text not null,
  folder_url text,
  created_at timestamptz not null default now()
);

alter table public.drive_folders enable row level security;
-- Sin policies a propósito: cache interno, solo lo toca el service role
-- desde el backend (mismo patrón que client_credenciales, sql/0xx).

alter table public.clients
  add column if not exists metricool_blog_id text,
  add column if not exists metricool_redes text[],
  add column if not exists drive_estructura boolean not null default false,
  add column if not exists drive_root_folder_id text,
  add column if not exists drive_root_folder_url text;

notify pgrst, 'reload schema';
