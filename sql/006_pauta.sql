-- ============================================================
-- Nucleo OS Detailing · schema 006
-- Config de Pauta por cliente. El split mensajes/reels NO va fijo en el
-- código: cada cliente puede tener su propio reparto (decisión de Nahuel,
-- 07/12/2026 — en Nucleo OS es 80/20 fijo, acá es el default, no la regla).
--
-- Las métricas reales (gasto, mensajes, costo por mensaje) y el resumen en
-- criollo (etiqueta Rinde/En prueba/Revisar/Apagado + recomendación) se
-- traen de la API de Meta directamente, no de Metricool — quedan para una
-- tabla aparte cuando se conecte la cuenta real. Esta es solo la config.
-- ============================================================

create table if not exists public.pauta_config (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null unique references public.clients(id) on delete cascade,
  objetivo              text not null default 'mensajes' check (objetivo in ('mensajes')),
  presupuesto_diario    numeric(12,2),
  costo_objetivo_mensaje numeric(12,2),
  pct_mensajes          integer not null default 80 check (pct_mensajes between 0 and 100),
  pct_reels             integer not null default 20 check (pct_reels between 0 and 100),
  zona_radio_km         integer,
  meta_ad_account_id    text,
  meta_page_id          text,
  created_at            timestamptz default now(),
  updated_at            timestamptz default now(),
  constraint pauta_config_split_100 check (pct_mensajes + pct_reels = 100)
);

alter table public.pauta_config enable row level security;

drop policy if exists "admin lee y escribe pauta_config" on public.pauta_config;
create policy "admin lee y escribe pauta_config" on public.pauta_config
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "cliente lee su pauta_config" on public.pauta_config;
create policy "cliente lee su pauta_config" on public.pauta_config
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = pauta_config.client_id and uc.user_id = auth.uid())
  );

notify pgrst, 'reload schema';
