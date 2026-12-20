// ============================================================
// Estructura de carpetas en Drive · Nucleo OS Detailing
//
//   <Cliente>/<Año>/<MM-Mes>/<Formato>/<Etapa>/<fecha> <Título>/
//        ├── CRUDO/
//        └── EDITADO/
//
// Portado de Nucleo OS (api/_lib/drive-carpetas.js). Todo cuelga de una
// unidad compartida manejada por una cuenta de servicio (GOOGLE_DRIVE_
// ROOT_FOLDER_ID) -- la misma que ya usa Nucleo OS, reutilizada a propósito
// (ver decisión de migración: no se migran archivos, se sigue escribiendo
// en el mismo lugar).
//
// El cliente es una fila (clients.nombre) y no una lista fija: renombrar un
// cliente renombra su carpeta.
// ============================================================

const drive = require('./google-drive');

// Carpeta por formato. Mismos 7 valores que el check de content_pieces.platform
// (sql/031).
const FORMATO_DIR = {
  ig_post:       'IG Post',
  ig_reel:       'IG Reel',
  ig_story:      'IG Story',
  tiktok:        'TikTok',
  youtube_short: 'YT Short',
  linkedin:      'LinkedIn',
  facebook:      'Facebook',
};
const FORMATO_OTROS = 'Otros';

// Carpeta por etapa del tablero. corrections/rev_corrections (propios de
// nucleo-os-detailing, sql/031) caen en Producciones junto con el resto del
// trabajo activo -- mismo criterio que client_review en Nucleo OS.
const ETAPA_DIR = {
  idea:            'Producciones',
  production:      'Producciones',
  internal_review: 'Producciones',
  corrections:     'Producciones',
  rev_corrections: 'Producciones',
  client_review:   'Producciones',
  approved:        'Aprobados',
  scheduled:       'Programados',
  published:       'Publicados',
};
const ETAPA_HISTORICO = 'Historicos';

function etapaDir({ status, archivado }) {
  if (archivado) return ETAPA_HISTORICO;
  return ETAPA_DIR[status] || 'Producciones';
}

const MESES = [
  '01-Enero', '02-Febrero', '03-Marzo', '04-Abril', '05-Mayo', '06-Junio',
  '07-Julio', '08-Agosto', '09-Septiembre', '10-Octubre', '11-Noviembre', '12-Diciembre',
];

// Día, mes y año leídos SIEMPRE en hora argentina. Vercel corre en UTC: una
// pieza programada a las 22:00 de acá es el día siguiente allá, y terminaba
// en la carpeta equivocada -- o en el mes equivocado, si caía un 31.
const TZ_AR = 'America/Argentina/Buenos_Aires';
function partesFecha(d) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ_AR, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const val = (t) => Number(partes.find(p => p.type === t).value);
  return { anio: val('year'), mes: val('month'), dia: val('day') };
}

