-- ============================================================
-- Nucleo OS Detailing · schema 004
-- Marketing: ideas, producción y aprobación de contenido, por cliente.
-- Mismo espíritu que el Content Center de Nucleo OS, acotado a lo que
-- necesita este sistema.
-- ============================================================

create table if not exists public.content_pieces (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.clients(id) on delete cascade,
  tipo         text not null check (tipo in ('reel', 'flyer', 'carrusel', 'historia', 'video')),
  titulo       text not null,
  etapa        text not null default 'para_hacer' check (etapa in ('para_hacer', 'en_produccion', 'para_revisar', 'listo', 'publicado')),
  estado_detalle text, -- libre: "Waiting Recording", "Pending Approval", "Programado", etc. para mostrar en el tablero
  asignado_a   uuid references public.profiles(id) on delete set null,
  fecha_publicacion date,
  created_at   timestamptz default now(),
  updated_at   timestamptz default now()
);
create index if not exists idx_content_pieces_client on public.content_pieces(client_id, etapa);

alter table public.content_pieces enable row level security;

drop policy if exists "admin maneja todas las piezas" on public.content_pieces;
create policy "admin maneja todas las piezas" on public.content_pieces
  for all to authenticated using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  ) with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );

drop policy if exists "cliente ve sus piezas" on public.content_pieces;
create policy "cliente ve sus piezas" on public.content_pieces
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = content_pieces.client_id and uc.user_id = auth.uid())
  );

notify pgrst, 'reload schema';
