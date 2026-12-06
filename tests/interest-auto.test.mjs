/* Pruebas de F6.4 (intereses automáticos, edición y eliminación). Sin dependencias:  node --test tests/interest-auto.test.mjs
   Los importes esperados están calculados a mano en el comentario de cada prueba, no sacados del propio motor. */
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
  for (const f of ['accounts.js', 'movements.js', 'interests.js', 'interest-estimate.js', 'interest-auto.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
  return win;
}
const W = boot(), A = W.InterestAuto, I = W.Interests, E = W.InterestEstimate;
const plain = o => JSON.parse(JSON.stringify(o));
const same = (a, b, m) => assert.deepEqual(plain(a), b, m);

// Trade Republic: remunerada, abono mensual, remunera desde el 1/12/2026, TIN 2 %, saldo inicial 1.000 € el 1/12/2026
const acc = (o = {}) => ({ id: 'T', name: 'Trade Republic', kind: 'remunerada', isArchived: false, interestPayout: 'mensual', interestStart: '2026-12-01',
  openingBalance: 1000, openingDate: '2026-12-01', conditions: null, rates: [{ tin: 2, tae: null, validFrom: '2026-12-01', createdAt: 'a' }], ...o });
const NO_LIMITS = [{ validFrom: '2026-12-01', maxBalance: null, minBalance: null, createdAt: 'a' }];
const inp = (o = {}) => ({ account: acc(), today: '2027-01-01', payments: [], skips: [], movements: [], conditions: NO_LIMITS, ...o });

test('enero: el abono de diciembre se genera con fecha 1/1/2027, bruto sin retención y neto con el 19 %', () => {
  // 1.000 € × 2 % × 31/365 = 1,69863… → 1,70 bruto; retención 19 % = 0,323 → 0,32; neto 1,38
  const p = A.plan(inp());
  assert.equal(p.create.length, 1);
  const v = p.create[0];
  same([v.accountId, v.paidOn, v.periodStart, v.periodEnd, v.gross, v.withholding, v.net, v.received, v.origin],
    ['T', '2027-01-01', '2026-12-01', '2026-12-31', 1.7, 0.32, 1.38, 1.38, 'calculado']);
});

test('diciembre: ingreso el día 2 → el día 1 usa el saldo menor, el resto el nuevo (suma diaria sin retención)', () => {
  // día 1: 100 € · día 2 a 31: 1.000 € (ingreso de 900 el día 2). 100×2 %×1/365 + 1000×2 %×30/365 = 0,005479 + 1,643836 = 1,649315 → 1,65
  const p = A.plan(inp({ account: acc({ openingBalance: 100 }), movements: [{ date: '2026-12-02', amount: 900, pending: false }] }));
  assert.equal(p.create[0].gross, 1.65);
  assert.equal(p.create[0].withholding, 0.31);   // 1,65 × 19 % = 0,3135 → 0,31
  assert.equal(p.create[0].net, 1.34);
});

test('no genera antes de que llegue el día del abono (mes en curso o recién cerrado sin llegar al día 1)', () => {
  same(A.plan(inp({ today: '2026-12-31' })).create, []);
  same(A.plan(inp({ today: '2026-12-06' })).create, []);
});

test('no duplica: cualquier abono (calculado o real) que toque el mes lo evita', () => {
  const pay = o => ({ periodStart: '2026-12-01', periodEnd: '2026-12-31', origin: 'abonado_banco', ...o });
  same(A.plan(inp({ payments: [pay()] })).create, []);
  same(A.plan(inp({ payments: [pay({ origin: 'calculado' })] })).create, []);
  same(A.plan(inp({ payments: [{ periodStart: '2026-12-05', periodEnd: '2026-12-05', origin: 'abonado_banco' }] })).create, [], 'un abono de un solo día ya cuenta');
});

test('un mes eliminado a mano (interest_auto_skips) no se vuelve a generar', () => {
  same(A.plan(inp({ skips: ['2026-12-01'] })).create, []);
});

test('solo cuentas remuneradas, activas, con abono mensual y fecha de inicio', () => {
  same(A.plan(inp({ account: acc({ kind: 'ahorro' }) })).create, []);
  same(A.plan(inp({ account: acc({ isArchived: true }) })).create, []);
  same(A.plan(inp({ account: acc({ interestPayout: 'diaria' }) })).create, []);
  same(A.plan(inp({ account: acc({ interestStart: null }) })).create, []);
  const sin = A.plan(inp({ account: acc({ interestPayout: null }) }));
  same(sin.create, []); assert.match(sin.notes[0].message, /Mensual/);
});

test('sin tipo de interés no se genera y se explica por qué', () => {
  const p = A.plan(inp({ account: acc({ rates: [] }) }));
  same(p.create, []); assert.equal(p.notes.length, 1); assert.match(p.notes[0].message, /diciembre de 2026/); assert.match(p.notes[0].message, /tipo de interés/);
});

test('sin condiciones guardadas SÍ genera (con el saldo total)', () => {
  const p = A.plan(inp({ conditions: [] }));
  assert.equal(p.create.length, 1); assert.equal(p.create[0].gross, 1.7);
});

test('con tope de saldo: solo se remunera hasta el tope (500 × 2 % × 31/365 = 0,849 → 0,85)', () => {
  const p = A.plan(inp({ conditions: [{ validFrom: '2026-12-01', maxBalance: 500, minBalance: null, createdAt: 'a' }] }));
  assert.equal(p.create[0].gross, 0.85);
});

test('mira como mucho los 3 últimos meses cerrados y nunca antes del inicio de la remuneración', () => {
  same(A.monthsToCheck('2026-12-01', '2027-01-01'), ['2026-12']);
  same(A.monthsToCheck('2025-01-01', '2027-01-01'), ['2026-10', '2026-11', '2026-12']);
  same(A.monthsToCheck('2026-12-01', '2026-12-20'), []);
});

test('el primer mes parcial empieza en la fecha de inicio de la remuneración', () => {
  // empieza el 16/12: 16 días × 1.000 × 2 % / 365 = 0,8767 → 0,88
  const p = A.plan(inp({ account: acc({ interestStart: '2026-12-16', openingDate: '2026-12-16' }) }));
  same([p.create[0].periodStart, p.create[0].gross], ['2026-12-16', 0.88]);
});

test('el abono generado cumple las reglas de validación del formulario y los CHECK de la tabla', () => {
  const v = A.plan(inp()).create[0];
  const r = I.validate({ accountId: 'T', received: String(v.received).replace('.', ','), paidOn: v.paidOn, periodStart: v.periodStart, periodEnd: v.periodEnd,
    gross: String(v.gross).replace('.', ','), withholding: String(v.withholding).replace('.', ','), net: String(v.net).replace('.', ',') }, ['T']);
  // la fecha del abono es futura respecto al reloj real del test: es el único error admisible aquí
  assert.deepEqual(Object.keys(r.errors).filter(k => k !== 'paidOn' && k !== 'periodEnd'), []);
  assert.ok(Math.abs(Math.round(v.net * 100) - (Math.round(v.gross * 100) - Math.round(v.withholding * 100))) <= 1);
});

test('buildParams: con origen lo envía; sin origen no (la base de datos usa abonado_banco)', () => {
  const v = A.plan(inp()).create[0];
  assert.equal(I.buildParams(v, 'Trade Republic').p_origin, 'calculado');
  assert.ok(!('p_origin' in I.buildParams({ ...v, origin: undefined }, 'Trade Republic')));
});

test('buildUpdateParams: manda el id y los importes corregidos, sin origen (la función lo deja como abonado_banco)', () => {
  const p = I.buildUpdateParams('abc', { paidOn: '2027-01-01', periodStart: '2026-12-01', periodEnd: '2026-12-31', received: 1.4, gross: 1.73, withholding: 0.33, net: 1.4, notes: null }, 'Trade Republic');
  same(p, { p_id: 'abc', p_paid_on: '2027-01-01', p_period_start: '2026-12-01', p_period_end: '2026-12-31', p_received: 1.4, p_gross: 1.73, p_withholding: 0.33, p_net: 1.4,
    p_description: 'Intereses Trade Republic · 01/12/2026 – 31/12/2026', p_notes: null });
});

test('paidInRange: un abono calculado no cuenta como dato real del banco', () => {
  const mk = o => ({ periodStart: '2026-12-01', periodEnd: '2026-12-31', gross: 1.7, withholding: 0.32, net: 1.38, ...o });
  const r = E.paidInRange([mk({ origin: 'calculado' }), mk({ origin: 'abonado_banco', gross: 2, withholding: 0.38, net: 1.62 })], '2026-12-01', '2026-12-31');
  same([r.count, r.gross, r.net], [1, 2, 1.62]);
});

test('totals e isCalculated: la ficha solo suma lo abonado de verdad', () => {
  assert.ok(I.isCalculated({ origin: 'calculado' })); assert.ok(!I.isCalculated({ origin: 'abonado_banco' })); assert.ok(!I.isCalculated(null));
});

test('remove: borra el ingreso; si era calculado anota el mes para no regenerarlo', async () => {
  const calls = [];
  const client = { from: t => ({ insert: async row => { calls.push(['insert', t, row]); return { error: null }; } }) };
  const w = boot({ Supa: { client } });
  w.Movements = { remove: async (kind, id) => { calls.push(['remove', kind, id]); return { ok: true }; } };   // movements.js ya cargado: se sustituye después
  const calc = { id: 'p1', movementId: 'm1', accountId: 'T', periodEnd: '2026-12-31', origin: 'calculado' };
  const r = await w.Interests.remove(calc);
  assert.ok(r.ok); same(calls, [['remove', 'ingreso', 'm1'], ['insert', 'interest_auto_skips', { account_id: 'T', month_start: '2026-12-01' }]]);
  calls.length = 0;
  const r2 = await w.Interests.remove({ ...calc, origin: 'abonado_banco' });
  assert.ok(r2.ok); same(calls, [['remove', 'ingreso', 'm1']]);
});

test('update: llama a update_interest_payment y devuelve el error de «no existe» en claro', async () => {
  let called;
  const w = boot({ Supa: { client: { rpc: async (n, p) => { called = [n, p]; return { error: { message: 'INTEREST_NOT_FOUND', code: 'P0001' } }; } } } });
  const r = await w.Interests.update('x', { paidOn: '2027-01-01', periodStart: '2026-12-01', periodEnd: '2026-12-31', received: 1, gross: 1, withholding: 0, net: 1 }, 'T');
  assert.equal(called[0], 'update_interest_payment'); assert.equal(r.ok, false); assert.match(r.message, /ya no existe/);
});
