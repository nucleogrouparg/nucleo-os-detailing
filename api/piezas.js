// ============================================================
// GET    /api/piezas?clientId=X                → lista las piezas del cliente
// GET    /api/piezas?clientId=X&id=Y            → una puntual
// POST   /api/piezas                            → crea una pieza (y su carpeta en Drive)
// PATCH  /api/piezas?id=X                        → edita (y resincroniza Drive si cambió algo que mueve la carpeta)
// DELETE /api/piezas?id=X                        → borra la fila (la carpeta de Drive se archiva en _Eliminadas, no se borra)
//
// Panel mínimo (Fase 4 de la migración): lo único que existía hasta ahora
// para cargar una pieza era entrar a Supabase a mano. Auth: admin.
//
// Programar en Metricool y "revisar EDITADO ahora" son acciones aparte
// (/api/metricool y /api/drive-sync?pieza=X&editado=1) -- este endpoint
// solo crea/edita la fila y mantiene la carpeta de Drive al día.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { db, cors, requireAdmin } = require('./_lib/db');
const piezasDrive = require('./_lib/drive-piezas');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY;

const PLATAFORMAS = ['ig_post', 'ig_reel', 'ig_story', 'linkedin', 'facebook', 'tiktok', 'youtube_short'];
const ESTADOS = ['idea', 'production', 'internal_review', 'corrections', 'rev_corrections', 'client_review', 'approved', 'scheduled', 'published'];

function supa() {
  return createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

const CRON_SECRET = process.env.CRON_SECRET || '';

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const esSecreto = CRON_SECRET && req.headers.authorization === `Bearer ${CRON_SECRET}`;
  if (!esSecreto) {
    try { await requireAdmin(req); }
    catch (e) { return res.status(e.status || 401).json({ error: e.message }); }
  }

  try {
    if (req.method === 'GET') {
      const { clientId, id } = req.query;
      if (id) {
        const pieza = (await db(`content_pieces?id=eq.${id}&select=*`))[0];
        if (!pieza) return res.status(404).json({ error: 'No existe esa pieza' });
        return res.status(200).json(pieza);
      }
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      const piezas = await db(`content_pieces?client_id=eq.${clientId}&select=*&order=created_at.desc&limit=500`);
      return res.status(200).json(piezas);
    }

    if (req.method === 'POST') {
      const { clientId, title, platform, copyBody, hashtags, scheduledFor, status, assetUrl, portada } = req.body || {};
      if (!clientId || !title) return res.status(400).json({ error: 'Faltan datos: clientId, title' });
      if (platform && !PLATAFORMAS.includes(platform)) {
        return res.status(400).json({ error: `platform debe ser una de: ${PLATAFORMAS.join(', ')}` });
      }
      if (status && !ESTADOS.includes(status)) {
        return res.status(400).json({ error: `status debe ser uno de: ${ESTADOS.join(', ')}` });
      }

      const row = {
        client_id: clientId,
        title,
        platform: platform || null,
        copy_body: copyBody || null,
        hashtags: hashtags || null,
        scheduled_for: scheduledFor || null,
        status: status || 'idea',
        asset_url: assetUrl || null,
        production_brief: portada ? { portada } : {},
      };
      const [pieza] = await db('content_pieces', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: row,
      });

      // Crea la carpeta de Drive ahora, sin esperar al cron -- hay alguien
      // en el panel esperando ver el link.
      const drive = await piezasDrive.sincronizarUna(supa(), pieza.id);
      return res.status(201).json({ pieza, drive });
    }

    if (req.method === 'PATCH') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`content_pieces?id=eq.${id}&select=*`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe esa pieza' });

      const { title, platform, copyBody, hashtags, scheduledFor, status, assetUrl, assetPortadaUrl, portada } = req.body || {};
      if (platform !== undefined && platform && !PLATAFORMAS.includes(platform)) {
        return res.status(400).json({ error: `platform debe ser una de: ${PLATAFORMAS.join(', ')}` });
      }
      if (status !== undefined && status && !ESTADOS.includes(status)) {
        return res.status(400).json({ error: `status debe ser uno de: ${ESTADOS.join(', ')}` });
      }

      const patch = {};
      if (title !== undefined) patch.title = title;
      if (platform !== undefined) patch.platform = platform || null;
      if (copyBody !== undefined) patch.copy_body = copyBody || null;
      if (hashtags !== undefined) patch.hashtags = hashtags || null;
      if (scheduledFor !== undefined) patch.scheduled_for = scheduledFor || null;
      if (status !== undefined) patch.status = status;
      if (assetUrl !== undefined) patch.asset_url = assetUrl || null;
      if (assetPortadaUrl !== undefined) patch.asset_portada_url = assetPortadaUrl || null;
      if (portada !== undefined) {
        patch.production_brief = { ...(actual.production_brief || {}), portada: portada || null };
      }

      const [pieza] = await db(`content_pieces?id=eq.${id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: patch,
      });

      // Si cambió el título, la fecha, el formato o el estado, la carpeta
      // puede tener que moverse o renombrarse -- lo decide sincronizarUna
      // mirando la fila (plan() no hace nada si no cambió nada relevante).
      const drive = await piezasDrive.sincronizarUna(supa(), id);
      return res.status(200).json({ pieza, drive });
    }

    if (req.method === 'DELETE') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`content_pieces?id=eq.${id}&select=*`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe esa pieza' });

      // La carpeta de Drive se archiva en _Eliminadas, no se borra: ahí
      // adentro está el material que grabó el equipo.
      await piezasDrive.alEliminar(supa(), actual);
      await db(`content_pieces?id=eq.${id}`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
