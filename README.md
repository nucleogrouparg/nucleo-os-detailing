# Nucleo OS Detailing

Sistema propio de Núcleo para clientes de detailing / estética vehicular.
Separado de Nucleo OS (no comparte código ni base), aunque reusa el mismo
patrón de aislamiento multi-cliente que ya está probado ahí.

RDETAIL es el cliente piloto.

## Stack

Vercel (serverless functions en `api/` + estático en `frontend/`) + Supabase
(Postgres con RLS). Mismo estilo que el resto de los proyectos de Núcleo:
funciones con `fetch` directo a PostgREST, sin framework de frontend.

## Setup

1. Crear un proyecto nuevo de Supabase (separado del de Nucleo OS).
2. Correr las migraciones de `sql/` en orden, en el SQL editor de Supabase:
   `001_core_multicliente.sql` → `002_detailing.sql` → `003_facturacion_nucleo.sql` → `004_marketing.sql`.
3. Variables de entorno (Vercel → Settings → Environment Variables):
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_KEY`
4. `vercel link` a un proyecto nuevo de Vercel (separado del de Nucleo OS) y deployar.

## Qué hay hecho

- Esquema completo: `clients` / `profiles` / `user_clients` con RLS,
  `client_services`, `turnos`, `crm_leads`, `movimientos_negocio`,
  `facturacion_nucleo`, `content_pieces`.
- El matching de identidad por teléfono (`api/_lib/telefono.js`) y el cálculo
  de saldo de un turno (`api/_lib/pagos.js`, vista `turnos_saldo`).
- Endpoints: `GET/POST /api/turnos`, `POST /api/movimientos`, `GET /api/clientes`.

## Qué falta

- Frontend: las pantallas del diseño (ver el artifact de mockups) todavía no
  están construidas como páginas reales conectadas a estos endpoints.
- Auth: login de Supabase (magic link o password) todavía no tiene página.
- Landing pública por cliente (lee `client_services` en vivo).
- Bot de WhatsApp (turno / ingreso / gasto) apuntando a estos endpoints.
- Cron del aviso diario 18:00 (`api/cron-aviso-diario.js`, ya está en
  `vercel.json` pero el archivo no existe todavía).
