// ============================================================
// Espejo de turnos en el Google Calendar propio de cada cliente
// (nucleo -> Calendar, un solo sentido). OAuth2 con refresh_token guardado
// en client_google_calendar (sql/027); se crea un calendario SECUNDARIO
// dedicado ("Turnos — <cliente>") en vez de escribir en el calendario
// personal del dueño.
//
// sincronizarTurno/borrarEventoTurno nunca tiran: un problema de Google
// (token revocado, rate limit, etc.) no puede frenar la escritura del
// turno en nucleo, que es la fuente de verdad real.
// ============================================================

const crypto = require('crypto');
const { db } = require('./db');

const GOOGLE_CLIENT_ID = process.env.GOOGLE_OAUTH_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
const STATE_SECRET = process.env.GOOGLE_OAUTH_STATE_SECRET;
const ZONA = 'America/Argentina/Buenos_Aires';
const SCOPE = [
  'https://www.googleapis.com/auth/calendar.calendars',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');

// ---------- state firmado (reemplaza la sesión en el callback: Google
// redirige al navegador con un GET sin Authorization) ----------

function firmarState(clientId) {
  const payload = `${clientId}.${Date.now()}`;
  const firma = crypto.createHmac('sha256', STATE_SECRET).update(payload).digest('hex');
  return Buffer.from(`${payload}.${firma}`).toString('base64url');
}

function verificarState(state) {
  const decoded = Buffer.from(state, 'base64url').toString('utf8');
  const partes = decoded.split('.');
  if (partes.length !== 3) throw new Error('State inválido');
  const [clientId, ts, firma] = partes;
  const esperada = crypto.createHmac('sha256', STATE_SECRET).update(`${clientId}.${ts}`).digest('hex');
  if (firma !== esperada) throw new Error('State inválido');
  if (Date.now() - Number(ts) > 10 * 60 * 1000) throw new Error('El enlace de conexión venció, volvé a intentar');
  return clientId;
}

function urlConexion(clientId, redirectUri) {
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    // fuerza a Google a mandar refresh_token de nuevo aunque el cliente ya
    // hubiera conectado antes (si no, un re-conectar se queda sin token).
    prompt: 'consent',
    scope: SCOPE,
    state: firmarState(clientId),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

// ---------- OAuth: intercambio de código, refresh, email ----------

async function intercambiarCodigo(code, redirectUri) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!r.ok) throw new Error(`Google token ${r.status}: ${await r.text()}`);
  return r.json();
}

async function renovarAccessToken(refreshToken) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      grant_type: 'refresh_token',
    }),
  });
  if (!r.ok) throw new Error(`Google refresh ${r.status}: ${await r.text()}`);
  const { access_token } = await r.json();
  return access_token;
}

async function obtenerEmail(accessToken) {
  const r = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) return null;
  const info = await r.json();
  return info.email || null;
}

async function crearCalendarioDedicado(accessToken, nombreCliente) {
  const r = await fetch('https://www.googleapis.com/calendar/v3/calendars', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ summary: `Turnos — ${nombreCliente}`, timeZone: ZONA }),
  });
  if (!r.ok) throw new Error(`Google calendar create ${r.status}: ${await r.text()}`);
  const cal = await r.json();
  return cal.id;
}

// ---------- conexión guardada ----------

async function guardarConexion(clientId, { refreshToken, calendarId, email }) {
  const existe = (await db(`client_google_calendar?client_id=eq.${clientId}&select=client_id`))[0];
  const body = {
    client_id: clientId,
    refresh_token: refreshToken,
    calendar_id: calendarId,
    email,
    activo: true,
    updated_at: new Date().toISOString(),
  };
  if (existe) {
    await db(`client_google_calendar?client_id=eq.${clientId}`, { method: 'PATCH', body });
  } else {
    await db('client_google_calendar', { method: 'POST', body });
  }
}

async function estadoConexion(clientId) {
  const fila = (await db(`client_google_calendar?client_id=eq.${clientId}&select=email,activo,created_at`))[0];
  return fila ? { conectado: !!fila.activo, email: fila.email, desde: fila.created_at } : { conectado: false };
}

async function desconectar(clientId) {
  await db(`client_google_calendar?client_id=eq.${clientId}`, { method: 'DELETE' });
}

async function conexionActiva(clientId) {
  const fila = (await db(`client_google_calendar?client_id=eq.${clientId}&select=refresh_token,calendar_id,activo`))[0];
  if (!fila || !fila.activo) return null;
  return fila;
}

// ---------- evento espejo de un turno ----------

// rdetail-bot guarda el nombre en notas como "Fulano · Cargado por WhatsApp
// (Att RDetail)" cuando el turno no matcheó un lead (ver resumen.js, mismo
// patrón). Separado acá para no mostrar ese agregado como si fuera el
// nombre del cliente en el evento.
function nombreDeNotas(notas) {
  const m = /^(.*?) · Cargado por WhatsApp \([^)]*\)/.exec(String(notas || ''));
  return m ? m[1] : (notas || null);
}

