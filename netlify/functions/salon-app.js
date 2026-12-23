/**
 * Netlify Function: salon-app
 * Entrega el contenido del Portal de Salón solo a una sesión válida.
 *
 * El contenido (pantallas + lógica) viaja cifrado en /salon/_private/app.enc
 * (lo genera gen_portal.py con SALON_CONTENT_KEY). Aunque el archivo sea público,
 * sin la llave no se lee. Esta función lo descifra y lo entrega si:
 *   · la cookie de sesión está firmada y vigente, y
 *   · el RUT sigue "Activo" en la hoja Equipo con la misma versión (no lo dieron de baja
 *     ni le resetearon la contraseña).
 *
 * GET -> 200 { ok, user, html, js, docs }  |  401 { ok:false, error:'sesion' }
 */

const core = require('../lib/salon-core');

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return core.json(405, { ok: false, error: 'method' });
  try {
    const u = await core.liveSession(event, true);
    if (!u) return core.json(401, { ok: false, error: 'sesion' }, { 'Set-Cookie': core.clearCookie() });

    const host = event.headers && (event.headers['x-forwarded-host'] || event.headers.host);
    const base = host ? 'https://' + host : (process.env.URL || 'https://segreta.cl');
    const r = await fetch(base + '/salon/_private/app.enc', { cache: 'no-store' });
    if (!r.ok) throw new Error('app.enc ' + r.status);
    const app = JSON.parse(core.decrypt(Buffer.from(await r.arrayBuffer())).toString('utf8'));

    return core.json(200, {
      ok: true,
      user: { nombrePortal: u.nombrePortal, nombreCompleto: u.nombreCompleto, rol: core.rolKey(u.rol) },
      html: app.html,
      js: app.js,
      docs: app.docs,   // { slug: llave hex } para descifrar los PDF en el navegador
    });
  } catch (err) {
    console.error('salon-app exception:', err);
    return core.json(502, { ok: false, error: 'upstream' });
  }
};
