// GET /api/google-calendar-connect?clientId= → devuelve la URL de Google
// a la que hay que mandar al navegador para conectar el Calendar de este
// cliente. No redirige de una porque lo llama un fetch() con sesión, no
// una navegación de browser (necesita volver {url}, no un 302).

const { cors, requireClientAccess } = require('./_lib/db');
const { urlConexion } = require('./_lib/google-calendar');

function redirectUriDe(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}/api/google-calendar-callback`;
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { clientId } = req.query;
    if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
    await requireClientAccess(req, clientId);

    const url = urlConexion(clientId, redirectUriDe(req));
    return res.status(200).json({ url });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
