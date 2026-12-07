// ============================================================
// GET   /api/pauta?clientId=    → la config de pauta de ese cliente (o null
//                                  si todavía no se cargó ninguna)
// POST  /api/pauta               → crea o reemplaza la config completa
//                                  (upsert por client_id) — solo Núcleo
//
// El split mensajes/reels es por cliente, no fijo: lo manda siempre
// completo el formulario, nunca parcial, así no hay que resolver merges.
// ============================================================

const { db, cors, requireClientAccess, requireAdmin } = require('./_lib/db');

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      await requireClientAccess(req, clientId);
      const config = (await db(`pauta_config?client_id=eq.${clientId}&select=*`))[0] || null;
      return res.status(200).json(config);
    }

    if (req.method === 'POST') {
      await requireAdmin(req);
      const {
        clientId, presupuestoDiario, costoObjetivoMensaje,
        pctMensajes, pctReels, zonaRadioKm, metaAdAccountId, metaPageId,
      } = req.body || {};
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      if (Number(pctMensajes) + Number(pctReels) !== 100) {
        return res.status(400).json({ error: 'El split mensajes/reels tiene que sumar 100' });
      }

      const [config] = await db('pauta_config?on_conflict=client_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: {
          client_id: clientId,
          objetivo: 'mensajes',
          presupuesto_diario: presupuestoDiario || null,
          costo_objetivo_mensaje: costoObjetivoMensaje || null,
          pct_mensajes: Number(pctMensajes),
          pct_reels: Number(pctReels),
          zona_radio_km: zonaRadioKm || null,
          meta_ad_account_id: metaAdAccountId || null,
          meta_page_id: metaPageId || null,
          updated_at: new Date().toISOString(),
        },
      });
      return res.status(200).json(config);
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
