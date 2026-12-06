/* Pruebas de F6.1 (intereses abonados). Sin dependencias:  node --test tests/interests.test.mjs
   Cargan accounts.js, movements.js e interests.js tal cual, en un «window» simulado. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const same = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
function boot(extra = {}) {
  const win = { ...extra }; win.window = win;
  vm.createContext(win);
  for (const f of ['accounts.js', 'movements.js', 'interests.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
  return win;
}
const I = boot().Interests;
const ACTIVE = ['R', 'T'];   // Revolut y Trade Republic (remuneradas activas)
const ok = (o = {}) => ({ accountId: 'R', received: '1,33', paidOn: '2026-12-01', periodStart: '2026-11-01', periodEnd: '2026-11-30', gross: '1,64', withholding: '0,31', net: '1,33', notes: '', requestId: 'q1', ...o });

test('eligible: solo cuentas remuneradas y activas (también las futuras)', () => {
  const list = [
    { id: 'S', kind: 'principal', isArchived: false }, { id: 'R', kind: 'remunerada', isArchived: false },
    { id: 'T', kind: 'remunerada', isArchived: false }, { id: 'X', kind: 'remunerada', isArchived: true },
    { id: 'N', kind: 'remunerada', isArchived: false }, { id: 'A', kind: 'ahorro', isArchived: false }];
  same(I.eligible(list).map(a => a.id), ['R', 'T', 'N']);
});

test('validate: caso correcto con retención', () => {
  const v = I.validate(ok(), ACTIVE);
  assert.ok(v.ok, JSON.stringify(v.errors));
  same([v.values.accountId, v.values.received, v.values.gross, v.values.withholding, v.values.net, v.values.paidOn, v.values.periodStart, v.values.periodEnd, v.values.notes],
    ['R', 1.33, 1.64, 0.31, 1.33, '2026-12-01', '2026-11-01', '2026-11-30', null]);
});

test('validate: sin retención se admite 0 y el neto es igual al bruto', () => {
  const v = I.validate(ok({ gross: '2,50', withholding: '0', net: '2,50', received: '2,50' }), ACTIVE);
  assert.ok(v.ok, JSON.stringify(v.errors));
  assert.equal(v.values.withholding, 0);
  assert.ok(I.validate(ok({ gross: '2,50', withholding: '0,00', net: '2,50', received: '2,50' }), ACTIVE).ok);
});

test('validate: la retención vacía es un error (hay que escribir 0)', () => {
  assert.match(I.validate(ok({ withholding: '' }), ACTIVE).errors.withholding, /escribe 0/);
});

test('validate: no se admiten importes negativos en ningún campo', () => {
  for (const k of ['received', 'gross', 'withholding', 'net']) {
    const v = I.validate(ok({ [k]: '-1' }), ACTIVE);
    assert.ok(!v.ok && v.errors[k], k + ' negativo debe fallar');
    assert.match(v.errors[k], /negativo/);
  }
});

test('validate: bruto, neto y recibido deben ser mayores que 0; formato inválido', () => {
  for (const k of ['received', 'gross', 'net']) assert.ok(I.validate(ok({ [k]: '0' }), ACTIVE).errors[k], k + ' = 0');
  assert.ok(I.validate(ok({ gross: 'abc' }), ACTIVE).errors.gross);
  assert.ok(I.validate(ok({ gross: '1,234' }), ACTIVE).errors.gross, 'más de 2 decimales');
  assert.ok(I.validate(ok({ gross: '' }), ACTIVE).errors.gross);
});

test('validate: la retención no puede superar el bruto', () => {
  const v = I.validate(ok({ gross: '1,00', withholding: '1,50', net: '0,01', received: '0,01' }), ACTIVE);
  assert.ok(v.errors.withholding);
});

test('validate: neto = bruto − retención con tolerancia de 1 céntimo por redondeos', () => {
  assert.ok(I.validate(ok({ gross: '0,57', withholding: '0,11', net: '0,45', received: '0,45' }), ACTIVE).ok, '0,57−0,11 = 0,46; 0,45 está a 1 céntimo');
  assert.ok(I.validate(ok({ gross: '0,57', withholding: '0,11', net: '0,47', received: '0,47' }), ACTIVE).ok, '1 céntimo por encima');
  const bad = I.validate(ok({ gross: '1,64', withholding: '0,31', net: '1,35', received: '1,35' }), ACTIVE);
  assert.ok(!bad.ok && bad.errors.net, '2 céntimos de diferencia: error');
  const bad2 = I.validate(ok({ gross: '10,00', withholding: '1,90', net: '10,00', received: '10,00' }), ACTIVE);
  assert.ok(bad2.errors.net, 'neto sin descontar retención');
});

test('netMatches: sin errores de coma flotante (0,1 + 0,2)', () => {
  assert.ok(I.netMatches(0.3, 0.1, 0.2));
  assert.ok(I.netMatches(1.1, 0.1, 1.0));
  assert.ok(!I.netMatches(1.1, 0.1, 0.98));
});

test('validate: el importe recibido debe coincidir con el neto', () => {
  const v = I.validate(ok({ received: '1,30' }), ACTIVE);
  assert.ok(v.errors.received);
  assert.ok(!v.errors.net);
});

test('validate: la cuenta debe ser una remunerada activa de la lista', () => {
  assert.ok(I.validate(ok({ accountId: 'S' }), ACTIVE).errors.accountId);
  assert.ok(I.validate(ok({ accountId: '' }), ACTIVE).errors.accountId);
});

test('validate: periodo anterior al abono permitido; periodo desordenado o posterior al abono, no', () => {
  assert.ok(I.validate(ok({ paidOn: '2026-12-05', periodStart: '2026-10-01', periodEnd: '2026-10-31' }), ACTIVE).ok, 'abono meses después del periodo');
  assert.ok(I.validate(ok({ paidOn: '2026-11-30', periodStart: '2026-11-30', periodEnd: '2026-11-30' }), ACTIVE).ok, 'mismo día (abono diario)');
  assert.ok(I.validate(ok({ periodStart: '2026-11-30', periodEnd: '2026-11-01' }), ACTIVE).errors.periodEnd, 'fin antes del inicio');
  assert.ok(I.validate(ok({ paidOn: '2026-11-15', periodEnd: '2026-11-30' }), ACTIVE).errors.periodEnd, 'el periodo acaba después del abono');
  assert.ok(I.validate(ok({ periodStart: '' }), ACTIVE).errors.periodStart);
  assert.ok(I.validate(ok({ periodEnd: '2026-02-30' }), ACTIVE).errors.periodEnd, 'fecha inexistente');
});

test('validate: la fecha de abono no puede ser futura (solo intereses ya abonados)', () => {
  const f = new Date(Date.now() + 3 * 864e5), p = n => String(n).padStart(2, '0');
  const iso = `${f.getFullYear()}-${p(f.getMonth() + 1)}-${p(f.getDate())}`;
  assert.match(I.validate(ok({ paidOn: iso, periodEnd: '2026-11-30' }), ACTIVE).errors.paidOn, /futura/);
});

test('validate: observaciones opcionales, recortadas y con máximo', () => {
  assert.equal(I.validate(ok({ notes: '  nov  ' }), ACTIVE).values.notes, 'nov');
  assert.equal(I.validate(ok({ notes: '   ' }), ACTIVE).values.notes, null);
  assert.ok(I.validate(ok({ notes: 'x'.repeat(1001) }), ACTIVE).errors.notes);
});

test('validate: formatos de importe españoles (1.250,40)', () => {
  const v = I.validate(ok({ gross: '1.250,40', withholding: '237,58', net: '1.012,82', received: '1.012,82' }), ACTIVE);
  assert.ok(v.ok, JSON.stringify(v.errors)); assert.equal(v.values.gross, 1250.4);
});

test('suggestNet: propone bruto − retención y nada si los datos no valen', () => {
  assert.equal(I.suggestNet('1,64', '0,31'), 1.33);
  assert.equal(I.suggestNet('0,3', '0,1'), 0.2);
  assert.equal(I.suggestNet('1,64', ''), null);
  assert.equal(I.suggestNet('1,00', '2,00'), null);
});

/* ---------- Guardado: cliente de Supabase simulado que replica register_interest_payment ---------- */
function fakeSupa({ failWith = null } = {}) {
  const db = { movements: [], interest_payments: [] }, calls = [];
  const accounts = { R: { kind: 'remunerada', archived: false, name: 'Revolut' }, T: { kind: 'remunerada', archived: false, name: 'Trade Republic' }, S: { kind: 'principal', archived: false, name: 'Santander' } };
  const client = {
    rpc(fn, p) {
      calls.push({ fn, p });
      if (failWith) return Promise.resolve({ data: null, error: failWith });
      const a = accounts[p.p_account_id];
      if (!a || a.kind !== 'remunerada' || a.archived) return Promise.resolve({ data: null, error: { code: 'P0001', message: 'INTEREST_ACCOUNT_INVALID' } });
      const m = { id: 'm' + (db.movements.length + 1), user_id: 'u1', account_id: p.p_account_id, occurred_on: p.p_paid_on, type: 'ingreso', amount: p.p_received, status: 'confirmado', description: p.p_description };
      const ip = { id: 'i' + (db.interest_payments.length + 1), user_id: 'u1', account_id: p.p_account_id, movement_id: m.id, paid_on: p.p_paid_on, period_start: p.p_period_start, period_end: p.p_period_end,
        received_amount: p.p_received, gross_amount: p.p_gross, withholding_amount: p.p_withholding, net_amount: p.p_net, origin: 'abonado_banco', notes: p.p_notes };
      db.movements.push(m); db.interest_payments.push(ip);
      return Promise.resolve({ data: ip.id, error: null });
    },
    from(table) {
      let rows = db[table].slice();
      const q = { select() { return q; }, order() { return q; }, eq(k, v) { rows = rows.filter(r => r[k] === v); return q; }, then(res, rej) { return Promise.resolve({ data: rows, error: null }).then(res, rej); } };
      return q;
    }
  };
  return { client, db, calls };
}
const wire = (f) => boot({ Supa: { client: f.client, errorKind: () => null } }).Interests;

