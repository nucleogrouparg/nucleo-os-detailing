// GET    /api/google-calendar?clientId=  → { conectado, email, desde }
// DELETE /api/google-calendar?clientId=  → desconecta (borra la fila)
//
// Nunca devuelve el refresh_token -- sql/027 ya lo deja fuera de RLS para
// cualquiera que no sea admin, esto es la segunda capa (sanitiza incluso
// para el admin, que no lo necesita en el frontend).

const { cors, requireClientAccess } = require('./_lib/db');
const { estadoConexion, desconectar } = require('./_lib/google-calendar');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    const { clientId } = req.query;
    if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
    await requireClientAccess(req, clientId);

    if (req.method === 'GET') {
      return res.status(200).json(await estadoConexion(clientId));
    }
    if (req.method === 'DELETE') {
      await desconectar(clientId);
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
