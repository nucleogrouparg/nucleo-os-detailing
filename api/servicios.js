// ============================================================
// GET   /api/servicios?clientId=        → lista (admin o el cliente dueño)
// POST  /api/servicios                  → crear
// PATCH /api/servicios?id=              → editar
//
// El precio final (lo que ve el cliente en la landing y lo que se precarga
// al cargar un turno) es siempre precio - descuento_pct, calculado en el
// momento — nunca se guarda un "precio con descuento" aparte.
// ============================================================

const { db, cors, requireClientSectionAccess } = require('./_lib/db');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      await requireClientSectionAccess(req, clientId, 'precios');
      const servicios = await db(`client_services?client_id=eq.${clientId}&order=nombre.asc&select=*`);
      return res.status(200).json(servicios);
    }

    if (req.method === 'POST') {
      const { clientId, nombre, precioAuto, precioCamioneta, descuentoPct, duracionMin, requiereSena } = req.body || {};
      if (!clientId || !nombre) return res.status(400).json({ error: 'Faltan datos: clientId, nombre' });
      await requireClientSectionAccess(req, clientId, 'precios', { acciones: true });

      const [servicio] = await db('client_services', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          client_id: clientId,
          nombre,
          precio_auto: precioAuto ?? null,
          precio_camioneta: precioCamioneta ?? null,
          descuento_pct: descuentoPct || 0,
          duracion_min: duracionMin || 60,
          requiere_sena: requiereSena !== false,
        },
      });
      return res.status(201).json(servicio);
    }

    if (req.method === 'PATCH') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`client_services?id=eq.${id}&select=client_id`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe ese servicio' });
      await requireClientSectionAccess(req, actual.client_id, 'precios', { acciones: true });

      const { nombre, precioAuto, precioCamioneta, descuentoPct, duracionMin, requiereSena, activo } = req.body || {};
      const patch = {};
      if (nombre !== undefined) patch.nombre = nombre;
      if (precioAuto !== undefined) patch.precio_auto = precioAuto;
      if (precioCamioneta !== undefined) patch.precio_camioneta = precioCamioneta;
      if (descuentoPct !== undefined) patch.descuento_pct = descuentoPct;
      if (duracionMin !== undefined) patch.duracion_min = duracionMin;
      if (requiereSena !== undefined) patch.requiere_sena = requiereSena;
      if (activo !== undefined) patch.activo = activo;

      const [servicio] = await db(`client_services?id=eq.${id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: patch,
      });
      return res.status(200).json(servicio);
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
