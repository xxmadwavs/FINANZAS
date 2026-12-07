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

/* ---------- F8.2 · Gestión ---------- */
const mine = [
  { id: 'a', name: 'Alimentación', kind: 'gasto', icon: 'cat-food', color: 'gold' },
  { id: 't', name: 'Tiempo libre', kind: 'gasto', icon: 'cat-music', color: 'green', is_archived: true },
  { id: 'i', name: 'Intereses bancarios', kind: 'ingreso', icon: 'cat-interest', color: 'gold' },
  { id: 'o', name: 'Otros', kind: 'gasto', icon: 'cat-other', color: 'gray' }];
const ok = (o = {}) => ({ name: 'Mascotas', kind: 'gasto', icon: 'cat-pet', color: 'rose', ...o });

test('crear: nombre obligatorio, sin duplicados en el grupo (también archivadas), icono y color de la lista', () => {
  assert.ok(C.validate(ok(), mine).ok);
  assert.equal(C.validate(ok({ name: '  Gastos   de   casa ' }), mine).values.name, 'Gastos de casa');
  assert.ok(C.validate(ok({ name: '   ' }), mine).errors.name);
  assert.match(C.validate(ok({ name: 'alimentacion' }), mine).errors.name, /Alimentación/);
  assert.match(C.validate(ok({ name: 'TIEMPO LIBRE' }), mine).errors.name, /archivada: puedes restaurarla/);
  assert.ok(C.validate(ok({ name: 'Otros', kind: 'ingreso' }), mine).ok, 'el mismo nombre sí en el otro grupo');
  assert.ok(C.validate(ok({ icon: 'i-home' }), mine).errors.icon);
  assert.ok(C.validate(ok({ color: '#ff0000' }), mine).errors.color);
  assert.ok(C.validate(ok({ kind: 'transferencia' }), mine).errors.kind);
});
test('editar: el grupo no cambia; renombrar sin chocar consigo misma; «Intereses bancarios» solo icono y color', () => {
  const ed = C.validate({ name: 'Comida', kind: 'ingreso', icon: 'cat-food', color: 'rose' }, mine, mine[0]);
  assert.ok(ed.ok); assert.equal(ed.values.kind, 'gasto', 'se ignora el intento de cambiar de grupo');
  assert.ok(C.validate({ name: 'alimentación', icon: 'cat-food', color: 'gold' }, mine, mine[0]).ok, 'cambiar solo mayúsculas o tildes de sí misma');
  assert.ok(C.validate({ name: 'Intereses', icon: 'cat-interest', color: 'gold' }, mine, mine[2]).errors.name);
  assert.ok(C.validate({ name: 'Intereses bancarios', icon: 'cat-coins', color: 'green' }, mine, mine[2]).ok);
  assert.equal(C.isProtected(mine[2]), true); assert.equal(C.isProtected({ name: 'Intereses bancarios', kind: 'gasto' }), false);
});
test('archivadas: fuera de los formularios de movimientos nuevos; el historial conserva el nombre', () => {
  assert.deepEqual(plain(M.categoryOptions(C.active(mine), 'gasto').map(c => c.id)), ['a', 'o']);
  const items = M.build([{ account_id: 'x', occurred_on: '2026-10-01', kind: 'gasto', signed_amount: -25, status: 'confirmado', category_id: 't', source: 'movement', source_id: 'm1' }], mine, [{ id: 'x', name: 'Principal' }]);
  assert.deepEqual([items[0].category, items[0].categoryId], ['Tiempo libre', 't']);
});
test('cada icono que se puede elegir existe en el sprite', () => {
  assert.equal(C.ICONS.length, 40);
  for (const [id] of C.ICONS) assert.ok(sprite.includes('id="' + id + '"'), 'falta ' + id);
});
