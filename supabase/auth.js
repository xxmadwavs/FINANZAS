/* Autenticación (F3.2): window.Auth. Usa Supabase Auth a través de window.Supa (supabase/client.js).
   · Las contraseñas no se guardan ni se registran aquí: se envían directamente a Supabase Auth.
   · La sesión la conserva supabase-js en el navegador (clave «finanzas.auth») y se renueva sola.
   · Ninguna función lanza: todas devuelven { ok, message, … } con el mensaje ya en español.
   No crea tablas ni toca datos financieros. */
(function (global) {
  'use strict';

  var Supa = global.Supa;
  var STORAGE_KEY = 'finanzas.auth';
  var MIN_PASSWORD = 8;
  var LOGIN = 'acceso.html', HOME = 'index.html#inicio';

  /* ---------- Mensajes ---------- */
  var MSG = {
    sinConfigurar: 'La conexión con Supabase no está configurada, así que no se puede iniciar sesión.',
    red:           'No se ha podido conectar. Comprueba tu conexión a internet e inténtalo de nuevo.',
    generico:      'Ha ocurrido un error inesperado. Inténtalo de nuevo.',
    limite:        'Demasiados intentos. Espera unos minutos antes de volver a intentarlo.',
    credenciales:  'El correo o la contraseña no son correctos.',
    noConfirmado:  'Tienes que confirmar tu correo antes de entrar. Revisa tu bandeja de entrada (y la carpeta de spam).',
    existe:        'Ya existe una cuenta con este correo. Inicia sesión o recupera tu contraseña.',
    debil:         'La contraseña es demasiado débil. Usa al menos ' + MIN_PASSWORD + ' caracteres, mezclando letras y números.',
    registroOff:   'El registro de nuevas cuentas no está disponible en este momento.',
    correoInvalido:'El correo electrónico no es válido.',
    misma:         'La nueva contraseña debe ser distinta de la anterior.',
    sesionCaducada:'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    enlaceCaducado:'El enlace ha caducado o ya se ha usado. Solicita uno nuevo.',
    envioLimite:   'Se han enviado demasiados correos. Espera unos minutos antes de pedir otro.',
    bloqueada:     'Esta cuenta no puede acceder en este momento.'
  };
  var BY_CODE = {
    invalid_credentials: MSG.credenciales,
    email_not_confirmed: MSG.noConfirmado,
    user_already_exists: MSG.existe,
    email_exists: MSG.existe,
    weak_password: MSG.debil,
    signup_disabled: MSG.registroOff,
    email_provider_disabled: MSG.registroOff,
    email_address_invalid: MSG.correoInvalido,
    validation_failed: MSG.correoInvalido,
    same_password: MSG.misma,
    session_expired: MSG.sesionCaducada,
    session_not_found: MSG.sesionCaducada,
    refresh_token_not_found: MSG.sesionCaducada,
    refresh_token_already_used: MSG.sesionCaducada,
    otp_expired: MSG.enlaceCaducado,
    flow_state_expired: MSG.enlaceCaducado,
    flow_state_not_found: MSG.enlaceCaducado,
    over_request_rate_limit: MSG.limite,
    over_email_send_rate_limit: MSG.envioLimite,
    user_banned: MSG.bloqueada,
    user_not_found: MSG.credenciales
  };

  function friendly(err) {
    if (!err) return '';
    var code = err.code || '', m = String(err.message || err);
    if (code === 'SUPA_NO_CONFIG') return MSG.sinConfigurar;
    if (err.name === 'AuthRetryableFetchError' || err instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(m) ||
        (global.navigator && global.navigator.onLine === false)) return MSG.red;
    if (BY_CODE[code]) return BY_CODE[code];
    if (err.name === 'AuthWeakPasswordError') return MSG.debil;
    if (err.status === 429) return MSG.limite;
    // Proyectos o versiones sin código de error: se reconoce por el texto
    if (/invalid login credentials/i.test(m)) return MSG.credenciales;
    if (/email not confirmed/i.test(m)) return MSG.noConfirmado;
    if (/already (been )?registered|already exists/i.test(m)) return MSG.existe;
    if (/password.*(at least|should|weak)/i.test(m)) return MSG.debil;
    if (/rate limit|too many/i.test(m)) return MSG.limite;
    if (/different from the old|same as the old/i.test(m)) return MSG.misma;
    if (/expired|invalid.*(token|link)/i.test(m)) return MSG.enlaceCaducado;
    return MSG.generico;
  }
  function isNetwork(err) { return friendly(err) === MSG.red; }

  /* ---------- Validación (solo formato; la comprobación real es de Supabase) ---------- */
  function checkEmail(v) {
    v = String(v || '').trim();
    if (!v) return 'Introduce tu correo electrónico.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'Introduce un correo electrónico válido.';
    return '';
  }
  function checkPassword(v) {
    if (!v) return 'Introduce tu contraseña.';
    if (v.length < MIN_PASSWORD) return 'La contraseña debe tener al menos ' + MIN_PASSWORD + ' caracteres.';
    return '';
  }

  /* ---------- Utilidades ---------- */
  function auth() {
    if (!Supa || !Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return Supa.client.auth;
  }
  function absolute(path) { try { return new URL(path, global.location.href).href; } catch (e) { return path; } }
  function fail(err) { return { ok: false, message: friendly(err), network: isNetwork(err), error: err }; }
  function run(fn) { return Promise.resolve().then(fn).catch(function (e) { return fail(e); }); }

  // Lo que Supabase deja en la dirección al volver de un correo (enlace de recuperación o de confirmación).
  // Se lee de forma síncrona al cargar, antes de que supabase-js lo procese y lo retire.
  function readLink() {
    var p = new URLSearchParams((global.location.hash || '').replace(/^#/, '')), q = new URLSearchParams(global.location.search || '');
    var err = p.get('error_code') || p.get('error') || q.get('error_code') || q.get('error');
    return { type: p.get('type') || null, hasToken: !!p.get('access_token'), error: err || null };
  }
  var link = readLink();

  /* ---------- Sesión ---------- */
  function getSession() {
    return run(function () {
      return auth().getSession().then(function (r) {
        if (r.error) return offlineSession(r.error) || fail(r.error);
        return { ok: true, session: r.data.session || null, user: r.data.session ? r.data.session.user : null };
      });
    });
  }
  /* Sin red y con la sesión caducada no se puede renovar el token. Si este navegador tiene guardada la sesión de un usuario
     (y el módulo sin conexión está cargado), se sigue como ese usuario en MODO SIN CONEXIÓN: session = null (no hay token válido),
     así que Supabase no aceptará nada hasta que vuelva la red y se renueve; solo se pueden leer sus copias locales. */
  function offlineSession(err) {
    if (!isNetwork(err) || !global.Net || !global.OfflineStore || !global.OfflineStore.available) return null;
    var u = global.Net.storedUser();
    return u ? { ok: true, offline: true, session: null, user: { id: u.id, email: u.email } } : null;
  }
  function OS() { return global.OfflineStore && global.OfflineStore.available ? global.OfflineStore : null; }

  /* Guardia de las páginas privadas: { ok:true, session } o { ok:false, to:'dirección' }. */
  function guard() {
    if (!Supa || !Supa.configured) return Promise.resolve({ ok: false, to: LOGIN, reason: 'sin-configurar' });
    return getSession().then(function (r) {
      var os = OS();
      if (r.ok && r.session && os && global.navigator && global.navigator.onLine === false) {
        // Token aún válido pero sin red: igual que el modo sin conexión (solo si hay datos guardados de ese usuario)
        return os.info(r.user.id).then(function (i) {
          return i.reads ? { ok: true, offline: true, session: r.session, user: r.user } : { ok: false, to: 'error.html?tipo=conexion', reason: 'red' };
        });
      }
      if (r.ok && r.session) {
        // Con conexión: fuera las copias locales de otros usuarios de este navegador y las caducadas
        if (os) os.wipeOthers(r.user.id, { keepQueue: true }).then(function () { return os.purge(); }).then(function () { return os.touch(r.user.id); });
        return { ok: true, session: r.session, user: r.user };
      }
      if (r.ok && r.offline) {
        // Sin conexión: solo si hay datos guardados de ese usuario; si no, la pantalla de «sin conexión» de siempre
        return OS().info(r.user.id).then(function (i) {
          return i.reads ? { ok: true, offline: true, session: null, user: r.user } : { ok: false, to: 'error.html?tipo=conexion', reason: 'red' };
        });
      }
      if (!r.ok && r.network) return { ok: false, to: 'error.html?tipo=conexion', reason: 'red' };
      return { ok: false, to: LOGIN, reason: 'sin-sesion' };
    });
  }

  function onChange(cb) {
    try {
      var r = auth().onAuthStateChange(function (event, session) { cb(event, session); });
      return r && r.data && r.data.subscription ? function () { r.data.subscription.unsubscribe(); } : function () {};
    } catch (e) { return function () {}; }
  }

  /* ---------- Acciones ---------- */
  function signUp(email, password) {
    var m = checkEmail(email) || checkPassword(password);
    if (m) return Promise.resolve({ ok: false, message: m });
    return run(function () {
      return auth().signUp({ email: String(email).trim(), password: password, options: { emailRedirectTo: absolute(LOGIN) } }).then(function (r) {
        if (r.error) return fail(r.error);
        var d = r.data || {};
        // Con la confirmación por correo activada, un correo ya registrado devuelve un usuario sin identidades
        if (d.user && Array.isArray(d.user.identities) && d.user.identities.length === 0) return { ok: false, message: MSG.existe };
        return { ok: true, status: d.session ? 'signed-in' : 'confirm' };
      });
    });
  }

  function signIn(email, password) {
    var m = checkEmail(email) || (password ? '' : 'Introduce tu contraseña.');
    if (m) return Promise.resolve({ ok: false, message: m });
    return run(function () {
      return auth().signInWithPassword({ email: String(email).trim(), password: password }).then(function (r) {
        return r.error ? fail(r.error) : { ok: true };
      });
    });
  }

  function clearLocal() {
    try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(STORAGE_KEY + '-code-verifier'); } catch (e) {}
    try {
      for (var i = sessionStorage.length - 1; i >= 0; i--) { var k = sessionStorage.key(i); if (k && k.indexOf('finanzas.') === 0) sessionStorage.removeItem(k); }
    } catch (e) {}
  }
  // Cierra la sesión de este dispositivo. Aunque no haya red, la sesión local se borra siempre.
  function signOut() {
    var u = global.Net ? global.Net.storedUser() : null, os = OS();
    global.__nudSigningOut = true;   // index.html no redirige al recibir SIGNED_OUT: primero se termina de borrar lo local
    // Las copias locales de ese usuario se borran SIEMPRE al cerrar sesión (con su clave de cifrado)
    function wipe(x) { return os && u ? os.wipeUser(u.id).then(function () { return x; }) : x; }
    return Promise.resolve().then(function () { return auth().signOut({ scope: 'local' }); })
      .then(function (r) { clearLocal(); return wipe(r && r.error && !isNetwork(r.error) ? { ok: true, warning: friendly(r.error) } : { ok: true }); },
            function () { clearLocal(); return wipe({ ok: true }); });
  }

  function resetPassword(email) {
    var m = checkEmail(email);
    if (m) return Promise.resolve({ ok: false, message: m });
    return run(function () {
      return auth().resetPasswordForEmail(String(email).trim(), { redirectTo: absolute(LOGIN + '?modo=nueva') }).then(function (r) {
        return r.error ? fail(r.error) : { ok: true };
      });
    });
  }

  function updatePassword(password) {
    var m = checkPassword(password);
    if (m) return Promise.resolve({ ok: false, message: m });
    return run(function () {
      return auth().getSession().then(function (s) {
        if (!s.data || !s.data.session) return { ok: false, message: MSG.enlaceCaducado, expired: true };
        return auth().updateUser({ password: password }).then(function (r) { return r.error ? fail(r.error) : { ok: true }; });
      });
    });
  }

  global.Auth = {
    available: !!(Supa && Supa.configured),
    minPassword: MIN_PASSWORD,
    messages: MSG,
    link: link,                     // { type, hasToken, error } de la dirección con la que se abrió la página
    pages: { login: LOGIN, home: HOME },
    friendly: friendly,
    checkEmail: checkEmail,
    checkPassword: checkPassword,
    getSession: getSession,
    guard: guard,
    onChange: onChange,
    signUp: signUp,
    signIn: signIn,
    signOut: signOut,
    resetPassword: resetPassword,
    updatePassword: updatePassword
  };
})(window);
