// ============================================================
// Buzón de crudo · VIDEOS MEGACRUDOS · Nucleo OS Detailing
//
//   <Cliente>/VIDEOS MEGACRUDOS/<Nombre que le pusieron>/
//        → pieza en el tablero de ese cliente, en producción, con esa misma
//          carpeta adentro como CRUDO
//
// Portado de Nucleo OS (api/_lib/drive-buzon.js). Es el flujo AL REVÉS de
// drive-piezas.js: allá la pieza crea la carpeta, acá la carpeta crea la
// pieza.
//
// Por qué hacen falta los dos. Quien graba no entra al panel: filma, vuelve
// y tira los videos en Drive. Pedirle que además cree la tarjeta es pedirle
// un trámite en un sistema que no usa, y lo que pasa es lo esperable -- el
// material queda en una carpeta suelta y el equipo se entera días después.
// Acá subir ES crear la pieza.
//
// La carpeta que crearon se MUDA adentro de la pieza (no se copia). Que
// desaparezca del buzón es el acuse de recibo.
//
// Todo es best-effort y reintentable: cada pasada vuelve a mirar y lo que
// quedó a medias se termina solo. Nada se borra nunca -- el crudo es lo
// único de todo el circuito que no se puede volver a generar.
// ============================================================

const drive = require('./google-drive');
const dc = require('./drive-carpetas');
const piezas = require('./drive-piezas');

const BUZON = 'VIDEOS MEGACRUDOS';
const LEEME = 'LEEME - como usar esta carpeta.txt';

// Cuántos minutos tiene que estar quieta una carpeta antes de convertirla en
// pieza. Sin esto, una carpeta con 8 videos a medio subir nace como pieza con
// 2, y los otros 6 entran a una carpeta que ya se mudó de lugar.
function minutosQuietud() {
  const raw = String(process.env.DRIVE_BUZON_QUIETUD_MIN || '').trim();
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= 0 ? n : 10;
}

// Formato adelante del nombre: "REEL - Importación de router" nace ya como
// IG Reel. Es opcional a propósito -- el que no lo usa no pierde nada: la
// pieza cae en "Otros" y se le elige el formato en el tablero.
const PREFIJOS = [
  [/^(ig[ _-]?)?reels?$/i,      'ig_reel'],
  [/^(ig[ _-]?)?post$/i,        'ig_post'],
  [/^(ig[ _-]?)?stor(y|ies)$/i, 'ig_story'],
  [/^tiktok$/i,                 'tiktok'],
  [/^(yt[ _-]?)?short$/i,       'youtube_short'],
  [/^linkedin$/i,               'linkedin'],
  [/^facebook$/i,               'facebook'],
];

function leerNombre(nombre) {
  const limpio = String(nombre || '').trim();
  const m = limpio.match(/^([^\-·:]{2,20})\s*[-·:]\s*(.+)$/);
  if (m) {
    const token = m[1].trim(), resto = m[2].trim();
    for (const [re, platform] of PREFIJOS) {
      if (re.test(token) && resto) return { title: resto.slice(0, 200), platform };
    }
  }
  // Sin prefijo reconocido, el nombre entero es el título. Ojo: NO se parte
  // por el guión igual, porque "Router TP-Link 4G" se llama así. El buzón es
  // de videos: por defecto nace como Reel, no sin formato.
  return { title: limpio.slice(0, 200) || 'Sin título', platform: 'ig_reel' };
}

// La última vez que algo se movió acá adentro, en milisegundos.
function ultimoMovimiento(items) {
  let max = 0;
  for (const it of items) {
    for (const campo of ['modifiedTime', 'createdTime']) {
      const t = Date.parse(it[campo] || '');
      if (Number.isFinite(t) && t > max) max = t;
    }
  }
  return max;
}

// Las instrucciones viven adentro del buzón y no en un instructivo aparte: en
// otro lado no las lee nadie. Se dejan una vez y se reponen si las borran.
function instrucciones(cliente) {
  return [
    `VIDEOS MEGACRUDOS · ${cliente}`,
    '',
    'Para cargar material nuevo:',
    '',
    '  1. Creá una carpeta acá adentro con el nombre de la pieza.',
    '  2. Metele todos los videos.',
    '  3. Listo. No hay que avisar a nadie.',
    '',
    `En unos minutos la carpeta desaparece de acá: se fue adentro de su pieza,`,
    'que ya quedó creada en el tablero, en Producción. Que desaparezca es la',
    'señal de que se recibió bien. Mientras siga acá, todavía no se procesó.',
    '',
    'Para que nazca ya con el formato puesto, escribilo adelante:',
    '',
    '  REEL - Importación de router',
    '  STORY - Detrás de escena',
    '  POST - Novedades de la semana',
    '',
    'Si no ponés nada, nace igual como Reel (es lo que se sube acá). Se puede',
    'cambiar después desde el tablero si hace falta otro formato.',
    '',
    'Esperá a que terminen de subir todos los videos antes de irte: la carpeta',
    'se procesa recién cuando deja de moverse por unos minutos.',
    '',
    'No borres este archivo. Si lo borrás, se vuelve a crear solo.',
  ].join('\n');
}

