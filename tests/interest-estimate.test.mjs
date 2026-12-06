/* Pruebas de F6.2 (estimación de intereses). Sin dependencias:  node --test tests/interest-estimate.test.mjs
   Cada resultado esperado está calculado a mano (en el comentario de la prueba), no sacado del propio motor. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
function boot(extra = {}) {
  const win = { ...extra }; win.window = win;
  vm.createContext(win);
  for (const f of ['accounts.js', 'interest-estimate.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
  return win;
}
const E = boot().InterestEstimate;
const plain = o => JSON.parse(JSON.stringify(o));
const deq = (a, b, m) => assert.deepEqual(plain(a), b, m);   // los objetos vienen del contexto vm: se comparan como JSON

const NOV = { start: '2026-11-01', end: '2026-11-30' };            // 30 días
const NO_LIMITS = [{ validFrom: '2026-01-01', maxBalance: null, minBalance: null, createdAt: 'a' }];   // «sin tope ni mínimo» confirmado
const base = (o = {}) => ({ ...NOV, openingBalance: 1000, openingDate: '2026-01-01', interestStart: '2026-01-01', movements: [],
  rates: [{ tin: 2, tae: null, validFrom: '2026-01-01', createdAt: 'a' }], conditions: NO_LIMITS, today: '2026-12-06', ...o });
const close = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, (m || '') + ' ' + a + ' ≠ ' + b);

test('un tramo, TIN 2 %: 1.000 × 2 % × 30/365 = 1,6438 → 1,64; retención 19 % = 0,31; neto 1,33', () => {
  const r = E.estimate(base());
  assert.ok(r.ok); assert.equal(r.status, 'fiable'); assert.equal(r.estimated, true);
  assert.equal(r.segments.length, 1);
  deq([r.gross, r.withholding, r.net], [1.64, 0.31, 1.33]);
  assert.equal(r.segments[0].rateType, 'TIN');
});

test('cambio de saldo y de tipo en el mismo periodo → 3 tramos (0,5479 + 0,8219 + 1,2329 = 2,6027 → 2,60)', () => {
  // +500 el 11/11 (el día del movimiento ya cuenta con el saldo nuevo); TIN 3 % desde el 21/11
  const r = E.estimate(base({
    movements: [{ date: '2026-11-11', amount: 500 }],
    rates: [{ tin: 2, validFrom: '2026-01-01', createdAt: 'a' }, { tin: 3, validFrom: '2026-11-21', createdAt: 'b' }] }));
  assert.equal(r.segments.length, 3);
  deq(r.segments.map(s => [s.from, s.to, s.days, s.balance, s.ratePct]),
    [['2026-11-01', '2026-11-10', 10, 1000, 2], ['2026-11-11', '2026-11-20', 10, 1500, 2], ['2026-11-21', '2026-11-30', 10, 1500, 3]]);
  close(r.segments[0].gross, 1000 * 0.02 * 10 / 365); close(r.segments[1].gross, 1500 * 0.02 * 10 / 365); close(r.segments[2].gross, 1500 * 0.03 * 10 / 365);
  deq([r.gross, r.withholding, r.net], [2.6, 0.49, 2.11]);
  assert.equal(r.status, 'fiable');
});

test('los movimientos pendientes no suman al saldo, pero se avisa de ellos', () => {
  const r = E.estimate(base({ movements: [{ date: '2026-11-11', amount: 1000, pending: true }] }));
  assert.equal(r.segments.length, 1); deq([r.gross, r.net], [1.64, 1.33]);
  assert.ok(r.warnings.some(w => w.code === 'PENDIENTES'));
  assert.equal(r.status, 'fiable');   // es solo un aviso informativo
});

test('tope de saldo remunerado: saldo 1.500, tope 1.000, TIN 3 % → 1.000 × 3 % × 30/365 = 2,4658 → 2,47', () => {
  const r = E.estimate(base({ openingBalance: 1500, rates: [{ tin: 3, validFrom: '2026-01-01', createdAt: 'a' }],
    conditions: [{ validFrom: '2026-01-01', maxBalance: 1000, minBalance: null, createdAt: 'a' }] }));
  assert.equal(r.segments[0].balance, 1500); assert.equal(r.segments[0].remunerated, 1000);   // total ≠ remunerado
  deq([r.gross, r.withholding, r.net], [2.47, 0.47, 2]);
});

test('saldo mínimo: por debajo no se remunera nada; al cruzarlo (día 16) empieza', () => {
  // 1.000 los días 1–15 (mínimo 1.500 → 0) y 2.000 los días 16–30 (15 días): 2.000 × 2 % × 15/365 = 1,6438 → 1,64
  const r = E.estimate(base({ movements: [{ date: '2026-11-16', amount: 1000 }],
    conditions: [{ validFrom: '2026-01-01', maxBalance: null, minBalance: 1500, createdAt: 'a' }] }));
  assert.equal(r.segments.length, 2);
  deq(r.segments.map(s => [s.state, s.remunerated]), [['sin_remunerado', 0], ['ok', 2000]]);
  assert.equal(r.gross, 1.64);
});

test('las condiciones cambian a mitad de periodo: tope 1.000 hasta el 15 y sin tope desde el 16 (saldo 1.500)', () => {
  // 1.000 × 2 % × 15/365 + 1.500 × 2 % × 15/365 = 2,0548 → 2,05
  const r = E.estimate(base({ openingBalance: 1500, conditions: [
    { validFrom: '2026-01-01', maxBalance: 1000, minBalance: null, createdAt: 'a' }, { validFrom: '2026-11-16', maxBalance: null, minBalance: null, createdAt: 'b' }] }));
  deq(r.segments.map(s => [s.days, s.remunerated]), [[15, 1000], [15, 1500]]);
  assert.equal(r.gross, 2.05);
});

test('TAE: 2.000 × 30 × ((1,03)^(1/365) − 1) = 4,8592 → 4,86 (y no 4,93, que sería usar el TAE como TIN)', () => {
  const r = E.estimate(base({ openingBalance: 2000, rates: [{ tin: null, tae: 3, validFrom: '2026-01-01', createdAt: 'a' }] }));
  assert.equal(r.segments[0].rateType, 'TAE'); assert.equal(r.gross, 4.86); assert.notEqual(r.gross, 4.93);
  deq([r.withholding, r.net], [0.92, 3.94]);   // 4,86 × 19 % = 0,9234 → 0,92
});

test('si una vigencia tiene TIN y TAE se calcula con el TIN y se avisa; el TAE no se mezcla', () => {
  const r = E.estimate(base({ rates: [{ tin: 2, tae: 2.5, validFrom: '2026-01-01', createdAt: 'a' }] }));
  assert.equal(r.segments[0].rateType, 'TIN'); assert.equal(r.gross, 1.64); assert.match(r.segments[0].note, /TAE/);
});

test('una vigencia corregida (misma fecha) usa la creada más tarde', () => {
  const r = E.estimate(base({ rates: [{ tin: 9, validFrom: '2026-01-01', createdAt: '2026-01-02' }, { tin: 2, validFrom: '2026-01-01', createdAt: '2026-01-03' }] }));
  assert.equal(r.segments[0].ratePct, 2); assert.equal(r.gross, 1.64);
});

test('un tipo programado para después del periodo no se aplica', () => {
  const r = E.estimate(base({ rates: [{ tin: 2, validFrom: '2026-01-01', createdAt: 'a' }, { tin: 8, validFrom: '2026-12-01', createdAt: 'b' }] }));
  assert.equal(r.segments.length, 1); assert.equal(r.segments[0].ratePct, 2);
});

test('inicio de remuneración a mitad de periodo: los días anteriores cuentan 0 sin ser «datos que faltan»', () => {
  // solo 15 días: 1.000 × 2 % × 15/365 = 0,8219 → 0,82
  const r = E.estimate(base({ interestStart: '2026-11-16' }));
  deq(r.segments.map(s => s.state), ['antes_inicio', 'ok']); assert.equal(r.gross, 0.82);
  assert.equal(r.daysMissing, 0); assert.equal(r.status, 'fiable');
});

test('datos que faltan: sin ningún tipo → sin datos; tipo desde mitad de periodo → parcial con los días excluidos', () => {
  const none = E.estimate(base({ rates: [] }));
  assert.equal(none.status, 'sin_datos'); assert.equal(none.gross, 0); assert.ok(none.warnings.some(w => w.code === 'SIN_TIPO'));

  const part = E.estimate(base({ rates: [{ tin: 2, validFrom: '2026-11-16', createdAt: 'a' }] }));
  assert.equal(part.status, 'parcial'); assert.equal(part.daysMissing, 15); assert.equal(part.gross, 0.82);   // solo los 15 días con tipo
  assert.match(part.warnings.find(w => w.code === 'SIN_TIPO').message, /01\/11\/2026 – 15\/11\/2026/);
});

test('sin condiciones guardadas la estimación es parcial y no inventa tope ni mínimo', () => {
  const r = E.estimate(base({ conditions: [], conditionsText: 'Hasta 50.000 € al 2 %' }));
  assert.equal(r.status, 'parcial'); assert.equal(r.gross, 1.64);   // saldo total, sin tope aplicado
  const w = r.warnings.find(x => x.code === 'SIN_CONDICIONES'); assert.ok(w); assert.match(w.message, /texto libre/);
  assert.equal(r.segments[0].conditionKnown, false);
});

test('sin fecha de inicio de remuneración → parcial; saldo anterior a la fecha de saldo inicial → días sin saldo', () => {
  assert.ok(E.estimate(base({ interestStart: null })).warnings.some(w => w.code === 'SIN_INICIO'));
  const r = E.estimate(base({ openingDate: '2026-11-16', interestStart: null }));
  assert.equal(r.daysMissing, 15); assert.equal(r.status, 'parcial'); assert.equal(r.gross, 0.82);
});

test('periodo con días futuros → proyección parcial', () => {
  const r = E.estimate(base({ start: '2026-12-01', end: '2026-12-31' }));   // hoy 2026-12-06
  const w = r.warnings.find(x => x.code === 'FUTURO'); assert.ok(w); assert.equal(w.days, 25); assert.equal(r.status, 'parcial');
  assert.ok(r.segments.some(s => s.future) && r.segments.some(s => !s.future));
});

test('saldo negativo o cero no remunera', () => {
  const r = E.estimate(base({ openingBalance: -50 }));
  assert.equal(r.gross, 0); assert.equal(r.segments[0].state, 'sin_remunerado');
});

test('año completo: 12 meses; cada mes se redondea y el total es la suma de los meses (24,96, no 25,00)', () => {
  // 1.000 al 2,5 % todo 2025. Meses de 31 d: 2,1233 → 2,12 (×7 = 14,84); de 30 d: 2,0548 → 2,05 (×4 = 8,20); febrero: 1,9178 → 1,92
  // Retención por mes: 0,40 (×7 = 2,80) + 0,39 (×4 = 1,56) + 0,36 = 4,72 → neto 24,96 − 4,72 = 20,24
  const r = E.estimate(base({ start: '2025-01-01', end: '2025-12-31', openingDate: '2025-01-01', interestStart: '2025-01-01',
    rates: [{ tin: 2.5, validFrom: '2025-01-01', createdAt: 'a' }], conditions: [{ validFrom: '2025-01-01', maxBalance: null, minBalance: null, createdAt: 'a' }] }));
  assert.equal(r.byMonth.length, 12); assert.equal(r.byMonth.reduce((n, m) => n + m.days, 0), 365); assert.equal(r.period.days, 365);
  deq(r.byMonth.map(m => m.gross), [2.12, 1.92, 2.12, 2.05, 2.12, 2.05, 2.12, 2.12, 2.05, 2.12, 2.05, 2.12]);
  deq([r.gross, r.withholding, r.net], [24.96, 4.72, 20.24]);
  assert.equal(r.status, 'fiable');
});

test('los tramos nunca cruzan de mes: un cambio de saldo a mitad de mes da dos tramos en ese mes', () => {
  const r = E.estimate(base({ start: '2026-10-15', end: '2026-11-15', movements: [{ date: '2026-11-05', amount: 100 }] }));
  deq(r.segments.map(s => [s.from, s.to, s.balance]), [['2026-10-15', '2026-10-31', 1000], ['2026-11-01', '2026-11-04', 1000], ['2026-11-05', '2026-11-15', 1100]]);
  deq(r.byMonth.map(m => [m.month, m.days]), [['2026-10', 17], ['2026-11', 15]]);
});

test('periodos no válidos y retención configurable', () => {
  assert.equal(E.estimate(base({ start: '2026-11-30', end: '2026-11-01' })).ok, false);
  assert.equal(E.estimate(base({ start: 'x' })).ok, false);
  assert.equal(E.estimate(base({ withholdingPct: 120 })).ok, false);
  const r = E.estimate(base({ withholdingPct: 0 })); deq([r.withholding, r.net], [0, 1.64]);
});

test('periodFor: mes y año', () => {
  deq(plain(E.periodFor('mes', '2026-02')), { start: '2026-02-01', end: '2026-02-28' });
  deq(plain(E.periodFor('mes', '2028-02')), { start: '2028-02-01', end: '2028-02-29' });
  deq(plain(E.periodFor('anio', '2026')), { start: '2026-01-01', end: '2026-12-31' });
  assert.equal(E.periodFor('mes', '2026-13'), null); assert.equal(E.periodFor('anio', 'abc'), null);
});

test('lo abonado se suma aparte y la estimación no lo toca; un abono que solo roza el periodo no se suma', () => {
  const paid = [
    { periodStart: '2026-11-01', periodEnd: '2026-11-30', gross: 1.64, withholding: 0.31, net: 1.33 },
    { periodStart: '2026-10-16', periodEnd: '2026-11-15', gross: 5, withholding: 1, net: 4 },
    { periodStart: '2026-10-01', periodEnd: '2026-10-31', gross: 9, withholding: 2, net: 7 }];
  const p = E.paidInRange(paid, '2026-11-01', '2026-11-30');
  deq(plain(p), { count: 1, partial: 1, gross: 1.64, withholding: 0.31, net: 1.33 });
  const r = E.estimate(base());
  assert.equal(r.estimated, true); assert.equal('paid' in r, false);
});

test('validateCondition: vacío = sin tope / sin mínimo; importes y orden', () => {
  const ok = E.validateCondition({ validFrom: '2026-01-01', maxBalance: '', minBalance: '', note: '' });
  assert.ok(ok.ok); deq(plain(ok.values), { validFrom: '2026-01-01', maxBalance: null, minBalance: null, note: null });
  const v = E.validateCondition({ validFrom: '2026-01-01', maxBalance: '50.000,00', minBalance: '1.000', note: ' tope del banco ' });
  deq([v.ok, v.values.maxBalance, v.values.minBalance, v.values.note], [true, 50000, 1000, 'tope del banco']);
  assert.ok(E.validateCondition({ validFrom: '2026-01-01', maxBalance: '1.000', minBalance: '2.000' }).errors.minBalance);
  assert.ok(E.validateCondition({ validFrom: '2026-01-01', maxBalance: '0' }).errors.maxBalance);
  assert.ok(E.validateCondition({ validFrom: '2026-01-01', maxBalance: 'abc' }).errors.maxBalance);
  assert.ok(E.validateCondition({ validFrom: '' }).errors.validFrom);
  assert.equal(E.validateCondition({ validFrom: '2030-01-01' }).ok, true);   // una vigencia programada es válida
});

/* ---------- Acceso a datos: solo lectura de movimientos; solo se escribe en la tabla de condiciones ---------- */
function fakeSupa(ledger, conds = [], condError = null) {
  const log = [];
  const client = { from(name) {
    const q = { name, filters: {},
      select() { return q; }, eq() { return q; }, order() { return q; },
      range(a, b) { q.r = [a, b]; return q; },
      insert(row) { log.push(['insert', name, row]); return Promise.resolve({ error: null }); },
      then(res, rej) {
        log.push(['select', name]);
        const out = name === 'account_ledger' ? { data: (q.r && q.r[0] > 0) ? [] : ledger, error: null } : condError ? { data: null, error: condError } : { data: conds, error: null };
        return Promise.resolve(out).then(res, rej);
      } };
    return q;
  } };
  return { win: boot({ Supa: { client, errorKind: () => 'otro' } }), log };
}

