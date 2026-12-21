// ============================================================
// CRON 2 · /api/cron-metricool-sync  ·  cada 30 min
// ============================================================
// Sync 2-way CONSERVADOR: el estado de cada pieza refleja lo que
// REALMENTE pasó en Metricool, en vez de suponerlo por el reloj.
//
// Para cada pieza en 'scheduled' con metricool_post_id:
//   1. GET del post real en Metricool.
//   2. Interpretar su estado de forma TOLERANTE (Metricool NO documenta
//      el enum del GET): status / state / publicationStatus /
//      providers[].status + campos de error.
//   3. Reconciliar SOLO si el estado es claro:
//        published → pieza a 'published' (con la HORA REAL si viene).
//        error     → pieza vuelve a 'approved' (que la revisen; NO
//                    marcar publicado falso).
//        scheduled/unknown → NO tocar nada.
//        404 (ya no está en Metricool) → conservador: NO tocar.
//
// Auth: header `x-vercel-cron: 1` (Vercel) saltea el JWT. También acepta
//       `Authorization: Bearer <CRON_SECRET>`. Si no, exige admin.
//
// Portado de Nucleo OS (api/cron-metricool-sync.js).
// ============================================================

const { requireAdmin } = require('./_lib/db');

const SUPABASE_URL         = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const CRON_SECRET          = process.env.CRON_SECRET || '';

const METRICOOL_API_KEY    = process.env.METRICOOL_API_KEY;
const METRICOOL_USER_ID    = process.env.METRICOOL_USER_ID;
const METRICOOL_BASE_URL   = process.env.METRICOOL_BASE_URL || 'https://app.metricool.com/api/v2';

// Cuántas piezas revisar por corrida (cota para no pasarnos del maxDuration)
const MAX_PER_RUN = 200;

function svc() {
  return {
    'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
    'apikey': SUPABASE_SERVICE_KEY,
    'Content-Type': 'application/json',
  };
}

function mcHeaders() {
  return {
    'X-Mc-Auth': METRICOOL_API_KEY,
    'X-Mc-User-Id': METRICOOL_USER_ID,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };
}

async function authorize(req) {
  if (req.headers['x-vercel-cron'] === '1') return { ok: true, via: 'cron' };
  const auth = req.headers.authorization || req.headers.Authorization || '';
  if (CRON_SECRET && auth === `Bearer ${CRON_SECRET}`) return { ok: true, via: 'secret' };
  try { await requireAdmin(req); return { ok: true, via: 'user' }; }
  catch (e) { return { ok: false, code: e.status || 401, error: e.message }; }
}

// Junta señales de estado/error de un objeto (top-level y providers[]).
function collectSignals(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  for (const k of ['status', 'state', 'publicationStatus']) {
    if (obj[k] != null) out.status.push(String(obj[k]).toLowerCase());
  }
  if (Array.isArray(obj.providers)) {
    for (const p of obj.providers) {
      if (p && p.status != null) out.status.push(String(p.status).toLowerCase());
    }
  }
  for (const k of ['error', 'errorMessage']) {
    if (obj[k]) out.errors.push(String(obj[k]));
  }
  if (obj.failed === true) out.errors.push('failed');
}

// Un post puede salir a varias redes (clients.metricool_redes). Manda la
// de la pieza: si Instagram publicó, la pieza está publicada aunque LinkedIn
// haya fallado. Revertirla a 'approved' haría que alguien la reprograme y se
// duplique en Instagram. Lo de las otras redes queda anotado en metricool_error.
const ESTADO_RED = {
  PUBLISHED: 'published',
  ERROR: 'error',
  PENDING: 'scheduled', PUBLISHING: 'scheduled', AWAITING_CONFIRMATION: 'scheduled', DRAFT: 'scheduled',
};

// Igual que platformToProviders en api/metricool.js.
function redDeFormato(platform) {
  return { facebook: 'facebook', linkedin: 'linkedin', tiktok: 'tiktok', youtube_short: 'youtube' }[platform] || 'instagram';
}

function classifyPorRed(data, platform) {
  const post = (data && typeof data.data === 'object') ? data.data : data;
  const redes = Array.isArray(post && post.providers)
    ? post.providers.filter(p => p && ESTADO_RED[String(p.status || '').toUpperCase()])
    : [];
  if (!redes.length) return null;

  // Metricool devuelve los providers en SU orden, no en el que se mandaron:
  // la principal se busca por red, nunca por posición.
  const detalle = p => `${p.network}: ${p.detailedStatus || p.status}`;
  const principal = redes.find(p => p.network === redDeFormato(platform)) || redes[0];
  const resto = redes.filter(p => p !== principal);
  const kind = ESTADO_RED[String(principal.status).toUpperCase()];
  if (kind === 'error') return { kind, reason: detalle(principal).slice(0, 400) };

  const fallidas = resto.filter(p => String(p.status).toUpperCase() === 'ERROR');
  const aviso = fallidas.length
    ? `Salió en ${principal.network}, falló en ${fallidas.map(detalle).join(' · ')}`.slice(0, 400)
    : null;
  return { kind, aviso };
}

