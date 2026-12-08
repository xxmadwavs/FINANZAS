/* Movimientos sin enviar · cola de sincronización (window.SyncQueue). Etapa 2 del modo sin conexión.
   · Qué entra: SOLO ingresos y gastos NUEVOS que no se han podido enviar por falta de conexión (Movements.create los encola).
     Las transferencias, los cambios y los borrados necesitan conexión.
   · Dónde: IndexedDB «nud-offline», almacén 'queue' (offline-store.js). Los datos del movimiento van cifrados con la clave del usuario;
     en claro solo van el id, el usuario, el estado, fechas de control y el último error (textos de la app, sin importes).
   · Identificador: cada operación es el id (UUID) del movimiento en Supabase. Enviarla dos veces no crea dos filas:
     la clave primaria lo impide (23505) y entonces se COMPRUEBA que la fila existente es esta misma.
   · Estados: pendiente → enviando → sincronizado (solo cuando Supabase confirma) · error (rechazo del servidor) · conflicto (decide la usuaria).
     Un movimiento sin enviar NO está en Supabase: no cuenta en saldos, tarjetas, informes ni presupuestos hasta que se sincroniza.
   · Seguridad: solo se envían las operaciones del usuario de la sesión ACTUAL y válida (con token); las de otro usuario de este
     navegador no se tocan ni se muestran. user_id = auth.uid() y la RLS de Supabase siguen decidiendo.
   · Conflictos (antes de enviar se consulta Supabase): cuenta borrada o archivada, categoría borrada, archivada o de otro tipo, y posible
     duplicado (ya existe un movimiento con la misma cuenta, fecha, tipo e importe). Nada se cambia solo: la usuaria reintenta, envía igualmente
     (solo posible duplicado) o descarta. Un movimiento ya guardado en Supabase nunca se modifica ni se borra desde aquí. */
