// ============================================================
// GET  /api/permisos?clientId=&userId=   → matriz Ver/Acciones por sección
//        admin: puede pedir la de cualquier userId de ese cliente.
//        cliente: solo puede pedir la SUYA — cualquier userId que mande se
//        ignora, siempre se usa el propio (para que nadie se entere qué
//        permisos tiene un compañero espiando la URL).
// POST /api/permisos                      → guarda la matriz completa
//        (solo admin: el que asigna los permisos siempre es Núcleo).
//
// Movimientos/Calendario/Precios/Pauta/Alertas ya chequean esta matriz de
// verdad (requireClientSectionAccess, en sus propios api/*.js). Resumen,
// Métricas y Clientes todavía NO — esas pantallas leen directo de Supabase
// por RLS, falta extender esas políticas para que miren esta tabla también.
// ============================================================

const { db, cors, requireAdmin, requireClientAccess } = require('./_lib/db');

const SECCIONES = ['resumen', 'movimientos', 'calendario', 'clientes', 'metricas', 'precios', 'pauta', 'alertas', 'configuracion'];

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      const { user, perfil } = await requireClientAccess(req, clientId);
      let { userId } = req.query;
      if (perfil.role === 'admin') {
        if (!userId) return res.status(400).json({ error: 'Falta userId' });
      } else {
        userId = user.id;
      }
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
