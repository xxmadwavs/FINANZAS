/* Pruebas de las tarjetas principales del Dashboard (Inicio). Sin dependencias:  node --test tests/dashboard.test.mjs
   Movimientos como filas de account_ledger → Movements.build (igual que la app). Importes calculados a mano. Datos inventados solo para la prueba. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'movements.js', 'overview.js', 'savings.js', 'goals.js', 'remuneration-summary.js', 'budgets.js', 'budget-alerts.js', 'dash-period.js', 'dashboard.js']) vm.runInContext(readFileSync(join(root, f), 'utf8'), win, { filename: f });
const { Dashboard: D, Movements: M, Savings: S } = win;

const cats = [{ id: 'cInt', name: 'Intereses bancarios' }, { id: 'cNom', name: 'Nómina' }, { id: 'cSup', name: 'Supermercado' }];
const accNames = [{ id: 'pr', name: 'Principal' }, { id: 'tr', name: 'Trade Republic' }, { id: 'old', name: 'Antigua' }];
const L = (id, acc, date, kind, signed, o = {}) => ({ account_id: acc, occurred_on: date, kind, signed_amount: signed, status: 'confirmado', category_id: null, source: 'movement', source_id: id, description: '', ...o });
const TODAY = '2026-12-07';
// Movimientos de diciembre 2026 (lo que devuelve Movements.load(2026, 11))
const rows = [
  L('n1', 'pr', '2026-12-01', 'ingreso', 1850.4, { category_id: 'cNom' }),
  L('g1', 'pr', '2026-12-03', 'gasto', -120.35, { category_id: 'cSup' }),
  L('g2', 'pr', '2026-12-05', 'gasto', -45),
  L('t1', 'pr', '2026-12-02', 'transferencia', -500, { source: 'transfer' }), L('t1', 'tr', '2026-12-02', 'transferencia', 500, { source: 'transfer' }),
  L('i1', 'tr', '2026-12-01', 'ingreso', 12.08, { category_id: 'cInt' }),     // interés cobrado (confirmado con el banco)
  L('i2', 'tr', '2026-12-01', 'interes', 3.5),                               // fila antigua type=interes: también es ingreso cobrado
  L('i3', 'pr', '2026-12-01', 'ingreso', 4.1, { category_id: 'cInt' }),      // abono calculado por la web, sin confirmar
  L('p1', 'pr', '2026-12-04', 'gasto', -60, { status: 'pendiente' }),
  L('f1', 'pr', '2026-12-20', 'gasto', -700)];                               // gasto previsto
const items = M.build(rows, cats, accNames), calc = { i3: true };
const accounts = [
  { id: 'pr', name: 'Principal', kind: 'corriente', isArchived: false, balance: 3210.55 },
  { id: 'tr', name: 'Trade Republic', kind: 'remunerada', isArchived: false, balance: 10500.25 },
  { id: 'old', name: 'Antigua', kind: 'corriente', isArchived: true, balance: 999 }];

test('ingresos: reales, con intereses cobrados; sin transferencias ni abonos calculados', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.income, 1865.98);          // 1850,40 + 12,08 + 3,50
  assert.equal(k.interest, 15.58);
  assert.equal(k.calculated, 1); assert.equal(k.calculatedAmount, 4.1);
});
test('gastos: sin transferencias, pendientes ni previstos', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.expense, 165.35);          // 120,35 + 45
  assert.deepEqual([k.transfers, k.pending, k.future], [1, 1, 1]);
});
test('ahorro = ingresos − gastos', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.saving, 1700.63);
  const t = D.cards(items.filter(x => x.type !== 'transferencia'), accounts, TODAY, calc);
  assert.equal(t.saving, k.saving, 'quitar las transferencias no cambia nada');
});
test('el gasto previsto cuenta cuando llega su fecha', () => {
  assert.equal(D.cards(items, accounts, '2026-12-20', calc).expense, 865.35);
});
test('patrimonio: saldos actuales de cuentas activas; las archivadas no suman; no depende del periodo', () => {
  const k = D.cards(items, accounts, TODAY, calc);
  assert.equal(k.worth, 13710.8); assert.equal(k.activeAccounts, 2);
  assert.equal(D.cards([], accounts, TODAY, {}).worth, 13710.8);
});
test('los objetivos de ahorro no se suman al patrimonio (aunque vinieran en los datos de la cuenta)', () => {
  const withGoal = accounts.map(a => ({ ...a, reserved: 2000, goals: [{ amount: 2000 }] }));
  assert.equal(D.cards(items, withGoal, TODAY, calc).worth, 13710.8);
});
test('sin datos: ceros, sin porcentaje', () => {
  const k = D.cards([], [], TODAY, {});
  assert.deepEqual([k.income, k.expense, k.saving, k.worth, k.rate], [0, 0, 0, 0, null]);
});
test('saldo negativo: resta del patrimonio; ahorro negativo', () => {
  const k = D.cards(M.build([L('g', 'pr', '2026-12-03', 'gasto', -300)], cats, accNames), [{ id: 'pr', isArchived: false, balance: -50.5 }], TODAY, {});
  assert.equal(k.saving, -300); assert.equal(k.worth, -50.5);
});
test('formato monetario español', () => {
  assert.equal(D.money(1234567.8), '1.234.567,80 €');
  assert.equal(D.money(1234.5), '1.234,50 €');
  assert.equal(D.money(0), '0,00 €');
  assert.equal(D.money(-12.35), '−12,35 €');
  assert.equal(D.money(-0.001), '0,00 €');
});

/* ---------- Resumen de cuentas ---------- */
const initial = [{ bank: 'Santander' }, { bank: 'Revolut' }, { bank: 'Trade Republic' }];
const accs = [
  { id: 'n', name: 'Cuenta nueva', bank: 'ING', kind: 'ahorro', isArchived: false, balance: 1000 },
  { id: 't', name: 'Trade Republic', bank: 'Trade Republic', kind: 'remunerada', isArchived: false, balance: 6000 },
  { id: 'x', name: 'Antigua', bank: 'BBVA', kind: 'principal', isArchived: true, balance: 5000 },
  { id: 's', name: 'Santander', bank: 'Santander', kind: 'principal', isArchived: false, balance: 2000.5 },
  { id: 'r', name: 'Revolut', bank: ' revolut ', isArchived: false, balance: 999.5 }];
