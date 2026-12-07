/* Pruebas de F9.1 (presupuestos, lado web). Sin dependencias:  node --test tests/budgets.test.mjs
   Las reglas de Supabase (solapes, categorías, seguridad) se prueban en tests/sql/95-presupuestos-sql.sql. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'budgets.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Budgets: B, Accounts: A } = win;
const plain = o => JSON.parse(JSON.stringify(o));
const P = A.parseAmount;

const cats = [
  { id: 'food', name: 'Alimentación', kind: 'gasto' }, { id: 'ocio', name: 'Ocio', kind: 'gasto' },
  { id: 'old', name: 'Viejo', kind: 'gasto', is_archived: true }, { id: 'work', name: 'Ingresos profesionales', kind: 'ingreso' }];
const budgets = [
  { id: 't1', scope: 'total', category_id: null, amount: 1500, start_date: '2026-01-01', end_date: '2026-06-30' },
  { id: 't2', scope: 'total', category_id: null, amount: 1600, start_date: '2026-07-01', end_date: null },
  { id: 'f1', scope: 'categoria', category_id: 'food', amount: 400, start_date: '2026-01-01', end_date: null },
  { id: 'o1', scope: 'categoria', category_id: 'ocio', amount: 100, start_date: '2027-01-01', end_date: null }];
const ok = (i, ed) => B.validate(Object.assign({ scope: 'categoria', categoryId: 'ocio', name: '', amount: '150', start: '2026-03', end: '2026-12' }, i), budgets, cats, ed || null, P);

test('crear: guarda tipo, categoría, importe, periodo y fechas de mes completo', () => {
  const r = ok({ name: '  Ocio   mensual ' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(plain(r.values), { scope: 'categoria', category_id: 'ocio', name: 'Ocio mensual', amount: 150, start_date: '2026-03-01', end_date: '2026-12-31' });
  assert.equal(ok({ end: '' }).values.end_date, null, 'sin fin');
  assert.equal(ok({ start: '2028-02', end: '2028-02' }).values.end_date, '2028-02-29', 'febrero bisiesto');
});
test('importe mayor que 0', () => {
  for (const a of ['0', '-5', '0,00', '', 'abc']) assert.ok(ok({ amount: a }).errors.amount, a);
  assert.equal(ok({ amount: '1.250,50' }).values.amount, 1250.5);
});
test('solo categorías de gastos activas', () => {
  assert.match(ok({ categoryId: 'work' }).errors.category, /gastos/);
  assert.match(ok({ categoryId: 'old' }).errors.category, /archivada/);
  assert.ok(ok({ categoryId: '' }).errors.category);
  assert.ok(ok({ categoryId: 'nope' }).errors.category);
});
test('sin duplicados: un total y uno por categoría en cada mes', () => {
  assert.match(ok({ scope: 'total', start: '2026-05', end: '' }).errors.start, /Ya hay un presupuesto total/);
  assert.match(ok({ categoryId: 'food', start: '2030-01', end: '' }).errors.start, /cierra el anterior/);
  assert.match(ok({ end: '' }).errors.start, /enero 2027/, 'Ocio abierto choca con el de 2027');
  assert.equal(ok({ end: '2026-12' }).ok, true, 'Ocio hasta diciembre sí');
  assert.equal(ok({ scope: 'total', start: '2025-01', end: '2025-12' }).ok, true, 'Total en otro año sí');
  assert.equal(ok({ categoryId: 'food', scope: 'total', start: '2025-06', end: '2025-12' }).values.category_id, null, 'el total no lleva categoría');
});
test('fechas: inicio obligatorio y fin no anterior', () => {
  assert.ok(ok({ start: '' }).errors.start);
  assert.ok(ok({ start: '2026-13' }).errors.start);
  assert.match(ok({ start: '2026-05', end: '2026-04' }).errors.end, /anterior/);
});
test('editar: cambia importe, nombre y meses; no el tipo ni la categoría; no choca consigo mismo', () => {
  const ed = budgets[2];
  const r = ok({ scope: 'total', categoryId: 'ocio', amount: '420', start: '2026-01', end: '2026-08', name: 'Comida' }, ed);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.values.scope, 'categoria'); assert.equal(r.values.category_id, 'food'); assert.equal(r.values.amount, 420); assert.equal(r.values.end_date, '2026-08-31');
  assert.match(ok({ start: '2026-01', end: '' }, budgets[0]).errors.start, /julio 2026/, 'alargar el total antiguo choca con el nuevo');
});
test('estado y meses en que se aplica', () => {
  assert.equal(B.status(budgets[0], '2026-12-07'), 'finalizado');
  assert.equal(B.status(budgets[1], '2026-12-07'), 'activo');
  assert.equal(B.status(budgets[3], '2026-12-07'), 'programado');
  assert.equal(B.covers(budgets[0], '2026-06'), true); assert.equal(B.covers(budgets[0], '2026-07'), false);
  const m = B.forMonth(budgets, '2026-06', cats);
  assert.equal(m.total.id, 't1'); assert.deepEqual(plain(m.cats.map(b => b.id)), ['f1']);
  assert.equal(B.forMonth(budgets, '2025-12', cats).total, null);
  const s = B.byStatus(budgets, '2026-12-07');
  assert.deepEqual(plain({ a: s.activo.map(b => b.id), p: s.programado.map(b => b.id), f: s.finalizado.map(b => b.id) }), { a: ['t2', 'f1'], p: ['o1'], f: ['t1'] });
  assert.equal(B.rangeText(budgets[0]), 'de enero 2026 a junio 2026');
  assert.equal(B.rangeText(budgets[1]), 'todos los meses desde julio 2026');
  assert.equal(B.fixed(budgets[1]), true); assert.equal(B.fixed(budgets[0]), false);
});

const items = [
  { id: 1, type: 'gasto', amount: 100.10, date: '2026-12-01', categoryId: 'food' },
  { id: 2, type: 'gasto', amount: 50.20, date: '2026-12-05', categoryId: 'food' },
  { id: 3, type: 'gasto', amount: 30, date: '2026-12-06', categoryId: 'ocio' },
  { id: 4, type: 'gasto', amount: 19.70, date: '2026-12-06', categoryId: null },          // sin categoría
  { id: 5, type: 'transferencia', amount: 500, date: '2026-12-02', direction: 'out' },    // entre cuentas
  { id: 6, type: 'transferencia', amount: 500, date: '2026-12-02', direction: 'in' },
  { id: 7, type: 'ingreso', amount: 2000, date: '2026-12-01', categoryId: 'work' },
  { id: 8, type: 'ingreso', amount: 3.21, date: '2026-12-01', interest: true },
  { id: 9, type: 'gasto', amount: 80, date: '2026-12-03', categoryId: 'food', pending: true },
  { id: 10, type: 'gasto', amount: 70, date: '2026-12-20', categoryId: 'food' },          // futuro
  { id: 11, type: 'gasto', amount: 999, date: '2026-11-30', categoryId: 'food' },         // otro mes
  { id: 12, type: 'gasto', amount: 5, date: '2027-01-01', categoryId: 'food' }];
test('gasto del mes: solo gastos reales; sin transferencias, ingresos, intereses, pendientes ni futuros', () => {
  const s = B.spent(items, '2026-12', '2026-12-07');
  assert.deepEqual(plain(s), { total: 200, byCat: { food: 150.3, ocio: 30 }, none: 19.7, count: 4, skipped: { pendiente: 1, futuro: 1 } });
});
test('sin doble conteo: el total suma cada gasto una vez y las categorías son parte de él', () => {
  const s = B.spent(items, '2026-12', '2026-12-07');
  const sumCats = Object.values(s.byCat).reduce((a, b) => a + b, 0);
  assert.equal(Math.round((sumCats + s.none) * 100), Math.round(s.total * 100));
  const t = B.usage(budgets[1], s), f = B.usage(budgets[2], s);
  assert.deepEqual(plain(t), { limit: 1600, spent: 200, remaining: 1400, excess: 0, pct: 12.5, bar: 12.5, over: false, state: 'dentro' });
  assert.equal(f.spent, 150.3); assert.equal(f.remaining, 249.7);
  const o = B.usage({ scope: 'categoria', category_id: 'ocio', amount: 25 }, s);
  assert.equal(o.over, true); assert.equal(o.remaining, -5); assert.equal(o.excess, 5); assert.equal(o.pct, 120); assert.equal(o.bar, 100); assert.equal(o.state, 'superado');
  assert.equal(B.usage({ scope: 'categoria', category_id: 'x', amount: 10 }, s).spent, 0);
});
test('céntimos exactos (sin errores de coma flotante)', () => {
  const s = B.spent([{ type: 'gasto', amount: 0.1, date: '2026-01-02' }, { type: 'gasto', amount: 0.2, date: '2026-01-03' }], '2026-01', '2026-12-07');
  assert.equal(s.total, 0.3);
});

test('seguimiento: restante = límite − gastado; % = gastado / límite × 100; el exceso se muestra', () => {
  const s = B.spent(items, '2026-12', '2026-12-07');
  const exact = B.usage({ scope: 'categoria', category_id: 'ocio', amount: 30 }, s);
  assert.deepEqual([exact.remaining, exact.pct, exact.over, exact.state], [0, 100, false, 'dentro'], 'justo en el límite: dentro');
  const tiny = B.usage({ scope: 'total', amount: 600 }, s);
  assert.equal(tiny.pct, 33.3, 'un decimal');
  assert.equal(B.usage({ scope: 'total', amount: 200.05 }, s).pct, 99.9, 'casi en el límite: 99,9, no 100');
  assert.equal(B.usage({ scope: 'total', amount: 199.95 }, s).pct, 100.1, 'apenas superado: 100,1');
});
test('sin límite válido o sin presupuesto: nunca un porcentaje incorrecto (ni Infinity ni NaN)', () => {
  const s = B.spent(items, '2026-12', '2026-12-07');
  for (const amount of [0, null, undefined, 'x', -10]) {
    const u = B.usage({ scope: 'total', amount }, s);
    assert.equal(u.pct, null, String(amount)); assert.equal(u.state, 'sin-limite'); assert.ok(Number.isFinite(u.bar)); assert.ok(Number.isFinite(u.remaining));
  }
  assert.equal(B.usage(null, s), null);
  const none = B.usage({ scope: 'total', amount: 0 }, B.spent([], '2026-12', '2026-12-07'));
  assert.equal(none.bar, 0);
});
test('detalle: los gastos de cada presupuesto suman exactamente lo gastado', () => {
  const k = '2026-12', today = '2026-12-07', s = B.spent(items, k, today);
  const tot = { scope: 'total', amount: 1600, start_date: '2026-07-01', end_date: null };
  const food = { scope: 'categoria', category_id: 'food', amount: 400, start_date: '2026-01-01', end_date: null };
  const dt = B.detail(tot, items, k, today), df = B.detail(food, items, k, today);
  assert.deepEqual(plain(dt.items.map(x => x.id)), [3, 4, 2, 1], 'más recientes primero; sin transferencias, ingresos, intereses, pendientes ni futuros');
  assert.equal(dt.total, B.usage(tot, s).spent);
  assert.deepEqual(plain(df.items.map(x => x.id)), [2, 1]); assert.equal(df.total, B.usage(food, s).spent);
  assert.deepEqual(plain(df.skipped), { pendiente: 1, futuro: 1 });
  assert.deepEqual(plain(B.detail({ ...food, start_date: '2027-01-01' }, items, k, today).items), [], 'fuera de sus fechas: nada');
});
test('cambiar la categoría de un gasto lo mueve de presupuesto, sin tocar el total', () => {
  const k = '2026-12', today = '2026-12-07';
  const moved = items.map(x => x.id === 2 ? { ...x, categoryId: 'ocio' } : x);
  const a = B.spent(items, k, today), b = B.spent(moved, k, today);
  assert.equal(a.total, b.total);
  assert.equal(b.byCat.food, 100.1); assert.equal(b.byCat.ocio, 80.2);
  const del = B.spent(items.filter(x => x.id !== 1), k, today);
  assert.equal(del.total, 99.9); assert.equal(del.byCat.food, 50.2);
});
