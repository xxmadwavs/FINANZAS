/* Pruebas de F9.3 (avisos de presupuestos, lado web). Sin dependencias:  node --test tests/budget-alerts.test.mjs
   Las reglas de Supabase (un registro por umbral y mes, umbrales válidos, otro usuario) están en tests/sql/97-avisos-sql.sql. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'budgets.js', 'budget-alerts.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Budgets: B, BudgetAlerts: X } = win;
const plain = o => JSON.parse(JSON.stringify(o));
const K = '2026-12', TODAY = '2026-12-07';

const budgets = [
  { id: 'tot', scope: 'total', category_id: null, amount: 1000, start_date: '2026-01-01', end_date: null },
  { id: 'sup', scope: 'categoria', category_id: 'sup', amount: 200, start_date: '2026-01-01', end_date: null },
  { id: 'oci', scope: 'categoria', category_id: 'oci', amount: 100, start_date: '2026-01-01', end_date: null },
  { id: 'old', scope: 'categoria', category_id: 'res', amount: 50, start_date: '2026-01-01', end_date: '2026-11-30' }];
const g = (id, amount, cat, extra = {}) => ({ id, type: 'gasto', amount, date: '2026-12-05', categoryId: cat, ...extra });

test('configuración: excepción de la categoría > común de categorías > inicial; el total usa la suya', () => {
  const s = [{ target: 'total', pct1: 60, pct2: 80, pct3: 95, on1: false, on2: true, on3: true, on_over: true },
    { target: 'categorias', pct1: 50, pct2: 75, pct3: 90, on1: true, on2: true, on3: true, on_over: false },
    { target: 'categoria', category_id: 'sup', pct1: 30, pct2: 60, pct3: 85, on1: true, on2: true, on3: true, on_over: true }];
  assert.equal(X.resolve(s, budgets[0]).source, 'total'); assert.equal(X.resolve(s, budgets[0]).levels[0].on, false);
  assert.equal(X.resolve(s, budgets[1]).source, 'propia'); assert.equal(X.resolve(s, budgets[1]).levels[0].pct, 30);
  assert.equal(X.resolve(s, budgets[2]).source, 'comun'); assert.equal(X.resolve(s, budgets[2]).over, false);
  const d = X.resolve([], budgets[2]);
  assert.deepEqual(plain(d.levels.map(l => [l.pct, l.on])), [[50, true], [75, true], [90, true]]); assert.equal(d.over, true); assert.equal(d.source, 'inicial');
  assert.equal(X.resolve([], budgets[0]).source, 'inicial');
});
test('umbrales iniciales: 50, 75, 90 y más del 100 %', () => {
  const at = spent => X.reached(B.usage(budgets[1], B.spent([g(1, spent, 'sup')], K, TODAY)), X.resolve([], budgets[1])).map(r => r.kind === 'aviso' ? r.threshold : 'superado');
  assert.deepEqual(plain(at(99.99)), []);
  assert.deepEqual(plain(at(100)), [50], 'exactamente el 50 %');
  assert.deepEqual(plain(at(150)), [50, 75]);
  assert.deepEqual(plain(at(180)), [50, 75, 90]);
  assert.deepEqual(plain(at(200)), [50, 75, 90], 'en el límite justo: todavía no está superado');
  assert.deepEqual(plain(at(200.01)), [50, 75, 90, 'superado']);
});
test('avisos desactivados o con otro %: se respetan', () => {
  const cfg = X.resolve([{ target: 'categorias', pct1: 40, pct2: 60, pct3: 99, on1: false, on2: true, on3: true, on_over: false }], budgets[1]);
  const u = B.usage(budgets[1], B.spent([g(1, 250, 'sup')], K, TODAY));
  assert.deepEqual(plain(X.reached(u, cfg)), [{ kind: 'aviso', threshold: 60 }, { kind: 'aviso', threshold: 99 }]);
  assert.deepEqual(plain(X.level(u, cfg)), { kind: 'aviso', threshold: 99 });
});
test('sin límite válido: ningún aviso', () => {
  for (const amount of [0, null, -5]) assert.deepEqual(plain(X.reached(B.usage({ scope: 'total', amount }, B.spent([g(1, 50, null)], K, TODAY)), X.resolve([], { scope: 'total' }))), []);
});
test('transferencias, ingresos, intereses, pendientes y futuros nunca activan avisos', () => {
  const items = [{ id: 1, type: 'transferencia', amount: 5000, date: '2026-12-02', direction: 'out' }, { id: 2, type: 'ingreso', amount: 5000, date: '2026-12-02' },
    { id: 3, type: 'ingreso', amount: 10, date: '2026-12-02', interest: true }, g(4, 900, 'sup', { pending: true }), g(5, 900, 'sup', { date: '2026-12-25' })];
  assert.deepEqual(plain(X.evaluate(budgets, items, [], [], K, TODAY)), []);
});
test('cada aviso una sola vez por presupuesto y mes; vuelve en un mes nuevo; bajar y volver a subir no lo repite', () => {
  let log = [];
  const step = (items, k = K, today = TODAY) => { const rows = X.evaluate(budgets, items, [], log, k, today); log = log.concat(rows); return plain(rows.map(r => r.budget_id + ':' + r.threshold)); };
  assert.deepEqual(step([g(1, 110, 'sup')]), ['sup:50'], 'registrar un gasto: 55 % de Supermercado');
  assert.deepEqual(step([g(1, 110, 'sup')]), [], 'mismo umbral: no se repite');
  assert.deepEqual(step([g(1, 160, 'sup')]), ['sup:75'], 'editar el gasto: sube al 80 %');
  assert.deepEqual(step([g(1, 20, 'sup')]), [], 'el gasto baja: nada nuevo');
  assert.deepEqual(step([g(1, 170, 'sup')]), [], 'vuelve a subir al 85 %: no se duplica');
  assert.deepEqual(step([g(1, 250, 'sup')]), ['sup:90', 'sup:100'], 'se supera el límite');
  assert.deepEqual(step([]), [], 'eliminar el gasto: nada nuevo');
  assert.deepEqual(step([g(1, 260, 'sup', { date: '2027-01-03' })], '2027-01', '2027-01-07'), ['sup:50', 'sup:75', 'sup:90', 'sup:100'], 'mes nuevo: se vuelven a activar');
  assert.ok(log.every(r => r.budget_id !== 'old'), 'un presupuesto ya finalizado no avisa');
});
test('cambiar la categoría de un gasto avisa en la nueva categoría, no en la antigua', () => {
  const log = X.evaluate(budgets, [g(1, 60, 'sup')], [], [], K, TODAY);
  assert.deepEqual(plain(log.map(r => r.budget_id + ':' + r.threshold)), []);
  const rows = X.evaluate(budgets, [g(1, 60, 'oci')], [], log, K, TODAY);
  assert.deepEqual(plain(rows.map(r => r.budget_id + ':' + r.threshold)), ['oci:50']);
});
test('el aviso guarda % consumido e importe restante del momento', () => {
  const [r] = X.evaluate(budgets, [g(1, 230, 'sup')], [], [], K, TODAY).filter(r => r.kind === 'superado');
  assert.deepEqual(plain(r), { budget_id: 'sup', month: '2026-12-01', kind: 'superado', threshold: 100, pct: 115, spent: 230, remaining: -30 });
  const h = X.headline(X.evaluate(budgets, [g(1, 230, 'sup'), g(2, 60, 'oci')], [], [], K, TODAY));
  assert.deepEqual(plain(h.map(x => x.budget_id + ':' + x.threshold)), ['sup:100', 'oci:50'], 'lo más grave primero, uno por presupuesto');
});
test('validación de umbrales', () => {
  assert.equal(X.validate({ pct1: '50', pct2: '75 %', pct3: '90', on1: true }).ok, true);
  assert.match(X.validate({ pct1: '0', pct2: '75', pct3: '90' }).errors.pct1, /1 al 99/);
  assert.match(X.validate({ pct1: '50', pct2: '40', pct3: '90' }).errors.pct2, /mayor/);
  assert.match(X.validate({ pct1: '50', pct2: '75', pct3: '100' }).errors.pct3, /1 al 99/);
  assert.ok(X.validate({ pct1: '7,5', pct2: '75', pct3: '90' }).errors.pct1);
});
