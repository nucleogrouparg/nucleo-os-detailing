-- ============================================================
-- Nucleo OS Detailing · schema 025
-- Key fija por cliente para que un bot (proceso server-to-server, sin
-- sesión de usuario humana) pueda hablar con la API -- ver
-- api/_lib/db.js: requireBotAccess(). Null por default: solo se genera
-- para los clientes que tengan un bot propio (ej. RDETAIL).
-- ============================================================

alter table public.clients
  add column if not exists bot_api_key text unique;

-- La RLS de clients (sql/001) es por fila, no por columna: el dueño de un
-- cliente puede hacer select=* sobre su propia fila (numeros.html,
-- servicios.html ya lo hacen). Sin este revoke, su propio browser vería la
-- key del bot en texto plano. Esta columna solo la lee requireBotAccess()
-- (api/_lib/db.js) con el service role, que no pasa por este grant.
revoke select (bot_api_key) on public.clients from authenticated;

notify pgrst, 'reload schema';
