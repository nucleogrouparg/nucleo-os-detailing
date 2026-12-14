// ============================================================
// GET   /api/alta-checklist                 → progreso (hechos/total) de TODOS los clientes, para la grilla de Clientes
// GET   /api/alta-checklist?clientId=<id>   → detalle de los 15 pasos de un cliente puntual
// PATCH /api/alta-checklist?clientId=<id>   → { campo, valor } - guarda un dato suelto o tilda un paso manual
// POST  /api/alta-checklist?clientId=<id>&accion=generar-bot-key → genera clients.bot_api_key
//
// Solo admin. La mayoría de los 15 pasos del checklist de alta (ver
// PROCESO-ALTA-CLIENTE.md) se puede derivar de datos que YA existen en
// otras tablas (user_clients, pauta_config, gastos_fijos,
// client_google_calendar, clients.bot_api_key, clients.perfil_anthropic_creado)
// — eso se calcula acá en caliente, nunca se guarda. Lo único que de
// verdad no tiene dónde vivir es lo que pasa del lado de rdetail-bot (otro
// repo, otro server): eso vive en clients.pasos_manual_alta (sql/028).
// ============================================================

const { db, cors, requireAdmin } = require('./_lib/db');

const TOTAL_PASOS = 15;

const CAMPOS_MANUAL = [
  'slug', 'dueno_tel', 'personal_nombre', 'personal_tel', 'grupo_nombre',
  'instancia_creada', 'config_completada', 'qr_escaneado', 'grupo_vinculado',
  'deploy_hecho', 'probado', 'avisado_cliente',
];

function randHex(n) {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < n; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

async function pasosDe(cli) {
  const manual = cli.pasos_manual_alta || {};
  const [asignaciones, pautaRows, gastosFijos, calendarRows] = await Promise.all([
    db(`user_clients?client_id=eq.${cli.id}&select=user_id,rol_cliente`),
    db(`pauta_config?client_id=eq.${cli.id}&select=meta_ad_account_id,meta_page_id`),
    db(`gastos_fijos?client_id=eq.${cli.id}&select=id&limit=1`),
    db(`client_google_calendar?client_id=eq.${cli.id}&activo=eq.true&select=client_id`),
  ]);
  const dueno = asignaciones.find((a) => a.rol_cliente === 'dueno');
  const empleados = asignaciones.filter((a) => a.rol_cliente === 'empleado');
  const pauta = pautaRows[0] || {};

  return {
    pasos: {
      0: true,
      1: !!dueno,
      2: empleados.length > 0,
      3: Number(cli.costos_fijos_mensuales) > 0 || gastosFijos.length > 0,
      4: calendarRows.length > 0,
      5: !!(pauta.meta_ad_account_id || pauta.meta_page_id),
      6: !!cli.bot_api_key,
      7: !!cli.perfil_anthropic_creado,
      8: !!manual.instancia_creada,
      9: !!manual.config_completada,
      10: !!manual.qr_escaneado,
      11: !!manual.grupo_vinculado,
      12: !!manual.deploy_hecho,
      13: !!manual.probado,
      14: !!manual.avisado_cliente,
    },
    dueno,
    empleados,
  };
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await requireAdmin(req);
    const clientId = req.query.clientId;

    if (req.method === 'GET' && !clientId) {
      const clientes = await db('clients?select=id,bot_api_key,perfil_anthropic_creado,costos_fijos_mensuales,pasos_manual_alta');
      const hechos = {};
      await Promise.all(clientes.map(async (cli) => {
        const { pasos } = await pasosDe(cli);
        hechos[cli.id] = Object.values(pasos).filter(Boolean).length;
      }));
      return res.status(200).json({ total: TOTAL_PASOS, hechos });
    }

    if (!clientId) return res.status(400).json({ error: 'Falta clientId' });

    if (req.method === 'GET') {
      const rows = await db(
        `clients?id=eq.${clientId}&select=id,nombre,bot_api_key,perfil_anthropic_creado,anthropic_perfil_nombre,costos_fijos_mensuales,pasos_manual_alta`
      );
      const cli = rows[0];
      if (!cli) return res.status(404).json({ error: 'Cliente no encontrado' });

      const { pasos, dueno, empleados } = await pasosDe(cli);
      const ids = [dueno, ...empleados].filter(Boolean).map((a) => a.user_id);
      const perfiles = ids.length ? await db(`profiles?id=in.(${ids.join(',')})&select=id,email,full_name`) : [];
      const porId = Object.fromEntries(perfiles.map((p) => [p.id, p]));

      return res.status(200).json({
        total: TOTAL_PASOS,
        pasos,
        manual: cli.pasos_manual_alta || {},
        nombre: cli.nombre,
        anthropicNombre: cli.anthropic_perfil_nombre || null,
        // Igual que api/clientes.js (GET admin ya trae bot_api_key con
        // select=*): el admin ya lo ve ahí, acá lo repetimos sin máscara
        // porque hace falta el valor real para pegarlo en config.json.
        botApiKey: cli.bot_api_key || null,
        dueno: dueno ? porId[dueno.user_id] || null : null,
        empleados: empleados.map((a) => porId[a.user_id]).filter(Boolean),
      });
    }

    if (req.method === 'PATCH') {
      const { campo, valor } = req.body || {};
      if (!CAMPOS_MANUAL.includes(campo)) return res.status(400).json({ error: 'Campo inválido' });
      const actual = (await db(`clients?id=eq.${clientId}&select=pasos_manual_alta`))[0];
      if (!actual) return res.status(404).json({ error: 'Cliente no encontrado' });
      const nuevo = { ...(actual.pasos_manual_alta || {}), [campo]: valor };
      await db(`clients?id=eq.${clientId}`, { method: 'PATCH', body: { pasos_manual_alta: nuevo } });
      return res.status(200).json({ ok: true, manual: nuevo });
    }

    if (req.method === 'POST' && req.query.accion === 'generar-bot-key') {
      const botApiKey = randHex(48);
      await db(`clients?id=eq.${clientId}`, { method: 'PATCH', body: { bot_api_key: botApiKey } });
      return res.status(200).json({ botApiKey });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