// Drive no acepta '/' en nombres. El · se permite a propósito (separador).
function safeName(s, max = 120) {
  return String(s == null ? '' : s)
    .replace(/[^\p{L}\p{N} ._()·-]/gu, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || 'sin-nombre';
}

// Ruta de la carpeta que contiene a las piezas de un formato y etapa.
function rutaDePiezas({ cliente, fecha, platform, status, archivado }) {
  const d = (fecha instanceof Date && !isNaN(fecha)) ? fecha : new Date();
  const { anio, mes } = partesFecha(d);
  return [
    safeName(cliente, 80),
    String(anio),
    MESES[mes - 1],
    FORMATO_DIR[platform] || FORMATO_OTROS,
    etapaDir({ status, archivado }),
  ];
}

// ------------------------------------------------------------
// Operaciones sobre Drive. Todas best-effort: nunca lanzan.
// ------------------------------------------------------------

// Busca en cache; si no está, busca en Drive; si tampoco, la crea.
async function ensureFolder(db, { path, name, parentId }) {
  const { data: hit } = await db.from('drive_folders')
    .select('folder_id, folder_url').eq('path', path).maybeSingle();
  if (hit && hit.folder_id) return { id: hit.folder_id, url: hit.folder_url };

  // Puede existir igual en Drive (creada a mano, o cache borrado). Buscarla
  // antes de crear evita duplicar carpetas viejas. No cubre la carrera entre
  // dos requests simultáneas: el índice de Drive tarda segundos en ver lo
  // recién creado. De eso se encarga el unique de `path`, abajo.
  let folder = await drive.findFolder({ name, parentId });
  const laCreamosNosotros = !folder || !folder.id;
  if (laCreamosNosotros) folder = await drive.createFolder({ name, parentId });
  if (!folder || !folder.id) return null;

  // insert y no upsert: queremos que la colisión explote para detectarla. Con
  // upsert, dos requests creaban cada una su carpeta en Drive y la segunda
  // solo pisaba el cache -- quedaba una huérfana, con archivos adentro.
  const { error } = await db.from('drive_folders')
    .insert({ path, folder_id: folder.id, folder_url: folder.webViewLink || null });

  if (error) {
    const { data: ganadora } = await db.from('drive_folders')
      .select('folder_id, folder_url').eq('path', path).maybeSingle();
    if (ganadora && ganadora.folder_id && ganadora.folder_id !== folder.id) {
      // Perdimos la carrera. La nuestra es nueva y está vacía (los archivos se
      // suben recién cuando esto devuelve), así que se puede borrar.
      if (laCreamosNosotros) await drive.deleteFile(folder.id);
      return { id: ganadora.folder_id, url: ganadora.folder_url };
    }
  }
  return { id: folder.id, url: folder.webViewLink || null };
}

// Recorre la ruta creando lo que falte. Devuelve la carpeta hoja.
async function ensurePath(db, segments) {
  let parentId = drive.rootFolderId();
  let current = null;
  const acc = [];
  for (const seg of segments) {
    acc.push(seg);
    current = await ensureFolder(db, { path: acc.join('/'), name: seg, parentId });
    if (!current) return null;
    parentId = current.id;
  }
  return current;
}

// Carpeta de una pieza (o de cualquier hoja con nombre propio).
// Devuelve { id, url, path } o { error }.
async function carpetaConNombre(db, { segmentosPadre, nombre }) {
  if (!drive.isEnabled()) {
    return { error: 'Drive no está configurado (falta GOOGLE_DRIVE_SERVICE_ACCOUNT o GOOGLE_DRIVE_ROOT_FOLDER_ID)' };
  }
  try {
    const padre = await ensurePath(db, segmentosPadre);
    if (!padre) return { error: `no pude crear la ruta ${segmentosPadre.join('/')}` };
    const path = `${segmentosPadre.join('/')}/${nombre}`;
    const c = await ensureFolder(db, { path, name: nombre, parentId: padre.id });
    return c ? { ...c, path } : { error: `no pude crear la carpeta ${nombre}` };
  } catch (e) {
    console.warn('[drive] carpetaConNombre:', e.message);
    return { error: traducirErrorDrive(e.message) };
  }
}

// Los errores de Google vienen en inglés y con ruido. Los tres que importan
// acá son de configuración y tienen arreglo concreto.
function traducirErrorDrive(msg) {
  const m = String(msg || '');
  if (/invalid_grant|Invalid JWT|unauthorized_client/i.test(m)) {
    return 'la credencial no es válida: revisá que GOOGLE_DRIVE_SERVICE_ACCOUNT tenga el JSON completo · ' + m.slice(0, 120);
  }
  if (/404/.test(m)) {
    return 'no encuentro la unidad compartida: revisá GOOGLE_DRIVE_ROOT_FOLDER_ID, o que la cuenta de servicio sea miembro · ' + m.slice(0, 120);
  }
  if (/403/.test(m)) {
    return 'sin permiso: la cuenta de servicio necesita rol "Administrador de contenido" en la unidad, y la Drive API habilitada en el proyecto · ' + m.slice(0, 120);
  }
  return m.slice(0, 240);
}

// Se lleva a la pieza una carpeta que creó una PERSONA en el buzón, en vez de
// crear una vacía. Se MUDA, no se copia: que desaparezca del buzón es el
// acuse de recibo -- mientras siga ahí, nadie se la llevó.
async function adoptarCarpeta(db, { folderId, padreId, padrePath, nombre }) {
  if (!drive.isEnabled() || !folderId || !padreId) return null;
  try {
    await drive.moveFile(folderId, padreId);
    const r = await drive.renameFile(folderId, safeName(nombre));
    const path = `${padrePath}/${nombre}`;
    const url = (r && r.webViewLink) || null;
    await db.from('drive_folders')
      .upsert({ path, folder_id: folderId, folder_url: url }, { onConflict: 'path' });
    return { id: folderId, url, path };
  } catch (e) {
    console.warn('[drive] adoptarCarpeta:', e.message);
    return null;
  }
}

// Subcarpeta directa (CRUDO / EDITADO).
async function subcarpeta(db, { padreId, padrePath, nombre }) {
  if (!drive.isEnabled() || !padreId) return null;
  try {
    return await ensureFolder(db, { path: `${padrePath}/${nombre}`, name: nombre, parentId: padreId });
  } catch (e) {
    console.warn('[drive] subcarpeta:', e.message);
    return null;
  }
}

// La ruta es la clave del cache: al mudar o renombrar hay que actualizarla, o
// la próxima vez no encontraríamos la carpeta por la ruta nueva y crearíamos
// una duplicada al lado, con la vieja llena de archivos.
async function reubicarCache(db, rutaVieja, rutaNueva) {
  if (!rutaVieja || rutaVieja === rutaNueva) return;
  try {
    const { data } = await db.from('drive_folders').select('id, path').like('path', `${rutaVieja}%`);
    for (const row of (data || [])) {
      await db.from('drive_folders')
        .update({ path: rutaNueva + row.path.slice(rutaVieja.length) })
        .eq('id', row.id);
    }
  } catch (e) {
    console.warn('[drive] reubicarCache:', e.message);
  }
}

async function mover(db, fileId, segmentosDestino) {
  if (!fileId || !drive.isEnabled()) return false;
  try {
    const destino = await ensurePath(db, segmentosDestino);
    if (!destino) return false;
    await drive.moveFile(fileId, destino.id);
    return true;
  } catch (e) {
    console.warn('[drive] mover:', e.message);
    return false;
  }
}

async function renombrar(fileId, nombre) {
  if (!fileId || !drive.isEnabled()) return false;
  try { await drive.renameFile(fileId, safeName(nombre)); return true; }
  catch (e) { console.warn('[drive] renombrar:', e.message); return false; }
}

async function borrar(fileId) {
  if (!fileId || !drive.isEnabled()) return false;
  try { return await drive.deleteFile(fileId); } catch (_e) { return false; }
}

async function contenidoDe(folderId) {
  if (!folderId || !drive.isEnabled()) return [];
  return await drive.listChildren(folderId);
}

module.exports = {
  rutaDePiezas, partesFecha, safeName, etapaDir,
  ensureFolder, ensurePath, carpetaConNombre, subcarpeta,
  reubicarCache, mover, renombrar, borrar, contenidoDe, adoptarCarpeta,
  isEnabled: () => drive.isEnabled(),
  FORMATO_DIR, ETAPA_DIR, MESES,
};
