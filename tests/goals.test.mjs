/* Pruebas de F7.2 (objetivos de ahorro, lado web). Sin dependencias:  node --test tests/goals.test.mjs
   El guardado en Supabase se prueba en tests/sql/30-objetivos-sql.sql (Postgres local). */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'goals.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const G = win.Goals;
const plain = o => JSON.parse(JSON.stringify(o));
const IDS = ['rv', 'tr'];
const ok = (o = {}) => ({ name: 'Fondo de emergencia', description: '', target: '6.000,00', initial: '', startDate: '2026-12-06', targetDate: '', accountIds: ['tr'], ...o });

test('válido: inicial vacía = 0, fin opcional, descripción vacía = null', () => {
  const v = G.validate(ok(), IDS);
  assert.ok(v.ok, JSON.stringify(v.errors));
  assert.deepEqual(plain(G.buildParams(v.values)), { p_name: 'Fondo de emergencia', p_description: null, p_target: 6000, p_initial: 0, p_start: '2026-12-06', p_target_date: null, p_account_ids: ['tr'] });
});
test('nombre obligatorio (también si solo hay espacios)', () => { assert.ok(G.validate(ok({ name: '   ' }), IDS).errors.name); });
test('cantidad objetivo mayor que 0', () => {
  assert.ok(G.validate(ok({ target: '0' }), IDS).errors.target);
  assert.ok(G.validate(ok({ target: '-5' }), IDS).errors.target);
  assert.ok(G.validate(ok({ target: '' }), IDS).errors.target);
  assert.ok(G.validate(ok({ target: 'abc' }), IDS).errors.target);
});
test('cantidad inicial: entre 0 y el objetivo (igual sí, mayor o negativa no)', () => {
  assert.ok(G.validate(ok({ initial: '6.000,00' }), IDS).ok);
  assert.ok(G.validate(ok({ initial: '6.000,01' }), IDS).errors.initial);
  assert.ok(G.validate(ok({ initial: '-1' }), IDS).errors.initial);
  assert.equal(G.validate(ok({ initial: '1.500,50' }), IDS).values.initial, 1500.5);
});
test('fechas: inicio obligatorio; fin opcional y no anterior al inicio; se admiten fechas futuras', () => {
  assert.ok(G.validate(ok({ startDate: '' }), IDS).errors.startDate);
  assert.ok(G.validate(ok({ targetDate: '2026-12-01' }), IDS).errors.targetDate);
  assert.ok(G.validate(ok({ startDate: '2027-01-01', targetDate: '2030-06-30' }), IDS).ok);
});
test('cuentas: al menos una, varias permitidas, solo las del usuario, sin repetir', () => {
  assert.ok(G.validate(ok({ accountIds: [] }), IDS).errors.accountIds);
  assert.ok(G.validate(ok({ accountIds: ['tr', 'otra'] }), IDS).errors.accountIds);
  assert.deepEqual(plain(G.validate(ok({ accountIds: ['tr', 'rv', 'tr'] }), IDS).values.accountIds), ['tr', 'rv']);
});
test('el formulario no envía estado: lo fija la base de datos en «activo»', () => {
  assert.ok(!('p_status' in G.buildParams(G.validate(ok(), IDS).values)));
  assert.deepEqual(Object.keys(G.STATUS), ['activo', 'pausado', 'completado', 'cancelado']);
});
test('lectura: progreso = inicial / objetivo', () => {
  const g = G.fromRow({ id: 'g', name: 'Vacaciones', target_amount: '1200.00', initial_amount: '300.00', start_date: '2026-12-06', target_date: null, status: 'activo' }, ['rv']);
  assert.equal(g.progress, 25); assert.deepEqual(plain(g.accountIds), ['rv']);
});

/* ---------- F7.4 · Progreso y estimación ---------- */
const goal = (o = {}) => ({ id: 'g', name: 'Vacaciones', target: 1200, initial: 200, startDate: '2026-06-01', targetDate: '2027-06-30', status: 'activo', ...o });
const C = (kind, amount, date, i = 0) => ({ id: 'c' + date + i, goalId: 'g', kind, amount, date, createdAt: date + 'T0' + i });

