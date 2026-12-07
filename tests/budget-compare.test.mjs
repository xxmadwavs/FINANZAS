/* Pruebas de F9.4 (comparación mensual de presupuestos y gastos). Sin dependencias:  node --test tests/budget-compare.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'budgets.js', 'budget-compare.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { BudgetCompare: X } = win;
const plain = o => JSON.parse(JSON.stringify(o));
const TODAY = '2026-12-07';
const g = (date, amount, cat, extra = {}) => ({ type: 'gasto', date, amount, categoryId: cat, ...extra });

const items = [
  g('2026-08-03', 100, 'food'), g('2026-08-10', 50.5, 'ocio'), g('2026-08-15', 20, null),
  { type: 'ingreso', date: '2026-08-28', amount: 1800 },
  // septiembre: sin ningún movimiento
  g('2026-10-02', 160.25, 'food'), { type: 'transferencia', date: '2026-10-05', amount: 999, direction: 'out' }, { type: 'ingreso', date: '2026-10-31', amount: 2.1, interest: true },
  { type: 'ingreso', date: '2026-11-28', amount: 1800 },                    // noviembre: movimientos pero ningún gasto
  g('2026-12-01', 80, 'food'), g('2026-12-02', 40, 'ocio'), g('2026-12-03', 500, 'food', { pending: true }), g('2026-12-20', 300, 'food')];
const budgets = [
  { id: 't1', scope: 'total', category_id: null, amount: 150, start_date: '2026-08-01', end_date: '2026-09-30' },
  { id: 't2', scope: 'total', category_id: null, amount: 0, start_date: '2026-11-01', end_date: '2026-11-30' },     // importe 0 (tabla antigua)
  { id: 't3', scope: 'total', category_id: null, amount: 200, start_date: '2026-12-01', end_date: null },
  { id: 'f1', scope: 'categoria', category_id: 'food', amount: 120, start_date: '2026-10-01', end_date: null }];

test('meses: del primero con movimientos o presupuestos al mes en curso', () => {
  assert.deepEqual(plain(X.months(items, budgets, TODAY)), ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  assert.deepEqual(plain(X.months([], [], TODAY)), []);
  assert.deepEqual(plain(X.months([], [{ start_date: '2027-03-01' }], TODAY)), [], 'un presupuesto que empieza en el futuro no crea meses');
});
test('serie total: presupuestado, gastado, diferencia, % y variación; sin inventar datos', () => {
  const r = X.series(items, budgets, X.months(items, budgets, TODAY), TODAY, null);
  const view = r.map(x => [x.key, x.budget, x.spent, x.diff, x.pct, x.state, x.vsPrev && [x.vsPrev.delta, x.vsPrev.pct, x.vsPrev.dir]]);
  assert.deepEqual(plain(view), [
    ['2026-08', 150, 170.5, -20.5, 113.7, 'superado', null],                 // julio sin datos: sin variación
    ['2026-09', 150, null, null, null, 'sin-datos', null],                  // sin movimientos: no es 0 €
    ['2026-10', null, 160.25, null, null, 'sin-presupuesto', null],          // transferencia e intereses fuera
    ['2026-11', 0, 0, 0, null, 'cero', [-160.25, -100, 'baja']],             // presupuesto 0 € ≠ sin presupuesto; gasto 0 con movimientos
    ['2026-12', 200, 120, 80, 60, 'dentro', [120, null, 'sube']]]);          // pendiente y futuro fuera; de 0 € no hay %
});
test('serie de una categoría y de «sin categoría»', () => {
  const k = X.months(items, budgets, TODAY), f = X.series(items, budgets, k, TODAY, 'food');
  assert.deepEqual(plain(f.map(x => [x.key, x.budget, x.spent, x.diff, x.state])), [
    ['2026-08', null, 100, null, 'sin-presupuesto'], ['2026-09', null, null, null, 'sin-presupuesto'], ['2026-10', 120, 160.25, -40.25, 'superado'],
    ['2026-11', 120, 0, 120, 'dentro'], ['2026-12', 120, 80, 40, 'dentro']]);
  assert.deepEqual(plain(f[2].vsPrev), null, 'septiembre sin movimientos: no hay variación');
  assert.deepEqual(plain(f[4].vsPrev), { delta: 80, pct: null, dir: 'sube' });
  const n = X.series(items, budgets, k, TODAY, '__none__');
  assert.deepEqual(plain(n.map(x => x.spent)), [20, null, 0, 0, 0]);
});
test('año: totales justos (solo meses con datos)', () => {
  const t = X.yearTotals(X.series(items, budgets, X.months(items, budgets, TODAY), TODAY, null));
  assert.equal(t.spent, 450.75); assert.equal(t.budget, 500); assert.equal(t.monthsWithData, 4); assert.equal(t.monthsWithBudget, 4);
  assert.deepEqual(plain([t.compared.budget, t.compared.spent, t.compared.diff]), [350, 290.5, 59.5], 'ago + nov + dic (septiembre no tiene movimientos)');
});
test('por categoría en un mes: presupuesto, gasto, diferencia, variación y reparto', () => {
  const r = X.byCategory(items, budgets, '2026-10', TODAY, []);
  const v = r.rows.map(x => [x.id, x.budget, x.spent, x.diff, x.prev, x.vsPrev, x.share]);
  assert.deepEqual(plain(v), [['food', 120, 160.25, -40.25, null, null, 100]], 'ocio no aparece: sin gasto ni presupuesto en octubre ni septiembre');
  const d = X.byCategory(items, budgets, '2026-12', TODAY, []);
  assert.deepEqual(plain(d.rows.map(x => [x.id, x.spent, x.prev, x.vsPrev && x.vsPrev.delta, x.share])), [['food', 80, 0, 80, 66.7], ['ocio', 40, 0, 40, 33.3]]);
  const sum = d.rows.reduce((a, x) => a + Math.round(x.spent * 100), 0);
  assert.equal(sum, Math.round(d.month.spent * 100), 'las categorías suman el total del mes');
});
test('comparar dos meses: total y categorías, en € y %', () => {
  const c = X.compare(items, budgets, '2026-08', '2026-12', TODAY);
  assert.deepEqual(plain(c.total), { delta: -50.5, pct: -29.6, dir: 'baja' });
  assert.deepEqual(plain(c.rows.map(r => [r.id, r.a, r.b, r.change.delta, r.change.pct, r.change.dir])), [
    ['food', 100, 80, -20, -20, 'baja'], ['ocio', 50.5, 40, -10.5, -20.8, 'baja'], ['__none__', 20, 0, -20, -100, 'baja']]);
  assert.equal(c.budgetA.state, 'superado'); assert.equal(c.budgetB.diff, 80);
  const s = X.compare(items, budgets, '2026-09', '2026-10', TODAY);
  assert.equal(s.total, null, 'un mes sin movimientos no se compara como si fuera 0 €');
  assert.equal(s.budgetB.state, 'sin-presupuesto');
});
test('variación: dirección, euros y porcentaje', () => {
  assert.deepEqual(plain(X.variation(100, 125.5)), { delta: 25.5, pct: 25.5, dir: 'sube' });
  assert.deepEqual(plain(X.variation(80, 80)), { delta: 0, pct: 0, dir: 'igual' });
  assert.deepEqual(plain(X.variation(0, 10)), { delta: 10, pct: null, dir: 'sube' });
  assert.equal(X.variation(null, 10), null);
  assert.deepEqual(plain(X.versus(0, 10)), { budget: 0, spent: 10, diff: -10, pct: null, state: 'cero' });
  assert.deepEqual(plain(X.versus(null, 10)), { budget: null, spent: 10, diff: null, pct: null, state: 'sin-presupuesto' });
});