test('resumen de cuentas: orden inicial y nuevas al final; archivadas fuera', () => {
  const r = D.accountsSummary(accs, initial);
  assert.deepEqual([...r.rows.map(x => x.id)], ['s', 'r', 't', 'n']);
  assert.equal(r.total, 10000); assert.equal(r.archived, 1);
});
test('resumen de cuentas: porcentaje sobre el patrimonio total, sin duplicar', () => {
  const r = D.accountsSummary(accs, initial);
  assert.deepEqual([...r.rows.map(x => x.share)], [20.005, 9.995, 60, 10]);
  assert.equal(r.rows.reduce((s, x) => s + x.share, 0), 100);
  assert.equal(r.rows[1].kind, null, 'sin tipo: no se inventa');
});
test('resumen de cuentas: patrimonio 0 o negativo → sin porcentaje (no divide)', () => {
  const z = D.accountsSummary([{ id: 'a', bank: 'A', isArchived: false, balance: 0 }, { id: 'b', bank: 'B', isArchived: false, balance: 0 }], initial);
  assert.equal(z.hasShare, false); assert.ok(z.rows.every(x => x.share === null));
  const n = D.accountsSummary([{ id: 'a', bank: 'A', isArchived: false, balance: 100 }, { id: 'b', bank: 'B', isArchived: false, balance: -300 }], initial);
  assert.equal(n.total, -200); assert.ok(n.rows.every(x => x.share === null));
  assert.equal(D.accountsSummary([], initial).count, 0);
});
test('resumen de cuentas: un saldo negativo resta (porcentaje negativo) y el resto sigue sumando 100', () => {
  const r = D.accountsSummary([{ id: 'a', bank: 'A', isArchived: false, balance: 1200 }, { id: 'b', bank: 'B', isArchived: false, balance: -200 }], initial);
  assert.deepEqual([...r.rows.map(x => x.share)], [120, -20]);
});

