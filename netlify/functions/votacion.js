/**
 * Netlify Function: votacion
 * Votación interna "Mejor compañero y mejor trabajador 2026" (/votacion).
 *
 * GET  → nombres y cargos para los desplegables (sin revelar qué cargo tiene cada uno).
 * POST { accion: 'verificar', votante, cargo, correo }
 *      → paso 1: el cargo debe calzar con el registro (si la persona no tiene cargo
 *        registrado, cualquiera vale) y el correo debe tener formato válido.
 *        También consulta al Apps Script si ese nombre ya votó.
 * POST { votante, cargo, correo, companero, trabajador }
 *      → paso 2: repite la verificación, bloquea el autovoto y envía el voto al
 *        Apps Script, que acepta un solo voto por nombre.
 */

const EQUIPO = require('./votacion-equipo.json');
const CARGO_DE = new Map(EQUIPO.map((p) => [p.nombre, p.cargo]));
const NOMBRES = EQUIPO.map((p) => p.nombre);
const CARGOS = [...new Set(EQUIPO.map((p) => p.cargo).filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'es'));
const APPS_URL = process.env.VOTACION_URL ||
  'https://script.google.com/macros/s/AKfycbykQagmMDsFsmPJwsJf2rkVCV8M9z7CGkEIbzwMr0vKGni2zGzZ4ZZmzW3m3p6bj_eK5A/exec';

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Devuelve el código de error o '' si la identidad calza
function verificar(d) {
  if (!CARGO_DE.has(d.votante) || !CARGOS.includes(d.cargo) || !d.correo) return 'faltan';
  if (!EMAIL.test(d.correo)) return 'correo';
  const registrado = CARGO_DE.get(d.votante);
  if (registrado && registrado !== d.cargo) return 'identidad';
  return '';
}

exports.handler = async (event) => {
  // Votación cerrada el 2026-12-24: no se aceptan más votos
  if (event.httpMethod === 'GET') return json(200, { ok: true, cerrada: true, nombres: NOMBRES, cargos: CARGOS });
  if (event.httpMethod === 'POST') return json(403, { ok: false, error: 'cerrada' });
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'method' });

  let d;
  try { d = JSON.parse(event.body || '{}'); } catch { return json(400, { ok: false, error: 'formato' }); }
  const p = {
    votante: String(d.votante || ''),
    cargo: String(d.cargo || ''),
    correo: String(d.correo || '').trim().toLowerCase().slice(0, 120),
    companero: String(d.companero || ''),
    trabajador: String(d.trabajador || ''),
  };

  const err = verificar(p);
  if (err) return json(400, { ok: false, error: err });

  try {
    if (d.accion === 'verificar') {
      const r = await fetch(`${APPS_URL}?votante=${encodeURIComponent(p.votante)}`, { redirect: 'follow' });
      const res = await r.json().catch(() => ({}));
      if (res.votado) return json(409, { ok: false, error: 'duplicado' });
      return json(200, { ok: true });
    }

    if (!CARGO_DE.has(p.companero) || !CARGO_DE.has(p.trabajador)) return json(400, { ok: false, error: 'faltan' });
    if (p.companero === p.votante || p.trabajador === p.votante) return json(400, { ok: false, error: 'autovoto' });

    const r = await fetch(APPS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(p),
      redirect: 'follow',
    });
    const res = await r.json().catch(() => ({ ok: false, error: 'upstream' }));
    return json(res.ok ? 200 : (res.error === 'duplicado' ? 409 : 502), res);
  } catch (e) {
    console.error('votacion exception:', e);
    return json(502, { ok: false, error: 'upstream' });
  }
};
