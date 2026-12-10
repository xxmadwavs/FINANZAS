/* Simulador de gastos futuros · datos (window.Simulations). Acceso a Supabase; el cálculo está en simulador.js.
   · Escenarios: tabla public.simulations (sql/F14.1-simulador.sql), con RLS: solo los propios. Nunca se mezclan con movimientos.
   · Base real: movimientos de los últimos 6 meses completos (Movements.load con rango de fechas), abonos de intereses calculados
     (Savings.loadCalculatedIds) y patrimonio actual (Accounts.list). Solo lee: no crea ni cambia movimientos, cuentas ni saldos. */
(function (global) {
  'use strict';
  var TABLE = 'simulations', COLS = 'id,name,items,base_income,base_expense,created_at,updated_at', COLS2 = COLS + ',income_months';
  var FIXED = 'simulation_fixed_costs', FCOLS = 'id,name,amount,freq,pay_month,end_month,created_at';
  var has142 = true;   // ¿Ya se ejecutó sql/F14.2 (sueldo por mes y otros fijos)?
  var MSG = {
    red: 'No hay conexión con Supabase. Inténtalo de nuevo cuando vuelva la conexión.',
    tabla: 'Falta preparar el simulador en Supabase: ejecuta sql/F14.1-simulador.sql en el SQL Editor (solo una vez).',
    tabla142: 'Para guardar el sueldo de cada mes y otros gastos fijos, ejecuta sql/F14.2-simulador-sueldo-y-fijos.sql en Supabase (solo una vez).',
    limiteFijos: 'Has llegado al máximo de 50 gastos fijos del simulador.',
    limite: 'Has llegado al máximo de 50 escenarios. Borra alguno para crear otro.',
    general: 'No se ha podido completar la operación. Inténtalo de nuevo.',
    nombre: 'El nombre debe tener entre 1 y 60 caracteres.'
  };
  function db() { return global.Supa.client; }
  function fail(e) {
    var code = String((e && e.code) || ''), m = String((e && e.message) || '');
    var net = global.Supa && global.Supa.errorKind ? global.Supa.errorKind(e) === 'conexion' : e && e.name === 'TypeError';
    if (net) return { ok: false, network: true, message: MSG.red };
    if (code === 'PGRST205' || code === '42P01' || /simulations/.test(m) && /not find|does not exist/i.test(m)) return { ok: false, missingTable: true, message: MSG.tabla };
    if (/SIMULATION_LIMIT/.test(m)) return { ok: false, message: MSG.limite };
    if (/SIMULATION_FIXED_LIMIT/.test(m)) return { ok: false, message: MSG.limiteFijos };
    if (code === '23514' && /name_len/.test(m)) return { ok: false, message: MSG.nombre };
    return { ok: false, code: code, message: MSG.general };
  }
  function run(fn) { return Promise.resolve().then(fn).catch(fail); }
  // Sueldo por mes: solo claves 'AAAA-MM' con importes válidos (>= 0)
  function cleanMonths(o) {
    var out = {};
    if (o && typeof o === 'object' && !Array.isArray(o)) Object.keys(o).forEach(function (k) { var v = Number(o[k]); if (/^\d{4}-(0[1-9]|1[0-2])$/.test(k) && isFinite(v) && v >= 0) out[k] = Math.round(v * 100) / 100; });
    return out;
  }
  function row(r) { return { id: r.id, name: r.name, items: global.Simulator.cleanItems(r.items), baseIncome: r.base_income == null ? null : Number(r.base_income), baseExpense: r.base_expense == null ? null : Number(r.base_expense), incomeMonths: cleanMonths(r.income_months), updatedAt: r.updated_at }; }
  function missingCol(e) { return /42703|PGRST204/.test(String(e && e.code)) || /income_months/.test(String(e && e.message)); }
  function missingTable(e) { return /PGRST205|42P01/.test(String(e && e.code)); }
  function cols() { return has142 ? COLS2 : COLS; }
  // Con la columna nueva; si aún no existe (F14.2 sin ejecutar), sin ella
  function withCols(make) {
    return make(cols()).then(function (r) {
      if (r.error && has142 && missingCol(r.error)) { has142 = false; return make(COLS); }
      return r;
    });
  }

  function list() {
    return run(function () {
      return withCols(function (k) { return db().from(TABLE).select(k).order('created_at', { ascending: true }); }).then(function (r) {
        if (r.error) return fail(r.error);
        return { ok: true, items: (r.data || []).map(row), has142: has142 };
      });
    });
  }
  function create(name) {
    return run(function () {
      return withCols(function (k) { return db().from(TABLE).insert({ name: String(name || '').trim(), items: [] }).select(k).single(); }).then(function (r) {
        return r.error ? fail(r.error) : { ok: true, item: row(r.data) };
      });
    });
  }
  // changes: { name?, items?, baseIncome?, baseExpense? } (null = automático). Los conceptos se guardan ya validados.
  function update(id, changes) {
    return run(function () {
      var p = {};
      if ('name' in changes) p.name = String(changes.name || '').trim();
      if ('items' in changes) p.items = global.Simulator.cleanItems(changes.items);
      if ('baseIncome' in changes) p.base_income = changes.baseIncome;
      if ('baseExpense' in changes) p.base_expense = changes.baseExpense;
      if ('incomeMonths' in changes) { if (!has142) return { ok: false, message: MSG.tabla142 }; p.income_months = cleanMonths(changes.incomeMonths); }
      return withCols(function (k) { return db().from(TABLE).update(p).eq('id', id).select(k).single(); }).then(function (r) {
        return r.error ? fail(r.error) : { ok: true, item: row(r.data) };
      });
    });
  }
  function remove(id) {
    return run(function () {
      return db().from(TABLE).delete().eq('id', id).then(function (r) { return r.error ? fail(r.error) : { ok: true }; });
    });
  }

  /* ---------- Otros gastos fijos (F14.2): generales, para todos los escenarios ---------- */
  function frow(r) { return { id: r.id, name: r.name, amount: Number(r.amount), freq: r.freq, payMonth: r.pay_month == null ? null : +r.pay_month, end: r.end_month || null }; }
  function listFixed() {
    return run(function () {
      return db().from(FIXED).select(FCOLS).order('created_at', { ascending: true }).then(function (r) {
        if (r.error) return missingTable(r.error) ? { ok: true, items: [], missing: true } : fail(r.error);
        return { ok: true, items: (r.data || []).map(frow) };
      });
    });
  }
  function fixedRow(v) { return { name: v.name, amount: v.amount, freq: v.freq, pay_month: v.payMonth, end_month: v.end }; }
  function createFixed(v) {
    return run(function () {
      return db().from(FIXED).insert(fixedRow(v)).select(FCOLS).single().then(function (r) { return r.error ? fail(r.error) : { ok: true, item: frow(r.data) }; });
    });
  }
  function updateFixed(id, v) {
    return run(function () {
      return db().from(FIXED).update(fixedRow(v)).eq('id', id).select(FCOLS).single().then(function (r) { return r.error ? fail(r.error) : { ok: true, item: frow(r.data) }; });
    });
  }
  function removeFixed(id) {
    return run(function () { return db().from(FIXED).delete().eq('id', id).then(function (r) { return r.error ? fail(r.error) : { ok: true }; }); });
  }

  /* Base real: { ok, base (o null si no hay datos), series, worth, range, recs (recurrencias), recsOk } */
  function loadBase() {
    var A = global.Accounts, S = global.Savings, M = global.Movements, Sim = global.Simulator;
    var today = A.today(), rg = Sim.baseRange(today);
    var from = rg.from + '-01', to = S.monthEnd(rg.to);
    var R = global.Recurrences;
    return Promise.all([M.load(null, null, { filters: { from: from, to: to } }), S.loadCalculatedIds(), A.list(),
      R && R.list ? R.list().catch(function () { return { ok: false }; }) : Promise.resolve({ ok: false })]).then(function (r) {
      if (!r[0].ok) return { ok: false, network: !!r[0].network, message: r[0].network ? MSG.red : r[0].message };
      var series = S.byMonth(r[0].items, today, r[1].ids || {}, rg.from, rg.to);
      var worth = r[2].ok ? global.AccountsOverview.summarize(r[2].data || []).total : null;
      return { ok: true, base: Sim.baseFrom(series), series: series, worth: worth, range: rg, recs: r[3].ok ? (r[3].data || []) : [], recsOk: !!r[3].ok };
    }, function (e) { return fail(e); });
  }

  global.Simulations = { messages: MSG, list: list, create: create, update: update, remove: remove, loadBase: loadBase,
    listFixed: listFixed, createFixed: createFixed, updateFixed: updateFixed, removeFixed: removeFixed, has142: function () { return has142; } };
})(typeof window !== 'undefined' ? window : globalThis);
