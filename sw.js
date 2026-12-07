/* Service Worker de Ni un Duro (PWA). Solo guarda la ESTRUCTURA de la app (HTML, CSS, JS, fuentes, iconos); nunca datos.
   · Qué NO toca (el navegador lo gestiona como siempre): peticiones a otros dominios (Supabase: datos, autenticación, tokens),
     peticiones que no son GET, y respuestas que no sean 200 «normales» del mismo origen o que digan no-store / private.
     Los datos financieros, la sesión y los tokens nunca pasan por aquí ni se guardan en la caché.
   · Estrategias:
       – Páginas (navegación): red primero; sin conexión, la última copia guardada de esa página (o index.html); si no hay, aviso «Sin conexión».
       – Archivos con versión (?v=…): caché primero. Cada versión es una URL distinta, así que nunca se sirve una antigua.
       – Fuentes, iconos e imágenes: caché primero y se refrescan en segundo plano.
       – El resto del mismo origen (config.js, archivos sin versión, manifiesto): red primero; la caché solo si no hay conexión.
       – Las páginas se guardan SIN la parte ?… de la dirección (ahí podría venir un código de inicio de sesión).
   · Versiones: VERSION debe coincidir con el ?v= de index.html (scripts/build.mjs lo comprueba al publicar).
     Al activarse una versión nueva se borran las cachés anteriores. */
'use strict';

var VERSION = '20261207r';
var PREFIX = 'nud-';
var STATIC = PREFIX + 'static-' + VERSION;      // estructura precargada + archivos con versión
var RUNTIME = PREFIX + 'runtime-' + VERSION;    // copias de páginas y archivos sin versión, para cuando no haya conexión

