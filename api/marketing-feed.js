// ============================================================
// GET /api/marketing-feed
// ============================================================
// Vidriera de solo lectura: trae, para los clientes que ya tienen cargado
// `marketing_client_id`, las piezas de contenido reales que viven en
// Nucleo OS (otro proyecto, es donde se produce y se sube de verdad).
// Acá nunca se crea ni se edita nada — eso sigue pasando únicamente en
// Nucleo OS (client.html).
//
// Devuelve también `sinVincular`: los clientes de este panel que todavía
// no tienen el id de Nucleo OS cargado (Editar cliente → Marketing), para
// que el admin sepa a quién le falta vincular.
// ============================================================

const { db, cors, requireAdmin } = require('./_lib/db');

const NUCLEO_OS_URL        = process.env.NUCLEO_OS_URL || 'https://nucleo-os.vercel.app';
const VIDRIERA_SHARED_KEY  = process.env.VIDRIERA_SHARED_KEY;

module.exports = async function handler(req, res) {
  cors(res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    await requireAdmin(req);
  } catch (e) {
    return res.status(e.status || 401).json({ error: e.message });
  }

  try {
    const clientes = await db('clients?select=id,nombre,marketing_client_id&order=nombre.asc');
    const vinculados = clientes.filter((c) => c.marketing_client_id);
    const sinVincular = clientes.filter((c) => !c.marketing_client_id).map((c) => ({ id: c.id, nombre: c.nombre }));

    if (!vinculados.length) {
      return res.status(200).json({ ok: true, clientes: [], piezas: [], sinVincular });
    }
    if (!VIDRIERA_SHARED_KEY) {
      return res.status(500).json({ error: 'Falta VIDRIERA_SHARED_KEY en el servidor' });
    }

    const ids = vinculados.map((c) => c.marketing_client_id).join(',');
    const r = await fetch(`${NUCLEO_OS_URL}/api/vidriera-feed?ids=${ids}`, {
      headers: { 'x-vidriera-key': VIDRIERA_SHARED_KEY },
    });
    if (!r.ok) throw new Error(`Nucleo OS respondió ${r.status}: ${await r.text()}`);
    const feed = await r.json();

    const porIdNucleoOs = new Map(vinculados.map((c) => [c.marketing_client_id, c]));
    const clientesOut = (feed.clients || []).map((nc) => {
      const propio = porIdNucleoOs.get(nc.id);
      return {
        id: propio ? propio.id : nc.id,
        nombre: propio ? propio.nombre : nc.name,
        marketing_client_id: nc.id,
      };
    });
    const piezasOut = (feed.pieces || []).map((p) => {
      const propio = porIdNucleoOs.get(p.client_id);
      return { ...p, client_id: propio ? propio.id : p.client_id };
    });

    return res.status(200).json({ ok: true, clientes: clientesOut, piezas: piezasOut, sinVincular });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
