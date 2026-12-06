/* Auditoría de F6 (intereses): pruebas de integración entre módulos con datos TEMPORALES generados aquí. Sin dependencias:
     node --test tests/f6-auditoria.test.mjs
   Los tipos, saldos y condiciones son datos de prueba (aleatorios con semilla fija), no condiciones reales de ningún banco.
   La estimación se contrasta con un ORÁCULO independiente: un cálculo día a día escrito aquí desde cero, sin tramos. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const src = f => readFileSync(join(root, f), 'utf8');
function boot(files) {
  const win = {}; win.window = win; vm.createContext(win);
  for (const f of files) vm.runInContext(src(f), win, { filename: f });
  return win;
}
const W = boot(['accounts.js', 'interests.js', 'interest-estimate.js', 'interest-history.js', 'interest-auto.js', 'remuneration-summary.js', 'movements.js']);
const { InterestEstimate: E, InterestHistory: H, InterestAuto: AU, RemunerationSummary: R, Interests: I, Movements: M } = W;
const ficha = (() => { const c = { module: { exports: {} } }; c.window = undefined; vm.createContext(c); vm.runInContext(src('ficha.js'), c); return c.module.exports; })();
const plain = o => JSON.parse(JSON.stringify(o));

/* ---------- Utilidades ---------- */
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const DAY = 86400000;
const iso = t => new Date(t).toISOString().slice(0, 10);
const t0 = s => Date.parse(s + 'T00:00:00Z');
function days(from, to) { const out = []; for (let t = t0(from); t <= t0(to); t += DAY) out.push(iso(t)); return out; }
function pick(list, day) { let r = null; for (const x of [...list].sort((a, b) => a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : a.createdAt < b.createdAt ? -1 : 1)) if (x.validFrom <= day) r = x; return r; }

/* Oráculo: interés bruto de cada mes calculado DÍA A DÍA con las reglas documentadas del motor (saldo al cierre del día, real/365,
   tope/mínimo de la condición vigente, nada antes del inicio de remuneración ni antes del saldo inicial). Solo TIN. */
function oracle(sc, from, to) {
  const months = {};
  for (const d of days(from, to)) {
    const k = d.slice(0, 7); months[k] = months[k] || 0;
    if (sc.interestStart && d < sc.interestStart) continue;
    if (sc.openingDate && d < sc.openingDate) continue;
    const bal = sc.openingBalance + sc.movements.filter(m => !m.pending && m.date <= d).reduce((a, m) => a + m.amount, 0);
    const c = pick(sc.conditions, d), r = pick(sc.rates, d);
    let rem;
    if (!c) rem = Math.max(bal, 0);
    else if (bal <= 0) rem = 0;
    else if (c.minBalance != null && bal < c.minBalance) rem = 0;
    else if (c.maxBalance != null && bal > c.maxBalance) rem = c.maxBalance;
    else rem = bal;
    if (!r || rem === 0) continue;
    months[k] += rem * r.tin / 100 / 365;
  }
  return Object.fromEntries(Object.entries(months).map(([k, v]) => [k, Math.round(v * 100) / 100]));
}
function scenario(seed) {
  const r = rng(seed), rnd = (a, b) => a + r() * (b - a), day = () => iso(t0('2026-01-01') + Math.floor(r() * 365) * DAY);
  const sc = { openingBalance: Math.round(rnd(0, 20000) * 100) / 100, openingDate: '2026-01-01', interestStart: r() < 0.5 ? '2026-01-01' : day(), movements: [], rates: [], conditions: [] };
  for (let i = 0, n = Math.floor(rnd(0, 15)); i < n; i++) sc.movements.push({ date: day(), amount: Math.round(rnd(-3000, 5000) * 100) / 100, pending: r() < 0.1 });
  sc.rates.push({ tin: Math.round(rnd(0.5, 4) * 100) / 100, tae: null, validFrom: '2026-01-01', createdAt: 'a' });
  for (let i = 0, n = Math.floor(rnd(0, 4)); i < n; i++) sc.rates.push({ tin: Math.round(rnd(0.5, 4) * 100) / 100, tae: null, validFrom: day(), createdAt: 'b' + i });
  if (r() < 0.7) sc.conditions.push({ validFrom: '2026-01-01', maxBalance: r() < 0.6 ? Math.round(rnd(3000, 15000)) : null, minBalance: r() < 0.3 ? Math.round(rnd(100, 2000)) : null, createdAt: 'a' });
  for (let i = 0, n = Math.floor(rnd(0, 3)); i < n; i++) sc.conditions.push({ validFrom: day(), maxBalance: r() < 0.6 ? Math.round(rnd(3000, 15000)) : null, minBalance: null, createdAt: 'c' + i });
  return sc;
}

