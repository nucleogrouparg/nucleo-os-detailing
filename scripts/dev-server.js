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
  res.redirect = (code, url) => {
    if (typeof code === 'string') { url = code; code = 302; }
    res.writeHead(code, { Location: url });
    res.end();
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

// Solo para desarrollo local, vive acá y no en api/ a propósito: así nunca
// se deploya a Vercel. Fuerza la contraseña de un usuario a un valor fijo
// usando el service role, para no pelearse con contraseñas reales/autofill
// mientras se prueba localmente.
const DEV_PASSWORD = 'DevLocal2026!';
async function devLogin(req, res) {
  const { email } = req.body || {};
  if (!email) { res.status(400).json({ error: 'Falta email' }); return; }

  const headers = {
    Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
    apikey: process.env.SUPABASE_SERVICE_KEY,
    'Content-Type': 'application/json',
  };

  const lista = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users?per_page=1000`, { headers });
  const data = await lista.json();
  const usuario = (data.users || []).find((u) => (u.email || '').toLowerCase() === email.toLowerCase());
  if (!usuario) { res.status(404).json({ error: `No existe un usuario con ese email` }); return; }

  const upd = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users/${usuario.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ password: DEV_PASSWORD }),
  });
  if (!upd.ok) { res.status(500).json({ error: 'No se pudo fijar la contraseña de dev' }); return; }

  res.status(200).json({ password: DEV_PASSWORD });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://localhost:${PORT}`);
  parsed.query = Object.fromEntries(parsed.searchParams);
  enriquecerRes(res);

  if (parsed.pathname === '/api/dev-login' && req.method === 'POST') {
    req.body = await leerBody(req);
    try { await devLogin(req, res); } catch (e) { res.status(500).json({ error: e.message }); }
    return;
  }

  if (parsed.pathname.startsWith('/api/')) {
    const nombre = parsed.pathname.replace(/^\/api\//, '').replace(/\/$/, '');
    const archivo = path.join(API_DIR, `${nombre}.js`);
    if (!fs.existsSync(archivo)) { res.status(404).json({ error: `No existe /api/${nombre}` }); return; }

    req.query = parsed.query;
    req.body = (req.method === 'POST' || req.method === 'PATCH') ? await leerBody(req) : {};

    try {
      // Recarga en caliente, sin reiniciar el server: hay que tirar del
      // cache no solo el archivo de /api sino también todo lo que cuelga de
      // api/_lib/ (si no, un cambio ahí queda "pegado" con la versión vieja
      // hasta reiniciar — así se nos pasó un fix a telefono.js, 07/12/2026).
      Object.keys(require.cache)
        .filter((k) => k.startsWith(API_DIR))
        .forEach((k) => { delete require.cache[k]; });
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
