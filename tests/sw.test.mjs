/* Pruebas del Service Worker (qué peticiones toca y qué guarda). Sin dependencias:  node --test tests/sw.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const sw = createRequire(import.meta.url)(join(root, 'sw.js'));
const O = 'https://bea.github.io';
const r = (url, o = {}) => sw.route({ method: 'GET', url, mode: 'no-cors', destination: 'script', origin: O, hasAuth: false, ...o });

test('Supabase y otros dominios: nunca se interceptan', () => {
  assert.equal(r('https://abc.supabase.co/rest/v1/movements?select=*'), 'ignorar');
  assert.equal(r('https://abc.supabase.co/auth/v1/token?grant_type=password', { method: 'POST' }), 'ignorar');
  assert.equal(r('https://abc.supabase.co/auth/v1/health'), 'ignorar');
  assert.equal(r('https://cdn.example.com/x.js?v=1'), 'ignorar');
});
test('mismo origen pero privado: no se intercepta', () => {
  assert.equal(r(O + '/finanzas/rest/v1/accounts'), 'ignorar');
  assert.equal(r(O + '/finanzas/auth/v1/user'), 'ignorar');
  assert.equal(r(O + '/finanzas/styles.css?v=1', { hasAuth: true }), 'ignorar');
  assert.equal(r(O + '/finanzas/styles.css?v=1', { method: 'POST' }), 'ignorar');
  assert.equal(r('no es url'), 'ignorar');
});
test('estrategia por tipo de recurso', () => {
  assert.equal(r(O + '/finanzas/index.html', { mode: 'navigate', destination: 'document' }), 'pagina');
  assert.equal(r(O + '/finanzas/acceso.html?code=xyz', { mode: 'navigate', destination: 'document' }), 'pagina');
  assert.equal(r(O + '/finanzas/supabase/movements.js?v=20261207r'), 'version');
  assert.equal(r(O + '/finanzas/config.js?v=20261207r'), 'red');
  assert.equal(r(O + '/finanzas/supabase/auth.js'), 'red');
  assert.equal(r(O + '/finanzas/manifest.webmanifest'), 'red');
  assert.equal(r(O + '/finanzas/fonts/inter-latin-var.woff2'), 'recurso');
  assert.equal(r(O + '/finanzas/icons/icon-192.png'), 'recurso');
  assert.equal(r(O + '/finanzas/logo.svg'), 'recurso');
});
test('solo se guardan respuestas 200 propias y sin no-store/private', () => {
  const res = (status, type, cc) => ({ status, type, headers: { get: () => cc } });
  assert.equal(sw.storable(res(200, 'basic', 'max-age=600')), true);
  assert.equal(sw.storable(res(200, 'basic', null)), true);
  assert.equal(sw.storable(res(200, 'cors', null)), false);
  assert.equal(sw.storable(res(0, 'opaque', null)), false);
  assert.equal(sw.storable(res(404, 'basic', null)), false);
  assert.equal(sw.storable(res(206, 'basic', null)), false);
  assert.equal(sw.storable(res(200, 'basic', 'private, max-age=0')), false);
  assert.equal(sw.storable(res(200, 'basic', 'no-store')), false);
  assert.equal(sw.storable(null), false);
});
test('versión y precarga coherentes con index.html', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const used = [...html.matchAll(/(?:src|href)="([^"?#]+)\?v=([^"]+)"/g)];
  assert.ok(used.length > 40);
  for (const m of used) assert.equal(m[2], sw.VERSION, m[1]);
  const pre = new Set(sw.VERSIONED.map(f => f.split('?')[0]));
  for (const m of used) if (m[1] !== 'config.js') assert.ok(pre.has(m[1]), 'falta en precarga: ' + m[1]);
  for (const f of sw.SHELL.concat([...pre])) if (f !== './' && f !== 'config.js') assert.ok(existsSync(join(root, f)), 'no existe: ' + f);
  assert.ok(sw.VERSIONED.every(f => f.endsWith('?v=' + sw.VERSION)));
  for (const p of ['index.html', 'acceso.html', 'error.html', 'guia.html'])
    assert.match(readFileSync(join(root, p), 'utf8'), /<script src="sw-registro\.js(\?v=[^"]+)?"><\/script>/, p);
});
