// ============================================================
// CRON 1 · /api/cron-autopublish  ·  cada 15 min
// ============================================================
// Red de seguridad POR TIEMPO: ninguna pieza debe quedar colgada
// en 'scheduled'. Si su hora programada ya venció, la marcamos como
// publicada (sellando published_at = now).
//
//   status = 'scheduled'  AND  scheduled_for < now  →  status = 'published'
//
// Es deliberadamente simple y por reloj. La reconciliación FINA contra
// el estado real de Metricool (incluido revertir posts fallidos) la hace
// el CRON 2 (/api/cron-metricool-sync).
//
// Auth: header `x-vercel-cron: 1` (lo pone Vercel) saltea el JWT.
//       También acepta `Authorization: Bearer <CRON_SECRET>`.
//       Si no es ninguna de las dos, exige admin.
//
// Portado de Nucleo OS (api/cron-autopublish.js).
// ============================================================

const { requireAdmin } = require('./_lib/db');

const SUPABASE_URL         = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const CRON_SECRET          = process.env.CRON_SECRET || '';

function svc() {
  return {
    'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
    'apikey': SUPABASE_SERVICE_KEY,
    'Content-Type': 'application/json',
  };
}

async function authorize(req) {
  if (req.headers['x-vercel-cron'] === '1') return { ok: true, via: 'cron' };
  const auth = req.headers.authorization || req.headers.Authorization || '';
  if (CRON_SECRET && auth === `Bearer ${CRON_SECRET}`) return { ok: true, via: 'secret' };
  try { await requireAdmin(req); return { ok: true, via: 'user' }; }
  catch (e) { return { ok: false, code: e.status || 401, error: e.message }; }
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const authz = await authorize(req);
  if (!authz.ok) return res.status(authz.code).json({ error: authz.error });

  const nowISO = new Date().toISOString();

  try {
    // UPDATE piezas vencidas: scheduled + scheduled_for no-nulo + < now → published.
    const url = `${SUPABASE_URL}/rest/v1/content_pieces`
      + `?status=eq.scheduled`
      + `&scheduled_for=not.is.null`
      + `&scheduled_for=lt.${encodeURIComponent(nowISO)}`
      + `&select=id,title,scheduled_for`;
    const r = await fetch(url, {
      method: 'PATCH',
      headers: { ...svc(), 'Prefer': 'return=representation' },
      body: JSON.stringify({ status: 'published', published_at: nowISO }),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      throw new Error(`Supabase PATCH ${r.status}: ${t.slice(0, 300)}`);
    }
    const updated = await r.json();
    return res.status(200).json({
      ok: true,
      via: authz.via,
      now: nowISO,
      published: updated.length,
      pieces: updated.map(p => ({ id: p.id, title: p.title, scheduled_for: p.scheduled_for })),
    });
  } catch (err) {
    console.error('[cron-autopublish] FATAL:', err && err.stack ? err.stack : err);
    return res.status(500).json({ error: err.message });
  }
};
