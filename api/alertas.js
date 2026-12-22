// ============================================================
// GET /api/alertas             → System → Alertas, todos los clientes (admin)
// GET /api/alertas?clientId=   → Alertas de un solo cliente (admin o el
//                                 cliente mismo, es su propio panel)
//
// Se calculan en caliente (no hay tabla propia ni estado de "visto/resuelto"
// todavía):
//
//   - turno_sin_vincular:    turno cargado sin poder identificar al cliente
//   - movimiento_sin_vincular: pago/gasto cargado sin poder vincularlo
//   - saldo_turno_pasado:    el turno ya pasó y quedó plata sin cobrar
//   - cliente_inactivo:      hace días que no entra un turno nuevo
//   - cliente_incompleto:    el lead quedó cargado sin nombre
//   - google_calendar_caido: la conexión con Google Calendar se cayó
//                             (token vencido/revocado, ver _lib/google-calendar.js)
//
// POST /api/alertas            → reporta un evento (bot-key, ej. rdetail-bot)
//   Reemplaza "alertas_sistema" del panel viejo: hoy el único caso de uso es
//   sin_credito_ia (el bot se quedó sin crédito de Anthropic). Se persiste
//   en alertas_eventos (con debounce de 15 min server-side, el bot ya no
//   necesita llevar la cuenta él mismo) y se mezcla con lo calculado en
//   caliente de arriba.
// ============================================================

const { db, cors, requireAdmin, requireClientAccess, requireClientSectionAccess } = require('./_lib/db');

const DIA_MS = 24 * 60 * 60 * 1000;
const DEBOUNCE_MS = 15 * 60 * 1000;

const MENSAJE_POR_TIPO = {
  sin_credito_ia: (e) => `El bot se quedó sin crédito de IA${e.detalle ? ` (${e.detalle})` : ''}`,
  error_bot: (e) => `El bot tuvo un error${e.detalle ? `: ${e.detalle}` : ''}`,
};

