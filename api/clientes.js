// ============================================================
// GET    /api/clientes                 → lista con KPIs (System → Clientes)
// POST   /api/clientes                 → alta completa de un cliente nuevo
// PATCH  /api/clientes?id=<clientId>   → editar un cliente existente
// DELETE /api/clientes?id=<clientId>   → borrar un cliente y todo lo asociado
//
// Solo admin: es la pantalla que ve y da de alta todos los clientes.
// El alta cubre `clients` + (opcional) el primer `client_services` +
// (opcional) `pauta_config` si vienen datos de Meta. El dueño se invita y
// se asigna aparte, desde el frontend (api/invitar-usuario.js + un insert
// directo a user_clients, igual que ya hace usuarios-system.html) — no es
// parte de este endpoint.
// ============================================================

const { createClient } = require('@supabase/supabase-js');
const { db, cors, requireAdmin, hoyAR } = require('./_lib/db');
const driveBuzon = require('./_lib/drive-buzon');
const driveCarpetas = require('./_lib/drive-carpetas');

function supa() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

const CAMPOS_CLIENTE = [
  'nombre', 'vertical', 'zona', 'cupo_simultaneo',
  'telefono_contacto', 'persona_contacto', 'direccion', 'horario_atencion', 'logo_url',
  'color_primario', 'color_secundario',
  'costos_fijos_mensuales', 'costos_fijos_categoria',
  'perfil_anthropic_creado', 'anthropic_perfil_nombre',
  'marketing_client_id',
  'metricool_blog_id', 'drive_root_folder_url',
];

function soloCamposCliente(body) {
  const out = {};
  for (const k of CAMPOS_CLIENTE) if (body[k] !== undefined) out[k] = body[k];
  return out;
}

async function upsertPautaConfig(clientId, meta) {
  if (!meta || (!meta.meta_ad_account_id && !meta.meta_page_id && !meta.meta_socio_estado)) return;
  await db('pauta_config?on_conflict=client_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates' },
    body: {
      client_id: clientId,
      meta_ad_account_id: meta.meta_ad_account_id || null,
      meta_page_id: meta.meta_page_id || null,
      meta_socio_estado: meta.meta_socio_estado || null,
    },
  });
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await requireAdmin(req);

    if (req.method === 'GET') {
      const clientes = await db('clients?select=*&order=nombre.asc');
      const hoy = hoyAR();

      const conKpis = await Promise.all(
        clientes.map(async (c) => {
          const [turnosHoy, saldos, sinVincular] = await Promise.all([
            db(`turnos?client_id=eq.${c.id}&fecha_hora=gte.${hoy}&fecha_hora=lte.${hoy}T23:59:59&estado=neq.cancelado&select=id`),
            db(`turnos_saldo?client_id=eq.${c.id}&saldo=gt.0&select=saldo`),
            db(`turnos?client_id=eq.${c.id}&match_tipo=eq.sin_vincular&fecha_hora=gte.${hoy}&estado=neq.cancelado&select=id`),
          ]);
          const saldoPendiente = saldos.reduce((acc, s) => acc + Number(s.saldo || 0), 0);
          return {
            ...c,
            turnos_hoy: turnosHoy.length,
            saldo_pendiente: saldoPendiente,
            turnos_sin_vincular_hoy: sinVincular.length,
          };
        })
      );

      return res.status(200).json(conKpis);
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      if (!body.nombre || !body.nombre.trim()) return res.status(400).json({ error: 'Falta el nombre del negocio' });

      // drive_estructura arranca en true: todo cliente nuevo nace ya operable
      // en Contenido, sin el paso manual que hoy hace falta para los viejos.
      const [cliente] = await db('clients', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: { ...soloCamposCliente(body), drive_estructura: true },
      });

      // Todo lo demás se puede completar después: el alta solo exige el nombre.
      if (body.servicio && body.servicio.nombre && body.servicio.nombre.trim()) {
        await db('client_services', {
          method: 'POST',
          body: {
            client_id: cliente.id,
            nombre: body.servicio.nombre,
            precio_auto: body.servicio.precio_auto || null,
            precio_camioneta: body.servicio.precio_camioneta || null,
            duracion_min: body.servicio.duracion_min || 60,
          },
        });
      }

      // Best-effort: abre ya el buzón de Drive del cliente (con su LEEME),
      // para que esté ahí esperando sin que haga falta cargar una pieza
      // primero. Nunca rompe el alta si Drive no está configurado o falla.
      if (driveCarpetas.isEnabled()) {
        try {
          await driveBuzon.revisarCliente(supa(), { id: cliente.id, nombre: cliente.nombre }, { errores: [] });
        } catch (e) {
          console.warn('[clientes] no pude crear el buzón de Drive:', e.message);
        }
      }

      await upsertPautaConfig(cliente.id, body.meta);

      return res.status(200).json({ id: cliente.id });
    }

    if (req.method === 'PATCH') {
      const clientId = req.query.id;
      if (!clientId) return res.status(400).json({ error: 'Falta ?id=' });
      const body = req.body || {};

      const campos = soloCamposCliente(body);
      if (Object.keys(campos).length) {
        await db(`clients?id=eq.${clientId}`, { method: 'PATCH', body: campos });
      }
      await upsertPautaConfig(clientId, body.meta);

      return res.status(200).json({ ok: true });
    }

    if (req.method === 'DELETE') {
      const clientId = req.query.id;
      if (!clientId) return res.status(400).json({ error: 'Falta ?id=' });
      // Todas las tablas que cuelgan de clients.id tienen `on delete cascade`
      // (ver sql/*), así que este solo delete se lleva turnos, movimientos,
      // crm_leads, accesos, etc. No borra las cuentas de usuario (profiles),
      // solo el vínculo user_clients — un usuario puede tener otros clientes.
      await db(`clients?id=eq.${clientId}`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
