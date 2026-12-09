// ============================================================
// GET /api/pauta-metricas?clientId=&desde=&hasta=
//
// Rendimiento REAL de pauta, leído directo de la API de Meta (Graph API),
// usando el mismo token de larga duración que ya usa Nucleo OS
// (process.env.META_ACCESS_TOKEN) y el meta_ad_account_id guardado en
// pauta_config (sql/006). Sin fecha, usa los últimos 7 días (hoy incluido).
//
// "Turnos generados" / "Ingreso atribuible" / ROAS son una aproximación
// nuestra, no de Meta: turnos con origen='bot' cargados en el rango —
// asume que los turnos que entran por el bot en ese período vienen de la
// conversación que generó la pauta. Es una aproximación, no atribución real.
//
// No arma el bloque de "split configurado vs. ejecutado": para eso hay que
// poder clasificar cada campaña como mensajes/reels de forma confiable
// (por objetivo o por convención de nombre) y todavía no está definido.
// ============================================================

const { db, cors, requireClientSectionAccess } = require('./_lib/db');

const GRAPH = 'https://graph.facebook.com/v21.0';
const META_TOKEN = process.env.META_ACCESS_TOKEN;

const num = (v) => (v == null || v === '' ? 0 : Number(v));
const pad2 = (n) => String(n).padStart(2, '0');
const fmtISO = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

