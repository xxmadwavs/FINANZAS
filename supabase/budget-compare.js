/* Comparación mensual de presupuestos y gastos (F9.4): window.BudgetCompare. Solo cálculo; no pinta ni guarda nada.
   · Gasto real de cada mes: el de window.Budgets (gastos confirmados con fecha hasta hoy; sin transferencias entre cuentas,
     ingresos, intereses, pendientes ni futuros). Presupuestado: el presupuesto TOTAL que se aplica ese mes (no la suma de categorías);
     por categoría, el presupuesto de esa categoría. Se respetan las fechas de cada presupuesto.
   · No inventa datos: un mes sin ningún movimiento registrado tiene gasto null («sin movimientos»), no 0 €; un mes sin presupuesto
     tiene presupuesto null («sin presupuesto»), distinto de un presupuesto de 0 € (posible en tablas antiguas).
   · Los meses van desde el primero con movimientos o presupuestos hasta el mes en curso. Importes en céntimos para no perder exactitud. */
(function (global) {
  'use strict';

  function B() { return global.Budgets; }
  function cents(n) { return Math.round(Number(n) * 100); }
  function eur(c) { return c / 100; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function shift(k, n) { var p = k.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1); }

  /* Variación de a (anterior) a b (actual): { delta, pct (null si a no es > 0), dir: 'sube' | 'baja' | 'igual' } o null si falta alguno. */
  function variation(a, b) {
    if (a == null || b == null) return null;
    var ca = cents(a), cb = cents(b), d = cb - ca;
    return { delta: eur(d), pct: ca > 0 ? Math.round(d / ca * 1000) / 10 : null, dir: d > 0 ? 'sube' : d < 0 ? 'baja' : 'igual' };
  }
  /* Presupuesto frente a gasto: diferencia = presupuesto − gasto (negativa si se supera); % = gasto / presupuesto × 100 (null si el presupuesto no es > 0). */
  function versus(budget, spent) {
    if (budget == null) return { budget: null, spent: spent, diff: null, pct: null, state: 'sin-presupuesto' };
    var cb = cents(budget), cs = spent == null ? 0 : cents(spent);
    return { budget: eur(cb), spent: spent, diff: spent == null ? null : eur(cb - cs), pct: cb > 0 && spent != null ? Math.round(cs / cb * 1000) / 10 : null,
      state: cb <= 0 ? 'cero' : spent == null ? 'sin-datos' : cs > cb ? 'superado' : 'dentro' };
  }

  /* Meses con datos: del primero con movimientos (hasta hoy) o presupuesto (que empiece hasta este mes) al mes en curso. */
  function months(items, budgets, todayIso) {
    var now = String(todayIso).slice(0, 7), first = null;
    (items || []).forEach(function (x) { if (x && x.date && x.date <= todayIso) { var k = x.date.slice(0, 7); if (!first || k < first) first = k; } });
    (budgets || []).forEach(function (b) { var k = String(b.start_date || '').slice(0, 7); if (k && k <= now && (!first || k < first)) first = k; });
    if (!first) return [];
    var out = []; for (var k = first; k <= now && out.length < 600; k = shift(k, 1)) out.push(k);
    return out;
  }
  /* ¿Hay algún movimiento registrado (de cualquier tipo) en el mes k con fecha hasta hoy? */
  function hasMovements(items, k, todayIso) { return (items || []).some(function (x) { return x && x.date && x.date.slice(0, 7) === k && x.date <= todayIso; }); }

  /* Datos de un mes: total y por categoría. cat: null → total. */
  function month(items, budgets, k, todayIso, idx) {
    var s = B().spent(items, k, todayIso), has = idx ? !!idx[k] : hasMovements(items, k, todayIso), m = B().forMonth(budgets, k);
    var cb = {}; m.cats.forEach(function (b) { cb[b.category_id] = b.amount; });
    return { key: k, has: has, spent: has ? s.total : null, byCat: s.byCat, none: has ? s.none : null, count: s.count, skipped: s.skipped,
      budget: m.total ? Number(m.total.amount) : null, catBudgets: cb, catBudgetIds: m.cats.map(function (b) { return b.category_id; }) };
  }
  function index(items, todayIso) { var idx = {}; (items || []).forEach(function (x) { if (x && x.date && x.date <= todayIso) idx[x.date.slice(0, 7)] = true; }); return idx; }

  /* Serie mensual (lista de meses) de un objetivo: cat null = total de gastos; '__none__' = sin categoría; id = una categoría.
     Cada fila: { key, has, spent, budget, diff, pct, state, vsPrev } (vsPrev: variación del gasto respecto al mes anterior). */
  function series(items, budgets, keys, todayIso, cat) {
    var idx = index(items, todayIso), prevSpent, out = [];
    keys.forEach(function (k, i) {
      var m = month(items, budgets, k, todayIso, idx), sp, bud;
      if (cat == null) { sp = m.spent; bud = m.budget; }
      else if (cat === '__none__') { sp = m.none; bud = null; }
      else { sp = m.has ? (m.byCat[cat] || 0) : null; bud = Object.prototype.hasOwnProperty.call(m.catBudgets, cat) ? Number(m.catBudgets[cat]) : null; }
      var v = versus(bud, sp), prevKey = shift(k, -1);
      if (i === 0) prevSpent = (function () { var pm = month(items, budgets, prevKey, todayIso, idx); return cat == null ? pm.spent : cat === '__none__' ? pm.none : pm.has ? (pm.byCat[cat] || 0) : null; })();
      out.push({ key: k, has: m.has, spent: sp, budget: bud, diff: v.diff, pct: v.pct, state: v.state, vsPrev: variation(prevSpent, sp) });
      prevSpent = sp;
    });
    return out;
  }
  /* Resumen de un año (filas de series): suma del gasto de los meses con movimientos y del presupuesto de los meses con presupuesto. */
  function yearTotals(rows) {
    var sp = 0, bu = 0, nSp = 0, nBu = 0, both = 0, bothSp = 0;
    rows.forEach(function (r) {
      if (r.spent != null) { sp += cents(r.spent); nSp++; }
      if (r.budget != null) { bu += cents(r.budget); nBu++; if (r.spent != null) { both += cents(r.budget); bothSp += cents(r.spent); } }
    });
    return { spent: nSp ? eur(sp) : null, budget: nBu ? eur(bu) : null, monthsWithData: nSp, monthsWithBudget: nBu,
      /* Comparación justa: solo los meses que tienen a la vez presupuesto y movimientos */
      compared: nBu && both ? versus(eur(both), eur(bothSp)) : null };
  }

  /* Por categoría en el mes k: filas { id, spent, budget, diff, pct, state, prev, vsPrev, share }. Incluye las categorías con gasto
     o presupuesto ese mes o el anterior, y «Sin categoría» si hay gastos sin categoría. */
  function byCategory(items, budgets, k, todayIso, cats) {
    var idx = index(items, todayIso), m = month(items, budgets, k, todayIso, idx), p = month(items, budgets, shift(k, -1), todayIso, idx), ids = {}, out = [];
    Object.keys(m.byCat).concat(Object.keys(p.byCat), m.catBudgetIds).forEach(function (id) { ids[id] = true; });
    var total = m.spent == null ? 0 : cents(m.spent);
    Object.keys(ids).forEach(function (id) {
      var sp = m.has ? (m.byCat[id] || 0) : null, pv = p.has ? (p.byCat[id] || 0) : null, bud = Object.prototype.hasOwnProperty.call(m.catBudgets, id) ? Number(m.catBudgets[id]) : null, v = versus(bud, sp);
      out.push({ id: id, spent: sp, budget: bud, diff: v.diff, pct: v.pct, state: v.state, prev: pv, vsPrev: variation(pv, sp), share: total > 0 && sp != null ? Math.round(cents(sp) / total * 1000) / 10 : null });
    });
    if ((m.none || 0) > 0 || (p.none || 0) > 0) {
      var sn = m.has ? m.none : null, pn = p.has ? p.none : null;
      out.push({ id: '__none__', spent: sn, budget: null, diff: null, pct: null, state: 'sin-presupuesto', prev: pn, vsPrev: variation(pn, sn), share: total > 0 && sn != null ? Math.round(cents(sn) / total * 1000) / 10 : null });
    }
    var name = {}; (cats || []).forEach(function (c) { name[c.id] = String(c.name || ''); });
    out.sort(function (a, b) { return (b.spent || 0) - (a.spent || 0) || (b.budget || 0) - (a.budget || 0) || (name[a.id] || '~').localeCompare(name[b.id] || '~', 'es'); });
    return { month: m, prevMonth: p, rows: out };
  }

  /* Comparar dos meses (a = referencia, b = el que se compara): total y por categoría, con la variación de a → b. */
  function compare(items, budgets, ka, kb, todayIso) {
    var idx = index(items, todayIso), a = month(items, budgets, ka, todayIso, idx), b = month(items, budgets, kb, todayIso, idx), ids = {}, rows = [];
    Object.keys(a.byCat).concat(Object.keys(b.byCat)).forEach(function (id) { ids[id] = true; });
    Object.keys(ids).forEach(function (id) {
      var x = a.has ? (a.byCat[id] || 0) : null, y = b.has ? (b.byCat[id] || 0) : null;
      rows.push({ id: id, a: x, b: y, change: variation(x, y) });
    });
    if ((a.none || 0) > 0 || (b.none || 0) > 0) rows.push({ id: '__none__', a: a.none, b: b.none, change: variation(a.none, b.none) });
    rows.sort(function (r, s) { return Math.max(s.a || 0, s.b || 0) - Math.max(r.a || 0, r.b || 0); });
    return { a: a, b: b, total: variation(a.spent, b.spent), budgetA: versus(a.budget, a.spent), budgetB: versus(b.budget, b.spent), rows: rows };
  }

  var pure = { shift: shift, variation: variation, versus: versus, months: months, hasMovements: hasMovements, month: month, series: series, yearTotals: yearTotals, byCategory: byCategory, compare: compare };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  global.BudgetCompare = pure;
})(typeof window !== 'undefined' ? window : globalThis);
