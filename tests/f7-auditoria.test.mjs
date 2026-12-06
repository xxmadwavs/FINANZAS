/* Auditoría de F7 (ahorros y objetivos): pruebas de integración entre módulos con datos TEMPORALES. Sin dependencias:
     node --test tests/f7-auditoria.test.mjs
   Los movimientos pasan por Movements.build (como en la app) y los objetivos por Goals. Importes calculados a mano. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'movements.js', 'overview.js', 'savings.js', 'goals.js', 'interest-estimate.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Savings: S, Movements: M, AccountsOverview: O, Goals: G, InterestEstimate: E } = win;
const plain = o => JSON.parse(JSON.stringify(o));
const TODAY = '2026-12-06';

// Libro: nóminas, gastos, una transferencia interna, intereses reales y un abono calculado
const cats = [{ id: 'ci', name: 'Intereses bancarios' }, { id: 'cn', name: 'Nómina' }];
const accounts = [{ id: 'pr', name: 'Principal', bank: 'BBVA', kind: 'principal', isArchived: false, balance: 1700 },
  { id: 'rv', name: 'Revolut', bank: 'Revolut', kind: 'remunerada', isArchived: false, balance: 3000 },
  { id: 'tr', name: 'Trade Republic', bank: 'Trade Republic', kind: 'remunerada', isArchived: false, balance: 10014.31 },
  { id: 'old', name: 'Antigua', bank: 'X', kind: 'ahorro', isArchived: true, balance: 0 }];
const L = (id, acc, date, kind, signed, o = {}) => ({ account_id: acc, occurred_on: date, kind, signed_amount: signed, status: 'confirmado', category_id: null, source: 'movement', source_id: id, ...o });
const rows = [
  L('n1', 'pr', '2026-11-28', 'ingreso', 2000, { category_id: 'cn' }), L('g1', 'pr', '2026-11-10', 'gasto', -1300),
  L('t1', 'pr', '2026-11-29', 'transferencia', -1000, { source: 'transfer' }), L('t1', 'rv', '2026-11-29', 'transferencia', 1000, { source: 'transfer' }),
  L('i1', 'tr', '2026-11-01', 'ingreso', 14.31, { category_id: 'ci' }), L('i2', 'tr', '2026-12-01', 'ingreso', 13.32, { category_id: 'ci' })];
const items = M.build(rows, cats, accounts), calc = { i2: true };

// Objetivos con dinero de Revolut repartido entre dos
const goals = [
  { id: 'viv', name: 'Vivienda', target: 20000, initial: 0, startDate: '2026-06-01', targetDate: null, status: 'activo', accountIds: ['rv', 'tr'] },
  { id: 'vac', name: 'Vacaciones', target: 1500, initial: 0, startDate: '2026-06-01', targetDate: null, status: 'activo', accountIds: ['rv'] }];
const ops = [
  { id: 'a', goalId: 'viv', kind: 'aportacion', amount: 500, accountId: 'rv', date: '2026-11-01', createdAt: '1' },
  { id: 'b', goalId: 'vac', kind: 'aportacion', amount: 1500, accountId: 'rv', date: '2026-11-02', createdAt: '2' },
  { id: 'c', goalId: 'vac', kind: 'retirada', amount: 400, accountId: 'rv', date: '2026-11-20', createdAt: '3' },
  { id: 'd', goalId: 'viv', kind: 'aportacion', amount: 4000, accountId: 'tr', date: '2026-11-03', createdAt: '4' }];

test('ahorro de noviembre = ingresos − gastos, sin transferencias, con intereses cobrados, sin calculados ni estimados', () => {
  const nov = S.total(S.between(items, '2026-11-01', '2026-11-30'), TODAY, calc);
  // ingresos 2000 + 14,31 = 2014,31 ; gastos 1300 → 714,31 ; % = 714,31 / 2014,31 = 35,46 %
  assert.deepEqual([nov.income, nov.expense, nov.saving, nov.interest, nov.transfers], [2014.31, 1300, 714.31, 14.31, 1]);
  assert.ok(Math.abs(nov.rate - 714.31 / 2014.31 * 100) < 1e-9);
  const dic = S.total(S.between(items, '2026-12-01', '2026-12-31'), TODAY, calc);
  assert.deepEqual([dic.income, dic.calculated, dic.rate], [0, 1, null], 'el abono calculado no cuenta; sin ingresos el % no se calcula');
  // Una estimación de intereses es solo un cálculo: no es un movimiento, no puede entrar en el libro
  const est = E.estimate({ start: '2026-12-01', end: '2026-12-31', openingBalance: 10000, openingDate: '2026-01-01', interestStart: '2026-01-01', movements: [], rates: [{ tin: 2, validFrom: '2026-01-01' }], conditions: [{ validFrom: '2026-01-01' }], today: TODAY });
  assert.equal(est.estimated, true);
  assert.equal(S.total(items, TODAY, calc).income, 2014.31, 'el total del historial no cambia por haber estimado');
});

test('total ahorrado = suma de saldos reales de cuentas activas; distribución suma 100 %', () => {
  const s = O.summarize(accounts);
  assert.equal(s.total, 14714.31);
  const sh = plain(s.shares);
  assert.ok(Math.abs(sh.pr + sh.rv + sh.tr - 100) < 1e-9);
  assert.ok(Math.abs(sh.rv - 3000 / 14714.31 * 100) < 1e-9);
});

test('objetivos: acumulados correctos y lo reservado no se suma al patrimonio', () => {
  assert.equal(G.progress(goals[0], ops, TODAY).achieved, 4500);   // 500 + 4000
  assert.equal(G.progress(goals[1], ops, TODAY).achieved, 1100);   // 1500 − 400
  const al = G.accountAllocation(accounts, goals, ops);
  assert.deepEqual(plain(al.map(a => [a.id, a.reserved, a.free])), [['pr', 0, 1700], ['rv', 1600, 1400], ['tr', 4000, 6014.31]]);
  const patrimonio = al.reduce((x, a) => x + Math.round(a.balance * 100), 0) / 100;
  assert.equal(patrimonio, O.summarize(accounts).total, 'el total de la tabla de reservas es el patrimonio, no saldo + reservado');
  assert.ok(al.every(a => a.reserved <= a.balance), 'ninguna cuenta con más reservado que saldo');
});

test('las operaciones de objetivos no cambian el ahorro ni el total ahorrado (no son movimientos)', () => {
  const sin = S.total(items, TODAY, calc), totalSin = O.summarize(accounts).total;
  const masOps = ops.concat([{ id: 'e', goalId: 'vac', kind: 'aportacion', amount: 300, accountId: 'rv', date: '2026-12-01', createdAt: '5' }]);
  assert.equal(G.progress(goals[1], masOps, TODAY).achieved, 1400);
  assert.deepEqual(plain(S.total(items, TODAY, calc)), plain(sin));
  assert.equal(O.summarize(accounts).total, totalSin);
});

test('retirada: nunca más de lo acumulado (formulario) y el progreso no baja de 0', () => {
  const g = goals[1], pr = G.progress(g, ops, TODAY), ctx = { accounts, goals, contributions: ops };
  assert.ok(G.validateContribution({ kind: 'retirada', amount: '1.100,00', accountId: 'rv', date: TODAY }, g, pr, TODAY, ctx).ok);
  assert.ok(G.validateContribution({ kind: 'retirada', amount: '1.100,01', accountId: 'rv', date: TODAY }, g, pr, TODAY, ctx).errors.amount);
  assert.equal(G.progress(g, ops.concat([{ id: 'x', goalId: 'vac', kind: 'retirada', amount: 5000, accountId: 'rv', date: TODAY, createdAt: '9' }]), TODAY).percent, 0);
});

test('estados: pausado sigue reservando; completado y cancelado liberan; los grupos de la vista coinciden', () => {
  const st = s => goals.map(g => (g.id === 'vac' ? { ...g, status: s } : g));
  assert.equal(plain(G.reservedByAccount(st('pausado'), ops)).rv, 1600);
  assert.equal(plain(G.reservedByAccount(st('completado'), ops)).rv, 500);
  assert.equal(plain(G.reservedByAccount(st('cancelado'), ops)).rv, 500);
  assert.equal(G.progress({ ...goals[1], status: 'pausado' }, ops, TODAY).group, 'pausado');
  assert.equal(G.progress({ ...goals[1], status: 'cancelado' }, ops, TODAY).group, 'finalizado');
  assert.equal(G.progress({ ...goals[1], status: 'completado' }, ops, TODAY).history.length, 2, 'el historial se conserva al finalizar');
});
