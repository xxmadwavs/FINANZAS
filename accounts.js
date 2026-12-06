/* Cuentas (F4.1 + F4.2): window.Accounts. Acceso a public.accounts, account_balances y account_rates a través de window.Supa.
   · No inventa nada: ni saldos ni tipos de interés. Todo lo escribe el usuario; si falta, se muestra «sin indicar».
   · user_id no se envía: la base de datos lo rellena con auth.uid() y la política RLS solo deja ver/tocar lo propio.
   · Duplicados: se evitan aquí (mismo banco) y, como garantía final, con el índice único (user_id, lower(bank), lower(name)).
   · Tipos de interés (F4.2): histórico SOLO de inserción. Un cambio es una línea nueva con su fecha de vigencia;
     nunca se edita ni se borra una línea anterior, así los intereses ya registrados no cambian con el tiempo.
   · Ninguna función lanza: todas devuelven { ok, … } con el mensaje en español. */
(function (global) {
  'use strict';

  var TABLE = 'accounts', VIEW = 'account_balances', RATES = 'account_rates';

  var KIND_LABEL = { principal: 'Cuenta principal', ahorro: 'Cuenta de ahorro', remunerada: 'Cuenta remunerada' };
  var PAYOUT_LABEL = { diaria: 'Diaria', mensual: 'Mensual', trimestral: 'Trimestral', semestral: 'Semestral', anual: 'Anual' };
  var RATE_STATE = { vigente: 'Vigente', programado: 'Programado', anterior: 'Anterior', corregido: 'Corregido' };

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
    migracionF42:  'Falta una actualización de la base de datos. Ejecuta el SQL «F4.2-informacion-cuentas» en Supabase.',
    permiso:       'No tienes permiso para hacer esto. Vuelve a iniciar sesión.',
    permisoTasa:   'No se ha podido registrar el tipo. Comprueba que la cuenta sea remunerada y que tu sesión siga activa.',
    sesion:        'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    noEncontrada:  'No se ha encontrado la cuenta.',
    pendientes:    'No se puede archivar la cuenta mientras tenga operaciones pendientes. Confírmalas o cancélalas primero.',
    conMovimientos:'La cuenta tiene movimientos históricos y no se puede eliminar. Archívala para conservar su historial.',
    asociados:     'La cuenta tiene datos asociados y no se puede eliminar. Archívala en su lugar.',
    saldoBloqueado:'La cuenta ya tiene movimientos: su saldo inicial y su fecha no se pueden cambiar.'
  };

  /* ---------- Utilidades ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function norm(s) { return String(s || '').trim().toLowerCase(); }

  /* Importe escrito a mano → número. Acepta 1.250,40 · 1250,40 · 1250.40 · -300. Máximo 2 decimales. */
  function parseAmount(raw) {
    var s = String(raw == null ? '' : raw).replace(/[\s €]/g, '');
    if (!s) return { error: 'empty' };
    if (/^-?\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^-?\d+(,\d{1,2})?$/.test(s)) s = s.replace(',', '.');
    else if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return { error: 'format' };
    var n = Number(s);
    if (!isFinite(n) || Math.abs(n) >= 1e12) return { error: 'range' };   // numeric(14,2)
    return { value: n === 0 ? 0 : n };
  }
  // Fecha AAAA-MM-DD válida. Con allowFuture, también fechas futuras (inicio de remuneración, vigencia programada).
  function parseDate(raw, allowFuture) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw || '').trim());
    if (!m) return { error: 'format' };
    var y = +m[1], mo = +m[2], d = +m[3], dt = new Date(y, mo - 1, d);
    if (y < 1900 || y > 2200 || dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return { error: 'format' };
    var iso = y + '-' + pad(mo) + '-' + pad(d);
    if (!allowFuture && iso > today()) return { error: 'future' };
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
  function rateToInput(n) { return n == null ? '' : String(Number(n)).replace('.', ','); }

  /* ---------- Validación de la ficha de cuenta (F4.2) ---------- */
  // i: { name, bank, kind, balance, date, status ('activa'|'archivada'), interestStart, interestPayout, conditions }
  function validateAccount(i) {
    var errors = {}, v = {}, name = String(i.name || '').trim(), bank = String(i.bank || '').trim();
    if (!name) errors.name = 'Introduce el nombre de la cuenta.';
    else if (name.length > 60) errors.name = 'El nombre es demasiado largo (máximo 60 caracteres).';
    if (!bank) errors.bank = 'Introduce la entidad bancaria.';
    else if (bank.length > 60) errors.bank = 'El nombre de la entidad es demasiado largo (máximo 60 caracteres).';
    if (!KIND_LABEL[i.kind]) errors.kind = 'Elige el tipo de cuenta.';

    var b = validate(i.balance, i.date);
    if (b.errors.balance) errors.balance = b.errors.balance;
    if (b.errors.date) errors.date = b.errors.date;

    v.name = name; v.bank = bank; v.kind = i.kind; v.balance = b.balance; v.date = b.date;
    v.isArchived = i.status === 'archivada';

    if (i.kind === 'remunerada') {
      var raw = String(i.interestStart || '').trim();
      if (raw) { var d = parseDate(raw, true); if (d.error) errors.interestStart = 'Introduce una fecha válida.'; else v.interestStart = d.value; }
      else v.interestStart = null;

      var p = String(i.interestPayout || '').trim();
      if (p && !PAYOUT_LABEL[p]) errors.interestPayout = 'Elige una periodicidad de la lista.'; else v.interestPayout = p || null;

      var c = String(i.conditions || '').trim();
      if (c.length > 2000) errors.conditions = 'Máximo 2.000 caracteres.'; else v.conditions = c || null;
    }
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  /* ---------- Tipos de interés ---------- */
  // «2,5» · «2.50» · «2,5 %» → 2.5. Vacío = no se indica. Hasta 4 decimales, de 0 a 100.
  function parseRate(raw) {
    var s = String(raw == null ? '' : raw).replace(/[\s%]/g, '');
    if (!s) return { empty: true };
    if (!/^\d{1,3}([.,]\d{1,4})?$/.test(s)) return { error: 'format' };
    var n = Number(s.replace(',', '.'));
    if (!isFinite(n) || n > 100) return { error: 'range' };
    return { value: n };
  }
  // i: { tin, tae, validFrom, note }. Devuelve además `lowTae` si el TAE es menor que el TIN (suele indicar campos cambiados).
  function validateRate(i) {
    var errors = {}, v = {}, tin = parseRate(i.tin), tae = parseRate(i.tae), d = parseDate(i.validFrom, true), note = String(i.note || '').trim();
    if (tin.error) errors.tin = tin.error === 'range' ? 'El TIN debe estar entre 0 y 100.' : 'Introduce un porcentaje válido, por ejemplo 2,50.';
    if (tae.error) errors.tae = tae.error === 'range' ? 'El TAE debe estar entre 0 y 100.' : 'Introduce un porcentaje válido, por ejemplo 2,50.';
    if (!errors.tin && !errors.tae && tin.empty && tae.empty) errors.tin = 'Indica al menos el TIN o el TAE.';
    if (d.error) errors.validFrom = 'Introduce una fecha de vigencia válida.';
    if (note.length > 500) errors.note = 'Máximo 500 caracteres.';
    v.tin = tin.empty || tin.error ? null : tin.value;
    v.tae = tae.empty || tae.error ? null : tae.value;
    v.validFrom = d.value; v.note = note || null;
    return { ok: !Object.keys(errors).length, errors: errors, values: v, lowTae: v.tin != null && v.tae != null && v.tae < v.tin };
  }

  /* Estado de cada línea del histórico (rows ya ordenadas o no; solo se leen):
       corregido  → otra línea registrada después tiene la misma fecha de vigencia y es la que vale
       programado → la vigencia empieza en el futuro
       vigente    → la última vigencia ya iniciada
       anterior   → sustituida por otra posterior
     Devuelve { rows (con .state), current (línea vigente o null) }. */
  function rateStates(rows, todayIso) {
    var best = {}, current = null, out = [];
    rows.forEach(function (r) { var b = best[r.validFrom]; if (!b || r.createdAt > b.createdAt) best[r.validFrom] = r; });
    Object.keys(best).forEach(function (d) { if (d <= todayIso && (!current || d > current.validFrom)) current = best[d]; });
    rows.forEach(function (r) {
      var s = best[r.validFrom] !== r ? 'corregido' : r.validFrom > todayIso ? 'programado' : r === current ? 'vigente' : 'anterior';
      out.push({ id: r.id, tin: r.tin, tae: r.tae, validFrom: r.validFrom, note: r.note, createdAt: r.createdAt, state: s });
    });
    out.sort(function (a, b) { return a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : a.createdAt < b.createdAt ? 1 : -1; });
    return { rows: out, current: current ? out.filter(function (r) { return r.id === current.id; })[0] : null };
  }

  /* ---------- Errores ---------- */
  function fail(err, ctx) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || '');
    var Supa = global.Supa, network = false, migration = false, migrationF42 = false, message;
    try { network = !!(Supa && Supa.errorKind && Supa.errorKind(err) === 'conexion'); } catch (e) {}
    migration = /opening_date/i.test(m);
    // Falta el SQL de F4.2: columna nueva inexistente o tabla account_rates inexistente (NO un error de permisos sobre ella)
    migrationF42 = ((code === 'PGRST204' || code === '42703') && /interest_start|interest_payout|conditions/i.test(m)) ||
                   code === 'PGRST205' || code === '42P01';
    if (code === 'SUPA_NO_CONFIG') message = MSG.sinConfigurar;
    else if (network) message = MSG.red;
    else if (/ACCOUNT_PENDING/.test(m)) message = MSG.pendientes;                 // triggers de F4.5-gestion-cuentas.sql
    else if (/ACCOUNT_OPENING_LOCKED/.test(m)) message = MSG.saldoBloqueado;
    else if (/ACCOUNT_HAS_MOVEMENTS/.test(m)) message = MSG.conMovimientos;
    else if (code === '23505') message = MSG.duplicada;
    else if (migrationF42) message = MSG.migracionF42;
    else if (migration || code === 'PGRST204' || code === '42703') { migration = true; message = MSG.migracion; }
    else if (code === '42501' || /row-level security/i.test(m)) message = ctx === 'rate' ? MSG.permisoTasa : MSG.permiso;
    else if (code === 'PGRST301' || /jwt/i.test(m)) message = MSG.sesion;
    else message = MSG.generico;
    return { ok: false, message: message, code: code, network: network, migration: migration || migrationF42, duplicate: code === '23505', error: err };
  }
  function run(fn, ctx) { return Promise.resolve().then(fn).catch(function (e) { return fail(e, ctx); }); }
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }

  /* ---------- Datos ---------- */
  /* Todas las cuentas del usuario (RLS) con su saldo calculado por la vista account_balances (si no está disponible, el saldo inicial)
     y, en las remuneradas, su histórico de tipos. `meta.pending` es true si falta ejecutar el SQL de F4.2. */
  function list() {
    return run(function () {
      var c = db(), t = today();
      return Promise.all([
        c.from(TABLE).select('*').order('created_at', { ascending: true }),
        c.from(VIEW).select('account_id,balance'),
        c.from(RATES).select('id,account_id,tin,tae,valid_from,note,created_at').order('valid_from', { ascending: false }).order('created_at', { ascending: false })
      ]).then(function (r) {
        if (r[0].error) return fail(r[0].error);
        var bal = {}, byAcc = {}, rows = r[0].data || [];
        if (!r[1].error) (r[1].data || []).forEach(function (b) { if (b.balance != null) bal[b.account_id] = Number(b.balance); });
        var ratesOk = !r[2].error;
        if (ratesOk) (r[2].data || []).forEach(function (x) {
          (byAcc[x.account_id] = byAcc[x.account_id] || []).push({ id: x.id, tin: x.tin == null ? null : Number(x.tin), tae: x.tae == null ? null : Number(x.tae), validFrom: x.valid_from, note: x.note || null, createdAt: x.created_at });
        });
        var columnsOk = !rows.length || 'interest_payout' in rows[0];
        return { ok: true, meta: { pending: !ratesOk || !columnsOk, ratesOk: ratesOk }, data: rows.map(function (a) {
          var st = rateStates(byAcc[a.id] || [], t);
          return { id: a.id, bank: a.bank, name: a.name, kind: a.kind, isArchived: !!a.is_archived,
                   openingBalance: Number(a.opening_balance), openingDate: a.opening_date || null,
                   balance: a.id in bal ? bal[a.id] : Number(a.opening_balance),
                   createdAt: a.created_at || null,
                   interestStart: a.interest_start || null, interestPayout: a.interest_payout || null, conditions: a.conditions || null,
                   rates: st.rows, currentRate: st.current };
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

  // Compatibilidad F4.1: solo saldo y fecha.
  function update(id, balance, date) {
    return run(function () {
      return db().from(TABLE).update({ opening_balance: balance, opening_date: date }).eq('id', id).select('id')
        .then(function (r) {
          if (r.error) return fail(r.error);
          return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.noEncontrada };
        });
    });
  }

  /* Guarda la ficha completa (values viene de validateAccount). Solo toca la fila de la cuenta:
     no escribe en movimientos ni en el histórico de tipos. Si la cuenta no es remunerada no se envían los campos de remuneración,
     así lo guardado antes no se pierde al cambiar de tipo. */
  function save(id, v) {
    return run(function () {
      var row = { name: v.name, bank: v.bank, kind: v.kind, opening_balance: v.balance, opening_date: v.date, is_archived: v.isArchived };
      if (v.kind === 'remunerada') { row.interest_start = v.interestStart; row.interest_payout = v.interestPayout; row.conditions = v.conditions; }
      return db().from(TABLE).update(row).eq('id', id).select('id')
        .then(function (r) {
          if (r.error) return fail(r.error);
          return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.noEncontrada };
        });
    });
  }

  /* Registra un tipo nuevo con su fecha de vigencia (values viene de validateRate). Siempre INSERT:
     las líneas anteriores no se modifican ni se borran. */
  function addRate(accountId, v) {
    return run(function () {
      return db().from(RATES)
        .insert({ account_id: accountId, tin: v.tin, tae: v.tae, valid_from: v.validFrom, note: v.note })
        .select('id').single()
        .then(function (r) { return r.error ? fail(r.error, 'rate') : { ok: true, id: r.data.id }; });
    }, 'rate');
  }

  /* ---------- Gestión de cuentas (F4.5) ---------- */
  // ¿Ya hay otra cuenta con ese banco y nombre (sin distinguir mayúsculas, incluidas las archivadas)?
  function isDuplicate(list, bank, name, exceptId) {
    var b = norm(bank), n = norm(name);
    return (list || []).some(function (a) { return a.id !== exceptId && norm(a.bank) === b && norm(a.name) === n; });
  }

  // Alta de una cuenta nueva (values viene de validateAccount). Los tipos TIN/TAE se registran después, desde la ficha.
  function createFull(v) {
    return run(function () {
      var row = { bank: v.bank, name: v.name, kind: v.kind, opening_balance: v.balance, opening_date: v.date };
      if (v.kind === 'remunerada') { row.interest_start = v.interestStart; row.interest_payout = v.interestPayout; row.conditions = v.conditions; }
      return db().from(TABLE).insert(row).select('id').single()
        .then(function (r) { return r.error ? fail(r.error) : { ok: true, id: r.data.id }; });
    });
  }

  // Cuántos movimientos tiene la cuenta y cuántos están pendientes (account_ledger, con RLS). Si no se puede comprobar, devuelve error: nunca se asume «ninguno».
  function activity(id) {
    return run(function () {
      var c = db(), q = function () { return c.from('account_ledger').select('account_id', { count: 'exact', head: true }).eq('account_id', id); };
      return Promise.all([q(), q().ilike('status', '%pend%')]).then(function (r) {
        if (r[0].error) return fail(r[0].error);
        if (r[1].error) return fail(r[1].error);
        return { ok: true, movements: r[0].count || 0, pending: r[1].count || 0 };
      });
    });
  }

  // Archivar / reactivar. Solo cambia is_archived: no toca movimientos ni saldos. Antes de archivar se comprueban las operaciones pendientes.
  function archive(id, flag) {
    return run(function () {
      var check = flag ? activity(id) : Promise.resolve({ ok: true, pending: 0 });
      return check.then(function (a) {
        if (!a.ok) return a;
        if (a.pending > 0) return { ok: false, pending: a.pending, message: MSG.pendientes };
        return db().from(TABLE).update({ is_archived: !!flag }).eq('id', id).select('id').then(function (r) {
          if (r.error) return fail(r.error);
          return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.noEncontrada };
        });
      });
    });
  }

  // Eliminar solo una cuenta sin ningún movimiento. Con movimientos históricos se rechaza (hay que archivarla).
  function remove(id) {
    return run(function () {
      return activity(id).then(function (a) {
        if (!a.ok) return a;
        if (a.movements > 0) return { ok: false, movements: a.movements, message: MSG.conMovimientos };
        return db().from(TABLE).delete().eq('id', id).select('id').then(function (r) {
          if (r.error) return r.error.code === '23503' ? { ok: false, message: MSG.asociados } : fail(r.error);
          return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.noEncontrada };
        });
      });
    });
  }

  global.Accounts = {
    initial: INITIAL, kinds: KIND_LABEL, payouts: PAYOUT_LABEL, rateStateLabels: RATE_STATE, messages: MSG,
    today: today, parseAmount: parseAmount, parseDate: parseDate, validate: validate, toInput: toInput, rateToInput: rateToInput,
    validateAccount: validateAccount, parseRate: parseRate, validateRate: validateRate, rateStates: rateStates,
    list: list, missing: missing, create: create, update: update, save: save, addRate: addRate,
    isDuplicate: isDuplicate, createFull: createFull, activity: activity, archive: archive, remove: remove
  };
})(window);
