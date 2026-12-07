/* Ingresos y gastos recurrentes (F10.1): window.Recurrences. Reglas, próximas fechas y acceso a Supabase. No pinta pantallas.
   · Una recurrencia es la CONFIGURACIÓN de un movimiento que se repite (recurring_movements). No es un movimiento: no aparece en
     Movimientos, no cambia saldos y no cuenta como ingreso o gasto en ningún resumen. Las fechas que muestra son una previsión.
   · Frecuencias: semanal, cada 2 semanas, mensual, cada 2 meses, trimestral, semestral y anual. En las mensuales y mayores, si el día
     de inicio no existe en un mes (29–31), se usa el último día de ese mes (31 ene → 28/29 feb → 31 mar).
   · Sin duplicados: cada apertura del formulario genera una referencia única (client_ref); si el envío llega dos veces, Supabase
     solo guarda uno y la app recupera el ya guardado. */
(function (global) {
  'use strict';

  var FREQ = [
    { id: 'semanal', label: 'Semanal', days: 7 }, { id: 'quincenal', label: 'Cada 2 semanas', days: 14 },
    { id: 'mensual', label: 'Mensual', months: 1 }, { id: 'bimestral', label: 'Cada 2 meses', months: 2 },
    { id: 'trimestral', label: 'Trimestral', months: 3 }, { id: 'semestral', label: 'Semestral', months: 6 }, { id: 'anual', label: 'Anual', months: 12 }];
  var NAME_MAX = 80;
  /* Sugerencias para rellenar el formulario más rápido (F10.4). Solo proponen un NOMBRE y, si ya tienes una categoría que encaje,
     esa categoría. Nunca proponen importes, fechas ni crean nada: no son registros. «cats»: nombres de categoría que encajan, por orden. */
  var SUGGESTIONS = {
    gasto: [{ name: 'Alquiler', cats: ['alquiler', 'vivienda'] }, { name: 'Suscripción', cats: ['suscripciones', 'suscripcion'] },
      { name: 'Seguro', cats: ['seguros', 'seguro'] }, { name: 'Cuota', cats: ['cuotas', 'cuota'] }],
    ingreso: [{ name: 'Ingresos profesionales', cats: ['ingresos profesionales', 'nomina', 'salario'] }, { name: 'Otros ingresos periódicos', cats: ['otros ingresos'] }]
  };
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fold(s) { return String(s == null ? '' : s).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' '); }
  function freq(id) { return FREQ.filter(function (f) { return f.id === id; })[0] || null; }
  function iso(y, m0, d) { var t = new Date(Date.UTC(y, m0, d)); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); }
  function parts(s) { var p = String(s).split('-'); return [+p[0], +p[1] - 1, +p[2]]; }
  function lastDay(y, m0) { return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate(); }
  function isProtected(c) { return !!c && c.kind === 'ingreso' && fold(c.name) === 'intereses bancarios'; }

  /* Categoría tuya (activa, del tipo correcto) que encaja con una sugerencia, o null si no tienes ninguna: no se inventa. */
  function suggestCategory(sug, type, cats) {
    if (!sug) return null;
    var act = (cats || []).filter(function (c) { return c.kind === type && !c.is_archived && !isProtected(c); });
    for (var i = 0; i < sug.cats.length; i++) {
      var hit = act.filter(function (c) { return fold(c.name) === sug.cats[i]; })[0];
      if (hit) return hit;
    }
    return null;
  }
  function suggestion(type, name) { return (SUGGESTIONS[type] || []).filter(function (x) { return x.name === name; })[0] || null; }

  /* Fecha n.º n (0 = la de inicio) */
  function nth(r, n) {
    var f = freq(r.frequency), p = parts(r.start_date);
    if (!f) return null;
    if (f.days) return iso(p[0], p[1], p[2] + n * f.days);
    var m = p[1] + n * f.months, y = p[0] + Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return iso(y, m, Math.min(p[2], lastDay(y, m)));
  }
  /* Próximas fechas desde fromIso (incluida), sin pasar de end_date. Máximo count. */
  function upcoming(r, fromIso, count) {
    var out = [], f = freq(r.frequency);
    if (!f || !r.start_date) return out;
    var n = 0;
    if (fromIso > r.start_date) {   // salto aproximado para no recorrer años de fechas pasadas
      var a = parts(r.start_date), b = parts(fromIso);
      n = f.days ? Math.max(0, Math.floor((Date.UTC(b[0], b[1], b[2]) - Date.UTC(a[0], a[1], a[2])) / 864e5 / f.days) - 1)
        : Math.max(0, Math.floor(((b[0] - a[0]) * 12 + b[1] - a[1]) / f.months) - 1);
    }
    for (var guard = 0; out.length < (count || 1) && guard < 5000; guard++, n++) {
      var d = nth(r, n);
      if (r.end_date && d > r.end_date) break;
      if (d >= fromIso) out.push(d);
    }
    return out;
  }
  /* Estado para mostrar: 'activo' | 'pausado' | 'finalizado' (ya no tiene más fechas) | 'programado' (empieza más adelante) */
  function state(r, todayIso) {
    if (r.status === 'pausado') return 'pausado';
    if (r.end_date && (r.end_date <= todayIso || !upcoming(r, todayIso, 1).length)) return 'finalizado';   // finalizada (hoy o antes)
    return r.start_date > todayIso ? 'programado' : 'activo';
  }

  /* Formulario. i: { name, type, amount (texto), accountId, categoryId, frequency, start, end, status }. accounts: las del usuario; cats: sus categorías.
     editing: la recurrencia que se edita (o null). Al editar se puede cambiar todo, también el tipo (F10.5); se aceptan su cuenta y su
     categoría aunque ahora estén archivadas, pero la categoría siempre tiene que ser del tipo elegido. */
  function validate(i, accounts, cats, parseAmount, parseDate, editing) {
    var errors = {}, v = {};
    var name = String(i.name || '').trim().replace(/\s+/g, ' ');
    if (!name) errors.name = 'Ponle un nombre, por ejemplo «Alquiler» o «Nómina».'; else if (name.length > NAME_MAX) errors.name = 'Máximo ' + NAME_MAX + ' caracteres.'; else v.name = name;
    if (i.type !== 'ingreso' && i.type !== 'gasto') errors.type = 'Elige si es un ingreso o un gasto.'; else v.type = i.type;
    var a = parseAmount(i.amount);
    if (a.error === 'empty') errors.amount = 'Introduce el importe.';
    else if (a.error === 'format') errors.amount = 'Introduce un importe válido, por ejemplo 750 o 1.250,50.';
    else if (a.error === 'range') errors.amount = 'El importe es demasiado grande.';
    else if (!(a.value > 0)) errors.amount = 'El importe tiene que ser mayor que 0.';
    else v.amount = a.value;
    var acc = (accounts || []).filter(function (x) { return x.id === i.accountId; })[0];
    if (!acc) errors.account = 'Elige una cuenta.'; else if ((acc.is_archived || acc.isArchived) && !(editing && editing.account_id === acc.id)) errors.account = 'La cuenta está archivada. Elige una cuenta activa.'; else v.account_id = acc.id;
    v.category_id = null;
    if (i.categoryId) {
      var c = (cats || []).filter(function (x) { return x.id === i.categoryId; })[0];
      if (!c) errors.category = 'La categoría no existe.';
      else if (v.type && c.kind !== v.type) errors.category = 'La categoría tiene que ser de ' + (v.type === 'gasto' ? 'gastos' : 'ingresos') + '.';
      else if (c.is_archived && !(editing && editing.category_id === c.id)) errors.category = 'La categoría está archivada. Elige otra o restáurala en Categorías.';
      else if (isProtected(c)) errors.category = '«Intereses bancarios» no se usa aquí: los intereses tienen su propio registro.';
      else v.category_id = c.id;
    }
    if (!freq(i.frequency)) errors.frequency = 'Elige cada cuánto se repite.'; else v.frequency = i.frequency;
    var s = parseDate(i.start, true);
    if (s.error) errors.start = 'Introduce la fecha de inicio.'; else v.start_date = s.value;
    v.end_date = null;
    if (String(i.end || '').trim()) {
      var e = parseDate(i.end, true);
      if (e.error) errors.end = 'Introduce una fecha válida o déjala vacía.';
      else if (v.start_date && e.value < v.start_date) errors.end = 'La fecha de fin no puede ser anterior a la de inicio.';
      else v.end_date = e.value;
    }
    v.amount_variable = !!i.variable;
    if (editing) { if (i.status !== 'activo' && i.status !== 'pausado') errors.status = 'Elige activa o pausada.'; else v.status = i.status; }
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }
  function uuid() {
    try { if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID(); } catch (x) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) { var r = Math.random() * 16 | 0; return (ch === 'x' ? r : (r & 3 | 8)).toString(16); });
  }

  var pure = { FREQ: FREQ, NAME_MAX: NAME_MAX, SUGGESTIONS: SUGGESTIONS, suggestCategory: suggestCategory, suggestion: suggestion, freq: freq, nth: nth, upcoming: upcoming, state: state, validate: validate, isProtected: isProtected, uuid: uuid };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.Recurrences = pure; return; }

  /* ---------- Datos ---------- */
  var MSG = {
    red: 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo. Puedes volver a pulsar «Crear»: no se duplicará.',
    migracion: 'Falta ejecutar el SQL «F10.1-recurrencias» en Supabase. No se ha guardado nada.',
    cuenta: 'La cuenta no existe o está archivada. No se ha guardado nada.',
    categoria: 'La categoría no existe, no corresponde al tipo, está archivada o es «Intereses bancarios». No se ha guardado nada.',
    reglas: 'Los datos no cumplen las reglas (importe mayor que 0, fechas y frecuencia válidas). No se ha guardado nada.',
    bloqueado: 'En esta versión solo se puede pausar o reanudar una recurrencia. No se ha cambiado nada.',
    noExiste: 'La recurrencia ya no existe. Recarga la página.',
    generico: 'No se ha podido guardar. No se ha cambiado nada.'
  };
  function fail(e) {
    var m = String((e && e.message) || e || ''), code = (e && e.code) || '', net = false;
    try { net = !!(global.Supa && global.Supa.errorKind && global.Supa.errorKind(e) === 'conexion'); } catch (x) {}
    var message = net ? MSG.red : /RECURRENCE_ACCOUNT/.test(m) ? MSG.cuenta : /RECURRENCE_CATEGORY/.test(m) ? MSG.categoria : /RECURRENCE_LOCKED/.test(m) ? MSG.bloqueado
      : /PGRST20[45]|42P01|42703|permission denied/.test(m + ' ' + code) ? MSG.migracion : code === '23514' ? MSG.reglas
      : MSG.generico + (code || m ? ' (' + [code, m].filter(Boolean).join(': ').slice(0, 160) + ')' : '');
    if (!net) try { console.error('[Recurrencias] Error de Supabase:', e); } catch (x) {}
    return { ok: false, message: message, network: net, error: e };
  }
  function db() { if (!global.Supa || !global.Supa.client) throw new Error('Supabase sin configurar'); return global.Supa.client; }
  var BASE = 'id,name,type,amount,account_id,category_id,frequency,start_date,end_date,status,client_ref,created_at,updated_at';
  // «amount_variable» llega con el SQL F10.4; sin él, todo sigue funcionando como importe fijo
  var hasVar = true;
  function cols() { return BASE + (hasVar ? ',amount_variable' : ''); }
  function noVarColumn(e) { return hasVar && /amount_variable/.test(String(e && e.message)) && (hasVar = false, true); }
  function withVar(q) { return Promise.resolve().then(q).then(function (r) { return r.error && noVarColumn(r.error) ? q() : r; }); }
  function strip(o) { if (!hasVar) delete o.amount_variable; return o; }
  function norm(x) { x.amount = Number(x.amount); x.amount_variable = !!x.amount_variable; return x; }

  /* Si falta la tabla, { ok: true, data: [], missing: true }: la pestaña avisa en lugar de dar error. */
  function missingTable(e) { return /PGRST205|42P01|42703|PGRST204/.test(String(e && e.code)); }
  /* Lee de la vista de F10.2 (con la próxima fecha calculada en Supabase y el «hoy» de España). Sin F10.2, de la tabla (server: false).
     Si falta la tabla, { ok: true, data: [], missing: true }: la pestaña avisa en lugar de dar error. */
  function list() {
    function clean(rows) { return (rows || []).filter(function (x) { return x.type === 'ingreso' || x.type === 'gasto'; }).map(norm); }
    return withVar(function () { return db().from('recurring_movements_next').select(cols() + ',next_date,today').order('created_at', { ascending: false }); }).then(function (r) {
      if (!r.error) return { ok: true, data: clean(r.data), server: true };
      return withVar(function () { return db().from('recurring_movements').select(cols()).order('created_at', { ascending: false }); }).then(function (t) {
        if (t.error) return missingTable(t.error) ? { ok: true, data: [], missing: true } : fail(t.error);
        return { ok: true, data: clean(t.data), server: false };
      });
    }).catch(fail);
  }
  function byRef(ref) {
    return withVar(function () { return db().from('recurring_movements').select(cols()).eq('client_ref', ref).limit(1); }).then(function (r) {
      return r.error || !(r.data || []).length ? null : norm(r.data[0]);
    });
  }
  /* Crea una recurrencia (siempre activa). ref: la referencia del envío; si ya se guardó con ella, devuelve la guardada (duplicate: true). */
  function create(v, ref) {
    var row = { name: v.name, type: v.type, amount: v.amount, account_id: v.account_id, category_id: v.category_id, frequency: v.frequency,
      start_date: v.start_date, end_date: v.end_date, status: 'activo', client_ref: ref, amount_variable: !!v.amount_variable };
    return withVar(function () { return db().from('recurring_movements').insert(strip(Object.assign({}, row))).select(cols()); }).then(function (r) {
      if (!r.error) return { ok: true, row: norm((r.data || [])[0] || row) };
      if (r.error.code === '23505' || /recurring_movements_ref/.test(String(r.error.message))) {
        return byRef(ref).then(function (x) { return x ? { ok: true, row: x, duplicate: true } : fail(r.error); });
      }
      // Sin respuesta clara (p. ej. conexión cortada): puede que sí se guardara; se comprueba antes de decir que no
      if (/^(P0001|23514|23503|42501|PGRST)/.test(String(r.error.code || ''))) return fail(r.error);
      return Promise.resolve().then(function () { return byRef(ref); }).then(function (x) { return x ? { ok: true, row: x, duplicate: true } : fail(r.error); }, function () { return fail(r.error); });
    }).catch(function (e) {
      return Promise.resolve().then(function () { return byRef(ref); }).then(function (x) { return x ? { ok: true, row: x, duplicate: true } : fail(e); }, function () { return fail(e); });
    });
  }
  /* Edita una recurrencia (todo salvo el tipo). */
  function update(id, v) {
    var vals = { name: v.name, type: v.type, amount: v.amount, account_id: v.account_id, category_id: v.category_id, frequency: v.frequency, start_date: v.start_date, end_date: v.end_date, status: v.status, amount_variable: !!v.amount_variable };
    return withVar(function () { return db().from('recurring_movements').update(strip(Object.assign({}, vals))).eq('id', id).select(cols()); }).then(function (r) {
      if (r.error) { var f = fail(r.error); if (/permission denied|RECURRENCE_LOCKED/.test(String(r.error.message))) f.message = 'Falta ejecutar el SQL «F10.5-gestionar-recurrencias» en Supabase para poder cambiar el tipo (o F10.2 para editar). No se ha cambiado nada.'; return f; }
      return (r.data || []).length ? { ok: true, row: norm(r.data[0]) } : { ok: false, message: MSG.noExiste };
    }).catch(fail);
  }
  /* Finalizar: pone la fecha de fin (no antes del inicio). Lo confirmado se conserva; lo pendiente posterior lo cancela Supabase. */
  function finish(r, endIso) {
    if (!endIso || endIso < r.start_date) return Promise.resolve({ ok: false, message: 'La fecha de fin no puede ser anterior al inicio (' + r.start_date + ').' });
    return withVar(function () { return db().from('recurring_movements').update({ end_date: endIso }).eq('id', r.id).select(cols()); }).then(function (x) {
      if (x.error) return fail(x.error);
      return (x.data || []).length ? { ok: true, row: norm(x.data[0]) } : { ok: false, message: MSG.noExiste };
    }).catch(fail);
  }
  /* Aplica la configuración actual a los pendientes (includeEdited: también a los editados a mano). Necesita F10.5. */
  function refreshPending(id, includeEdited) {
    return Promise.resolve().then(function () { return db().rpc('refresh_recurrence_pending', { p_recurrence_id: id, p_include_edited: !!includeEdited }); }).then(function (r) {
      if (r.error) { var f = fail(r.error); if (/PGRST20|refresh_recurrence_pending/.test(String(r.error.message) + r.error.code)) f.message = 'Falta ejecutar el SQL «F10.5-gestionar-recurrencias» para aplicar los cambios a los pendientes editados.'; return f; }
      return { ok: true, count: r.data || 0 };
    }).catch(fail);
  }
  function setStatus(id, status) {
    return withVar(function () { return db().from('recurring_movements').update({ status: status }).eq('id', id).select(cols()); }).then(function (r) {
      if (r.error) return fail(r.error);
      return (r.data || []).length ? { ok: true, row: norm(r.data[0]) } : { ok: false, message: MSG.noExiste };
    }).catch(fail);
  }

  global.Recurrences = Object.assign({ hasVariable: function () { return hasVar; }, finish: finish, refreshPending: refreshPending, list: list, create: create, update: update, setStatus: setStatus, MSG: MSG }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
