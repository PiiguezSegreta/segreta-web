/**
 * Netlify Function: salon-auth
 * Cuentas personales del Portal de Salón. Solo pueden crear cuenta los RUT que
 * están en la hoja "Equipo" del Sheet con estado Habilitado (lista previa).
 *
 * POST { accion: 'registro', rut, nombre, pass, pass2 }
 * POST { accion: 'login', rut, pass }
 * POST { accion: 'logout' }
 * Si sale bien, deja la cookie de sesión (HttpOnly, 30 días) y devuelve el usuario.
 */

const core = require('../lib/salon-core');

const MIN_PASS = 6;

function publicUser(u) {
  return { nombrePortal: u.nombrePortal, nombreCompleto: u.nombreCompleto, rol: u.rol };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return core.json(405, { ok: false, error: 'method' });
  let data;
  try { data = JSON.parse(event.body || '{}'); } catch (e) { return core.json(400, { ok: false, error: 'json' }); }

  if (data.accion === 'logout') {
    return core.json(200, { ok: true }, { 'Set-Cookie': core.clearCookie() });
  }

  const rut = core.normRut(data.rut);
  if (!rut) return core.json(400, { ok: false, error: 'rut' });
  const pass = (data.pass || '').toString();

  try {
    const u = await core.getUser(rut);

    // ── Crear cuenta ──
    if (data.accion === 'registro') {
      const nombre = (data.nombre || '').toString().trim().replace(/\s+/g, ' ').slice(0, 90);
      if (nombre.split(' ').length < 2) return core.json(400, { ok: false, error: 'nombre' });
      if (pass.length < MIN_PASS) return core.json(400, { ok: false, error: 'corta' });
      if (pass !== (data.pass2 || '').toString()) return core.json(400, { ok: false, error: 'distintas' });
      if (!u || u.estado === 'Inactivo') return core.json(403, { ok: false, error: 'nohabilitado' });
      if (u.estado === 'Activo' || u.tieneClave) return core.json(409, { ok: false, error: 'yaregistrado' });
      const r = await core.apps({ tipo: 'auth', accion: 'registrar', rut: rut, nombreCompleto: nombre, hash: core.hashPassword(pass) });
      if (!r || !r.ok || !r.user) return core.json(409, { ok: false, error: (r && r.error) || 'registro' });
      return core.json(200, { ok: true, user: publicUser(r.user) }, { 'Set-Cookie': core.sessionCookie(core.makeToken(r.user)) });
    }

    // ── Ingresar ──
    if (data.accion === 'login') {
      if (!u || u.estado === 'Inactivo') return core.json(401, { ok: false, error: 'credenciales' });
      if (u.estado === 'Habilitado' && !u.tieneClave) return core.json(409, { ok: false, error: 'sincuenta' });
      const hasta = Number(u.bloqueoHasta) || 0;
      if (hasta > Date.now()) return core.json(429, { ok: false, error: 'bloqueado', minutos: Math.ceil((hasta - Date.now()) / 60000) });
      const full = await core.apps({ tipo: 'auth', accion: 'hash', rut: rut });
      if (!full || !full.ok || !core.verifyPassword(pass, full.hash)) {
        await core.apps({ tipo: 'auth', accion: 'fallo', rut: rut });
        return core.json(401, { ok: false, error: 'credenciales' });
      }
      await core.apps({ tipo: 'auth', accion: 'ok', rut: rut });
      return core.json(200, { ok: true, user: publicUser(u) }, { 'Set-Cookie': core.sessionCookie(core.makeToken(u)) });
    }

    return core.json(400, { ok: false, error: 'accion' });
  } catch (err) {
    console.error('salon-auth exception:', err);
    return core.json(502, { ok: false, error: 'upstream' });
  }
};
