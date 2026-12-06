// ============================================================
// GET /api/clientes
//
// Lista de clientes con los KPIs que muestra System → Clientes: turnos de
// hoy, saldo pendiente total y cuántos turnos quedaron sin vincular. Solo
// admin: es la pantalla que ve todos los clientes juntos.
// ============================================================

const { db, cors, requireAdmin } = require('./_lib/db');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    await requireAdmin(req);

    const clientes = await db('clients?select=*&order=nombre.asc');
    const hoy = new Date().toISOString().slice(0, 10);

    const conKpis = await Promise.all(
      clientes.map(async (c) => {
        const [turnosHoy, saldos, sinVincular] = await Promise.all([
          db(`turnos?client_id=eq.${c.id}&fecha_hora=gte.${hoy}&fecha_hora=lte.${hoy}T23:59:59&select=id`),
          db(`turnos_saldo?client_id=eq.${c.id}&saldo=gt.0&select=saldo`),
          db(`turnos?client_id=eq.${c.id}&match_tipo=eq.sin_vincular&fecha_hora=gte.${hoy}&select=id`),
        ]);
        const saldoPendiente = saldos.reduce((acc, s) => acc + Number(s.saldo || 0), 0);
        return {
          ...c,
          turnos_hoy: turnosHoy.length,
          saldo_pendiente: saldoPendiente,
          turnos_sin_vincular_hoy: sinVincular.length,
        };
      })
    );

    return res.status(200).json(conKpis);
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