test('create: una llamada atómica con todos los datos fiscales, intereses «abonado_banco» y asociados a su cuenta', async () => {
  const f = fakeSupa(), X = wire(f);
  const v = X.validate(ok({ notes: 'nov' }), ACTIVE);
  const r = await X.create(v.values, 'Revolut');
  assert.ok(r.ok);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].fn, 'register_interest_payment');
  same(f.calls[0].p, { p_account_id: 'R', p_paid_on: '2026-12-01', p_period_start: '2026-11-01', p_period_end: '2026-11-30', p_received: 1.33, p_gross: 1.64, p_withholding: 0.31, p_net: 1.33,
    p_description: 'Intereses Revolut · 01/11/2026 – 30/11/2026', p_notes: 'nov' });
  // el ingreso y el detalle quedan enlazados y con la misma cuenta
  const ip = f.db.interest_payments[0], m = f.db.movements[0];
  assert.equal(ip.movement_id, m.id); assert.equal(ip.account_id, m.account_id); assert.equal(m.type, 'ingreso'); assert.equal(m.status, 'confirmado');
  assert.equal(m.amount, ip.received_amount); assert.equal(ip.origin, 'abonado_banco');
});

test('create: el mismo token no guarda dos veces (doble clic); si falla se puede reintentar', async () => {
  const f = fakeSupa(), X = wire(f), v = X.validate(ok(), ACTIVE).values;
  const [a, b] = await Promise.all([X.create(v, 'Revolut'), X.create(v, 'Revolut')]);
  assert.ok(a.ok && b.ok); assert.equal(f.db.interest_payments.length, 1);
  const g = fakeSupa({ failWith: { code: '23514', message: 'check' } }), Y = wire(g), w = Y.validate(ok({ requestId: 'z' }), ACTIVE).values;
  assert.ok(!(await Y.create(w, 'Revolut')).ok); assert.ok(!(await Y.create(w, 'Revolut')).ok); assert.equal(g.calls.length, 2, 'tras un fallo el token se libera');
});