test('loadData: lee el libro (sin repetidos, con pendientes marcados) y las condiciones; no escribe nada', async () => {
  const ledger = [
    { account_id: 'R', occurred_on: '2026-11-02', kind: 'ingreso', signed_amount: '100.00', status: 'confirmado', source: 'movement', source_id: 'm1' },
    { account_id: 'R', occurred_on: '2026-11-02', kind: 'ingreso', signed_amount: '100.00', status: 'confirmado', source: 'movement', source_id: 'm1' },   // apunte repetido
    { account_id: 'R', occurred_on: '2026-11-03', kind: 'gasto', signed_amount: '-20.00', status: 'pendiente', source: 'movement', source_id: 'm2' }];
  const { win, log } = fakeSupa(ledger, [{ id: 'c1', account_id: 'R', valid_from: '2026-01-01', max_balance: '5000.00', min_balance: null, note: null, created_at: 't' }]);
  const r = await win.InterestEstimate.loadData('R');
  assert.ok(r.ok);
  deq(plain(r.movements), [{ date: '2026-11-02', amount: 100, pending: false }, { date: '2026-11-03', amount: -20, pending: true }]);
  deq([r.conditions[0].maxBalance, r.conditions[0].minBalance], [5000, null]);
  assert.ok(log.every(l => l[0] === 'select'), 'solo lecturas');
});

test('loadData: si falta la tabla de condiciones, la estimación sigue y se marca el SQL pendiente', async () => {
  const { win } = fakeSupa([], [], { code: 'PGRST205', message: "Could not find the table 'public.account_remuneration_conditions' in the schema cache" });
  const r = await win.InterestEstimate.loadData('R');
  assert.ok(r.ok); assert.equal(r.conditionsMissing, true); deq(plain(r.conditions), []);
});

test('saveCondition: solo inserta en account_remuneration_conditions (nunca en movements ni en interest_payments)', async () => {
  const { win, log } = fakeSupa([]);
  const v = win.InterestEstimate.validateCondition({ validFrom: '2026-01-01', maxBalance: '5000', minBalance: '', note: '' }).values;
  const r = await win.InterestEstimate.saveCondition('R', v);
  assert.ok(r.ok);
  deq(plain(log), [['insert', 'account_remuneration_conditions', { account_id: 'R', valid_from: '2026-01-01', max_balance: 5000, min_balance: null, note: null }]]);
});