/* ---------- Últimos movimientos ---------- */
test('últimos movimientos: cada transferencia sale una vez, con origen y destino, sin signo', () => {
  const its = M.build([
    L('t9', 'tr', '2026-12-06', 'transferencia', 300, { source: 'transfer' }),          // pata de entrada primero
    L('t9', 'pr', '2026-12-06', 'transferencia', -300, { source: 'transfer' }),
    L('t9', 'pr', '2026-12-06', 'transferencia', -300, { source: 'transfer' })], cats, accNames);   // fila repetida
  assert.equal(its.length, 1);
  const r = D.recentRow(its[0], {});
  assert.deepEqual([r.kind, r.label, r.from, r.to, r.amount, r.account], ['transferencia', 'Transferencia', 'Principal', 'Trade Republic', '300,00 €', null]);
});
test('últimos movimientos: intereses como «Ingreso por intereses»; ingresos y gastos con signo; pendientes y calculados marcados', () => {
  const byId = Object.fromEntries(items.map(x => [x.id, x]));
  const i1 = D.recentRow(byId.i1, calc), i2 = D.recentRow(byId.i2, calc), i3 = D.recentRow(byId.i3, calc);
  assert.deepEqual([i1.kind, i1.label, i1.amount, i1.category], ['interes', 'Ingreso por intereses', '+12,08 €', 'Intereses bancarios']);
  assert.equal(i2.kind, 'interes', 'fila antigua type=interes');
  assert.equal(i3.calculated, true); assert.equal(i1.calculated, false);
  const g = D.recentRow(byId.g1, calc), n = D.recentRow(byId.n1, calc), p = D.recentRow(byId.p1, calc);
  assert.deepEqual([g.kind, g.amount, g.category, g.account], ['gasto', '−120,35 €', 'Supermercado', 'Principal']);
  assert.deepEqual([n.kind, n.amount], ['ingreso', '+1.850,40 €']);
  assert.deepEqual([p.pending, p.tone], [true, 'pending']);
  assert.equal(D.recentRow(byId.g2, calc).title, 'Gasto', 'sin descripción ni categoría: el tipo');
});