async function dejarInstrucciones(buzonId, cliente) {
  try {
    const dentro = await drive.listChildren(buzonId, { soloArchivos: true, max: 50 });
    if (dentro.some(f => f.name === LEEME)) return;
    await drive.uploadFile({
      name: LEEME,
      mime: 'text/plain',
      buffer: Buffer.from(instrucciones(cliente), 'utf8'),
      parentId: buzonId,
    });
  } catch (e) {
    console.warn('[buzon] no pude dejar el LEEME:', e.message);
  }
}

// Convierte UNA carpeta del buzón en pieza. Idempotente: si ya existe la
// pieza para esa carpeta, no crea otra y termina lo que haya quedado a medias.
async function adoptar(db, cliente, carpeta) {
  const { data: previa, error: eBusca } = await db.from('content_pieces')
    .select('*').eq('drive_origen_folder_id', carpeta.id).maybeSingle();
  if (eBusca) return { error: eBusca.message };

  let pieza = previa, creada = false;
  if (!pieza) {
    const { title, platform } = leerNombre(carpeta.name);
    const row = {
      client_id: cliente.id,
      title,
      platform,
      // 'production' y no 'idea': el material ya está grabado. Una idea es lo
      // que todavía no existe, y esto existe -- lo que falta es editarlo.
      status: 'production',
      origin: 'team',
      drive_origen_folder_id: carpeta.id,
    };
    const { data, error } = await db.from('content_pieces').insert(row).select('*').single();
    if (error && /duplicate key|already exists|unique/i.test(error.message)) {
      // Dos pasadas a la vez: el unique hizo su trabajo. Nos quedamos con la
      // que ganó y le terminamos lo de Drive, que es lo que quedó pendiente.
      const { data: dup } = await db.from('content_pieces')
        .select('*').eq('drive_origen_folder_id', carpeta.id).maybeSingle();
      if (!dup) return { error: error.message };
      pieza = dup;
    } else if (error) {
      return { error: error.message };
    } else {
      pieza = data;
      creada = true;
    }
  }

  const patch = await piezas.adoptarComoCrudo(db, pieza, cliente.nombre, carpeta.id);
  if (patch) {
    await piezas.aplicar(db, pieza.id, patch);
    Object.assign(pieza, patch);
    if (patch.drive_error) return { pieza, creada, error: patch.drive_error };
  }
  return { pieza, creada };
}

// Revisa el buzón de UN cliente.
async function revisarCliente(db, cliente, out) {
  const buzonSegmentos = [dc.safeName(cliente.nombre, 80), BUZON];
  const buzon = await dc.ensurePath(db, buzonSegmentos);
  if (!buzon) {
    out.errores.push(`${cliente.nombre}: no pude abrir el buzón`);
    return;
  }
  await dejarInstrucciones(buzon.id, cliente.nombre);

  const carpetas = await drive.listChildren(buzon.id, { soloCarpetas: true, max: 100 });
  if (!carpetas.length) return;

  const corte = Date.now() - minutosQuietud() * 60 * 1000;

  for (const carpeta of carpetas) {
    const dentro = await drive.listChildren(carpeta.id, { soloArchivos: false, max: 100 });
    // Carpeta vacía: alguien la creó y todavía no subió nada. No es un error,
    // es una carpeta a medio empezar.
    if (!dentro.length) { out.vacias++; continue; }

    // Todavía se está moviendo: la agarramos en la próxima pasada.
    const movida = Math.max(ultimoMovimiento(dentro), Date.parse(carpeta.modifiedTime || '') || 0);
    if (movida > corte) { out.esperando++; continue; }

    const r = await adoptar(db, cliente, carpeta);
    if (r.error) out.errores.push(`${cliente.nombre} · ${carpeta.name}: ${r.error}`);
    else if (r.creada) out.creadas++;
    else out.completadas++;
  }
}

// Pasada sobre todos los clientes con la estructura activada.
async function revisarBuzones(db) {
  if (!dc.isEnabled()) return { ok: true, skipped: 'drive no configurado' };

  const { data: clientes, error } = await db.from('clients')
    .select('id, nombre').eq('drive_estructura', true);
  if (error) return { ok: false, error: error.message };
  if (!clientes || !clientes.length) {
    return { ok: true, skipped: 'ningun cliente con la estructura activada' };
  }

  const out = { creadas: 0, completadas: 0, esperando: 0, vacias: 0, errores: [] };
  for (const cliente of clientes) {
    try {
      await revisarCliente(db, cliente, out);
    } catch (e) {
      out.errores.push(`${cliente.nombre}: ${e.message}`);
    }
  }
  return { ok: true, clientes: clientes.length, ...out };
}

module.exports = { revisarBuzones, revisarCliente, leerNombre, minutosQuietud, BUZON };