// Clasifica TOLERANTE. El GET a veces envuelve el post en { data: {...} }.
function classify(data, platform) {
  const porRed = classifyPorRed(data, platform);
  if (porRed) return porRed;

  const out = { status: [], errors: [] };
  collectSignals(data, out);
  if (data && typeof data.data === 'object') collectSignals(data.data, out);

  const blob = out.status.join(' ');
  const hasError = out.errors.length > 0 || /error|fail|reject|deni/.test(blob);

  // Orden importa: 'published' exige que NO haya error.
  if (hasError) return { kind: 'error', reason: (out.errors[0] || blob).slice(0, 400) };
  if (/publish|posted|success|complete|live/.test(blob)) return { kind: 'published' };
  if (/schedul|pending|queue|draft|program|waiting/.test(blob)) return { kind: 'scheduled' };
  return { kind: 'unknown', reason: blob.slice(0, 200) };
}

// Extrae la hora real de publicación (varios paths posibles). Fallback: now.
function pickPublishedAt(data) {
  const nested = (data && typeof data.data === 'object') ? data.data : {};
  const cand = data?.publishedAt || nested.publishedAt
    || data?.published_at || nested.published_at
    || data?.publishedDate || nested.publishedDate
    || data?.publicationDate?.dateTime || nested.publicationDate?.dateTime
    || null;
  if (cand) {
    const d = new Date(cand);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

async function patchPiece(id, body) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/content_pieces?id=eq.${id}`, {
    method: 'PATCH', headers: svc(), body: JSON.stringify(body),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`PATCH pieza ${id} → ${r.status}: ${t.slice(0, 200)}`);
  }
}

async function reconcilePiece(piece) {
  const blogId = piece.clients?.metricool_blog_id;
  const postId = piece.metricool_post_id;
  if (!blogId) return { piece_id: piece.id, action: 'skip', reason: 'cliente sin metricool_blog_id' };

  const url = `${METRICOOL_BASE_URL}/scheduler/posts/${encodeURIComponent(postId)}`
    + `?blogId=${encodeURIComponent(blogId)}`
    + `&userId=${encodeURIComponent(METRICOOL_USER_ID)}`;

  let r;
  try {
    r = await fetch(url, { method: 'GET', headers: mcHeaders() });
  } catch (e) {
    return { piece_id: piece.id, action: 'skip', reason: `fetch falló: ${e.message}` };
  }

  // 404 → el post ya no está en Metricool. Conservador: NO tocar.
  if (r.status === 404) {
    return { piece_id: piece.id, action: 'skip', reason: '404 en Metricool (no se toca)' };
  }

  const txt = await r.text();
  let data; try { data = JSON.parse(txt); } catch { data = { raw: txt }; }

  // Cualquier otro error HTTP → conservador: NO tocar.
  if (!r.ok) {
    return { piece_id: piece.id, action: 'skip', reason: `HTTP ${r.status} (no se toca)` };
  }

  const verdict = classify(data, piece.platform);
  const syncedAt = new Date().toISOString();

  if (verdict.kind === 'published') {
    const publishedAt = pickPublishedAt(data);
    await patchPiece(piece.id, {
      status: 'published',
      published_at: publishedAt,
      metricool_status: 'published',
      metricool_error: verdict.aviso || null,
      metricool_synced_at: syncedAt,
    });
    return { piece_id: piece.id, action: 'published', published_at: publishedAt };
  }

  if (verdict.kind === 'error') {
    // Vuelve a 'approved' para que la revisen. NO marcar publicado falso.
    await patchPiece(piece.id, {
      status: 'approved',
      metricool_status: 'failed',
      metricool_error: verdict.reason || 'Metricool reportó error',
      metricool_synced_at: syncedAt,
    });
    return { piece_id: piece.id, action: 'reverted_to_approved', reason: verdict.reason };
  }

  // scheduled / unknown → NO tocar nada.
  return { piece_id: piece.id, action: 'no_change', kind: verdict.kind, reason: verdict.reason };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!METRICOOL_API_KEY || !METRICOOL_USER_ID) {
    return res.status(503).json({ error: 'Faltan METRICOOL_API_KEY o METRICOOL_USER_ID en Vercel env' });
  }

  const authz = await authorize(req);
  if (!authz.ok) return res.status(authz.code).json({ error: authz.error });

  try {
    // Piezas 'scheduled' con metricool_post_id (traemos el blog_id del cliente).
    const url = `${SUPABASE_URL}/rest/v1/content_pieces`
      + `?status=eq.scheduled`
      + `&metricool_post_id=not.is.null`
      + `&select=id,title,platform,scheduled_for,metricool_post_id,clients(metricool_blog_id)`
      + `&order=scheduled_for.asc`
      + `&limit=${MAX_PER_RUN}`;
    const r = await fetch(url, { headers: svc() });
    if (!r.ok) throw new Error(`Supabase select ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const pieces = await r.json();

    const results = [];
    for (const p of pieces) {
      try {
        results.push(await reconcilePiece(p));
      } catch (e) {
        results.push({ piece_id: p.id, action: 'skip', reason: `error: ${e.message}` });
      }
    }

    const tally = results.reduce((a, x) => { a[x.action] = (a[x.action] || 0) + 1; return a; }, {});
    return res.status(200).json({
      ok: true,
      via: authz.via,
      checked: pieces.length,
      tally,
      results,
    });
  } catch (err) {
    console.error('[cron-metricool-sync] FATAL:', err && err.stack ? err.stack : err);
    return res.status(500).json({ error: err.message });
  }
};
