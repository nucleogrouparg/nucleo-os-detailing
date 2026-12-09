// ============================================================
// GET  /api/permisos?clientId=&userId=   → matriz Ver/Acciones por sección
// POST /api/permisos                      → guarda la matriz completa
//
// Solo admin. Esto SOLO GUARDA — ninguna pantalla del panel chequea todavía
// estos permisos para decidir qué mostrar; sigue mandando profiles.role +
// user_clients como siempre. Es la base para cuando se decida aplicar el
// enforcement de verdad.
// ============================================================

const { db, cors, requireAdmin } = require('./_lib/db');

const SECCIONES = ['resumen', 'movimientos', 'calendario', 'clientes', 'metricas', 'precios', 'pauta', 'alertas', 'configuracion'];

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId, userId } = req.query;
      if (!clientId || !userId) return res.status(400).json({ error: 'Faltan clientId y userId' });
      await requireAdmin(req);
      const filas = await db(`user_client_permisos?client_id=eq.${clientId}&user_id=eq.${userId}&select=seccion,ver,acciones`);
      const porSeccion = Object.fromEntries(filas.map((f) => [f.seccion, f]));
      const matriz = SECCIONES.map((s) => porSeccion[s] || { seccion: s, ver: true, acciones: true });
      return res.status(200).json({ matriz });
    }

    if (req.method === 'POST') {
      const { clientId, userId, matriz } = req.body || {};
      if (!clientId || !userId || !Array.isArray(matriz)) {
        return res.status(400).json({ error: 'Faltan clientId, userId y matriz' });
      }
      await requireAdmin(req);
      const filas = matriz
        .filter((f) => SECCIONES.includes(f.seccion))
        .map((f) => ({ user_id: userId, client_id: clientId, seccion: f.seccion, ver: !!f.ver, acciones: !!f.acciones }));
      await db('user_client_permisos?on_conflict=user_id,client_id,seccion', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: filas,
      });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
