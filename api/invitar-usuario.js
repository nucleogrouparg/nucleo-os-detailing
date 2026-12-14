// ============================================================
// POST /api/invitar-usuario   → { email, fullName?, password? }
//
// Sin password: crea la cuenta y le manda a esa persona el mail de
// Supabase para confirmarla y poner su propia contraseña — sin que tenga
// que pasar por "Crear cuenta" en el login. Es la forma de sumar a alguien
// eligiendo vos el mail, en vez de esperar a que se registre solo.
//
// Con password: crea la cuenta YA confirmada con esa contraseña — nosotros
// la generamos y se la pasamos nosotros (ej. por WhatsApp), sin depender
// de que la persona revise un mail. Pensado sobre todo para el personal de
// un cliente, que el dueño/encargado suma y después le cuenta a mano.
//
// Solo admin. Usa el Admin API de Supabase Auth (/auth/v1/invite o
// /auth/v1/admin/users según el caso) con el service role, igual que
// scripts/dev-server.js hace con /auth/v1/admin/users — nunca expone esta
// key al frontend.
// ============================================================

const { cors, requireAdmin, svc } = require('./_lib/db');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    await requireAdmin(req);
    const { email, fullName, password } = req.body || {};
    if (!email) return res.status(400).json({ error: 'Falta email' });

    const url = password
      ? `${process.env.SUPABASE_URL}/auth/v1/admin/users`
      : `${process.env.SUPABASE_URL}/auth/v1/invite`;
    const body = password
      ? { email, password, email_confirm: true, user_metadata: { full_name: fullName || null } }
      : { email, data: { full_name: fullName || null } };

    const r = await fetch(url, { method: 'POST', headers: svc(), body: JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) {
      const msg = data.msg || data.error_description || data.message || 'No se pudo crear el usuario';
      return res.status(r.status).json({ error: /already registered|already exists/i.test(msg) ? 'Ese mail ya tiene una cuenta creada.' : msg });
    }

    return res.status(200).json({ userId: data.id });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
