/* Sin conexión · almacenamiento local cifrado (window.OfflineStore).
   · IndexedDB «nud-offline», solo de este origen. NADA de esto pasa por la caché del Service Worker ni por cachés compartidas.
   · Cada usuario tiene su propia clave AES-GCM de 256 bits creada en el navegador y NO exportable (ni la app puede leerla).
     Cada dato se cifra con un IV aleatorio y lleva como «datos asociados» el usuario y la consulta: un dato copiado a otro usuario
     u otra consulta no se puede descifrar.
   · Borrar un usuario borra su clave: lo que quedase cifrado ya no se puede leer.
   · Límite honesto: protege frente a quien copie los archivos del navegador, no frente a quien use este navegador con la sesión abierta.
   · Nunca se guardan contraseñas ni tokens (las respuestas de /auth no llegan aquí: ver offline-policy.js).
   · Si el navegador no tiene IndexedDB o Web Crypto, no se guarda nada y todo responde «no disponible». */
(function (global) {
  'use strict';
  var P = global.OfflinePolicy;
  // Si algún día cambia DB_VERSION: la migración solo puede AÑADIR almacenes o índices. Nunca borrar ni vaciar 'queue' (movimientos
  // pendientes) ni 'keys' (sin la clave no se pueden descifrar): una actualización de la app no puede perder operaciones.
  var DB_NAME = 'nud-offline', DB_VERSION = 1;
  var enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null, dec = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
  var subtle = global.crypto && global.crypto.subtle;
  var available = !!(global.indexedDB && subtle && enc && dec && P);
  var dbp = null, keys = {};

  function req(r) { return new Promise(function (ok, ko) { r.onsuccess = function () { ok(r.result); }; r.onerror = function () { ko(r.error); }; }); }
  function done(tx) { return new Promise(function (ok, ko) { tx.oncomplete = function () { ok(); }; tx.onerror = tx.onabort = function () { ko(tx.error); }; }); }

  function open() {
    if (!available) return Promise.reject(new Error('Almacenamiento local no disponible'));
    if (dbp) return dbp;
    dbp = new Promise(function (ok, ko) {
      var r = global.indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys', { keyPath: 'uid' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'uid' });
        if (!db.objectStoreNames.contains('reads')) { var s = db.createObjectStore('reads', { keyPath: 'id' }); s.createIndex('uid', 'uid'); }
        if (!db.objectStoreNames.contains('queue')) { var q = db.createObjectStore('queue', { keyPath: 'id' }); q.createIndex('uid', 'uid'); }
      };
      r.onsuccess = function () { var db = r.result; db.onversionchange = function () { db.close(); dbp = null; }; ok(db); };
      r.onerror = function () { ko(r.error); };
      r.onblocked = function () { ko(new Error('Almacenamiento local bloqueado')); };
    });
    dbp.catch(function () { dbp = null; });
    return dbp;
  }

  // Clave del usuario: se crea la primera vez (create=true) y no sale nunca del navegador
  function keyOf(uid, create) {
    if (keys[uid]) return keys[uid];
    var p = open().then(function (db) {
      return req(db.transaction('keys').objectStore('keys').get(uid)).then(function (row) {
        if (row && row.key) return row.key;
        if (!create) return null;
        return subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']).then(function (key) {
          var tx = db.transaction('keys', 'readwrite');
          tx.objectStore('keys').put({ uid: uid, key: key, created: Date.now() });
          return done(tx).then(function () { return key; });
        });
      });
    });
    keys[uid] = p;
    p.then(function (k) { if (!k) delete keys[uid]; }, function () { delete keys[uid]; });
    return p;
  }

  function seal(key, uid, id, value) {
    var iv = global.crypto.getRandomValues(new Uint8Array(12));
    return subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: enc.encode(uid + '\n' + id) }, key, enc.encode(JSON.stringify(value)))
      .then(function (ct) { return { iv: iv, ct: ct }; });
  }
  function unseal(key, uid, id, box) {
    return subtle.decrypt({ name: 'AES-GCM', iv: box.iv, additionalData: enc.encode(uid + '\n' + id) }, key, box.ct)
      .then(function (pt) { return JSON.parse(dec.decode(pt)); });
  }
  function rid(uid, key) { return uid + '\n' + key; }

  /* ---------- Lecturas guardadas ---------- */
  // Guarda (cifrada) la respuesta de una consulta: { body, range }
  function putRead(uid, key, value) {
    if (!available || !uid) return Promise.resolve(false);
    var id = rid(uid, key), now = Date.now();
    return keyOf(uid, true).then(function (k) { return seal(k, uid, id, value); }).then(function (box) {
      return open().then(function (db) {
        var tx = db.transaction(['reads', 'meta'], 'readwrite');
        tx.objectStore('reads').put({ id: id, uid: uid, at: now, box: box });
        tx.objectStore('meta').put({ uid: uid, lastOnline: now });
        return done(tx);
      });
    }).then(function () { return trim(uid); }).then(function () { return true; }, function () { return false; });
  }
  // → { body, range, at } o null (no hay, caducada, o no se puede descifrar)
  function getRead(uid, key) {
    if (!available || !uid) return Promise.resolve(null);
    var id = rid(uid, key);
    return open().then(function (db) { return req(db.transaction('reads').objectStore('reads').get(id)); }).then(function (row) {
      if (!row || P.expiredAt(row.at, Date.now())) return null;
      return keyOf(uid, false).then(function (k) {
        if (!k) return null;
        return unseal(k, uid, id, row.box).then(function (v) { return { body: v.body, range: v.range || null, at: row.at }; });
      });
    }).catch(function () { return null; });
  }
  // Solo las MAX_ENTRIES más recientes de cada usuario
  function trim(uid) {
    return open().then(function (db) {
      return req(db.transaction('reads').objectStore('reads').index('uid').getAll(uid)).then(function (rows) {
        if (rows.length <= P.MAX_ENTRIES) return;
        rows.sort(function (a, b) { return a.at - b.at; });
        var tx = db.transaction('reads', 'readwrite'), s = tx.objectStore('reads');
        rows.slice(0, rows.length - P.MAX_ENTRIES).forEach(function (r) { s.delete(r.id); });
        return done(tx);
      });
    });
  }

  /* ---------- Información y borrado ---------- */
  // { reads, newestAt, oldestAt, lastOnline } de un usuario (sin descifrar nada)
  function info(uid) {
    if (!available || !uid) return Promise.resolve({ reads: 0, newestAt: null, oldestAt: null, lastOnline: null });
    return open().then(function (db) {
      var tx = db.transaction(['reads', 'meta']);
      return Promise.all([req(tx.objectStore('reads').index('uid').getAll(uid)), req(tx.objectStore('meta').get(uid))]);
    }).then(function (r) {
      var now = Date.now(), rows = r[0].filter(function (x) { return !P.expiredAt(x.at, now); }), ats = rows.map(function (x) { return x.at; });
      return { reads: rows.length, newestAt: ats.length ? Math.max.apply(null, ats) : null, oldestAt: ats.length ? Math.min.apply(null, ats) : null, lastOnline: r[1] ? r[1].lastOnline : null };
    }).catch(function () { return { reads: 0, newestAt: null, oldestAt: null, lastOnline: null }; });
  }
  function touch(uid) {
    if (!available || !uid) return Promise.resolve();
    return open().then(function (db) { var tx = db.transaction('meta', 'readwrite'); tx.objectStore('meta').put({ uid: uid, lastOnline: Date.now() }); return done(tx); }).catch(function () {});
  }
  // Borra TODO lo de un usuario: lecturas, cola, datos y su clave. opts.keepQueue: conserva su cola (y por tanto su clave).
  function wipeUser(uid, opts) {
    if (!available || !uid) return Promise.resolve();
    var keepQueue = !!(opts && opts.keepQueue);
    delete keys[uid];
    return open().then(function (db) {
      return req(db.transaction('queue').objectStore('queue').index('uid').getAllKeys(uid)).then(function (qids) {
        var tx = db.transaction(['reads', 'meta', 'keys', 'queue'], 'readwrite');
        var reads = tx.objectStore('reads');
        reads.index('uid').openKeyCursor(IDBKeyRange.only(uid)).onsuccess = function (e) { var c = e.target.result; if (c) { reads.delete(c.primaryKey); c.continue(); } };
        tx.objectStore('meta').delete(uid);
        if (!keepQueue || !qids.length) { tx.objectStore('keys').delete(uid); qids.forEach(function (id) { tx.objectStore('queue').delete(id); }); }
        return done(tx);
      });
    }).catch(function () {});
  }
  function users() {
    if (!available) return Promise.resolve([]);
    return open().then(function (db) {
      var tx = db.transaction(['keys', 'meta']);
      return Promise.all([req(tx.objectStore('keys').getAllKeys()), req(tx.objectStore('meta').getAllKeys())]);
    }).then(function (r) { var s = {}; r[0].concat(r[1]).forEach(function (u) { s[u] = 1; }); return Object.keys(s); }).catch(function () { return []; });
  }
  // Al entrar con conexión como `uid`: fuera las LECTURAS de cualquier otro usuario de este navegador
  function wipeOthers(uid, opts) {
    return users().then(function (list) {
      return Promise.all(list.filter(function (u) { return u !== uid; }).map(function (u) { return wipeUser(u, opts); }));
    });
  }
  // Caducidad: usuarios sin usar la app con conexión en 30 días, y lecturas de más de 30 días
  function purge() {
    if (!available) return Promise.resolve();
    var now = Date.now();
    return open().then(function (db) {
      return req(db.transaction('meta').objectStore('meta').getAll()).then(function (metas) {
        var stale = metas.filter(function (m) { return P.expiredAt(m.lastOnline, now); }).map(function (m) { return m.uid; });
        return Promise.all(stale.map(function (u) { return wipeUser(u, { keepQueue: true }); })).then(function () {
          var tx = db.transaction('reads', 'readwrite'), s = tx.objectStore('reads');
          s.openCursor().onsuccess = function (e) { var c = e.target.result; if (c) { if (P.expiredAt(c.value.at, now)) c.delete(); c.continue(); } };
          return done(tx);
        });
      });
    }).catch(function () {});
  }

  /* ---------- Cola de movimientos pendientes (la llena la etapa 2) ----------
     Cada operación: { id (UUID), uid, state: 'pendiente' | 'enviando' | 'error' | 'conflicto' | 'sincronizado', box (cifrado) }.
     Cuántas quedan sin confirmar por el servidor (todo lo que no es 'sincronizado'). Sin uid: de todos los usuarios. */
  function queueCount(uid) {
    if (!available) return Promise.resolve(0);
    return open().then(function (db) {
      var s = db.transaction('queue').objectStore('queue');
      return req(uid ? s.index('uid').getAll(uid) : s.getAll());
    }).then(function (rows) { return rows.filter(function (r) { return r.state !== 'sincronizado'; }).length; }, function () { return 0; });
  }

  global.OfflineStore = {
    queueCount: queueCount,
    available: available, putRead: putRead, getRead: getRead, info: info, touch: touch,
    wipeUser: wipeUser, wipeOthers: wipeOthers, purge: purge, users: users,
    _open: open, _keyOf: keyOf, _seal: seal, _unseal: unseal, _done: done, _req: req   // para la cola (etapa 2)
  };
})(typeof window !== 'undefined' ? window : globalThis);
