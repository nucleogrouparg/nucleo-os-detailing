// ============================================================
// GET    /api/gastos-fijos?clientId=        → lista de plantillas (ver abajo)
// POST   /api/gastos-fijos                  → crea una plantilla
// PATCH  /api/gastos-fijos?id=               → edita una plantilla
// DELETE /api/gastos-fijos?id=               → borra una plantilla
//
// Un "gasto fijo" es una plantilla recurrente (alquiler, sueldos, etc.):
// GET no es de solo lectura — de paso, asegura que el mes actual de cada
// plantilla activa ya tenga su gasto generado en movimientos_negocio (si
// nadie entra nunca a esta pantalla, nunca se genera nada; por eso también
// se llama desde caja.html aunque esa pantalla no gestione plantillas).
//
// El chequeo de "ya existe este mes" busca por gasto_fijo_id o por el texto
// exacto de categoria (no por categoria_gasto: dos plantillas distintas —
// ej. "Sueldos — Facu" y "Sueldos — el mudo" — comparten la misma
// categoria_gasto "Sueldos" y no deben taparse entre sí). gasto_fijo_id
// cubre el caso de un gasto migrado de un panel viejo que ya se vinculó a
// mano a la plantilla (ver sql/023 y la API de movimientos, PATCH
// gastoFijoId); categoria sigue siendo el fallback para el primer mes, antes
// de ese vínculo.
// ============================================================

const { db, cors, requireClientSectionAccess } = require('./_lib/db');

// Mismo set cerrado que api/movimientos.js (sql/024) — la plantilla también
// necesita su balde fijo, para que el gasto que genera cada mes ya nazca
// clasificado sin que nadie tenga que volver a tocarlo.
const CATEGORIAS_GASTO = ['Alquiler y Servicio', 'Sueldos', 'Publicidad', 'Insumos', 'Extras'];

function ultimoDiaMes(anio, mes0) {
  return new Date(anio, mes0 + 1, 0).getDate();
}

async function asegurarMesActual(clientId, plantillas) {
  const hoy = new Date();
  const anio = hoy.getFullYear(), mes0 = hoy.getMonth();
  const primero = new Date(anio, mes0, 1).toISOString().slice(0, 10);
  const ultimo = new Date(anio, mes0 + 1, 0).toISOString().slice(0, 10);

  for (const plantilla of plantillas.filter((p) => p.activo)) {
    const condiciones = [`gasto_fijo_id.eq.${plantilla.id}`, `categoria.eq.${encodeURIComponent(plantilla.categoria)}`];
    const existentes = await db(
      `movimientos_negocio?client_id=eq.${clientId}&tipo=eq.gasto&fecha=gte.${primero}&fecha=lte.${ultimo}&or=(${condiciones.join(',')})&select=id&limit=1`
    );
    if (existentes.length) continue;

    const dia = Math.min(plantilla.dia_mes, ultimoDiaMes(anio, mes0));
    const fecha = new Date(anio, mes0, dia).toISOString().slice(0, 10);
    await db('movimientos_negocio', {
      method: 'POST',
      body: {
        client_id: clientId,
        tipo: 'gasto',
        monto: plantilla.monto,
        categoria: plantilla.categoria,
        categoria_gasto: plantilla.categoria_gasto || null,
        fecha,
        gasto_fijo_id: plantilla.id,
      },
    });
  }
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    if (req.method === 'GET') {
      const { clientId } = req.query;
      if (!clientId) return res.status(400).json({ error: 'Falta clientId' });
      await requireClientSectionAccess(req, clientId, 'movimientos');

      const plantillas = await db(`gastos_fijos?client_id=eq.${clientId}&order=created_at.asc`);
      await asegurarMesActual(clientId, plantillas);
      return res.status(200).json(plantillas);
    }

    if (req.method === 'POST') {
      const { clientId, categoria, categoriaGasto, monto, diaMes } = req.body || {};
      if (!clientId || !categoria || !monto) {
        return res.status(400).json({ error: 'Faltan datos: clientId, categoria, monto' });
      }
      if (!CATEGORIAS_GASTO.includes(categoriaGasto)) {
        return res.status(400).json({ error: `categoriaGasto debe ser una de: ${CATEGORIAS_GASTO.join(', ')}` });
      }
      await requireClientSectionAccess(req, clientId, 'movimientos', { acciones: true });

      const [plantilla] = await db('gastos_fijos', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: { client_id: clientId, categoria, categoria_gasto: categoriaGasto, monto, dia_mes: diaMes || 1 },
      });
      await asegurarMesActual(clientId, [plantilla]);
      return res.status(201).json({ gastoFijo: plantilla });
    }

    if (req.method === 'PATCH') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`gastos_fijos?id=eq.${id}&select=client_id`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe esa plantilla' });
      await requireClientSectionAccess(req, actual.client_id, 'movimientos', { acciones: true });

      const { categoria, categoriaGasto, monto, diaMes, activo } = req.body || {};
      const patch = { updated_at: new Date().toISOString() };
      if (categoria !== undefined) patch.categoria = categoria;
      if (categoriaGasto !== undefined) {
        if (categoriaGasto && !CATEGORIAS_GASTO.includes(categoriaGasto)) {
          return res.status(400).json({ error: `categoriaGasto debe ser una de: ${CATEGORIAS_GASTO.join(', ')}` });
        }
        patch.categoria_gasto = categoriaGasto || null;
      }
      if (monto !== undefined) patch.monto = monto;
      if (diaMes !== undefined) patch.dia_mes = diaMes;
      if (activo !== undefined) patch.activo = activo;

      const [plantilla] = await db(`gastos_fijos?id=eq.${id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: patch,
      });
      return res.status(200).json({ gastoFijo: plantilla });
    }

    if (req.method === 'DELETE') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Falta id' });
      const actual = (await db(`gastos_fijos?id=eq.${id}&select=client_id`))[0];
      if (!actual) return res.status(404).json({ error: 'No existe esa plantilla' });
      await requireClientSectionAccess(req, actual.client_id, 'movimientos', { acciones: true });
      await db(`gastos_fijos?id=eq.${id}`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
};
