/* Simulador de gastos futuros · cálculo.  node --test tests/simulador.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const S = createRequire(import.meta.url)('../supabase/simulador.js');
const it = (o) => S.validateItem({ name: 'x', amount: 10, kind: 'gasto', freq: 'mensual', from: '2027-01', ...o });

test('validación de cada concepto', () => {
  assert.equal(it({}).ok, true);
  assert.equal(it({ amount: '1.234,56' }).value.amount, 1234.56);
  for (const [o, f] of [[{ name: ' ' }, 'name'], [{ amount: 0 }, 'amount'], [{ amount: -5 }, 'amount'], [{ kind: 'x' }, 'kind'], [{ freq: 'semanal' }, 'freq'],
    [{ from: '2027-13' }, 'from'], [{ to: '2026-12' }, 'to'], [{ to: 'mañana' }, 'to']]) assert.ok(it(o).errors && it(o).errors[f], f);
  assert.equal(S.cleanItems([{ name: 'ok', amount: 5, kind: 'gasto', freq: 'unico', from: '2027-02' }, { roto: true }, null]).length, 1);
});
test('cuándo se paga cada frecuencia', () => {
  const m = S.validateItem({ name: 'a', amount: 1, kind: 'gasto', freq: 'trimestral', from: '2027-02' }).value;
  assert.deepEqual(['2027-01', '2027-02', '2027-03', '2027-05', '2027-08'].map(k => S.occurs(m, k)), [false, true, false, true, true]);
  const y = { ...m, freq: 'anual' }; assert.deepEqual(['2027-02', '2027-03', '2028-02'].map(k => S.occurs(y, k)), [true, false, true]);
  const u = { ...m, freq: 'unico' }; assert.deepEqual(['2027-02', '2027-03'].map(k => S.occurs(u, k)), [true, false]);
  const e = { ...m, freq: 'mensual', to: '2027-04' }; assert.deepEqual(['2027-04', '2027-05'].map(k => S.occurs(e, k)), [true, false]);
});
test('base: media de los meses con datos, al céntimo', () => {
  const b = S.baseFrom([{ key: '2026-10', income: 2000, expense: 1500.10 }, { key: '2026-11', income: 2100, expense: 1400.05 }]);
  assert.deepEqual(b, { income: 2050, expense: 1450.08, saving: 599.92, months: 2, from: '2026-10', to: '2026-11' });
  assert.equal(S.baseFrom([]), null);
  assert.equal(S.baseFrom([{ key: '2026-11', income: 0, expense: 0, empty: true }]), null);
  assert.deepEqual(S.baseRange('2026-12-10'), { from: '2026-06', to: '2026-11' });
});
test('ejemplo: entrenador 200 €/mes + nutricionista 40 €/mes + primera consulta 70 € (una vez)', () => {
  const items = S.cleanItems([
    { name: 'Entrenador', amount: 200, kind: 'gasto', freq: 'mensual', from: '2027-01' },
    { name: 'Nutricionista', amount: 40, kind: 'gasto', freq: 'mensual', from: '2027-01' },
    { name: 'Primera consulta', amount: 70, kind: 'gasto', freq: 'unico', from: '2027-01' }]);
  const p = S.project({ income: 2000, expense: 1500 }, items, '2026-12-10', 10000), s = p.summary;
  assert.equal(p.months.length, 12); assert.equal(s.first, '2027-01'); assert.equal(s.last, '2027-12');
  assert.equal(p.months[0].extraExpense, 310); assert.equal(p.months[1].extraExpense, 240);
  assert.equal(s.extraExpense12, 240 * 12 + 70);                      // 2.950 €
  assert.equal(s.recurringMonthly, 240);
  assert.equal(s.avgExtraExpense, 245.83);                            // 2.950 / 12
  assert.equal(Math.round(s.pctOfIncome * 100) / 100, 12.29);
  assert.equal(s.savingBefore, 500);
  assert.equal(s.total12Before, 6000); assert.equal(s.total12After, 6000 - 2950); assert.equal(s.difference12, -2950);
  assert.equal(s.worthBefore, 16000); assert.equal(s.worthAfter, 13050);
  assert.deepEqual(s.negativeMonths, []);
});
test('avisa de los meses en negativo; un ingreso extra suma', () => {
  const p = S.project({ income: 1000, expense: 950 }, S.cleanItems([{ name: 'Gimnasio anual', amount: 300, kind: 'gasto', freq: 'anual', from: '2027-03' },
    { name: 'Paga extra', amount: 500, kind: 'ingreso', freq: 'unico', from: '2027-06' }]), '2026-12-31', null);
  assert.deepEqual(p.summary.negativeMonths, ['2027-03']);
  assert.equal(p.months[5].income, 1500); assert.equal(p.summary.total12After, 600 - 300 + 500); assert.equal(p.summary.worthAfter, null);
  assert.equal(S.project({ income: 0, expense: 100 }, [], '2026-12-01', null).summary.pctOfIncome, null);   // sin ingresos no se divide
});

test('F14.2 · otros fijos: validación y meses de pago', () => {
  const f = o => S.validateFixed({ name: 'Seguro', amount: 420, freq: 'anual', payMonth: 3, ...o });
  assert.equal(f({}).ok, true);
  assert.ok(f({ payMonth: null }).errors.payMonth);
  assert.equal(f({ freq: 'mensual', payMonth: 7 }).value.payMonth, null);
  assert.ok(f({ freq: 'semanal' }).errors.freq);
  const seg = f({}).value, bim = f({ freq: 'bimestral', payMonth: 2 }).value;
  assert.deepEqual(['2027-02', '2027-03', '2028-03'].map(k => S.fixedOccurs(seg, k)), [false, true, true]);
  assert.deepEqual(['2027-01', '2027-02', '2027-04', '2027-12'].map(k => S.fixedOccurs(bim, k)), [false, true, true, true]);
  assert.equal(S.fixedOccurs({ ...f({ freq: 'mensual' }).value, end: '2027-05' }, '2027-06'), false);
  assert.equal(S.fixedMonthly(seg), 35);
});
test('F14.2 · recurrentes: fechas reales de cada mes', () => {
  const alq = { type: 'gasto', amount: 750, frequency: 'mensual', start_date: '2026-01-31', end_date: null, status: 'activo' };
  assert.deepEqual(S.recurrenceByMonth(alq, '2027-01', '2027-03'), { '2027-01': 75000, '2027-02': 75000, '2027-03': 75000 });   // día 31 → último día de febrero
  const sem = { type: 'gasto', amount: 50, frequency: 'semanal', start_date: '2026-12-03', status: 'activo' };
  const m = S.recurrenceByMonth(sem, '2027-01', '2027-02');
  assert.deepEqual(m, { '2027-01': 4 * 5000, '2027-02': 4 * 5000 });          // cada 7 días desde el 3 dic: 7, 14, 21 y 28 ene · 4, 11, 18 y 25 feb
  assert.deepEqual(S.recurrenceByMonth({ ...alq, status: 'pausado' }, '2027-01', '2027-03'), {});
  assert.deepEqual(S.recurrenceByMonth({ ...alq, type: 'ingreso' }, '2027-01', '2027-03'), {});
  assert.deepEqual(S.recurrenceByMonth({ ...alq, end_date: '2027-02-15' }, '2027-01', '2027-03'), { '2027-01': 75000 });
  assert.deepEqual(S.recurrenceByMonth({ ...alq, start_date: '2027-02-10' }, '2027-01', '2027-03'), { '2027-02': 75000, '2027-03': 75000 });
  assert.equal(S.recurrenceMonthly(sem), 217.26);                               // 50 € × 365 / 12 / 7
});
test('F14.2 · sin contar los fijos dos veces, sueldo por mes y paga extra', () => {
  const base = { income: 2000, expense: 1500, from: '2026-06', to: '2026-11' };
  const recs = [{ type: 'gasto', amount: 750, frequency: 'mensual', start_date: '2026-01-01', status: 'activo' }];
  const extras = [S.validateFixed({ name: 'Seguro', amount: 420, freq: 'anual', payMonth: 9 }).value, S.validateFixed({ name: 'Luz', amount: 50, freq: 'mensual' }).value];
  const sp = S.splitBase(base, recs, extras);
  assert.deepEqual({ ...sp }, { fixed: 870, variable: 630, negative: false });   // 750 + 50 + 420/6 (septiembre cae en la base)
  const keys = S.monthKeys('2026-12-10'), fixed = S.fixedByMonth(recs, extras, keys), fx = {};
  keys.forEach(k => { fx[k] = fixed[k] / 100; });
  assert.equal(fx['2027-09'], 1220); assert.equal(fx['2027-01'], 800);
  const p = S.project({ income: 2000, variable: sp.variable, fixed: fx, incomes: { '2027-06': 3600, '2027-12': 3600 } }, [], '2026-12-10', null);
  assert.equal(p.months[5].salary, 3600); assert.equal(p.months[0].salary, 2000);
  assert.equal(p.months[8].expense, 630 + 1220);
  assert.equal(p.summary.total12Before, 2000 * 12 + 3200 - (630 * 12 + 800 * 12 + 420));   // 27.200 − 17.580 = 9.620
  assert.equal(p.summary.avgIncome, 2266.67); assert.equal(p.summary.avgFixed, 835);
  assert.equal(S.splitBase({ income: 1000, expense: 500, from: '2026-06', to: '2026-11' }, recs, []).negative, true);
});
