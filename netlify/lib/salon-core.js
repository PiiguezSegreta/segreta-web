/**
 * Núcleo de autenticación del Portal de Salón (segreta.cl/salon).
 * Lo usan las funciones salon-auth, salon-app, salon-admin, salon-data,
 * salon-checklist y salon-feedback.
 *
 * Variables de entorno (Netlify → Site configuration → Environment variables):
 *   SALON_AUTH_SECRET   firma de las sesiones (HMAC). Si cambia, todos deben volver a ingresar.
 *   SALON_APPS_SECRET   secreto compartido con el Apps Script (Script Properties → SALON_SECRET).
 *   SALON_CONTENT_KEY   llave AES-256 (64 hex) con que gen_portal.py cifra el contenido del portal.
 *   SALON_FEEDBACK_URL  URL /exec del Apps Script del Sheet "Ranking Salón Segreta".
 *
 * Nada de esto vive en el cliente. El repo es público: no poner secretos en el código.
 */

const crypto = require('crypto');

const APPS_URL = process.env.SALON_FEEDBACK_URL ||
  'https://script.google.com/macros/s/AKfycbypv1XOhwVSdhnALxeT_AT0lPU6OMPHs52gac7K3KOwD5zGDPs7pD3N7Ti7g-2oqNLn/exec';
const COOKIE = 'seg_salon';
const SESSION_DAYS = 30;

// ── Respuestas ──────────────────────────────────────────────────────────────
function json(status, obj, extraHeaders) {
  return {
    statusCode: status,
    headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, extraHeaders || {}),
    body: JSON.stringify(obj),
  };
}

// ── RUT ─────────────────────────────────────────────────────────────────────
// Normaliza a "12345678K" (sin puntos ni guion, K mayúscula). Devuelve '' si es inválido.
function normRut(raw) {
  const s = (raw || '').toString().toUpperCase().replace(/[^0-9K]/g, '');
  if (s.length < 8 || s.length > 9) return '';
  const body = s.slice(0, -1), dv = s.slice(-1);
  if (!/^\d+$/.test(body)) return '';
  let sum = 0, mul = 2;
  for (let i = body.length - 1; i >= 0; i--) { sum += Number(body[i]) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (sum % 11);
  const dvOk = r === 11 ? '0' : r === 10 ? 'K' : String(r);
  return dv === dvOk ? s : '';
}

// ── Contraseñas (scrypt con sal; en el Sheet solo queda el hash) ────────────
function hashPassword(pass) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pass, salt, 32, { N: 16384, r: 8, p: 1 });
  return 'scrypt$' + salt.toString('base64') + '$' + h.toString('base64');
}
function verifyPassword(pass, stored) {
  const parts = (stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64'), ref = Buffer.from(parts[2], 'base64');
  const h = crypto.scryptSync(pass, salt, ref.length, { N: 16384, r: 8, p: 1 });
  return h.length === ref.length && crypto.timingSafeEqual(h, ref);
}

// ── Sesión (cookie HttpOnly firmada) ────────────────────────────────────────
function b64u(buf) { return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }
function unb64u(s) { return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); }
function sign(data) {
  const secret = process.env.SALON_AUTH_SECRET;
  if (!secret) throw new Error('SALON_AUTH_SECRET no configurada');
  return b64u(crypto.createHmac('sha256', secret).update(data).digest());
}
function makeToken(user) {
  const payload = b64u(JSON.stringify({
    r: user.rut, n: user.nombrePortal, rol: user.rol, v: Number(user.version) || 0,
    exp: Date.now() + SESSION_DAYS * 864e5,
  }));
  return payload + '.' + sign(payload);
}
function readToken(token) {
  if (!token || token.indexOf('.') < 0) return null;
  const [payload, sig] = token.split('.');
  let expected;
  try { expected = sign(payload); } catch (e) { return null; }
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const t = JSON.parse(unb64u(payload).toString('utf8'));
    if (!t.exp || t.exp < Date.now()) return null;
    return t;
  } catch (e) { return null; }
}
function getCookie(event, name) {
  const raw = (event.headers && (event.headers.cookie || event.headers.Cookie)) || '';
  const m = raw.split(/;\s*/).find(c => c.indexOf(name + '=') === 0);
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
}
function sessionCookie(token) {
  return COOKIE + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + (SESSION_DAYS * 86400);
}
function clearCookie() {
  return COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
}
// Sesión firmada y vigente (sin consultar el Sheet). Para lecturas frecuentes.
function session(event) {
  return readToken(getCookie(event, COOKIE));
}

// ── Apps Script (Sheet) ─────────────────────────────────────────────────────
async function apps(payload) {
  const secret = process.env.SALON_APPS_SECRET || '';
  const r = await fetch(APPS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ secret: secret }, payload)),
    redirect: 'follow',
  });
  const txt = await r.text();
  try { return JSON.parse(txt); } catch (e) { return { ok: false, error: 'upstream', status: r.status }; }
}
// Usuario de la hoja Equipo (o null).
async function getUser(rut, touch) {
  const d = await apps({ tipo: 'auth', accion: 'get', rut: rut, touch: !!touch });
  return d && d.ok ? d.user : null;
}
// Sesión firmada + el usuario sigue Activo en el Sheet + misma versión (no lo resetearon).
// Devuelve el usuario fresco del Sheet, o null.
// touch = true registra el "Último acceso" (el Apps Script lo escribe como máximo cada 10 min).
async function liveSession(event, touch) {
  const t = session(event);
  if (!t) return null;
  const u = await getUser(t.r, touch);
  if (!u || u.estado !== 'Activo' || (Number(u.version) || 0) !== t.v) return null;
  return u;
}

// Roles: 'admin' > 'capitan' > 'garzon' (en el Sheet se escriben Admin, Capitán, Garzón).
function rolKey(rol) {
  return (rol || '').toString().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
}
function esCapitan(rol) { const k = rolKey(rol); return k === 'capitan' || k === 'admin'; }
function esAdmin(rol) { return rolKey(rol) === 'admin'; }

// ── Contenido cifrado (AES-256-GCM: iv 12 | ciphertext | tag 16) ────────────
function decrypt(buf) {
  const key = Buffer.from(process.env.SALON_CONTENT_KEY || '', 'hex');
  if (key.length !== 32) throw new Error('SALON_CONTENT_KEY inválida');
  const iv = buf.subarray(0, 12), tag = buf.subarray(buf.length - 16), data = buf.subarray(12, buf.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}

module.exports = {
  APPS_URL, COOKIE, json, normRut, hashPassword, verifyPassword, makeToken, readToken,
  getCookie, sessionCookie, clearCookie, session, apps, getUser, liveSession,
  rolKey, esCapitan, esAdmin, decrypt,
};
