// ============================================================
// GET  /api/turnos?clientId=&desde=&hasta=   → lista con saldo
// POST /api/turnos                           → crea un turno
//
// Body de POST:
//   { clientId, servicioId, fechaHora, vehiculo, precioAcordado, sena,
//     origen, cliente: { telefonoCompleto?, ultimos4?, nombre? } }
//
// El formulario solo pide Precio acordado y Seña (opcional); Restante nunca
// se tipea, sale de la vista turnos_saldo.
// ============================================================

const { db, cors, requireClientSectionAccess, hoyAR } = require('./_lib/db');
const { matchLead } = require('./_lib/telefono');
const { saldoTurno, registrarIngreso } = require('./_lib/pagos');
const { sincronizarTurno, borrarEventoTurno, nombreDeNotas } = require('./_lib/google-calendar');

// Un precio real de detailing nunca baja de esto — por debajo, es casi
// seguro un placeholder tipeado para completar el form y corregir después
// (ver incidente turno Carlos Alberto Mena, 15/12/2026: quedó en $1 y un
// pago posterior dejó el restante en negativo).
const PRECIO_MINIMO = 1000;

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId, desde, hasta, id, pendientes, ids, waMsgId } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      await requireClientSectionAccess(req, clientId, 'calendario');

      // Lookup exacto por un mensaje de WhatsApp: el que lo creó (dedup de un
      // webhook reentregado) o CUALQUIERA de los ecos con los que el bot lo
      // confirmó alguna vez (encontrar el turno al citarlo para
      // corregir/borrar, aunque se cite la reserva original y no la última
      // corrección — ver sql/033) — rdetail-bot no siempre sabe cuál es, así
      // que matchea contra wa_msg_id o el array wa_eco_msg_ids.
      if (waMsgId) {
        const q = encodeURIComponent(waMsgId);
        const turnos = await db(`turnos?client_id=eq.${clientId}&or=(wa_msg_id.eq.${q},wa_eco_msg_ids.cs.{${q}})&select=id`);
        return res.status(200).json(turnos);
      }

      // Un turno puntual (p. ej. para abrirlo desde un pago vinculado en Caja),
      // sin importar el mes en que esté.
      if (id) {
        const turnos = await db(
          `turnos?id=eq.${id}&client_id=eq.${clientId}&select=*,client_services(nombre),crm_leads(nombre,telefono)`
        );
        const conSaldo = await Promise.all(turnos.map(async (t) => ({ ...t, saldo: await saldoTurno(t.id) })));
        return res.status(200).json(conSaldo);
      }

      // Turnos con saldo pendiente, para el selector de "vincular pago a turno"
      // en Caja — con servicio/vehículo/cliente, para poder reconocer CUÁL es
      // sin tener que adivinar solo por fecha y monto.
      if (pendientes) {
        const turnos = await db(
          `turnos?client_id=eq.${clientId}&order=fecha_hora.desc&limit=200&select=id,fecha_hora,precio_acordado,vehiculo,notas,client_services(nombre),crm_leads(nombre,telefono)`
        );
        const conSaldo = await Promise.all(turnos.map(async (t) => ({ ...t, saldo: await saldoTurno(t.id) })));
        const pendientes_ = conSaldo
          .filter((t) => t.saldo && Number(t.saldo.saldo) > 0)
          .slice(0, 50)
          .map((t) => ({
            turno_id: t.id,
            fecha_hora: t.fecha_hora,
            precio_acordado: t.precio_acordado,
            saldo: t.saldo.saldo,
            servicio: t.client_services ? t.client_services.nombre : null,
            vehiculo: (t.vehiculo && t.vehiculo.tipo) || null,
            cliente: t.crm_leads ? [t.crm_leads.nombre, t.crm_leads.telefono].filter(Boolean).join(' · ') : (t.notas || null),
          }));
        return res.status(200).json(pendientes_);
      }

      // Saldo + contexto de una lista de turnos (Caja: cuánto resta de CADA
      // turno al que un pago está vinculado, y de qué turno se trata —
      // cliente/servicio/vehículo — para no mostrar la fila "a ciegas").
      if (ids) {
        const lista = String(ids).split(',').filter(Boolean);
        if (!lista.length) return res.status(200).json([]);
        const turnos = await db(
          `turnos?client_id=eq.${clientId}&id=in.(${lista.join(',')})&select=id,fecha_hora,client_services(nombre),vehiculo,notas,crm_leads(nombre,telefono)`
        );
        const rows = await Promise.all(turnos.map(async (t) => {
          const saldo = await saldoTurno(t.id);
          return {
            turno_id: t.id,
            saldo: saldo ? saldo.saldo : null,
            fecha_hora: t.fecha_hora,
            servicio: t.client_services ? t.client_services.nombre : null,
            vehiculo: (t.vehiculo && t.vehiculo.tipo) || null,
            cliente: t.crm_leads ? [t.crm_leads.nombre, t.crm_leads.telefono].filter(Boolean).join(' · ') : (t.notas || null),
          };
        }));
        return res.status(200).json(rows);
      }

      const d0 = desde || hoyAR();
      const d1 = hasta || d0;
      const turnos = await db(
        `turnos?client_id=eq.${clientId}&fecha_hora=gte.${d0}&fecha_hora=lte.${d1}T23:59:59&estado=neq.cancelado&order=fecha_hora.asc&select=*,client_services(nombre),crm_leads(nombre,telefono,created_at)`
      );
      const conSaldo = await Promise.all(
        turnos.map(async (t) => ({ ...t, saldo: await saldoTurno(t.id) }))
      );
      return res.status(200).json(conSaldo);
    }

    if (req.method === 'POST') {
      const { clientId, servicioId, fechaHora, vehiculo, precioAcordado, sena, origen, notas, cliente, waMsgId, waEcoMsgId } = req.body || {};
      if (!clientId || !fechaHora || !precioAcordado) {
        return res.status(400).json({ error: 'Faltan datos: clientId, fechaHora, precioAcordado' });
      }
      if (Number(precioAcordado) < PRECIO_MINIMO) {
        return res.status(400).json({ error: `Precio acordado demasiado bajo ($${Number(precioAcordado)}) — ¿un placeholder en vez del precio real?` });
      }
      await requireClientSectionAccess(req, clientId, 'calendario', { acciones: true });

      const { lead, tipo } = await matchLead(clientId, cliente || {});

      const [turno] = await db('turnos', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          client_id: clientId,
          servicio_id: servicioId || null,
          crm_lead_id: lead ? lead.id : null,
          fecha_hora: fechaHora,
          vehiculo: vehiculo || {},
          origen: origen || 'manual',
          match_tipo: tipo,
          precio_acordado: precioAcordado,
          notas: notas || null,
          wa_msg_id: waMsgId || null,
          wa_eco_msg_ids: waEcoMsgId ? [waEcoMsgId] : [],
        },
      });

      // Si llevaba lead pero el lead no había llegado a "turno" todavía, avanza la etapa.
      if (lead && lead.etapa !== 'turno' && lead.etapa !== 'cliente') {
        await db(`crm_leads?id=eq.${lead.id}`, { method: 'PATCH', body: { etapa: 'turno' } });
      }

      let saldo = null;
      if (Number(sena) > 0) {
        const r = await registrarIngreso({
          clientId, leadId: lead ? lead.id : null, turnoId: turno.id,
          monto: sena, categoria: 'Seña', matchTipo: tipo,
        });
        saldo = r.saldo;
      } else {
        saldo = await saldoTurno(turno.id);
      }

      // Espejo en Google Calendar (si el cliente lo conectó) -- nunca tira,
      // un problema de Google no puede frenar la creación del turno.
      let servicioNombre = null, duracionMin = 60;
      if (servicioId) {
        const [s] = await db(`client_services?id=eq.${servicioId}&select=nombre,duracion_min`);
        if (s) { servicioNombre = s.nombre; duracionMin = s.duracion_min; }
      }
      const clienteNombre = (lead && lead.nombre) || nombreDeNotas(notas);
      const telefono = (cliente && cliente.telefonoCompleto) || (lead && lead.telefono) || null;
      const { eventId } = await sincronizarTurno(clientId, turno, { clienteNombre, telefono, servicioNombre, duracionMin, saldoInfo: saldo });
      if (eventId) await db(`turnos?id=eq.${turno.id}`, { method: 'PATCH', body: { google_event_id: eventId } });

      return res.status(201).json({ turno, lead, match_tipo: tipo, saldo });
    }

    if (req.method === 'PATCH') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`turnos?id=eq.${id}&select=client_id,wa_eco_msg_ids`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe ese turno' });
      await requireClientSectionAccess(req, actual.client_id, 'calendario', { acciones: true });

      const { servicioId, fechaHora, vehiculo, precioAcordado, estado, notas, cliente, waEcoMsgId } = req.body || {};
      const patch = {};
      if (servicioId !== undefined) patch.servicio_id = servicioId;
      if (fechaHora !== undefined) patch.fecha_hora = fechaHora;
      if (vehiculo !== undefined) patch.vehiculo = vehiculo;
      if (precioAcordado !== undefined) {
        if (Number(precioAcordado) < PRECIO_MINIMO) {
          return res.status(400).json({ error: `Precio acordado demasiado bajo ($${Number(precioAcordado)}) — ¿un placeholder en vez del precio real?` });
        }
        patch.precio_acordado = precioAcordado;
      }
      if (estado !== undefined) patch.estado = estado;
      if (notas !== undefined) patch.notas = notas;
      // Se AGREGA al array en vez de pisarlo (sql/033): cada corrección manda
      // un mensaje de confirmación nuevo, y cualquiera de los anteriores —
      // incluida la reserva original — tiene que seguir sirviendo para citar.
      if (waEcoMsgId) {
        const previos = actual.wa_eco_msg_ids || [];
        if (!previos.includes(waEcoMsgId)) patch.wa_eco_msg_ids = [...previos, waEcoMsgId];
      }

      // Si en el modal se tocó teléfono/nombre, re-matchea para no dejar el
      // turno vinculado a un lead viejo o sin nombre corregido.
      let reMatch = null;
      if (cliente && (cliente.telefonoCompleto || cliente.ultimos4)) {
        const { lead, tipo } = await matchLead(actual.client_id, cliente);
        if (lead) patch.crm_lead_id = lead.id;
        patch.match_tipo = tipo;
        reMatch = { leadId: lead ? lead.id : null, tipo };
      }

      const [turno] = await db(`turnos?id=eq.${id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: patch,
      });

      // Los pagos ya cargados contra este turno (p. ej. la seña) se hicieron
      // con el cliente que se pudo identificar EN ESE MOMENTO. Si el
      // re-match de arriba encontró algo distinto, esos pagos quedan
      // vinculados al cliente viejo para siempre si no se actualizan acá.
      if (reMatch) {
        await db(`movimientos_negocio?turno_id=eq.${id}`, {
          method: 'PATCH',
          body: { crm_lead_id: reMatch.leadId, match_tipo: reMatch.tipo },
        });
      }

      const saldo = await saldoTurno(id);

      // Espejo en Google Calendar: si lo cancelaron, se borra el evento en
      // vez de actualizarlo. El resto de los cambios (horario, servicio,
      // etc.) actualiza el evento que ya existía.
      if (patch.estado === 'cancelado') {
        if (turno.google_event_id) {
          const borrado = await borrarEventoTurno(actual.client_id, turno);
          // Si Google no confirmó el borrado (token caído, rate limit, etc.)
          // no se limpia el id: hacerlo igual deja el evento huérfano para
          // siempre, porque ese id es el único dato que permite reintentar.
          if (borrado) {
            await db(`turnos?id=eq.${id}`, { method: 'PATCH', body: { google_event_id: null } });
          }
        }
      } else {
        let servicioNombre = null, duracionMin = 60;
        if (turno.servicio_id) {
          const [s] = await db(`client_services?id=eq.${turno.servicio_id}&select=nombre,duracion_min`);
          if (s) { servicioNombre = s.nombre; duracionMin = s.duracion_min; }
        }
        let clienteNombre = nombreDeNotas(turno.notas);
        let telefono = null;
        if (turno.crm_lead_id) {
          const [l] = await db(`crm_leads?id=eq.${turno.crm_lead_id}&select=nombre,telefono`);
          if (l) { if (l.nombre) clienteNombre = l.nombre; telefono = l.telefono || null; }
        }
        const { eventId } = await sincronizarTurno(actual.client_id, turno, { clienteNombre, telefono, servicioNombre, duracionMin, saldoInfo: saldo });
        if (eventId && !turno.google_event_id) {
          await db(`turnos?id=eq.${id}`, { method: 'PATCH', body: { google_event_id: eventId } });
        }
      }

      return res.status(200).json({ turno, saldo });
    }

    if (req.method === 'DELETE') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`turnos?id=eq.${id}&select=client_id,google_event_id`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe ese turno' });
      await requireClientSectionAccess(req, actual.client_id, 'calendario', { acciones: true });

      await borrarEventoTurno(actual.client_id, actual);

      // Los ingresos ya cobrados no se borran, solo quedan sin turno asociado.
      await db(`turnos?id=eq.${id}`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
