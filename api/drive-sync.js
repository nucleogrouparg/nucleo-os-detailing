// ============================================================
// GET /api/drive-sync
//
// Ordena en Drive las piezas de los clientes con drive_estructura = true:
// crea la carpeta que falte, muda la que cambió de mes/formato/etapa, y mira
// qué hay en EDITADO para completar el link de publicación. También revisa el
// buzón de crudo (VIDEOS MEGACRUDOS) y convierte en piezas las carpetas que
// alguien haya dejado ahí.
//
// Portado de Nucleo OS (api/drive-sync.js). Acá no hay cron todavía (no hace
// falta hasta que haya un panel que cargue piezas de verdad) -- se dispara a
// mano desde una sesión de admin. El header de CRON_SECRET queda soportado
// para cuando se agregue un cron en vercel.json.
//
//   ?limite=N   → cuántas piezas procesar en esta pasada (tope 200)
//   ?buzon=1    → solo revisa VIDEOS MEGACRUDOS
//   ?pieza=<id> → sincroniza una sola pieza
//   ?pieza=<id>&editado=1 → mira EDITADO ahora, con alguien esperando el resultado
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { cors, requireAdmin } = require('./_lib/db');
const piezas = require('./_lib/drive-piezas');
const buzon = require('./_lib/drive-buzon');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_KEY;
const CRON_SECRET  = process.env.CRON_SECRET;

function esCron(req) {
  if (!CRON_SECRET) return false;
  const auth = req.headers.authorization || '';
  return auth === `Bearer ${CRON_SECRET}`;
}

module.exports = async function handler(req, res) {
  cors(res);
  // Hace trabajo además de leer: repetirlo tiene que volver a ejecutarse.
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (!esCron(req)) {
    try { await requireAdmin(req); }
    catch (e) { return res.status(e.status || 401).json({ error: e.message }); }
  }
  if (!SUPABASE_URL || !SERVICE_KEY) {
    return res.status(500).json({ error: 'falta SUPABASE_URL o SUPABASE_SERVICE_KEY' });
  }

  const pedido = Number(req.query && req.query.limite);
  const limite = Number.isFinite(pedido) && pedido > 0 ? Math.min(pedido, 200) : undefined;

  const db = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (req.query && req.query.buzon) {
    const r = await buzon.revisarBuzones(db);
    return res.status(r.ok ? 200 : 500).json(r);
  }

  if (req.query && req.query.pieza && req.query.editado) {
    const r = await piezas.revisarEditadoAhora(db, String(req.query.pieza));
    return res.status(r.ok ? 200 : 500).json(r);
  }

  const piezaId = req.query && req.query.pieza;
  const resultado = piezaId
    ? await piezas.sincronizarUna(db, String(piezaId))
    : await piezas.sincronizarPendientes(db, limite);

  return res.status(resultado.ok ? 200 : 500).json(resultado);
};
