/**
 * Netlify Function: salon-admin
 * Panel de Capitán del Portal de Salón.
 *  - GET  -> (sesión válida) proxya el doGet del Apps Script: avisos, stock y plazas en vivo.
 *  - POST -> (capitán o admin, verificado contra la hoja Equipo) reenvía al Apps Script.
 *            El autor sale de la sesión, no de lo que mande el teléfono.
 *
 * Desde el login personal ya no hay clave de admin compartida: el permiso lo da el
 * Rol de la cuenta (Capitán o Admin) en la hoja Equipo.
 *
 * tipo 'equipo' (accesos):  listar · agregar · estado (Activo/Inactivo) · reset (contraseña)
 *   Capitán: solo sobre cuentas con rol Garzón, y solo agrega Garzones.
 *   Admin: sobre todas.
 */

const core = require('../lib/salon-core');

// Capitanes cuyos avisos lee el doGet del Apps Script (lista fija allá).
const AVISO_AUTORES = ['José Buergo', 'Isaac', 'Peter', 'Victoria Quiroz'];

function arr(x) { return Array.isArray(x) ? x.slice(0, 30).map(s => s.toString().slice(0, 80)) : []; }
function s(v, n) { return (v == null ? '' : v.toString()).slice(0, n); }

async function equipo(data, u) {
  const admin = core.esAdmin(u.rol);
  if (data.accion === 'listar') {
    const r = await core.apps({ tipo: 'auth', accion: 'listar' });
    return core.json(200, { ok: !!(r && r.ok), equipo: (r && r.equipo) || [], soyAdmin: admin });
  }
  const rut = core.normRut(data.rut);
  if (!rut) return core.json(400, { ok: false, error: 'rut' });

  if (data.accion === 'agregar') {
    const nombrePortal = s(data.nombrePortal, 60).trim();
    if (!nombrePortal) return core.json(400, { ok: false, error: 'nombre' });
    let rol = core.rolKey(data.rol);
    rol = rol === 'admin' ? 'Admin' : rol === 'capitan' ? 'Capitán' : 'Garzón';
    if (!admin && rol !== 'Garzón') return core.json(403, { ok: false, error: 'permiso' });
    const r = await core.apps({ tipo: 'auth', accion: 'agregar', rut: rut, nombrePortal: nombrePortal, rol: rol, autor: u.nombrePortal });
    return core.json(r && r.ok ? 200 : 409, r || { ok: false });
  }

  // estado / reset: revisar el rol de la cuenta afectada
  const target = await core.getUser(rut);
  if (!target) return core.json(404, { ok: false, error: 'noexiste' });
  if (!admin && core.rolKey(target.rol) !== 'garzon') return core.json(403, { ok: false, error: 'permiso' });
  if (target.rut === u.rut) return core.json(400, { ok: false, error: 'propia' });

  if (data.accion === 'estado') {
    const estado = data.estado === 'Inactivo' ? 'Inactivo' : 'Activo';
    const r = await core.apps({ tipo: 'auth', accion: 'estado', rut: rut, estado: estado, autor: u.nombrePortal });
    return core.json(r && r.ok ? 200 : 409, r || { ok: false });
  }
  if (data.accion === 'reset') {
    const r = await core.apps({ tipo: 'auth', accion: 'reset', rut: rut, autor: u.nombrePortal });
    return core.json(r && r.ok ? 200 : 409, r || { ok: false });
  }
  return core.json(400, { ok: false, error: 'accion' });
}

exports.handler = async (event) => {
  // ── Lectura en vivo de overrides (cualquier sesión válida) ──
  if (event.httpMethod === 'GET') {
    if (!core.session(event)) return core.json(401, { aviso: {}, stock: {}, plazas: null });
    try {
      const r = await fetch(core.APPS_URL, { method: 'GET', redirect: 'follow' });
      const txt = await r.text();
      return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: txt };
    } catch (e) {
      return core.json(200, { aviso: {}, stock: {}, plazas: null });
    }
  }

  if (event.httpMethod !== 'POST') return core.json(405, { ok: false, error: 'method' });

  try {
    const u = await core.liveSession(event);
    if (!u) return core.json(401, { ok: false, error: 'sesion' });
    if (!core.esCapitan(u.rol)) return core.json(403, { ok: false, error: 'permiso' });

    const data = JSON.parse(event.body || '{}');
    if (data.tipo === 'equipo') return await equipo(data, u);
    if (['anuncio', 'stock', 'plazas', 'giftcard'].indexOf(data.tipo) < 0) return core.json(400, { ok: false, error: 'tipo' });

    let accion = 'enviar';
    if (['quitar', 'visibilidad', 'listar', 'borrar'].indexOf(data.accion) >= 0) accion = data.accion;
    const plz = {};
    ['T', 'M', 'P', 'B', 'S', 'K'].forEach(function (L) { plz[L] = s(data.plazas && data.plazas[L], 40); });

    const payload = {
      tipo: data.tipo,
      accion: accion,
      autor: u.nombrePortal,
      texto: s(data.texto, 600),
      target: ['sheet'].concat(AVISO_AUTORES).indexOf(data.target) >= 0 ? data.target : '',
      vis: data.vis === true,
      s101: arr(data.s101), s85: arr(data.s85), s86: arr(data.s86),
      plazas: plz,
      runnerBarra: s(data.runnerBarra, 40), runnerCocina: s(data.runnerCocina, 40), busser: s(data.busser, 40),
      // Gift cards (ganadores)
      id: s(data.id, 40), nombre: s(data.nombre, 90), rut: s(data.rut, 20), mail: s(data.mail, 90),
      telefono: s(data.telefono, 30), instagram: s(data.instagram, 60), monto: s(data.monto, 20),
      vencimiento: s(data.vencimiento, 20), numero: s(data.numero, 40),
    };
    const r = await core.apps(payload);
    return core.json(r && r.ok ? 200 : 502, r || { ok: false });
  } catch (err) {
    console.error('salon-admin exception:', err);
    return core.json(502, { ok: false, error: 'upstream' });
  }
};
