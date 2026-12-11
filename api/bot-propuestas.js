// ============================================================
// GET    /api/bot-propuestas?clientId=              → vigentes (no resueltas, <24h)
// POST   /api/bot-propuestas                         → crea una propuesta
// PATCH  /api/bot-propuestas?clientId=&id=           → marca resuelta
//
// Reemplaza "wa_propuestas" del panel viejo: cuando el bot de WhatsApp no
// está seguro a qué turno/pago se refiere un mensaje (ej. "cancelá el de
// Juan" con dos Juanes), ofrece opciones y guarda cuál propuso para poder
// resolver la respuesta siguiente, citando el mensaje de la propuesta.
//
// Sin pantalla propia en el panel: solo lo usa rdetail-bot (X-Bot-Key),
// por eso requireClientAccess directo y no requireClientSectionAccess.
// ============================================================

const { db, cors, requireClientAccess } = require('./_lib/db');

const VEINTE_MIN_MS = 20 * 60 * 1000;

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      await requireClientAccess(req, clientId);

      const desde = new Date(Date.now() - VEINTE_MIN_MS).toISOString();
      const propuestas = await db(
        `bot_propuestas?client_id=eq.${clientId}&resuelta=eq.false&ts=gte.${desde}&order=ts.desc`
      );
      return res.status(200).json(propuestas);
    }

    if (req.method === 'POST') {
      const { clientId, id, texto } = req.body || {};
      if (!clientId || !id || !texto) return res.status(400).json({ error: 'Faltan datos: clientId, id, texto' });
      await requireClientAccess(req, clientId);

      await db('bot_propuestas?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: { id, client_id: clientId, texto, resuelta: false, ts: new Date().toISOString() },
      });
      return res.status(201).json({ ok: true });
    }

    if (req.method === 'PATCH') {
      const { clientId, id } = req.query;
      if (!clientId || !id) return res.status(400).json({ error: 'Faltan datos: clientId, id' });
      await requireClientAccess(req, clientId);

      await db(`bot_propuestas?id=eq.${id}&client_id=eq.${clientId}`, {
        method: 'PATCH',
        body: { resuelta: true },
      });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
