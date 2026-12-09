// ============================================================
// Cifrado de contraseñas guardadas en client_credenciales (sql/019).
// AES-256-GCM con el módulo crypto nativo de Node — sin dependencia nueva.
// CREDENCIALES_KEY es 32 bytes en base64 (generarla una sola vez con
// `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
// y cargarla en .env local y en Vercel, nunca en el repo).
// ============================================================

const crypto = require('crypto');

function clave() {
  const b64 = process.env.CREDENCIALES_KEY;
  if (!b64) { const e = new Error('Falta CREDENCIALES_KEY'); e.status = 500; throw e; }
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) { const e = new Error('CREDENCIALES_KEY debe ser 32 bytes en base64'); e.status = 500; throw e; }
  return key;
}

// Guarda iv (12) + tag (16) + texto cifrado, todo junto en un solo base64.
function cifrar(texto) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', clave(), iv);
  const enc = Buffer.concat([cipher.update(String(texto), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function descifrar(b64) {
  const buf = Buffer.from(b64, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', clave(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

module.exports = { cifrar, descifrar };
