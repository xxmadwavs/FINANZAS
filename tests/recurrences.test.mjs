/* Pruebas de F10.1 (ingresos y gastos recurrentes). Sin dependencias:  node --test tests/recurrences.test.mjs
   Las reglas de Supabase (duplicados, cuentas y categorías, otro usuario) están en tests/sql/99-recurrencias-sql.sql. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'recurrences.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Recurrences: R, Accounts: A } = win;
const plain = o => JSON.parse(JSON.stringify(o));

const accounts = [{ id: 'a1', name: 'Principal' }, { id: 'a2', name: 'Vieja', is_archived: true }];
const cats = [{ id: 'viv', name: 'Vivienda', kind: 'gasto' }, { id: 'nom', name: 'Ingresos profesionales', kind: 'ingreso' },
  { id: 'int', name: 'Intereses bancarios', kind: 'ingreso' }, { id: 'arc', name: 'Antigua', kind: 'gasto', is_archived: true }];
const form = (o = {}) => R.validate(Object.assign({ name: ' Alquiler   piso ', type: 'gasto', amount: '750', accountId: 'a1', categoryId: 'viv', frequency: 'mensual', start: '2026-01-31', end: '' }, o), accounts, cats, A.parseAmount, A.parseDate);

test('formulario válido: todos los campos; fin vacío = sin fecha límite', () => {
  const r = form();
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(plain(r.values), { name: 'Alquiler piso', type: 'gasto', amount: 750, account_id: 'a1', category_id: 'viv', frequency: 'mensual', start_date: '2026-01-31', end_date: null, amount_variable: false });
  assert.equal(form({ end: '2027-12-31' }).values.end_date, '2027-12-31');
  assert.equal(form({ categoryId: '' }).values.category_id, null, 'categoría opcional');
  assert.equal(form({ type: 'ingreso', categoryId: 'nom', amount: '1.850,50' }).values.amount, 1850.5);
});
test('validaciones', () => {
  assert.ok(form({ name: '  ' }).errors.name);
  assert.ok(form({ type: 'transferencia' }).errors.type);
  for (const a of ['0', '-5', '', 'abc']) assert.ok(form({ amount: a }).errors.amount, a);
  assert.match(form({ accountId: 'a2' }).errors.account, /archivada/);
  assert.ok(form({ accountId: '' }).errors.account);
  assert.match(form({ categoryId: 'nom' }).errors.category, /gastos/, 'gasto con categoría de ingresos');
  assert.match(form({ type: 'ingreso', categoryId: 'viv' }).errors.category, /ingresos/, 'ingreso con categoría de gastos');
  assert.match(form({ type: 'ingreso', categoryId: 'int' }).errors.category, /propio registro/);
  assert.match(form({ categoryId: 'arc' }).errors.category, /archivada/);
  assert.ok(form({ frequency: 'diaria' }).errors.frequency);
  assert.ok(form({ start: '' }).errors.start);
  assert.match(form({ end: '2025-12-31' }).errors.end, /anterior/);
});
test('frecuencias: semanal, cada 2 semanas, mensual, cada 2 meses, trimestral, semestral y anual', () => {
  assert.deepEqual(plain(R.FREQ.map(f => f.id)), ['semanal', 'quincenal', 'mensual', 'bimestral', 'trimestral', 'semestral', 'anual']);
  const up = (frequency, start, from, n) => plain(R.upcoming({ frequency, start_date: start }, from, n));
  assert.deepEqual(up('semanal', '2026-12-28', '2026-12-28', 3), ['2026-12-28', '2027-01-04', '2027-01-11']);
  assert.deepEqual(up('quincenal', '2026-12-01', '2026-12-07', 2), ['2026-12-15', '2026-12-29']);
  assert.deepEqual(up('bimestral', '2026-01-15', '2026-12-07', 2), ['2027-01-15', '2027-03-15']);
  assert.deepEqual(up('trimestral', '2026-02-10', '2026-12-07', 2), ['2027-02-10', '2027-05-10']);
  assert.deepEqual(up('semestral', '2026-06-30', '2026-12-07', 2), ['2026-12-30', '2027-06-30']);
  assert.deepEqual(up('anual', '2024-02-29', '2026-12-07', 2), ['2027-02-28', '2028-02-29'], '29 de febrero en años no bisiestos → 28');
});
test('fin de mes: el 31 pasa al último día de los meses cortos, y vuelve al 31', () => {
  assert.deepEqual(plain(R.upcoming({ frequency: 'mensual', start_date: '2026-01-31' }, '2026-01-01', 5)), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']);
  assert.deepEqual(plain(R.upcoming({ frequency: 'mensual', start_date: '2027-12-31' }, '2028-02-01', 1)), ['2028-02-29'], 'bisiesto');
});
test('próximas fechas respetan la fecha de fin; estado', () => {
  const r = { frequency: 'mensual', start_date: '2026-01-28', end_date: '2027-02-15', status: 'activo' };
  assert.deepEqual(plain(R.upcoming(r, '2026-12-07', 5)), ['2026-12-28', '2027-01-28']);
  assert.equal(R.state(r, '2026-12-07'), 'activo');
  assert.equal(R.state({ ...r, end_date: '2026-11-30' }, '2026-12-07'), 'finalizado');
  assert.equal(R.state({ ...r, end_date: '2026-12-07' }, '2026-12-07'), 'finalizado', 'finalizada hoy');
  assert.equal(R.state({ ...r, status: 'pausado' }, '2026-12-07'), 'pausado');
  assert.equal(R.state({ ...r, start_date: '2027-03-01', end_date: null }, '2026-12-07'), 'programado');
  assert.deepEqual(plain(R.upcoming({ frequency: 'semanal', start_date: '2000-01-03' }, '2026-12-07', 1)), ['2026-12-07'], 'empezar hace años no es lento ni se salta fechas');
});
test('referencia única por envío', () => {
  const a = R.uuid(), b = R.uuid();
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); assert.notEqual(a, b);
});
test('editar: cambia frecuencia, fechas, importe…; acepta su cuenta o categoría aunque ahora estén archivadas', () => {
  const ed = { type: 'gasto', account_id: 'a2', category_id: 'arc' };
  const r = R.validate({ name: 'Alquiler', type: 'gasto', amount: '780', accountId: 'a2', categoryId: 'arc', frequency: 'trimestral', start: '2026-02-28', end: '2027-12-31', status: 'pausado' }, accounts, cats, A.parseAmount, A.parseDate, ed);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(plain(r.values), { name: 'Alquiler', type: 'gasto', amount: 780, account_id: 'a2', category_id: 'arc', frequency: 'trimestral', start_date: '2026-02-28', end_date: '2027-12-31', amount_variable: false, status: 'pausado' });
  assert.ok(R.validate({ name: 'X', amount: '1', accountId: 'a1', categoryId: 'arc', frequency: 'mensual', start: '2026-01-01', status: 'activo' }, accounts, cats, A.parseAmount, A.parseDate, { type: 'gasto', account_id: 'a1', category_id: 'viv' }).errors.category, 'cambiar A una archivada, no');
  assert.ok(R.validate({ name: 'X', amount: '1', accountId: 'a1', frequency: 'mensual', start: '2026-01-01', status: 'borrada' }, accounts, cats, A.parseAmount, A.parseDate, ed).errors.status);
});
test('cambiar la frecuencia cambia las próximas fechas, siempre desde el inicio', () => {
  const base = { start_date: '2026-01-31', end_date: null };
  const at = f => plain(R.upcoming({ ...base, frequency: f }, '2026-12-07', 3));
  assert.deepEqual(at('semanal'), ['2026-12-12', '2026-12-19', '2026-12-26'], '31 ene 2026 es sábado: todos los sábados');
  assert.deepEqual(at('quincenal'), ['2026-12-19', '2027-01-02', '2027-01-16'], 'sábados alternos');
  assert.deepEqual(at('mensual'), ['2026-12-31', '2027-01-31', '2027-02-28']);
  assert.deepEqual(at('bimestral'), ['2027-01-31', '2027-03-31', '2027-05-31']);
  assert.deepEqual(at('trimestral'), ['2027-01-31', '2027-04-30', '2027-07-31']);
  assert.deepEqual(at('semestral'), ['2027-01-31', '2027-07-31', '2028-01-31']);
  assert.deepEqual(at('anual'), ['2027-01-31', '2028-01-31', '2029-01-31']);
});

test('sugerencias: nombres habituales de gastos e ingresos, sin importes ni fechas', () => {
  assert.deepEqual(plain(R.SUGGESTIONS.gasto.map(x => x.name)), ['Alquiler', 'Suscripción', 'Seguro', 'Cuota']);
  assert.deepEqual(plain(R.SUGGESTIONS.ingreso.map(x => x.name)), ['Ingresos profesionales', 'Otros ingresos periódicos']);
  for (const x of [...R.SUGGESTIONS.gasto, ...R.SUGGESTIONS.ingreso]) assert.deepEqual(Object.keys(x).sort(), ['cats', 'name'], 'solo nombre y categorías que encajan');
});
test('sugerencias: usan una categoría tuya si encaja; si no tienes ninguna, no la inventan', () => {
  const mine = [{ id: 'viv', name: 'Vivienda', kind: 'gasto' }, { id: 'alq', name: 'Alquiler', kind: 'gasto' }, { id: 'sus', name: 'Suscripciones', kind: 'gasto' },
    { id: 'nom', name: 'Nómina', kind: 'ingreso' }, { id: 'pro', name: 'Ingresos profesionales', kind: 'ingreso', is_archived: true }, { id: 'oi', name: 'Otros ingresos', kind: 'ingreso' }];
  const pick = (type, name, cats = mine) => { const c = R.suggestCategory(R.suggestion(type, name), type, cats); return c ? c.id : null; };
  assert.equal(pick('gasto', 'Alquiler'), 'alq', 'prefiere «Alquiler» a «Vivienda»');
  assert.equal(pick('gasto', 'Alquiler', mine.filter(c => c.id !== 'alq')), 'viv');
  assert.equal(pick('gasto', 'Suscripción'), 'sus');
  assert.equal(pick('gasto', 'Seguro'), null, 'no hay categoría de seguros: no se inventa');
  assert.equal(pick('gasto', 'Cuota'), null);
  assert.equal(pick('ingreso', 'Ingresos profesionales'), 'nom', 'la archivada no; la siguiente que encaja');
  assert.equal(pick('ingreso', 'Otros ingresos periódicos'), 'oi');
  assert.equal(R.suggestion('gasto', 'Ingresos profesionales'), null, 'cada sugerencia, solo en su tipo');
});
test('importe fijo o variable', () => {
  assert.equal(form().values.amount_variable, false);
  assert.equal(form({ variable: true }).values.amount_variable, true);
  assert.ok(form({ variable: true, amount: '' }).errors.amount, 'aunque varíe, se pide una estimación tuya (no se inventa)');
});

test('editar el tipo (F10.5): la categoría tiene que ser del tipo nuevo', () => {
  const ed = { type: 'gasto', account_id: 'a1', category_id: 'viv' };
  const base = { name: 'Clases', amount: '40', accountId: 'a1', frequency: 'semanal', start: '2026-12-07', status: 'activo' };
  assert.match(R.validate({ ...base, type: 'ingreso', categoryId: 'viv' }, accounts, cats, A.parseAmount, A.parseDate, ed).errors.category, /ingresos/);
  const ok = R.validate({ ...base, type: 'ingreso', categoryId: 'nom' }, accounts, cats, A.parseAmount, A.parseDate, ed);
  assert.equal(ok.ok, true); assert.equal(ok.values.type, 'ingreso'); assert.equal(ok.values.category_id, 'nom');
  assert.equal(R.validate({ ...base, type: 'ingreso', categoryId: '' }, accounts, cats, A.parseAmount, A.parseDate, ed).values.category_id, null);
});
