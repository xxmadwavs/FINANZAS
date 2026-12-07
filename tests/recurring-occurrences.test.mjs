/* Pruebas de F10.3 (pendientes generados desde recurrencias, lado web). Sin dependencias:  node --test tests/recurring-occurrences.test.mjs
   La generación, confirmación, duplicados y seguridad están en tests/sql/99c-generacion-sql.sql y 99d-concurrencia-recurrencias.sh. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'recurring-occurrences.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Occurrences: O, Accounts: A } = win;
const plain = o => JSON.parse(JSON.stringify(o));
const accounts = [{ id: 'a1' }, { id: 'a2', isArchived: true }];
const cats = [{ id: 'viv', name: 'Vivienda', kind: 'gasto' }, { id: 'nom', name: 'Nómina', kind: 'ingreso' }, { id: 'int', name: 'Intereses bancarios', kind: 'ingreso' }, { id: 'old', name: 'Vieja', kind: 'gasto', is_archived: true }];
const occ = { type: 'gasto', account_id: 'a2', category_id: 'old' };
const T = '2026-12-07';
const v = (o = {}, confirming = false, base = occ) => O.validate(Object.assign({ name: ' Alquiler ', amount: '750', accountId: 'a1', categoryId: 'viv', date: '2026-12-07' }, o), base, accounts, cats, A.parseAmount, A.parseDate, T, confirming);

test('editar un pendiente: valores limpios', () => {
  assert.deepEqual(plain(v().values), { name: 'Alquiler', amount: 750, account_id: 'a1', category_id: 'viv', occurred_on: '2026-12-07' });
  assert.equal(v({ categoryId: '' }).values.category_id, null);
  assert.equal(v({ date: '2026-12-12' }).ok, true, 'guardar con fecha futura sí (aún no es real)');
});
test('confirmar: fecha no posterior a hoy; cuenta y categoría activas', () => {
  assert.match(v({ date: '2026-12-08' }, true).errors.date, /no puede ser posterior a hoy/);
  assert.equal(v({ date: '2026-12-07' }, true).ok, true);
  assert.ok(v({ accountId: 'a2', categoryId: 'old' }).ok, 'al editar se puede dejar su cuenta/categoría aunque estén archivadas');
  assert.match(v({ accountId: 'a2' }, true).errors.account, /archivada/, 'pero no para confirmar');
  assert.match(v({ categoryId: 'old' }, true).errors.category, /archivada/);
});
test('validaciones', () => {
  for (const a of ['0', '-1', '', 'x']) assert.ok(v({ amount: a }).errors.amount, a);
  assert.match(v({ categoryId: 'nom' }).errors.category, /gastos/);
  assert.match(v({ categoryId: 'int' }, false, { type: 'ingreso' }).errors.category, /Intereses/);
  assert.ok(v({ name: '' }).errors.name); assert.ok(v({ accountId: '' }).errors.account); assert.ok(v({ date: '' }).errors.date);
});
test('cuándo vence', () => {
  assert.deepEqual(['2026-12-07', '2026-12-08', '2026-12-06', '2026-12-10', '2026-11-30'].map(d => O.when(d, T)), ['hoy', 'mañana', 'ayer', 'en 3 días', 'hace 7 días']);
});
