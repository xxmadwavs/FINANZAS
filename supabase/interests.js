/* Intereses abonados (F6.1): window.Interests. Reglas y acceso a datos; no pinta nada.
   · Solo intereses REALMENTE abonados por el banco: nunca estimaciones ni cálculos por TIN/TAE. Lo escribe el usuario a partir del extracto.
   · Cada abono son dos cosas en una sola operación (función register_interest_payment, SQL «F6.1-intereses-abonados»):
       1) un ingreso en movements (categoría «Intereses bancarios») por el importe recibido: es el que sube el saldo de la cuenta;
       2) una fila en interest_payments con el detalle fiscal: periodo, bruto, retención, neto, recibido, fecha de abono y observaciones.
   · user_id lo pone la base de datos con auth.uid(); la RLS solo deja ver y crear lo propio.
   · Cuentas elegibles: remuneradas y activas (cualquier cuenta remunerada que se añada en el futuro aparece sola).
   · Importes en céntimos enteros para comparar sin errores de coma flotante. Ninguna función de datos lanza: devuelven { ok, … }. */
(function (global) {
  'use strict';

  var NOTES_MAX = 1000, TOLERANCE = 1;   // tolerancia de redondeo entre bruto − retención y neto: 1 céntimo
  var COLS = 'id,account_id,movement_id,paid_on,period_start,period_end,received_amount,gross_amount,withholding_amount,net_amount,origin,notes,created_at';

  var MSG = {
    sinConfigurar: 'La conexión con Supabase no está configurada.',
    red:           'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    generico:      'No se han podido guardar los intereses. No se ha guardado nada.',
    sesion:        'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    permiso:       'No tienes permiso para hacer esto. Vuelve a iniciar sesión.',
    cuenta:        'La cuenta elegida no es una cuenta remunerada activa. Recarga la página e inténtalo de nuevo.',
    reglas:        'Los importes o las fechas no cumplen las reglas de la base de datos. No se ha guardado nada.',
    migracion:     'Falta una actualización de la base de datos. Ejecuta el SQL «F6.1-intereses-abonados» en Supabase. No se ha guardado nada.',
    carga:         'No se han podido cargar los intereses registrados.',
    migracion4:    'Falta una actualización de la base de datos. Ejecuta el SQL «F6.4-intereses-automaticos» en Supabase. No se ha guardado nada.',
    noExiste:      'Ese abono ya no existe. Recarga la página.',
    noEliminado:   'No se ha podido eliminar el abono. No se ha cambiado nada.',
    solape:        'Ya hay un abono de esta cuenta que cubre parte de ese periodo. Si es el calculado por la web, usa «Corregir con el dato real» en vez de registrar otro. No se ha guardado nada.',
    directo:       'El abono y su ingreso solo se pueden cambiar juntos. Recarga la página e inténtalo de nuevo. No se ha guardado nada.'
  };
  var ORIGIN_PAID = 'abonado_banco', ORIGIN_CALC = 'calculado';

  /* ---------- Lógica pura (se puede probar sin navegador) ---------- */
  function cents(n) { return Math.round(Number(n) * 100); }
  function fromCents(c) { return c / 100; }
  function round2(n) { return Math.round(n * 100) / 100; }

  // ¿Coincide el neto con bruto − retención, teniendo en cuenta los redondeos? (diferencia de como mucho 1 céntimo)
  function netMatches(gross, withholding, net) { return Math.abs(cents(net) - (cents(gross) - cents(withholding))) <= TOLERANCE; }
  // Neto esperado (bruto − retención), para sugerirlo en el formulario. null si falta algún dato o no es coherente.
  function suggestNet(rawGross, rawWithholding) {
    var A = global.Accounts, g = A.parseAmount(rawGross), w = A.parseAmount(rawWithholding);
    if (g.error || w.error || g.value <= 0 || w.value < 0 || w.value > g.value) return null;
    return fromCents(cents(g.value) - cents(w.value));
  }

  /* Cuentas en las que se pueden registrar intereses: remuneradas y activas (accounts = Accounts.list().data). */
  function eligible(accounts) { return (accounts || []).filter(function (a) { return a.kind === 'remunerada' && !a.isArchived; }); }

  /* Valida el formulario. i: { accountId, received, paidOn, periodStart, periodEnd, gross, withholding, net, notes, requestId }.
     accountIds: ids de las cuentas elegibles. Devuelve { ok, errors, values }. */
  function validate(i, accountIds) {
    var A = global.Accounts, errors = {}, v = {}, ids = accountIds || [];

    if (ids.indexOf(i.accountId) < 0) errors.accountId = 'Elige una cuenta remunerada activa.'; else v.accountId = i.accountId;

    // Importes: obligatorios, con formato válido y sin negativos. Cada uno con su propio mensaje.
    function money(raw, key, label, opts) {
      var a = A.parseAmount(raw);
      if (a.error === 'empty') errors[key] = opts.emptyMsg || 'Introduce ' + label + '.';
      else if (a.error === 'format') errors[key] = 'Introduce un importe válido, por ejemplo 1,25.';
      else if (a.error === 'range') errors[key] = 'El importe es demasiado grande.';
      else if (a.value < 0) errors[key] = 'El importe no puede ser negativo.';
      else if (opts.positive && a.value === 0) errors[key] = 'El importe debe ser mayor que 0.';
      else { v[key] = a.value; return a.value; }
      return null;
    }
    var received = money(i.received, 'received', 'el importe recibido', { positive: true });
    var gross = money(i.gross, 'gross', 'el importe bruto', { positive: true });
    var wh = money(i.withholding, 'withholding', 'la retención', { emptyMsg: 'Indica la retención. Si no hay, escribe 0.' });
    var net = money(i.net, 'net', 'el importe neto', { positive: true });

    // Coherencia entre importes (solo si cada uno es válido por separado)
    if (gross != null && wh != null && wh > gross) errors.withholding = 'La retención no puede ser mayor que el importe bruto.';
    if (gross != null && wh != null && net != null && !errors.withholding && !netMatches(gross, wh, net)) {
      errors.net = 'El neto debe ser el bruto menos la retención (' + fmtPlain(fromCents(cents(gross) - cents(wh))) + '), con una diferencia máxima de 0,01 por redondeos.';
    }
    if (received != null && net != null && !errors.net && cents(received) !== cents(net)) {
      errors.received = 'El importe recibido debe coincidir con el neto (' + fmtPlain(net) + '). Es lo que ha entrado en la cuenta.';
    }

    // Fechas: abono no futuro (son intereses ya abonados); periodo ordenado y terminado antes o el mismo día del abono
    var paid = A.parseDate(i.paidOn), ps = A.parseDate(i.periodStart), pe = A.parseDate(i.periodEnd, true);
    if (paid.error === 'future') errors.paidOn = 'La fecha de abono no puede ser futura: solo se registran intereses ya abonados.';
    else if (paid.error) errors.paidOn = 'Introduce una fecha de abono válida.'; else v.paidOn = paid.value;
    if (ps.error === 'future') errors.periodStart = 'El inicio del periodo no puede ser futuro.';
    else if (ps.error) errors.periodStart = 'Introduce el inicio del periodo.'; else v.periodStart = ps.value;
    if (pe.error) errors.periodEnd = 'Introduce el fin del periodo.'; else v.periodEnd = pe.value;
    if (!errors.periodStart && !errors.periodEnd && v.periodStart > v.periodEnd) errors.periodEnd = 'El fin del periodo no puede ser anterior al inicio.';
    if (!errors.periodEnd && !errors.paidOn && v.periodEnd > v.paidOn) errors.periodEnd = 'El periodo no puede terminar después de la fecha de abono.';

    var notes = String(i.notes || '').trim();
    if (notes.length > NOTES_MAX) errors.notes = 'Máximo ' + NOTES_MAX + ' caracteres.'; else v.notes = notes || null;
    v.requestId = i.requestId || null;
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  function fmtPlain(n) { var p = Math.abs(n).toFixed(2).split('.'); return p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1] + ' €'; }
  function dmy(iso) { var p = String(iso).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  // Texto del ingreso que aparece en Movimientos y en el historial de la cuenta
  function describe(accountName, v) { return 'Intereses ' + accountName + ' · ' + dmy(v.periodStart) + ' – ' + dmy(v.periodEnd); }

  // Parámetros de la función register_interest_payment (values viene de validate)
  function buildParams(v, accountName) {
    var p = { p_account_id: v.accountId, p_paid_on: v.paidOn, p_period_start: v.periodStart, p_period_end: v.periodEnd,
      p_received: v.received, p_gross: v.gross, p_withholding: v.withholding, p_net: v.net,
      p_description: describe(accountName, v), p_notes: v.notes || null };
    if (v.origin) p.p_origin = v.origin;   // sin origen: la base de datos usa 'abonado_banco'
    return p;
  }
  // Parámetros de update_interest_payment (F6.4): corrige ingreso y detalle a la vez; el abono pasa a ser dato real
  function buildUpdateParams(id, v, accountName) {
    return { p_id: id, p_paid_on: v.paidOn, p_period_start: v.periodStart, p_period_end: v.periodEnd,
      p_received: v.received, p_gross: v.gross, p_withholding: v.withholding, p_net: v.net,
      p_description: describe(accountName, v), p_notes: v.notes || null };
  }
  function isCalculated(p) { return !!p && p.origin === ORIGIN_CALC; }

  // Fila de interest_payments → objeto de la aplicación
  function fromRow(r) {
    return { id: r.id, accountId: r.account_id, movementId: r.movement_id, paidOn: r.paid_on, periodStart: r.period_start, periodEnd: r.period_end,
      received: Number(r.received_amount), gross: Number(r.gross_amount), withholding: Number(r.withholding_amount), net: Number(r.net_amount),
      origin: r.origin, notes: r.notes || '', createdAt: r.created_at };
  }
  // Totales fiscales de una lista de abonos (en céntimos, sin errores de redondeo)
  function totals(list) {
    var t = { gross: 0, withholding: 0, net: 0, count: 0 };
    (list || []).forEach(function (x) { t.gross += cents(x.gross); t.withholding += cents(x.withholding); t.net += cents(x.net); t.count++; });
    return { gross: fromCents(t.gross), withholding: fromCents(t.withholding), net: fromCents(t.net), count: t.count };
  }

  var pure = { MSG: MSG, NOTES_MAX: NOTES_MAX, eligible: eligible, validate: validate, netMatches: netMatches, suggestNet: suggestNet, describe: describe,
    buildParams: buildParams, buildUpdateParams: buildUpdateParams, isCalculated: isCalculated, ORIGIN_PAID: ORIGIN_PAID, ORIGIN_CALC: ORIGIN_CALC, fromRow: fromRow, totals: totals, round2: round2 };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.Interests = pure; return; }

  /* ---------- Errores y acceso a datos ---------- */
  function fail(err) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || ''), Supa = global.Supa, network = false, message;
    try { network = !!(Supa && Supa.errorKind && Supa.errorKind(err) === 'conexion'); } catch (e) {}
    if (code === 'SUPA_NO_CONFIG') message = MSG.sinConfigurar;
    else if (network) message = MSG.red;
    else if (/INTEREST_ACCOUNT_INVALID/.test(m)) message = MSG.cuenta;
    else if (/INTEREST_NOT_FOUND/.test(m)) message = MSG.noExiste;
    else if (/INTEREST_PERIOD_OVERLAP/.test(m)) message = MSG.solape;
    else if (/INTEREST_PAYMENT_DIRECT|INTEREST_LINKED_MOVEMENT/.test(m)) message = MSG.directo;
    else if (/INTEREST_NO_SESSION/.test(m) || code === '28000' || code === 'PGRST301' || /jwt/i.test(m)) message = MSG.sesion;
    else if (code === 'PGRST202' || code === '42883' || code === 'PGRST205' || code === '42P01') message = MSG.migracion;   // función o tabla inexistentes
    else if (code === '23514') message = MSG.reglas;
    else if (code === '42501' || /row-level security/i.test(m)) message = MSG.permiso;
    else message = MSG.generico;
    return { ok: false, message: message, code: code, network: network, migration: message === MSG.migracion, error: err };
  }
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }

  /* Guarda un abono (values viene de validate; accountName para el texto del ingreso). Una sola llamada a la función de la base de datos:
     ingreso + detalle fiscal en la misma transacción. */
  function send(values, accountName) {
    return Promise.resolve().then(function () {
      return db().rpc('register_interest_payment', buildParams(values, accountName));
    }).then(function (r) {
      if (r.error) return fail(r.error);
      return { ok: true, id: r.data };
    }).catch(fail);
  }
  /* Envío con token (values.requestId): mientras un envío está en curso, o ya se guardó bien, repetir el mismo token devuelve ese resultado
     y NO guarda otro abono (doble clic, doble Intro). Si falló, el token se libera y se puede reintentar. */
  var sent = {};
  function create(values, accountName) {
    var k = values && values.requestId;
    if (!k) return send(values, accountName);
    if (sent[k]) return sent[k];
    var p = sent[k] = send(values, accountName);
    p.then(function (r) { if (!r.ok) delete sent[k]; });
    return p;
  }

  /* Corrige un abono (values viene de validate). Una sola llamada: ingreso + detalle en la misma transacción. El abono queda como dato real. */
  function update(id, values, accountName) {
    return Promise.resolve().then(function () {
      return db().rpc('update_interest_payment', buildUpdateParams(id, values, accountName));
    }).then(function (r) {
      if (r.error) { var f = fail(r.error); if (f.migration) { f.message = MSG.migracion4; } return f; }
      return { ok: true };
    }).catch(fail);
  }

  /* Elimina un abono = elimina su ingreso (el detalle fiscal se borra con él). Si el abono era calculado, se anota el mes para que la web
     no lo vuelva a generar (interest_auto_skips). */
  function remove(payment) {
    return Promise.resolve().then(function () {
      if (!payment || !payment.movementId) return { ok: false, message: MSG.noEliminado };
      if (!global.Movements) return { ok: false, message: MSG.noEliminado };
      return global.Movements.remove('ingreso', payment.movementId).then(function (r) {
        if (!r.ok) return { ok: false, message: r.message || MSG.noEliminado };
        if (!isCalculated(payment)) return { ok: true };
        var month = String(payment.periodEnd).slice(0, 7) + '-01';
        return db().from('interest_auto_skips').insert({ account_id: payment.accountId, month_start: month }).then(function (x) {
          // Si anotar el mes falla, el abono ya está eliminado; lo único que puede pasar es que se vuelva a generar. No se trata como error.
          return { ok: true, skipSaved: !x.error };
        });
      });
    }).catch(fail);
  }

  /* Abonos registrados de una cuenta (RLS: solo los del usuario), del más reciente al más antiguo. { ok, data, missing } */
  function list(accountId) {
    return Promise.resolve().then(function () {
      var q = db().from('interest_payments').select(COLS).order('paid_on', { ascending: false }).order('created_at', { ascending: false });
      if (accountId) q = q.eq('account_id', accountId);
      return q;
    }).then(function (r) {
      if (r.error) { var f = fail(r.error); return { ok: false, message: f.migration ? MSG.migracion : MSG.carga, missing: f.migration, network: f.network }; }
      return { ok: true, data: (r.data || []).map(fromRow) };
    }).catch(function (e) { var f = fail(e); return { ok: false, message: f.network ? MSG.red : MSG.carga, missing: false, network: f.network }; });
  }

  global.Interests = Object.assign({ create: create, list: list, update: update, remove: remove }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
