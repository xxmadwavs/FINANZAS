/* Pruebas del historial general (mes elegido / todo el historial):  node --test tests/history.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const same = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const ledger = [
  { account_id: 'S', occurred_on: '2026-12-05', kind: 'gasto', signed_amount: -300, status: 'confirmado', category_id: 'c1', source: 'movement', source_id: 'm1', description: 'Gasto' },
  { account_id: 'S', occurred_on: '2026-12-04', kind: 'transferencia_salida', signed_amount: -500, status: 'confirmado', category_id: null, source: 'transfer', source_id: 't1', description: 'T' },
  { account_id: 'R', occurred_on: '2026-12-04', kind: 'transferencia_entrada', signed_amount: 500, status: 'confirmado', category_id: null, source: 'transfer', source_id: 't1', description: 'T' },
  { account_id: 'S', occurred_on: '2025-03-10', kind: 'ingreso', signed_amount: 20, status: 'confirmado', category_id: null, source: 'movement', source_id: 'm9', description: 'Antiguo' }];
function wire() {
  const calls = [];
  const from = name => ({ select() { const q = { f: [], gte(c, v) { q.f.push(['gte', v]); return q; }, lte(c, v) { q.f.push(['lte', v]); return q; }, order() { return q; }, range() { return q; },
    then(res, rej) { if (name === 'account_ledger') calls.push(q.f.length);
      const data = name === 'account_ledger' ? ledger.filter(r => q.f.every(([o, v]) => o === 'gte' ? r.occurred_on >= v : r.occurred_on <= v)) : name === 'categories' ? [] : [{ id: 'S', name: 'Santander' }, { id: 'R', name: 'Revolut' }];
      return Promise.resolve({ data, error: null }).then(res, rej); } }; return q; } });
  const win = { Supa: { client: { from }, errorKind: () => null } }; win.window = win; vm.createContext(win);
  for (const f of ['accounts.js', 'movements.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win);
  return { M: win.Movements, calls };
}
test('load por mes filtra por fechas; con all: true trae todo el historial, más reciente primero en pantalla', async () => {
  const { M, calls } = wire();
  const mes = await M.load(2026, 11);
  same(mes.items.map(x => x.type), ['gasto', 'transferencia']);
  const todo = await M.load(2026, 11, { all: true });
  assert.equal(todo.items.length, 3);
  same(todo.items.map(x => x.date), ['2026-12-05', '2026-12-04', '2025-03-10']);
  same(calls, [2, 0], 'el mes usa gte+lte; «todo» no filtra por fecha');
});
test('una transferencia es UNA fila con origen y destino (las dos cuentas)', async () => {
  const { M } = wire(), t = (await M.load(2026, 11, { all: true })).items.find(x => x.type === 'transferencia');
  assert.equal(t.fromName, 'Santander'); assert.equal(t.toName, 'Revolut'); assert.equal(t.amount, 500);
});
