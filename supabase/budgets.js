/* Presupuestos (F9.1): window.Budgets. Reglas, gasto del mes y acceso a Supabase. No pinta pantallas.
   · Un presupuesto es un límite de gasto MENSUAL: 'total' (todos los gastos) o 'categoria' (una categoría de gastos).
     Se aplica a cada mes natural desde start_date (día 1) hasta end_date (último día del mes) o sin fin.
   · Sin duplicados: un único total y uno por categoría en cada mes. Para cambiar el límite a partir de un mes, se cierra el anterior
     (fecha de fin) y se crea otro. Supabase (SQL «F9.1-presupuestos») vuelve a comprobarlo todo.
   · Gasto de un mes: solo gastos reales registrados (confirmados, con fecha hasta hoy). No cuentan transferencias entre cuentas, ingresos
     ni intereses. El total suma cada gasto UNA vez (también los que no tienen categoría); cada presupuesto de categoría suma solo los suyos.
     Los presupuestos de categoría no se suman al total: son límites que se miden sobre los mismos gastos, no gasto adicional.
   · No crea ni cambia movimientos, cuentas ni saldos. */
(function (global) {
  'use strict';

  var NAME_MAX = 60;
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function cents(n) { return Math.round(Number(n) * 100); }
  function eur(c) { return c / 100; }
  function fold(s) { return String(s == null ? '' : s).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }

  /* Meses como 'AAAA-MM' */
  function monthKey(year, month0) { return year + '-' + pad(month0 + 1); }
  function validMonth(k) { var m = /^(\d{4})-(\d{2})$/.exec(String(k || '')); return !!m && +m[1] >= 1900 && +m[1] <= 2200 && +m[2] >= 1 && +m[2] <= 12; }
  function firstDay(k) { return k + '-01'; }
  function lastDay(k) { var p = k.split('-'); return k + '-' + pad(new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate()); }
  function startKey(b) { return String(b.start_date || '').slice(0, 7); }
  function endKey(b) { return b.end_date ? String(b.end_date).slice(0, 7) : null; }

  /* ¿Se aplica el presupuesto en el mes k? */
  function covers(b, k) { return !!b && startKey(b) <= k && (!endKey(b) || endKey(b) >= k); }
  /* Estado respecto al mes de hoy: 'activo' | 'programado' (empieza más adelante) | 'finalizado' */
  function status(b, todayIso) {
    var k = String(todayIso).slice(0, 7);
    return startKey(b) > k ? 'programado' : endKey(b) && endKey(b) < k ? 'finalizado' : 'activo';
  }
  function sameTarget(a, b) { return (a.scope || 'total') === (b.scope || 'total') && (a.category_id || null) === (b.category_id || null); }
  function overlaps(a, b) { return startKey(a) <= (endKey(b) || '9999-12') && startKey(b) <= (endKey(a) || '9999-12'); }

  /* Formulario. i: { scope, categoryId, name, amount (texto), start ('AAAA-MM'), end ('AAAA-MM' o '') }
     budgets: los del usuario; cats: sus categorías; editing: el que se edita (o null). Al editar no cambian el tipo ni la categoría. */
  function validate(i, budgets, cats, editing, parseAmount) {
    var errors = {}, v = {};
    v.scope = editing ? editing.scope : i.scope;
    v.category_id = editing ? (editing.category_id || null) : v.scope === 'categoria' ? (i.categoryId || null) : null;
    if (v.scope !== 'total' && v.scope !== 'categoria') errors.scope = 'Elige si es el límite total del mes o el de una categoría.';
    else if (v.scope === 'categoria' && !editing) {
      var c = (cats || []).filter(function (x) { return x.id === v.category_id; })[0];
      if (!c) errors.category = 'Elige una categoría de gastos.';
      else if (c.kind !== 'gasto') errors.category = 'Solo se pueden presupuestar categorías de gastos.';
      else if (c.is_archived) errors.category = 'La categoría está archivada. Restáurala en Categorías para poder usarla.';
    }
    var name = String(i.name || '').trim().replace(/\s+/g, ' ');
    if (name.length > NAME_MAX) errors.name = 'Máximo ' + NAME_MAX + ' caracteres.'; else v.name = name || null;
    var a = parseAmount(i.amount);
    if (a.error === 'empty') errors.amount = 'Introduce el límite mensual.';
    else if (a.error === 'format') errors.amount = 'Introduce un importe válido, por ejemplo 400 o 1.250,50.';
    else if (a.error === 'range') errors.amount = 'El importe es demasiado grande.';
    else if (!(a.value > 0)) errors.amount = 'El límite debe ser mayor que 0.';
    else v.amount = a.value;
    if (!validMonth(i.start)) errors.start = 'Elige el mes de inicio.'; else v.start_date = firstDay(i.start);
    if (i.end) {
      if (!validMonth(i.end)) errors.end = 'Elige un mes de fin válido o déjalo vacío.';
      else if (validMonth(i.start) && i.end < i.start) errors.end = 'El mes de fin no puede ser anterior al de inicio.';
      else v.end_date = lastDay(i.end);
    } else v.end_date = null;
    if (!errors.scope && !errors.category && !errors.start && !errors.end) {
      var clash = (budgets || []).filter(function (b) { return (!editing || b.id !== editing.id) && sameTarget(b, v) && overlaps(b, v); })[0];
      if (clash) errors.start = 'Ya hay un presupuesto ' + (v.scope === 'total' ? 'total' : 'de esta categoría') + ' para esos meses (' + rangeText(clash) +
        '). Para cambiar el límite desde un mes, cierra el anterior poniéndole un mes de fin y crea uno nuevo.';
    }
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }
  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  function monthText(k) { var p = k.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
  function rangeText(b) { var s = startKey(b), e = endKey(b); return e ? (s === e ? monthText(s) : 'de ' + monthText(s) + ' a ' + monthText(e)) : 'todos los meses desde ' + monthText(s); }
  /* Fijo: sin mes de fin, se repite cada mes con el mismo límite */
  function fixed(b) { return !!b && !b.end_date; }

  /* ¿Cuenta este movimiento como gasto real del mes k? Motivo si no: null (cuenta) | 'pendiente' | 'futuro' | 'fuera' (no es gasto o es de otro mes).
     Solo type 'gasto' confirmados con fecha dentro del mes y no posterior a hoy. Transferencias, ingresos e intereses no cuentan. */
  function why(x, k, todayIso) {
    if (!x || x.type !== 'gasto' || !x.date || x.date < firstDay(k) || x.date > lastDay(k)) return 'fuera';
    if (x.pending) return 'pendiente';
    if (x.date > todayIso) return 'futuro';
    return null;
  }
  /* Gasto real de un mes. items: de Movements.build. Devuelve { total, byCat: { categoryId: € }, none (sin categoría), count, skipped: { pendiente, futuro } }. */
  function spent(items, k, todayIso) {
    var t = 0, none = 0, by = {}, n = 0, sk = { pendiente: 0, futuro: 0 };
    (items || []).forEach(function (x) {
      var w = why(x, k, todayIso);
      if (w === 'fuera') return;
      if (w) { sk[w]++; return; }
      var c = cents(Math.abs(x.amount)); t += c; n++;
      if (x.categoryId) by[x.categoryId] = (by[x.categoryId] || 0) + c; else none += c;
    });
    var out = {}; Object.keys(by).forEach(function (id) { out[id] = eur(by[id]); });
    return { total: eur(t), byCat: out, none: eur(none), count: n, skipped: sk };
  }
  /* ¿Forma parte este gasto del presupuesto b? El total: todos los gastos; uno de categoría: solo los de su categoría. */
  function belongs(b, x) { return b.scope === 'total' || (!!x.categoryId && x.categoryId === b.category_id); }
  /* Gastos que forman el presupuesto b en el mes k (los más recientes primero), su suma y los que no cuentan todavía.
     La suma coincide siempre con usage(b, spent(...)).spent. */
  function detail(b, items, k, todayIso) {
    var list = [], t = 0, sk = { pendiente: 0, futuro: 0 };
    if (!b || !covers(b, k)) return { items: [], total: 0, skipped: sk };
    (items || []).forEach(function (x) {
      var w = why(x, k, todayIso);
      if (w === 'fuera' || !belongs(b, x)) return;
      if (w) { sk[w]++; return; }
      list.push(x); t += cents(Math.abs(x.amount));
    });
    list.sort(function (a, c) { return a.date < c.date ? 1 : a.date > c.date ? -1 : cents(c.amount) - cents(a.amount); });
    return { items: list, total: eur(t), skipped: sk };
  }
  /* Seguimiento de un presupuesto con el gasto del mes s:
     { limit, spent, remaining (límite − gastado; negativo si se supera), excess (≥ 0), pct (gastado / límite × 100; null si no hay límite válido),
       bar (0–100), state ('dentro' | 'superado' | 'sin-limite') }. Sin presupuesto: null. */
  function usage(b, s) {
    if (!b) return null;
    var lim = cents(b.amount), used = cents(b.scope === 'total' ? s.total : (s.byCat[b.category_id] || 0));
    if (!isFinite(lim)) lim = 0;
    var valid = lim > 0, pct = valid ? Math.round(used / lim * 1000) / 10 : null;
    if (valid && used < lim && pct >= 100) pct = 99.9;   // por debajo del límite nunca se muestra «100 %»
    if (valid && used > lim && pct <= 100) pct = 100.1;  // y por encima, nunca «100 %» o menos
    return { limit: eur(lim), spent: eur(used), remaining: eur(lim - used), excess: eur(Math.max(0, used - lim)), pct: pct,
      bar: valid ? Math.min(100, pct) : (used > 0 ? 100 : 0), over: used > lim, state: !valid ? 'sin-limite' : used > lim ? 'superado' : 'dentro' };
  }
  /* Presupuestos que se aplican en el mes k: { total, cats: [...] } (cats ordenadas por nombre de categoría) */
  function forMonth(budgets, k, cats) {
    var name = {}; (cats || []).forEach(function (c) { name[c.id] = c.name; });
    var list = (budgets || []).filter(function (b) { return covers(b, k); });
    return { total: list.filter(function (b) { return b.scope === 'total'; })[0] || null,
      cats: list.filter(function (b) { return b.scope === 'categoria'; }).sort(function (a, b) { var x = fold(name[a.category_id]), y = fold(name[b.category_id]); return x < y ? -1 : x > y ? 1 : 0; }) };
  }
  /* Todos los presupuestos separados por estado, los más recientes primero */
  function byStatus(budgets, todayIso) {
    var out = { activo: [], programado: [], finalizado: [] };
    (budgets || []).forEach(function (b) { out[status(b, todayIso)].push(b); });
    Object.keys(out).forEach(function (k) { out[k].sort(function (a, b) { return a.scope !== b.scope ? (a.scope === 'total' ? -1 : 1) : a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : 0; }); });
    return out;
  }

  var pure = { NAME_MAX: NAME_MAX, monthKey: monthKey, firstDay: firstDay, lastDay: lastDay, startKey: startKey, endKey: endKey, covers: covers, status: status,
    validate: validate, spent: spent, why: why, belongs: belongs, detail: detail, usage: usage, forMonth: forMonth, byStatus: byStatus, rangeText: rangeText, fixed: fixed, monthText: monthText };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.Budgets = pure; return; }

  /* ---------- Datos ---------- */
  var MSG = {
    red: 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    solape: 'Ya hay un presupuesto igual (total o de esa categoría) en alguno de esos meses. Cierra el anterior con un mes de fin y crea uno nuevo. No se ha guardado nada.',
    categoria: 'La categoría no existe, no es de gastos o está archivada. No se ha guardado nada.',
    bloqueado: 'El tipo y la categoría de un presupuesto no se cambian: ciérralo y crea otro. No se ha guardado nada.',
    reglas: 'Los datos no cumplen las reglas (importe mayor que 0 y meses válidos). No se ha guardado nada.',
    migracion: 'Falta ejecutar el SQL «F9.1-presupuestos» en Supabase. No se ha guardado nada.',
    noExiste: 'El presupuesto ya no existe. Recarga la página.',
    generico: 'No se ha podido guardar. No se ha cambiado nada.'
  };
  function fail(e) {
    var m = String((e && e.message) || e || ''), code = (e && e.code) || '', net = false;
    try { net = !!(global.Supa && global.Supa.errorKind && global.Supa.errorKind(e) === 'conexion'); } catch (x) {}
    var message = net ? MSG.red : /BUDGET_OVERLAP/.test(m) ? MSG.solape : /BUDGET_CATEGORY/.test(m) ? MSG.categoria : /BUDGET_SCOPE_LOCKED/.test(m) ? MSG.bloqueado
      : /PGRST20[45]|42P01|42703|permission denied/.test(m + ' ' + code) ? MSG.migracion : code === '23514' ? MSG.reglas
      : code === '23502' ? 'Tu tabla «budgets» de antes tiene una columna obligatoria que la app no rellena (' + (m.match(/column "([^"]+)"/) || [, '?'])[1] + '). No se ha guardado nada.'
      : code === '42501' || /row-level security/.test(m) ? 'Supabase no permite guardar: revisa las reglas de seguridad de «budgets» (ejecuta F9.1). No se ha guardado nada.'
      : MSG.generico + (code || m ? ' (' + [code, m].filter(Boolean).join(': ').slice(0, 160) + ')' : '');
    if (!net) try { console.error('[Presupuestos] Error de Supabase:', e); } catch (x) {}
    return { ok: false, message: message, network: net, error: e };
  }
  function db() { if (!global.Supa || !global.Supa.client) throw new Error('Supabase sin configurar'); return global.Supa.client; }
  function one(q) { return Promise.resolve().then(q).then(function (r) { if (r.error) return fail(r.error); return (r.data || []).length ? { ok: true, row: r.data[0] } : { ok: false, message: MSG.noExiste }; }).catch(fail); }
  var COLS = 'id,scope,category_id,name,amount,period,start_date,end_date,created_at,updated_at';

  /* Si falta la tabla, { ok: true, data: [], missing: true }: la sección avisa en lugar de dar error. */
  function list() {
    return Promise.resolve().then(function () { return db().from('budgets').select(COLS).order('start_date', { ascending: false }); }).then(function (r) {
      if (r.error) return /PGRST205|42P01|42703|PGRST204/.test(String(r.error.code)) ? { ok: true, data: [], missing: true } : fail(r.error);
      return { ok: true, data: (r.data || []).filter(function (b) { return b.scope === 'total' || b.scope === 'categoria'; }).map(function (b) { b.amount = Number(b.amount); return b; }) };
    }).catch(fail);
  }
  function create(v) {
    return one(function () { return db().from('budgets').insert({ scope: v.scope, category_id: v.category_id, name: v.name, amount: v.amount, period: 'mensual', start_date: v.start_date, end_date: v.end_date }).select(COLS); });
  }
  function update(id, v) { return one(function () { return db().from('budgets').update({ name: v.name, amount: v.amount, start_date: v.start_date, end_date: v.end_date }).eq('id', id).select(COLS); }); }

  /* Elimina un presupuesto (y, en Supabase, sus avisos registrados). No toca movimientos ni saldos. */
  function remove(id) {
    return Promise.resolve().then(function () { return db().from('budgets').delete().eq('id', id).select('id'); }).then(function (r) {
      if (r.error) { var f = fail(r.error); if (/permission denied|42501/.test(String(r.error.message) + ' ' + r.error.code)) f.message = 'Falta ejecutar el SQL «F9.5-eliminar-presupuestos» en Supabase. No se ha eliminado nada.'; return f; }
      return (r.data || []).length ? { ok: true } : { ok: false, message: 'No se ha eliminado: falta ejecutar el SQL «F9.5-eliminar-presupuestos» en Supabase o el presupuesto ya no existe.' };
    }).catch(fail);
  }
  global.Budgets = Object.assign({ list: list, create: create, update: update, remove: remove, MSG: MSG }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