/* ---------- Resumen de ahorros ---------- */
const goal = (id, status, target, initial, o = {}) => ({ id, name: id, status, target, initial, startDate: '2026-01-01', targetDate: null, accountIds: ['pr'], ...o });
const C = (goalId, kind, amount, date) => ({ id: goalId + date + kind, goalId, kind, amount, accountId: 'pr', date, note: '', createdAt: date });
const goals = [goal('Viaje', 'activo', 2000, 100), goal('Coche', 'pausado', 5000, 500), goal('Hecho', 'completado', 300, 300), goal('Colchón', 'activo', 1000, 0)];
const contribs = [C('Viaje', 'aportacion', 400, '2026-11-01'), C('Viaje', 'retirada', 50, '2026-11-20'), C('Colchón', 'aportacion', 1200, '2026-10-01'), C('Coche', 'aportacion', 1000, '2026-11-01')];
const pay = (o) => ({ accountId: 'tr', paidOn: '2026-11-01', periodStart: '2026-10-01', periodEnd: '2026-10-31', gross: 10, withholding: 1.9, net: 8.1, origin: 'abonado_banco', ...o });
const paid = [pay({}), pay({ paidOn: '2026-12-01', gross: 12.08, withholding: 2.3, net: 9.78 }), pay({ paidOn: '2025-12-01', gross: 99, net: 80 }), pay({ paidOn: '2026-12-01', gross: 4.1, net: 3.32, origin: 'calculado' })];
test('ahorros: acumulado = Savings.total de todo (sin transferencias, pendientes, previstos ni calculados)', () => {
  const r = D.savingsSummary({ items, calcIds: calc, goals: [], contributions: [], paid: [], est: [], P: DP.resolve(null, { year: 2026, month: 11 }, TODAY), today: TODAY });
  assert.equal(r.accumulated, 1700.63); assert.equal(r.firstMonth, '2026-12');
});
test('ahorros: solo objetivos activos, con conseguido, restante y progreso; asignado aparte', () => {
  const r = D.savingsSummary({ items: [], goals, contributions: contribs, paid: [], est: [], P: DP.resolve(null, { year: 2026, month: 11 }, TODAY), today: TODAY });
  assert.deepEqual([...r.goals.map(g => g.name)], ['Viaje', 'Colchón']);
  const v = r.goals[0], c = r.goals[1];
  assert.deepEqual([v.achieved, v.remaining, v.percent, v.bar, v.reached], [450, 1550, 22.5, 22.5, false]);
  assert.deepEqual([c.achieved, c.remaining, c.excess, c.bar, c.reached], [1200, 0, 200, 100, true]);
  assert.equal(r.assigned, 1650, 'pausados y finalizados no cuentan'); assert.equal(r.paused, 1);
});
const DP = win.DashPeriod;
const fakeEst = (inp) => inp.start > inp.end ? { ok: false } : ({ ok: true, status: inp.conditions === 'parcial' ? 'parcial' : 'fiable', gross: Math.round((DP.span(inp.start, inp.end)) * 10) / 100, daysMissing: 0 });
const est = [{ account: { id: 'tr', name: 'TR', rates: [] }, data: { movements: [], conditions: [] } }, { account: { id: 'x', name: 'X' }, data: null }];
test('ahorros: intereses cobrados del periodo = los de la tarjeta de ingresos (banco + a mano, sin calculados); estimados aparte y hasta hoy', () => {
  // Como en la base de datos: el movimiento de un abono del banco lleva el neto (received_amount = net_amount)
  const its = M.build([
    L('ib', 'tr', '2026-12-01', 'ingreso', 9.78, { category_id: 'cInt' }),     // abono del banco (interest_payments: bruto 12,08, neto 9,78)
    L('im', 'tr', '2026-12-06', 'ingreso', 1, { category_id: 'cInt' }),        // registrado a mano, sin detalle de abono
    L('ic', 'pr', '2026-12-01', 'ingreso', 3.32, { category_id: 'cInt' }),     // calculado por la web: no cuenta
    L('ib2', 'tr', '2026-11-01', 'ingreso', 8.1, { category_id: 'cInt' }),
    L('n', 'pr', '2026-12-01', 'ingreso', 2000, { category_id: 'cNom' })], cats, accNames);
  const calcI = { ic: true }, dec = DP.resolve(null, { year: 2026, month: 11 }, TODAY);
  const r = D.savingsSummary({ items: its, calcIds: calcI, goals: [], contributions: [], paid, est, estimate: fakeEst, P: dec, today: TODAY });
  assert.deepEqual([r.interest.net, r.interest.bankNet, r.interest.manual, r.interest.gross, r.interest.count], [10.78, 9.78, 1, 12.08, 1]);
  assert.equal(r.interest.net, D.cards(S.between(its, dec.from, dec.to), [], TODAY, calcI).interest, 'misma cifra que la tarjeta de Ingresos');
  assert.equal(r.interest.estimated, 0.7, 'estimación del 1 al 7 de diciembre (7 días × 0,10 de prueba)');
  assert.deepEqual([...r.interest.estimatedMissing], ['X']);
  const y = D.savingsSummary({ items: its, calcIds: calcI, goals: [], contributions: [], paid, est, estimate: fakeEst, P: DP.resolve('anio:2026', { year: 2026, month: 11 }, TODAY), today: TODAY });
  assert.deepEqual([y.interest.net, y.interest.count, y.interest.until], [18.88, 2, TODAY]);
  const fut = D.savingsSummary({ items: its, calcIds: calcI, goals: [], contributions: [], paid, est, estimate: fakeEst, P: DP.resolve('anio:2027', { year: 2026, month: 11 }, TODAY), today: TODAY });
  assert.deepEqual([fut.interest.net, fut.interest.estimated, fut.interest.started], [0, null, false]);
});
test('ahorros: el acumulado y los objetivos no dependen del periodo', () => {
  const a = D.savingsSummary({ items, calcIds: calc, goals, contributions: contribs, paid, est: [], P: DP.resolve(null, { year: 2026, month: 0 }, TODAY), today: TODAY });
  const b = D.savingsSummary({ items, calcIds: calc, goals, contributions: contribs, paid, est: [], P: DP.resolve('anio:2025', { year: 2026, month: 11 }, TODAY), today: TODAY });
  assert.deepEqual([a.accumulated, a.assigned, a.goals.length], [b.accumulated, b.assigned, b.goals.length]);
});
test('últimos movimientos del periodo: dentro del periodo y hasta hoy, del más reciente al más antiguo', () => {
  const r = D.recentInPeriod(items, DP.resolve('rango:2026-12-01:2026-12-04', { year: 2026, month: 11 }, TODAY), 3);
  assert.deepEqual([...r.map(x => x.date)], ['2026-12-04', '2026-12-03', '2026-12-02']);
  assert.ok(D.recentInPeriod(items, DP.resolve(null, { year: 2026, month: 11 }, TODAY), 50).every(x => x.date <= TODAY), 'sin previstos');
});

