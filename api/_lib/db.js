// ============================================================
// Helpers de acceso a Supabase (PostgREST + Auth) y chequeo de sesión.
// Mismo patrón que ya usa Nucleo OS: fetch directo a /rest/v1, sin el
// cliente @supabase/supabase-js en las funciones de API.
// ============================================================

const SUPABASE_URL         = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY    = process.env.SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

const svc = () => ({
  Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
  apikey: SUPABASE_SERVICE_KEY,
  'Content-Type': 'application/json',
});

async function db(path, opts = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { ...svc(), ...(opts.headers || {}) },
    method: opts.method || 'GET',
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!r.ok) throw new Error(`Supabase ${r.status} en ${path.split('?')[0]}: ${await r.text()}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

// Trae el usuario de la sesión (del header Authorization) y su perfil.
// Lanza si no hay sesión válida o no hay perfil cargado.
async function requireUser(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) {
    const e = new Error('Falta sesión'); e.status = 401; throw e;
  }
  const uRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: auth, apikey: SUPABASE_ANON_KEY },
  });
  if (!uRes.ok) { const e = new Error('Sesión inválida'); e.status = 401; throw e; }
  const user = await uRes.json();
  const perfil = (await db(`profiles?id=eq.${user.id}&select=id,role`))[0];
  if (!perfil) { const e = new Error('Sin perfil'); e.status = 403; throw e; }
  return { user, perfil };
}

async function requireAdmin(req) {
  const { user, perfil } = await requireUser(req);
  if (perfil.role !== 'admin') { const e = new Error('Solo Núcleo puede hacer esto'); e.status = 403; throw e; }
  return { user, perfil };
}

// Confirma que el usuario (admin, o cliente con ese client_id asignado)
// puede operar sobre este client_id. rolCliente (sql/018) viaja en la
// respuesta porque requireClientSectionAccess lo necesita: 'dueno' es
// invisible para el resto de la función, solo le importa a ella.
async function requireClientAccess(req, clientId) {
  const { user, perfil } = await requireUser(req);
  if (perfil.role === 'admin') return { user, perfil };
  const asignado = (await db(`user_clients?user_id=eq.${user.id}&client_id=eq.${clientId}&select=rol_cliente`))[0];
  if (!asignado) { const e = new Error('No tenés acceso a este cliente'); e.status = 403; throw e; }
  return { user, perfil, rolCliente: asignado.rol_cliente };
}

// Lo mismo que requireClientAccess, pero además chequea la matriz de
// user_client_permisos (sql/017) para UNA sección puntual. Pasan siempre:
// admin (no tiene fila ahí, no la necesita) y el "dueño" del cliente
// (sql/018 — el acceso completo de siempre, la matriz nunca lo frena,
// está pensada solo para restringir empleados). Un "empleado" sin fila
// para esa sección mantiene el default de siempre: ver y acciones
// permitidos — la tabla solo RESTRINGE, nunca amplía.
async function requireClientSectionAccess(req, clientId, seccion, { acciones } = {}) {
  const { user, perfil, rolCliente } = await requireClientAccess(req, clientId);
  if (perfil.role === 'admin' || rolCliente === 'dueno') return { user, perfil };
  const fila = (await db(
    `user_client_permisos?user_id=eq.${user.id}&client_id=eq.${clientId}&seccion=eq.${seccion}&select=ver,acciones`
  ))[0];
  const ver = fila ? fila.ver : true;
  const puedeAccionar = fila ? fila.acciones : true;
  if (!ver) { const e = new Error('No tenés acceso a esta sección'); e.status = 403; throw e; }
  if (acciones && !puedeAccionar) { const e = new Error('No podés hacer cambios en esta sección'); e.status = 403; throw e; }
  return { user, perfil };
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

module.exports = { db, svc, requireUser, requireAdmin, requireClientAccess, requireClientSectionAccess, cors };
