// GET /api/cliente-config?clientId=   → { cupoSimultaneo }
//
// Config de `clients` que necesita leer rdetail-bot (vía X-Bot-Key) y que
// no vive en ningún otro endpoint accesible sin ser admin (api/clientes.js
// es admin-only, es la pantalla de alta de System → Clientes). Se arranca
// solo con cupo_simultaneo (para "¿hay lugar el sábado a las 10?"); si
// hace falta otro campo de `clients` para el bot más adelante, se agrega
// acá, no se vuelve a crear otro endpoint.

const { db, cors, requireClientAccess } = require('./_lib/db');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { clientId } = req.query;
    if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
    await requireClientAccess(req, clientId);

    const [cliente] = await db(`clients?id=eq.${clientId}&select=cupo_simultaneo`);
    if (!cliente) return res.status(404).json({ error: 'No existe ese cliente' });
    return res.status(200).json({ cupoSimultaneo: cliente.cupo_simultaneo || null });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
