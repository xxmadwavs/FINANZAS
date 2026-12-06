/* Objetivos de ahorro (F7.2): window.Goals. Reglas y acceso a datos; no pinta nada.
   · Un objetivo es dinero RESERVADO dentro de tus cuentas, no una cuenta: crearlo no crea movimientos ni cambia saldos.
   · Se guarda con la función create_savings_goal (SQL «F7.2-objetivos-ahorro»): objetivo + cuentas relacionadas en una sola transacción,
     siempre con estado «activo» y con el usuario de la sesión (auth.uid()).
   · Cuentas elegibles: las del usuario y activas (Accounts.list ya trae solo las suyas por RLS).
   · F7.4 · Progreso: conseguido = cantidad inicial + aportaciones − retiradas (savings_goal_contributions). NUNCA el saldo de las cuentas:
     ese dinero puede estar repartido entre varios objetivos o sin asignar. Aportar o retirar no crea movimientos ni cambia saldos.
   · Fecha estimada: con el ritmo REAL de aportaciones del objetivo (neto aportado desde la primera aportación hasta hoy, por día), y solo con
     al menos 2 aportaciones y 30 días de historial; si el ritmo no es positivo, no hay estimación.
   · F7.5 · Cada operación lleva su cuenta (una de las del objetivo). Lo RESERVADO en una cuenta = aportaciones − retiradas de objetivos activos
     o pausados con esa cuenta; nunca puede superar su saldo real, y el dinero sigue en la cuenta: el patrimonio no cambia. Las operaciones se
     pueden editar y eliminar; la base de datos (SQL «F7.5-operaciones-objetivos») vuelve a comprobar todas las reglas.
   Ninguna función de datos lanza: devuelven { ok, … } con el mensaje en español. */
