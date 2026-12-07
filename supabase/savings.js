/* Resumen de ahorros (F7.1): window.Savings. Reglas del ahorro; no pinta nada ni accede a la red (los datos los carga ahorros-ui.js).
   · Ahorro de un periodo = Ingresos − Gastos de ese periodo, con los movimientos de Movements.build (libro account_ledger de Supabase).
       – Transferencias: fuera (mueven dinero entre cuentas propias; no son ingreso ni gasto).
       – Pendientes: fuera (no han ocurrido; tampoco suman al saldo).
       – Gastos con fecha futura (previstos): fuera hasta que llegue su fecha.
       – Intereses cobrados (ingreso «Intereses bancarios» de un abono real o registrado a mano): DENTRO, como ingreso.
       – Abonos de intereses «calculados» por la web (F6.4, sin confirmar con el extracto): fuera; se informan aparte.
       – Intereses estimados: nunca son movimientos, así que no pueden entrar.
   · El ahorro de un periodo NO es el dinero acumulado en las cuentas: ese sale de los saldos (AccountsOverview.summarize, F4).
   · Porcentaje de ahorro = ahorro / ingresos × 100; null si no hay ingresos (no se puede calcular).
   · Meses y años: solo desde el primer movimiento registrado hasta hoy. Un mes sin movimientos sale con count 0 (no se inventa nada antes).
   Importes en céntimos enteros para que las sumas cuadren. */