test('progreso: conseguido = inicial + aportaciones − retiradas; restante y porcentaje', () => {
  const p = G.progress(goal(), [C('aportacion', 300, '2026-07-01'), C('aportacion', 150.5, '2026-08-01'), C('retirada', 100, '2026-09-01'), { ...C('aportacion', 999, '2026-07-01'), goalId: 'otro' }], '2026-12-06');
  // 200 + 300 + 150,50 − 100 = 550,50 ; restante 649,50 ; 550,50 / 1200 = 45,875 %
  assert.deepEqual([p.achieved, p.remaining, p.percent, p.bar, p.reached, p.group], [550.5, 649.5, 45.875, 45.875, false, 'activo']);
  assert.deepEqual(plain(p.history.map(h => h.accumulated)), [500, 650.5, 550.5]);
});
test('progreso: nunca negativo; superar el objetivo = alcanzado, barra al 100 % y exceso', () => {
  const neg = G.progress(goal({ initial: 0 }), [C('retirada', 50, '2026-07-01')], '2026-12-06');   // dato imposible desde la app; no debe romper
  assert.deepEqual([neg.achieved, neg.percent, neg.bar], [0, 0, 0]);
  const over = G.progress(goal(), [C('aportacion', 1300, '2026-07-01')], '2026-12-06');
  assert.deepEqual([over.achieved, over.remaining, over.excess, over.bar, over.reached, over.group], [1500, 0, 300, 100, true, 'alcanzado']);
  assert.equal(Math.round(over.percent * 10) / 10, 125);
  assert.equal(over.estimate.none, 'alcanzado');
});
test('grupos: pausado y finalizado (completado o cancelado)', () => {
  assert.equal(G.progress(goal({ status: 'pausado' }), [], '2026-12-06').group, 'pausado');
  assert.equal(G.progress(goal({ status: 'completado' }), [], '2026-12-06').group, 'finalizado');
  assert.equal(G.progress(goal({ status: 'cancelado' }), [], '2026-12-06').group, 'finalizado');
});
test('estimación: ritmo real de aportaciones (≥ 2 aportaciones y ≥ 30 días)', () => {
  // Aportaciones 300 (1/10) y 300 (1/11); hoy 30/11: 60 días, 600 € → 10 €/día. Conseguido 800; faltan 400 → 40 días → 9/1/2027
  const p = G.progress(goal(), [C('aportacion', 300, '2026-10-01'), C('aportacion', 300, '2026-11-01')], '2026-11-30');
  assert.deepEqual([p.estimate.date, p.estimate.daysLeft, p.estimate.days, p.estimate.onTime], ['2027-01-09', 40, 60, true]);
  assert.equal(p.estimate.perMonth, 304.38);   // 10 €/día × 30,4375
  const late = G.progress(goal({ targetDate: '2026-12-31' }), [C('aportacion', 300, '2026-10-01'), C('aportacion', 300, '2026-11-01')], '2026-11-30');
  assert.equal(late.estimate.onTime, false);
});
test('sin estimación: pocas aportaciones, menos de 30 días, ritmo no positivo, pausado', () => {
  assert.equal(G.progress(goal(), [C('aportacion', 300, '2026-10-01')], '2026-12-06').estimate.none, 'pocas');
  assert.equal(G.progress(goal(), [C('aportacion', 100, '2026-11-20'), C('aportacion', 100, '2026-11-25')], '2026-12-06').estimate.none, 'reciente');
  assert.equal(G.progress(goal(), [C('aportacion', 100, '2026-08-01'), C('aportacion', 100, '2026-09-01'), C('retirada', 300, '2026-10-01')], '2026-12-06').estimate.none, 'ritmo');
  assert.equal(G.progress(goal({ status: 'pausado' }), [C('aportacion', 300, '2026-08-01'), C('aportacion', 300, '2026-09-01')], '2026-12-06').estimate.none, 'pausado');
});
test('formulario de aportación/retirada: importe > 0, no retirar más de lo conseguido, fecha válida', () => {
  const g = goal(), pr = G.progress(g, [], '2026-12-06');   // conseguido 200
  assert.ok(G.validateContribution({ kind: 'aportacion', amount: '50', date: '2026-12-01' }, g, pr).ok);
  assert.ok(G.validateContribution({ kind: 'retirada', amount: '200,00', date: '2026-12-01' }, g, pr).ok);
  assert.ok(G.validateContribution({ kind: 'retirada', amount: '200,01', date: '2026-12-01' }, g, pr).errors.amount);
  assert.ok(G.validateContribution({ kind: 'aportacion', amount: '0', date: '2026-12-01' }, g, pr).errors.amount);
  assert.ok(G.validateContribution({ kind: 'aportacion', amount: '5', date: '2026-05-01' }, g, pr).errors.date);
  assert.ok(G.validateContribution({ kind: 'aportacion', amount: '5', date: '2099-01-01' }, g, pr).errors.date);
  assert.ok(G.validateContribution({ kind: 'aportacion', amount: '5', date: '2026-12-01' }, goal({ status: 'cancelado' }), pr).errors.kind);
});

