/* Pruebas de F5.5b (modificar ingresos, gastos y transferencias):  node --test tests/edit.test.mjs */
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
  const win = { ...extra }; win.window = win; vm.createContext(win);
  for (const f of ['accounts.js', 'movements.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
  return win;
}
const M = boot().Movements, ACTIVE = ['S', 'R', 'T'];
const NAMES = [{ id: 'S', name: 'Santander' }, { id: 'R', name: 'Revolut' }, { id: 'T', name: 'Trade Republic' }];
const sessionOk = { getSession: () => Promise.resolve({ ok: true, user: { id: 'u1' } }) };

/* Supabase simulado con select / insert / update y réplica de account_ledger */
function fakeSupa({ notesColumn = true, db } = {}) {
  db = db || { movements: [], transfers: [], categories: [] };
  const calls = [];
  const client = { from(table) { return {
    select(cols) { const q = { id: null, eq(c, v) { q.id = v; return q; }, limit() { return q; },
      then(res, rej) {
        if (!notesColumn && /notes/.test(cols)) return Promise.resolve({ data: null, error: { code: '42703', message: 'column movements.notes does not exist' } }).then(res, rej);
        const row = db[table].find(r => r.id === q.id), out = row && Object.fromEntries(cols.split(',').filter(c => c in row || c === 'notes' && notesColumn).map(c => [c, row[c] ?? null]));
        return Promise.resolve({ data: out ? [out] : [], error: null }).then(res, rej); } }; return q; },
    insert(row) { calls.push({ op: 'insert', table, row }); const r = { id: table[0] + (db[table].length + 1), ...row }; db[table].push(r); return { select: () => ({ single: () => Promise.resolve({ data: { id: r.id }, error: null }) }) }; },
    update(row) { calls.push({ op: 'update', table, row }); const q = { id: null, owner: null, eq(c, v) { if (c === 'id') q.id = v; else if (c === 'user_id') q.owner = v; return q; }, select() { return q; },
      then(res, rej) { const r = db[table].find(x => x.id === q.id && (!q.owner || x.user_id === q.owner)); if (r) Object.assign(r, row); return Promise.resolve({ data: r ? [{ id: r.id }] : [], error: null }).then(res, rej); } }; return q; }
  }; } };
  return { client, calls, db };
}
const wire = f => boot({ Supa: { client: f.client, errorKind: () => null }, Auth: sessionOk }).Movements;
function ledger(db) {
  const rows = [];
  db.movements.forEach(m => rows.push({ account_id: m.account_id, occurred_on: m.occurred_on, kind: m.type, signed_amount: m.type === 'gasto' ? -m.amount : m.amount, status: m.status, category_id: m.category_id, source: 'movement', source_id: m.id, description: m.description }));
  db.transfers.forEach(t => {
    rows.push({ account_id: t.from_account_id, occurred_on: t.occurred_on, kind: 'transferencia_salida', signed_amount: -t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
    rows.push({ account_id: t.to_account_id, occurred_on: t.occurred_on, kind: 'transferencia_entrada', signed_amount: t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
  });
  return rows;
}
const balances = (db, opening) => { const b = { ...opening }; ledger(db).forEach(r => { b[r.account_id] = (b[r.account_id] || 0) + r.signed_amount; }); return b; };
const seed = () => ({ categories: [], transfers: [{ id: 't1', user_id: 'u1', from_account_id: 'S', to_account_id: 'R', amount: 500, occurred_on: '2026-12-04', description: 'Ahorro' }],
  movements: [
    { id: 'm1', user_id: 'u1', account_id: 'S', type: 'ingreso', amount: 2150, occurred_on: '2026-12-02', status: 'confirmado', category_id: 'c1', description: 'Nómina', notes: 'Diciembre' },
    { id: 'm2', user_id: 'u1', account_id: 'S', type: 'gasto', amount: 64.2, occurred_on: '2026-12-03', status: 'confirmado', category_id: 'c2', description: 'Super', notes: null }] });
const OPEN = { S: 0, R: 0, T: 0 };

test('buildUpdate: solo cambia los campos editables; nunca el tipo, el estado ni el propietario', () => {
  const v = M.validate({ type: 'gasto', amount: '70', date: '2026-12-03', description: 'Super', accountId: 'R', categoryId: 'c2', notes: ' ' }, ACTIVE).values;
  const u = M.buildUpdate(v);
  assert.equal(u.table, 'movements');
  same(Object.keys(u.row).sort(), ['account_id', 'amount', 'category_id', 'description', 'occurred_on']);
  assert.ok(!('type' in u.row) && !('status' in u.row) && !('user_id' in u.row));
  assert.equal(M.buildUpdate(v, { clearNotes: true }).row.notes, null, 'se puede vaciar la nota si la columna existe');
  assert.equal(M.buildUpdate({ ...v, notes: 'hola' }).row.notes, 'hola');
  const t = M.buildUpdate(M.validateTransfer({ fromId: 'S', toId: 'R', amount: '300', date: '2026-12-04', description: '' }, ACTIVE).values);
  assert.equal(t.table, 'transfers');
  same(t.row, { from_account_id: 'S', to_account_id: 'R', amount: 300, occurred_on: '2026-12-04', description: null });
});

test('loadOne: lee el ingreso/gasto o la transferencia con todos sus campos; sin columna notes sigue funcionando', async () => {
  const f = fakeSupa({ db: seed() }), WM = wire(f);
  const g = await WM.loadOne('movimiento', 'm2');
  assert.ok(g.ok); same([g.row.type, g.row.accountId, g.row.amount, g.row.date, g.row.categoryId, g.row.description, g.row.hasNotes], ['gasto', 'S', 64.2, '2026-12-03', 'c2', 'Super', true]);
  const t = await WM.loadOne('transferencia', 't1');
  same([t.row.fromId, t.row.toId, t.row.amount, t.row.date, t.row.description], ['S', 'R', 500, '2026-12-04', 'Ahorro']);
  assert.equal((await WM.loadOne('movimiento', 'nope')).ok, false);
  const nn = wire(fakeSupa({ db: seed(), notesColumn: false })), r = await nn.loadOne('movimiento', 'm1');
  assert.ok(r.ok); assert.equal(r.row.hasNotes, false);
});

test('EDITAR TRANSFERENCIA: 500 → 300 € y cambiar el destino; actualiza ambos saldos y no crea otra fila', async () => {
  const f = fakeSupa({ db: seed() }), WM = wire(f);
  near(balances(f.db, OPEN).S, 2150 - 64.2 - 500); near(balances(f.db, OPEN).R, 500);
  let v = WM.validateTransfer({ fromId: 'S', toId: 'R', amount: '300', date: '2026-12-04', description: 'Ahorro' }, ACTIVE);
  assert.ok((await WM.update('transferencia', 't1', v.values)).ok);
  const b = balances(f.db, OPEN);
  near(b.S, 2150 - 64.2 - 300); near(b.R, 300); assert.equal(f.db.transfers.length, 1, 'se modifica la misma fila');
  assert.equal(ledger(f.db).filter(r => r.source === 'transfer').length, 2, 'siguen siendo dos patas de una transferencia');
  v = WM.validateTransfer({ fromId: 'S', toId: 'T', amount: '300', date: '2026-12-04', description: '' }, ACTIVE);   // cambia el destino
  assert.ok((await WM.update('transferencia', 't1', v.values)).ok);
  const c = balances(f.db, OPEN); near(c.R, 0); near(c.T, 300); near(c.S, 2150 - 64.2 - 300);
  assert.equal(f.db.transfers[0].description, null); assert.equal(f.db.movements.length, 2, 'no toca movements');
});

test('EDITAR GASTO e INGRESO: cambian solo el saldo de su cuenta y los totales; el tipo no cambia', async () => {
  const f = fakeSupa({ db: seed() }), WM = wire(f);
  const t0 = WM.totals(WM.build(ledger(f.db), [], NAMES));
  let v = WM.validate({ type: 'gasto', amount: '100', date: '2026-12-03', description: 'Super grande', accountId: 'S', categoryId: 'c2', notes: 'ticket' }, ACTIVE);
  assert.ok((await WM.update('movimiento', 'm2', v.values, { clearNotes: true })).ok);
  assert.equal(f.db.movements[1].type, 'gasto'); assert.equal(f.db.movements[1].status, 'confirmado'); assert.equal(f.db.movements[1].notes, 'ticket');
  v = WM.validate({ type: 'ingreso', amount: '2.200', date: '2026-12-02', description: 'Nómina', accountId: 'R', categoryId: 'c1' }, ACTIVE);   // otra cuenta
  assert.ok((await WM.update('movimiento', 'm1', v.values, { clearNotes: true })).ok);
  assert.equal(f.db.movements[0].notes, null, 'nota vaciada');
  const t1 = WM.totals(WM.build(ledger(f.db), [], NAMES));
  near(t1.income, 2200); near(t1.expense, 100); near(t1.income - t0.income, 50); near(t1.expense - t0.expense, 35.8);
  const b = balances(f.db, OPEN); near(b.R, 2200 + 500); near(b.S, -100 - 500);
});

test('REGLA tras editar: modificar una transferencia no altera ingresos, gastos ni balance', async () => {
  const f = fakeSupa({ db: seed() }), WM = wire(f);
  const before = WM.totals(WM.build(ledger(f.db), [], NAMES));
  await WM.update('transferencia', 't1', WM.validateTransfer({ fromId: 'R', toId: 'T', amount: '999,99', date: '2026-12-05', description: 'x' }, ACTIVE).values);
  const items = WM.build(ledger(f.db), [], NAMES), after = WM.totals(items);
  near(after.income, before.income); near(after.expense, before.expense); near(after.net, before.net);
  near(after.transferred, 999.99); assert.equal(items.filter(x => x.type === 'transferencia').length, 1);
  const tr = items.find(x => x.type === 'transferencia'); same([tr.fromName, tr.toName, tr.id], ['Revolut', 'Trade Republic', 't1']);
});

test('update: si la fila ya no existe se avisa; sin sesión no se escribe; los errores salen en español', async () => {
  const f = fakeSupa({ db: seed() }), WM = wire(f);
  const v = WM.validateTransfer({ fromId: 'S', toId: 'R', amount: '1', date: '2026-12-04', description: '' }, ACTIVE).values;
  const r = await WM.update('transferencia', 'zzz', v);
  assert.equal(r.ok, false); assert.match(r.message, /ya no existe|permiso/);
  const f2 = fakeSupa({ db: seed() }), W2 = boot({ Supa: { client: f2.client }, Auth: { getSession: () => Promise.resolve({ ok: true, user: null }) } }).Movements;
  assert.equal((await W2.update('transferencia', 't1', v)).ok, false); assert.equal(f2.calls.length, 0);
  const client = { from() { return { update() { const q = { eq: () => q, select: () => q, then: (a, b) => Promise.resolve({ data: null, error: { code: '23514', message: 'check' } }).then(a, b) }; return q; } }; } };
  const W3 = boot({ Supa: { client, errorKind: () => null }, Auth: sessionOk }).Movements;
  const e = await W3.update('transferencia', 't1', v); assert.equal(e.ok, false); assert.match(e.message, /reglas de la base de datos/);
});

test('editar con «Intereses bancarios»: crea la categoría si no existe y la asigna', async () => {
  const f = fakeSupa({ db: seed() }), WM = wire(f);
  f.client.from = (orig => t => { const o = orig(t); if (t === 'categories') { o.select = () => { const q = { eq: () => q, then: (a, b) => Promise.resolve({ data: [], error: null }).then(a, b) }; return q; }; o.insert = row => { f.db.categories.push({ id: 'cat1', ...row }); return { select: () => ({ single: () => Promise.resolve({ data: { id: 'cat1' }, error: null }) }) }; }; } return o; })(f.client.from);
  const v = WM.validate({ type: 'ingreso', amount: '5', date: '2026-12-02', description: 'Intereses', accountId: 'S', categoryId: WM.INTEREST_OPTION }, ACTIVE).values;
  assert.ok((await WM.update('movimiento', 'm1', v)).ok);
  assert.equal(f.db.movements[0].category_id, 'cat1'); assert.equal(f.db.categories.length, 1);
});
