// ============================================================
// /api/metricool
// ============================================================
// POST {piece_id}                          → programa 1 pieza
// POST {sync_pending: true, client_id}     → programa todas las
//                                            piezas approved+sin-sync del cliente
// GET  ?piece_id=X                         → trae métricas reales
//                                            (reach, likes, comments, saves)
//                                            y las guarda en pieces.metrics
//
// Auth: admin (requireAdmin), o `Authorization: Bearer <CRON_SECRET>` (mismo
// atajo que /api/drive-sync, para probar por curl sin sesión de usuario).
// Portado de Nucleo OS (api/metricool.js),
// recortado: sin el fallback a client_assets (acá no existió nunca el
// flujo viejo del Designer) y sin el candado de portal de cliente
// (todavía no hay portal de aprobación construido sobre content_pieces).
// ============================================================

const { cors, requireAdmin } = require('./_lib/db');
const { resolveMedia } = require('./_lib/media-drive');

const SUPABASE_URL         = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

const METRICOOL_API_KEY    = process.env.METRICOOL_API_KEY;
const METRICOOL_USER_ID    = process.env.METRICOOL_USER_ID;
const METRICOOL_BASE_URL   = process.env.METRICOOL_BASE_URL || 'https://app.metricool.com/api/v2';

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

// Metricool exige "normalizar" cada media antes de programar: descarga/registra el
// archivo en sus servidores y devuelve (como texto plano) la URL que hay que usar.
// Si NO se hace este paso, Metricool descarta la URL y el post queda SIN media
// (error "Se debe incluir al menos 1 imagen o vídeo"). OJO: este endpoint devuelve
// 500 si se le manda 'Accept: application/json', por eso usa headers mínimos.
async function mcNormalizeMedia(url, blogId) {
  const u = `https://app.metricool.com/api/actions/normalize/image/url`
    + `?url=${encodeURIComponent(url)}`
    + `&blogId=${encodeURIComponent(blogId)}`
    + `&userId=${encodeURIComponent(METRICOOL_USER_ID)}`;
  const r = await fetch(u, {
    headers: { 'X-Mc-Auth': METRICOOL_API_KEY, 'X-Mc-User-Id': METRICOOL_USER_ID },
  });
  const t = (await r.text()).trim();
  if (!r.ok || !/^https?:\/\//.test(t)) {
    throw new Error(`Metricool no pudo procesar el media (normalize ${r.status}): ${t.slice(0, 150)}`);
  }
  return t;
}

// Metricool quiere la fecha como 'yyyy-MM-ddTHH:mm:ss' SIN offset, en hora local
// (la zona horaria va aparte en publicationDate.timezone).
function toMetricoolLocal(iso, tz) {
  const d = new Date(iso);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(d).filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  const hour = (p.hour === '24') ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day}T${hour}:${p.minute}:${p.second}`;
}

// La red de la pieza es la que decide su estado en el cron de sync; las del
// cliente (clients.metricool_redes) se suman en el mismo post. Si cambia este
// mapeo, cambiar también redDeFormato en api/cron-metricool-sync.js.
function platformToProviders(platform, redesExtra = []) {
  // Metricool v2 espera objetos ProviderStatus: [{ network: 'instagram' }]
  let network;
  switch (platform) {
    case 'ig_post':
    case 'ig_reel':
    case 'ig_story':       network = 'instagram'; break;
    case 'facebook':       network = 'facebook';  break;
    case 'linkedin':       network = 'linkedin';  break;
    case 'tiktok':         network = 'tiktok';    break;
    case 'youtube_short':  network = 'youtube';   break;
    default:               network = 'instagram';
  }
  const redes = [network];
  for (const r of redesExtra) {
    if (!['facebook', 'linkedin'].includes(r) || redes.includes(r)) continue;
    if (r === 'linkedin' && platform === 'ig_story') continue; // LinkedIn no tiene stories
    redes.push(r);
  }
  return redes.map(n => ({ network: n }));
}

// Aparte y no en el select de la pieza: si la columna no existe, el join
// entero fallaría y no se programaría nada de ningún cliente.
async function redesExtraDeCliente(clientId) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/clients?id=eq.${clientId}&select=metricool_redes`, { headers: svc() });
    if (!r.ok) return [];
    const [c] = await r.json();
    return Array.isArray(c?.metricool_redes) ? c.metricool_redes : [];
  } catch (_e) { return []; }
}