test('create: errores con mensaje en español (cuenta no válida, falta el SQL, sin sesión, restricción)', async () => {
  const v = I.validate(ok({ accountId: 'S' }), ['S']).values;
  const r1 = await wire(fakeSupa()).create(v, 'Santander'); assert.ok(!r1.ok); assert.match(r1.message, /remunerada activa/);
  const msg = async (error) => (await wire(fakeSupa({ failWith: error })).create(I.validate(ok({ requestId: Math.random() + '' }), ACTIVE).values, 'Revolut'));
  assert.ok((await msg({ code: 'PGRST202', message: 'Could not find the function' })).migration);
  assert.match((await msg({ code: 'PGRST301', message: 'JWT expired' })).message, /sesión/);
  assert.match((await msg({ code: '23514', message: 'violates check' })).message, /reglas/);
});

test('list: los abonos de una cuenta conservan toda la información fiscal y no se mezclan con otras cuentas', async () => {
  const f = fakeSupa(), X = wire(f);
  await X.create(X.validate(ok({ requestId: 'a' }), ACTIVE).values, 'Revolut');
  await X.create(X.validate(ok({ requestId: 'b', accountId: 'T', gross: '10,00', withholding: '0', net: '10,00', received: '10,00', notes: 'TR' }), ACTIVE).values, 'Trade Republic');
  const r = await X.list('R'), t = await X.list('T');
  assert.equal(r.data.length, 1); assert.equal(t.data.length, 1);
  same(r.data[0], { id: 'i1', accountId: 'R', movementId: 'm1', paidOn: '2026-12-01', periodStart: '2026-11-01', periodEnd: '2026-11-30', received: 1.33, gross: 1.64, withholding: 0.31, net: 1.33, origin: 'abonado_banco', notes: '' });
  same([t.data[0].gross, t.data[0].withholding, t.data[0].net, t.data[0].notes], [10, 0, 10, 'TR']);
});

test('totals: sumas fiscales exactas', () => {
  const t = I.totals([{ gross: 0.1, withholding: 0.1, net: 0 }, { gross: 0.2, withholding: 0.0, net: 0.2 }, { gross: 1.64, withholding: 0.31, net: 1.33 }]);
  same(t, { gross: 1.94, withholding: 0.41, net: 1.53, count: 3 });
});