/* ---------- F7.5 · Cuentas, reservado, edición ---------- */
const accts = [{ id: 'rv', name: 'Revolut', balance: 3000, isArchived: false }, { id: 'tr', name: 'Trade Republic', balance: 10000, isArchived: false }, { id: 'pr', name: 'Principal', balance: 500, isArchived: false }];
const viv = { id: 'viv', name: 'Vivienda', target: 20000, initial: 0, startDate: '2026-06-01', status: 'activo', accountIds: ['rv', 'tr'] };
const vac = { id: 'vac', name: 'Vacaciones', target: 1500, initial: 0, startDate: '2026-06-01', status: 'activo', accountIds: ['rv'] };
const old = { id: 'old', name: 'Viejo', target: 900, initial: 0, startDate: '2026-01-01', status: 'completado', accountIds: ['rv'] };
const ops = [
  { id: 'o1', goalId: 'viv', kind: 'aportacion', amount: 500, accountId: 'rv', date: '2026-07-01', createdAt: '1' },
  { id: 'o2', goalId: 'vac', kind: 'aportacion', amount: 1500, accountId: 'rv', date: '2026-07-02', createdAt: '2' },
  { id: 'o3', goalId: 'vac', kind: 'retirada', amount: 400, accountId: 'rv', date: '2026-08-01', createdAt: '3' },
  { id: 'o4', goalId: 'old', kind: 'aportacion', amount: 900, accountId: 'rv', date: '2026-03-01', createdAt: '0' }];
const ctx = { accounts: accts, goals: [viv, vac, old], contributions: ops };

test('reservado por cuenta: varios objetivos de la misma cuenta, sin contar finalizados; el patrimonio no cambia', () => {
  assert.deepEqual(plain(G.reservedByAccount(ctx.goals, ops)), { rv: 1600 });   // 500 + 1500 − 400 (el completado no reserva)
  const al = G.accountAllocation(accts, ctx.goals, ops);
  assert.deepEqual(plain(al.map(a => [a.id, a.balance, a.reserved, a.free])), [['rv', 3000, 1600, 1400], ['tr', 10000, 0, 10000], ['pr', 500, 0, 500]]);
  assert.equal(al.reduce((s, a) => s + a.balance, 0), 13500, 'el total sigue siendo la suma de saldos: lo reservado no se suma');
});
test('aportación: cuenta obligatoria y del objetivo; no más que lo libre de la cuenta', () => {
  const pr = G.progress(viv, ops, '2026-12-06');
  const base = { kind: 'aportacion', date: '2026-12-01' };
  assert.ok(G.validateContribution({ ...base, amount: '1.400,00', accountId: 'rv' }, viv, pr, null, ctx).ok);
  assert.match(G.validateContribution({ ...base, amount: '1.400,01', accountId: 'rv' }, viv, pr, null, ctx).errors.amount, /solo quedan 1.400,00 €/);
  assert.ok(G.validateContribution({ ...base, amount: '10', accountId: '' }, viv, pr, null, ctx).errors.accountId);
  assert.ok(G.validateContribution({ ...base, amount: '10', accountId: 'pr' }, viv, pr, null, ctx).errors.accountId, 'Principal no es cuenta de Vivienda');
  assert.equal(G.validateContribution({ ...base, amount: '10', accountId: 'tr' }, viv, pr, null, ctx).values.accountId, 'tr');
});
test('edición: la operación editada no se cuenta dos veces (ni en lo libre ni en lo conseguido)', () => {
  // Editar o1 (500 en Revolut) a 1.900: libre sin o1 = 3000 − 1100 = 1900 → válido; 1.900,01 no
  const prV = G.progress(viv, ops, '2026-12-06');
  assert.ok(G.validateContribution({ kind: 'aportacion', amount: '1.900', accountId: 'rv', date: '2026-07-01', editingId: 'o1' }, viv, prV, null, ctx).ok);
  assert.ok(G.validateContribution({ kind: 'aportacion', amount: '1.900,01', accountId: 'rv', date: '2026-07-01', editingId: 'o1' }, viv, prV, null, ctx).errors.amount);
  // Editar la retirada o3 (400) de Vacaciones: sin ella hay 1.500 → se puede subir a 1.500, no a 1.500,01
  const prA = G.progress(vac, ops, '2026-12-06');
  assert.ok(G.validateContribution({ kind: 'retirada', amount: '1500', accountId: 'rv', date: '2026-08-01', editingId: 'o3' }, vac, prA, null, ctx).ok);
  assert.ok(G.validateContribution({ kind: 'retirada', amount: '1500,01', accountId: 'rv', date: '2026-08-01', editingId: 'o3' }, vac, prA, null, ctx).errors.amount);
});
