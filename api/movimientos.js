// ============================================================
// POST /api/movimientos
//
// Carga un ingreso o un gasto del negocio del cliente.
//
// Un ingreso ("120k de Fran" / "120k de 8472" / "120k 1134829012") resuelve
// solo a qué cliente corresponde (telefono.js) y se aplica al turno
// pendiente más antiguo de esa persona (pagos.js). Si el texto no trae
// ningún dato de cliente, no adivina: body.cliente debe venir vacío y el
// movimiento queda sin vincular — quien llama a este endpoint (bot o panel)
// es responsable de pedirlo antes de guardar.
//
// Un gasto no necesita cliente: no se intenta matchear.
// ============================================================

const { db, cors, requireClientAccess } = require('./_lib/db');
const { matchLead } = require('./_lib/telefono');
const { registrarIngreso } = require('./_lib/pagos');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { clientId, tipo, monto, categoria, fecha, cliente } = req.body || {};
    if (!clientId || !tipo || !monto) {
      return res.status(400).json({ error: 'Faltan datos: clientId, tipo, monto' });
    }
    if (!['ingreso', 'gasto'].includes(tipo)) {
      return res.status(400).json({ error: 'tipo debe ser ingreso o gasto' });
    }
    await requireClientAccess(req, clientId);

    if (tipo === 'gasto') {
      const [mov] = await db('movimientos_negocio', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: { client_id: clientId, tipo: 'gasto', monto, categoria: categoria || null, fecha: fecha || undefined },
      });
      return res.status(201).json({ movimiento: mov });
    }

    // tipo === 'ingreso'
    const { lead, tipo: matchTipo } = await matchLead(clientId, cliente || {});
    const resultado = await registrarIngreso({
      clientId,
      leadId: lead ? lead.id : null,
      monto,
      categoria,
      matchTipo,
      fecha,
    });
    return res.status(201).json({ ...resultado, lead, match_tipo: matchTipo });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
