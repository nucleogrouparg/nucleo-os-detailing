#!/usr/bin/env node
// ============================================================
// Mismo paso de build que usa Nucleo OS: el frontend tiene los datos de
// Supabase como marcadores (%%SUPABASE_URL%%) en vez de escritos, porque
// son públicos pero cambian de entorno. Este script los reemplaza con las
// variables de entorno que ya están cargadas en el proyecto de Vercel.
// ============================================================

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'frontend');
const EXTENSIONES = new Set(['.html', '.js', '.css']);

const REEMPLAZOS = {
  '%%SUPABASE_URL%%': process.env.SUPABASE_URL || '',
  '%%SUPABASE_ANON_KEY%%': process.env.SUPABASE_ANON_KEY || '',
};

const faltantes = Object.entries(REEMPLAZOS).filter(([, v]) => !v).map(([k]) => k);
if (faltantes.length) {
  console.error(`\nFaltan variables de entorno para: ${faltantes.join(', ')}`);
  console.error('Cargalas en Vercel → Settings → Environment Variables y volvé a deployar.\n');
  process.exit(1);
}

let archivos = 0, cambios = 0;

for (const nombre of fs.readdirSync(DIR)) {
  if (!EXTENSIONES.has(path.extname(nombre))) continue;
  const ruta = path.join(DIR, nombre);
  const original = fs.readFileSync(ruta, 'utf8');

  let salida = original;
  for (const [marca, valor] of Object.entries(REEMPLAZOS)) {
    salida = salida.split(marca).join(valor);
  }

  archivos++;
  if (salida !== original) {
    fs.writeFileSync(ruta, salida);
    cambios++;
  }
}

console.log(`build: ${archivos} archivos revisados, ${cambios} con marcadores reemplazados`);

if (!cambios) {
  console.error('Ningún archivo tenía marcadores. Revisá que el frontend siga usando %%SUPABASE_URL%%.');
  process.exit(1);
}
