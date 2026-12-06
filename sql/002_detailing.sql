-- ============================================================
-- Nucleo OS Detailing · schema 002
-- Servicios, reservas, el embudo de leads y la caja del negocio del cliente.
--
-- Todas las escrituras de estas tablas pasan por la API (service role),
-- nunca directo desde el panel del cliente: ahí es donde vive la lógica de
-- matching por teléfono (ver api/_lib/telefono.js) que decide a qué lead y
-- turno corresponde cada carga. El panel del cliente solo LEE, filtrado por
-- client_id via user_clients.
-- ============================================================

-- El precio puede variar por tipo de vehículo (RDETAIL: auto vs. camioneta),
-- y un servicio sin precio fijo ("a consultar") deja ambos en null.
-- La capacidad NO va acá: no es por servicio, es un cupo compartido del
-- local entero (ver clients.cupo_simultaneo) — RDETAIL atiende 3 vehículos
-- al mismo tiempo sin importar qué servicio sea cada uno.
create table if not exists public.client_services (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients(id) on delete cascade,
  nombre         text not null,
  precio_auto      numeric(12,2),
  precio_camioneta numeric(12,2),
  duracion_min   integer not null default 60,
  requiere_sena  boolean not null default true,
  activo         boolean not null default true,
  created_at     timestamptz default now()
);
create index if not exists idx_client_services_client on public.client_services(client_id);

-- El embudo: consulta → presupuesto → turno → cliente. Identidad SIEMPRE por
-- teléfono normalizado, nunca por nombre (dos cargas del mismo cliente con
-- nombre distinto no deben crear dos leads).
create table if not exists public.crm_leads (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references public.clients(id) on delete cascade,
  telefono     text not null,
  nombre       text,
  etapa        text not null default 'consulta' check (etapa in ('consulta', 'presupuesto', 'turno', 'cliente')),
  campos_extra jsonb not null default '{}'::jsonb,
  created_at   timestamptz default now(),
  updated_at   timestamptz default now(),
  unique (client_id, telefono)
);
create index if not exists idx_crm_leads_client_tel on public.crm_leads(client_id, telefono);

create table if not exists public.turnos (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients(id) on delete cascade,
  servicio_id    uuid references public.client_services(id) on delete set null,
  crm_lead_id    uuid references public.crm_leads(id) on delete set null,
  fecha_hora     timestamptz not null,
  vehiculo       jsonb not null default '{}'::jsonb, -- {tipo, marca, modelo, patente}
  estado         text not null default 'pendiente' check (estado in ('pendiente', 'confirmado', 'completado', 'cancelado')),
  origen         text not null default 'manual' check (origen in ('bot', 'manual')),
  match_tipo     text not null default 'sin_vincular' check (match_tipo in ('exacto', 'heuristico', 'sin_vincular')),
  precio_acordado numeric(12,2) not null,
  created_at     timestamptz default now(),
  updated_at     timestamptz default now()
);
create index if not exists idx_turnos_client_fecha on public.turnos(client_id, fecha_hora);
create index if not exists idx_turnos_lead on public.turnos(crm_lead_id);

-- Caja del NEGOCIO DEL CLIENTE (lo que factura el lavadero). No confundir
-- con la facturación de Núcleo (sql/003): son cosas distintas a propósito.
create table if not exists public.movimientos_negocio (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id) on delete cascade,
  turno_id    uuid references public.turnos(id) on delete set null,
  crm_lead_id uuid references public.crm_leads(id) on delete set null,
  tipo        text not null check (tipo in ('ingreso', 'gasto')),
  monto       numeric(12,2) not null check (monto >= 0),
  categoria   text,
  fecha       date not null default current_date,
  match_tipo  text not null default 'sin_vincular' check (match_tipo in ('exacto', 'heuristico', 'sin_vincular')),
  created_at  timestamptz default now()
);
create index if not exists idx_movimientos_client_fecha on public.movimientos_negocio(client_id, fecha);
create index if not exists idx_movimientos_turno on public.movimientos_negocio(turno_id);

-- El saldo de un turno NUNCA se guarda: se calcula como
--   precio_acordado - suma(ingresos de movimientos_negocio vinculados).
-- Esta vista es la única fuente de verdad para "sin seña / señado / pagado".
create or replace view public.turnos_saldo as
select
  t.id as turno_id,
  t.client_id,
  t.crm_lead_id,
  t.fecha_hora,
  t.precio_acordado,
  coalesce(sum(m.monto) filter (where m.tipo = 'ingreso'), 0) as pagado,
  t.precio_acordado - coalesce(sum(m.monto) filter (where m.tipo = 'ingreso'), 0) as saldo,
  case
    when coalesce(sum(m.monto) filter (where m.tipo = 'ingreso'), 0) <= 0 then 'sin_sena'
    when coalesce(sum(m.monto) filter (where m.tipo = 'ingreso'), 0) < t.precio_acordado then 'senado'
    else 'pagado'
  end as estado_pago
from public.turnos t
left join public.movimientos_negocio m on m.turno_id = t.id
group by t.id, t.client_id, t.crm_lead_id, t.fecha_hora, t.precio_acordado;

-- ---------- RLS ----------
-- Lectura: admin ve todo; cliente ve solo lo suyo via user_clients.
-- Escritura: solo service role (desde la API) — sin policy "for insert/update"
-- para 'authenticated', así una sesión de cliente no puede escribir directo.

alter table public.client_services enable row level security;
alter table public.crm_leads enable row level security;
alter table public.turnos enable row level security;
alter table public.movimientos_negocio enable row level security;

drop policy if exists "admin lee y escribe client_services" on public.client_services;
create policy "admin lee y escribe client_services" on public.client_services
  for all to authenticated using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  ) with check (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );
drop policy if exists "cliente lee sus servicios" on public.client_services;
create policy "cliente lee sus servicios" on public.client_services
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = client_services.client_id and uc.user_id = auth.uid())
  );

drop policy if exists "admin lee todos los leads" on public.crm_leads;
create policy "admin lee todos los leads" on public.crm_leads
  for select to authenticated using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );
drop policy if exists "cliente lee sus leads" on public.crm_leads;
create policy "cliente lee sus leads" on public.crm_leads
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = crm_leads.client_id and uc.user_id = auth.uid())
  );

drop policy if exists "admin lee todos los turnos" on public.turnos;
create policy "admin lee todos los turnos" on public.turnos
  for select to authenticated using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );
drop policy if exists "cliente lee sus turnos" on public.turnos;
create policy "cliente lee sus turnos" on public.turnos
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = turnos.client_id and uc.user_id = auth.uid())
  );

drop policy if exists "admin lee todos los movimientos" on public.movimientos_negocio;
create policy "admin lee todos los movimientos" on public.movimientos_negocio
  for select to authenticated using (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin')
  );
drop policy if exists "cliente lee sus movimientos" on public.movimientos_negocio;
create policy "cliente lee sus movimientos" on public.movimientos_negocio
  for select to authenticated using (
    exists (select 1 from public.user_clients uc where uc.client_id = movimientos_negocio.client_id and uc.user_id = auth.uid())
  );

notify pgrst, 'reload schema';
