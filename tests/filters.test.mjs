/* Pruebas de los filtros del historial de movimientos (F5.6):  node --test tests/filters.test.mjs
   Un libro en memoria hace de Supabase: aplica de verdad los filtros que recibe (fechas, cuenta, categoría, tipo, importe, in) para comprobar
   qué devuelve cada combinación, no solo que se llame a los métodos. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const same = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');

const accounts = [{ id: 'S', name: 'Santander', bank: 'Santander', is_archived: false }, { id: 'R', name: 'Revolut', bank: 'Revolut', is_archived: false }, { id: 'O', name: 'Antigua', bank: 'X', is_archived: true }];
const categories = [{ id: 'cg1', name: 'Supermercado', kind: 'gasto' }, { id: 'cg2', name: 'Ocio', kind: 'gasto' }, { id: 'ci1', name: 'Nómina', kind: 'ingreso' }, { id: 'ci2', name: 'Intereses bancarios', kind: 'ingreso' }];
const row = (account_id, occurred_on, kind, signed_amount, category_id, source_id, description, status = 'confirmado') => ({ account_id, occurred_on, kind, signed_amount, status, category_id, source: /^transf/.test(kind) ? 'transfer' : 'movement', source_id, description });
const ledger = [
  row('S', '2026-11-03', 'gasto', -64.2, 'cg1', 'm1', 'Compra Mercadona'),
  row('S', '2026-11-10', 'gasto', -12, 'cg2', 'm2', 'Cine'),
  row('S', '2026-11-28', 'ingreso', 1250.4, 'ci1', 'm3', 'Nómina noviembre'),
  row('R', '2026-11-30', 'interes', 3.1, 'ci2', 'm4', 'Intereses'),
  row('S', '2026-11-15', 'transferencia_salida', -500, null, 't1', 'Ahorro mensual'),
  row('R', '2026-11-15', 'transferencia_entrada', 500, null, 't1', 'Ahorro mensual'),
  row('R', '2026-10-20', 'transferencia_salida', -30, null, 't2', ''),
  row('O', '2026-10-20', 'transferencia_entrada', 30, null, 't2', ''),
  row('S', '2025-12-24', 'gasto', -64.2, 'cg1', 'm5', 'Regalos'),
  row('X', '2026-11-03', 'gasto', -999, null, 'z1', 'MOVIMIENTO DE OTRO USUARIO')   // cuenta que no es del usuario: nunca debe salir
];

/* Evaluador mínimo del texto de or(...) que genera applyFilters */
function splitTop(s) { const out = []; let d = 0, cur = ''; for (const ch of s) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; }
function cond(r, c) {
  if (c.startsWith('and(')) return splitTop(c.slice(4, -1)).every(x => cond(r, x));
  const [col, op, ...v] = c.split('.'), val = Number(v.join('.'));
  return op === 'gte' ? r[col] >= val : r[col] <= val;
}
function wire() {
  const log = [];
  const from = name => ({ select() {
    const f = []; const q = {
      gte(c, v) { f.push(r => r[c] >= v); return q; }, lte(c, v) { f.push(r => r[c] <= v); return q; },
      eq(c, v) { f.push(r => r[c] === v); return q; }, in(c, vs) { f.push(r => vs.includes(r[c])); return q; },
      ilike(c, p) { const re = new RegExp('^' + p.replace(/%/g, '.*') + '$', 'i'); f.push(r => re.test(r[c] || '')); return q; },
      or(expr) { f.push(r => splitTop(expr).some(x => cond(r, x))); return q; },
      order() { return q; }, range() { return q; },
      then(res, rej) {
        if (name === 'account_ledger') log.push(f.length);
        const data = name === 'account_ledger' ? ledger.filter(r => f.every(fn => fn(r))) : name === 'categories' ? categories : accounts;
        return Promise.resolve({ data, error: null }).then(res, rej);
      } }; return q; } });
  const win = { Supa: { client: { from }, errorKind: () => null } }; win.window = win; vm.createContext(win);
  for (const f of ['accounts.js', 'movements.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win);
  return { M: win.Movements, log };
}
const nov = { from: '2026-11-01', to: '2026-11-30' };
const base = { from: null, to: null, type: null, accountId: null, categoryId: null, min: null, max: null, text: '' };
const ids = async (M, f) => (await M.load(0, 0, { filters: { ...base, ...f } })).items.map(x => x.id).sort();

test('parseFilters: valida fechas e importes y solo deja pasar lo válido', () => {
  const { M } = wire();
  let p = M.parseFilters({ desde: '2026-11-01', hasta: '2026-11-30', min: '1.250,40', max: '2000', tipo: 'gasto', cuenta: 'S', categoria: 'cg1', texto: '  super ' });
  same(p.values, { from: '2026-11-01', to: '2026-11-30', type: 'gasto', accountId: 'S', categoryId: 'cg1', min: 1250.4, max: 2000, text: 'super' }); same(p.errors, {});
  p = M.parseFilters({ desde: '2026-12-01', hasta: '2026-11-01' });
  assert.equal(p.values.to, null); assert.match(p.errors.to, /anterior/);
  p = M.parseFilters({ min: '50', max: '10' });
  assert.equal(p.values.max, null); assert.equal(p.values.min, 50); assert.match(p.errors.max, /menor que el mínimo/);
  p = M.parseFilters({ min: 'abc', max: '-5', desde: '2026-02-31' });
  same(p.values.min, null); assert.ok(p.errors.min && p.errors.max && p.errors.from);
  assert.equal(M.parseFilters({ tipo: 'interes' }).values.type, null, 'los intereses no son un tipo: son un ingreso');
  same(M.parseFilters({}).errors, {}); assert.equal(M.parseFilters(undefined).values.text, '');
});

test('categorías del filtro: solo las del tipo elegido; ninguna en transferencias; con «Todos», ingresos y gastos', () => {
  const { M } = wire();
  same(M.filterCategories(categories, 'gasto').map(c => c.name), ['Ocio', 'Supermercado']);
  same(M.filterCategories(categories, 'ingreso').map(c => c.name), ['Intereses bancarios', 'Nómina']);
  same(M.filterCategories(categories, 'transferencia'), []);
  assert.equal(M.filterCategories(categories, null).length, 4);
  assert.ok(!M.filterCategories(categories, 'ingreso').some(c => c.id === M.INTEREST_OPTION), 'sin la categoría virtual «se creará al guardar»');
});

test('reconcileFilters: descarta cuentas inexistentes y categorías que no corresponden al tipo', () => {
  const { M } = wire();
  assert.equal(M.reconcileFilters({ ...base, accountId: 'ZZ' }, accounts.map(a => ({ id: a.id })), categories).accountId, null);
  assert.equal(M.reconcileFilters({ ...base, accountId: 'S' }, accounts, categories).accountId, 'S');
  assert.equal(M.reconcileFilters({ ...base, type: 'ingreso', categoryId: 'cg1' }, accounts, categories).categoryId, null);
  assert.equal(M.reconcileFilters({ ...base, type: 'gasto', categoryId: 'cg1' }, accounts, categories).categoryId, 'cg1');
  assert.equal(M.reconcileFilters({ ...base, type: 'transferencia', categoryId: 'cg1' }, accounts, categories).categoryId, null);
  assert.equal(M.reconcileFilters({ ...base, categoryId: 'no-existe' }, accounts, categories).categoryId, null);
});

test('sin filtros: solo salen movimientos de las cuentas del usuario (nunca los de otro) y una transferencia es UNA fila', async () => {
  const { M } = wire(), r = await M.load(0, 0, { filters: base });
  assert.ok(r.ok); assert.ok(!r.items.some(x => x.id === 'z1'));
  assert.equal(r.items.filter(x => x.type === 'transferencia').length, 2);
  const t = r.items.find(x => x.id === 't1'); assert.equal(t.fromName, 'Santander'); assert.equal(t.toName, 'Revolut');
});

test('periodo: mes, año y rango se traducen en fechas', async () => {
  const { M } = wire();
  same(await ids(M, nov), ['m1', 'm2', 'm3', 'm4', 't1']);
  same(await ids(M, { from: '2026-01-01', to: '2026-12-31' }), ['m1', 'm2', 'm3', 'm4', 't1', 't2']);
  same(await ids(M, { from: '2026-11-10', to: '2026-11-28' }), ['m2', 'm3', 't1'], 'extremos incluidos');
  same(await ids(M, { from: '2026-11-28' }), ['m3', 'm4'], 'solo fecha inicial');
  same(await ids(M, { to: '2025-12-31' }), ['m5'], 'solo fecha final');
});

test('tipo: las transferencias se filtran solas y los intereses cuentan como ingreso', async () => {
  const { M } = wire();
  same(await ids(M, { ...nov, type: 'transferencia' }), ['t1']);
  same(await ids(M, { type: 'transferencia' }), ['t1', 't2']);
  same(await ids(M, { ...nov, type: 'ingreso' }), ['m3', 'm4']);
  same(await ids(M, { ...nov, type: 'gasto' }), ['m1', 'm2']);
});

test('cuenta: una transferencia sale con origen y destino aunque solo se filtre una de las dos cuentas', async () => {
  const { M } = wire();
  let r = await M.load(0, 0, { filters: { ...base, ...nov, accountId: 'R' } });
  same(r.items.map(x => x.id).sort(), ['m4', 't1']);
  const t = r.items.find(x => x.id === 't1'); assert.equal(t.fromName, 'Santander'); assert.equal(t.toName, 'Revolut'); assert.equal(t.amount, 500);
  r = await M.load(0, 0, { filters: { ...base, accountId: 'O' } });   // cuenta archivada: su movimiento sigue siendo consultable
  same(r.items.map(x => x.id), ['t2']); assert.equal(r.items[0].fromName, 'Revolut'); assert.equal(r.items[0].toName, 'Antigua');
  r = await M.load(0, 0, { filters: { ...base, accountId: 'S', type: 'transferencia' } });
  same(r.items.map(x => x.id), ['t1']);
});

test('categoría: solo los movimientos de esa categoría (las transferencias no tienen)', async () => {
  const { M } = wire();
  same(await ids(M, { categoryId: 'cg1' }), ['m1', 'm5']);
  same(await ids(M, { ...nov, categoryId: 'ci2' }), ['m4']);
  same(await ids(M, { categoryId: 'cg1', type: 'ingreso' }), ['m3', 'm4'], 'una categoría de gasto con tipo ingreso no corresponde: se descarta y salen todos los ingresos');
});

test('importe: mínimo y máximo sobre el valor absoluto (gastos y transferencias incluidos)', async () => {
  const { M } = wire();
  same(await ids(M, { ...nov, min: 60, max: 600 }), ['m1', 't1']);
  same(await ids(M, { ...nov, min: 500 }), ['m3', 't1']);
  same(await ids(M, { ...nov, max: 12 }), ['m2', 'm4']);
  same(await ids(M, { ...nov, min: 64.2, max: 64.2 }), ['m1'], 'mínimo = máximo');
  same(await ids(M, { ...nov, min: 5000 }), []);
});

test('filtros combinados: todos a la vez', async () => {
  const { M } = wire();
  same(await ids(M, { ...nov, type: 'gasto', accountId: 'S', categoryId: 'cg1', min: 50, max: 100 }), ['m1']);
  same(await ids(M, { from: '2025-01-01', to: '2026-12-31', type: 'gasto', categoryId: 'cg1', min: 50 }), ['m1', 'm5']);
  same(await ids(M, { ...nov, type: 'gasto', accountId: 'R' }), [], 'combinación sin resultados');
  same(await ids(M, { ...nov, type: 'transferencia', accountId: 'R', min: 400 }), ['t1']);
});

test('limpiar filtros: vuelve el historial completo del usuario', async () => {
  const { M } = wire();
  const filtrado = await ids(M, { ...nov, type: 'gasto', accountId: 'S', categoryId: 'cg1', min: 50 });
  assert.equal(filtrado.length, 1);
  same(await ids(M, {}), ['m1', 'm2', 'm3', 'm4', 'm5', 't1', 't2'].sort());
});

test('cuenta o categoría guardadas que ya no existen se ignoran y se informa de los filtros aplicados', async () => {
  const { M } = wire(), r = await M.load(0, 0, { filters: { ...base, accountId: 'BORRADA', categoryId: 'tampoco' } });
  assert.equal(r.filters.accountId, null); assert.equal(r.filters.categoryId, null); assert.equal(r.items.length, 7);
});

test('sin cuentas: no se consulta el libro', async () => {
  const { M, log } = wire(); accounts.splice(0, accounts.length);
  try { const r = await M.load(0, 0, { filters: base }); assert.ok(r.ok); same(r.items, []); same(log, []); }
  finally { accounts.push({ id: 'S', name: 'Santander', bank: 'Santander', is_archived: false }, { id: 'R', name: 'Revolut', bank: 'Revolut', is_archived: false }, { id: 'O', name: 'Antigua', bank: 'X', is_archived: true }); }
});

test('búsqueda de texto: sin mayúsculas ni tildes, varias palabras, y por descripción, categoría, cuenta, importe y fecha', async () => {
  const { M } = wire(), items = (await M.load(0, 0, { filters: base })).items, f = t => M.search(items, t).map(x => x.id).sort();
  assert.equal(f('').length, items.length, 'sin texto no se filtra nada');
  same(f('NOMINA'), ['m3'], 'tildes y mayúsculas');
  same(f('compra mercadona'), ['m1']); same(f('compra cine'), [], 'todas las palabras');
  same(f('supermercado'), ['m1', 'm5'], 'categoría');
  same(f('revolut'), ['m4', 't1', 't2'], 'cuenta; en transferencias también la cuenta de destino');
  same(f('antigua'), ['t2'], 'destino de una transferencia');
  same(f('64,20'), ['m1', 'm5'], 'importe'); same(f('1.250,40'), ['m3']); same(f('1250.40'), ['m3']);
  same(f('2026-11-28'), ['m3']); same(f('15/11/2026'), ['t1'], 'fecha');
  same(f('zzz'), []);
});

test('los filtros no tocan saldos: totals() y signedAmount() siguen igual', async () => {
  const { M } = wire(), r = await M.load(0, 0, { filters: nov });
  const t = M.totals(r.items);
  assert.equal(t.income, 1253.5); assert.equal(t.expense, 76.2); assert.equal(t.transferred, 500); assert.equal(t.net, 1177.3);
  assert.equal(M.signedAmount('gasto', 10), -10); assert.equal(M.signedAmount('transferencia', 10, 'out'), -10);
});
