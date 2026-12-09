// ============================================================
// POST /api/invitar-usuario   → { email, fullName? }
//
// Crea la cuenta y le manda a esa persona el mail de Supabase para
// confirmarla y poner su propia contraseña — sin que tenga que pasar por
// "Crear cuenta" en el login. Solo admin: es la forma de sumar a alguien
// eligiendo vos el mail, en vez de esperar a que se registre solo.
//
// Usa el Admin API de Supabase Auth (/auth/v1/invite) con el service role,
// igual que scripts/dev-server.js hace con /auth/v1/admin/users — nunca
// expone esta key al frontend.
// ============================================================

const { cors, requireAdmin, svc } = require('./_lib/db');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    await requireAdmin(req);
    const { email, fullName } = req.body || {};
    if (!email) return res.status(400).json({ error: 'Falta email' });

    const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/invite`, {
      method: 'POST',
      headers: svc(),
      body: JSON.stringify({ email, data: { full_name: fullName || null } }),
    });
    const data = await r.json();
    if (!r.ok) {
      const msg = data.msg || data.error_description || data.message || 'No se pudo invitar';
      return res.status(r.status).json({ error: /already registered|already exists/i.test(msg) ? 'Ese mail ya tiene una cuenta creada.' : msg });
    }

    return res.status(200).json({ userId: data.id });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