(function (global) {
  'use strict';

  var NAME_MAX = 100, DESC_MAX = 1000;
  var STATUS = { activo: 'Activo', pausado: 'Pausado', completado: 'Completado', cancelado: 'Cancelado' };
  var COLS = 'id,name,description,target_amount,initial_amount,start_date,target_date,status,created_at';
  var MIN_CONTRIBUTIONS = 2, MIN_DAYS = 30, NOTE_MAX = 500;
  var KIND = { aportacion: 'Aportación', retirada: 'Retirada' };
  var MSG = {
    sinConfigurar: 'La conexión con Supabase no está configurada.',
    red:           'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    sesion:        'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    cuentas:       'Alguna de las cuentas elegidas ya no existe o no es tuya. Recarga la página. No se ha guardado nada.',
    sinCuentas:    'Elige al menos una cuenta. No se ha guardado nada.',
    reglas:        'Los datos no cumplen las reglas de la base de datos. No se ha guardado nada.',
    migracion:     'Falta la tabla de objetivos. Ejecuta el SQL «F7.2-objetivos-ahorro» en Supabase.',
    generico:      'No se ha podido guardar el objetivo. No se ha guardado nada.',
    carga:         'No se han podido cargar los objetivos.',
    aporte:        'No se ha podido registrar. No se ha guardado nada.',
    noExiste:      'El objetivo ya no existe. Recarga la página.',
    finalizado:    'El objetivo está finalizado (completado o cancelado): no admite aportaciones ni retiradas.',
    demasiado:     'No puedes retirar más de lo conseguido en el objetivo. No se ha guardado nada.',
    fecha:         'La fecha no puede ser futura ni anterior al inicio del objetivo. No se ha guardado nada.',
    estado:        'No se ha podido cambiar el estado. No se ha cambiado nada.',
    migracion4:    'Falta la tabla de aportaciones. Ejecuta el SQL «F7.4-aportaciones-objetivos» en Supabase.',
    migracion5:    'Falta una actualización de la base de datos. Ejecuta el SQL «F7.5-operaciones-objetivos» en Supabase. No se ha guardado nada.',
    sobreasignado: 'Esa cuenta no tiene tanto dinero sin asignar: lo reservado en objetivos no puede superar su saldo. No se ha guardado nada.',
    cuentaObjetivo:'Elige una de las cuentas relacionadas con el objetivo. No se ha guardado nada.',
    borrar:        'No se ha podido eliminar la operación. No se ha cambiado nada.',
    reabrir:       'No se puede reabrir: alguna de sus cuentas quedaría con más dinero reservado que su saldo. Retira dinero de otro objetivo de esa cuenta y vuelve a intentarlo. No se ha cambiado nada.'
  };

  /* ---------- Lógica pura ---------- */
  function cents(n) { return Math.round(Number(n) * 100); }
  function eurText(c) { var p = (Math.abs(c) / 100).toFixed(2).split('.'); return (c < 0 ? '−' : '') + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1] + ' €'; }   // céntimos → «1.234,56 €»

  /* i: { name, description, target, initial, startDate, targetDate, accountIds: [], requestId }. accountIds válidos: los de las cuentas elegibles. */
  function validate(i, eligibleIds) {
    var A = global.Accounts, errors = {}, v = {}, ids = eligibleIds || [];
    var name = String(i.name || '').trim();
    if (!name) errors.name = 'Escribe un nombre para el objetivo.'; else if (name.length > NAME_MAX) errors.name = 'Máximo ' + NAME_MAX + ' caracteres.'; else v.name = name;
    var desc = String(i.description || '').trim();
    if (desc.length > DESC_MAX) errors.description = 'Máximo ' + DESC_MAX + ' caracteres.'; else v.description = desc || null;

    var t = A.parseAmount(i.target);
    if (t.error === 'empty') errors.target = 'Indica la cantidad objetivo.';
    else if (t.error === 'format') errors.target = 'Introduce un importe válido, por ejemplo 5.000,00.';
    else if (t.error === 'range') errors.target = 'El importe es demasiado grande.';
    else if (!(t.value > 0)) errors.target = 'La cantidad objetivo debe ser mayor que 0.';
    else v.target = t.value;

    var rawIni = String(i.initial == null ? '' : i.initial).trim();
    if (!rawIni) v.initial = 0;
    else {
      var n = A.parseAmount(rawIni);
      if (n.error === 'format') errors.initial = 'Introduce un importe válido, por ejemplo 250,00.';
      else if (n.error === 'range') errors.initial = 'El importe es demasiado grande.';
      else if (n.value < 0) errors.initial = 'La cantidad inicial no puede ser negativa.';
      else if (v.target != null && cents(n.value) > cents(v.target)) errors.initial = 'La cantidad inicial no puede superar la cantidad objetivo.';
      else v.initial = n.value;
    }

    var s = A.parseDate(i.startDate, true), e = String(i.targetDate || '').trim();
    if (s.error) errors.startDate = 'Introduce la fecha de inicio.'; else v.startDate = s.value;
    if (!e) v.targetDate = null;
    else {
      var d = A.parseDate(e, true);
      if (d.error) errors.targetDate = 'Introduce una fecha válida o déjala vacía.';
      else if (v.startDate && d.value < v.startDate) errors.targetDate = 'La fecha de finalización no puede ser anterior a la de inicio.';
      else v.targetDate = d.value;
    }

    var acc = (i.accountIds || []).filter(function (id, k, a) { return a.indexOf(id) === k; });
    if (!acc.length) errors.accountIds = 'Elige al menos una cuenta.';
    else if (acc.some(function (id) { return ids.indexOf(id) < 0; })) errors.accountIds = 'Elige solo entre tus cuentas activas.';
    else v.accountIds = acc;
    v.requestId = i.requestId || null;
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  function buildParams(v) {
    return { p_name: v.name, p_description: v.description, p_target: v.target, p_initial: v.initial, p_start: v.startDate, p_target_date: v.targetDate, p_account_ids: v.accountIds };
  }

  /* Fila de savings_goals (+ sus cuentas) → objetivo. progress = inicial / objetivo (solo la cantidad inicial registrada; nada más se calcula aquí). */
  function fromRow(r, accountIds) {
    var target = Number(r.target_amount), initial = Number(r.initial_amount);
    return { id: r.id, name: r.name, description: r.description || '', target: target, initial: initial, startDate: r.start_date, targetDate: r.target_date || null,
      status: r.status, createdAt: r.created_at, accountIds: accountIds || [], progress: target > 0 ? Math.min(100, initial / target * 100) : 0 };
  }

  /* ---------- F7.4 · Progreso ---------- */
  var DAY = 86400000;
  function dayNum(iso) { var p = String(iso).split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / DAY); }
  function isoOf(n) { return new Date(n * DAY).toISOString().slice(0, 10); }
  function contributionFromRow(r) { return { id: r.id, goalId: r.goal_id, kind: r.kind, amount: Number(r.amount), accountId: r.account_id || null, date: r.occurred_on, note: r.note || '', createdAt: r.created_at }; }
  function signed(c) { return c.kind === 'retirada' ? -cents(c.amount) : cents(c.amount); }

  /* F7.5 · Reservado por cuenta (en euros): aportaciones − retiradas de objetivos activos o pausados. Clasificación interna del dinero de la cuenta.
     exceptId: operación que se está editando (no cuenta, porque se va a sustituir). */
  function reservedByAccount(goals, contributions, exceptId) {
    var open = {}, out = {};
    (goals || []).forEach(function (g) { if (g.status === 'activo' || g.status === 'pausado') open[g.id] = true; });
    (contributions || []).forEach(function (c) { if (!open[c.goalId] || !c.accountId || c.id === exceptId) return; out[c.accountId] = (out[c.accountId] || 0) + signed(c); });
    Object.keys(out).forEach(function (k) { out[k] = out[k] / 100; });
    return out;
  }
  /* Saldo real, reservado y libre de cada cuenta (accounts de Accounts.list). El patrimonio es la suma de saldos: lo reservado NO se suma aparte. */
  function accountAllocation(accounts, goals, contributions) {
    var res = reservedByAccount(goals, contributions);
    return (accounts || []).filter(function (a) { return !a.isArchived || res[a.id]; }).map(function (a) {
      var r = res[a.id] || 0; return { id: a.id, name: a.name, balance: a.balance, reserved: r, free: Math.round((a.balance - r) * 100) / 100, over: r > a.balance + 1e-9 };
    });
  }

  /* Progreso de un objetivo. contributions: las suyas (contributionFromRow). Devuelve importes en euros, sin porcentajes negativos.
     group: 'activo' | 'alcanzado' (activo con el objetivo conseguido) | 'pausado' | 'finalizado' (completado o cancelado). */
  function progress(goal, contributions, todayIso) {
    var list = (contributions || []).filter(function (c) { return c.goalId === goal.id; })
      .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.createdAt) < String(b.createdAt) ? -1 : 1; });
    var target = cents(goal.target), initial = cents(goal.initial), net = 0, run = initial, history = [];
    list.forEach(function (c) { var d = c.kind === 'retirada' ? -cents(c.amount) : cents(c.amount); net += d; run += d; history.push(Object.assign({ accumulated: run / 100 }, c)); });
    var achieved = Math.max(0, initial + net), reached = achieved >= target;
    var p = target > 0 ? achieved / target * 100 : 0;
    var finished = goal.status === 'completado' || goal.status === 'cancelado';
    return {
      target: target / 100, achieved: achieved / 100, remaining: Math.max(0, target - achieved) / 100, excess: Math.max(0, achieved - target) / 100,
      percent: Math.max(0, p), bar: Math.min(100, Math.max(0, p)), reached: reached,
      group: finished ? 'finalizado' : goal.status === 'pausado' ? 'pausado' : reached ? 'alcanzado' : 'activo',
      contributed: net / 100, history: history, estimate: estimate(goal, list, target - achieved, todayIso, reached, finished)
    };
  }

  /* Fecha estimada con el ritmo real: neto aportado / días desde la primera aportación hasta hoy. { date, perMonth, onTime } o { none: motivo } */
  function estimate(goal, list, remainingC, todayIso, reached, finished) {
    if (reached) return { none: 'alcanzado' };
    if (finished) return { none: 'finalizado' };
    if (goal.status === 'pausado') return { none: 'pausado' };
    var n = list.filter(function (c) { return c.kind === 'aportacion'; }).length;
    if (n < MIN_CONTRIBUTIONS) return { none: 'pocas', needed: MIN_CONTRIBUTIONS - n };
    var first = dayNum(list[0].date), today = dayNum(todayIso), days = today - first;
    if (days < MIN_DAYS) return { none: 'reciente', days: days };
    var net = list.reduce(function (a, c) { return a + (c.kind === 'retirada' ? -cents(c.amount) : cents(c.amount)); }, 0);
    if (net <= 0) return { none: 'ritmo' };
    var perDay = net / days, left = Math.ceil(remainingC / perDay), date = isoOf(today + left);
    return { date: date, daysLeft: left, perMonth: Math.round(perDay * 30.4375) / 100, fromDate: list[0].date, days: days, onTime: goal.targetDate ? date <= goal.targetDate : null };
  }

  /* Formulario de aportación / retirada. i: { kind, amount, accountId, date, note, editingId };
     pr = progress(...) del objetivo; ctx (opcional, F7.5) = { accounts: Accounts.list, goals, contributions } para comprobar la cuenta y lo libre. */
  function validateContribution(i, goal, pr, todayIso, ctx) {
    var A = global.Accounts, errors = {}, v = {}, editing = null;
    v.kind = i.kind === 'retirada' ? 'retirada' : 'aportacion';
    if (i.editingId && ctx) editing = (ctx.contributions || []).filter(function (c) { return c.id === i.editingId; })[0] || null;
    // Lo conseguido sin la operación que se edita (para no contarla dos veces)
    var base = pr ? cents(pr.achieved) - (editing ? signed(editing) : 0) : null;
    var a = A.parseAmount(i.amount);
    if (a.error === 'empty') errors.amount = 'Indica el importe.';
    else if (a.error === 'format') errors.amount = 'Introduce un importe válido, por ejemplo 150,00.';
    else if (a.error === 'range') errors.amount = 'El importe es demasiado grande.';
    else if (!(a.value > 0)) errors.amount = 'El importe debe ser mayor que 0.';
    else if (v.kind === 'retirada' && base != null && cents(a.value) > base) errors.amount = 'No puedes retirar más de lo conseguido (' + eurText(base) + ').';
    else v.amount = a.value;
    if (ctx) {
      var acc = i.accountId || '';
      if (!acc) errors.accountId = 'Elige la cuenta.';
      else if ((goal.accountIds || []).indexOf(acc) < 0) errors.accountId = 'Elige una de las cuentas del objetivo.';
      else {
        v.accountId = acc;
        var ac = (ctx.accounts || []).filter(function (x) { return x.id === acc; })[0];
        if (v.kind === 'aportacion' && v.amount != null && ac && (goal.status === 'activo' || goal.status === 'pausado')) {
          var res = reservedByAccount(ctx.goals, ctx.contributions, editing ? editing.id : null)[acc] || 0, free = cents(ac.balance) - cents(res);
          if (cents(v.amount) > free) { errors.amount = 'En ' + ac.name + ' solo quedan ' + eurText(Math.max(0, free)) + ' sin asignar a objetivos.'; delete v.amount; }
        }
      }
    }
    var d = A.parseDate(i.date, false);
    if (d.error === 'future') errors.date = 'La fecha no puede ser futura.';
    else if (d.error) errors.date = 'Introduce una fecha válida.';
    else if (goal && d.value < goal.startDate) errors.date = 'No puede ser anterior al inicio del objetivo.';
    else v.date = d.value;
    var note = String(i.note || '').trim();
    if (note.length > NOTE_MAX) errors.note = 'Máximo ' + NOTE_MAX + ' caracteres.'; else v.note = note || null;
    if (goal && (goal.status === 'completado' || goal.status === 'cancelado')) errors.kind = MSG.finalizado;
    v.requestId = i.requestId || null;
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  var pure = { STATUS: STATUS, MSG: MSG, NAME_MAX: NAME_MAX, DESC_MAX: DESC_MAX, validate: validate, buildParams: buildParams, fromRow: fromRow,
    KIND: KIND, MIN_CONTRIBUTIONS: MIN_CONTRIBUTIONS, MIN_DAYS: MIN_DAYS, NOTE_MAX: NOTE_MAX, progress: progress, validateContribution: validateContribution, contributionFromRow: contributionFromRow,
    reservedByAccount: reservedByAccount, accountAllocation: accountAllocation };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.Goals = pure; return; }

  /* ---------- Datos ---------- */
  function fail(err, fallback) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || ''), network = false, message;
    try { network = !!(global.Supa && global.Supa.errorKind && global.Supa.errorKind(err) === 'conexion'); } catch (e) {}
    if (code === 'SUPA_NO_CONFIG') message = MSG.sinConfigurar;
    else if (network) message = MSG.red;
    else if (/GOAL_NO_ACCOUNTS/.test(m)) message = MSG.sinCuentas;
    else if (/GOAL_NOT_FOUND/.test(m)) message = MSG.noExiste;
    else if (/GOAL_FINISHED/.test(m)) message = MSG.finalizado;
    else if (/GOAL_WITHDRAW_TOO_MUCH/.test(m)) message = MSG.demasiado;
    else if (/GOAL_DATE_/.test(m)) message = MSG.fecha;
    else if (/GOAL_ACCOUNT_OVERASSIGNED/.test(m)) message = MSG.sobreasignado;
    else if (/GOAL_ACCOUNT_NOT_IN_GOAL|GOAL_ACCOUNT_REQUIRED/.test(m)) message = MSG.cuentaObjetivo;
    else if (/GOAL_ACCOUNT_INVALID/.test(m) || /row-level security/i.test(m)) message = MSG.cuentas;
    else if (/GOAL_NO_SESSION/.test(m) || code === '28000' || code === 'PGRST301' || /jwt/i.test(m)) message = MSG.sesion;
    else if (code === 'PGRST202' || code === '42883' || code === 'PGRST205' || code === '42P01') message = MSG.migracion;
    else if (code === '23514') message = MSG.reglas;
    else message = fallback;
    return { ok: false, message: message, network: network, missing: message === MSG.migracion, error: err };
  }
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }

  function send(v) {
    return Promise.resolve().then(function () { return db().rpc('create_savings_goal', buildParams(v)); })
      .then(function (r) { return r.error ? fail(r.error, MSG.generico) : { ok: true, id: r.data }; })
      .catch(function (e) { return fail(e, MSG.generico); });
  }
  /* Un token por apertura del formulario: repetir el envío (doble clic) no crea dos objetivos. Si falla, se puede reintentar. */
  var sent = {};
  function create(v) {
    var k = v && v.requestId;
    if (!k) return send(v);
    if (sent[k]) return sent[k];
    var p = sent[k] = send(v);
    p.then(function (r) { if (!r.ok) delete sent[k]; });
    return p;
  }

  /* Objetivos del usuario (RLS) con sus cuentas, del más antiguo al más reciente. { ok, data } */
  function list() {
    return Promise.resolve().then(function () {
      var c = db();
      return Promise.all([c.from('savings_goals').select(COLS).order('created_at', { ascending: true }), c.from('savings_goal_accounts').select('goal_id,account_id'),
        c.from('savings_goal_contributions').select('*').order('occurred_on', { ascending: true }).order('created_at', { ascending: true }).limit(10000)]);
    }).then(function (r) {
      if (r[0].error) return fail(r[0].error, MSG.carga);
      if (r[1].error) return fail(r[1].error, MSG.carga);
      var by = {}; (r[1].data || []).forEach(function (x) { (by[x.goal_id] = by[x.goal_id] || []).push(x.account_id); });
      var missing = !!r[2].error, contributions = missing ? [] : (r[2].data || []).map(contributionFromRow);
      if (r[2].error && !/PGRST205|42P01/.test(String(r[2].error.code))) return fail(r[2].error, MSG.carga);   // sin la tabla (F7.4 sin ejecutar) se sigue, avisando
      return { ok: true, data: (r[0].data || []).map(function (g) { return fromRow(g, by[g.id]); }), contributions: contributions, contributionsMissing: missing };
    }).catch(function (e) { return fail(e, MSG.carga); });
  }

  /* F7.5 · Alta de una aportación o retirada (values de validateContribution, con accountId). v.requestId es un uuid por apertura del formulario:
     se manda a la base de datos (client_ref) y, si se repite el envío, devuelve la misma operación en vez de crear otra. */
  var sentC = {};
  function addContribution(goalId, v) {
    var k = v.requestId;
    if (k && sentC[k]) return sentC[k];
    var p = Promise.resolve().then(function () {
      return db().rpc('add_goal_contribution', { p_goal_id: goalId, p_kind: v.kind, p_amount: v.amount, p_account_id: v.accountId, p_date: v.date, p_note: v.note, p_client_ref: k || null });
    }).then(function (r) { if (!r.error) return { ok: true, id: r.data }; var f = fail(r.error, MSG.aporte); if (f.missing) f.message = MSG.migracion5; return f; })
      .catch(function (e) { return fail(e, MSG.aporte); });
    if (k) { sentC[k] = p; p.then(function (r) { if (!r.ok) delete sentC[k]; }); }
    return p;
  }
  /* F7.5 · Editar una operación (tipo, importe, cuenta, fecha, nota). La base de datos vuelve a comprobar todo. */
  function updateContribution(id, v) {
    return Promise.resolve().then(function () {
      return db().from('savings_goal_contributions').update({ kind: v.kind, amount: v.amount, account_id: v.accountId, occurred_on: v.date, note: v.note }).eq('id', id).select('id');
    }).then(function (r) {
      if (r.error) { var f = fail(r.error, MSG.aporte); if (/permission denied/i.test(String(r.error.message))) f.message = MSG.migracion5; return f; }
      return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.noExiste };
    }).catch(function (e) { return fail(e, MSG.aporte); });
  }
  /* F7.5 · Eliminar una operación. Si dejaría el objetivo en negativo (una retirada posterior sin fondos), la base de datos lo impide. */
  function removeContribution(id) {
    return Promise.resolve().then(function () { return db().from('savings_goal_contributions').delete().eq('id', id).select('id'); })
      .then(function (r) {
        if (r.error) { var f = fail(r.error, MSG.borrar); if (/permission denied/i.test(String(r.error.message))) f.message = MSG.migracion5; return f; }
        return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.borrar };
      }).catch(function (e) { return fail(e, MSG.borrar); });
  }
  /* F7.4 · Cambiar el estado (solo esa columna se puede modificar). */
  function setStatus(goalId, status) {
    if (!STATUS[status]) return Promise.resolve({ ok: false, message: MSG.estado });
    return Promise.resolve().then(function () { return db().from('savings_goals').update({ status: status }).eq('id', goalId).select('id'); })
      .then(function (r) { if (r.error) { var f = fail(r.error, MSG.estado); if (/permission/i.test(String(r.error.message))) f.message = MSG.migracion4; else if (/GOAL_ACCOUNT_OVERASSIGNED/.test(String(r.error.message))) f.message = MSG.reabrir; return f; } return (r.data || []).length ? { ok: true } : { ok: false, message: MSG.noExiste }; })
      .catch(function (e) { return fail(e, MSG.estado); });
  }

  global.Goals = Object.assign({ create: create, list: list, addContribution: addContribution, updateContribution: updateContribution, removeContribution: removeContribution, setStatus: setStatus }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