/* ---------- 2) Estimación ---------- */
test('estimación = oráculo día a día en 300 escenarios (cambios de saldo, de TIN, de tope/mínimo, inicio de remuneración)', () => {
  let months = 0, diff = [];
  for (let seed = 1; seed <= 300; seed++) {
    const sc = scenario(seed);
    const r = E.estimate({ start: '2026-01-01', end: '2026-12-31', today: '2027-01-15', withholdingPct: 19, ...sc });
    assert.ok(r.ok, 'seed ' + seed);
    const o = oracle(sc, '2026-01-01', '2026-12-31');
    for (const m of r.byMonth) { months++; if (Math.abs(m.gross - o[m.month]) > 1e-9) diff.push({ seed, month: m.month, motor: m.gross, oraculo: o[m.month] }); }
  }
  assert.equal(months, 3600);
  assert.deepEqual(diff, [], 'meses distintos: ' + JSON.stringify(diff.slice(0, 5)));
});

test('cambio de TIN a mitad de mes: cada parte del mes con su tipo (10.000 €, 2 % hasta el 15, 3 % desde el 16 de junio)', () => {
  const r = E.estimate({ start: '2026-06-01', end: '2026-06-30', openingBalance: 10000, openingDate: '2026-01-01', interestStart: '2026-01-01', movements: [],
    rates: [{ tin: 2, validFrom: '2026-01-01', createdAt: 'a' }, { tin: 3, validFrom: '2026-06-16', createdAt: 'b' }], conditions: [{ validFrom: '2026-01-01', maxBalance: null, minBalance: null }], today: '2026-07-10' });
  // 10000×2%×15/365 = 8,2192 ; 10000×3%×15/365 = 12,3288 → 20,5479 → 20,55
  assert.equal(r.gross, 20.55); assert.equal(r.segments.length, 2);
});

test('TAE: el resultado no depende de cómo se parta el periodo en tramos', () => {
  const base = { start: '2026-06-01', end: '2026-06-30', openingBalance: 100000, openingDate: '2026-01-01', interestStart: '2026-01-01', movements: [],
    rates: [{ tin: null, tae: 3, validFrom: '2026-01-01', createdAt: 'a' }], today: '2026-07-10' };
  const one = E.estimate({ ...base, conditions: [{ validFrom: '2026-01-01', maxBalance: null, minBalance: null, createdAt: 'a' }] });
  // Misma condición repetida el 16/06: no cambia nada económico, pero parte el mes en dos tramos
  const two = E.estimate({ ...base, conditions: [{ validFrom: '2026-01-01', maxBalance: null, minBalance: null, createdAt: 'a' }, { validFrom: '2026-06-16', maxBalance: null, minBalance: null, createdAt: 'b' }] });
  assert.equal(two.segments.length, 2);
  assert.equal(one.gross, two.gross, 'un tramo ' + one.gross + ' vs dos tramos ' + two.gross);
  // Tasa diaria equivalente de una TAE del 3 %: (1,03)^(1/365) − 1; 30 días sobre 100.000 € = 242,99 €
  assert.equal(one.gross, Math.round(100000 * 30 * (Math.pow(1.03, 1 / 365) - 1) * 100) / 100);
});

test('tope y mínimo: por encima del tope solo se remunera el tope; por debajo del mínimo, nada', () => {
  const b = { start: '2026-06-01', end: '2026-06-30', openingDate: '2026-01-01', interestStart: '2026-01-01', movements: [], rates: [{ tin: 2, validFrom: '2026-01-01' }], today: '2026-07-10' };
  const cap = E.estimate({ ...b, openingBalance: 80000, conditions: [{ validFrom: '2026-01-01', maxBalance: 50000, minBalance: null }] });
  assert.equal(cap.gross, Math.round(50000 * 0.02 * 30 / 365 * 100) / 100);   // 82,19
  const low = E.estimate({ ...b, openingBalance: 500, conditions: [{ validFrom: '2026-01-01', maxBalance: null, minBalance: 1000 }] });
  assert.equal(low.gross, 0);
});

