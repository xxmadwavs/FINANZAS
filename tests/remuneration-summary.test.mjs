/* Pruebas de F6.5 (resumen de remuneración). Sin dependencias:  node --test tests/remuneration-summary.test.mjs
   Los importes esperados están calculados a mano en cada comentario. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'interest-estimate.js', 'remuneration-summary.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const S = win.RemunerationSummary, E = win.InterestEstimate;
const plain = o => JSON.parse(JSON.stringify(o));

const TODAY = '2026-12-06';
const acc = (o = {}) => ({ id: 'tr', name: 'Trade Republic', kind: 'remunerada', openingBalance: 1000, openingDate: '2026-01-01', interestStart: '2026-01-01',
  interestPayout: 'mensual', conditions: 'Hasta 50.000 €', balance: 1000,
  rates: [{ tin: 2, tae: 2.02, validFrom: '2026-01-01', createdAt: 'a', state: 'vigente' }], ...o });
const NO_LIMITS = [{ validFrom: '2026-01-01', maxBalance: null, minBalance: null, createdAt: 'a' }];
const data = { movements: [], conditions: NO_LIMITS };
const pay = (o = {}) => ({ accountId: 'tr', origin: 'abonado_banco', paidOn: '2026-12-01', periodStart: '2026-11-01', periodEnd: '2026-11-30',
  gross: 1.70, withholding: 0.32, net: 1.38, createdAt: 'x', ...o });

test('periodos: mes hasta hoy, mes completo y año natural', () => {
  assert.deepEqual(plain(S.periods(TODAY)), { mtd: { start: '2026-12-01', end: '2026-12-06' }, month: { start: '2026-12-01', end: '2026-12-31' }, year: { start: '2026-01-01', end: '2026-12-31' } });
  assert.deepEqual(plain(S.lastMonths(TODAY, 3)), ['2026-10', '2026-11', '2026-12']);
});

test('configurado: tipo vigente, corrección a igual fecha gana la más reciente, programado y condiciones', () => {
  const a = acc({ rates: [
    { tin: 2, tae: null, validFrom: '2026-01-01', createdAt: 'a', state: 'corregido' },
    { tin: 2.25, tae: 2.27, validFrom: '2026-01-01', createdAt: 'b', state: 'vigente' },
    { tin: 1.5, tae: null, validFrom: '2027-01-01', createdAt: 'c', state: 'programado' }] });
  const c = S.configured(a, [{ validFrom: '2026-03-01', maxBalance: 50000, minBalance: null, createdAt: 'a' }], TODAY);
  assert.equal(c.tin, 2.25); assert.equal(c.tae, 2.27); assert.equal(c.rateFrom, '2026-01-01');
  assert.equal(c.scheduled.validFrom, '2027-01-01');
  assert.equal(c.condition.maxBalance, 50000); assert.equal(c.conditionsText, 'Hasta 50.000 €');
  assert.equal(c.missing.length, 0);
});

test('configurado: sin tipo, sin inicio y sin condiciones → se dice qué falta', () => {
  const c = S.configured(acc({ rates: [], interestStart: null }), [], TODAY);
  assert.equal(c.tin, null);
  assert.equal(c.missing.length, 3);
});

test('estimaciones: mes hasta hoy (6 días), mes (31 días) y año (365 días) con 1.000 € al 2 % TIN', () => {
  const r = S.estimates(acc(), data, TODAY, E.estimate);
  // 1000 × 0,02 × 6/365 = 0,3288 → 0,33 ; 1000 × 0,02 × 31/365 = 1,6986 → 1,70
  assert.equal(r.mtd.gross, 0.33); assert.equal(r.month.gross, 1.70);
  // Año: cada mes se redondea: 31 días → 1,70 (×7), 30 días → 1,64 (×4), 28 días → 1,53 → 11,90 + 6,56 + 1,53 = 19,99
  assert.equal(r.year.gross, 19.99);
  assert.equal(r.month.status, 'parcial');   // incluye días futuros: es una proyección y se avisa
  assert.ok(r.month.warnings.some(w => w.code === 'FUTURO'));
});

test('estimaciones: sin tipo → sin datos (nunca 0 € como si fuera real)', () => {
  const r = S.estimates(acc({ rates: [] }), data, TODAY, E.estimate);
  assert.equal(r.month.status, 'sin_datos');
  const m = S.monthlyEstimates(acc({ rates: [] }), data, ['2026-11', '2026-12'], TODAY, E.estimate);
  assert.equal(m[0].value, null);
});

test('cobrados: solo abonado_banco; calculados aparte; serie mensual por fecha de abono', () => {
  const rows = [pay(), pay({ paidOn: '2026-11-01', periodStart: '2026-10-01', periodEnd: '2026-10-31', gross: 1.75, withholding: 0.33, net: 1.42 }),
    pay({ origin: 'calculado', paidOn: '2026-10-01', gross: 9, withholding: 1, net: 8 })];
  const r = S.received(rows, ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(plain(r.total), { gross: 3.45, withholding: 0.65, net: 2.80, count: 2, _c: { gross: 345, withholding: 65, net: 280 } });
  assert.equal(r.last.paidOn, '2026-12-01');
  assert.deepEqual(r.byMonth.map(m => m.count), [0, 1, 1]);   // octubre: el calculado no cuenta
  assert.equal(r.byMonth[0].empty, true);
  assert.deepEqual(plain(r.byYear.map(y => [y.key, y.net])), [['2026', 2.8]]);
  const p = S.pendingCalculated(rows);
  assert.equal(p.count, 1); assert.equal(p.net, 8);
});

test('emparejado: cada abono con la estimación de su periodo; diferencia = abonado − estimado', () => {
  // Noviembre: 1000 × 0,02 × 30/365 = 1,6438 → 1,64 estimado; abonado 1,70 → +0,06
  const pairs = S.pair(acc(), data, [pay(), pay({ accountId: 'otra' })], TODAY, E.estimate);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].estimate.gross, 1.64);
  assert.equal(pairs[0].diffGross, 0.06);
  assert.ok(Math.abs(pairs[0].diffPct - 6 / 164 * 100) < 1e-9);
  const t = S.pairTotals(pairs);
  assert.deepEqual([t.count, t.paid, t.estimated, t.diff], [1, 1.7, 1.64, 0.06]);
});

test('emparejado: abono sin tipo en su periodo → no comparable, no se inventa diferencia', () => {
  const pairs = S.pair(acc({ rates: [{ tin: 2, validFrom: '2026-12-01', createdAt: 'a' }] }), data, [pay()], TODAY, E.estimate);
  assert.equal(pairs[0].comparable, false); assert.equal(pairs[0].diffGross, null);
  assert.equal(S.pairTotals(pairs).skipped, 1);
});

test('serie de tipos: tipo aplicable a fin de cada mes (o hoy)', () => {
  const a = acc({ rates: [{ tin: 2, validFrom: '2026-01-01', createdAt: 'a' }, { tin: null, tae: 3, validFrom: '2026-12-01', createdAt: 'b' }, { tin: 1, validFrom: '2026-12-20', createdAt: 'c' }] });
  assert.deepEqual(plain(S.rateSeries(a, ['2025-12', '2026-11', '2026-12'], TODAY)),
    [{ key: '2025-12', value: null, type: null, from: null }, { key: '2026-11', value: 2, type: 'TIN', from: '2026-01-01' }, { key: '2026-12', value: 3, type: 'TAE', from: '2026-12-01' }]);
});

test('verificación: totales por cuenta frente a interest_monthly_totals', () => {
  const rows = [pay(), pay({ paidOn: '2026-11-01' })];
  assert.ok(S.crossCheck(rows, [{ account_id: 'tr', payments: 2, gross: '3.40', withholding: '0.64', net: '2.76' }]).ok);
  const bad = S.crossCheck(rows, [{ account_id: 'tr', payments: 1, gross: 1.7, withholding: 0.32, net: 1.38 }]);
  assert.equal(bad.ok, false);
  assert.deepEqual(plain(bad.mismatches.map(m => m.field)), ['gross', 'withholding', 'net', 'count']);
});
