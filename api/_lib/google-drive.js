// Cliente liviano de Google Drive API v3 con Service Account.
// No usa googleapis (pesado); va con JWT firmado a mano + fetch.
// Portado de nucleo-os (api/_lib/google-drive.js), simplificado: acá hay una
// sola unidad compartida (no conviven "oportunidades" y "marketing" como allá).
//
// Env vars necesarias:
//   GOOGLE_DRIVE_SERVICE_ACCOUNT  → JSON entero (client_email + private_key)
//   GOOGLE_DRIVE_ROOT_FOLDER_ID   → ID de la unidad/carpeta raíz en Drive
//
// Uso:
//   const drive = require('./google-drive');
//   await drive.createFolder({ name, parentId });
//   await drive.uploadFile({ name, mime, buffer, parentId });

const crypto = require('crypto');

function getServiceAccount() {
  const raw = process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT;
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (_e) { return null; }
}

let cachedToken = null;
let cachedExpiry = 0;

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedExpiry > now + 60) return cachedToken;

  const sa = getServiceAccount();
  if (!sa) {
    // Distinguir "falta" de "esta pero no se puede leer": son problemas
    // distintos y el mensaje anterior los mezclaba, mandando a buscar una
    // variable que en realidad estaba cargada. Se muestran las puntas y el
    // largo, que alcanzan para ver si quedó cortada o con algo de más, sin
    // exponer la clave privada del medio.
    const raw = process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT || '';
    throw new Error(raw
      ? `GOOGLE_DRIVE_SERVICE_ACCOUNT no es JSON válido: ${raw.length} caracteres, `
        + `empieza con "${raw.slice(0, 14)}" y termina con "${raw.slice(-14)}"`
      : 'GOOGLE_DRIVE_SERVICE_ACCOUNT vacía o ausente');
  }

  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/drive',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  };
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const unsigned = `${b64(header)}.${b64(claims)}`;
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(unsigned);
  sign.end();
  const signature = sign.sign(sa.private_key).toString('base64url');
  const assertion = `${unsigned}.${signature}`;

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(`OAuth Drive: ${data.error_description || data.error}`);
  cachedToken = data.access_token;
  cachedExpiry = now + (data.expires_in || 3600);
  return cachedToken;
}

async function driveFetch(url, opts = {}) {
  const token = await getAccessToken();
  const r = await fetch(url, {
    ...opts,
    headers: {
      ...(opts.headers || {}),
      Authorization: `Bearer ${token}`,
    },
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`Drive API ${r.status}: ${t.slice(0, 300)}`);
  }
  return r;
}

// Crea una carpeta. Devuelve { id, name, webViewLink }.
async function createFolder({ name, parentId }) {
  const meta = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
    parents: parentId ? [parentId] : undefined,
  };
  const r = await driveFetch('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name,webViewLink', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(meta),
  });
  return await r.json();
}

// Busca una carpeta por nombre dentro de un parent. Devuelve la 1ra o null.
//
// OJO: esto pega contra el índice de búsqueda de Drive, que es eventualmente
// consistente. Una carpeta recién creada TARDA SEGUNDOS en aparecer acá.
// Sirve para carpetas viejas (creadas a mano, o cache borrado). NO sirve para
// deduplicar contra algo que acaba de crear otra request en paralelo: para
// eso hay que apoyarse en un unique de la base. Ver ensureFolder en
// drive-carpetas.js.
async function findFolder({ name, parentId }) {
  const q = [
    `name = '${name.replace(/'/g, "\\'")}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    parentId ? `'${parentId}' in parents` : null,
    `trashed = false`,
  ].filter(Boolean).join(' and ');
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)&pageSize=1`;
  const r = await driveFetch(url);
  const data = await r.json();
  return (data.files || [])[0] || null;
}

// Sube un archivo (multipart). buffer = Buffer, mime = string.
async function uploadFile({ name, mime, buffer, parentId }) {
  const meta = {
    name,
    parents: parentId ? [parentId] : undefined,
  };
  const boundary = '----nucleo-detailing-drive-' + Math.random().toString(36).slice(2);
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      JSON.stringify(meta) +
      `\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
      'utf8'
    ),
    buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
  const r = await driveFetch(
    `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink`,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    }
  );
  return await r.json();
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const esCarpeta = (f) => f && f.mimeType === FOLDER_MIME;

// Lista lo que hay adentro de una carpeta (sin recursión). Devuelve [] ante
// cualquier problema: es información, no una operación.
async function listChildren(folderId, { soloArchivos = true, soloCarpetas = false, max = 100 } = {}) {
  const filtroTipo = soloCarpetas
    ? `mimeType = '${FOLDER_MIME}'`
    : (soloArchivos ? `mimeType != '${FOLDER_MIME}'` : null);
  const q = [
    `'${folderId}' in parents`,
    `trashed = false`,
    filtroTipo,
  ].filter(Boolean).join(' and ');
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}`
    + `&supportsAllDrives=true&includeItemsFromAllDrives=true`
    + `&fields=files(id,name,mimeType,size,modifiedTime,createdTime,webViewLink)&pageSize=${max}`;
  try {
    const r = await driveFetch(url);
    const data = await r.json();
    return data.files || [];
  } catch (_e) { return []; }
}

// Copia un archivo que YA está en Drive a otra carpeta, sin bajarlo ni
// volverlo a subir: la copia la hace Google de su lado.
async function copyFile(fileId, { name, parentId }) {
  const body = { name, parents: parentId ? [parentId] : undefined };
  const r = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}/copy?supportsAllDrives=true&fields=id,name,webViewLink`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
  );
  return await r.json();
}

// Renombra un archivo ya subido.
async function renameFile(fileId, name) {
  const r = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true&fields=id,name,webViewLink`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }
  );
  return await r.json();
}

// Mueve un archivo a otra carpeta. Drive no tiene "mover": hay que sacarlo de
// sus padres actuales y agregarlo al nuevo, en la misma llamada.
async function moveFile(fileId, newParentId) {
  const rp = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true&fields=parents`
  );
  const actual = await rp.json();
  const remover = (actual.parents || []).filter(p => p !== newParentId);
  if (!remover.length && (actual.parents || []).includes(newParentId)) {
    return actual; // ya estaba donde tiene que estar
  }
  const qs = [
    `supportsAllDrives=true`,
    `addParents=${encodeURIComponent(newParentId)}`,
    remover.length ? `removeParents=${encodeURIComponent(remover.join(','))}` : null,
    `fields=id,name,webViewLink`,
  ].filter(Boolean).join('&');
  const r = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?${qs}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  return await r.json();
}

async function deleteFile(fileId) {
  try {
    await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`, {
      method: 'DELETE',
    });
    return true;
  } catch (_e) { return false; }
}

function isEnabled() {
  return !!(process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT && process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID);
}

function rootFolderId() {
  return process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
}

module.exports = {
  isEnabled,
  rootFolderId,
  createFolder,
  findFolder,
  uploadFile,
  copyFile,
  listChildren,
  esCarpeta,
  renameFile,
  moveFile,
  deleteFile,
};