test('las estimaciones nunca escriben: ningún módulo de estimación o resumen inserta movimientos, abonos ni llama a funciones', () => {
  for (const f of ['interest-estimate.js', 'estimacion-ui.js', 'remuneration-summary.js', 'remuneracion-ui.js', 'interest-history.js', 'historial-intereses-ui.js']) {
    const s = src(f);
    assert.ok(!/\.rpc\(|\.update\(|\.delete\(|\.upsert\(/.test(s), f + ' llama a rpc/update/delete');
    const inserts = s.match(/\.insert\(/g) || [];
    if (f === 'interest-estimate.js') assert.ok(inserts.length === 1 && /from\(COND_TABLE\)\.insert/.test(s), 'solo guarda condiciones');
    else assert.equal(inserts.length, 0, f + ' inserta');
    assert.ok(!/from\('movements'\)|from\("movements"\)/.test(s), f + ' toca movements');
  }
  const r = E.estimate({ start: '2026-06-01', end: '2026-06-30', openingBalance: 1000, openingDate: '2026-01-01', interestStart: '2026-01-01', movements: [], rates: [{ tin: 2, validFrom: '2026-01-01' }], today: '2026-07-01' });
  assert.equal(r.estimated, true);
});

/* ---------- 1) y 4) Registro y tratamiento contable (lado web) ---------- */
test('registro: la llamada lleva la cuenta elegida, el periodo y bruto/retención/neto por separado; el ingreso es el NETO', () => {
  const v = I.validate({ accountId: 'tr', received: '8,10', paidOn: '2026-02-01', periodStart: '2026-01-01', periodEnd: '2026-01-31', gross: '10,00', withholding: '1,90', net: '8,10' }, ['rv', 'tr']);
  assert.ok(v.ok, JSON.stringify(v.errors));
  const p = I.buildParams(v.values, 'Trade Republic');
  assert.deepEqual(plain([p.p_account_id, p.p_period_start, p.p_period_end, p.p_paid_on, p.p_gross, p.p_withholding, p.p_net, p.p_received]), ['tr', '2026-01-01', '2026-01-31', '2026-02-01', 10, 1.9, 8.1, 8.1]);
  assert.equal(p.p_origin, undefined, 'sin origen: la base de datos usa abonado_banco');
  const bad = I.validate({ accountId: 'tr', received: '10,00', paidOn: '2026-02-01', periodStart: '2026-01-01', periodEnd: '2026-01-31', gross: '10,00', withholding: '1,90', net: '8,10' }, ['tr']);
  assert.ok(bad.errors.received, 'no deja abonar el bruto como recibido');
  assert.ok(I.validate({ accountId: 'principal', received: '1', paidOn: '2026-02-01', periodStart: '2026-01-01', periodEnd: '2026-01-31', gross: '1', withholding: '0', net: '1' }, ['tr']).errors.accountId);
});

test('los abonos aparecen como INGRESOS en el historial general y como intereses en la ficha', () => {
  const row = { kind: 'ingreso', signed_amount: 8.1, status: 'confirmado', source: 'movement' };
  assert.deepEqual(plain(M.classify(row, 'Intereses bancarios')), { type: 'ingreso', direction: null, interest: true, pending: false });
  assert.equal(ficha.classify(row, 'Intereses bancarios'), 'interest');
  const t = M.totals([{ type: 'ingreso', amount: 8.1, interest: true, pending: false }, { type: 'gasto', amount: 3, pending: false }]);
  assert.equal(t.income, 8.1, 'cuenta en ingresos del historial general');
});

/* ---------- 3) Histórico ---------- */
function payments(seed, n) {
  const r = rng(seed), out = [];
  for (let i = 0; i < n; i++) {
    const g = Math.round((0.01 + r() * 60) * 100) / 100, w = Math.round(g * 0.19 * 100) / 100, d = iso(t0('2024-01-01') + Math.floor(r() * 1050) * DAY);
    out.push({ id: 'p' + i, account_id: r() < 0.5 ? 'rv' : 'tr', movement_id: 'm' + i, paid_on: d, period_start: d, period_end: d, received_amount: +(g - w).toFixed(2),
      gross_amount: g, withholding_amount: w, net_amount: +(g - w).toFixed(2), origin: r() < 0.15 ? 'calculado' : 'abonado_banco', created_at: d + 'T00:00:00Z' });
  }
  return out;
}
test('histórico: meses = años = acumulado = suma directa (500 abonos); los calculados no cuentan; cuadra con la vista de Postgres', () => {
  const raw = payments(7, 500), rows = raw.map(H.fromRow).filter(Boolean);
  assert.ok(rows.length < 500 && rows.every(x => x.origin === 'abonado_banco'));
  assert.ok(H.selfCheck(rows).ok);
  // Vista interest_monthly_totals reproducida con la misma regla que el SQL (agrupa por cuenta y mes de paid_on, solo abonado_banco)
  const view = {};
  raw.filter(x => x.origin === 'abonado_banco').forEach(x => { const k = x.account_id + x.paid_on.slice(0, 7); const v = view[k] = view[k] || { account_id: x.account_id, month: x.paid_on.slice(0, 7) + '-01', payments: 0, gross: 0, withholding: 0, net: 0 };
    v.payments++; v.gross = +(v.gross + x.gross_amount).toFixed(2); v.withholding = +(v.withholding + x.withholding_amount).toFixed(2); v.net = +(v.net + x.net_amount).toFixed(2); });
  assert.ok(H.crossCheck(rows, Object.values(view)).ok);
  assert.ok(R.crossCheck(rows, Object.values(view)).ok, 'el resumen también cuadra');
  const total = H.sum(rows);
  assert.equal(H.byYear(rows).reduce((a, y) => a + Math.round(y.net * 100), 0), Math.round(total.net * 100));
  assert.deepEqual(plain(R.received(rows, []).total), plain(total), 'el resumen da los mismos totales que el histórico');
});

test('comparación entre cuentas: las dos cuentas se miden en el MISMO periodo y el mismo eje de meses', () => {
  const rows = [
    { accountId: 'rv', origin: 'abonado_banco', paidOn: '2026-03-31', periodStart: '2026-03-01', periodEnd: '2026-03-31', gross: 5, withholding: 0.95, net: 4.05 },
    { accountId: 'rv', origin: 'abonado_banco', paidOn: '2026-04-30', periodStart: '2026-04-01', periodEnd: '2026-04-30', gross: 6, withholding: 1.14, net: 4.86 },
    { accountId: 'tr', origin: 'abonado_banco', paidOn: '2026-04-01', periodStart: '2026-03-01', periodEnd: '2026-03-31', gross: 9, withholding: 1.71, net: 7.29 },
    { accountId: 'tr', origin: 'abonado_banco', paidOn: '2026-05-01', periodStart: '2026-04-01', periodEnd: '2026-04-30', gross: 8, withholding: 1.52, net: 6.48 }];
  const accounts = [{ id: 'rv', name: 'Revolut', kind: 'remunerada' }, { id: 'tr', name: 'Trade Republic', kind: 'remunerada' }];
  const range = H.periodRange({ scope: 'mes', year: 2026, month: 3 });   // abril 2026
  const cmp = H.compare(H.byAccount(H.filter(rows, range), accounts), 'gross');
  assert.deepEqual(plain(cmp.rows.map(r => [r.id, r.value])), [['tr', 9], ['rv', 6]]);   // los dos con lo abonado en abril
  const months = H.monthWindow(range, 'anio', rows, '2026-12-06');
  const s = H.seriesByAccount(H.byAccount(rows, accounts), months, 'gross', false);
  assert.equal(s[0].points.length, s[1].points.length);
  assert.deepEqual(plain(s.map(x => x.points.map(p => p.key))), plain([months, months]));
});

/* ---------- 5) Resumen ---------- */
test('resumen: cada abono se compara con la estimación de SU periodo; las estimaciones no suman a cobrados', () => {
  const acc = { id: 'tr', name: 'Trade Republic', kind: 'remunerada', openingBalance: 10000, openingDate: '2026-01-01', interestStart: '2026-01-01', rates: [{ tin: 2, validFrom: '2026-01-01', createdAt: 'a' }] };
  const data = { movements: [], conditions: [{ validFrom: '2026-01-01', maxBalance: null, minBalance: null }] };
  const rows = [{ accountId: 'tr', origin: 'abonado_banco', paidOn: '2026-04-01', periodStart: '2026-03-10', periodEnd: '2026-03-31', gross: 12, withholding: 2.28, net: 9.72 },
    { accountId: 'tr', origin: 'calculado', paidOn: '2026-05-01', periodStart: '2026-04-01', periodEnd: '2026-04-30', gross: 16.44, withholding: 3.12, net: 13.32 }];
  const pairs = R.pair(acc, data, rows, '2026-12-06', E.estimate);
  assert.equal(pairs.length, 1, 'el calculado no se compara');
  assert.deepEqual(plain(pairs[0].estimate.period), { start: '2026-03-10', end: '2026-03-31', days: 22 });
  assert.equal(pairs[0].estimate.gross, Math.round(10000 * 0.02 * 22 / 365 * 100) / 100);   // 12,05
  assert.equal(R.received(rows, []).total.count, 1);
  assert.equal(R.pendingCalculated(rows).count, 1);
});

/* ---------- 6) Histórico de TIN/TAE ---------- */
test('tipos: corrección a la misma fecha gana la más reciente en motor, cuentas y resumen; un tipo programado no se aplica antes', () => {
  const rates = [{ id: '1', tin: 2, tae: null, validFrom: '2026-01-01', createdAt: '2026-01-01' }, { id: '2', tin: 2.5, tae: null, validFrom: '2026-01-01', createdAt: '2026-02-01' },
    { id: '3', tin: 1, tae: null, validFrom: '2027-01-01', createdAt: '2026-03-01' }];
  const st = W.Accounts.rateStates(rates, '2026-12-06');
  assert.equal(st.current.id, '2');
  assert.deepEqual(plain(st.rows.map(r => [r.id, r.state])), [['3', 'programado'], ['2', 'vigente'], ['1', 'corregido']]);
  const acc = { id: 'a', name: 'X', rates: st.rows, interestStart: '2026-01-01' };
  assert.equal(R.configured(acc, [], '2026-12-06').tin, 2.5);
  const r = E.estimate({ start: '2026-12-01', end: '2026-12-31', openingBalance: 1000, openingDate: '2026-01-01', interestStart: '2026-01-01', movements: [], rates: st.rows, conditions: [{ validFrom: '2026-01-01' }], today: '2027-01-15' });
  assert.equal(r.gross, Math.round(1000 * 0.025 * 31 / 365 * 100) / 100);
});

/* ---------- Generación automática: sin duplicados ---------- */
test('auto: genera cada mes cerrado UNA vez, en su cuenta y con su periodo; no duplica si ya hay abono, si se eliminó o al repetir', () => {
  const account = { id: 'tr', name: 'Trade Republic', kind: 'remunerada', isArchived: false, interestStart: '2026-01-01', interestPayout: 'mensual', openingBalance: 10000, openingDate: '2026-01-01',
    rates: [{ tin: 2, validFrom: '2026-01-01', createdAt: 'a' }] };
  const base = { account, today: '2026-12-06', movements: [], conditions: [{ validFrom: '2026-01-01', maxBalance: null, minBalance: null }], estimate: E.estimate };
  const p1 = AU.plan({ ...base, payments: [], skips: [] });
  assert.deepEqual(plain(p1.create.map(c => [c.accountId, c.periodStart, c.periodEnd, c.paidOn, c.origin])), [
    ['tr', '2026-09-01', '2026-09-30', '2026-10-01', 'calculado'], ['tr', '2026-10-01', '2026-10-31', '2026-11-01', 'calculado'], ['tr', '2026-11-01', '2026-11-30', '2026-12-01', 'calculado']]);
  const oct = p1.create[1];   // 10000 × 2 % × 31/365 = 16,99 bruto; retención 19 % = 3,23; neto 13,76
  assert.deepEqual([oct.gross, oct.withholding, oct.net, oct.received], [16.99, 3.23, 13.76, 13.76]);
  const again = AU.plan({ ...base, payments: p1.create, skips: [] });
  assert.equal(again.create.length, 0, 'repetir no duplica');
  const real = AU.plan({ ...base, payments: [{ periodStart: '2026-10-05', periodEnd: '2026-10-20', origin: 'abonado_banco' }], skips: ['2026-11-01'] });
  assert.deepEqual(plain(real.create.map(c => c.periodStart)), ['2026-09-01'], 'octubre tiene abono real y noviembre se eliminó a mano');
  const daily = AU.plan({ ...base, account: { ...account, id: 'rv', interestPayout: 'diaria' }, payments: [], skips: [] });
  assert.equal(daily.create.length, 0, 'abono diario (Revolut): no se generan meses');
});
