#!/usr/bin/env node
// ============================================================
// Import único: turnos y gastos históricos de RDETAIL, exportados desde la
// plataforma vieja a ~/Downloads/rdetail-export/{turnos,gastos}.csv.
//
// Reusa matchLead() tal cual (api/_lib/telefono.js) — mismas reglas que un
// turno cargado hoy: sin teléfono válido, no se vincula ni se crea cliente.
// Para esos casos, el nombre original se guarda en turnos.notas (sql/011)
// para no perderlo, pero NUNCA como si fuera una identidad confirmada.
//
// Uso: node --env-file=.env scripts/import-rdetail-historico.js
// ============================================================

const fs = require('fs');
const path = require('path');
const os = require('os');

const { db } = require('../api/_lib/db');
const { matchLead } = require('../api/_lib/telefono');

const CLIENT_ID = '2ac7e34e-6f65-4d86-9baf-9394fe1f7c05'; // RDETAIL
const EXPORT_DIR = path.join(os.homedir(), 'Downloads', 'rdetail-export');

function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift();
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] || '').trim()])));
}

function readCSV(name) {
  const p = path.join(EXPORT_DIR, name);
  if (!fs.existsSync(p)) { console.log(`(no existe ${name}, se omite)`); return []; }
  return parseCSV(fs.readFileSync(p, 'utf8'));
}

async function main() {
  const turnosRows = readCSV('turnos.csv');
  const gastosRows = readCSV('gastos.csv');
  const ingresosRows = readCSV('ingresos_sueltos.csv');

  console.log(`turnos.csv: ${turnosRows.length} filas`);
  console.log(`gastos.csv: ${gastosRows.length} filas`);
  console.log(`ingresos_sueltos.csv: ${ingresosRows.length} filas`);

  const servicios = await db(`client_services?client_id=eq.${CLIENT_ID}&select=id,nombre`);
  const servicioPorNombre = Object.fromEntries(servicios.map((s) => [s.nombre.trim().toLowerCase(), s.id]));

  let creados = 0, vinculados = 0, sinVincular = 0, conPago = 0, sinServicio = 0;

  for (const row of turnosRows) {
    const servicioId = servicioPorNombre[(row.servicio || '').trim().toLowerCase()] || null;
    if (!servicioId) sinServicio++;

    const { lead, tipo } = await matchLead(CLIENT_ID, {
      telefonoCompleto: row.cliente_telefono || undefined,
      nombre: row.cliente_nombre || undefined,
    });
    if (tipo === 'sin_vincular') sinVincular++; else vinculados++;

    const fechaHora = `${row.fecha}T${row.hora}:00`;
    const precioAcordado = Number(row.precio_acordado) || 0;
    const pagado = Number(row.pagado) || 0;

    const [turno] = await db('turnos', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: {
        client_id: CLIENT_ID,
        servicio_id: servicioId,
        crm_lead_id: lead ? lead.id : null,
        fecha_hora: fechaHora,
        vehiculo: row.vehiculo_tipo ? { tipo: row.vehiculo_tipo } : {},
        estado: row.estado || 'completado',
        origen: row.origen === 'bot' ? 'bot' : 'manual',
        match_tipo: tipo,
        precio_acordado: precioAcordado,
        notas: tipo === 'sin_vincular' && row.cliente_nombre ? row.cliente_nombre : null,
        created_at: fechaHora,
      },
    });
    creados++;

    if (pagado > 0) {
      await db('movimientos_negocio', {
        method: 'POST',
        body: {
          client_id: CLIENT_ID,
          turno_id: turno.id,
          crm_lead_id: lead ? lead.id : null,
          tipo: 'ingreso',
          monto: pagado,
          categoria: 'Pago (importado)',
          match_tipo: tipo,
          fecha: row.fecha,
          created_at: fechaHora,
        },
      });
      conPago++;
    }
  }

  let gastosCreados = 0;
  for (const row of gastosRows) {
    const categoria = row.descripcion ? `${row.categoria} — ${row.descripcion}` : row.categoria;
    await db('movimientos_negocio', {
      method: 'POST',
      body: {
        client_id: CLIENT_ID,
        tipo: 'gasto',
        monto: Number(row.monto) || 0,
        categoria: categoria || null,
        fecha: row.fecha,
      },
    });
    gastosCreados++;
  }

  console.log('\n--- resumen ---');
  console.log(`turnos creados: ${creados} (${vinculados} vinculados a un cliente, ${sinVincular} sin vincular con nombre guardado en notas)`);
  console.log(`  sin servicio reconocido: ${sinServicio}`);
  console.log(`  con pago registrado: ${conPago}`);
  console.log(`gastos creados: ${gastosCreados}`);
  if (ingresosRows.length) console.log(`AVISO: ingresos_sueltos.csv tenía ${ingresosRows.length} fila(s) y no se importaron (no estaba contemplado, avisar).`);
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