// === Core: programa UNA pieza en Metricool ===
// Devuelve { ok, piece_id, metricool_post_id?, error?, details? }
async function scheduleSinglePiece(piece_id) {
  const pieceRes = await fetch(
    `${SUPABASE_URL}/rest/v1/content_pieces?id=eq.${piece_id}&select=*,clients(nombre,metricool_blog_id)`,
    { headers: svc() }
  );
  const arr = await pieceRes.json();
  const piece = arr[0];
  if (!piece) return { ok: false, piece_id, error: 'Pieza no encontrada' };
  const client = piece.clients || {};

  if (!client.metricool_blog_id) {
    return { ok: false, piece_id, error: `Cliente "${client.nombre}" no tiene Metricool Blog ID` };
  }
  if (!piece.scheduled_for) {
    return { ok: false, piece_id, error: 'Sin scheduled_for' };
  }

  // Nota: si ya estaba programada, NO cortamos acá. Reprogramamos con el media actual
  // y borramos el post viejo más abajo (para no duplicar y para empujar correcciones).

  // ===== Resolver media · prioridad: links de Drive (link editado / imágenes del carrusel) =====
  const slidesCount = piece.slides_count || 1;
  const isCarousel = piece.platform === 'ig_post' && slidesCount > 1;
  let rawMedia = [];

  if (isCarousel) {
    // imágenes por slide (production_brief.slides[].imagen), en orden
    const pbSlides = Array.isArray(piece.production_brief?.slides) ? piece.production_brief.slides : [];
    rawMedia = pbSlides.map(s => ((s && s.imagen) || '').trim()).filter(Boolean);
  } else if (piece.asset_url) {
    rawMedia = [piece.asset_url.trim()];
  }

  rawMedia = rawMedia.slice(0, 10);
  if (rawMedia.length === 0) {
    return { ok: false, piece_id, error: 'Sin media. Cargá el "Link editado" (archivo de Drive) o, si es carrusel, las imágenes de cada slide.' };
  }

  // Bajar cada media de Drive a nuestro bucket público (Metricool no puede leer los links de compartir de Drive)
  let mediaUrls = [];
  try {
    for (let i = 0; i < rawMedia.length; i++) {
      mediaUrls.push(await resolveMedia(rawMedia[i], piece_id, i));
    }
  } catch (e) {
    return { ok: false, piece_id, error: 'No pude resolver el media desde Drive: ' + e.message + ' · Tip: que el archivo sea público.' };
  }

  // Normalizar cada media en Metricool (paso obligatorio: si no, descarta el video y el post queda sin media)
  try {
    const normalized = [];
    for (const u of mediaUrls) normalized.push(await mcNormalizeMedia(u, client.metricool_blog_id));
    mediaUrls = normalized;
  } catch (e) {
    return { ok: false, piece_id, error: e.message };
  }

  // ===== Portada del reel (opcional) =====
  // Metricool acepta la miniatura del video en el campo `videoThumbnailUrl` del post
  // (la aplica al único video del `media`). Instagram limita la miniatura a 5MB.
  // Se carga en production_brief.portada (lo carga el equipo en el modal de la pieza).
  const VIDEO_PLATFORMS = ['ig_reel', 'tiktok', 'youtube_short', 'facebook'];
  const portadaRaw = String(piece.production_brief?.portada || '').trim();
  let coverUrl = null;
  if (portadaRaw && VIDEO_PLATFORMS.includes(piece.platform) && !isCarousel) {
    try {
      const resolved = await resolveMedia(portadaRaw, piece_id, 'cover', { maxMB: 5 });
      coverUrl = await mcNormalizeMedia(resolved, client.metricool_blog_id);
    } catch (e) {
      return { ok: false, piece_id, error: 'No pude usar la portada: ' + e.message + ' · Tiene que ser una imagen (JPG/PNG) de Drive en "Cualquiera con el link · Lector", de hasta 5MB. Vaciá el campo Portada si querés programar sin ella.' };
    }
  }

  // ===== Payload =====
  const TZ = 'America/Argentina/Buenos_Aires';
  const scheduledLocal = toMetricoolLocal(piece.scheduled_for, TZ);
  const isStory = piece.platform === 'ig_story';
  // Stories: SIN texto. Metricool rompe si la story tiene caption.
  const text = isStory ? '' : ((piece.copy_body || piece.title || '').trim()
    + (piece.hashtags ? '\n\n' + piece.hashtags : ''));

  const providers = platformToProviders(piece.platform, await redesExtraDeCliente(piece.client_id));
  const vaA = red => providers.some(p => p.network === red);

  const mcPayload = {
    providers,
    ...(vaA('facebook') ? { facebookData: { type: piece.platform === 'ig_reel' ? 'REEL' : isStory ? 'STORY' : 'POST' } } : {}),
    ...(vaA('linkedin') ? { linkedinData: { type: 'post', previewIncluded: true } } : {}),
    publicationDate: { dateTime: scheduledLocal, timezone: TZ },
    text,
    // Metricool espera media como array de URLs (strings), NO como objetos { url }
    media: mediaUrls,
    // Portada/miniatura del video (si se cargó). Metricool la aplica al video del post.
    ...(coverUrl ? { videoThumbnailUrl: coverUrl } : {}),
    // Auto-publicar activado: Metricool publica solo a la hora programada (sin revisión manual)
    autoPublish: true,
    instagramData: piece.platform === 'ig_reel'
      ? { type: 'reel', autoPublish: true }
      : piece.platform === 'ig_story'
        ? { type: 'story', autoPublish: true }
        // Metricool acepta: POST, REEL, TRIAL_REEL, STORY. Para feed/carrusel = 'post'
        : { type: 'post', isCarousel: mediaUrls.length > 1, autoPublish: true },
  };

  // Si ya estaba programada, borrar el post viejo para no duplicar (best-effort)
  if (piece.metricool_post_id) {
    try {
      await fetch(
        `${METRICOOL_BASE_URL}/scheduler/posts/${encodeURIComponent(piece.metricool_post_id)}?blogId=${encodeURIComponent(client.metricool_blog_id)}`,
        { method: 'DELETE', headers: mcHeaders() }
      );
    } catch (e) { /* ignorar: si no se pudo borrar, igual creamos el nuevo */ }
  }

  const mcUrl = `${METRICOOL_BASE_URL}/scheduler/posts?blogId=${encodeURIComponent(client.metricool_blog_id)}`;
  const mcRes = await fetch(mcUrl, { method: 'POST', headers: mcHeaders(), body: JSON.stringify(mcPayload) });
  const mcText = await mcRes.text();
  let mcData;
  try { mcData = JSON.parse(mcText); } catch { mcData = { raw: mcText }; }

  if (!mcRes.ok) {
    // Persistir el error
    await fetch(`${SUPABASE_URL}/rest/v1/content_pieces?id=eq.${piece_id}`, {
      method: 'PATCH', headers: svc(),
      body: JSON.stringify({
        metricool_status: 'failed',
        metricool_error: `HTTP ${mcRes.status}: ${mcText.slice(0, 500)}`,
        metricool_synced_at: new Date().toISOString(),
      }),
    });
    return { ok: false, piece_id, error: `Metricool HTTP ${mcRes.status}`, details: mcText.slice(0, 400), payload_sent: mcPayload };
  }

  const mcPostId = mcData?.id || mcData?.postId || mcData?.data?.id || null;
  await fetch(`${SUPABASE_URL}/rest/v1/content_pieces?id=eq.${piece_id}`, {
    method: 'PATCH', headers: svc(),
    body: JSON.stringify({
      metricool_post_id: mcPostId ? String(mcPostId) : null,
      metricool_status: 'scheduled',
      metricool_error: null,
      metricool_synced_at: new Date().toISOString(),
      status: 'scheduled',
    }),
  });
  return { ok: true, piece_id, metricool_post_id: mcPostId, message: 'Programada en Metricool' };
}

