/* Pruebas de las tarjetas principales del Dashboard (Inicio). Sin dependencias:  node --test tests/dashboard.test.mjs
   Movimientos como filas de account_ledger → Movements.build (igual que la app). Importes calculados a mano. Datos inventados solo para la prueba. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'movements.js', 'overview.js', 'savings.js', 'dashboard.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Dashboard: D, Movements: M } = win;

const cats = [{ id: 'cInt', name: 'Intereses bancarios' }, { id: 'cNom', name: 'Nómina' }, { id: 'cSup', name: 'Supermercado' }];
const accNames = [{ id: 'pr', name: 'Principal' }, { id: 'tr', name: 'Trade Republic' }, { id: 'old', name: 'Antigua' }];
const L = (id, acc, date, kind, signed, o = {}) => ({ account_id: acc, occurred_on: date, kind, signed_amount: signed, status: 'confirmado', category_id: null, source: 'movement', source_id: id, description: '', ...o });
const TODAY = '2026-12-07';
// Movimientos de diciembre 2026 (lo que devuelve Movements.load(2026, 11))
const rows = [
  L('n1', 'pr', '2026-12-01', 'ingreso', 1850.4, { category_id: 'cNom' }),
  L('g1', 'pr', '2026-12-03', 'gasto', -120.35, { category_id: 'cSup' }),
  L('g2', 'pr', '2026-12-05', 'gasto', -45),
  L('t1', 'pr', '2026-12-02', 'transferencia', -500, { source: 'transfer' }), L('t1', 'tr', '2026-12-02', 'transferencia', 500, { source: 'transfer' }),
  L('i1', 'tr', '2026-12-01', 'ingreso', 12.08, { category_id: 'cInt' }),     // interés cobrado (confirmado con el banco)
  L('i2', 'tr', '2026-12-01', 'interes', 3.5),                               // fila antigua type=interes: también es ingreso cobrado
  L('i3', 'pr', '2026-12-01', 'ingreso', 4.1, { category_id: 'cInt' }),      // abono calculado por la web, sin confirmar
  L('p1', 'pr', '2026-12-04', 'gasto', -60, { status: 'pendiente' }),
  L('f1', 'pr', '2026-12-20', 'gasto', -700)];                               // gasto previsto
const items = M.build(rows, cats, accNames), calc = { i3: true };
const accounts = [
  { id: 'pr', name: 'Principal', kind: 'corriente', isArchived: false, balance: 3210.55 },
  { id: 'tr', name: 'Trade Republic', kind: 'remunerada', isArchived: false, balance: 10500.25 },
  { id: 'old', name: 'Antigua', kind: 'corriente', isArchived: true, balance: 999 }];

test('ingresos: reales, con intereses cobrados; sin transferencias ni abonos calculados', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.income, 1865.98);          // 1850,40 + 12,08 + 3,50
  assert.equal(k.interest, 15.58);
  assert.equal(k.calculated, 1); assert.equal(k.calculatedAmount, 4.1);
});
test('gastos: sin transferencias, pendientes ni previstos', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.expense, 165.35);          // 120,35 + 45
  assert.deepEqual([k.transfers, k.pending, k.future], [1, 1, 1]);
});
test('ahorro = ingresos − gastos', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.saving, 1700.63);
  const t = D.cards(items.filter(x => x.type !== 'transferencia'), accounts, TODAY, calc);
  assert.equal(t.saving, k.saving, 'quitar las transferencias no cambia nada');
});
test('el gasto previsto cuenta cuando llega su fecha', () => {
  assert.equal(D.cards(items, accounts, '2026-12-20', calc).expense, 865.35);
});
test('patrimonio: saldos actuales de cuentas activas; las archivadas no suman; no depende del periodo', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.worth, 13710.8); assert.equal(k.activeAccounts, 2);
  assert.equal(D.cards([], accounts, TODAY, {}).worth, 13710.8);
});
test('los objetivos de ahorro no se suman al patrimonio (aunque vinieran en los datos de la cuenta)', () => {
  const withGoal = accounts.map(a => ({ ...a, reserved: 2000, goals: [{ amount: 2000 }] }));
  assert.equal(D.cards(items, withGoal, TODAY, calc).worth, 13710.8);
});
test('sin datos: ceros, sin porcentaje', () => {
  const k = D.cards([], [], TODAY, {});
  assert.deepEqual([k.income, k.expense, k.saving, k.worth, k.rate], [0, 0, 0, 0, null]);
});
test('saldo negativo: resta del patrimonio; ahorro negativo', () => {
  const k = D.cards(M.build([L('g', 'pr', '2026-12-03', 'gasto', -300)], cats, accNames), [{ id: 'pr', isArchived: false, balance: -50.5 }], TODAY, {});
  assert.equal(k.saving, -300); assert.equal(k.worth, -50.5);
});
test('formato monetario español', () => {
  assert.equal(D.money(1234567.8), '1.234.567,80 €');
  assert.equal(D.money(1234.5), '1.234,50 €');
  assert.equal(D.money(0), '0,00 €');
  assert.equal(D.money(-12.35), '−12,35 €');
  assert.equal(D.money(-0.001), '0,00 €');
});
