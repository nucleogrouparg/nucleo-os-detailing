// ============================================================
// El saldo de un turno no se guarda, se calcula: precio_acordado menos la
// suma de ingresos vinculados (ver la vista turnos_saldo, sql/002).
//
// Cargar un ingreso ("120k de Fran", "120k de 8472", "120k 1134829012") ya
// resolvió a qué lead corresponde (telefono.js); acá se decide a qué TURNO
// de ese lead se le aplica la plata: el pendiente más antiguo primero
// (FIFO — decisión de Nahuel, 05/12/2026, default razonable hasta que diga
// otra cosa).
// ============================================================

const { db } = require('./db');

async function saldoTurno(turnoId) {
  return (await db(`turnos_saldo?turno_id=eq.${turnoId}&select=*`))[0] || null;
}

async function turnoPendienteMasAntiguo(clientId, leadId) {
  const rows = await db(
    `turnos_saldo?client_id=eq.${clientId}&crm_lead_id=eq.${leadId}&saldo=gt.0&order=fecha_hora.asc&limit=1&select=*`
  );
  return rows[0] || null;
}

// Registra un ingreso. Si no se pasa turnoId explícito pero sí un leadId,
// lo aplica al turno pendiente más antiguo de ese lead; si ninguno tiene
// saldo, el ingreso queda sin turno asociado (p. ej. un pago adelantado).
async function registrarIngreso({ clientId, leadId, turnoId, monto, categoria, matchTipo, fecha, waMsgId, waEcoMsgId }) {
  let destino = turnoId || null;
  if (!destino && leadId) {
    const turno = await turnoPendienteMasAntiguo(clientId, leadId);
    destino = turno ? turno.turno_id : null;
  }
  const [mov] = await db('movimientos_negocio', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: {
      client_id: clientId,
      turno_id: destino,
      crm_lead_id: leadId || null,
      tipo: 'ingreso',
      monto,
      categoria: categoria || null,
      match_tipo: matchTipo || 'sin_vincular',
      fecha: fecha || undefined,
      wa_msg_id: waMsgId || null,
      wa_eco_msg_ids: waEcoMsgId ? [waEcoMsgId] : [],
    },
  });
  const saldo = destino ? await saldoTurno(destino) : null;
  return { movimiento: mov, turno_id: destino, saldo };
}

module.exports = { saldoTurno, turnoPendienteMasAntiguo, registrarIngreso };
