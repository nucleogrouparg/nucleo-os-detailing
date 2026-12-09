// ============================================================
// GET /api/usuarios?clientId=   → quién tiene acceso al panel de este cliente
//
// Solo lectura: alta/asignación/cambio de rol se hace desde
// System → Usuarios y accesos (usuarios-system.html, admin). Acá un cliente
// (o un admin viendo su panel) ve quién entra y con qué rol.
// ============================================================

const { db, cors, requireClientAccess } = require('./_lib/db');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { clientId } = req.query;
    if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
    await requireClientAccess(req, clientId);

    const asignaciones = await db(`user_clients?client_id=eq.${clientId}&select=user_id,rol_cliente`);
    if (!asignaciones.length) return res.status(200).json({ usuarios: [] });

    const rolPorUser = Object.fromEntries(asignaciones.map((a) => [a.user_id, a.rol_cliente]));
    const ids = [...new Set(asignaciones.map((a) => a.user_id))];
    const perfiles = await db(`profiles?id=in.(${ids.join(',')})&select=id,full_name,email,role&order=full_name.asc`);
    const usuarios = perfiles.map((p) => ({ ...p, rol_cliente: rolPorUser[p.id] }));
    return res.status(200).json({ usuarios });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