(function (global) {
  'use strict';

  /* ---------- Lógica pura (tests/cola.test.mjs) ---------- */
  var STATES = ['pendiente', 'enviando', 'sincronizado', 'error', 'conflicto'];
  var KEEP_SYNCED_MS = 7 * 86400000, MAX_SYNCED = 50;

  // Espera antes del siguiente reintento automático (fallos de red o de sesión): 5 s, 15 s, 45 s… hasta 15 min
  function backoff(attempts) { return Math.min(15 * 60000, 5000 * Math.pow(3, Math.max(0, (attempts || 1) - 1))); }

  /* Qué hacer con la respuesta de Supabase a un envío. r = { ok, code, network, message, error }
     → { state, retry (reintento automático), kind, message } · state 'verificar' = el id ya existe: hay que comprobarlo */
  function classify(r) {
    if (r && r.ok) return { state: 'sincronizado', retry: false, kind: 'ok', message: '' };
    var code = (r && r.code) || '', m = String((r && r.error && r.error.message) || (r && r.message) || '');
    if (r && r.network) return { state: 'pendiente', retry: true, kind: 'red', message: 'Sin conexión con Supabase. Se reintentará automáticamente.' };
    if (code === '23505') return { state: 'verificar', retry: false, kind: 'duplicado', message: '' };
    if (code === 'PGRST301' || code === 'PGRST303' || /jwt|token.*expired/i.test(m))
      return { state: 'pendiente', retry: true, kind: 'sesion', message: 'Hace falta una sesión válida. Se enviará cuando vuelvas a entrar con conexión.' };
    if (code === '23503') return { state: 'conflicto', retry: false, kind: 'cuenta-borrada', message: 'La cuenta o la categoría ya no existe en Supabase.' };
    if (code === '42501' || /row-level security/i.test(m))
      return { state: 'error', retry: false, kind: 'permiso', message: 'Supabase lo ha rechazado por permisos: no pertenece a la cuenta con la que has iniciado sesión.' };
    return { state: 'error', retry: false, kind: 'servidor', message: (r && r.message) || 'Supabase ha rechazado el movimiento.' };
  }

  // ¿La fila que ya existe en Supabase con ese id es exactamente esta operación? (tras un 23505)
  function sameMovement(row, p) {
    if (!row || !p) return false;
    return row.account_id === p.accountId && row.type === p.type && row.occurred_on === p.date && Math.round(Number(row.amount) * 100) === Math.round(Number(p.amount) * 100);
  }

  /* Conflictos detectados antes de enviar. fresh = { account (fila de accounts o null), category (fila o null o 'interes'), similar (filas de
     movements con misma cuenta, fecha, tipo e importe) } → null o { kind, message, canForce } */
  function conflictOf(p, fresh, force) {
    var a = fresh.account;
    if (!a) return { kind: 'cuenta-borrada', message: 'La cuenta de este movimiento ya no existe.', canForce: false };
    if (a.is_archived) return { kind: 'cuenta-archivada', message: 'La cuenta «' + (a.name || '') + '» está archivada. Reactívala en Cuentas y reintenta, o descarta el movimiento.', canForce: false };
    if (p.categoryId && fresh.category !== 'interes') {
      var c = fresh.category;
      if (!c) return { kind: 'categoria-borrada', message: 'La categoría de este movimiento ya no existe.', canForce: false };
      if (c.is_archived) return { kind: 'categoria-archivada', message: 'La categoría «' + (c.name || '') + '» está archivada. Reactívala en Categorías y reintenta, o descarta el movimiento.', canForce: false };
      if (c.kind && c.kind !== p.type) return { kind: 'categoria-tipo', message: 'La categoría «' + (c.name || '') + '» ya no es de ' + (p.type === 'gasto' ? 'gastos' : 'ingresos') + '.', canForce: false };
    }
    var dup = (fresh.similar || []).filter(function (x) { return x.id !== p.id; });
    if (dup.length && !force) return { kind: 'posible-duplicado', message: 'Ya hay en Supabase ' + (dup.length === 1 ? 'un movimiento' : dup.length + ' movimientos') +
      ' con la misma cuenta, fecha, tipo e importe (quizá lo registraste en otro dispositivo). Envíalo igualmente si es otro distinto, o descártalo.', canForce: true };
    return null;
  }

  // Al abrir: un envío que quedó a medias (pestaña cerrada) vuelve a pendiente; reenviarlo es seguro (mismo id).
  function recover(rec, now) {
    if (rec.state === 'enviando') return Object.assign({}, rec, { state: 'pendiente', nextAt: now });
    return rec;
  }
  function due(rec, now) { return rec.state === 'pendiente' && !(rec.nextAt > now); }
  function expiredSynced(recs, now) {
    var synced = recs.filter(function (r) { return r.state === 'sincronizado'; }).sort(function (a, b) { return (b.syncedAt || 0) - (a.syncedAt || 0); });
    return synced.filter(function (r, i) { return i >= MAX_SYNCED || now - (r.syncedAt || 0) > KEEP_SYNCED_MS; }).map(function (r) { return r.id; });
  }
  function counts(recs) {
    var c = { pendiente: 0, enviando: 0, error: 0, conflicto: 0, sincronizado: 0 };
    recs.forEach(function (r) { if (c[r.state] != null) c[r.state]++; });
    c.sinEnviar = c.pendiente + c.enviando + c.error + c.conflicto;
    return c;
  }

  var pure = { STATES: STATES, backoff: backoff, classify: classify, sameMovement: sameMovement, conflictOf: conflictOf, recover: recover, due: due, expiredSynced: expiredSynced, counts: counts };
  if (typeof module !== 'undefined' && module.exports) { module.exports = pure; return; }

  /* ---------- Navegador ---------- */
  var S = global.OfflineStore;
  var available = !!(S && S.available && S._open);
  var running = null, timer = null;

  function emit() { try { global.dispatchEvent(new CustomEvent('queuechange')); } catch (e) {} }
  function db() { return global.Supa && global.Supa.client; }
  function storedUid() { var u = global.Net && global.Net.storedUser(); return u ? u.id : null; }

  function all(uid) {
    return S._open().then(function (d) {
      var st = d.transaction('queue').objectStore('queue');
      return S._req(uid ? st.index('uid').getAll(uid) : st.getAll());
    });
  }
  function put(rec) {
    return S._open().then(function (d) { var tx = d.transaction('queue', 'readwrite'); tx.objectStore('queue').put(rec); return S._done(tx); });
  }
  function del(id) {
    return S._open().then(function (d) { var tx = d.transaction('queue', 'readwrite'); tx.objectStore('queue').delete(id); return S._done(tx); });
  }
  function payloadOf(rec) {
    return S._keyOf(rec.uid, false).then(function (k) {
      if (!k) throw new Error('Falta la clave de cifrado de este dispositivo');
      return S._unseal(k, rec.uid, 'queue\n' + rec.id, rec.box);
    });
  }
  // Actualiza una operación SOLO si sigue existiendo (si se descartó o se cerró sesión mientras se enviaba, no se resucita)
  function patch(rec, changes) {
    var n = Object.assign({}, rec, changes, { updatedAt: Date.now() });
    return S._open().then(function (d) {
      var tx = d.transaction('queue', 'readwrite'), st = tx.objectStore('queue');
      st.get(rec.id).onsuccess = function (e) { if (e.target.result) st.put(n); };
      return S._done(tx);
    }).then(function () { emit(); return n; });
  }

  /* Guarda un ingreso o un gasto sin enviar. values (de Movements.validate) con id UUID. El usuario es el de la sesión guardada. */
  function enqueue(values) {
    var uid = storedUid();
    if (!available || !uid || !values || !values.id || (values.type !== 'ingreso' && values.type !== 'gasto')) return Promise.resolve({ ok: false });
    var p = { id: values.id, type: values.type, accountId: values.accountId, amount: Number(values.amount), date: values.date,
      categoryId: values.categoryId || null, description: values.description || '', notes: values.notes || '' };
    // Nombres para mostrarlo sin conexión (los pasa el formulario), dentro del cifrado
    p.accountName = values.accountName || '';
    p.categoryName = p.categoryId === (global.Movements && global.Movements.INTEREST_OPTION) ? 'Intereses bancarios' : values.categoryName || '';
    var now = Date.now();
    return S._keyOf(uid, true).then(function (k) { return S._seal(k, uid, 'queue\n' + p.id, p); }).then(function (box) {
      return S._open().then(function (d) {
        return S._req(d.transaction('queue').objectStore('queue').get(p.id)).then(function (old) {
          if (old) return old;                                     // mismo id ya encolado: no se duplica
          var rec = { id: p.id, uid: uid, state: 'pendiente', createdAt: now, updatedAt: now, attempts: 0, nextAt: now, error: null, force: false, box: box };
          return put(rec).then(function () { return rec; });
        });
      });
    }).then(function () { emit(); schedule(3000); return { ok: true, id: p.id }; }, function () { return { ok: false }; });
  }

  /* Lista para mostrar (solo del usuario de la sesión guardada): [{ id, state, createdAt, syncedAt, attempts, error, canForce, p }] */
  function list() {
    var uid = storedUid();
    if (!available || !uid) return Promise.resolve([]);
    return all(uid).then(function (recs) {
      return Promise.all(recs.map(function (r) {
        return payloadOf(r).then(function (p) { return { id: r.id, state: r.state, createdAt: r.createdAt, syncedAt: r.syncedAt || null, attempts: r.attempts, error: r.error, p: p }; },
          function () { return { id: r.id, state: r.state, createdAt: r.createdAt, syncedAt: r.syncedAt || null, attempts: r.attempts, error: r.error || { kind: 'clave', message: 'No se puede leer en este dispositivo.' }, p: null }; });
      }));
    }).then(function (items) { return items.sort(function (a, b) { return b.createdAt - a.createdAt; }); }).catch(function () { return []; });
  }
  function count() { return available && storedUid() ? all(storedUid()).then(counts, function () { return counts([]); }) : Promise.resolve(counts([])); }

  /* ---------- Envío ---------- */
  // Datos frescos de Supabase para detectar conflictos (con conexión; si falla por red, se lanza el error)
  function freshFor(p) {
    var c = db();
    function one(q) { return q.then(function (r) { if (r.error) throw r.error; return (r.data || [])[0] || null; }); }
    var isInterest = p.categoryId === (global.Movements && global.Movements.INTEREST_OPTION);
    return Promise.all([
      one(c.from('accounts').select('id,name,is_archived').eq('id', p.accountId).limit(1)),
      p.categoryId && !isInterest ? one(c.from('categories').select('id,name,kind,is_archived').eq('id', p.categoryId).limit(1)) : Promise.resolve(isInterest ? 'interes' : null),
      c.from('movements').select('id,account_id,type,amount,occurred_on').eq('account_id', p.accountId).eq('occurred_on', p.date).eq('type', p.type).eq('amount', p.amount)
        .then(function (r) { if (r.error) throw r.error; return (r.data || []).filter(function (x) { return sameMovement(x, p); }); })
    ]).then(function (r) {
      // Si alguna lectura se respondió con la copia local (sin conexión con Supabase), no sirve para decidir: se trata como fallo de red
      if (global.Net && !global.Net.state().online) { var e = new TypeError('Failed to fetch'); throw e; }
      return { account: r[0], category: r[1], similar: r[2] };
    });
  }
  function verify(p) {
    return db().from('movements').select('id,account_id,type,amount,occurred_on').eq('id', p.id).limit(1).then(function (r) {
      if (r.error) throw r.error;
      return (r.data || [])[0] || null;
    });
  }
  function netError(e) { var f = global.Supa && global.Supa.errorKind; return !!(f && f(e) === 'conexion') || (e && e.name === 'TypeError'); }

  function sendOne(rec, uid) {
    var now = Date.now();
    return payloadOf(rec).then(function (p) {
      return patch(rec, { state: 'enviando' }).then(function (r1) {
        return freshFor(p).then(function (fresh) {
          var cf = conflictOf(p, fresh, rec.force);
          if (cf) return patch(r1, { state: 'conflicto', error: { kind: cf.kind, message: cf.message, canForce: cf.canForce, at: now } }).then(function () { return 'conflicto'; });
          return global.Movements.sendQueued(p, uid).then(function (res) {
            var c = classify(res);
            if (c.state === 'verificar') {
              return verify(p).then(function (row) {
                if (sameMovement(row, p)) return patch(r1, { state: 'sincronizado', syncedAt: Date.now(), error: null, note: 'ya estaba en Supabase' }).then(function () { return 'sincronizado'; });
                return patch(r1, { state: 'conflicto', error: { kind: 'id-en-uso', message: 'Supabase ya tiene otro movimiento con este identificador. No se ha enviado; descártalo y regístralo de nuevo.', canForce: false, at: now } })
                  .then(function () { return 'conflicto'; });
              });
            }
            if (c.state === 'sincronizado') return patch(r1, { state: 'sincronizado', syncedAt: Date.now(), error: null }).then(function () { return 'sincronizado'; });
            var n = (rec.attempts || 0) + 1;
            return patch(r1, { state: c.state, attempts: n, nextAt: c.retry ? Date.now() + backoff(n) : null, error: { kind: c.kind, message: c.message, code: res.code || '', at: now } })
              .then(function () { return c.state; });
          });
        }, function (e) {
          // Sin red al consultar: vuelve a pendiente; otro error de lectura: error visible
          var n = (rec.attempts || 0) + 1, net = netError(e);
          return patch(r1, { state: net ? 'pendiente' : 'error', attempts: n, nextAt: net ? Date.now() + backoff(n) : null,
            error: { kind: net ? 'red' : 'servidor', message: net ? 'Sin conexión con Supabase. Se reintentará automáticamente.' : 'No se ha podido comprobar en Supabase antes de enviar.', at: now } })
            .then(function () { return net ? 'pendiente' : 'error'; });
        });
      });
    }, function () {
      return patch(rec, { state: 'error', error: { kind: 'clave', message: 'No se puede leer este movimiento en este dispositivo (falta su clave de cifrado).', at: now } }).then(function () { return 'error'; });
    });
  }

  // Sesión REAL y válida (con token): sin ella no se envía nada. Devuelve el id del usuario o null.
  function sessionUid() {
    if (!global.Auth || !global.Auth.getSession) return Promise.resolve(null);
    return global.Auth.getSession().then(function (r) { return r.ok && r.session && !r.offline && r.user ? r.user.id : null; }, function () { return null; });
  }

  /* Envía todo lo pendiente del usuario de la sesión (una operación tras otra). Una sola ejecución a la vez en esta pestaña y,
     con Web Locks, entre pestañas. Devuelve { sent, left }. */
  function flush() {
    if (!available) return Promise.resolve({ sent: 0, left: 0 });
    if (running) return running;
    if (global.navigator && global.navigator.onLine === false) return Promise.resolve({ sent: 0, skipped: true, offline: true });   // sin red: ni se intenta
    var job = function () {
      return sessionUid().then(function (uid) {
        if (!uid || !global.Movements || !global.Movements.sendQueued || !db()) return { sent: 0, skipped: true };
        return all(uid).then(function (recs) {
          var now = Date.now(), sent = 0, todo = recs.map(function (r) { return recover(r, now); }).filter(function (r) { return due(r, now); });
          return todo.reduce(function (chain, rec) {
            return chain.then(function (stop) {
              if (stop) return true;
              return sendOne(rec, uid).then(function (st) { if (st === 'sincronizado') sent++; return st === 'pendiente'; });   // sin red: se para
            });
          }, Promise.resolve(false)).then(function () {
            if (sent) document.dispatchEvent(new CustomEvent('movementschange'));
            return { sent: sent };
          });
        });
      });
    };
    var p = global.navigator && global.navigator.locks && global.navigator.locks.request ? global.navigator.locks.request('nud-cola', job) : job();
    running = p.then(function (r) { return count().then(function (c) { r.left = c.sinEnviar; return r; }); })
      .catch(function () { return { sent: 0, left: null }; })
      .then(function (r) { running = null; emit(); schedule(); return r; });
    return running;
  }

  // Próximo intento automático: el reintento más cercano (o en `ms`)
  function schedule(ms) {
    clearTimeout(timer);
    if (!available) return;
    if (ms != null) { timer = setTimeout(flush, ms); return; }
    var uid = storedUid(); if (!uid) return;
    all(uid).then(function (recs) {
      var next = recs.filter(function (r) { return r.state === 'pendiente'; }).map(function (r) { return r.nextAt || 0; }).sort(function (a, b) { return a - b; })[0];
      if (next != null) timer = setTimeout(flush, Math.max(2000, next - Date.now()));
    }).catch(function () {});
  }

  /* ---------- Acciones de la usuaria ---------- */
  function retry(id, opts) {
    return all(storedUid()).then(function (recs) {
      var r = recs.filter(function (x) { return x.id === id; })[0];
      if (!r || r.state === 'sincronizado') return false;
      return patch(r, { state: 'pendiente', nextAt: 0, force: !!(opts && opts.force) || r.force, error: null }).then(function () { return flush(); }).then(function () { return true; });
    });
  }
  // Descarta una operación SIN ENVIAR (nunca toca Supabase). Las ya sincronizadas no se descartan: están en Supabase.
  function discard(id) {
    return all(storedUid()).then(function (recs) {
      var r = recs.filter(function (x) { return x.id === id; })[0];
      if (!r || r.state === 'sincronizado' || r.state === 'enviando') return false;
      return del(id).then(function () { emit(); return true; });
    });
  }
  // Limpieza: sincronizados de más de 7 días (o más de 50) y envíos a medias de una sesión anterior
  function tidy() {
    var uid = storedUid();
    if (!available || !uid) return Promise.resolve();
    return all(uid).then(function (recs) {
      var now = Date.now(), old = expiredSynced(recs, now);
      return Promise.all(old.map(del).concat(recs.filter(function (r) { return r.state === 'enviando'; }).map(function (r) { return put(recover(r, now)); })));
    }).then(emit).catch(function () {});
  }

  global.SyncQueue = { available: available, enqueue: enqueue, list: list, count: count, flush: flush, retry: retry, discard: discard, tidy: tidy, _pure: pure };

  // Cuándo se intenta enviar: al abrir, al volver la conexión, al volver a la pestaña y en los reintentos programados
  if (available) {
    tidy().then(function () { schedule(2500); });
    global.addEventListener('online', function () { schedule(1500); });
    global.addEventListener('netchange', function (e) { if (e.detail && e.detail.online) schedule(1500); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') schedule(1000); });
  }
})(typeof window !== 'undefined' ? window : globalThis);
