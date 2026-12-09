// ============================================================
// GET /api/costos-ia?desde=YYYY-MM-DD&hasta=YYYY-MM-DD
//
// Cuánto gastó cada cliente en la API de Anthropic en el rango pedido
// (default: mes calendario actual). El dato no está en Supabase — se va a
// buscar a la Admin API de Anthropic, matcheando `clients.anthropic_perfil_nombre`
// (sql/020) contra el nombre real de la API key de ese cliente en la Consola.
//
// Requiere process.env.ANTHROPIC_ADMIN_KEY (una Admin API key, sk-ant-admin...,
// generada en Consola → Organization settings → Admin keys, solo con rol
// admin/owner de la organización). Nunca se expone al frontend ni se guarda
// en Supabase — vive solo acá, server-side, mismo criterio que
// CREDENCIALES_KEY (api/_lib/credenciales.js).
//
// Usa /v1/organizations/analytics/cost (el endpoint vigente — el viejo
// /v1/organizations/cost_report quedó legacy y no permite filtrar por
// api_key). Esa API tiene un tope de 31 días por pedido, por eso acá
// SIEMPRE se pide de a un mes calendario.
//
// El match entre `anthropic_perfil_nombre` y la key real es por nombre
// EXACTO (sensible a mayúsculas). Si no coincide ni uno, el cliente queda
// marcado `encontrado:false` en vez de fallar en silencio o mostrar $0.
// ============================================================

const { db, cors, requireAdmin } = require('./_lib/db');

const ANTHROPIC_BASE = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_BETA_ANALYTICS = 'analytics-usage-cost-2026-08-24';

function headersAdmin() {
  return {
    'x-api-key': process.env.ANTHROPIC_ADMIN_KEY,
    'anthropic-version': ANTHROPIC_VERSION,
  };
}

// Trae todas las API keys activas de la organización, paginando por after_id/last_id.
async function listarApiKeys() {
  let afterId = null;
  const todas = [];
  for (;;) {
    const qs = new URLSearchParams({ status: 'active', limit: '1000' });
    if (afterId) qs.set('after_id', afterId);
    const r = await fetch(`${ANTHROPIC_BASE}/v1/organizations/api_keys?${qs}`, { headers: headersAdmin() });
    if (!r.ok) throw new Error(`Anthropic (listar API keys) ${r.status}: ${await r.text()}`);
    const data = await r.json();
    todas.push(...(data.data || []));
    if (!data.has_more || !data.last_id) break;
    afterId = data.last_id;
  }
  return todas;
}

// Devuelve { api_key_id: costoEnUsd } para el set de keys pedido, en el rango dado.
async function costoPorApiKey(apiKeyIds, desdeISO, hastaISO) {
  const centavos = {};
  apiKeyIds.forEach((id) => { centavos[id] = 0; });
  if (!apiKeyIds.length) return {};

  let page = null;
  for (;;) {
    const qs = new URLSearchParams({ starting_at: desdeISO, ending_at: hastaISO, limit: '31' });
    qs.append('group_by[]', 'api_key_id');
    apiKeyIds.forEach((id) => qs.append('api_key_ids[]', id));
    if (page) qs.set('page', page);
    const r = await fetch(`${ANTHROPIC_BASE}/v1/organizations/analytics/cost?${qs}`, {
      headers: { ...headersAdmin(), 'anthropic-beta': ANTHROPIC_BETA_ANALYTICS },
    });
    if (!r.ok) throw new Error(`Anthropic (costo) ${r.status}: ${await r.text()}`);
    const data = await r.json();
    for (const fila of data.data || []) {
      const apiKeyId = fila.group && fila.group.api_key_id;
      if (apiKeyId && centavos[apiKeyId] !== undefined && fila.cost) {
        centavos[apiKeyId] += Number(fila.cost.amount || 0);
      }
    }
    if (!data.has_more || !data.next_page) break;
    page = data.next_page;
  }

  // "amount" viene en centavos con 6 decimales (ej. "41280.000000" = USD 412.80).
  const usd = {};
  for (const id of apiKeyIds) usd[id] = centavos[id] / 100;
  return usd;
}

function rangoMes(desde, hasta) {
  if (desde && hasta) return { desde, hasta };
  const hoy = new Date();
  const primero = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 1));
  const siguiente = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() + 1, 1));
  return { desde: primero.toISOString().slice(0, 10), hasta: siguiente.toISOString().slice(0, 10) };
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Método no permitido' });

  try {
    await requireAdmin(req);

    if (!process.env.ANTHROPIC_ADMIN_KEY) {
      return res.status(200).json({ error: 'Falta configurar ANTHROPIC_ADMIN_KEY en el servidor.', clientes: [] });
    }

    const { desde, hasta } = rangoMes(req.query.desde, req.query.hasta);

    const clientes = await db(
      'clients?select=id,nombre,anthropic_perfil_nombre&anthropic_perfil_nombre=not.is.null&order=nombre.asc'
    );
    if (!clientes.length) return res.status(200).json({ desde, hasta, clientes: [] });

    // Trim: en la Consola es fácil que quede un espacio de más al final del
    // nombre de la key (nos pasó con la de prueba) — el match sigue siendo
    // exacto en mayúsculas/minúsculas, solo tolera ese espacio sobrante.
    const keys = await listarApiKeys();
    const idPorNombre = new Map(keys.map((k) => [(k.name || '').trim(), k.id]));

    const conKeyId = clientes.map((c) => ({
      ...c,
      api_key_id: idPorNombre.get((c.anthropic_perfil_nombre || '').trim()) || null,
    }));
    const idsAConsultar = conKeyId.filter((c) => c.api_key_id).map((c) => c.api_key_id);

    const costos = await costoPorApiKey(idsAConsultar, `${desde}T00:00:00Z`, `${hasta}T00:00:00Z`);

    const resultado = conKeyId
      .map((c) => ({
        client_id: c.id,
        nombre: c.nombre,
        anthropic_perfil_nombre: c.anthropic_perfil_nombre,
        encontrado: !!c.api_key_id,
        costo_usd: c.api_key_id ? (costos[c.api_key_id] || 0) : null,
      }))
      .sort((a, b) => (b.costo_usd || 0) - (a.costo_usd || 0));

    return res.status(200).json({ desde, hasta, clientes: resultado });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message });
  }
};