/* ---------- Resumen de presupuestos ---------- */
const bcats = [...cats, { id: 'cOcio', name: 'Ocio' }, { id: 'cCasa', name: 'Casa' }, { id: 'cRopa', name: 'Ropa' }];
const bitems = M.build([
  L('a1', 'pr', '2026-12-02', 'gasto', -95, { category_id: 'cSup' }),      // Supermercado 95 de 100 → próximo (90 %)
  L('a2', 'pr', '2026-12-03', 'gasto', -130, { category_id: 'cOcio' }),    // Ocio 130 de 120 → excedido
  L('a3', 'pr', '2026-12-04', 'gasto', -20, { category_id: 'cCasa' }),     // Casa 20 de 500 → normal
  L('a4', 'pr', '2026-12-05', 'gasto', -50, { category_id: 'cRopa', status: 'pendiente' }),   // pendiente: no cuenta
  L('a5', 'pr', '2026-12-20', 'gasto', -400, { category_id: 'cCasa' }),    // futuro: no cuenta
  L('t1', 'pr', '2026-12-02', 'transferencia', -1000, { source: 'transfer' }), L('t1', 'tr', '2026-12-02', 'transferencia', 1000, { source: 'transfer' }),
  L('i1', 'tr', '2026-12-01', 'ingreso', 12.08, { category_id: 'cInt' })], bcats, accNames);
const B = (id, scope, category_id, amount, start = '2026-01-01', end = null) => ({ id, scope, category_id, amount, start_date: start, end_date: end, name: null });
const budgets = [B('bt', 'total', null, 1000), B('bs', 'categoria', 'cSup', 100), B('bo', 'categoria', 'cOcio', 120), B('bc', 'categoria', 'cCasa', 500), B('bold', 'categoria', 'cRopa', 50, '2026-01-01', '2026-06-30')];
test('presupuestos: solo gastos reales (sin transferencias, ingresos, pendientes ni futuros); estados', () => {
  const r = D.budgetsSummary({ budgets, items: bitems, settings: [], cats: bcats, k: '2026-12', today: TODAY });
  assert.equal(r.total.spent, 245); assert.equal(r.total.remaining, 755); assert.equal(r.total.state, 'normal');
  assert.deepEqual([...r.cats.map(c => [c.name, c.state, c.spent, c.pct])], [['Ocio', 'excedido', 130, 108.3], ['Supermercado', 'proximo', 95, 95], ['Casa', 'normal', 20, 4]]);
  assert.equal(r.cats[1].threshold, 90); assert.equal(r.cats[0].excess, 10); assert.equal(r.cats[0].remaining, -10);
  assert.deepEqual({ ...r.count }, { excedido: 1, proximo: 1, normal: 2, 'sin-limite': 0 });
  assert.deepEqual({ ...r.skipped }, { pendiente: 1, futuro: 1 });
});
test('presupuestos: respeta los avisos configurados (común, excepción de categoría y desactivados)', () => {
  const settings = [{ target: 'categorias', pct1: 96, pct2: 97, pct3: 98, on1: true, on2: true, on3: true, on_over: true },
                    { target: 'categoria', category_id: 'cCasa', pct1: 3, pct2: 60, pct3: 90, on1: true, on2: false, on3: false, on_over: false }];
  const r = D.budgetsSummary({ budgets, items: bitems, settings, cats: bcats, k: '2026-12', today: TODAY });
  const by = Object.fromEntries(r.cats.map(c => [c.name, c]));
  assert.equal(by.Supermercado.state, 'normal', 'con avisos desde el 96 %, el 95 % aún es normal');
  assert.deepEqual([by.Casa.state, by.Casa.threshold], ['proximo', 3]);
  const off = D.budgetsSummary({ budgets, items: bitems, settings: [{ target: 'categorias', pct1: 50, pct2: 75, pct3: 90, on1: false, on2: false, on3: false, on_over: false }], cats: bcats, k: '2026-12', today: TODAY });
  const o2 = Object.fromEntries(off.cats.map(c => [c.name, c]));
  assert.equal(o2.Supermercado.state, 'normal', 'sin avisos activos no hay «próximo»');
  assert.deepEqual([o2.Ocio.state, o2.Ocio.overAlertOff], ['excedido', true], 'superar el límite es un hecho: se muestra aunque el aviso esté desactivado');
});
test('presupuestos: sin presupuestos, o ninguno en el mes', () => {
  const none = D.budgetsSummary({ budgets: [], items: bitems, settings: [], cats: bcats, k: '2026-12', today: TODAY });
  assert.deepEqual([none.any, none.inMonth, none.total], [false, 0, null]);
  const past = D.budgetsSummary({ budgets: [budgets[4]], items: bitems, settings: [], cats: bcats, k: '2026-12', today: TODAY });
  assert.deepEqual([past.any, past.inMonth], [true, 0]);
});

