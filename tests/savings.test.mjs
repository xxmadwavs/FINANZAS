/* Pruebas de F7.1 (resumen de ahorros). Sin dependencias:  node --test tests/savings.test.mjs
   Los movimientos se construyen como filas de account_ledger y pasan por Movements.build, igual que en la app. Importes calculados a mano. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'movements.js', 'overview.js', 'savings.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Savings: S, Movements: M, AccountsOverview: O } = win;
const plain = o => JSON.parse(JSON.stringify(o));

const cats = [{ id: 'cInt', name: 'Intereses bancarios' }, { id: 'cNom', name: 'Nómina' }, { id: 'cSup', name: 'Supermercado' }];
const accounts = [{ id: 'pr', name: 'Principal' }, { id: 'tr', name: 'Trade Republic' }, { id: 'rv', name: 'Revolut' }];
const L = (id, acc, date, kind, signed, o = {}) => ({ account_id: acc, occurred_on: date, kind, signed_amount: signed, status: 'confirmado', category_id: null, source: 'movement', source_id: id, description: '', ...o });
const TODAY = '2026-12-06';
const rows = [
  L('n1', 'pr', '2026-10-28', 'ingreso', 2000, { category_id: 'cNom' }),
  L('g1', 'pr', '2026-10-05', 'gasto', -350, { category_id: 'cSup' }),
  L('t1', 'pr', '2026-10-29', 'transferencia', -1000, { source: 'transfer' }), L('t1', 'tr', '2026-10-29', 'transferencia', 1000, { source: 'transfer' }),
  L('i1', 'tr', '2026-11-01', 'ingreso', 13.62, { category_id: 'cInt' }),   // abono real (abonado_banco)
  L('i2', 'tr', '2026-12-01', 'ingreso', 13.32, { category_id: 'cInt' }),   // abono calculado (F6.4)
  L('n2', 'pr', '2026-11-28', 'ingreso', 2000, { category_id: 'cNom' }),
  L('g2', 'pr', '2026-11-10', 'gasto', -2400),
  L('p1', 'pr', '2026-11-15', 'gasto', -99, { status: 'pendiente' }),
  L('f1', 'pr', '2026-12-20', 'gasto', -500),                            // gasto previsto (futuro)
  L('t2', 'tr', '2026-12-02', 'transferencia', -300, { source: 'transfer' }), L('t2', 'rv', '2026-12-02', 'transferencia', 300, { source: 'transfer' })];
const items = M.build(rows, cats, accounts), calc = { i2: true };

test('transferencias: no cambian el ahorro (se cuentan aparte)', () => {
  const t = S.total(items, TODAY, calc);
  // Ingresos 2000 + 13,62 + 2000 = 4013,62 ; gastos 350 + 2400 = 2750 → ahorro 1263,62
  assert.deepEqual([t.income, t.expense, t.saving], [4013.62, 2750, 1263.62]);
  assert.equal(t.transfers, 2); assert.equal(t.transferred, 1300);
  const sinTransfer = S.total(items.filter(x => x.type !== 'transferencia'), TODAY, calc);
  assert.equal(sinTransfer.saving, t.saving, 'quitar las transferencias no cambia nada');
});

test('intereses cobrados entran como ingreso; los calculados no', () => {
  const nov = S.total(S.between(items, '2026-11-01', '2026-11-30'), TODAY, calc);
  // 13,62 + 2000 − 2400 = −386,38 ; el pendiente de 99 no cuenta
  assert.deepEqual([nov.income, nov.interest, nov.expense, nov.saving, nov.pending], [2013.62, 13.62, 2400, -386.38, 1]);
  const dic = S.total(S.between(items, '2026-12-01', '2026-12-31'), TODAY, calc);
  assert.deepEqual([dic.income, dic.calculated, dic.calculatedAmount, dic.future], [0, 1, 13.32, 1]);
  assert.equal(S.total(S.between(items, '2026-12-01', '2026-12-31'), TODAY, {}).income, 13.32, 'sin marcar como calculado sí contaría');
});

test('porcentaje de ahorro: ahorro / ingresos × 100; null si no hay ingresos', () => {
  const oct = S.total(S.between(items, '2026-10-01', '2026-10-31'), TODAY, calc);
  assert.equal(oct.saving, 1650); assert.equal(oct.rate, 82.5);   // 1650 / 2000
  assert.equal(S.total(S.between(items, '2026-12-01', '2026-12-31'), TODAY, calc).rate, null);
  assert.equal(S.total([], TODAY, calc).rate, null);
  assert.ok(S.total(S.between(items, '2026-11-01', '2026-11-30'), TODAY, calc).rate < 0, 'ahorro negativo → porcentaje negativo, no error');
});

test('meses: desde el primer movimiento hasta hoy, sin inventar meses anteriores; acumulado = suma de meses = año', () => {
  const m = S.byMonth(items, TODAY, calc, '2025-01', '2027-06');
  assert.deepEqual(plain(m.map(x => x.key)), ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(plain(m.map(x => x.accumulated)), [1650, 1263.62, 1263.62]);
  assert.equal(m[2].empty, true);
  const y = S.byYear(items, TODAY, calc);
  assert.deepEqual(plain(y.map(x => [x.key, x.saving])), [['2026', 1263.62]]);
  const sub = S.byMonth(items, TODAY, calc, '2026-11', '2026-12');
  assert.equal(sub[0].accumulated, 1263.62, 'el acumulado incluye lo ahorrado antes del primer mes mostrado');
  assert.deepEqual(plain(S.byMonth([], TODAY, calc)), []);
});

test('total en cuentas (F4) es distinto del ahorro del periodo y no duplica transferencias', () => {
  const acc = [{ id: 'pr', balance: 1250, isArchived: false }, { id: 'tr', balance: 10714.5, isArchived: false }, { id: 'rv', balance: 3300, isArchived: false }, { id: 'old', balance: 0, isArchived: true }];
  const s = O.summarize(acc);
  assert.equal(s.total, 15264.5);
  assert.equal(s.active.length, 3);
  assert.ok(Math.abs(Object.values(s.shares).reduce((a, b) => a + b, 0) - 100) < 1e-9);
});
