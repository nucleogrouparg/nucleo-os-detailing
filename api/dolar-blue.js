// ============================================================
// GET /api/dolar-blue
//
// Cotización del dólar blue (venta), para convertir a pesos el gasto de
// pauta que Meta factura en dólares (ver api/pauta-metricas.js). Pública,
// sin auth — es un dato de mercado, no algo del cliente.
//
// Cachea en memoria del proceso por 10 minutos: no hace falta pegarle a la
// API externa en cada carga de Métricas, y si esa API está caída devuelve
// el último valor que haya quedado en cache antes que nada.
// ============================================================

const cors = require('./_lib/db').cors;

const CACHE_MS = 10 * 60 * 1000;
let cache = null; // { venta, compra, fecha, cachedAt }

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (cache && Date.now() - cache.cachedAt < CACHE_MS) {
    return res.status(200).json({ venta: cache.venta, compra: cache.compra, fecha: cache.fecha });
  }

  try {
    const r = await fetch('https://dolarapi.com/v1/dolares/blue');
    if (!r.ok) throw new Error(`dolarapi HTTP ${r.status}`);
    const j = await r.json();
    cache = { venta: Number(j.venta), compra: Number(j.compra), fecha: j.fechaActualizacion || null, cachedAt: Date.now() };
    return res.status(200).json({ venta: cache.venta, compra: cache.compra, fecha: cache.fecha });
  } catch (e) {
    if (cache) return res.status(200).json({ venta: cache.venta, compra: cache.compra, fecha: cache.fecha, stale: true });
    return res.status(502).json({ error: 'No se pudo obtener la cotización del dólar blue' });
  }
};
