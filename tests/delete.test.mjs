/* Pruebas de eliminar ingresos, gastos y transferencias:  node --test tests/delete.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
function boot(extra = {}) {
  const win = { ...extra }; win.window = win; vm.createContext(win);
  for (const f of ['accounts.js', 'movements.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
  return win;
}
const sessionOk = { getSession: () => Promise.resolve({ ok: true, user: { id: 'u1' } }) };
function fakeSupa(db, { error = null, rls = false } = {}) {
  const calls = [];
  const client = { from(table) { return {
    delete() { calls.push({ op: 'delete', table }); const q = { id: null, owner: null, eq(c, v) { if (c === 'id') q.id = v; else if (c === 'user_id') q.owner = v; return q; }, select() { return q; },
      then(res, rej) {
        if (error) return Promise.resolve({ data: null, error }).then(res, rej);
        const i = rls ? -1 : db[table].findIndex(x => x.id === q.id && (!q.owner || x.user_id === q.owner));
        if (i >= 0) db[table].splice(i, 1);
        return Promise.resolve({ data: i >= 0 ? [{ id: q.id }] : [], error: null }).then(res, rej);
      } }; return q; }
  }; } };
  return { client, calls };
}
const seed = () => ({ movements: [{ id: 'm1', user_id: 'u1' }, { id: 'm2', user_id: 'u1' }], transfers: [{ id: 't1', user_id: 'u1' }] });
const wire = (f, auth = sessionOk) => boot({ Supa: { client: f.client, errorKind: () => null }, Auth: auth }).Movements;

test('remove: borra un gasto o ingreso de movements y una transferencia de transfers (una sola fila)', async () => {
  const db = seed(), f = fakeSupa(db), M = wire(f);
  const a = await M.remove('movimiento', 'm2');
  assert.ok(a.ok); assert.equal(a.table, 'movements');
  const b = await M.remove('transferencia', 't1');
  assert.ok(b.ok); assert.equal(b.table, 'transfers');
  assert.deepEqual(db.movements.map(x => x.id), ['m1']);
  assert.deepEqual(db.transfers, []);
  assert.deepEqual(f.calls.map(c => c.table), ['movements', 'transfers']);
});

test('remove: si no se borra ninguna fila (no existe o RLS lo impide) avisa y no dice que fue bien', async () => {
  const M = wire(fakeSupa(seed())); const none = await M.remove('movimiento', 'nope');
  assert.equal(none.ok, false); assert.match(none.message, /No se ha podido eliminar/);
  const blocked = await wire(fakeSupa(seed(), { rls: true })).remove('movimiento', 'm1');
  assert.equal(blocked.ok, false); assert.match(blocked.message, /DELETE/);
});

test('remove: sin id, sin sesión o con error de la base de datos devuelve un error y no borra', async () => {
  const db = seed();
  assert.equal((await wire(fakeSupa(db)).remove('movimiento', '')).ok, false);
  const noSession = wire(fakeSupa(db), { getSession: () => Promise.resolve({ ok: false }) });
  assert.equal((await noSession.remove('movimiento', 'm1')).ok, false);
  const dbErr = wire(fakeSupa(db, { error: { code: '42501', message: 'row-level security' } }));
  const r = await dbErr.remove('movimiento', 'm1'); assert.equal(r.ok, false); assert.match(r.message, /permiso/);
  assert.equal(db.movements.length, 2);
});
