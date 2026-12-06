/* Editar y eliminar ingresos, gastos y transferencias, comprobando los SALDOS:  node --test tests/saldos.test.mjs
   Un Supabase en memoria con dos usuarios. El saldo de cada cuenta se calcula como en la vista account_balances: saldo inicial + suma de las
   patas del libro (account_ledger) de los movimientos que QUEDAN. Se comprueba contra una cuenta hecha a mano con esos mismos movimientos. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.005, `${m || ''} ${a} ≠ ${b}`);
const ACTIVE = ['S', 'R', 'T'], NAMES = [{ id: 'S', name: 'Santander' }, { id: 'R', name: 'Revolut' }, { id: 'T', name: 'Trade Republic' }];
const OPEN = { S: 1000, R: 200, T: 0 };

function seed() {
  return {
    transfers: [{ id: 't1', user_id: 'u1', from_account_id: 'S', to_account_id: 'R', amount: 500, occurred_on: '2026-12-04', description: 'Ahorro' },
                { id: 't9', user_id: 'u1', from_account_id: 'R', to_account_id: 'T', amount: 50, occurred_on: '2026-12-01', description: 'Aparte' }],
    movements: [
      { id: 'm1', user_id: 'u1', account_id: 'S', type: 'ingreso', amount: 2150, occurred_on: '2026-12-02', status: 'confirmado', category_id: null, description: 'Nómina', notes: 'Dic' },
      { id: 'm2', user_id: 'u1', account_id: 'S', type: 'gasto', amount: 64.2, occurred_on: '2026-12-03', status: 'confirmado', category_id: null, description: 'Super', notes: null },
      { id: 'm3', user_id: 'u1', account_id: 'R', type: 'gasto', amount: 20, occurred_on: '2026-12-03', status: 'confirmado', category_id: null, description: 'Café', notes: null },
      { id: 'x1', user_id: 'u2', account_id: 'S', type: 'gasto', amount: 999, occurred_on: '2026-12-03', status: 'confirmado', category_id: null, description: 'De otro usuario', notes: null }]
  };
}
function fakeSupa(db) {
  const calls = [];
  const mine = (t, q) => db[t].filter(r => r.id === q.id && (!q.owner || r.user_id === q.owner));
  const filt = () => { const q = { id: null, owner: null, eq(c, v) { if (c === 'id') q.id = v; else if (c === 'user_id') q.owner = v; return q; }, select() { return q; } }; return q; };
  const client = { from(table) { return {
    update(row) { calls.push({ op: 'update', table }); const q = filt(); q.then = (res, rej) => { const r = mine(table, q)[0]; if (r) Object.assign(r, row); return Promise.resolve({ data: r ? [{ id: r.id }] : [], error: null }).then(res, rej); }; return q; },
    delete() { calls.push({ op: 'delete', table }); const q = filt(); q.then = (res, rej) => { const r = mine(table, q)[0]; if (r) db[table].splice(db[table].indexOf(r), 1); return Promise.resolve({ data: r ? [{ id: r.id }] : [], error: null }).then(res, rej); }; return q; }
  }; } };
  return { client, calls };
}
function boot(f, uid = 'u1') {
  const win = { Supa: { client: f.client, errorKind: () => null }, Auth: { getSession: () => Promise.resolve({ ok: true, user: { id: uid } }) } };
  win.window = win; vm.createContext(win);
  for (const n of ['accounts.js', 'movements.js']) vm.runInContext(readFileSync(join(root, n), 'utf8'), win);
  return win.Movements;
}
/* Libro como la vista account_ledger: una pata por movimiento; dos por transferencia (comparten source_id). Solo del usuario u1. */
function ledger(db, uid = 'u1') {
  const rows = [];
  db.movements.filter(m => m.user_id === uid).forEach(m => rows.push({ account_id: m.account_id, occurred_on: m.occurred_on, kind: m.type, signed_amount: m.type === 'gasto' ? -m.amount : m.amount, status: m.status, category_id: m.category_id, source: 'movement', source_id: m.id, description: m.description }));
  db.transfers.filter(t => t.user_id === uid).forEach(t => {
    rows.push({ account_id: t.from_account_id, occurred_on: t.occurred_on, kind: 'transferencia_salida', signed_amount: -t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
    rows.push({ account_id: t.to_account_id, occurred_on: t.occurred_on, kind: 'transferencia_entrada', signed_amount: t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
  });
  return rows;
}
const balances = db => { const b = { ...OPEN }; ledger(db).forEach(r => { b[r.account_id] += r.signed_amount; }); return b; };
const snap = (db, ids) => JSON.stringify([...db.movements, ...db.transfers].filter(r => ids.includes(r.id)));
const expectBalances = (db, exp, m) => { const b = balances(db); Object.keys(exp).forEach(k => near(b[k], exp[k], `${m} · ${k}`)); };
const form = (WM, o) => WM.validate({ type: 'gasto', date: '2026-12-03', description: 'x', categoryId: '', notes: '', ...o }, ACTIVE).values;
const tform = (WM, o) => WM.validateTransfer({ date: '2026-12-04', description: 'x', ...o }, ACTIVE).values;

test('punto de partida: 1000+2150−64,20−500 en Santander; 200+500−20−50 en Revolut; 50 en Trade Republic', () => {
  expectBalances(seed(), { S: 1000 + 2150 - 64.2 - 500, R: 200 + 500 - 20 - 50, T: 50 }, 'inicio');
});

test('GASTO: cambiar el importe y cambiar de cuenta; la cuenta anterior recupera el dinero y la nueva lo paga UNA vez', async () => {
  const db = seed(), WM = boot(fakeSupa(db)), otros = ['m1', 'm3', 't1', 't9', 'x1'], before = snap(db, otros);
  assert.ok((await WM.update('movimiento', 'm2', form(WM, { type: 'gasto', amount: '100', accountId: 'S' }))).ok);
  expectBalances(db, { S: 1000 + 2150 - 100 - 500, R: 630 }, 'importe 64,20 → 100');
  assert.ok((await WM.update('movimiento', 'm2', form(WM, { type: 'gasto', amount: '100', accountId: 'R' }))).ok);
  expectBalances(db, { S: 1000 + 2150 - 500, R: 630 - 100, T: 50 }, 'cuenta S → R');
  assert.equal(db.movements.filter(m => m.id === 'm2').length, 1, 'sigue habiendo un solo movimiento');
  assert.equal(ledger(db).filter(r => r.source_id === 'm2').length, 1, 'y una sola pata en el libro: no se cuenta dos veces');
  assert.equal(snap(db, otros), before, 'no se altera ningún otro movimiento');
});

test('INGRESO: cambiar de cuenta y de importe; el efecto se revierte en la anterior y se aplica en la nueva', async () => {
  const db = seed(), WM = boot(fakeSupa(db));
  assert.ok((await WM.update('movimiento', 'm1', form(WM, { type: 'ingreso', amount: '2.000', accountId: 'T', date: '2026-12-02', description: 'Nómina' }), { clearNotes: true })).ok);
  expectBalances(db, { S: 1000 - 64.2 - 500, R: 630, T: 50 + 2000 }, 'ingreso S → T y 2150 → 2000');
  assert.equal(db.movements.find(m => m.id === 'm1').type, 'ingreso', 'sigue siendo ingreso');
});

test('TRANSFERENCIA: cambiar origen, destino e importe; las cuatro cuentas implicadas quedan bien y sigue siendo una transferencia', async () => {
  const db = seed(), WM = boot(fakeSupa(db)), otros = ['m1', 'm2', 'm3', 't9', 'x1'], before = snap(db, otros), n0 = db.movements.length;
  const t0 = WM.totals(WM.build(ledger(db), [], NAMES));
  assert.ok((await WM.update('transferencia', 't1', tform(WM, { fromId: 'R', toId: 'T', amount: '120,50' }))).ok);   // S→R 500  ⇒  R→T 120,50
  expectBalances(db, { S: 1000 + 2150 - 64.2, R: 200 - 20 - 120.5 - 50, T: 120.5 + 50 }, 'origen y destino cambian');
  assert.ok((await WM.update('transferencia', 't1', tform(WM, { fromId: 'T', toId: 'S', amount: '120,50' }))).ok);   // vuelve a cambiar los dos
  expectBalances(db, { S: 1000 + 2150 - 64.2 + 120.5, R: 200 - 20 - 50, T: 50 - 120.5 }, 'otra vez origen y destino');
  assert.equal(db.transfers.length, 2); assert.equal(db.movements.length, n0, 'no se crea ningún ingreso ni gasto');
  const t1 = ledger(db).filter(r => r.source_id === 't1'); assert.equal(t1.length, 2); near(t1[0].signed_amount + t1[1].signed_amount, 0, 'las dos patas suman 0');
  const t = WM.totals(WM.build(ledger(db), [], NAMES)); near(t.income, t0.income); near(t.expense, t0.expense);
  assert.equal(snap(db, otros), before, 'no se altera ningún otro registro');
});

test('ELIMINAR gasto e ingreso: el saldo coincide con los movimientos que permanecen', async () => {
  const db = seed(), WM = boot(fakeSupa(db));
  assert.ok((await WM.remove('movimiento', 'm2')).ok);
  expectBalances(db, { S: 1000 + 2150 - 500, R: 630 }, 'sin el gasto');
  assert.ok((await WM.remove('movimiento', 'm1')).ok);
  expectBalances(db, { S: 1000 - 500, R: 630, T: 50 }, 'sin el ingreso');
  assert.deepEqual(db.movements.map(m => m.id), ['m3', 'x1']);
});

test('ELIMINAR una transferencia: desaparece de las DOS cuentas a la vez (no hay forma de borrar una sola pata)', async () => {
  const db = seed(), WM = boot(fakeSupa(db));
  assert.ok((await WM.remove('transferencia', 't1')).ok);
  expectBalances(db, { S: 1000 + 2150 - 64.2, R: 200 - 20 - 50, T: 50 }, 'sin t1');
  assert.deepEqual(db.transfers.map(t => t.id), ['t9']); assert.equal(ledger(db).filter(r => r.source_id === 't1').length, 0);
  assert.ok(!(await WM.remove('movimiento', 't9')).ok, 'una transferencia no se borra como si fuera un movimiento');
  assert.equal(db.transfers.length, 1);
});

test('final: tras una serie de ediciones y borrados el saldo de cada cuenta = saldo inicial + lo que queda', async () => {
  const db = seed(), WM = boot(fakeSupa(db));
  await WM.update('movimiento', 'm3', form(WM, { type: 'gasto', amount: '35', accountId: 'S', description: 'Café' }));
  await WM.update('transferencia', 't9', tform(WM, { fromId: 'T', toId: 'R', amount: '10' }));
  await WM.remove('movimiento', 'm1'); await WM.remove('transferencia', 't1');
  // a mano, con lo que permanece: m2 (−64,20 en S), m3 editado (−35 en S) y t9 editada (T −10, R +10)
  expectBalances(db, { S: 1000 - 64.2 - 35, R: 200 + 10, T: -10 }, 'serie completa');
  assert.deepEqual([...db.movements.map(m => m.id), ...db.transfers.map(t => t.id)].sort(), ['m2', 'm3', 't9', 'x1']);
});

test('PROPIEDAD: editar o borrar un registro de otro usuario no cambia nada', async () => {
  const db = seed(), f = fakeSupa(db), WM = boot(f), antes = snap(db, ['x1']);
  const e = await WM.update('movimiento', 'x1', form(WM, { type: 'gasto', amount: '1', accountId: 'S' })); assert.equal(e.ok, false);
  const d = await WM.remove('movimiento', 'x1'); assert.equal(d.ok, false);
  assert.equal(snap(db, ['x1']), antes, 'el movimiento ajeno sigue igual');
  const otro = boot(fakeSupa(db), 'u2');
  assert.ok((await otro.update('movimiento', 'm2', form(otro, { type: 'gasto', amount: '1', accountId: 'S' }))).ok === false, 'u2 tampoco puede tocar los de u1');
  expectBalances(db, { S: 1000 + 2150 - 64.2 - 500 }, 'saldos intactos');
});

test('SIN DOBLE ACTUALIZACIÓN: repetir la misma edición no cambia el saldo; repetir un borrado avisa y no toca nada', async () => {
  const db = seed(), WM = boot(fakeSupa(db)), v = form(WM, { type: 'gasto', amount: '80', accountId: 'R' });
  await WM.update('movimiento', 'm2', v); const una = JSON.stringify(balances(db));
  await WM.update('movimiento', 'm2', v); assert.equal(JSON.stringify(balances(db)), una, 'la misma edición dos veces = una');
  assert.ok((await WM.remove('transferencia', 't1')).ok); const tras = JSON.stringify(balances(db));
  const otra = await WM.remove('transferencia', 't1'); assert.equal(otra.ok, false); assert.match(otra.message, /No se ha podido eliminar/);
  assert.equal(JSON.stringify(balances(db)), tras, 'el segundo borrado no cambia nada');
});
