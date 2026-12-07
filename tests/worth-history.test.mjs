/* Pruebas de la evolución del patrimonio (Inicio). Sin dependencias:  node --test tests/worth-history.test.mjs
   Las filas imitan la vista account_balance_history (saldo al cierre de cada día con movimientos). Datos inventados solo para la prueba. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['overview.js', 'dash-period.js', 'worth-history.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const W = win.WorthHistory, DP = win.DashPeriod;
const per = (view, p, today = TODAY) => DP.resolve(view === 'anio' ? 'anio:' + p.year : null, p, today);

const acc = (id, open, bal, o = {}) => ({ id, name: id, isArchived: false, openingDate: open, openingBalance: 0, balance: bal, ...o });
const R = (account_id, day, balance) => ({ account_id, day, balance });
const TODAY = '2026-12-07';
// A: empieza el 1 oct con 1000; B: empieza el 15 oct con 500. 20 oct: transferencia de 200 de A a B. 3 nov: gasto 100 en A. 1 dic: interés 2,50 en B. 5 dic: ingreso 1000 en A
const accounts = [acc('A', '2026-10-01', 1700), acc('B', '2026-10-15', 702.5)];
const rows = [R('A', '2026-10-01', 1000), R('A', '2026-10-20', 800), R('A', '2026-11-03', 700), R('A', '2026-12-05', 1700),
              R('B', '2026-10-15', 500), R('B', '2026-10-20', 700), R('B', '2026-12-01', 702.5)];

test('mes: un punto por día; sin datos después de hoy', () => {
  const r = W.build(accounts, rows, per('mes', { year: 2026, month: 11 }, TODAY), TODAY);
  assert.equal(r.cur.points.length, 31); assert.equal(r.prev.points.length, 30);
  assert.deepEqual([...r.cur.points.slice(0, 8).map(p => p.v)], [1402.5, 1402.5, 1402.5, 1402.5, 2402.5, 2402.5, 2402.5, null]);
  assert.ok(r.cur.points.slice(7).every(p => p.v == null), 'nada después de hoy');
  assert.equal(r.cur.points[6].today, true);
});
test('la transferencia no cambia el total', () => {
  const r = W.build(accounts, rows, per('mes', { year: 2026, month: 9 }, TODAY), TODAY);
  assert.equal(r.cur.points[18].v, 1500); assert.equal(r.cur.points[19].v, 1500);   // 19 y 20 oct
});
test('sin datos antes de que TODAS las cuentas tengan seguimiento (no se inventa)', () => {
  const r = W.build(accounts, rows, per('mes', { year: 2026, month: 9 }, TODAY), TODAY);
  assert.ok(r.cur.points.slice(0, 14).every(p => p.v == null));
  assert.equal(r.cur.points[14].v, 1500);
  assert.equal(r.startText, '15 oct 2026');
  assert.equal(r.hasPrev, false, 'septiembre: sin histórico');
});
test('año: cierre de cada mes; el mes en curso, a día de hoy; meses futuros vacíos', () => {
  const r = W.build(accounts, rows, per('anio', { year: 2026, month: 11 }, TODAY), TODAY);
  assert.deepEqual([...r.cur.points.map(p => p.v)], [null, null, null, null, null, null, null, null, null, 1500, 1400, 2402.5]);
  assert.equal(r.cur.points[11].partial, true); assert.equal(r.cur.points[11].iso, TODAY);
  assert.equal(r.hasPrev, false);
  assert.equal(W.build(accounts, rows, per('anio', { year: 2027, month: 0 }, TODAY), TODAY).hasCur, false);
});
test('comparación con el punto equivalente del periodo anterior', () => {
  const m = W.build(accounts, rows, per('mes', { year: 2026, month: 11 }, TODAY), TODAY).compare;
  assert.equal(m.cur.iso, '2026-12-07'); assert.equal(m.prev.iso, '2026-11-07');
  assert.equal(m.diff, 1002.5); assert.ok(Math.abs(m.pct - 71.6071) < 0.001);
  const y = W.build(accounts, rows, per('anio', { year: 2026, month: 11 }, TODAY), TODAY).compare;
  assert.equal(y.diff, null, 'diciembre 2025 no tiene datos: no hay comparación');
});
test('mes anterior más corto: se compara con su último día', () => {
  const r = W.build(accounts, rows, per('mes', { year: 2026, month: 9 }, '2026-10-31'), '2026-10-31');
  assert.equal(r.compare.cur.iso, '2026-10-31'); assert.equal(r.compare.prev.iso, '2026-09-30');
});
test('cuentas archivadas: no cuentan, igual que en el patrimonio total', () => {
  const r = W.build([...accounts, acc('Z', '2026-01-01', 50, { isArchived: true })], [...rows, R('Z', '2026-01-01', 50)], per('mes', { year: 2026, month: 11 }, TODAY), TODAY);
  assert.equal(r.cur.points[6].v, 2402.5); assert.equal(r.archived, 1);
});
test('estados sin datos', () => {
  assert.equal(W.build(accounts, null, per('mes', { year: 2026, month: 11 }, TODAY), TODAY).status, 'sin_historico');
  assert.equal(W.build([], [], per('mes', { year: 2026, month: 11 }, TODAY), TODAY).status, 'sin_cuentas');
  const r = W.build([acc('A', null, 10)], [], per('mes', { year: 2026, month: 11 }, TODAY), TODAY);
  assert.equal(r.status, 'sin_inicio'); assert.equal(r.hasCur, false);
});
test('movimientos con fecha futura: se avisa y no entran en la gráfica', () => {
  const r = W.build(accounts, [...rows, R('A', '2026-12-20', 1000)], per('mes', { year: 2026, month: 11 }, TODAY), TODAY);
  assert.equal(r.future, true); assert.equal(r.cur.points[19].v, null);
  assert.equal(r.futureNet, -700, 'A pasa de 1700 (hoy) a 1000 el día 20');
});

test('personalizado corto: por días; frente al tramo anterior de la misma duración', () => {
  const r = W.build(accounts, rows, DP.resolve('rango:2026-11-30:2026-12-06', { year: 2026, month: 11 }, TODAY), TODAY);
  assert.equal(r.group, 'dia'); assert.equal(r.cur.points.length, 7);
  assert.deepEqual([...r.cur.points.map(p => p.v)], [1400, 1402.5, 1402.5, 1402.5, 1402.5, 2402.5, 2402.5]);
  assert.deepEqual([r.prev.points[0].iso, r.prev.points[6].iso], ['2026-11-23', '2026-11-29']);
  assert.equal(r.compare.diff, 1002.5);
});
test('personalizado largo: por meses; el último mes cortado se toma en su último día', () => {
  assert.equal(W.build(accounts, rows, DP.resolve('rango:2026-10-10:2026-11-20', { year: 2026, month: 11 }, TODAY), TODAY).group, 'dia', '42 días: por días');
  const l = W.build(accounts, rows, DP.resolve('rango:2026-08-10:2026-11-20', { year: 2026, month: 11 }, TODAY), TODAY);
  assert.equal(l.group, 'mes');
  assert.deepEqual([...l.cur.points.map(p => [p.iso, p.v])], [['2026-08-31', null], ['2026-09-30', null], ['2026-10-31', 1500], ['2026-11-20', 1400]]);
  assert.match(l.cur.points[3].label, /Noviembre 2026 \(a 20 nov 2026\)/);
});

test('histórico que se detiene en hoy + gastos previstos: no es un descuadre; la nota dice cuánto suman', () => {
  // El saldo actual de A ya resta un gasto previsto de 300 (1700 − 300 = 1400); el histórico (hasta hoy) dice 1700
  const acc2 = [acc('A', '2026-10-01', 1400), acc('B', '2026-10-15', 702.5)];
  const sin = W.build(acc2, rows, per('mes', { year: 2026, month: 11 }), TODAY);
  assert.deepEqual([...sin.mismatch], ['A'], 'sin conocer los previstos, parece un descuadre');
  const con = W.build(acc2, rows, per('mes', { year: 2026, month: 11 }), TODAY, { A: -300 });
  assert.deepEqual([...con.mismatch], []); assert.equal(con.future, true); assert.equal(con.futureNet, -300);
  const otro = W.build(acc2, rows, per('mes', { year: 2026, month: 11 }), TODAY, { A: -200 });
  assert.deepEqual([...otro.mismatch], ['A'], 'si queda diferencia sin explicar, se sigue avisando');
  const nada = W.build(accounts, rows, per('mes', { year: 2026, month: 11 }), TODAY, {});
  assert.deepEqual([[...nada.mismatch], nada.future, nada.futureNet], [[], false, 0]);
});
