/* Pruebas de F8.1 (categorías, lado web). Sin dependencias:  node --test tests/categories.test.mjs
   Las reglas de Supabase (duplicados, grupos, categorías iniciales) se prueban en tests/sql/80-categorias-sql.sql. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'categories.js', 'movements.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Categories: C, Movements: M } = win;
const plain = o => JSON.parse(JSON.stringify(o));
const sprite = readFileSync(join(root, '..', 'sprite.svg'), 'utf8');

const cats = [
  { id: 'a', name: 'Alimentación', kind: 'gasto', icon: 'cat-food', color: 'gold' },
  { id: 'v', name: 'Vivienda', kind: 'gasto', icon: 'cat-home', color: 'rose' },
  { id: 's', name: 'Supermercado', kind: 'gasto', icon: null, color: null },            // categoría propia de antes
  { id: 'i', name: 'Intereses bancarios', kind: 'ingreso', icon: 'cat-interest', color: 'gold' },
  { id: 'p', name: 'Ingresos profesionales', kind: 'ingreso', icon: 'cat-work', color: 'green' },
  { id: 'o1', name: 'Ocio', kind: 'gasto' }, { id: 'o2', name: 'ocio', kind: 'gasto' }];   // duplicado antiguo

test('grupos independientes de gastos e ingresos, ordenados', () => {
  const g = C.group(cats);
  assert.deepEqual(plain(g.gasto.map(c => c.name)), ['Alimentación', 'Ocio', 'ocio', 'Supermercado', 'Vivienda']);
  assert.deepEqual(plain(g.ingreso.map(c => c.name)), ['Ingresos profesionales', 'Intereses bancarios']);
});
test('icono y color: los guardados, o uno genérico para las categorías sin icono; nunca un valor no válido', () => {
  assert.deepEqual(plain(C.styleOf(cats[0])), { icon: 'cat-food', color: 'gold' });
  assert.deepEqual(plain(C.styleOf(cats[2])), { icon: 'cat-tag', color: 'gray' });
  assert.deepEqual(plain(C.styleOf({ kind: 'ingreso', icon: '"><script>', color: 'fucsia' })), { icon: 'cat-tag', color: 'green' });
});
test('todos los iconos de las categorías iniciales existen en el sprite', () => {
  const sql = readFileSync(join(root, '..', 'sql', 'F8.1-categorias.sql'), 'utf8');
  const icons = [...sql.matchAll(/'(cat-[a-z-]+)'/g)].map(m => m[1]).concat(['cat-tag']);
  assert.ok(icons.length >= 16);
  for (const i of icons) assert.ok(sprite.includes('id="' + i + '"'), 'falta ' + i);
});
test('duplicados antiguos detectados (sin mayúsculas ni tildes, por grupo)', () => {
  assert.deepEqual(plain(C.duplicates(cats)), ['Ocio']);
  assert.deepEqual(plain(C.duplicates([{ name: 'Otros', kind: 'gasto' }, { name: 'Otros', kind: 'ingreso' }])), []);
});
test('formularios: cada tipo solo ofrece su grupo; un ingreso no usa categorías de gastos ni al revés', () => {
  assert.deepEqual(plain(M.categoryOptions(cats, 'gasto').map(c => c.id)), ['a', 'o1', 'o2', 's', 'v']);
  assert.deepEqual(plain(M.categoryOptions(cats, 'ingreso').map(c => c.id)), ['p', 'i']);
  assert.equal(M.categoryOptions(cats, 'ingreso').filter(c => /intereses/i.test(c.name)).length, 1, '«Intereses bancarios» una sola vez');
  assert.deepEqual(plain(M.filterCategories(cats, 'transferencia')), [], 'las transferencias no tienen categorías');
  assert.equal(C.fits(cats[0], 'gasto'), true); assert.equal(C.fits(cats[0], 'ingreso'), false);
  assert.equal(C.fits(cats[3], 'interes'), true, 'los antiguos «interes» son ingresos');
});
test('cada movimiento del historial lleva el identificador de su categoría', () => {
  const items = M.build([{ account_id: 'x', occurred_on: '2026-11-05', kind: 'gasto', signed_amount: -30, status: 'confirmado', category_id: 'a', source: 'movement', source_id: 'm1' },
    { account_id: 'x', occurred_on: '2026-11-06', kind: 'transferencia', signed_amount: -10, status: 'confirmado', category_id: null, source: 'transfer', source_id: 't1' }], cats, [{ id: 'x', name: 'Principal' }]);
  const g = items.find(x => x.type === 'gasto');
  assert.deepEqual([g.categoryId, g.category], ['a', 'Alimentación']);
  assert.equal(items.find(x => x.type === 'transferencia').category, null);
});