// === Pull métricas de una pieza ya publicada ===
async function fetchMetricsForPiece(piece_id) {
  const pieceRes = await fetch(
    `${SUPABASE_URL}/rest/v1/content_pieces?id=eq.${piece_id}&select=id,platform,metricool_post_id,clients(metricool_blog_id)`,
    { headers: svc() }
  );
  const arr = await pieceRes.json();
  const piece = arr[0];
  if (!piece) return { ok: false, error: 'Pieza no encontrada' };
  if (!piece.metricool_post_id) return { ok: false, error: 'Sin metricool_post_id (todavía no se sincronizó)' };
  const blogId = piece.clients?.metricool_blog_id;
  if (!blogId) return { ok: false, error: 'Cliente sin Metricool Blog ID' };

  // Metricool API v2 — endpoint approximado para insights de una publicación.
  // La shape exacta puede variar; lo hacemos defensivo.
  const url = `${METRICOOL_BASE_URL}/scheduler/posts/${encodeURIComponent(piece.metricool_post_id)}?blogId=${encodeURIComponent(blogId)}`;
  const mcRes = await fetch(url, { method: 'GET', headers: mcHeaders() });
  const txt = await mcRes.text();
  let data; try { data = JSON.parse(txt); } catch { data = { raw: txt }; }
  if (!mcRes.ok) {
    return { ok: false, error: `Metricool HTTP ${mcRes.status}`, details: txt.slice(0, 400) };
  }

  // Intentar extraer métricas de varios paths posibles
  const m = data?.metrics || data?.insights || data?.stats || data?.analytics || {};
  const metrics = {
    reach:    m.reach    ?? m.impressions ?? null,
    likes:    m.likes    ?? null,
    comments: m.comments ?? null,
    saves:    m.saves    ?? m.saved      ?? null,
    shares:   m.shares   ?? null,
    views:    m.views    ?? m.plays      ?? null,
    engagement_rate: m.engagement_rate ?? m.engagementRate ?? null,
    synced_at: new Date().toISOString(),
    raw: m,
  };

  // Si todas null, devolvemos el data crudo para que el usuario vea qué llegó
  const anyValue = Object.values(metrics).some(v => v !== null && typeof v !== 'object');
  if (!anyValue) {
    return { ok: false, error: 'Metricool no devolvió métricas reconocibles', details: JSON.stringify(data).slice(0, 400) };
  }

  // Persistir + marcar como publicada si Metricool reporta status
  const patchBody = { metrics };
  if (data?.status === 'published' || data?.publishedDate) {
    patchBody.status = 'published';
    patchBody.published_at = data.publishedDate || new Date().toISOString();
  }
  await fetch(`${SUPABASE_URL}/rest/v1/content_pieces?id=eq.${piece_id}`, {
    method: 'PATCH', headers: svc(),
    body: JSON.stringify(patchBody),
  });
  return { ok: true, piece_id, metrics };
}

