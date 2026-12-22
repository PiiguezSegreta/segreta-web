/**
 * Netlify Function: votacion
 * Votación interna "Mejor compañero y mejor trabajador 2026" (/votacion).
 * GET  → lista del equipo (votacion-equipo.json) para los desplegables.
 * POST → valida que los tres nombres estén en la lista y que nadie vote por sí mismo,
 *        y reenvía al Apps Script de la planilla, que acepta un solo voto por nombre.
 * URL del Apps Script: variable de entorno VOTACION_URL (o la constante de abajo).
 */

const EQUIPO = require('./votacion-equipo.json');
const NOMBRES = new Set(EQUIPO.map((p) => p.nombre));
const APPS_URL = process.env.VOTACION_URL ||
  'https://script.google.com/macros/s/AKfycbykQagmMDsFsmPJwsJf2rkVCV8M9z7CGkEIbzwMr0vKGni2zGzZ4ZZmzW3m3p6bj_eK5A/exec';

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
});

exports.handler = async (event) => {
  if (event.httpMethod === 'GET') return json(200, { ok: true, equipo: EQUIPO });
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'method' });
  if (!APPS_URL) {
    console.error('VOTACION_URL no configurada');
    return json(500, { ok: false, error: 'config' });
  }

  let d;
  try { d = JSON.parse(event.body || '{}'); } catch { return json(400, { ok: false, error: 'formato' }); }

  const payload = {
    votante: String(d.votante || ''),
    companero: String(d.companero || ''),
    trabajador: String(d.trabajador || ''),
  };
  if (![payload.votante, payload.companero, payload.trabajador].every((n) => NOMBRES.has(n))) {
    return json(400, { ok: false, error: 'faltan' });
  }
  if (payload.companero === payload.votante || payload.trabajador === payload.votante) {
    return json(400, { ok: false, error: 'autovoto' });
  }

  try {
    const r = await fetch(APPS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
    });
    const res = await r.json().catch(() => ({ ok: false, error: 'upstream' }));
    return json(res.ok ? 200 : (res.error === 'duplicado' ? 409 : 502), res);
  } catch (err) {
    console.error('votacion exception:', err);
    return json(502, { ok: false, error: 'upstream' });
  }
};
