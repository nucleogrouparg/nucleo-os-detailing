// ============================================================
// GET    /api/movimientos?clientId=&desde=&hasta=   → lista por rango de fechas
// GET    /api/movimientos?clientId=&id=              → uno puntual
// POST   /api/movimientos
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
//
// El GET devuelve las filas tal cual las lee hoy frontend/caja.html por
// Supabase directo (mismo select) — es para que un llamador sin sesión de
// usuario (el bot de WhatsApp de rdetail-bot, vía X-Bot-Key) pueda sumar
// lo ya cargado por fecha; el cálculo de totales lo hace quien llama.
// ============================================================

const { db, cors, requireClientSectionAccess } = require('./_lib/db');
const { matchLead } = require('./_lib/telefono');
const { registrarIngreso, saldoTurno } = require('./_lib/pagos');

// Set cerrado de categorías de gasto (sql/024) — todo gasto nuevo, venga del
// panel o del bot, tiene que traer una de estas; `categoria` sigue siendo el
// motivo en texto libre ("por qué"), esto es el balde fijo ("en qué").
const CATEGORIAS_GASTO = ['Alquiler y Servicio', 'Sueldos', 'Publicidad', 'Insumos', 'Extras'];

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId, desde, hasta, id, waMsgId } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      await requireClientSectionAccess(req, clientId, 'movimientos');

      // Lookup exacto por un mensaje de WhatsApp: el que lo creó (dedup de un
      // webhook reentregado) o CUALQUIERA de los ecos con los que el bot lo
      // confirmó alguna vez (encontrar el movimiento al citarlo para
      // corregir/borrar, sql/033) — matchea contra wa_msg_id o el array
      // wa_eco_msg_ids, rdetail-bot no siempre sabe cuál de los dos es.
      if (waMsgId) {
        const q = encodeURIComponent(waMsgId);
        const movimientos = await db(`movimientos_negocio?client_id=eq.${clientId}&or=(wa_msg_id.eq.${q},wa_eco_msg_ids.cs.{${q}})&select=id`);
        return res.status(200).json(movimientos);
      }

      if (id) {
        const movimientos = await db(
          `movimientos_negocio?id=eq.${id}&client_id=eq.${clientId}&select=*,crm_leads(nombre,telefono)`
        );
        return res.status(200).json(movimientos);
      }

      if (!desde || !hasta) return res.status(400).json({ error: 'Faltan datos: desde, hasta (o id)' });
      const movimientos = await db(
        `movimientos_negocio?client_id=eq.${clientId}&fecha=gte.${desde}&fecha=lte.${hasta}&select=*,crm_leads(nombre,telefono,created_at)&order=fecha.desc,created_at.desc`
      );
      return res.status(200).json(movimientos);
    }

    if (req.method === 'POST') {
      const { clientId, tipo, monto, categoria, categoriaGasto, fecha, cliente, turnoId, leadId, waMsgId, waEcoMsgId, forzar } = req.body || {};
      if (!clientId || !tipo || !monto) {
        return res.status(400).json({ error: 'Faltan datos: clientId, tipo, monto' });
      }
      if (!['ingreso', 'gasto'].includes(tipo)) {
        return res.status(400).json({ error: 'tipo debe ser ingreso o gasto' });
      }
      await requireClientSectionAccess(req, clientId, 'movimientos', { acciones: true });

      if (tipo === 'gasto') {
        if (!CATEGORIAS_GASTO.includes(categoriaGasto)) {
          return res.status(400).json({ error: `categoriaGasto debe ser una de: ${CATEGORIAS_GASTO.join(', ')}` });
        }
        const [mov] = await db('movimientos_negocio', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: { client_id: clientId, tipo: 'gasto', monto, categoria: categoria || null, categoria_gasto: categoriaGasto, fecha: fecha || undefined, wa_msg_id: waMsgId || null, wa_eco_msg_ids: waEcoMsgId ? [waEcoMsgId] : [] },
        });
        return res.status(201).json({ movimiento: mov });
      }

      // tipo === 'ingreso', con turno explícito (p. ej. "Registrar pago del
      // restante" desde el modal de un turno) — no hace falta adivinar lead.
      if (turnoId) {
        const turno = (await db(`turnos?id=eq.${turnoId}&client_id=eq.${clientId}&select=crm_lead_id`))[0];
        if (!turno) return res.status(400).json({ error: 'Ese turno no existe para este cliente' });
        // Un pago que deja el restante en negativo casi siempre significa que
        // el precio acordado del turno está mal cargado (ver incidente turno
        // Carlos Alberto Mena, 15/12/2026), no que cobraron de más. `forzar`
        // es la salida para el caso real (propina, redondeo).
        if (!forzar) {
          const saldoActual = await saldoTurno(turnoId);
          const restante = saldoActual ? Number(saldoActual.saldo) : 0;
          if (Number(monto) > restante) {
            return res.status(400).json({
              error: `Ese pago ($${Number(monto).toLocaleString('es-AR')}) es mayor al restante de este turno ($${restante.toLocaleString('es-AR')}). Revisá el precio acordado del turno antes de cargarlo.`,
            });
          }
        }
        const resultado = await registrarIngreso({
          clientId, leadId: turno.crm_lead_id, turnoId, monto, categoria, matchTipo: 'exacto', fecha, waMsgId, waEcoMsgId,
        });
        return res.status(201).json({ ...resultado, lead: null, match_tipo: 'exacto' });
      }

      // tipo === 'ingreso', con lead explícito pero SIN turno (p. ej. rdetail-bot:
      // un pago que no matcheó ningún turno con saldo pendiente, pero sí a un
      // cliente ya cargado — recién después de que una persona lo confirmó de
      // una lista, nunca una adivinanza del bot). matchTipo 'exacto': lo eligió
      // un humano, no un heurístico de teléfono.
      if (leadId) {
        const lead = (await db(`crm_leads?id=eq.${leadId}&client_id=eq.${clientId}&select=id,nombre,telefono`))[0];
        if (!lead) return res.status(400).json({ error: 'Ese cliente no existe para este cliente' });
        const resultado = await registrarIngreso({ clientId, leadId, monto, categoria, matchTipo: 'exacto', fecha, waMsgId, waEcoMsgId });
        return res.status(201).json({ ...resultado, lead, match_tipo: 'exacto' });
      }

      // tipo === 'ingreso', sin turno — matchea por teléfono/nombre como siempre.
      const { lead, tipo: matchTipo } = await matchLead(clientId, cliente || {});
      const resultado = await registrarIngreso({
        clientId,
        leadId: lead ? lead.id : null,
        monto,
        categoria,
        matchTipo,
        fecha,
        waMsgId,
        waEcoMsgId,
      });
      return res.status(201).json({ ...resultado, lead, match_tipo: matchTipo });
    }

    if (req.method === 'PATCH') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`movimientos_negocio?id=eq.${id}&select=client_id,tipo,wa_eco_msg_ids`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe ese movimiento' });
      await requireClientSectionAccess(req, actual.client_id, 'movimientos', { acciones: true });

      const { monto, categoria, categoriaGasto, fecha, turnoId, gastoFijoId, waEcoMsgId } = req.body || {};
      const patch = {};
      if (monto !== undefined) patch.monto = monto;
      if (categoria !== undefined) patch.categoria = categoria || null;
      if (fecha !== undefined) patch.fecha = fecha;
      // Se AGREGA al array en vez de pisarlo (sql/033) — mismo motivo que en
      // turnos.js: cualquier confirmación anterior tiene que seguir sirviendo
      // para citar.
      if (waEcoMsgId) {
        const previos = actual.wa_eco_msg_ids || [];
        if (!previos.includes(waEcoMsgId)) patch.wa_eco_msg_ids = [...previos, waEcoMsgId];
      }
      // Vincular a mano un gasto ya cargado con la plantilla recurrente que
      // lo generaría (sql/023) — p. ej. para que un gasto migrado de un
      // panel viejo, con el mismo texto que una plantilla nueva, pase a
      // contar como "fijo" sin tener que borrarlo y recrearlo.
      if (gastoFijoId !== undefined && actual.tipo === 'gasto') patch.gasto_fijo_id = gastoFijoId || null;
      if (categoriaGasto !== undefined && actual.tipo === 'gasto') {
        if (categoriaGasto && !CATEGORIAS_GASTO.includes(categoriaGasto)) {
          return res.status(400).json({ error: `categoriaGasto debe ser una de: ${CATEGORIAS_GASTO.join(', ')}` });
        }
        patch.categoria_gasto = categoriaGasto || null;
      }

      // Vincular/desvincular un ingreso "sin vincular" a un turno a mano.
      if (turnoId !== undefined && actual.tipo === 'ingreso') {
        patch.turno_id = turnoId || null;
        patch.match_tipo = turnoId ? 'exacto' : 'sin_vincular';
        if (turnoId) {
          const turno = (await db(`turnos?id=eq.${turnoId}&client_id=eq.${actual.client_id}&select=crm_lead_id`))[0];
          if (!turno) return res.status(400).json({ error: 'Ese turno no existe para este cliente' });
          patch.crm_lead_id = turno.crm_lead_id;
        }
      }

      const [mov] = await db(`movimientos_negocio?id=eq.${id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: patch,
      });
      return res.status(200).json({ movimiento: mov });
    }

    if (req.method === 'DELETE') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`movimientos_negocio?id=eq.${id}&select=client_id`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe ese movimiento' });
      await requireClientSectionAccess(req, actual.client_id, 'movimientos', { acciones: true });
      await db(`movimientos_negocio?id=eq.${id}`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
