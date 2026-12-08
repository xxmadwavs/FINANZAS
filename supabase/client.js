/* Conexión con Supabase (F3.1). Un único punto de acceso para todas las secciones: window.Supa.
   Solo usa la URL y la clave PÚBLICA de config.js. Rechaza claves secretas / service_role.
   No crea tablas ni contiene lógica financiera. */
(function (global) {
  'use strict';

  var cfg = global.FINANZAS_CONFIG || {};
  var url = String(cfg.url || '').trim().replace(/\/+$/, '');
  var key = String(cfg.key || '').trim();

  var MSG = {
    ok:               'Conectado.',
    'sin-configurar': 'Faltan SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY. La conexión no está configurada.',
    url:              'La URL de Supabase no es válida.',
    'clave-secreta':  'Se ha detectado una clave secreta. Usa solo la clave pública (publishable o anon).',
    clave:            'Supabase ha rechazado la clave. Comprueba que sea la clave pública de este proyecto.',
    red:              'No se ha podido conectar con Supabase. Revisa la URL y tu conexión.',
    tiempo:           'Supabase no ha respondido a tiempo.',
    servidor:         'Supabase ha respondido con un error.'
  };

  /* ---------- Validación de la configuración ---------- */
  function jwtRole(k) {
    try {
      var p = k.split('.')[1]; if (!p) return null;
      return JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))).role || null;
    } catch (e) { return null; }
  }
  function keyKind(k) {
    if (/^sb_secret_/.test(k)) return 'secreta';
    if (/^sb_publishable_/.test(k)) return 'publica';
    var r = jwtRole(k);
    return r === 'service_role' ? 'secreta' : r === 'anon' ? 'publica' : 'desconocida';
  }
  function validUrl(u) {
    try {
      var x = new URL(u), local = x.hostname === 'localhost' || x.hostname === '127.0.0.1';
      return x.protocol === 'https:' || (local && x.protocol === 'http:');
    } catch (e) { return false; }
  }

  var problem = null;
  if (!url && !key) problem = 'sin-configurar';
  else if (!url || !validUrl(url)) problem = 'url';
  else if (keyKind(key) === 'secreta') problem = 'clave-secreta';
  else if (keyKind(key) !== 'publica') problem = 'clave';

  // Una clave secreta no se conserva en memoria
  if (problem === 'clave-secreta') key = '';

  /* ---------- Cliente ---------- */
  var client = null;
  if (!problem) {
    if (global.supabase && typeof global.supabase.createClient === 'function') {
      // Sin conexión (conexion.js): lecturas propias guardadas cifradas en este dispositivo; si no está cargado, la red de siempre
      var opts = { auth: { storageKey: 'finanzas.auth', detectSessionInUrl: false } };
      if (global.Net && global.Net.fetchFor) opts.global = { fetch: global.Net.fetchFor(url) };
      client = global.supabase.createClient(url, key, opts);
      // Sin red y con el token caducado: no esperar a los reintentos de renovación (ver Net.skipRefresh). Sin sesión válida,
      // Supabase no aceptará nada; las lecturas se responden con las copias locales del usuario guardado.
      if (global.Net && global.Net.skipRefresh) {
        var getSession = client.auth.getSession.bind(client.auth);
        client.auth.getSession = function () {
          if (global.Net.skipRefresh()) { var e = new TypeError('Failed to fetch'); return Promise.resolve({ data: { session: null }, error: e }); }
          return getSession();
        };
      }
    } else {
      problem = 'red';   // la librería no se ha cargado
    }
  }

  function host() { try { return new URL(url).host; } catch (e) { return ''; } }
  function status() { return { configured: !problem, problem: problem, host: problem === 'sin-configurar' ? '' : host() }; }

  function db() {
    if (!client) { var e = new Error(MSG[problem] || MSG.red); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return client;
  }

  /* ---------- Comprobación de la conexión (no necesita tablas) ----------
     1) /auth/v1/health con la clave pública: confirma que la URL es un proyecto accesible y que la clave se acepta.
     2) auth.getSession(): confirma que el cliente funciona (lectura local). */
  function result(ok, reason, extra) {
    var r = { ok: ok, reason: reason, message: MSG[reason] || MSG.red };
    if (extra) for (var k in extra) r[k] = extra[k];
    return r;
  }
  function check() {
    if (problem) return Promise.resolve(result(false, problem));
    var t0 = Date.now(), ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
    return fetch(url + '/auth/v1/health', { headers: { apikey: key }, signal: ctl ? ctl.signal : undefined, cache: 'no-store' })
      .then(function (r) {
        if (r.status === 401 || r.status === 403) return result(false, 'clave', { status: r.status });
        if (!r.ok) return result(false, 'servidor', { status: r.status, message: MSG.servidor + ' (código ' + r.status + ').' });
        return client.auth.getSession().then(function () {
          return result(true, 'ok', { ms: Date.now() - t0, message: 'Conectado a ' + host() + '.' });
        });
      })
      .catch(function (e) { return result(false, e && e.name === 'AbortError' ? 'tiempo' : 'red'); })
      .then(function (r) { clearTimeout(timer); return r; });
  }

  /* ---------- Para las secciones ---------- */
  // Tipo de estado general (F2.5) que corresponde a un error de Supabase: 'conexion' o 'carga'
  function errorKind(err) {
    if (!err) return null;
    var m = String(err.message || err);
    if (err.code === 'SUPA_NO_CONFIG') return 'carga';
    if (err instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(m) || global.navigator.onLine === false) return 'conexion';
    return 'carga';
  }

  /* Supa.load(sección, (db) => db.from('tabla').select(), { onData, label, variant })
     Muestra «Cargando…» en la sección, ejecuta la consulta y:
       · éxito  → llama a onData(datos); la sección decide si pinta datos o App.ui.clear / estado vacío.
       · error  → muestra el estado de error de F2.5 con «Reintentar», que vuelve a lanzar la consulta.
     Devuelve una promesa con { data, error } y nunca lanza. */
  function load(section, fn, opts) {
    opts = opts || {};
    var UI = global.UI;
    function run() {
      if (UI && !opts.silent) UI.show(section, 'loading', { label: opts.label, variant: opts.variant });
      return Promise.resolve().then(function () { return fn(db()); }).then(function (res) {
        if (res && typeof res === 'object' && 'error' in res && 'data' in res) { if (res.error) throw res.error; return res.data; }
        return res;
      }).then(function (data) {
        if (typeof opts.onData === 'function') opts.onData(data);
        return { data: data, error: null };
      }).catch(function (err) {
        if (UI) UI.show(section, 'error', { error: errorKind(err), onAction: function (a) { if (a === 'retry') run(); } });
        return { data: null, error: err };
      });
    }
    return run();
  }

  global.Supa = {
    configured: !problem,
    problem: problem,
    client: client,                                   // cliente supabase-js (null si no está configurado)
    from: function (table) { return db().from(table); },
    status: status,
    check: check,
    load: load,
    errorKind: errorKind,
    messages: MSG
  };
})(window);
