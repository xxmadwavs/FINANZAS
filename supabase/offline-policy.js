/* Sin conexión · reglas puras (window.OfflinePolicy). No accede a la red ni al almacenamiento: solo decide.
   · Qué lecturas se pueden guardar para consultarlas sin conexión: SOLO GET (o HEAD, recuentos) a /rest/v1/ del proyecto de Supabase
     (consultas de tablas y vistas, ya filtradas por RLS para el usuario). Nunca /auth/ (sesión y tokens), /storage/, /functions/,
     /realtime/, ni /rest/v1/rpc/ (funciones que pueden escribir), ni nada que no sea GET.
   · A quién pertenece cada respuesta: al usuario del token con el que se pidió (campo sub del JWT). Sin token de usuario
     (solo la clave pública) no se guarda nada.
   · Cuánto dura: 30 días desde que se guardó; y si el usuario pasa 30 días sin usar la app con conexión, se borra todo lo suyo. */
(function (global) {
  'use strict';

  var DAY = 86400000;
  var RETENTION_DAYS = 30;
  var MAX_ENTRIES = 600;   // por usuario; al pasarse se borran las más antiguas

  function parse(u) { try { return new URL(u); } catch (e) { return null; } }

  // ¿Se puede guardar la respuesta de esta petición? base = URL del proyecto (config.js)
  function cacheable(method, url, base) {
    var u = parse(url), b = parse(base);
    var m = String(method || 'GET').toUpperCase();
    if (!u || !b || (m !== 'GET' && m !== 'HEAD')) return false;   // HEAD: solo recuentos (p. ej. «Pendientes 4»)
    if (u.origin !== b.origin) return false;
    var p = u.pathname;
    if (p.indexOf('/rest/v1/') !== 0) return false;
    if (/^\/rest\/v1\/rpc\//.test(p)) return false;
    return p.length > '/rest/v1/'.length;
  }

  // Clave de la respuesta: la consulta completa (tabla, columnas, filtros, orden, páginas) y cómo se pidió (objeto o lista, con recuento)
  function keyFor(method, url, accept, prefer) {
    return String(method || 'GET').toUpperCase() + ' ' + String(url) + '\n' + String(accept || '') + '\n' + String(prefer || '');
  }

  // sub (id del usuario) de un «Authorization: Bearer <jwt>». Solo para separar los datos por usuario; Supabase ya verificó el token.
  function jwtSub(header) {
    var m = /^Bearer\s+([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(String(header || '').trim());
    if (!m) return null;
    try {
      var b64 = m[2].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var json = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
      var p = JSON.parse(json);
      return p && p.role === 'authenticated' && typeof p.sub === 'string' && p.sub ? p.sub : null;
    } catch (e) { return null; }
  }

  // Usuario de la sesión guardada por supabase-js (texto de localStorage['finanzas.auth']) → { id, email } o null. No usa ni devuelve tokens.
  function storedUser(raw) {
    if (!raw) return null;
    try {
      var s = JSON.parse(raw), u = s && (s.user || (s.currentSession && s.currentSession.user));
      return u && typeof u.id === 'string' && u.id ? { id: u.id, email: u.email || '' } : null;
    } catch (e) { return null; }
  }

  // Caducidad del token de la sesión guardada (segundos, como expires_at de supabase-js) o null
  function storedExpiresAt(raw) {
    try { var s = JSON.parse(raw), e = s && (s.expires_at || (s.currentSession && s.currentSession.expires_at)); return typeof e === 'number' ? e : null; } catch (e) { return null; }
  }

  function expiredAt(at, now) { return !(at > 0) || now - at > RETENTION_DAYS * DAY; }

  var api = { cacheable: cacheable, keyFor: keyFor, jwtSub: jwtSub, storedUser: storedUser, storedExpiresAt: storedExpiresAt, expiredAt: expiredAt,
    RETENTION_DAYS: RETENTION_DAYS, MAX_ENTRIES: MAX_ENTRIES, DAY: DAY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.OfflinePolicy = api;
})(typeof window !== 'undefined' ? window : globalThis);