test('presupuestos en un periodo de varios meses: límite acumulado de los meses en que se aplica', () => {
  const its = M.build([
    L('o1', 'pr', '2026-10-10', 'gasto', -100, { category_id: 'cSup' }), L('o2', 'pr', '2026-11-10', 'gasto', -150, { category_id: 'cSup' }),
    L('o3', 'pr', '2026-12-02', 'gasto', -95, { category_id: 'cSup' }), L('o4', 'pr', '2026-11-05', 'gasto', -30, { category_id: 'cOcio' }),
    L('tt', 'pr', '2026-11-12', 'transferencia', -999, { source: 'transfer' }), L('tt', 'tr', '2026-11-12', 'transferencia', 999, { source: 'transfer' })], bcats, accNames);
  const bs = [B('s1', 'categoria', 'cSup', 100, '2026-01-01', '2026-10-31'), B('s2', 'categoria', 'cSup', 200, '2026-11-01'),   // cambio de límite en noviembre
              B('t1', 'total', null, 1000, '2026-01-01', '2026-10-31'), B('t2', 'total', null, 800, '2026-11-01'),
              B('oc', 'categoria', 'cOcio', 50, '2026-11-01', '2026-11-30')];
  const r = D.budgetsSummary({ budgets: bs, items: its, settings: [], cats: bcats, months: ['2026-10', '2026-11', '2026-12'], today: TODAY });
  const sup = r.cats.find(c => c.name === 'Supermercado'), ocio = r.cats.find(c => c.name === 'Ocio');
  assert.deepEqual([sup.limit, sup.spent, sup.months, sup.monthly, sup.state], [500, 345, 3, null, 'proximo'], '100 + 200 + 200; 100 + 150 + 95 (69 %: aviso del 50 %)');
  assert.deepEqual([ocio.limit, ocio.spent, ocio.months, ocio.monthly], [50, 30, 1, 50], 'solo se aplica en noviembre');
  assert.deepEqual([r.total.limit, r.total.spent, r.total.months], [2600, 375, 3], '1000 + 800 + 800; sin la transferencia');
  assert.equal(r.cats.length, 2, 'una fila por categoría');
});

test('movimientos con fecha futura por cuenta (los pendientes no cuentan; una transferencia, en las dos cuentas)', () => {
  const its = M.build([L('f1', 'pr', '2026-12-20', 'gasto', -300), L('f2', 'pr', '2026-12-21', 'gasto', -50, { status: 'pendiente' }),
    L('f3', 'tr', '2026-12-24', 'ingreso', 10), L('ft', 'pr', '2026-12-28', 'transferencia', -100, { source: 'transfer' }), L('ft', 'tr', '2026-12-28', 'transferencia', 100, { source: 'transfer' }),
    L('h', 'pr', '2026-12-07', 'gasto', -5)], cats, accNames);
  assert.deepEqual({ ...D.futureByAccount(its, TODAY) }, { pr: -400, tr: 110 });
});
