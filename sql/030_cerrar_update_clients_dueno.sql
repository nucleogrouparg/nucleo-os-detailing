-- ============================================================
-- Nucleo OS Detailing · schema 030
-- Cierra un agujero de RLS: la policy de sql/012 ("cliente edita su
-- costos_fijos_mensuales") usa `for update` sobre la FILA entera, no sobre
-- esa columna puntual -- Postgres RLS no filtra por columna. Con un
-- request directo a PostgREST (bypaseando la UI), el dueño de un cliente
-- podía hacer PATCH sobre CUALQUIER campo de su propia fila: bot_api_key
-- (rompe el bot de WhatsApp de ese cliente), marketing_client_id,
-- pasos_manual_alta, anthropic_perfil_nombre, etc.
--
-- `costos_fijos_mensuales` quedó deprecado desde que existe la tabla
-- gastos_fijos (sql/023) -- frontend/numeros.html ya solo lo LEE, nunca lo
-- escribe. Ningún frontend de este repo escribe en `clients` con la sesión
-- del dueño: todo pasa por api/clientes.js (admin-only, service role).
-- La policy no tiene ningún uso legítimo hoy -- se saca entera en vez de
-- intentar acotarla a una columna.
-- ============================================================

drop policy if exists "cliente edita su costos_fijos_mensuales" on public.clients;

notify pgrst, 'reload schema';