// === Bulk sync: todas las pending de un cliente ===
async function syncPending(client_id) {
  // Busca pieces aprobadas, con scheduled_for futuro, sin metricool_post_id
  const url = `${SUPABASE_URL}/rest/v1/content_pieces?client_id=eq.${client_id}&status=eq.approved&metricool_post_id=is.null&select=id,title&order=scheduled_for.asc`;
  const r = await fetch(url, { headers: svc() });
  const pending = await r.json();
  const results = [];
  for (const p of pending) {
    try {
      const res = await scheduleSinglePiece(p.id);
      results.push({ piece_id: p.id, title: p.title, ...res });
    } catch (e) {
      results.push({ piece_id: p.id, title: p.title, ok: false, error: e.message });
    }
  }
  return { ok: true, total: pending.length, results, succeeded: results.filter(r => r.ok).length };
}

// === HANDLER ===
module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!METRICOOL_API_KEY || !METRICOOL_USER_ID) {
    return res.status(503).json({ error: 'Faltan METRICOOL_API_KEY o METRICOOL_USER_ID en Vercel env' });
  }

  const CRON_SECRET = process.env.CRON_SECRET || '';
  const esSecreto = CRON_SECRET && req.headers.authorization === `Bearer ${CRON_SECRET}`;
  if (!esSecreto) {
    try { await requireAdmin(req); }
    catch (e) { return res.status(e.status || 401).json({ error: e.message }); }
  }

  try {
    // === GET: pull métricas de una pieza ===
    if (req.method === 'GET') {
      const piece_id = (req.query?.piece_id || '').trim();
      if (!piece_id) return res.status(400).json({ error: 'Falta piece_id en query' });
      const out = await fetchMetricsForPiece(piece_id);
      return res.status(out.ok ? 200 : 502).json(out);
    }

    // === POST: schedule (single o bulk) ===
    if (req.method === 'POST') {
      let body;
      try { body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); }
      catch { return res.status(400).json({ error: 'Invalid JSON' }); }

      // Bulk sync de pending de un cliente
      if (body.sync_pending === true) {
        if (!body.client_id) return res.status(400).json({ error: 'Falta client_id para sync_pending' });
        const out = await syncPending(body.client_id);
        return res.status(200).json(out);
      }

      // Single piece
      const { piece_id } = body;
      if (!piece_id) return res.status(400).json({ error: 'Missing piece_id' });
      const out = await scheduleSinglePiece(piece_id);
      return res.status(out.ok ? 200 : 502).json(out);
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('[metricool] FATAL:', err && err.stack ? err.stack : err);
    return res.status(500).json({ error: err.message, stack: err.stack?.split('\n').slice(0, 5).join(' | ') });
  }
};
