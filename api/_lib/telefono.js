// ============================================================
// Identidad del cliente: el teléfono normalizado, nunca el nombre.
//
// El mismo cliente puede escribir como "Fede" por WhatsApp y llamar como
// "Federico Gómez" por teléfono. Si se identifica por nombre, la cuenta de
// "cuántos leads se vuelven turnos" no cierra nunca. Acá se resuelven las
// 6 formas de cargar un turno o un ingreso:
//   1. Número completo            → match exacto
//   2. Nombre + número completo   → match exacto (el nombre solo se guarda)
//   3. Solo nombre                → sin vincular, no se adivina
//   4. Últimos 4 dígitos          → heurístico, puede haber más de un candidato
//   5. Nombre + últimos 4 dígitos, YA existe alguien con esos 4 dígitos
//                                  → heurístico, el nombre filtra candidatos
//   6. Nombre + últimos 4 dígitos, NADIE tiene esos 4 dígitos todavía
//                                  → crea un lead nuevo con esos 4 dígitos
//                                    como teléfono (heurístico: decisión de
//                                    Nahuel, 07/12/2026 — más débil que un
//                                    número completo, puede duplicarse si
//                                    después aparece el número real, pero
//                                    mejor que perder el nombre del cliente)
// Ante más de un candidato por últimos 4 dígitos, gana el que tuvo actividad
// más reciente (decisión de Nahuel, 05/12/2026) — por eso se marca
// "heuristico" y no "exacto": es una suposición, no una certeza.
// ============================================================

const { db } = require('./db');

// Un celular argentino puede llegar sin código de país ("11 3013-3141"),
// con el "0" de trunk ("011..."), o con el "54" pero sin el "9" de celular
// ("5411..." en vez de "54911..."). Las tres formas son el mismo número.
function normalizarTelefono(raw) {
  if (!raw) return null;
  let d = String(raw).replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) {
    d = '549' + d;
  } else if (d.startsWith('54') && !d.startsWith('549') && d.length === 12) {
    d = '549' + d.slice(2);
  }
  return d.length >= 11 ? d : null;
}

// { telefonoCompleto?, ultimos4?, nombre? } → { lead, tipo }
// tipo: 'exacto' | 'heuristico' | 'sin_vincular'
async function matchLead(clientId, { telefonoCompleto, ultimos4, nombre } = {}) {
  if (telefonoCompleto) {
    const tel = normalizarTelefono(telefonoCompleto);
    if (!tel) return { lead: null, tipo: 'sin_vincular' };

    let lead = (await db(`crm_leads?client_id=eq.${clientId}&telefono=eq.${tel}&select=*`))[0];
    if (!lead) {
      [lead] = await db(`crm_leads`, {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: { client_id: clientId, telefono: tel, nombre: nombre || null, etapa: 'turno' },
      });
    } else {
      const patch = { updated_at: new Date().toISOString() };
      if (nombre && nombre !== lead.nombre) patch.nombre = nombre;
      await db(`crm_leads?id=eq.${lead.id}`, { method: 'PATCH', body: patch });
    }
    return { lead, tipo: 'exacto' };
  }

  if (ultimos4 && /^\d{4}$/.test(String(ultimos4))) {
    let candidatos = await db(
      `crm_leads?client_id=eq.${clientId}&telefono=like.*${ultimos4}&select=*&order=updated_at.desc`
    );
    if (nombre && candidatos.length > 1) {
      const nombreNorm = String(nombre).trim().toLowerCase();
      const filtrados = candidatos.filter((c) => (c.nombre || '').trim().toLowerCase().includes(nombreNorm));
      if (filtrados.length) candidatos = filtrados;
    }
    if (candidatos.length) return { lead: candidatos[0], tipo: 'heuristico' }; // el primero ya es el más reciente (order desc)

    // Nadie tiene esos 4 dígitos todavía: sin nombre no hay nada confiable
    // para crear (ver caso 4 del comentario de arriba), pero con nombre sí
    // vale la pena — queda igual marcado "heuristico", nunca "exacto".
    if (!nombre) return { lead: null, tipo: 'sin_vincular' };
    const [lead] = await db(`crm_leads`, {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: { client_id: clientId, telefono: String(ultimos4), nombre, etapa: 'turno' },
    });
    return { lead, tipo: 'heuristico' };
  }

  // Solo nombre, o nada: no hay dato confiable para vincular.
  return { lead: null, tipo: 'sin_vincular' };
}

module.exports = { normalizarTelefono, matchLead };