async function alertasDeCliente(clientId) {
  const alertas = [];
  const ahora = new Date();
  const haceTreintaDias = new Date(ahora.getTime() - 30 * DIA_MS).toISOString();

  const [sinVincularTurnos, sinVincularMovs, saldosPasados, ultimoTurno, leadsIncompletos, eventos, googleCal] = await Promise.all([
    db(`turnos?client_id=eq.${clientId}&match_tipo=eq.sin_vincular&fecha_hora=gte.${haceTreintaDias}&select=id,fecha_hora,vehiculo&order=fecha_hora.desc`),
    db(`movimientos_negocio?client_id=eq.${clientId}&match_tipo=eq.sin_vincular&fecha=gte.${haceTreintaDias.slice(0, 10)}&select=id,tipo,monto,categoria,fecha&order=fecha.desc`),
    db(`turnos_saldo?client_id=eq.${clientId}&saldo=gt.0&fecha_hora=gte.${haceTreintaDias}&fecha_hora=lt.${ahora.toISOString()}&select=turno_id,fecha_hora,saldo`),
    db(`turnos?client_id=eq.${clientId}&select=created_at&order=created_at.desc&limit=1`),
    db(`crm_leads?client_id=eq.${clientId}&nombre=is.null&select=id,telefono,created_at&order=created_at.desc`),
    db(`alertas_eventos?client_id=eq.${clientId}&ts=gte.${haceTreintaDias}&select=id,tipo,detalle,ts&order=ts.desc`),
    db(`client_google_calendar?client_id=eq.${clientId}&select=activo,updated_at`),
  ]);

  sinVincularTurnos.forEach((t) => alertas.push({
    tipo: 'turno_sin_vincular',
    severidad: 'warn',
    mensaje: `Turno del ${t.fecha_hora.slice(0, 10)}${t.vehiculo && t.vehiculo.tipo ? ` (${t.vehiculo.tipo})` : ''} sin cliente identificado`,
    fecha: t.fecha_hora,
    href: `/turnos.html?client=${clientId}`,
  }));

  sinVincularMovs.forEach((m) => alertas.push({
    tipo: 'movimiento_sin_vincular',
    severidad: 'warn',
    mensaje: `${m.tipo === 'ingreso' ? 'Pago' : 'Gasto'} de $${Number(m.monto).toLocaleString('es-AR')}${m.categoria ? ` (${m.categoria})` : ''} sin vincular`,
    fecha: m.fecha,
    href: `/caja.html?client=${clientId}`,
  }));

  if (saldosPasados.length) {
    const ids = saldosPasados.map((s) => s.turno_id);
    const turnosVigentes = await db(`turnos?id=in.(${ids.join(',')})&estado=neq.cancelado&select=id,fecha_hora,client_services(nombre),crm_leads(nombre,telefono)`);
    const porId = {};
    turnosVigentes.forEach((t) => { porId[t.id] = t; });
    saldosPasados.forEach((s) => {
      const t = porId[s.turno_id];
      if (!t) return;
      const quien = t.crm_leads ? [t.crm_leads.nombre, t.crm_leads.telefono].filter(Boolean).join(' · ') : 'sin cliente';
      alertas.push({
        tipo: 'saldo_turno_pasado',
        severidad: 'bad',
        mensaje: `Turno del ${s.fecha_hora.slice(0, 10)} (${quien}${t.client_services ? ` · ${t.client_services.nombre}` : ''}) quedó con $${Number(s.saldo).toLocaleString('es-AR')} sin cobrar`,
        fecha: s.fecha_hora,
        href: `/turnos.html?client=${clientId}`,
        telefono: t.crm_leads ? t.crm_leads.telefono : null,
      });
    });
  }

  leadsIncompletos.forEach((l) => alertas.push({
    tipo: 'cliente_incompleto',
    severidad: 'warn',
    mensaje: `Falta el nombre del cliente (tel. ${l.telefono})`,
    fecha: l.created_at,
    href: `/clientes.html?client=${clientId}`,
    telefono: l.telefono,
  }));

  eventos.forEach((e) => alertas.push({
    tipo: e.tipo,
    severidad: 'bad',
    mensaje: (MENSAJE_POR_TIPO[e.tipo] || ((ev) => ev.detalle || ev.tipo))(e),
    fecha: e.ts,
    href: null,
  }));

  if (googleCal[0] && googleCal[0].activo === false) {
    alertas.push({
      tipo: 'google_calendar_caido',
      severidad: 'bad',
      mensaje: 'Google Calendar se desconectó: los turnos dejaron de reflejarse',
      fecha: googleCal[0].updated_at,
      href: `/configuracion.html?client=${clientId}`,
    });
  }

  const ultimaCarga = ultimoTurno[0] && ultimoTurno[0].created_at;
  if (ultimaCarga) {
    const diasSinTurnos = Math.floor((ahora.getTime() - new Date(ultimaCarga).getTime()) / DIA_MS);
    if (diasSinTurnos >= 7) {
      alertas.push({
        tipo: 'cliente_inactivo',
        severidad: diasSinTurnos >= 14 ? 'bad' : 'warn',
        mensaje: `Hace ${diasSinTurnos} días que no entra un turno nuevo`,
        fecha: ultimaCarga,
        href: `/turnos.html?client=${clientId}`,
      });
    }
  }

  return alertas;
}

function ordenar(alertas) {
  const peso = { bad: 0, warn: 1 };
  return alertas.sort((a, b) => {
    if (peso[a.severidad] !== peso[b.severidad]) return peso[a.severidad] - peso[b.severidad];
    return new Date(b.fecha) - new Date(a.fecha);
  });
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'POST') {
      const { clientId, tipo, detalle } = req.body || {};
      if (!clientId || !tipo) return res.status(400).json({ error: 'Faltan datos: clientId, tipo' });
      await requireClientAccess(req, clientId);

      const desde = new Date(Date.now() - DEBOUNCE_MS).toISOString();
      const reciente = await db(`alertas_eventos?client_id=eq.${clientId}&tipo=eq.${tipo}&ts=gte.${desde}&select=id&limit=1`);
      if (reciente.length) return res.status(200).json({ ok: true, debounced: true });

      const ahora = new Date();
      await db('alertas_eventos', {
        method: 'POST',
        body: {
          client_id: clientId, tipo, detalle: detalle || null,
          fecha: ahora.toISOString().slice(0, 10),
          hora: ahora.toTimeString().slice(0, 5),
          ts: ahora.toISOString(),
        },
      });
      return res.status(201).json({ ok: true, debounced: false });
    }

    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

    const { clientId } = req.query;

    if (clientId) {
      await requireClientSectionAccess(req, clientId, 'alertas');
      const alertas = await alertasDeCliente(clientId);
      return res.status(200).json(ordenar(alertas));
    }

    await requireAdmin(req);
    const clientes = await db('clients?select=id,nombre&order=nombre.asc');
    const porCliente = await Promise.all(clientes.map(async (c) => {
      const alertas = await alertasDeCliente(c.id);
      return alertas.map((a) => ({ ...a, client_id: c.id, cliente: c.nombre }));
    }));

    return res.status(200).json(ordenar(porCliente.flat()));
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
