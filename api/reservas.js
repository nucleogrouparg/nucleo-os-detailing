// ============================================================
// GET /api/reservas?fecha=YYYY-MM-DD   → turnos de TODOS los clientes en
//                                         ese día (default: hoy)
//
// Para System → Reservas: la agenda del día cruzando todos los clientes
// juntos, sin tener que entrar a Turnos de cada uno. Solo admin.
// ============================================================

const { db, cors, requireAdmin } = require('./_lib/db');
const { saldoTurno } = require('./_lib/pagos');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    await requireAdmin(req);

    const fecha = req.query.fecha || new Date().toISOString().slice(0, 10);
    const turnos = await db(
      `turnos?fecha_hora=gte.${fecha}&fecha_hora=lte.${fecha}T23:59:59&order=fecha_hora.asc&select=*,clients(nombre),client_services(nombre),crm_leads(nombre,telefono)`
    );

    const conSaldo = await Promise.all(turnos.map(async (t) => ({ ...t, saldo: await saldoTurno(t.id) })));

    return res.status(200).json({ fecha, turnos: conSaldo });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
