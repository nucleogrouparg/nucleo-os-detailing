// ============================================================
// GET  /api/client-credenciales?clientId=                         → lista
//      sin descifrar: {servicio, usuario, tieneContrasena}
// GET  /api/client-credenciales?clientId=&revelar=1&servicio=      → una
//      sola credencial, descifrada
// POST /api/client-credenciales                                    → upsert
//      de una credencial ({clientId, servicio, usuario, password})
//
// Solo admin. Accesos internos (Facebook/Instagram/mail corporativo) que
// el equipo de Núcleo necesita guardar para operar la cuenta del cliente —
// la contraseña viaja cifrada (api/_lib/credenciales.js) y client_credenciales
// no tiene ninguna policy de RLS: solo esta API, con service role, la toca.
// ============================================================

const { db, cors, requireAdmin } = require('./_lib/db');
const { cifrar, descifrar } = require('./_lib/credenciales');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await requireAdmin(req);

    if (req.method === 'GET') {
      const { clientId, revelar, servicio } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });

      if (revelar === '1') {
        if (!servicio) return res.status(400).json({ error: 'Falta servicio' });
        const [fila] = await db(`client_credenciales?client_id=eq.${clientId}&servicio=eq.${encodeURIComponent(servicio)}&select=usuario,password_cifrada`);
        if (!fila) return res.status(404).json({ error: 'No hay credencial cargada para ese servicio' });
        return res.status(200).json({
          usuario: fila.usuario,
          password: fila.password_cifrada ? descifrar(fila.password_cifrada) : null,
        });
      }

      const filas = await db(`client_credenciales?client_id=eq.${clientId}&select=servicio,usuario,password_cifrada`);
      return res.status(200).json(filas.map((f) => ({
        servicio: f.servicio,
        usuario: f.usuario,
        tieneContrasena: !!f.password_cifrada,
      })));
    }

    if (req.method === 'POST') {
      const { clientId, servicio, usuario, password } = req.body || {};
      if (!clientId || !servicio) return res.status(400).json({ error: 'Falta clientId o servicio' });

      // password ausente (no undefined vacío) = no la tocaron, mantener la
      // que ya había guardada — si no, cada edición de "usuario" borraría
      // la contraseña cargada antes.
      let password_cifrada;
      if (password === undefined) {
        const [existente] = await db(`client_credenciales?client_id=eq.${clientId}&servicio=eq.${encodeURIComponent(servicio)}&select=password_cifrada`);
        password_cifrada = existente ? existente.password_cifrada : null;
      } else {
        password_cifrada = password ? cifrar(password) : null;
      }

      await db('client_credenciales?on_conflict=client_id,servicio', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: { client_id: clientId, servicio, usuario: usuario || null, password_cifrada },
      });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