// Estructura imprescindible para abrir la app (las rutas son relativas a la carpeta de sw.js)
var SHELL = ['./', 'index.html', 'acceso.html', 'error.html', 'guia.html', 'config.js', 'manifest.webmanifest', 'logo.svg', 'sprite.svg',
  'fonts/inter-latin-var.woff2', 'fonts/dm-serif-display-latin-400.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];
var VERSIONED = ['styles.css', 'states.js', 'sw-registro.js'].concat([
  'supabase', 'client', 'auth', 'diagnostico', 'cuenta', 'accounts', 'categories', 'movements', 'interests', 'intereses-ui', 'interest-history',
  'historial-intereses-ui', 'interest-estimate', 'interest-auto', 'estimacion-ui', 'remuneration-summary', 'remuneracion-ui', 'overview', 'overview-ui',
  'savings', 'ahorros-ui', 'dashboard', 'worth-history', 'patrimonio-ui', 'resumen-cuentas-ui', 'ultimos-movimientos-ui', 'resumen-ahorros-ui',
  'resumen-presupuestos-ui', 'dash-period', 'periodo-ui', 'inicio-ui', 'goals', 'objetivos-ui', 'categorias-ui', 'budgets', 'budget-alerts',
  'budget-compare', 'comparativa-ui', 'presupuestos-ui', 'recurrences', 'recurring-occurrences', 'pendientes-ui', 'recurrentes-ui', 'ficha',
  'cuentas-ui', 'transfers-ui', 'movimientos-ui'
].map(function (n) { return 'supabase/' + n + '.js'; })).map(function (f) { return f + '?v=' + VERSION; });

/* Decide qué hacer con una petición (función pura: se prueba en tests/sw.test.mjs).
   r = { method, url, mode, destination, origin (el de la app), hasAuth } → 'ignorar' | 'pagina' | 'version' | 'recurso' | 'red' */
function route(r) {
  var u; try { u = new URL(r.url); } catch (e) { return 'ignorar'; }
  if (r.method !== 'GET' || u.origin !== r.origin || r.hasAuth) return 'ignorar';
  if (/\/rest\/v1\/|\/auth\/v1\/|\/storage\/v1\/|\/realtime\/v1\/|\/functions\/v1\//.test(u.pathname)) return 'ignorar';   // por si Supabase compartiera dominio
  if (r.mode === 'navigate' || r.destination === 'document') return 'pagina';
  if (/\/config\.js$/.test(u.pathname)) return 'red';    // se genera al publicar: siempre la de la red si hay conexión
  if (u.searchParams.has('v')) return 'version';
  if (/\.(woff2?|png|svg|ico|webp|jpg|jpeg)$/i.test(u.pathname)) return 'recurso';
  return 'red';
}
// Solo se guardan respuestas 200 del mismo origen que no pidan expresamente no guardarse
function storable(res) {
  if (!res || res.status !== 200 || res.type !== 'basic') return false;
  var cc = (res.headers.get('Cache-Control') || '').toLowerCase();
  return !/no-store|private/.test(cc);
}

if (typeof self !== 'undefined' && self.addEventListener && typeof caches !== 'undefined') {
  self.addEventListener('install', function (e) {
    e.waitUntil(caches.open(STATIC).then(function (c) {
      // Uno a uno: si falta un archivo, el resto se guarda igual y se avisa en la consola
      return Promise.all(SHELL.concat(VERSIONED).map(function (path) {
        return fetch(new Request(path, { cache: 'reload' })).then(function (res) {
          if (storable(res)) return c.put(path, res);
          console.warn('[SW] No se ha precargado', path, res.status);
        }).catch(function (err) { console.warn('[SW] No se ha precargado', path, err && err.message); });
      }));
    }).then(function () { return self.skipWaiting(); }));          // la versión nueva toma el control sin esperar
  });

  self.addEventListener('activate', function (e) {
    e.waitUntil(caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== STATIC && k !== RUNTIME; })
        .map(function (k) { return caches.delete(k); }));             // fuera las cachés de versiones anteriores
    }).then(function () { return self.clients.claim(); }));
  });

  function offline() {
    return new Response('<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta name="theme-color" content="#080808"><title>Sin conexión · Ni un Duro</title>' +
      '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#080808;color:#F2F0ED;font:16px system-ui,sans-serif;text-align:center;padding:24px">' +
      '<div><p style="font-size:20px;margin:0 0 8px">Sin conexión</p><p style="color:#A5A5A5;margin:0 0 20px">No se ha podido cargar la página. Comprueba tu conexión e inténtalo de nuevo.</p>' +
      '<button onclick="location.reload()" style="background:#C88796;color:#080808;border:0;border-radius:8px;padding:10px 18px;font:inherit;cursor:pointer">Reintentar</button></div>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  function save(cacheName, req, res, key) {
    if (storable(res)) { var copy = res.clone(); caches.open(cacheName).then(function (c) { return c.put(key || req, copy); }); }
    return res;
  }
  // Se pregunta siempre al servidor (no-cache) para no quedarse con una página o config.js antiguos de la caché HTTP
  function fresh(req) {
    return fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then(function (res) {
      return res.redirected ? Response.redirect(res.url, 302) : res;
    });
  }
  function pageKey(url) { var u = new URL(url); return u.origin + u.pathname; }   // sin ?… ni #…

  self.addEventListener('fetch', function (e) {
    var req = e.request;
    var kind = route({ method: req.method, url: req.url, mode: req.mode, destination: req.destination, origin: self.location.origin, hasAuth: req.headers.has('Authorization') });
    if (kind === 'ignorar') return;                                   // el navegador la gestiona sin pasar por aquí

    if (kind === 'pagina') {
      e.respondWith(fresh(req).then(function (res) { return save(RUNTIME, req, res, pageKey(req.url)); }).catch(function () {
        return caches.match(pageKey(req.url), { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match('index.html').then(function (idx) { return idx || offline(); });
        });
      }));
      return;
    }
    if (kind === 'version') {
      e.respondWith(caches.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) { return save(STATIC, req, res); });
      }).catch(function () { return Response.error(); }));
      return;
    }
    if (kind === 'recurso') {
      e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
        var fresh = fetch(req).then(function (res) { return save(RUNTIME, req, res); }).catch(function () { return hit || Response.error(); });
        if (hit) { e.waitUntil(fresh.then(function () {}, function () {})); return hit; }
        return fresh;
      }));
      return;
    }
    // 'red': config.js, archivos sin versión, manifiesto
    e.respondWith(fresh(req).then(function (res) { return save(RUNTIME, req, res); }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (hit) { return hit || Response.error(); });
    }));
  });
}

if (typeof module !== 'undefined' && module.exports) module.exports = { route: route, storable: storable, VERSION: VERSION, SHELL: SHELL, VERSIONED: VERSIONED };
