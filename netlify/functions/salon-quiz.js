/**
 * Netlify Function: salon-quiz
 * Mini quiz semanal del Portal de Salón. Todo pasa por acá; el Apps Script (Quiz.gs) guarda
 * y corrige. La respuesta correcta nunca llega al teléfono mientras la semana está abierta.
 *
 * POST { accion }
 *   Quien da el quiz (todos menos Admin):
 *     estado     ¿hay quiz esta semana?, ¿ya lo dio?, revisión del quiz anterior
 *     iniciar    crea el intento y devuelve la primera pregunta
 *     responder  { idx, opcion } guarda la respuesta y devuelve la siguiente (o el resultado)
 *     salir      salió de la pantalla: se envía con lo que lleve (llega por sendBeacon)
 *   Modo prueba (solo admin, Peter y José): las mismas cuatro acciones con { prueba: true, semana }.
 *     Cualquier semana, aunque esté en Borrador, cuantas veces quieran. No cuenta en resultados.
 *   Historial de Rendimiento:
 *     historial { de? }   notas por semana. "de" (otro nombre) solo para capitán y admin.
 *   Panel:
 *     resultados { semana }   capitán y admin (admin además ve el % de acierto por pregunta)
 *     semanas · ver { semana } · aprobar { semana, aprobar }   solo admin
 *
 * La semana es el lunes (hora de Santiago) de la fecha del servidor; el teléfono no la elige.
 */

const core = require('../lib/salon-core');

// Lunes de la semana en Santiago, como "aaaa-mm-dd". offset en semanas (-1 = la anterior).
function semana(offset) {
  const now = new Date(Date.now() + (offset || 0) * 7 * 864e5);
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
    .formatToParts(now).reduce((o, x) => (o[x.type] = x.value, o), {});
  const dia = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday);
  const d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day - dia));
  return d.toISOString().slice(0, 10);
}
function semOk(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || ''); }

exports.semana = semana;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return core.json(405, { ok: false, error: 'method' });
  let data;
  try { data = JSON.parse(event.body || '{}'); } catch (e) { return core.json(400, { ok: false, error: 'json' }); }

  try {
    const a = data.accion;
    // responder y salir usan solo la sesión firmada (una llamada menos al Sheet por pregunta);
    // el resto verifica además que la cuenta siga Activa en la hoja Equipo.
    let u;
    if (a === 'responder' || a === 'salir') {
      const t = core.session(event);
      u = t && { rut: t.r, nombrePortal: t.n, rol: t.rol };
    } else {
      u = await core.liveSession(event);
    }
    if (!u) return core.json(401, { ok: false, error: 'sesion' });
    const admin = core.esAdmin(u.rol), cap = core.esCapitan(u.rol);
    const base = { tipo: 'quiz', rut: u.rut, nombre: u.nombrePortal };

    if (['estado', 'iniciar', 'responder', 'salir'].indexOf(a) >= 0) {
      const prueba = data.prueba === true;
      if (prueba && !admin) return core.json(403, { ok: false, error: 'permiso' });
      if (admin && !prueba) return core.json(200, { ok: true, noaplica: true });   // Peter y José no lo dan: solo modo prueba
      let sem;
      if (prueba) sem = semOk(data.semana) ? data.semana : semana(0);
      // responder/salir: el intento sigue en la semana en que empezó (si empezó el domingo 23:58)
      else sem = (a === 'responder' || a === 'salir') && [semana(0), semana(-1)].indexOf(data.semana) >= 0 ? data.semana : semana(0);
      const p = Object.assign({}, base, { accion: a, semana: sem, prueba: prueba });
      if (a === 'estado' && !prueba) p.anterior = semana(-1);
      if (a === 'responder') { p.idx = Number(data.idx); p.opcion = Number(data.opcion); }
      const r = await core.apps(p);
      return core.json(r && r.ok ? 200 : 409, r || { ok: false });
    }

    if (a === 'historial') {
      const de = (data.de || '').toString().slice(0, 60).trim();
      if (de && de !== u.nombrePortal && !cap) return core.json(403, { ok: false, error: 'permiso' });
      const r = await core.apps(Object.assign({}, base, { accion: 'historial', semana: semana(0), de: de && de !== u.nombrePortal ? de : '' }));
      return core.json(r && r.ok ? 200 : 409, r || { ok: false });
    }

    if (a === 'resultados') {
      if (!cap) return core.json(403, { ok: false, error: 'permiso' });
      const sem = semOk(data.semana) ? data.semana : semana(0);
      // Capitán: nombres, estado y nota. Las preguntas y el % por pregunta, solo admin.
      const r = await core.apps(Object.assign({}, base, { accion: 'resultados', semana: sem, detalle: admin }));
      return core.json(r && r.ok ? 200 : 409, r || { ok: false });
    }

    if (['semanas', 'ver', 'aprobar'].indexOf(a) >= 0) {
      if (!admin) return core.json(403, { ok: false, error: 'permiso' });
      const sem = semOk(data.semana) ? data.semana : semana(0);
      const p = Object.assign({}, base, { accion: a, semana: sem, autor: u.nombrePortal });
      if (a === 'aprobar') p.aprobar = data.aprobar !== false;
      const r = await core.apps(p);
      if (r && r.ok && a === 'semanas') r.actual = semana(0);
      return core.json(r && r.ok ? 200 : 409, r || { ok: false });
    }

    return core.json(400, { ok: false, error: 'accion' });
  } catch (err) {
    console.error('salon-quiz exception:', err);
    return core.json(502, { ok: false, error: 'upstream' });
  }
};
