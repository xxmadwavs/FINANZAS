/* Cuentas (F4.1): window.Accounts. Acceso a la tabla public.accounts (F3) a través de window.Supa.
   · No inventa saldos: el saldo y la fecha los escribe siempre el usuario.
   · user_id no se envía: la base de datos lo rellena con auth.uid() y la política RLS solo deja ver/tocar lo propio.
   · Duplicados: se evitan aquí (mismo banco) y, como garantía final, con el índice único (user_id, lower(bank), lower(name)).
   · Ninguna función lanza: todas devuelven { ok, … } con el mensaje en español. */
(function (global) {
  'use strict';

  var TABLE = 'accounts', VIEW = 'account_balances';

  var KIND_LABEL = { principal: 'Cuenta principal', ahorro: 'Cuenta de ahorro', remunerada: 'Cuenta remunerada' };

  // Las tres cuentas iniciales de la aplicación (kind debe cumplir el CHECK de la tabla: principal | ahorro | remunerada)
  var INITIAL = Object.freeze([
    Object.freeze({ key: 'santander',      bank: 'Santander',      name: 'Santander',      kind: 'principal',  role: 'Gastos, pagos e ingresos' }),
    Object.freeze({ key: 'revolut',        bank: 'Revolut',        name: 'Revolut',        kind: 'remunerada', role: 'Ahorro e intereses' }),
    Object.freeze({ key: 'trade-republic', bank: 'Trade Republic', name: 'Trade Republic', kind: 'remunerada', role: 'Ahorro e intereses' })
  ]);

  var MSG = {
    sinConfigurar: 'La conexión con Supabase no está configurada.',
    red:           'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    generico:      'No se ha podido completar la acción. Inténtalo de nuevo.',
    duplicada:     'Ya existe una cuenta con ese banco y nombre (puede estar archivada).',
    migracion:     'Falta una actualización de la base de datos (columna opening_date). Ejecuta el SQL «F4.1-fecha-saldo-inicial» en Supabase.',
    permiso:       'No tienes permiso para hacer esto. Vuelve a iniciar sesión.',
    sesion:        'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    noEncontrada:  'No se ha encontrado la cuenta.'
  };

  /* ---------- Utilidades ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function norm(s) { return String(s || '').trim().toLowerCase(); }

  /* Importe escrito a mano → número. Acepta 1.250,40 · 1250,40 · 1250.40 · -300. Máximo 2 decimales. */
  function parseAmount(raw) {
    var s = String(raw == null ? '' : raw).replace(/[\s €]/g, '');
    if (!s) return { error: 'empty' };
    if (/^-?\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^-?\d+(,\d{1,2})?$/.test(s)) s = s.replace(',', '.');
    else if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return { error: 'format' };
    var n = Number(s);
    if (!isFinite(n) || Math.abs(n) >= 1e12) return { error: 'range' };   // numeric(14,2)
    return { value: n === 0 ? 0 : n };
  }
  function parseDate(raw) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw || '').trim());
    if (!m) return { error: 'format' };
    var y = +m[1], mo = +m[2], d = +m[3], dt = new Date(y, mo - 1, d);
    if (y < 1900 || dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return { error: 'format' };
    var iso = y + '-' + pad(mo) + '-' + pad(d);
    if (iso > today()) return { error: 'future' };
    return { value: iso };
  }
  function validate(rawBalance, rawDate) {
    var a = parseAmount(rawBalance), d = parseDate(rawDate), errors = {};
    if (a.error === 'empty') errors.balance = 'Introduce el saldo inicial.';
    else if (a.error === 'format') errors.balance = 'Introduce un importe válido, por ejemplo 1.250,40.';
    else if (a.error === 'range') errors.balance = 'El importe es demasiado grande.';
    if (d.error === 'format') errors.date = 'Introduce una fecha válida.';
    else if (d.error === 'future') errors.date = 'La fecha no puede ser futura.';
    return { ok: !errors.balance && !errors.date, errors: errors, balance: a.value, date: d.value };
  }
  function toInput(n) { return (Math.round(Number(n) * 100) / 100).toFixed(2).replace('.', ','); }   // para rellenar un campo al editar

  /* ---------- Errores ---------- */
  function fail(err) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || '');
    var Supa = global.Supa, network = false, migration = false, message;
    try { network = !!(Supa && Supa.errorKind && Supa.errorKind(err) === 'conexion'); } catch (e) {}
    migration = code === 'PGRST204' || code === '42703' || /opening_date/i.test(m);
    if (code === 'SUPA_NO_CONFIG') message = MSG.sinConfigurar;
    else if (network) message = MSG.red;
    else if (code === '23505') message = MSG.duplicada;
    else if (migration) message = MSG.migracion;
    else if (code === '42501' || /row-level security/i.test(m)) message = MSG.permiso;
    else if (code === 'PGRST301' || /jwt/i.test(m)) message = MSG.sesion;
    else message = MSG.generico;
    return { ok: false, message: message, code: code, network: network, migration: migration, duplicate: code === '23505', error: err };
  }
  function run(fn) { return Promise.resolve().then(fn).catch(fail); }
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }

  /* ---------- Datos ---------- */
  // Todas las cuentas del usuario (RLS) con su saldo calculado por la vista account_balances (si no está disponible, el saldo inicial).
  function list() {
    return run(function () {
      var c = db();
      return Promise.all([
        c.from(TABLE).select('*').order('created_at', { ascending: true }),
        c.from(VIEW).select('account_id,balance')
      ]).then(function (r) {
        if (r[0].error) return fail(r[0].error);
        var bal = {};
        if (!r[1].error) (r[1].data || []).forEach(function (b) { if (b.balance != null) bal[b.account_id] = Number(b.balance); });
        return { ok: true, data: (r[0].data || []).map(function (a) {
          return { id: a.id, bank: a.bank, name: a.name, kind: a.kind, isArchived: !!a.is_archived,
                   openingBalance: Number(a.opening_balance), openingDate: a.opening_date || null,
                   balance: a.id in bal ? bal[a.id] : Number(a.opening_balance) };
        }) };
      });
    });
  }

  // Cuentas iniciales que aún no existen (se compara por banco, sin distinguir mayúsculas, incluidas las archivadas)
  function missing(accounts) {
    return INITIAL.filter(function (def) { return !(accounts || []).some(function (a) { return norm(a.bank) === norm(def.bank); }); });
  }

  function create(def, balance, date) {
    return run(function () {
      return db().from(TABLE)
        .insert({ bank: def.bank, name: def.name, kind: def.kind, opening_balance: balance, opening_date: date })
        .select('id').single()
        .then(function (r) { return r.error ? fail(r.error) : { ok: true, id: r.data.id }; });
    });
  }

  function update(id, balance, date) {
    return run(function () {
      return db().from(TABLE).update({ opening_balance: balance, opening_date: date }).eq('id', id).select('id')
        .then(function (r) {
          if (r.error) return fail(r.error);
          return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.noEncontrada };
        });
    });
  }

  global.Accounts = {
    initial: INITIAL, kinds: KIND_LABEL, messages: MSG,
    today: today, parseAmount: parseAmount, parseDate: parseDate, validate: validate, toInput: toInput,
    list: list, missing: missing, create: create, update: update
  };
})(window);