async function graphGet(path, params) {
  const qs = new URLSearchParams({ ...params, access_token: META_TOKEN }).toString();
  const r = await fetch(`${GRAPH}/${path}?${qs}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j && j.error && j.error.message) || `Graph HTTP ${r.status}`;
    const err = new Error(msg); err.status = 502; throw err;
  }
  return j;
}

// Mensajes iniciados: el nombre del action_type varía según cómo esté
// armada la campaña, así que se prueban todas las variantes conocidas.
const ACTION_KEYS_MENSAJES = [
  'onsite_conversion.messaging_conversation_started_7d',
  'onsite_conversion.total_messaging_connection',
  'onsite_conversion.messaging_first_reply',
];
function mensajesDe(actions) {
  if (!actions) return 0;
  const porTipo = {};
  actions.forEach((a) => { porTipo[a.action_type] = (porTipo[a.action_type] || 0) + num(a.value); });
  for (const k of ACTION_KEYS_MENSAJES) if (porTipo[k]) return porTipo[k];
  return 0;
}

function etiquetaConjunto(activo, costo, costoPromedioCuenta, spend, spendTotal) {
  if (!activo) return 'Apagado';
  if (spend <= 0) return 'Sin gasto';
  if (spendTotal > 0 && spend / spendTotal < 0.08) return 'En prueba';
  if (!costoPromedioCuenta || costo === 0) return 'Revisar';
  if (costo <= costoPromedioCuenta * 1.15) return 'Rinde';
  return 'Revisar';
}

// "Ocultar" es solo para despejar la lista (campañas/conjuntos de prueba,
// viejos, etc.) — nunca cambia el gasto/mensajes totales de las KPI de
// arriba, esas siempre reflejan la cuenta completa.
const ocultoSet = (arr) => new Set((Array.isArray(arr) ? arr : []).map(String));

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { clientId } = req.query;
    if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
    await requireClientSectionAccess(req, clientId, 'pauta');

    const config = (await db(`pauta_config?client_id=eq.${clientId}&select=*`))[0] || null;
    if (!config || !config.meta_ad_account_id) {
      return res.status(200).json({ configured: false });
    }
    if (!META_TOKEN) {
      return res.status(200).json({ configured: true, connected: false, error: 'Falta META_ACCESS_TOKEN en el servidor' });
    }

    const hoy = new Date();
    const desde = req.query.desde || fmtISO(new Date(hoy.getTime() - 6 * 24 * 60 * 60 * 1000));
    const hasta = req.query.hasta || fmtISO(hoy);
    const time_range = JSON.stringify({ since: desde, until: hasta });
    const act = config.meta_ad_account_id;

    // OJO con esto: "mensajes iniciados" usa ventana de atribución de 7 días,
    // así que un mismo mensaje puede caer en el bucket de más de un día si se
    // pide con time_increment=1 — sumar los días da un total inflado. El
    // total real sale de UNA sola consulta agregada sobre todo el rango; el
    // desglose diario es solo para la forma del gráfico, no para el total.
    const [totalRes, diariaRes, campaignsRes, adsetsListRes, adsetsInsightsRes] = await Promise.all([
      graphGet(`${act}/insights`, { fields: 'spend,actions', time_range, level: 'account' }),
      graphGet(`${act}/insights`, { fields: 'spend,actions', time_range, time_increment: '1', level: 'account' }),
      graphGet(`${act}/insights`, { fields: 'campaign_id,campaign_name,spend,actions', time_range, level: 'campaign', limit: '100' }),
      graphGet(`${act}/adsets`, { fields: 'name,status,effective_status,daily_budget,campaign{name}', limit: '200' }),
      graphGet(`${act}/insights`, { fields: 'adset_id,spend,actions', time_range, level: 'adset', limit: '200' }),
    ]);

    const ocultoCampanias = ocultoSet(config.oculto_campanias);
    const ocultoConjuntos = ocultoSet(config.oculto_conjuntos);

    const totalRow = (totalRes.data && totalRes.data[0]) || null;
    const gastoTotal = totalRow ? num(totalRow.spend) : 0;
    const mensajesTotal = totalRow ? mensajesDe(totalRow.actions) : 0;
    const costoPorMensajePromedio = mensajesTotal ? Number((gastoTotal / mensajesTotal).toFixed(2)) : 0;

    const diaria = (diariaRes.data || []).map((d) => {
      const gasto = num(d.spend);
      const mensajes = mensajesDe(d.actions);
      return {
        fecha: d.date_start,
        gasto,
        mensajes,
        costoPorMensaje: mensajes ? Number((gasto / mensajes).toFixed(2)) : 0,
      };
    });

    const campanias = (campaignsRes.data || [])
      .map((c) => {
        const gasto = num(c.spend);
        const mensajes = mensajesDe(c.actions);
        const costo = mensajes ? Number((gasto / mensajes).toFixed(2)) : 0;
        return {
          id: c.campaign_id,
          nombre: c.campaign_name || '(sin nombre)',
          gasto, mensajes, costoPorMensaje: costo,
          etiqueta: etiquetaConjunto(true, costo, costoPorMensajePromedio, gasto, gastoTotal),
          oculto: ocultoCampanias.has(String(c.campaign_id)),
        };
      })
      .sort((a, b) => b.gasto - a.gasto);

    // Conjuntos de anuncios: se listan TODOS (incluidos pausados / sin gasto
    // en el rango), cruzando por id con sus insights — si solo se mirara
    // insights, un conjunto apagado desaparecería en vez de mostrarse apagado.
    const insightsPorAdset = {};
    (adsetsInsightsRes.data || []).forEach((r) => { insightsPorAdset[r.adset_id] = r; });

    const conjuntos = (adsetsListRes.data || [])
      .map((a) => {
        const r = insightsPorAdset[a.id] || {};
        const gasto = num(r.spend);
        const mensajes = mensajesDe(r.actions);
        const costo = mensajes ? Number((gasto / mensajes).toFixed(2)) : 0;
        const activo = a.effective_status === 'ACTIVE';
        return {
          id: a.id,
          nombre: a.name || '(sin nombre)',
          campania: (a.campaign && a.campaign.name) || '',
          activo,
          gasto, mensajes, costoPorMensaje: costo,
          etiqueta: etiquetaConjunto(activo, costo, costoPorMensajePromedio, gasto, gastoTotal),
          oculto: ocultoConjuntos.has(String(a.id)),
        };
      })
      .sort((a, b) => b.gasto - a.gasto);

    // Aproximación propia (no de Meta): turnos de origen bot en el rango.
    const turnosBot = await db(
      `turnos?client_id=eq.${clientId}&origen=eq.bot&created_at=gte.${desde}&created_at=lte.${hasta}T23:59:59&select=precio_acordado`
    );
    const turnosGenerados = turnosBot.length;
    const ingresoAtribuible = turnosBot.reduce((a, t) => a + Number(t.precio_acordado || 0), 0);
    const roas = gastoTotal > 0 ? Number((ingresoAtribuible / gastoTotal).toFixed(1)) : null;

    return res.status(200).json({
      configured: true,
      connected: true,
      desde, hasta,
      gastoTotal, mensajesTotal, costoPorMensajePromedio,
      diaria, campanias, conjuntos,
      turnosGenerados, ingresoAtribuible, roas,
    });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message, configured: true, connected: false });
  }
};
