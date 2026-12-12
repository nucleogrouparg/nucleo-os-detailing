// GET /api/google-calendar-callback?code=&state= → Google redirige ACÁ
// directo en el navegador del usuario, sin el header Authorization de
// siempre. Por eso no hay requireClientAccess: la identidad del cliente
// sale del state firmado (verificarState), no de una sesión.

const { cors, db } = require('./_lib/db');
const {
  verificarState,
  intercambiarCodigo,
  obtenerEmail,
  crearCalendarioDedicado,
  guardarConexion,
} = require('./_lib/google-calendar');

function redirectUriDe(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}/api/google-calendar-callback`;
}

module.exports = async function handler(req, res) {
  cors(res);
  const { code, state, error } = req.query;
  let clientId = null;

  try {
    if (error) throw new Error(String(error));
    if (!code || !state) throw new Error('Falta code o state');
    clientId = verificarState(state);

    const tokens = await intercambiarCodigo(code, redirectUriDe(req));
    if (!tokens.refresh_token) {
      throw new Error('Google no devolvió refresh_token, volvé a intentar');
    }
    const email = await obtenerEmail(tokens.access_token);

    const [cliente] = await db(`clients?id=eq.${clientId}&select=nombre`);
    const calendarId = await crearCalendarioDedicado(tokens.access_token, (cliente && cliente.nombre) || 'cliente');

    await guardarConexion(clientId, { refreshToken: tokens.refresh_token, calendarId, email });

    return res.redirect(302, `/configuracion.html?client=${clientId}&google=ok`);
  } catch (e) {
    console.error('Google Calendar callback:', e.message);
    const destino = clientId ? `/configuracion.html?client=${clientId}&google=error` : '/configuracion.html?google=error';
    return res.redirect(302, destino);
  }
};
