/* Service Worker de Ni un Duro (PWA). Solo guarda la ESTRUCTURA de la app (HTML, CSS, JS, fuentes, iconos); nunca datos.
   · Qué NO toca (el navegador lo gestiona como siempre): peticiones a otros dominios (Supabase: datos, autenticación, tokens),
     peticiones que no son GET, y respuestas que no sean 200 «normales» del mismo origen o que digan no-store / private.
     Los datos financieros, la sesión y los tokens nunca pasan por aquí ni se guardan en la caché.
     Tampoco toca IndexedDB (copias sin conexión y cola de movimientos pendientes) ni localStorage (sesión): una actualización no los borra.
   · Versiones: cada versión tiene SU caché (nud-static-<VERSION>) con todo lo necesario, y solo sirve lo suyo:
       – Páginas, archivos con versión (?v=…), fuentes, iconos y manifiesto: de la caché de esta versión. Así nunca se mezclan
         una página de una versión con archivos de otra. Si algo no está en la caché, se pide a la red (sin guardarlo).
       – config.js (se genera al publicar): red primero; la copia de esta versión solo si no hay conexión.
       – Sin conexión y sin copia de la página: aviso «Sin conexión».
   · Actualizaciones (ver sw-registro.js y supabase/actualizacion-ui.js):
       1. El navegador detecta un sw.js distinto (VERSION cambia; al publicar, scripts/build.mjs le añade una huella del contenido).
       2. La versión nueva se INSTALA descargando todos sus archivos. Si falta uno solo, la instalación falla y sigue la actual.
       3. Queda ESPERANDO: no toma el control sola (nada de recargas a mitad de uso). La app avisa y la usuaria decide.
          Si se cierran todas las pestañas, el navegador la activa al volver a abrir.
       4. Al confirmar, la página envía {type:'SKIP_WAITING'}; al activarse se borran las cachés de versiones anteriores y la página recarga.
   · VERSION debe coincidir con el ?v= de las páginas (scripts/build.mjs lo comprueba). */
'use strict';

var VERSION = '20261210b';
var PREFIX = 'nud-';
var STATIC = PREFIX + 'static-' + VERSION;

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
  'cuentas-ui', 'transfers-ui', 'movimientos-ui', 'instalar', 'instalar-ui', 'offline-policy', 'offline-store', 'conexion', 'conexion-ui',
  'actualizacion-ui', 'cola', 'cola-ui', 'simulador', 'simulations', 'simulador-ui'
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
  if (/\.(woff2?|png|svg|ico|webp|jpg|jpeg|webmanifest)$/i.test(u.pathname)) return 'recurso';
  return 'red';
}
// Solo se guardan respuestas 200 del mismo origen que no pidan expresamente no guardarse
function storable(res) {
  if (!res || res.status !== 200 || res.type !== 'basic') return false;
  var cc = (res.headers.get('Cache-Control') || '').toLowerCase();
  return !/no-store|private/.test(cc);
}
// Cachés que sobran al activarse esta versión: todas las de la app menos la suya (las de otros prefijos no se tocan)
function obsolete(keys, current) {
  return keys.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== current; });
}

if (typeof self !== 'undefined' && self.addEventListener && typeof caches !== 'undefined') {
  self.addEventListener('install', function (e) {
    // TODO o nada: si un archivo falla, la instalación falla (la versión actual sigue funcionando y el navegador lo reintentará)
    e.waitUntil(caches.open(STATIC).then(function (c) {
      return Promise.all(SHELL.concat(VERSIONED).map(function (path) {
        return fetch(new Request(path, { cache: 'reload' })).then(function (res) {
          if (!storable(res)) throw new Error('No se ha podido descargar ' + path + ' (' + res.status + ')');
          return c.put(path, res);
        });
      }));
    }).catch(function (err) {
      return caches.delete(STATIC).then(function () { throw err; });   // nada a medias
    }));
    // Sin skipWaiting(): la versión nueva espera a que la usuaria confirme (o a que se cierren todas las pestañas)
  });

  self.addEventListener('message', function (e) {
    var d = e.data || {};
    if (d.type === 'SKIP_WAITING') self.skipWaiting();
    if (d.type === 'GET_VERSION' && e.ports && e.ports[0]) e.ports[0].postMessage({ version: VERSION });
  });

  self.addEventListener('activate', function (e) {
    e.waitUntil(caches.keys().then(function (keys) {
      return Promise.all(obsolete(keys, STATIC).map(function (k) { return caches.delete(k); }));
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
  // De la caché de ESTA versión (nunca de otra). ignoreSearch: páginas con ?periodo=…, ?code=…; recursos sin versión.
  function own(req, ignoreSearch) {
    return caches.open(STATIC).then(function (c) { return c.match(req, { ignoreSearch: !!ignoreSearch }); });
  }
  // Red sin la caché HTTP (no-cache: el servidor confirma que no hay nada más nuevo)
  function fresh(req) {
    return fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then(function (res) {
      return res.redirected ? Response.redirect(res.url, 302) : res;
    });
  }

  self.addEventListener('fetch', function (e) {
    var req = e.request;
    var kind = route({ method: req.method, url: req.url, mode: req.mode, destination: req.destination, origin: self.location.origin, hasAuth: req.headers.has('Authorization') });
    if (kind === 'ignorar') return;                                   // el navegador la gestiona sin pasar por aquí

    if (kind === 'pagina') {
      e.respondWith(own(req.url, true).then(function (hit) {
        return hit || fresh(req).catch(function () { return offline(); });
      }));
      return;
    }
    if (kind === 'version' || kind === 'recurso') {
      e.respondWith(own(req, kind === 'recurso').then(function (hit) {
        return hit || fetch(req);                                     // fuera de la precarga: la red, sin guardarlo
      }).catch(function () { return Response.error(); }));
      return;
    }
    // 'red': config.js y archivos sueltos del mismo origen
    e.respondWith(fresh(req).catch(function () {
      return own(req, true).then(function (hit) { return hit || Response.error(); });
    }));
  });
}

if (typeof module !== 'undefined' && module.exports) module.exports = { route: route, storable: storable, obsolete: obsolete, VERSION: VERSION, SHELL: SHELL, VERSIONED: VERSIONED, PREFIX: PREFIX };
