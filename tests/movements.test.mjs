/* Pruebas de F5.1 (tipos de movimiento). Sin dependencias:  node --test tests/
   Cargan accounts.js y movements.js tal cual, en un «window» simulado, y comprueban reglas, clasificación y qué se insertaría. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const same = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
function boot(extra = {}) {
  const win = { ...extra }; win.window = win;
  vm.createContext(win);
  for (const f of ['accounts.js', 'movements.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
  return win;
}
const { Movements: M } = boot();
const A = (boot()).Accounts;
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, `${a} ≠ ${b}`);

/* Réplica en JS de la vista account_ledger (definición obtenida de Supabase) para comprobar que lo que se inserta da los signos correctos */
function ledger(db) {
  const rows = [];
  db.movements.forEach(m => rows.push({ account_id: m.account_id, occurred_on: m.occurred_on, kind: m.type, signed_amount: m.type === 'gasto' ? -m.amount : m.amount, status: m.status, category_id: m.category_id, source: 'movement', source_id: m.id, description: m.description }));
  db.transfers.forEach(t => {
    rows.push({ account_id: t.from_account_id, occurred_on: t.occurred_on, kind: 'transferencia_salida', signed_amount: -t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
    rows.push({ account_id: t.to_account_id, occurred_on: t.occurred_on, kind: 'transferencia_entrada', signed_amount: t.amount, status: 'confirmado', category_id: null, source: 'transfer', source_id: t.id, description: t.description });
  });
  return rows;
}

test('classify: los cinco tipos del libro se clasifican en los tres principales', () => {
  const c = (kind, amt, cat, status) => M.classify({ kind, signed_amount: amt, status: status || 'confirmado' }, cat);
  same(c('ingreso', 100, 'Nómina'), { type: 'ingreso', direction: null, interest: false, pending: false });
  same(c('gasto', -64.2, 'Alimentación'), { type: 'gasto', direction: null, interest: false, pending: false });
  same(c('transferencia_salida', -300), { type: 'transferencia', direction: 'out', interest: false, pending: false });
  same(c('transferencia_entrada', 300), { type: 'transferencia', direction: 'in', interest: false, pending: false });
  assert.equal(c('ingreso', 5, 'Nómina', 'pendiente').pending, true);
});

test('intereses bancarios: son ingresos (por categoría, sin tildes ni mayúsculas) y nunca otro tipo', () => {
  for (const name of ['Intereses bancarios', 'intereses BANCARIOS', '  Intereses bancarios ']) {
    const r = M.classify({ kind: 'ingreso', signed_amount: 1.23 }, name);
    assert.equal(r.type, 'ingreso'); assert.equal(r.interest, true);
  }
  assert.equal(M.classify({ kind: 'ingreso', signed_amount: 1 }, 'Intereses').interest, false, 'solo la categoría exacta marca intereses');
  assert.equal(M.classify({ kind: 'ingreso', signed_amount: 1 }, null).interest, false);
  const legacy = M.classify({ kind: 'interes', signed_amount: 2 }, null);   // filas antiguas con type = 'interes'
  assert.equal(legacy.type, 'ingreso'); assert.equal(legacy.interest, true);
});

test('signedAmount: ingreso suma, gasto resta, transferencia suma en destino y resta en origen', () => {
  assert.equal(M.signedAmount('ingreso', 50), 50);
  assert.equal(M.signedAmount('gasto', 50), -50);
  assert.equal(M.signedAmount('transferencia', 300, 'out'), -300);
  assert.equal(M.signedAmount('transferencia', 300, 'in'), 300);
  assert.equal(M.signedAmount('otro', 1), null);
});

test('saldos y totales: transferencias neutras, intereses dentro de los ingresos', () => {
  const db = { movements: [], transfers: [] }, id = (() => { let n = 0; return () => 'id' + ++n; })();
  const insert = (v) => { const ins = M.buildInsert(v, 'u1'); db[ins.table].push({ id: id(), ...ins.row }); };
  const ok = (i) => { const v = M.validate({ date: '2026-12-01', description: 'x', ...i }, ['S', 'R', 'T']); assert.ok(v.ok, JSON.stringify(v.errors)); insert(v.values); };
  ok({ type: 'ingreso', amount: '2.150,00', accountId: 'S', categoryId: 'c-nom' });
  ok({ type: 'gasto', amount: '64,20', accountId: 'S', categoryId: 'c-ali' });
  ok({ type: 'transferencia', amount: '300', fromId: 'S', toId: 'R' });
  ok({ type: 'ingreso', amount: '1,50', accountId: 'R', categoryId: 'c-int' });
  const items = M.build(ledger(db), [{ id: 'c-nom', name: 'Nómina' }, { id: 'c-ali', name: 'Alimentación' }, { id: 'c-int', name: 'Intereses bancarios' }], [{ id: 'S', name: 'Santander' }, { id: 'R', name: 'Revolut' }, { id: 'T', name: 'Trade Republic' }]);
  assert.equal(items.length, 4, 'la transferencia es UNA fila, no dos');
  const sum = t => items.filter(x => x.type === t).reduce((s, x) => s + x.amount, 0);
  near(sum('ingreso'), 2151.5);            // incluye los intereses
  near(sum('gasto'), 64.2);
  near(items.filter(x => x.interest).reduce((s, x) => s + x.amount, 0), 1.5);
  near(sum('ingreso') - sum('gasto'), 2087.3);   // las transferencias no entran
  // saldo por cuenta con la vista: S = 2150 − 64,20 − 300 ; R = 300 + 1,50 ; la transferencia suma 0 entre cuentas
  const bal = {}; ledger(db).forEach(r => { bal[r.account_id] = (bal[r.account_id] || 0) + r.signed_amount; });
  near(bal.S, 1785.8); near(bal.R, 301.5);
  near(ledger(db).filter(r => r.source === 'transfer').reduce((s, r) => s + r.signed_amount, 0), 0);
});

test('build: la transferencia muestra origen y destino; los apuntes repetidos no duplican', () => {
  const leg = (acc, amt, kind) => ({ account_id: acc, occurred_on: '2026-12-03', kind, signed_amount: amt, status: 'confirmado', category_id: null, source: 'transfer', source_id: 't1', description: 'Ahorro' });
  const out = leg('S', -300, 'transferencia_salida'), inn = leg('R', 300, 'transferencia_entrada');
  const items = M.build([out, inn, { ...out }], [], [{ id: 'S', name: 'Santander' }, { id: 'R', name: 'Revolut' }]);
  assert.equal(items.length, 1);
  assert.equal(items[0].fromName, 'Santander'); assert.equal(items[0].toName, 'Revolut'); assert.equal(items[0].amount, 300);
  assert.equal(items[0].type, 'transferencia');
});

test('validate: reglas del formulario', () => {
  const base = { type: 'gasto', amount: '10', date: '2026-12-01', description: 'ok', accountId: 'S' };
  const v = i => M.validate({ ...base, ...i }, ['S', 'R']);
  assert.ok(v({}).ok);
  assert.ok(v({ amount: '0' }).errors.amount); assert.ok(v({ amount: '-5' }).errors.amount); assert.ok(v({ amount: 'abc' }).errors.amount); assert.ok(v({ amount: '' }).errors.amount);
  assert.ok(v({ date: '2099-01-01', type: 'ingreso' }).errors.date, 'el ingreso no admite fecha futura'); assert.ok(v({ date: '2099-01-01', type: 'transferencia', fromId: 'S', toId: 'R' }).errors.date);
  assert.ok(v({ date: '2099-01-01' }).ok, 'el gasto sí: es un gasto previsto'); assert.ok(v({ date: '' }).errors.date); assert.ok(v({ date: '2026-13-45' }).errors.date);
  assert.ok(v({ description: '  ' }).errors.description);
  assert.ok(v({ accountId: 'Z' }).errors.accountId);
  assert.ok(v({ type: 'interes' }).errors.type, 'interes no es un tipo del formulario');
  const t = { type: 'transferencia', fromId: 'S', toId: 'S' };
  assert.ok(v(t).errors.toId, 'origen y destino distintos');
  assert.ok(v({ ...t, toId: 'R' }).ok);
  assert.equal(v({ amount: '1.250,40' }).values.amount, 1250.4);
});

test('buildInsert: tabla, user_id y nunca type = interes', () => {
  const g = M.buildInsert({ type: 'gasto', amount: 9.5, date: '2026-12-01', description: 'd', accountId: 'S', categoryId: null }, 'u1');
  assert.equal(g.table, 'movements'); assert.equal(g.row.type, 'gasto'); assert.equal(g.row.user_id, 'u1'); assert.equal(g.row.category_id, null); assert.equal(g.row.status, 'confirmado');
  const i = M.buildInsert({ type: 'ingreso', amount: 1.5, date: '2026-12-01', description: 'Intereses', accountId: 'R', categoryId: 'c-int' }, 'u1');
  assert.equal(i.row.type, 'ingreso'); assert.equal(i.row.category_id, 'c-int');
  const t = M.buildInsert({ type: 'transferencia', amount: 300, date: '2026-12-01', description: 'd', fromId: 'S', toId: 'R' }, 'u1');
  assert.equal(t.table, 'transfers'); same(Object.keys(t.row).sort(), ['amount', 'description', 'from_account_id', 'occurred_on', 'to_account_id', 'user_id']);
});

test('categoryOptions: «Intereses bancarios» siempre disponible en ingresos, sin duplicarse ni aparecer en gastos', () => {
  const cats = [{ id: '1', name: 'Nómina', kind: 'ingreso' }, { id: '2', name: 'Ocio', kind: 'gasto' }];
  const ing = M.categoryOptions(cats, 'ingreso');
  same(ing.map(c => c.name), ['Intereses bancarios', 'Nómina']); assert.equal(ing[0].id, M.INTEREST_OPTION);
  same(M.categoryOptions(cats, 'gasto').map(c => c.name), ['Ocio']);
  const withIt = M.categoryOptions([...cats, { id: '3', name: 'intereses bancarios', kind: 'ingreso' }], 'ingreso');
  assert.equal(withIt.filter(c => M.isInterestName(c.name)).length, 1); assert.ok(!withIt.some(c => c.id === M.INTEREST_OPTION));
});

/* create(): con un cliente de Supabase simulado */
function fakeSupa({ cats = [], failOn = null } = {}) {
  const calls = [], db = { movements: [], transfers: [], categories: cats.map(c => ({ ...c })) };
  const client = { from(table) {
    return {
      select() { const q = { eq() { return q; }, then(res, rej) { return Promise.resolve({ data: db[table].slice(), error: null }).then(res, rej); } }; return q; },
      insert(row) {
        calls.push({ table, row });
        const done = failOn === table ? { data: null, error: { code: '23514', message: 'check' } } : (() => { const r = { id: table + (db[table].length + 1), ...row }; db[table].push(r); return { data: { id: r.id }, error: null }; })();
        return { select() { return { single() { return Promise.resolve(done); } }; } };
      }
    };
  } };
  return { client, calls, db };
}
const sessionOk = { getSession: () => Promise.resolve({ ok: true, user: { id: 'u1' } }) };

test('create: ingreso con «Intereses bancarios» crea la categoría una sola vez y la reutiliza', async () => {
  const f = fakeSupa(), w = boot({ Supa: { client: f.client, errorKind: () => null }, Auth: sessionOk }), WM = w.Movements;
  const v = WM.validate({ type: 'ingreso', amount: '1,50', date: '2026-12-01', description: 'Intereses', accountId: 'R', categoryId: WM.INTEREST_OPTION }, ['R']);
  assert.ok(v.ok);
  assert.equal((await WM.create(v.values)).ok, true);
  assert.equal(f.db.categories.length, 1); same([f.db.categories[0].name, f.db.categories[0].kind, f.db.categories[0].user_id], ['Intereses bancarios', 'ingreso', 'u1']);
  assert.equal(f.db.movements[0].type, 'ingreso'); assert.equal(f.db.movements[0].category_id, f.db.categories[0].id);
  assert.equal((await WM.create(v.values)).ok, true);
  assert.equal(f.db.categories.length, 1, 'no se duplica');
  assert.equal(f.db.movements[1].category_id, f.db.categories[0].id);
});

test('create: reutiliza una categoría existente aunque cambien tildes o mayúsculas', async () => {
  const f = fakeSupa({ cats: [{ id: 'c9', name: 'INTERESES bancarios', kind: 'ingreso' }] }), WM = boot({ Supa: { client: f.client }, Auth: sessionOk }).Movements;
  const v = WM.validate({ type: 'ingreso', amount: '3', date: '2026-12-01', description: 'x', accountId: 'R', categoryId: WM.INTEREST_OPTION }, ['R']);
  await WM.create(v.values);
  assert.equal(f.db.categories.length, 1); assert.equal(f.db.movements[0].category_id, 'c9');
});

test('create: una transferencia es una sola fila en transfers y no toca categorías', async () => {
  const f = fakeSupa(), WM = boot({ Supa: { client: f.client }, Auth: sessionOk }).Movements;
  const v = WM.validate({ type: 'transferencia', amount: '300', date: '2026-12-01', description: 'Ahorro', fromId: 'S', toId: 'R' }, ['S', 'R']);
  const r = await WM.create(v.values);
  assert.equal(r.ok, true); assert.equal(r.table, 'transfers');
  assert.equal(f.calls.length, 1); assert.equal(f.db.movements.length, 0); assert.equal(f.db.categories.length, 0);
});

test('create: errores con mensaje en español y sin sesión no se escribe nada', async () => {
  const f = fakeSupa({ failOn: 'movements' }), WM = boot({ Supa: { client: f.client, errorKind: () => null }, Auth: sessionOk }).Movements;
  const v = WM.validate({ type: 'gasto', amount: '5', date: '2026-12-01', description: 'x', accountId: 'S' }, ['S']);
  const r = await WM.create(v.values);
  assert.equal(r.ok, false); assert.match(r.message, /reglas de la base de datos/);
  const f2 = fakeSupa(), W2 = boot({ Supa: { client: f2.client }, Auth: { getSession: () => Promise.resolve({ ok: true, user: null }) } }).Movements;
  const r2 = await W2.create(v.values);
  assert.equal(r2.ok, false); assert.equal(f2.calls.length, 0);
});

test('monthRange', () => {
  same(M.monthRange(2026, 11), { from: '2026-12-01', to: '2026-12-31' });
  same(M.monthRange(2028, 1), { from: '2028-02-01', to: '2028-02-29' });
});


/* ---- F5.2: formulario de ingresos ---- */
test('ingreso y gasto: notas opcionales (máx. 1000), no en transferencias; el token pasa a values', () => {
  const base = { type: 'ingreso', amount: '1.200,50', date: '2026-12-01', description: 'Factura', accountId: 'S', categoryId: 'c1', requestId: 'tok-1' };
  const v = i => M.validate({ ...base, ...i }, ['S', 'R']);
  assert.ok(v({}).ok); assert.equal(v({}).values.notes, null);
  assert.equal(v({ notes: '  Cliente X  ' }).values.notes, 'Cliente X');
  assert.ok(v({ notes: 'x'.repeat(1001) }).errors.notes); assert.ok(v({ notes: 'x'.repeat(1000) }).ok);
  assert.equal(v({}).values.requestId, 'tok-1');
  assert.equal(M.validate({ ...base, type: 'gasto', notes: ' sí ' }, ['S']).values.notes, 'sí', 'el gasto también admite notas');
  assert.equal(M.validate({ type: 'transferencia', amount: '5', date: '2026-12-01', description: 'd', fromId: 'S', toId: 'R', notes: 'no' }, ['S', 'R']).values.notes, undefined, 'la transferencia no lleva notas');
  assert.ok(v({ amount: '0' }).errors.amount); assert.ok(v({ description: ' ' }).errors.description); assert.ok(v({ accountId: 'Z' }).errors.accountId);
});

test('buildInsert: notes solo si se rellena (ingresos y gastos); el token nunca va a la base de datos', () => {
  const ing = (extra) => M.buildInsert({ type: 'ingreso', amount: 5, date: '2026-12-01', description: 'd', accountId: 'S', categoryId: null, requestId: 'tok', ...extra }, 'u1').row;
  assert.equal('notes' in ing({ notes: null }), false);
  assert.equal(ing({ notes: 'hola' }).notes, 'hola');
  assert.equal('requestId' in ing({}), false);
  assert.equal(M.buildInsert({ type: 'gasto', amount: 5, date: '2026-12-01', description: 'd', accountId: 'S', notes: 'x' }, 'u1').row.notes, 'x');
  assert.equal('notes' in M.buildInsert({ type: 'gasto', amount: 5, date: '2026-12-01', description: 'd', accountId: 'S', notes: null }, 'u1').row, false);
});

test('create: repetir el mismo envío no duplica el ingreso; si falla, se puede reintentar', async () => {
  const f = fakeSupa(), WM = boot({ Supa: { client: f.client, errorKind: () => null }, Auth: sessionOk }).Movements;
  const v = WM.validate({ type: 'ingreso', amount: '10', date: '2026-12-01', description: 'x', accountId: 'S', requestId: 'tok-A' }, ['S']).values;
  const [a, b] = await Promise.all([WM.create(v), WM.create(v)]);          // doble clic / doble Intro
  assert.equal(a.ok, true); assert.equal(b.ok, true); assert.equal(f.db.movements.length, 1);
  await WM.create(v);                                                         // reenvío posterior con el mismo token
  assert.equal(f.db.movements.length, 1);
  const w = WM.validate({ type: 'ingreso', amount: '10', date: '2026-12-01', description: 'x', accountId: 'S', requestId: 'tok-B' }, ['S']).values;
  await WM.create(w); assert.equal(f.db.movements.length, 2, 'otro envío (otro token) sí se guarda');
  const bad = fakeSupa({ failOn: 'movements' }), WB = boot({ Supa: { client: bad.client, errorKind: () => null }, Auth: sessionOk }).Movements;
  const x = WB.validate({ type: 'ingreso', amount: '5', date: '2026-12-01', description: 'x', accountId: 'S', requestId: 'tok-C' }, ['S']).values;
  assert.equal((await WB.create(x)).ok, false); assert.equal((await WB.create(x)).ok, false);
  assert.equal(bad.calls.length, 2, 'tras un fallo el token queda libre para reintentar');
});

test('create: si falta la columna notes, mensaje claro y nada guardado', async () => {
  const client = { from() { return { insert() { return { select() { return { single() { return Promise.resolve({ data: null, error: { code: 'PGRST204', message: "Could not find the 'notes' column of 'movements' in the schema cache" } }); } }; } }; } }; } };
  const WM = boot({ Supa: { client, errorKind: () => null }, Auth: sessionOk }).Movements;
  const v = WM.validate({ type: 'ingreso', amount: '5', date: '2026-12-01', description: 'x', accountId: 'S', notes: 'n' }, ['S']).values;
  const r = await WM.create(v);
  assert.equal(r.ok, false); assert.match(r.message, /F5\.2-notas-ingresos/);
});

test('saldo: un ingreso suma solo a la cuenta elegida y aparece en el historial como ingreso (con intereses marcados)', () => {
  const db = { movements: [], transfers: [] }, n = (() => { let k = 0; return () => 'm' + ++k; })();
  const put = i => { const v = M.validate({ date: '2026-12-02', description: 'x', ...i }, ['S', 'R']); assert.ok(v.ok); const ins = M.buildInsert(v.values, 'u1'); db.movements.push({ id: n(), ...ins.row }); };
  put({ type: 'ingreso', amount: '2.000', accountId: 'S', categoryId: 'c-pro', description: 'Factura 12', notes: 'Cliente X' });
  put({ type: 'ingreso', amount: '3,45', accountId: 'R', categoryId: 'c-int', description: 'Intereses nov' });
  const rows = ledger(db), bal = {}; rows.forEach(r => { bal[r.account_id] = (bal[r.account_id] || 0) + r.signed_amount; });
  near(bal.S, 2000); near(bal.R, 3.45);
  const items = M.build(rows, [{ id: 'c-pro', name: 'Ingresos profesionales' }, { id: 'c-int', name: 'Intereses bancarios' }], [{ id: 'S', name: 'Santander' }, { id: 'R', name: 'Revolut' }]);
  assert.equal(items.length, 2); assert.ok(items.every(x => x.type === 'ingreso' && x.signed === x.amount));
  assert.equal(items.find(x => x.accountName === 'Revolut').interest, true);
  assert.equal(items.find(x => x.accountName === 'Santander').interest, false);
});


/* ---- F5.3: formulario de gastos ---- */
test('gasto: el mismo token no duplica el gasto y el saldo baja solo en la cuenta elegida', async () => {
  const f = fakeSupa(), WM = boot({ Supa: { client: f.client, errorKind: () => null }, Auth: sessionOk }).Movements;
  const v = WM.validate({ type: 'gasto', amount: '64,20', date: '2026-12-03', description: 'Supermercado', accountId: 'S', categoryId: 'c-ali', notes: 'Compra semanal', requestId: 'g-1' }, ['S', 'R']);
  assert.ok(v.ok);
  await Promise.all([WM.create(v.values), WM.create(v.values)]);
  assert.equal(f.db.movements.length, 1);
  const m = f.db.movements[0];
  same([m.type, m.user_id, m.account_id, m.amount, m.notes, m.status], ['gasto', 'u1', 'S', 64.2, 'Compra semanal', 'confirmado']);
  const bal = {}; ledger(f.db).forEach(r => { bal[r.account_id] = (bal[r.account_id] || 0) + r.signed_amount; });
  near(bal.S, -64.2); assert.equal(bal.R, undefined);
  const items = WM.build(ledger(f.db), [{ id: 'c-ali', name: 'Alimentación' }], [{ id: 'S', name: 'Santander' }]);
  assert.equal(items[0].type, 'gasto'); near(items[0].signed, -64.2);
});


/* ---- F5.4: gastos previstos (fecha futura) ---- */
test('plannedTotal: suma solo gastos con fecha posterior a hoy; ingresos, transferencias y gastos de hoy o pasados no cuentan', () => {
  const it = (type, date, amount) => ({ type, date, amount });
  const r = M.plannedTotal([it('gasto', '2026-12-10', 100.10), it('gasto', '2026-12-31', 20.2), it('gasto', '2026-12-05', 50), it('gasto', '2026-12-01', 9),
    it('ingreso', '2026-12-20', 999), it('transferencia', '2026-12-20', 300)], '2026-12-05');
  assert.equal(r.count, 2); near(r.total, 120.3);
  same(M.plannedTotal([], '2026-12-05'), { count: 0, total: 0 });
  assert.equal(M.isPlanned(it('gasto', '2026-12-06', 1), '2026-12-05'), true);
  assert.equal(M.isPlanned(it('gasto', '2026-12-05', 1), '2026-12-05'), false, 'hoy no es futuro');
});
