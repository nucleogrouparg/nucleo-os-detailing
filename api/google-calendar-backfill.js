// POST /api/google-calendar-backfill   body: { clientId, desde, hasta }
//
// Sincroniza en Google Calendar los turnos de ese rango que todavía no
// tengan google_event_id -- para cuando un cliente conecta Calendar
// después de ya tener turnos cargados (no hace falta recrear uno por uno
// a mano). Reusa sincronizarTurno, así que nunca tira por un error de
// Google: solo cuenta cuántos pudo crear.

const { db, cors, requireClientAccess } = require('./_lib/db');
const { sincronizarTurno, nombreDeNotas } = require('./_lib/google-calendar');
const { saldoTurno } = require('./_lib/pagos');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { clientId, desde, hasta } = req.body || {};
    if (!clientId || !desde || !hasta) return res.status(400).json({ error: 'Faltan datos: clientId, desde, hasta' });
    await requireClientAccess(req, clientId);

    const turnos = await db(
      `turnos?client_id=eq.${clientId}&fecha_hora=gte.${desde}&fecha_hora=lte.${hasta}T23:59:59&estado=neq.cancelado&google_event_id=is.null&select=*,client_services(nombre,duracion_min),crm_leads(nombre,telefono)`
    );

    let creados = 0;
    for (const t of turnos) {
      const clienteNombre = (t.crm_leads && t.crm_leads.nombre) || nombreDeNotas(t.notas);
      const telefono = (t.crm_leads && t.crm_leads.telefono) || null;
      const servicioNombre = t.client_services ? t.client_services.nombre : null;
      const duracionMin = t.client_services ? t.client_services.duracion_min : 60;
      const saldoInfo = await saldoTurno(t.id);
      const googleEventId = await sincronizarTurno(clientId, t, { clienteNombre, telefono, servicioNombre, duracionMin, saldoInfo });
      if (googleEventId) {
        await db(`turnos?id=eq.${t.id}`, { method: 'PATCH', body: { google_event_id: googleEventId } });
        creados++;
      }
    }
    return res.status(200).json({ total: turnos.length, creados });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
