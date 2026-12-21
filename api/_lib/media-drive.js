// ============================================================
// Un link de Google Drive → un archivo que otros servicios puedan bajar
// ============================================================
// Lo usa Metricool: un link de "compartir" de Drive devuelve una página
// web, no el archivo, así que hay que bajarlo y dejarlo en un lugar
// público con la extensión correcta.
//
// Portado tal cual de Nucleo OS (api/_lib/media-drive.js): cada detalle
// raro (el confirm=t, los bytes mágicos, el tope de peso) está por un
// problema real que ya pasó ahí.
// ============================================================

const SUPABASE_URL         = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

// Convierte un link de Google Drive (compartir) a link directo descargable que
// Metricool puede leer. Si no es de Drive (ej. Supabase Storage), lo deja igual.
function driveFileId(url) {
  const u = String(url || '').trim();
  const m = u.match(/\/file\/d\/([-\w]{20,})/) || u.match(/[?&]id=([-\w]{20,})/) || u.match(/\/d\/([-\w]{20,})/);
  return m ? m[1] : null;
}
function driveDirectUrl(url) {
  const id = driveFileId(url);
  // endpoint moderno de descarga directa (el viejo uc?export=download falla con videos)
  if (id) return `https://drive.usercontent.google.com/download?id=${id}&export=download`;
  return String(url || '').trim(); // ya es directo (storage, etc.)
}

// Baja un archivo de Google Drive (público) y lo re-sube a nuestro bucket público de
// Supabase, devolviendo un link .mp4/.jpg que Metricool puede previsualizar y publicar
// bien. (Las URLs directas de Drive no tienen extensión → Metricool las descarta.)
// Usa confirm=t para bypassar la pantalla "antivirus" de archivos grandes.
// Si la URL no es de Drive (ej. ya es Supabase Storage), la devuelve tal cual.
// opts.maxMB: tope de peso (default 100MB para video; la portada usa 5MB, que es
// el límite de miniatura de Instagram en Metricool).
async function resolveMedia(rawUrl, piece_id, idx, opts = {}) {
  const url = String(rawUrl || '').trim();
  if (!url) throw new Error('media vacío');
  if (!/drive\.google\.com|drive\.usercontent\.google\.com/.test(url)) return url; // ya es directo/público

  const id = driveFileId(url);
  if (!id) throw new Error('no pude leer el ID del archivo de Drive del link');
  const direct = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
  const resp = await fetch(direct, { redirect: 'follow' });
  const ct = resp.headers.get('content-type') || '';
  if (!resp.ok) throw new Error(`Drive respondió ${resp.status} (¿el archivo es público?)`);
  if (ct.includes('text/html')) {
    throw new Error('el archivo de Drive no es público (Drive pide iniciar sesión). Ponelo en "Cualquiera con el link · Lector".');
  }

  // Límite de tamaño: el serverless baja el archivo a memoria; un video muy grande
  // revienta la RAM (OOM) y la función muere sin devolver JSON. Cortamos antes con un aviso claro.
  const MAX_MB = opts.maxMB || 100;
  const clen = parseInt(resp.headers.get('content-length') || '0', 10);
  if (clen > MAX_MB * 1024 * 1024) {
    if (opts.maxMB) {
      throw new Error(`el archivo pesa ${(clen / 1024 / 1024).toFixed(1)}MB y el máximo es ${MAX_MB}MB.`);
    }
    throw new Error(`el video pesa ${(clen / 1024 / 1024).toFixed(0)}MB — es demasiado para programar desde Drive (máx ${MAX_MB}MB). Un reel debería pesar bastante menos: exportalo comprimido (H.264, 1080p) y suele quedar <50MB. Después reemplazá el "Link editado".`);
  }

  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length < 1024) throw new Error('el archivo bajado está vacío/corrupto (¿permisos del archivo?)');

  // Detectar el tipo REAL por los bytes mágicos. Drive suele mandar
  // 'application/octet-stream' (sobre todo con .MOV), lo que hacía que un video
  // se guardara como .jpg → Metricool lo tomaba como IMAGEN (y avisaba "8MB / vídeo no disponible").
  const b = buf;
  const asc = (i, j) => b.slice(i, j).toString('latin1');
  let ext, mime;
  if (b.length > 12 && asc(4, 8) === 'ftyp') {
    // contenedor ISO-BMFF: MP4 o QuickTime (.mov)
    const brand = asc(8, 12);
    if (brand.startsWith('qt')) { ext = 'mov'; mime = 'video/quicktime'; }
    else { ext = 'mp4'; mime = 'video/mp4'; }
  } else if (b.length > 4 && b[0] === 0x89 && asc(1, 4) === 'PNG') { ext = 'png'; mime = 'image/png'; }
  else if (b.length > 2 && b[0] === 0xFF && b[1] === 0xD8)         { ext = 'jpg'; mime = 'image/jpeg'; }
  else if (b.length > 12 && asc(0, 4) === 'RIFF' && asc(8, 12) === 'WEBP') { ext = 'webp'; mime = 'image/webp'; }
  else if (b.length > 3 && asc(0, 3) === 'GIF')                   { ext = 'gif'; mime = 'image/gif'; }
  else if (ct.includes('video')) { ext = 'mp4'; mime = 'video/mp4'; }
  else if (ct.includes('image')) { ext = ct.includes('png') ? 'png' : (ct.includes('webp') ? 'webp' : 'jpg'); mime = ct; }
  else { ext = 'mp4'; mime = 'video/mp4'; } // fallback: tratar como video (el "link editado" suele ser reel)
  const path = `${piece_id}/mc-${Date.now()}-${idx}.${ext}`;
  const up = await fetch(`${SUPABASE_URL}/storage/v1/object/client-assets/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`, apikey: SUPABASE_SERVICE_KEY, 'Content-Type': mime, 'x-upsert': 'true' },
    body: buf,
  });
  if (!up.ok) {
    const t = await up.text().catch(() => '');
    const mb = (buf.length / 1048576).toFixed(1);
    if (up.status === 413) {
      throw new Error(`el video pesa ${mb}MB y supera el límite de subida del storage. Comprimilo (por debajo del límite) o subí el límite de subida en Supabase (Storage → Settings).`);
    }
    throw new Error(`no se pudo subir el media al bucket (${up.status}, ${mb}MB): ${t.slice(0, 200)}`);
  }
  return `${SUPABASE_URL}/storage/v1/object/public/client-assets/${path}`;
}

module.exports = { resolveMedia, driveFileId, driveDirectUrl };
