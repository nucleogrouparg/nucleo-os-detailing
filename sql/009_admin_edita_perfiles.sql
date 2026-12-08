-- ============================================================
-- Nucleo OS Detailing · schema 009
-- sql/001 solo le dio a admin SELECT sobre profiles (para evitar abrir de
-- más mientras no hacía falta escribir). Para System → Usuarios y accesos
-- hace falta que admin pueda cambiar el role de alguien (ej. promover a
-- admin) — user_clients ya tenía "for all" para admin, así que asignar/
-- desasignar cliente ya andaba.
-- ============================================================

drop policy if exists "admin edita perfiles" on public.profiles;
create policy "admin edita perfiles" on public.profiles
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

notify pgrst, 'reload schema';
