/* Pruebas de F5.5 (transferencias entre cuentas). Sin dependencias:  node --test tests/transfers.test.mjs
   Cargan accounts.js, movements.js y ficha.js tal cual, en un «window» simulado. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const same = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, `${a} ≠ ${b}`);

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
function boot(extra = {}) {
  const win = { ...extra }; win.window = win;
  vm.createContext(win);
  for (const f of ['accounts.js', 'movements.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
  return win;
}
function loadFicha() {   // ficha.js exporta su lógica pura por module.exports
  const win = { module: { exports: {} } }; win.window = win; vm.createContext(win);
  vm.runInContext(readFileSync(join(root, 'ficha.js'), 'utf8'), win, { filename: 'ficha.js' });
  return win.module.exports;
}
const W = boot(), M = W.Movements, F = loadFicha();
const ACTIVE = ['S', 'R', 'T'];                       // Santander, Revolut, Trade Republic (activas)
const NAMES = [{ id: 'S', name: 'Santander' }, { id: 'R', name: 'Revolut' }, { id: 'T', name: 'Trade Republic' }, { id: 'X', name: 'Archivada' }];

/* Cliente de Supabase simulado + réplica de account_ledger / account_balances (la vista real reparte transfers en dos patas con el mismo source_id) */
function fakeSupa() {
  const calls = [], db = { movements: [], transfers: [] };
  const client = { from(table) { return { insert(row) {
    calls.push({ table, row });
    const r = { id: table + (db[table].length + 1), ...row }; db[table].push(r);
    return { select() { return { single() { return Promise.resolve({ data: { id: r.id }, error: null }); } }; } };
  } }; } };
  return { client, calls, db };
}
function ledger(db) {
  const rows = [];
  db.movements.forEach(m => rows.push({ account_id: m.account_id, occurred_on: m.occurred_on, kind: m.type, signed_amount: m.type === 'gasto' ? -m.amount : m.amount, status: m.status, category_id: m.category_id, source: 'movement', source_id: m.id, description: m.description }));
  db.transfers.forEach(t => {
    rows.push({ account_id: t.from_account_id, occurred_on: t.occurred_on, kind: 'transferencia_salida', signed_amount: -t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
    rows.push({ account_id: t.to_account_id, occurred_on: t.occurred_on, kind: 'transferencia_entrada', signed_amount: t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
  });
  return rows;
}
const balances = (db, opening = {}) => { const b = { ...opening }; ledger(db).forEach(r => { b[r.account_id] = (b[r.account_id] || 0) + r.signed_amount; }); return b; };
const sessionOk = { getSession: () => Promise.resolve({ ok: true, user: { id: 'u1' } }) };
const wire = (f) => boot({ Supa: { client: f.client, errorKind: () => null }, Auth: sessionOk }).Movements;
const tf = (i) => ({ fromId: 'S', toId: 'R', amount: '500', date: '2026-12-05', description: '', ...i });

test('validateTransfer: los cinco campos; la descripción es opcional', () => {
  const v = M.validateTransfer(tf({}), ACTIVE);
  assert.ok(v.ok, JSON.stringify(v.errors));
  same([v.values.type, v.values.fromId, v.values.toId, v.values.amount, v.values.date, v.values.description], ['transferencia', 'S', 'R', 500, '2026-12-05', null]);
  assert.equal(M.validateTransfer(tf({ description: '  Ahorro del mes ' }), ACTIVE).values.description, 'Ahorro del mes');
  assert.ok(M.validateTransfer(tf({ description: 'x'.repeat(201) }), ACTIVE).errors.description, 'máximo 200 caracteres');
});

test('validateTransfer: origen y destino obligatorios, distintos y solo de las cuentas activas', () => {
  assert.ok(M.validateTransfer(tf({ fromId: '' }), ACTIVE).errors.fromId);
  assert.ok(M.validateTransfer(tf({ toId: '' }), ACTIVE).errors.toId);
  assert.ok(M.validateTransfer(tf({ toId: 'S' }), ACTIVE).errors.toId, 'origen = destino');
  assert.ok(M.validateTransfer(tf({ toId: 'X' }), ACTIVE).errors.toId, 'una cuenta archivada no está en la lista de activas');
  assert.ok(M.validateTransfer(tf({ fromId: 'X' }), ACTIVE).errors.fromId);
});

test('validateTransfer: importe mayor que 0 con formato válido y fecha no futura', () => {
  for (const bad of ['', '0', '-5', 'abc', '1,234']) assert.ok(M.validateTransfer(tf({ amount: bad }), ACTIVE).errors.amount, `importe «${bad}»`);
  assert.equal(M.validateTransfer(tf({ amount: '1.250,40' }), ACTIVE).values.amount, 1250.4);
  assert.ok(M.validateTransfer(tf({ date: '2099-01-01' }), ACTIVE).errors.date);
  assert.ok(M.validateTransfer(tf({ date: '' }), ACTIVE).errors.date);
});

test('«Nuevo movimiento» ya no ofrece transferencias; el filtro del historial sí las lista', () => {
  same(M.FORM_TYPES, ['ingreso', 'gasto']);
  assert.ok(M.ORDER.includes('transferencia'));
});

test('buildInsert: UNA fila en transfers que relaciona las dos cuentas, con importe, fecha y descripción', () => {
  const v = M.validateTransfer(tf({ description: 'Ahorro' }), ACTIVE).values;
  const ins = M.buildInsert(v, 'u1');
  assert.equal(ins.table, 'transfers');
  same(ins.row, { user_id: 'u1', from_account_id: 'S', to_account_id: 'R', amount: 500, occurred_on: '2026-12-05', description: 'Ahorro' });
  assert.equal(M.buildInsert(M.validateTransfer(tf({}), ACTIVE).values, 'u1').row.description, null, 'sin descripción se guarda null');
  assert.ok(!('requestId' in ins.row) && !('type' in ins.row), 'el token y el tipo no van a la base de datos');
});

test('createTransfer: una sola inserción, solo en transfers (nunca movements); repetir el envío no la duplica', async () => {
  const f = fakeSupa(), WM = wire(f);
  const v = WM.validateTransfer(tf({ requestId: 'tok-1' }), ACTIVE).values;
  const [a, b] = await Promise.all([WM.createTransfer(v), WM.createTransfer(v)]);   // doble clic / doble Intro
  assert.equal(a.ok, true); assert.equal(b.ok, true); assert.equal(a.table, 'transfers');
  assert.equal(f.calls.length, 1); assert.equal(f.db.transfers.length, 1); assert.equal(f.db.movements.length, 0);
  await WM.createTransfer(v);
  assert.equal(f.db.transfers.length, 1, 'reenvío posterior con el mismo token');
  await WM.createTransfer(WM.validateTransfer(tf({ requestId: 'tok-2' }), ACTIVE).values);
  assert.equal(f.db.transfers.length, 2, 'otra transferencia (otro token) sí se guarda');
});

test('createTransfer: sin sesión no se escribe nada; si falta el SQL de F5.5 el mensaje lo dice', async () => {
  const f = fakeSupa(), W2 = boot({ Supa: { client: f.client }, Auth: { getSession: () => Promise.resolve({ ok: true, user: null }) } }).Movements;
  const r = await W2.createTransfer(W2.validateTransfer(tf({}), ACTIVE).values);
  assert.equal(r.ok, false); assert.equal(f.calls.length, 0);
  const client = { from() { return { insert() { return { select() { return { single() { return Promise.resolve({ data: null, error: { code: '23502', message: 'null value in column "description" of relation "transfers" violates not-null constraint' } }); } }; } }; } }; } };
  const W3 = boot({ Supa: { client, errorKind: () => null }, Auth: sessionOk }).Movements;
  const r3 = await W3.createTransfer(W3.validateTransfer(tf({}), ACTIVE).values);
  assert.equal(r3.ok, false); assert.match(r3.message, /F5\.5-transferencias/);
});

test('EJEMPLO: 500 € de Santander a Revolut → Santander −500, Revolut +500, el total no cambia', async () => {
  const f = fakeSupa(), WM = wire(f), opening = { S: 2000, R: 100, T: 50 };
  const before = balances(f.db, opening);
  const r = await WM.createTransfer(WM.validateTransfer(tf({ description: 'Ahorro', requestId: 'ej-1' }), ACTIVE).values);
  assert.equal(r.ok, true);
  const after = balances(f.db, opening);
  near(after.S - before.S, -500); near(after.R - before.R, 500); near(after.T - before.T, 0);
  near(after.S, 1500); near(after.R, 600);
  near(after.S + after.R + after.T, before.S + before.R + before.T);   // el dinero solo cambia de cuenta
  const rows = ledger(f.db);
  assert.equal(rows.length, 2, 'dos patas (una por cuenta) de UNA transferencia');
  assert.equal(new Set(rows.map(x => x.source_id)).size, 1, 'las dos patas comparten la misma transferencia');
  assert.ok(rows.every(x => x.source === 'transfer'));
});

test('REGLA: una transferencia no altera ingresos, gastos ni balance (lista del mes, totals)', async () => {
  const f = fakeSupa(), WM = wire(f), cats = [{ id: 'c1', name: 'Nómina' }, { id: 'c2', name: 'Alimentación' }];
  const put = async (i) => { const v = WM.validate({ date: '2026-12-02', description: 'x', ...i }, ACTIVE); assert.ok(v.ok); assert.ok((await WM.create(v.values)).ok); };
  await put({ type: 'ingreso', amount: '2.150,00', accountId: 'S', categoryId: 'c1', requestId: 'a' });
  await put({ type: 'gasto', amount: '64,20', accountId: 'S', categoryId: 'c2', requestId: 'b' });
  const build = () => WM.build(ledger(f.db), cats, NAMES);
  const t0 = WM.totals(build());
  near(t0.income, 2150); near(t0.expense, 64.2); near(t0.net, 2085.8); assert.equal(t0.transfers, 0);

  await WM.createTransfer(WM.validateTransfer(tf({ amount: '500', requestId: 'c' }), ACTIVE).values);
  await WM.createTransfer(WM.validateTransfer(tf({ fromId: 'R', toId: 'T', amount: '120,50', requestId: 'd' }), ACTIVE).values);
  const items = build(), t1 = WM.totals(items);
  assert.equal(items.filter(x => x.type === 'transferencia').length, 2, 'cada transferencia es UNA fila de la lista');
  near(t1.income, t0.income); near(t1.expense, t0.expense); near(t1.net, t0.net);   // intactos
  assert.equal(t1.transfers, 2); near(t1.transferred, 620.5);                         // aparte, informativo
  // ni siquiera los apuntes del libro de una transferencia suman como ingreso o gasto
  const ing = items.filter(x => x.type === 'ingreso').length, gas = items.filter(x => x.type === 'gasto').length;
  assert.equal(ing, 1); assert.equal(gas, 1);
});

test('build: la transferencia muestra quién envía y quién recibe, con ids de ambas cuentas', async () => {
  const f = fakeSupa(), WM = wire(f);
  await WM.createTransfer(WM.validateTransfer(tf({ description: 'Ahorro', requestId: 'z' }), ACTIVE).values);
  const items = WM.build(ledger(f.db), [], NAMES);
  assert.equal(items.length, 1);
  const t = items[0];
  same([t.type, t.fromName, t.toName, t.fromId, t.toId, t.amount, t.description, t.date], ['transferencia', 'Santander', 'Revolut', 'S', 'R', 500, 'Ahorro', '2026-12-05']);
  assert.ok(t.id, 'lleva el id de la transferencia');
});

test('se consulta desde CUALQUIERA de las dos cuentas (ficha): enviada en el origen, recibida en el destino, misma transferencia', async () => {
  const f = fakeSupa(), WM = wire(f);
  await WM.createTransfer(WM.validateTransfer(tf({ description: 'Ahorro', requestId: 'y' }), ACTIVE).values);
  const rows = ledger(f.db), of = id => rows.filter(r => r.account_id === id);
  const fichaS = of('S').map(r => ({ row: r, type: F.classify(r, null), pending: false }));
  const fichaR = of('R').map(r => ({ row: r, type: F.classify(r, null), pending: false }));
  assert.equal(fichaS.length, 1); assert.equal(fichaR.length, 1); assert.equal(of('T').length, 0, 'las demás cuentas no la ven');
  assert.equal(fichaS[0].type, 'transfer_out'); assert.equal(fichaR[0].type, 'transfer_in');
  assert.equal(fichaS[0].row.source_id, fichaR[0].row.source_id, 'es la misma operación');
  assert.equal(fichaS[0].row.description, 'Ahorro'); assert.equal(fichaR[0].row.description, 'Ahorro');
  const tS = F.totals(fichaS), tR = F.totals(fichaR);
  near(tS.transfer_out, 500); near(tS.income, 0); near(tS.expense, 0); near(tS.net, -500);
  near(tR.transfer_in, 500); near(tR.income, 0); near(tR.expense, 0); near(tR.net, 500);
});

test('los movimientos pendientes no suman y las transferencias tampoco se cuentan dos veces', () => {
  const it = (type, amount, pending) => ({ type, amount, pending: !!pending });
  const t = M.totals([it('ingreso', 100), it('gasto', 40), it('gasto', 10, true), it('transferencia', 300), it('transferencia', 50, true)]);
  near(t.income, 100); near(t.expense, 40); near(t.net, 60); near(t.transferred, 300); assert.equal(t.transfers, 1); assert.equal(t.pending, 2);
});
