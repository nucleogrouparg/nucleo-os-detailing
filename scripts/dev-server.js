#!/usr/bin/env node
// ============================================================
// Servidor local para desarrollar sin depender de la CLI de Vercel: el login
// de esta máquina no tiene acceso al team de Vercel donde vive el proyecto,
// así que `vercel dev` no sirve acá.
//
// Sirve frontend/ como estático (con el mismo reemplazo de %%SUPABASE_URL%%
// que usa el build de producción) y enruta /api/<nombre> a las funciones de
// api/, armando un (req, res) compatible con el que les da Vercel.
//
// Uso: node --env-file=.env scripts/dev-server.js
// (copiá .env.example a .env y completá los 3 valores de Supabase)
// ============================================================

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ROOT = path.join(__dirname, '..');
const FRONTEND = path.join(ROOT, 'frontend');
const API_DIR = path.join(ROOT, 'api');

const REEMPLAZOS = {
  '%%SUPABASE_URL%%': process.env.SUPABASE_URL || '',
  '%%SUPABASE_ANON_KEY%%': process.env.SUPABASE_ANON_KEY || '',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const TEXTO = new Set(['.html', '.js', '.css']);

function enviarArchivo(res, filePath) {
  const ext = path.extname(filePath);
  let body = fs.readFileSync(filePath, TEXTO.has(ext) ? 'utf8' : null);
  if (TEXTO.has(ext)) {
    for (const [marca, valor] of Object.entries(REEMPLAZOS)) body = body.split(marca).join(valor);
  }
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  res.end(body);
}

function enriquecerRes(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(obj));
  };
  return res;
}

function leerBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://localhost:${PORT}`);
  parsed.query = Object.fromEntries(parsed.searchParams);
  enriquecerRes(res);

  if (parsed.pathname.startsWith('/api/')) {
    const nombre = parsed.pathname.replace(/^\/api\//, '').replace(/\/$/, '');
    const archivo = path.join(API_DIR, `${nombre}.js`);
    if (!fs.existsSync(archivo)) { res.status(404).json({ error: `No existe /api/${nombre}` }); return; }

    req.query = parsed.query;
    req.body = (req.method === 'POST' || req.method === 'PATCH') ? await leerBody(req) : {};

    try {
      delete require.cache[require.resolve(archivo)]; // recarga en caliente, sin reiniciar el server
      const handler = require(archivo);
      await handler(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.status(500).json({ error: e.message });
    }
    return;
  }

  let rel = parsed.pathname === '/' ? '/index.html' : parsed.pathname;
  let filePath = path.join(FRONTEND, rel);
  if (!fs.existsSync(filePath)) filePath = path.join(FRONTEND, rel.replace(/\/?$/, '') + '.html');
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('No encontrado');
    return;
  }
  enviarArchivo(res, filePath);
});

const faltan = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY'].filter((k) => !process.env[k]);
if (faltan.length) {
  console.error(`\nFaltan en .env: ${faltan.join(', ')}. Copiá .env.example a .env y completá los valores.\n`);
  process.exit(1);
}

server.listen(PORT, () => console.log(`Nucleo OS Detailing · http://localhost:${PORT}`));
