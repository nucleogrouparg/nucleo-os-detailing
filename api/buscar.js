// ============================================================
// GET /api/buscar?clientId=&q=   → buscador global del panel de un cliente
//
// Busca entre clientes (crm_leads), turnos y movimientos. No manda el texto
// de búsqueda a Postgres: trae un lote reciente ya scopeado por client_id
// (igual que el resto del panel) y filtra en el servidor con un simple
// includes() — mismo criterio que ya usan clientes.html (buscarCliente) y
// caja.html (filtros de categoría), para no abrir una vía de inyección de
// filtros de PostgREST con texto libre del usuario.
// ============================================================

const { db, cors, requireClientAccess } = require('./_lib/db');

const LIMITE_CANDIDATOS = 300;
const LIMITE_RESULTADOS = 5;

function normalizar(s) {
  return (s || '').toString().toLowerCase();
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { clientId, q, idSuffix } = req.query;
    if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
    await requireClientAccess(req, clientId);

    // Re-resolver un lead por los ultimos caracteres de su id (ej. rdetail-bot,
    // al confirmar una propuesta de "con quien machear este pago" que ya
    // mostro una lista de clientes -ver /api/buscar?q= mas abajo-: el bot solo
    // guardo ese sufijo en el texto que mando, nunca el uuid entero).
    if (idSuffix) {
      const candidatos = await db(`crm_leads?client_id=eq.${clientId}&id=like.*${idSuffix}&select=id,nombre,telefono`);
      return res.status(200).json({ clientes: candidatos.map((l) => ({ id: l.id, nombre: l.nombre || l.telefono, telefono: l.telefono })), turnos: [], movimientos: [] });
    }

    const texto = normalizar(q).trim();
    if (texto.length < 2) return res.status(200).json({ clientes: [], turnos: [], movimientos: [] });

    const [leads, turnos, movimientos] = await Promise.all([
      db(`crm_leads?client_id=eq.${clientId}&select=id,nombre,telefono&order=updated_at.desc&limit=${LIMITE_CANDIDATOS}`),
      db(`turnos?client_id=eq.${clientId}&select=id,fecha_hora,precio_acordado,client_services(nombre),crm_leads(nombre,telefono)&order=fecha_hora.desc&limit=${LIMITE_CANDIDATOS}`),
      db(`movimientos_negocio?client_id=eq.${clientId}&select=id,fecha,tipo,monto,categoria,crm_leads(nombre,telefono)&order=fecha.desc&limit=${LIMITE_CANDIDATOS}`),
    ]);

    const clientesMatch = leads
      .filter((l) => normalizar(l.nombre).includes(texto) || normalizar(l.telefono).includes(texto))
      .slice(0, LIMITE_RESULTADOS)
      .map((l) => ({ id: l.id, nombre: l.nombre || l.telefono, telefono: l.telefono }));

    const turnosMatch = turnos
      .filter((t) => {
        const nombreServicio = t.client_services ? t.client_services.nombre : '';
        const nombreCliente = t.crm_leads ? t.crm_leads.nombre : '';
        const telCliente = t.crm_leads ? t.crm_leads.telefono : '';
        return normalizar(nombreServicio).includes(texto) || normalizar(nombreCliente).includes(texto) || normalizar(telCliente).includes(texto);
      })
      .slice(0, LIMITE_RESULTADOS)
      .map((t) => ({
        id: t.id,
        fecha: t.fecha_hora,
        servicio: t.client_services ? t.client_services.nombre : null,
        cliente: t.crm_leads ? [t.crm_leads.nombre, t.crm_leads.telefono].filter(Boolean).join(' · ') : null,
        monto: t.precio_acordado,
      }));

    const movimientosMatch = movimientos
      .filter((m) => {
        const nombreCliente = m.crm_leads ? m.crm_leads.nombre : '';
        const telCliente = m.crm_leads ? m.crm_leads.telefono : '';
        return normalizar(m.categoria).includes(texto) || normalizar(nombreCliente).includes(texto) || normalizar(telCliente).includes(texto);
      })
      .slice(0, LIMITE_RESULTADOS)
      .map((m) => ({
        id: m.id,
        fecha: m.fecha,
        tipo: m.tipo,
        categoria: m.categoria,
        monto: m.monto,
        cliente: m.crm_leads ? [m.crm_leads.nombre, m.crm_leads.telefono].filter(Boolean).join(' · ') : null,
      }));

    return res.status(200).json({ clientes: clientesMatch, turnos: turnosMatch, movimientos: movimientosMatch });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