const DIA_NOMBRE = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const plata = (n) => '$' + new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0));

// Mismo formato que el mensaje de confirmación que manda el bot por
// WhatsApp (rdetail-bot/src/anotar-admin.js) -- para que el evento diga lo
// mismo que ya leyó el cliente en el grupo, con los datos que nucleo tiene
// guardados (no hay forma de reconstruir detalles efímeros tipo "precio de
// catálogo, no lo dijeron" que el bot nunca persiste).
function armarDescripcion(turno, { clienteNombre, telefono, saldoInfo }) {
  const inicio = new Date(turno.fecha_hora);
  const fechaLocal = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(inicio);
  const horaLocal = new Intl.DateTimeFormat('es-AR', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hour12: false }).format(inicio);
  const dia = DIA_NOMBRE[new Date(`${fechaLocal}T12:00:00Z`).getUTCDay()];
  const fechaCorta = `${fechaLocal.slice(8, 10)}/${fechaLocal.slice(5, 7)}`;
  const veh = turno.vehiculo || {};
  const vehiculoTxt = veh.modelo ? `${veh.modelo} (${veh.tipo || 'auto'})` : `no especificado (${veh.tipo || 'auto'})`;
  const pagado = (saldoInfo && Number(saldoInfo.pagado)) || 0;
  const restante = (saldoInfo && Number(saldoInfo.saldo)) || 0;
  const senaTxt = pagado > 0
    ? `${plata(pagado)} ya cobrada` + (restante > 0 ? ` · falta ${plata(restante)}` : ' · queda saldado')
    : 'no especificada';
  return [
    '🚗 Turno reservado:',
    `Cliente: ${clienteNombre || 'sin nombre'} · teléfono: ${telefono || 'no especificado'}`,
    `Vehículo: ${vehiculoTxt}`,
    `Servicio: ${turno.servicioNombre || 'Servicio'}`,
    `Fecha: ${dia} ${fechaCorta} ${horaLocal} hs`,
    `Precio: ${plata(turno.precio_acordado)}`,
    `Seña: ${senaTxt}`,
  ].join('\n');
}

function armarEvento(turno, datos) {
  const { clienteNombre, servicioNombre, duracionMin } = datos;
  const inicio = new Date(turno.fecha_hora);
  const fin = new Date(inicio.getTime() + (duracionMin || 60) * 60000);
  return {
    summary: [clienteNombre, servicioNombre].filter(Boolean).join(' · ') || 'Turno',
    description: armarDescripcion({ ...turno, servicioNombre }, datos),
    start: { dateTime: inicio.toISOString(), timeZone: ZONA },
    end: { dateTime: fin.toISOString(), timeZone: ZONA },
  };
}

// Crea o actualiza el evento espejo de un turno. Devuelve el google_event_id
// NUEVO solo cuando hubo que crearlo (para que el llamador lo guarde); si
// solo lo actualizó, o si no hay conexión activa, o si algo de Google
// falló, devuelve null y nunca tira -- no puede frenar la escritura real.
async function sincronizarTurno(clientId, turno, datos) {
  try {
    const conexion = await conexionActiva(clientId);
    if (!conexion) return null;
    const accessToken = await renovarAccessToken(conexion.refresh_token);
    const evento = armarEvento(turno, datos);
    const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(conexion.calendar_id)}/events`;

    if (turno.google_event_id) {
      const r = await fetch(`${base}/${turno.google_event_id}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(evento),
      });
      if (r.ok || r.status !== 404) return null; // actualizado, o error que no se arregla recreando
      // 404: el evento ya no existe del lado de Google (lo borraron a mano) -- se recrea abajo
    }

    const r = await fetch(base, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(evento),
    });
    if (!r.ok) { console.error('Google Calendar create event:', r.status, await r.text()); return null; }
    const creado = await r.json();
    return creado.id;
  } catch (e) {
    console.error('Google Calendar sync error:', e.message);
    return null;
  }
}

async function borrarEventoTurno(clientId, turno) {
  if (!turno.google_event_id) return;
  try {
    const conexion = await conexionActiva(clientId);
    if (!conexion) return;
    const accessToken = await renovarAccessToken(conexion.refresh_token);
    await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(conexion.calendar_id)}/events/${turno.google_event_id}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (e) {
    console.error('Google Calendar delete error:', e.message);
  }
}

module.exports = {
  urlConexion,
  verificarState,
  intercambiarCodigo,
  obtenerEmail,
  crearCalendarioDedicado,
  guardarConexion,
  estadoConexion,
  desconectar,
  sincronizarTurno,
  borrarEventoTurno,
  nombreDeNotas,
};
