/* Movimientos generados desde recurrencias (F10.3): window.Occurrences. Reglas del formulario y llamadas a Supabase. No pinta pantallas.
   · Todo lo importante lo hace Supabase (SQL «F10.3»): generar los pendientes (hasta 7 días vista, sin duplicados), editarlos,
     confirmarlos (crea el ingreso/gasto real en movimientos y lo enlaza, una sola vez) y omitirlos. Aquí solo se llama y se traducen errores.
   · Un pendiente NO es un movimiento: no cambia saldos ni cuenta en informes hasta que se confirma. */
(function (global) {
  'use strict';

  var STATUS = { pendiente: 'Pendiente', confirmado: 'Confirmado', omitido: 'Omitido', cancelado: 'Cancelado' };
  function isProtected(c) { return !!c && c.kind === 'ingreso' && String(c.name || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ') === 'intereses bancarios'; }

  /* Formulario de un pendiente. i: { name, amount (texto), accountId, categoryId, date }. o: el pendiente; confirming: si se va a confirmar.
     Al confirmar, la cuenta y la categoría tienen que estar activas y la fecha no puede ser posterior a hoy (es un movimiento real). */
  function validate(i, o, accounts, cats, parseAmount, parseDate, todayIso, confirming) {
    var errors = {}, v = {};
    var name = String(i.name || '').trim().replace(/\s+/g, ' ');
    if (!name) errors.name = 'Ponle un nombre.'; else if (name.length > 80) errors.name = 'Máximo 80 caracteres.'; else v.name = name;
    var a = parseAmount(i.amount);
    if (a.error === 'empty') errors.amount = 'Introduce el importe.';
    else if (a.error === 'format') errors.amount = 'Introduce un importe válido, por ejemplo 750 o 1.250,50.';
    else if (a.error === 'range') errors.amount = 'El importe es demasiado grande.';
    else if (!(a.value > 0)) errors.amount = 'El importe tiene que ser mayor que 0.';
    else v.amount = a.value;
    var acc = (accounts || []).filter(function (x) { return x.id === i.accountId; })[0], keepAcc = !confirming && o && o.account_id === i.accountId;
    if (!acc) errors.account = 'Elige una cuenta.';
    else if ((acc.isArchived || acc.is_archived) && !keepAcc) errors.account = 'La cuenta está archivada. Elige una cuenta activa.';
    else v.account_id = acc.id;
    v.category_id = null;
    if (i.categoryId) {
      var c = (cats || []).filter(function (x) { return x.id === i.categoryId; })[0], keepCat = !confirming && o && o.category_id === i.categoryId;
      if (!c) errors.category = 'La categoría no existe.';
      else if (c.kind !== o.type) errors.category = 'La categoría tiene que ser de ' + (o.type === 'gasto' ? 'gastos' : 'ingresos') + '.';
      else if (c.is_archived && !keepCat) errors.category = 'La categoría está archivada. Elige otra o restáurala en Categorías.';
      else if (isProtected(c)) errors.category = '«Intereses bancarios» no se usa aquí.';
      else v.category_id = c.id;
    }
    var d = parseDate(i.date, true);
    if (d.error) errors.date = 'Introduce la fecha.';
    else if (confirming && d.value > todayIso) errors.date = 'Para confirmarlo, la fecha no puede ser posterior a hoy: es un movimiento real. Si ya se ha cobrado o pagado, pon la fecha de hoy.';
    else v.occurred_on = d.value;
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }
  /* «vence hoy», «en 3 días», «hace 2 días» */
  function when(dueIso, todayIso) {
    var a = dueIso.split('-'), b = todayIso.split('-'), n = Math.round((Date.UTC(+a[0], +a[1] - 1, +a[2]) - Date.UTC(+b[0], +b[1] - 1, +b[2])) / 864e5);
    return n === 0 ? 'hoy' : n === 1 ? 'mañana' : n === -1 ? 'ayer' : n > 0 ? 'en ' + n + ' días' : 'hace ' + (-n) + ' días';
  }

  var pure = { STATUS: STATUS, validate: validate, when: when };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.Occurrences = pure; return; }

  /* ---------- Datos ---------- */
  var MSG = {
    red: 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo; no se duplicará nada.',
    migracion: 'Falta ejecutar el SQL «F10.3-generar-movimientos-recurrentes» en Supabase.',
    yaConfirmado: 'Este movimiento ya estaba confirmado: no se ha registrado otra vez.',
    noPendiente: 'Este movimiento ya no está pendiente (se confirmó, se omitió o se canceló). Recarga para ver su estado.',
    noExiste: 'El pendiente ya no existe o no es tuyo. Recarga la página.',
    futuro: 'Para confirmarlo, la fecha no puede ser posterior a hoy.',
    cuenta: 'La cuenta no existe o está archivada. No se ha guardado nada.',
    categoria: 'La categoría no existe, no corresponde al tipo, está archivada o es «Intereses bancarios». No se ha guardado nada.',
    importe: 'El importe tiene que ser mayor que 0. No se ha guardado nada.',
    generico: 'No se ha podido completar. No se ha cambiado nada.'
  };
  function fail(e) {
    var m = String((e && e.message) || e || ''), code = (e && e.code) || '', net = false;
    try { net = !!(global.Supa && global.Supa.errorKind && global.Supa.errorKind(e) === 'conexion'); } catch (x) {}
    var message = net ? MSG.red : /OCC_ALREADY_CONFIRMED/.test(m) ? MSG.yaConfirmado : /OCC_NOT_PENDING/.test(m) ? MSG.noPendiente : /OCC_NOT_FOUND/.test(m) ? MSG.noExiste
      : /OCC_FUTURE_DATE/.test(m) ? MSG.futuro : /OCC_ACCOUNT/.test(m) ? MSG.cuenta : /OCC_CATEGORY|CATEGORY_/.test(m) ? MSG.categoria : /OCC_AMOUNT/.test(m) ? MSG.importe
      : /PGRST20[0-9]|42P01|42883|42703|recurring_occurrences|generate_recurring/.test(m + ' ' + code) ? MSG.migracion
      : MSG.generico + (code || m ? ' (' + [code, m].filter(Boolean).join(': ').slice(0, 160) + ')' : '');
    if (!net) try { console.error('[Pendientes] Error de Supabase:', e); } catch (x) {}
    return { ok: false, message: message, network: net, missing: message === MSG.migracion, error: e };
  }
  function db() { if (!global.Supa || !global.Supa.client) throw new Error('Supabase sin configurar'); return global.Supa.client; }
  function rpc(fn, args) { return Promise.resolve().then(function () { return db().rpc(fn, args); }).then(function (r) { return r.error ? fail(r.error) : { ok: true, data: r.data }; }).catch(fail); }
  var COLS = 'id,recurrence_id,due_date,status,name,type,amount,account_id,category_id,occurred_on,edited,movement_id,generated_at,confirmed_at,skipped_at,cancelled_at,cancel_reason,updated_at';
  function norm(x) { x.amount = Number(x.amount); return x; }

  function generate(days) { return rpc('generate_recurring_occurrences', { p_days: days == null ? 7 : days }); }
  /* status: 'pendiente' o null (histórico: todos, los más recientes primero). recurrenceId: solo los de esa recurrencia (F10.5). */
  function list(status, limit, recurrenceId) {
    return Promise.resolve().then(function () {
      var q = db().from('recurring_occurrences').select(COLS);
      if (status) q = q.eq('status', status);
      if (recurrenceId) q = q.eq('recurrence_id', recurrenceId);
      return q.order('due_date', { ascending: !!status }).limit(limit || 300);
    }).then(function (r) { return r.error ? fail(r.error) : { ok: true, data: (r.data || []).map(norm) }; }).catch(fail);
  }
  function args(id, v) { return { p_id: id, p_name: v.name, p_amount: v.amount, p_account_id: v.account_id, p_category_id: v.category_id, p_date: v.occurred_on }; }
  function update(id, v) { return rpc('update_recurring_occurrence', args(id, v)); }
  function confirm(id, v) { return rpc('confirm_recurring_occurrence', args(id, v)); }
  function skip(id) { return rpc('skip_recurring_occurrence', { p_id: id }); }

  global.Occurrences = Object.assign({ generate: generate, list: list, update: update, confirm: confirm, skip: skip, MSG: MSG }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