(function (global) {
  'use strict';

  function cents(n) { return Math.round(Number(n) * 100); }
  function eur(c) { return c / 100; }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function shiftMonth(key, n) { var p = key.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1); }
  function monthsBetween(a, b) { var out = []; for (var k = a; k <= b; k = shiftMonth(k, 1)) out.push(k); return out; }
  function monthEnd(key) { var p = key.split('-'); return key + '-' + pad(new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate()); }

  /* ¿Cuenta este movimiento para el ahorro? Devuelve el motivo si no cuenta. calcIds: { movementId: true } de los abonos calculados. */
  function reason(x, todayIso, calcIds) {
    if (!x) return 'otro';
    if (x.type === 'transferencia') return 'transferencia';
    if (x.pending) return 'pendiente';
    if (x.date > todayIso) return 'futuro';
    if (x.type === 'ingreso' && x.interest && x.id && calcIds && calcIds[x.id]) return 'calculado';
    if (x.type !== 'ingreso' && x.type !== 'gasto') return 'otro';
    return null;
  }

  /* Suma de una lista de movimientos (ya filtrada por fechas). */
  function total(items, todayIso, calcIds) {
    var t = { income: 0, expense: 0, interest: 0, count: 0, transfers: 0, transferred: 0, pending: 0, future: 0, calculated: 0, calculatedAmount: 0 };
    (items || []).forEach(function (x) {
      var r = reason(x, todayIso, calcIds), a = cents(x.amount);
      if (r === 'transferencia') { t.transfers++; t.transferred += a; return; }
      if (r === 'pendiente') { t.pending++; return; }
      if (r === 'futuro') { t.future++; return; }
      if (r === 'calculado') { t.calculated++; t.calculatedAmount += a; return; }
      if (r) return;
      t.count++;
      if (x.type === 'ingreso') { t.income += a; if (x.interest) t.interest += a; } else t.expense += a;
    });
    var s = t.income - t.expense;
    return { income: eur(t.income), expense: eur(t.expense), saving: eur(s), interest: eur(t.interest), rate: t.income > 0 ? s / t.income * 100 : null,
      count: t.count, transfers: t.transfers, transferred: eur(t.transferred), pending: t.pending, future: t.future, calculated: t.calculated, calculatedAmount: eur(t.calculatedAmount),
      _c: { income: t.income, expense: t.expense, saving: s } };
  }
  function inRange(x, from, to) { return (!from || x.date >= from) && (!to || x.date <= to); }
  function between(items, from, to) { return (items || []).filter(function (x) { return inRange(x, from, to); }); }

  /* Primer mes con movimientos que cuentan (o null). Nada anterior se muestra. */
  function firstMonth(items, todayIso, calcIds) {
    var f = null;
    (items || []).forEach(function (x) { if (!reason(x, todayIso, calcIds) && (!f || x.date < f)) f = x.date; });
    return f ? f.slice(0, 7) : null;
  }

  /* Serie mensual continua entre fromKey y toKey (recortada al primer mes con datos y al mes de hoy). acc = ahorro acumulado desde el primer mes. */
  function byMonth(items, todayIso, calcIds, fromKey, toKey) {
    var first = firstMonth(items, todayIso, calcIds), cur = todayIso.slice(0, 7);
    if (!first) return [];
    var lo = fromKey && fromKey > first ? fromKey : first, hi = toKey && toKey < cur ? toKey : cur;
    if (lo > hi) return [];
    var g = {};
    (items || []).forEach(function (x) { var k = String(x.date).slice(0, 7); (g[k] = g[k] || []).push(x); });
    var run = 0;
    monthsBetween(first, lo).slice(0, -1).forEach(function (k) { run += total(g[k], todayIso, calcIds)._c.saving; });   // lo ahorrado antes del primer mes mostrado
    return monthsBetween(lo, hi).map(function (k) {
      var t = total(g[k], todayIso, calcIds); run += t._c.saving;
      return Object.assign({ key: k, empty: t.count === 0, accumulated: eur(run) }, t);
    });
  }
  function byYear(items, todayIso, calcIds) {
    var first = firstMonth(items, todayIso, calcIds);
    if (!first) return [];
    var out = [];
    for (var y = +first.slice(0, 4); y <= +todayIso.slice(0, 4); y++) {
      var from = y + '-01-01', to = y + '-12-31', t = total(between(items, from, to), todayIso, calcIds);
      out.push(Object.assign({ key: String(y), partial: y === +todayIso.slice(0, 4) || String(y) === first.slice(0, 4) && first.slice(5) !== '01' }, t));
    }
    return out;
  }

  /* Rango del periodo elegido. f = { scope: 'mes'|'anio'|'rango'|'todo', year, month (0-11), from, to } */
  function periodRange(f) {
    f = f || {};
    if (f.scope === 'mes') { var k = f.year + '-' + pad(f.month + 1); return { from: k + '-01', to: monthEnd(k) }; }
    if (f.scope === 'anio') return { from: f.year + '-01-01', to: f.year + '-12-31' };
    if (f.scope === 'rango') return { from: f.from || null, to: f.to || null };
    return { from: null, to: null };
  }

  /* Ids de los movimientos que son abonos de intereses «calculados» por la web (interest_payments.origin = 'calculado'): { ok, ids }.
     Única consulta de datos de este módulo; la usan Ahorros e Inicio. Sin la tabla de intereses no hay calculados (ok, ids vacío). Nunca lanza. */
  function loadCalculatedIds() {
    return Promise.resolve().then(function () {
      return global.Supa.client.from('interest_payments').select('movement_id').eq('origin', 'calculado').limit(5000);
    }).then(function (r) {
      if (r.error) return { ok: /interest_payments|PGRST205|42P01/.test(String(r.error.code) + r.error.message) ? true : false, ids: {} };
      var ids = {}; (r.data || []).forEach(function (x) { ids[x.movement_id] = true; }); return { ok: true, ids: ids };
    }).catch(function () { return { ok: false, ids: {} }; });
  }

  var api = { loadCalculatedIds: loadCalculatedIds, reason: reason, total: total, between: between, firstMonth: firstMonth, byMonth: byMonth, byYear: byYear, periodRange: periodRange, shiftMonth: shiftMonth, monthEnd: monthEnd };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Savings = api;
})(typeof window !== 'undefined' ? window : globalThis);
