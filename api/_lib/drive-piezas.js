// ============================================================
// Carpeta de Drive de cada pieza de contenido · Nucleo OS Detailing
//
// Portado de Nucleo OS (api/_lib/drive-piezas.js). Cada pieza tiene su
// carpeta, con CRUDO y EDITADO adentro. La crea la pieza, no una persona.
//
// Si cambia el mes, el formato, la etapa o el título, se muda o se renombra
// UNA carpeta y todo lo de adentro va con ella.
//
// Autocompletado: lo que queda en EDITADO llena asset_url (y asset_portada_url,
// que acá es columna propia -- a diferencia de Nucleo OS, donde vive adentro
// de production_brief). Solo si ese valor lo pusimos nosotros --
// drive_editado_file_id/drive_portada_file_id son la marca de propiedad. Un
// link pegado a mano no se toca nunca.
//
// Se aplica solo a los clientes con drive_estructura = true. Se enciende de a
// uno, no para toda la cartera de golpe.
// ============================================================

const dc = require('./drive-carpetas');

const linkDeArchivo = (id) => `https://drive.google.com/file/d/${id}/view`;

// Una fecha sin hora ("2026-08-27") JS la toma como medianoche UTC, que en
// Argentina es el día anterior a las 21:00. Se ancla al mediodía local.
function aFecha(v) {
  if (!v) return null;
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00-03:00`) : new Date(s);
  return isNaN(d) ? null : d;
}

function fechaDePieza(p) {
  return aFecha(p.scheduled_for) || aFecha(p.created_at) || new Date();
}

// "25-8 LANZAMIENTO DE VERANO". La fecha aparece sola en cuanto se programa.
// Con "-" y no "/" porque la barra separa niveles en el índice de carpetas.
function nombreCarpetaPieza(p) {
  const titulo = dc.safeName(p.title || 'sin titulo', 90);
  const d = aFecha(p.scheduled_for);
  if (!d) return titulo;
  const { dia, mes } = dc.partesFecha(d);
  return `${dia}-${mes} ${titulo}`;
}

// Qué hacer con esta pieza, mirando SOLO la fila: cero llamadas a Drive.
// Gracias a esto, guardar una pieza sin cambios no genera tráfico.
function plan(p, cliente) {
  const fecha = fechaDePieza(p);
  const segPadre = dc.rutaDePiezas({
    cliente, fecha, platform: p.platform, status: p.status, archivado: false,
  });
  const nombre = nombreCarpetaPieza(p);
  const rutaKey = [...segPadre, nombre].join('/');

  if (!p.drive_pieza_folder_id) return { accion: 'crear', fecha, segPadre, nombre, rutaKey };

  const rutaVieja = String(p.drive_ruta || '');
  const padreViejo = rutaVieja.slice(0, rutaVieja.lastIndexOf('/'));
  const mudar = padreViejo !== segPadre.join('/');
  const renombrar = String(p.drive_nombre || '') !== nombre;

  if (!mudar && !renombrar) return { accion: 'nada' };
  return { accion: 'ajustar', fecha, segPadre, nombre, rutaKey, rutaVieja, mudar, renombrar };
}

// Dos piezas del mismo cliente con igual título y fecha caerían en la misma
// carpeta y se mezclarían los crudos. Cuando pasa, la segunda lleva un tramo
// de su id. Solo cuando pasa: el caso normal queda limpio.
async function resolverNombre(db, p, q) {
  try {
    const { data } = await db.from('content_pieces')
      .select('id').eq('drive_ruta', q.rutaKey).neq('id', p.id).limit(1);
    if (data && data.length) {
      const nombre = `${q.nombre} (${String(p.id).slice(0, 6)})`;
      return { nombre, rutaKey: [...q.segPadre, nombre].join('/') };
    }
  } catch (_e) { /* si falla la consulta, seguimos con el nombre pedido */ }
  return { nombre: q.nombre, rutaKey: q.rutaKey };
}

async function crearCarpetas(db, q, crudoAdoptadoId = null) {
  const carpeta = await dc.carpetaConNombre(db, { segmentosPadre: q.segPadre, nombre: q.nombre });
  if (!carpeta || carpeta.error) return { drive_error: (carpeta && carpeta.error) || 'no pude crear la carpeta de la pieza en Drive' };

  // Con crudoAdoptadoId la carpeta del buzón se MUDA adentro de la pieza en
  // vez de crear una vacía: el material ya está ahí.
  const crudo = crudoAdoptadoId
    ? await dc.adoptarCarpeta(db, { folderId: crudoAdoptadoId, padreId: carpeta.id, padrePath: carpeta.path, nombre: 'CRUDO' })
    : await dc.subcarpeta(db, { padreId: carpeta.id, padrePath: carpeta.path, nombre: 'CRUDO' });
  const editado = await dc.subcarpeta(db, { padreId: carpeta.id, padrePath: carpeta.path, nombre: 'EDITADO' });

  return {
    drive_pieza_folder_id: carpeta.id,
    drive_pieza_folder_url: carpeta.url,
    drive_crudo_folder_id: crudo ? crudo.id : null,
    drive_crudo_folder_url: crudo ? crudo.url : null,
    drive_editado_folder_id: editado ? editado.id : null,
    drive_editado_folder_url: editado ? editado.url : null,
    drive_ruta: q.rutaKey,
    drive_nombre: q.nombre,
    drive_error: null,
  };
}

// Mira qué hay en EDITADO y completa (o limpia) el link de publicación y la
// portada.
//
//   1 video (+ 1 imagen opcional) → el video es la pieza, la imagen la portada
//   1 imagen sola                 → post o story de imagen
//   cualquier otra combinación    → no se toca. Un carrusel o dos versiones
//                                   del mismo video no se resuelven
//                                   adivinando, y equivocarse ahí significa
//                                   publicar el archivo que no era.
async function autocompletarEditado(p) {
  if (!p.drive_editado_folder_id) return null;
  // Una pieza publicada no se toca: cambiarle el link no cambia lo que salió,
  // pero sí ensucia el registro de qué se publicó.
  if (p.status === 'published') return null;

  const archivos = await dc.contenidoDe(p.drive_editado_folder_id);
  const videos   = archivos.filter(f => String(f.mimeType || '').startsWith('video/'));
  const imagenes = archivos.filter(f => String(f.mimeType || '').startsWith('image/'));
  // Algo que no es video ni imagen (un PDF, un zip) es señal de que ahí hay
  // más que la pieza final: no se interpreta.
  if (archivos.length !== videos.length + imagenes.length) return null;

  let principal = null, portada = null;
  if (videos.length === 1 && imagenes.length <= 1) {
    principal = videos[0];
    portada = imagenes[0] || null;
  } else if (videos.length === 0 && imagenes.length === 1) {
    principal = imagenes[0];
  } else if (archivos.length !== 0) {
    return null;
  }

  const patch = {};
  const propio = (valor, idGuardado) => !valor || (idGuardado && valor === linkDeArchivo(idGuardado));

  if (propio(p.asset_url, p.drive_editado_file_id)) {
    const nuevo = principal ? linkDeArchivo(principal.id) : null;
    if ((p.asset_url || null) !== nuevo) {
      patch.asset_url = nuevo;
      patch.drive_editado_file_id = principal ? principal.id : null;
    }
  }
  if (propio(p.asset_portada_url, p.drive_portada_file_id)) {
    const nueva = portada ? linkDeArchivo(portada.id) : null;
    if ((p.asset_portada_url || null) !== nueva) {
      patch.asset_portada_url = nueva;
      patch.drive_portada_file_id = portada ? portada.id : null;
    }
  }
  return Object.keys(patch).length ? patch : null;
}

// Sincroniza una pieza. Devuelve el patch a guardar, o null. NUNCA lanza.
async function sincronizar(db, pieza, cliente, { revisarEditado = false } = {}) {
  if (!dc.isEnabled() || !pieza || !cliente) return null;
  try {
    const q = plan(pieza, cliente);
    let patch = {};

    if (q.accion === 'crear' || q.renombrar) {
      Object.assign(q, await resolverNombre(db, pieza, q));
    }

    if (q.accion === 'crear') {
      patch = await crearCarpetas(db, q);
      if (patch.drive_error) return patch;
    } else if (q.accion === 'ajustar') {
      if (q.renombrar) {
        await dc.renombrar(pieza.drive_pieza_folder_id, q.nombre);
        patch.drive_nombre = q.nombre;
      }
      if (q.mudar) {
        await dc.mover(db, pieza.drive_pieza_folder_id, q.segPadre);
      }
      await dc.reubicarCache(db, q.rutaVieja, q.rutaKey);
      patch.drive_ruta = q.rutaKey;
    }

    if (revisarEditado) {
      const auto = await autocompletarEditado({ ...pieza, ...patch });
      if (auto) Object.assign(patch, auto);
    }

    return Object.keys(patch).length ? patch : null;
  } catch (e) {
    console.warn('[drive] sincronizar pieza:', e.message);
    return null;
  }
}

// Mira EDITADO AHORA, a pedido de una persona que está esperando el resultado.
async function revisarEditadoAhora(db, piezaId) {
  if (!dc.isEnabled()) return { ok: true, error: 'Drive no está configurado' };

  const { data: pieza, error } = await db.from('content_pieces')
    .select('*').eq('id', piezaId).maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!pieza) return { ok: false, error: 'pieza no encontrada' };

  if (!pieza.drive_editado_folder_id) {
    return { ok: true, contenido: pieza, cambios: [], detalle: { carpeta: false } };
  }

  const archivos = await dc.contenidoDe(pieza.drive_editado_folder_id);
  const videos = archivos.filter(f => String(f.mimeType || '').startsWith('video/')).length;
  const imagenes = archivos.filter(f => String(f.mimeType || '').startsWith('image/')).length;
  const detalle = {
    carpeta: true,
    archivos: archivos.map(f => f.name),
    videos, imagenes,
    otros: archivos.length - videos - imagenes,
  };

  const patch = await autocompletarEditado(pieza);
  if (patch) {
    await aplicar(db, pieza.id, patch);
    Object.assign(pieza, patch);
  }
  const cambios = patch ? Object.keys(patch).filter(k => !k.startsWith('drive_')) : [];
  return { ok: true, contenido: pieza, cambios, detalle };
}

// Crea la carpeta de una pieza usando como CRUDO una carpeta que YA existe: la
// que alguien dejó en el buzón. Lo llama drive-buzon.js.
async function adoptarComoCrudo(db, pieza, cliente, folderId) {
  if (!dc.isEnabled() || !pieza || !folderId) return null;
  try {
    const q = plan(pieza, cliente);
    Object.assign(q, await resolverNombre(db, pieza, q));
    const patch = await crearCarpetas(db, q, folderId);
    // La carpeta de la pieza salió pero la del buzón no se dejó mudar: casi
    // siempre es permisos. Se marca para que se vea, y se reintenta solo en la
    // pasada siguiente, porque la carpeta sigue en el buzón.
    if (!patch.drive_error && !patch.drive_crudo_folder_id) {
      patch.drive_error = 'no pude llevarme la carpeta del buzón a la pieza (¿permisos en la unidad compartida?)';
    }
    return patch;
  } catch (e) {
    console.warn('[drive] adoptarComoCrudo:', e.message);
    return { drive_error: e.message };
  }
}

// Guarda el patch. Silencioso si las columnas todavía no existen (migración
// sin correr): el tablero tiene que seguir andando igual.
async function aplicar(db, id, patch) {
  if (!patch) return;
  const { error } = await db.from('content_pieces').update(patch).eq('id', id);
  if (error && !/drive_|asset_url|asset_portada_url/i.test(error.message)) {
    console.warn('[drive] aplicar patch:', error.message);
  }
}

// Eliminar una pieza NO borra su carpeta: adentro está el material que grabó
// el equipo, y sacar una tarjeta del tablero no puede significar perder eso.
// Va a "_Eliminadas", que la saca del mes sin destruir nada.
async function alEliminar(db, pieza) {
  if (!dc.isEnabled() || !pieza || !pieza.drive_pieza_folder_id) return;
  try {
    await dc.mover(db, pieza.drive_pieza_folder_id, ['_Eliminadas']);
    const nuevo = `_Eliminadas/${pieza.drive_nombre || nombreCarpetaPieza(pieza)}`;
    await dc.reubicarCache(db, String(pieza.drive_ruta || ''), nuevo);
  } catch (e) {
    console.warn('[drive] alEliminar:', e.message);
  }
}

// Sincroniza UNA pieza. Un panel que escribe directo a la base desde el
// navegador no tiene un guardado del lado del servidor donde engancharse: el
// front llama acá después de guardar, y la carpeta aparece en el momento en
// vez de esperar al cron.
async function sincronizarUna(db, piezaId) {
  if (!dc.isEnabled()) return { ok: true, skipped: 'drive no configurado' };

  const { data: pieza, error } = await db.from('content_pieces')
    .select('*').eq('id', piezaId).maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!pieza) return { ok: false, error: 'pieza no encontrada' };

  const { data: cliente } = await db.from('clients')
    .select('nombre, drive_estructura').eq('id', pieza.client_id).maybeSingle();
  if (!cliente || !cliente.drive_estructura) {
    return { ok: true, skipped: 'el cliente no tiene la estructura activada' };
  }

  const patch = await sincronizar(db, pieza, cliente.nombre);
  if (patch) await aplicar(db, pieza.id, patch);
  return {
    ok: true,
    creada: !!(patch && patch.drive_pieza_folder_id),
    crudo_url: (patch && patch.drive_crudo_folder_url) || pieza.drive_crudo_folder_url || null,
    editado_url: (patch && patch.drive_editado_folder_url) || pieza.drive_editado_folder_url || null,
    error: (patch && patch.drive_error) || null,
  };
}

// Pasada del cron. Drive no avisa cuando alguien suelta un archivo, así que
// enterarse pasa por venir a mirar. Solo clientes con drive_estructura = true.
async function sincronizarPendientes(db, limite = 25) {
  if (!dc.isEnabled()) return { ok: true, skipped: 'drive no configurado' };

  const { data: clientes, error: errC } = await db.from('clients')
    .select('id, nombre').eq('drive_estructura', true);
  if (errC) return { ok: false, error: errC.message };
  if (!clientes || !clientes.length) return { ok: true, skipped: 'ningun cliente con la estructura activada' };

  const nombrePorId = new Map(clientes.map(c => [c.id, c.nombre]));

  const { data, error } = await db.from('content_pieces')
    .select('*')
    .in('client_id', clientes.map(c => c.id))
    .order('updated_at', { ascending: false })
    .limit(2000);
  if (error) return { ok: false, error: error.message };

  let creadas = 0, actualizadas = 0, conError = 0;
  for (const pieza of (data || [])) {
    // Los fallos cuentan para el límite. Si no, una mala configuración (la
    // cuenta de servicio sin acceso, por ejemplo) hace que "limite=5" recorra
    // igual las 125 piezas, y el cron repita esos 125 intentos cada pasada
    // contra una API que los va a rechazar todos.
    if (creadas + actualizadas + conError >= limite) break;
    const cliente = nombrePorId.get(pieza.client_id);
    const nueva = !pieza.drive_pieza_folder_id;
    const patch = await sincronizar(db, pieza, cliente, { revisarEditado: true });
    if (!patch) continue;
    await aplicar(db, pieza.id, patch);
    if (patch.drive_error) conError++;
    else if (nueva) creadas++;
    else actualizadas++;
  }
  return {
    ok: true, clientes: clientes.length, revisadas: (data || []).length,
    carpetas_creadas: creadas, actualizadas, con_error: conError,
  };
}

module.exports = {
  sincronizar, aplicar, alEliminar, sincronizarPendientes, sincronizarUna, adoptarComoCrudo,
  revisarEditadoAhora,
  plan, nombreCarpetaPieza, fechaDePieza, autocompletarEditado,
};
