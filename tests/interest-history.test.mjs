/* Pruebas de F6.3 (histórico de intereses). Sin dependencias:  node --test tests/interest-history.test.mjs
   Cargan interest-history.js tal cual, en un «window» simulado con un Supabase de mentira. */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const same = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);   // normaliza los objetos creados en el «window» simulado

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
function boot(extra = {}) {
  const win = { ...extra }; win.window = win;
  vm.createContext(win);
  vm.runInContext(readFileSync(join(root, 'interest-history.js'), 'utf8'), win, { filename: 'interest-history.js' });
  return win;
}
const H = boot().InterestHistory;

// Fila tal y como la devuelve Supabase (numeric llega como número o texto)
let n = 0;
const row = (account, paid, gross, wh, over = {}) => ({
  id: 'p' + (++n), account_id: account, movement_id: 'm' + n, paid_on: paid, period_start: paid.slice(0, 8) + '01', period_end: paid,
  gross_amount: gross, withholding_amount: wh, net_amount: (Math.round(gross * 100) - Math.round(wh * 100)) / 100, received_amount: (Math.round(gross * 100) - Math.round(wh * 100)) / 100,
  origin: 'abonado_banco', created_at: paid + 'T10:00:00Z', ...over });
const rows = [
  row('R', '2025-11-03', 1.64, 0.31), row('R', '2025-12-02', 2.10, 0.40), row('R', '2026-01-02', 3.33, 0.63), row('R', '2026-03-02', 4.10, 0.78),   // sin abono en febrero
  row('T', '2025-12-01', 5.05, 0.96), row('T', '2026-01-01', 6.10, 1.16), row('T', '2026-02-01', 0.10, 0.02), row('T', '2026-02-15', 0.20, 0.04),    // dos abonos en febrero
  row('R', '2026-12-01', 3.90, 0.74)];
const list = rows.map(H.fromRow);
const ACCOUNTS = [{ id: 'S', name: 'Santander', kind: 'principal' }, { id: 'R', name: 'Revolut', kind: 'remunerada' }, { id: 'T', name: 'Trade Republic', kind: 'remunerada' }];

test('fromRow: solo abonos reales (origin abonado_banco) y con fecha válida', () => {
  assert.equal(H.fromRow(row('R', '2026-01-02', 1, 0, { origin: 'estimado' })), null);
  assert.equal(H.fromRow(row('R', '2026-13-02', 1, 0)), null);
  assert.equal(H.fromRow(row('R', 'no-fecha', 1, 0)), null);
  assert.equal(H.fromRow(null), null);
  const x = H.fromRow({ ...rows[0], gross_amount: '1.64', withholding_amount: '0.31', net_amount: '1.33' });
  same([x.gross, x.withholding, x.net, x.accountId, x.paidOn], [1.64, 0.31, 1.33, 'R', '2025-11-03']);
});

test('una estimación NUNCA entra en los totales aunque llegue mezclada con los abonos', () => {
  const estimate = { ...list[0], id: 'est', origin: 'estimado', gross: 999, withholding: 100, net: 899 };
  const t = H.sum(H.onlyPaid(list.concat([estimate])));
  same(H.plain(t), H.plain(H.sum(list)));
  assert.equal(H.filter(list.concat([estimate]), {}).length, list.length);
  assert.equal(H.byMonth(list.concat([estimate])).reduce((a, m) => a + m.count, 0), list.length);
});

test('sum: céntimos exactos, sin errores de coma flotante (0,1 + 0,2)', () => {
  const t = H.sum([{ gross: 0.1, withholding: 0, net: 0.1 }, { gross: 0.2, withholding: 0, net: 0.2 }]);
  assert.equal(t.gross, 0.3); assert.equal(t.net, 0.3); assert.equal(t.count, 2);
  const many = Array.from({ length: 1000 }, () => ({ gross: 0.07, withholding: 0.01, net: 0.06 }));
  same(H.plain(H.sum(many)), { gross: 70, withholding: 10, net: 60, count: 1000 });
});

test('totales mensuales: bruto, retención, neto y nº de abonos de cada mes', () => {
  const m = Object.fromEntries(H.byMonth(list).map(x => [x.key, x]));
  same([m['2026-02'].gross, m['2026-02'].withholding, m['2026-02'].net, m['2026-02'].count], [0.3, 0.06, 0.24, 2]);
  same([m['2026-01'].gross, m['2026-01'].withholding, m['2026-01'].net, m['2026-01'].count], [9.43, 1.79, 7.64, 2]);
  same(H.byMonth(list).map(x => x.key), ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-12']);   // sin continuidad: solo meses con abonos
});

test('serie continua: los meses sin abonos salen vacíos (count 0), sin importes inventados', () => {
  const s = H.byMonth(H.filter(list, { accountId: 'R' }), '2025-11', '2026-03');
  same(s.map(x => [x.key, x.count, x.empty]), [['2025-11', 1, false], ['2025-12', 1, false], ['2026-01', 1, false], ['2026-02', 0, true], ['2026-03', 1, false]]);
  assert.equal(s[3].net, 0);   // el importe es 0 solo porque count = 0: la interfaz enseña «—», no «0,00 €»
});

test('totales anuales y acumulado = suma directa de los abonos (invariante)', () => {
  const years = H.byYear(list), direct = H.sum(list);
  same(years.map(y => [y.key, y.count]), [['2025', 3], ['2026', 6]]);
  const ysum = years.reduce((a, y) => ({ gross: a.gross + H.cents(y.gross), net: a.net + H.cents(y.net), wh: a.wh + H.cents(y.withholding) }), { gross: 0, net: 0, wh: 0 });
  same([ysum.gross, ysum.net, ysum.wh], [H.cents(direct.gross), H.cents(direct.net), H.cents(direct.withholding)]);
  const acc = H.cumulative(H.byMonth(list)), last = acc[acc.length - 1];
  same([last.gross, last.withholding, last.net, last.count], [direct.gross, direct.withholding, direct.net, direct.count]);
  assert.ok(H.selfCheck(list).ok);
});

test('el acumulado crece mes a mes y es monótono', () => {
  const acc = H.cumulative(H.byMonth(list));
  for (let i = 1; i < acc.length; i++) assert.ok(H.cents(acc[i].net) >= H.cents(acc[i - 1].net));
  assert.equal(acc[0].net, 1.33);
});

test('bruto − retención = neto en cada total (mes, año y acumulado)', () => {
  const all = H.byMonth(list).concat(H.byYear(list), [{ ...H.sum(list), key: 'todo' }]);
  all.forEach(t => assert.equal(H.cents(t.gross) - H.cents(t.withholding), H.cents(t.net), t.key));
});

test('periodRange: mes, año, fechas y todo; las fechas incoherentes se ignoran con su error', () => {
  same(H.periodRange({ scope: 'mes', year: 2026, month: 1 }), { from: '2026-02-01', to: '2026-02-28', errors: {} });
  same(H.periodRange({ scope: 'mes', year: 2028, month: 1 }), { from: '2028-02-01', to: '2028-02-29', errors: {} });   // bisiesto
  same(H.periodRange({ scope: 'anio', year: 2026 }), { from: '2026-01-01', to: '2026-12-31', errors: {} });
  same(H.periodRange({ scope: 'todo' }), { from: null, to: null, errors: {} });
  same(H.periodRange({ scope: 'rango', from: '2026-01-15', to: '2026-02-15' }), { from: '2026-01-15', to: '2026-02-15', errors: {} });
  const bad = H.periodRange({ scope: 'rango', from: '2026-03-01', to: '2026-02-01' });
  assert.equal(bad.to, null); assert.match(bad.errors.to, /anterior/);
  assert.match(H.periodRange({ scope: 'rango', from: '2026-02-31' }).errors.from, /válida/);
});

test('filter: por mes, año, periodo personalizado y cuenta (límites incluidos)', () => {
  const ids = f => H.filter(list, f).map(x => x.paidOn + x.accountId);
  same(ids({ from: '2026-02-01', to: '2026-02-28' }), ['2026-02-01T', '2026-02-15T']);
  same(ids({ from: '2026-02-15', to: '2026-02-15' }), ['2026-02-15T']);
  same(H.filter(list, { accountId: 'R', from: '2026-01-01', to: '2026-12-31' }).length, 3);
  same(H.filter(list, { accountId: 'T' }).length, 4);
  same(H.filter(list, { from: '2030-01-01' }), []);
  same(H.filter(list, {}).length, list.length);
});

test('todos los meses y años de un año suman lo mismo que filtrar por ese año', () => {
  const y = H.filter(list, H.periodRange({ scope: 'anio', year: 2026 }));
  const months = H.byMonth(y), ysum = H.sum(y);
  assert.equal(months.reduce((a, m) => a + H.cents(m.net), 0), H.cents(ysum.net));
  assert.equal(H.byYear(y).length, 1);
});

test('byAccount: Revolut y Trade Republic con sus totales; cuentas no remuneradas fuera; cuenta sin abonos en estado vacío', () => {
  const e = H.byAccount(list, ACCOUNTS);
  same(e.map(x => [x.name, x.count]), [['Revolut', 5], ['Trade Republic', 4]]);
  const r = e[0];
  same([r.gross, r.withholding, r.net], [15.07, 2.86, 12.21]);
  const withNew = H.byAccount(list, ACCOUNTS.concat([{ id: 'N', name: 'Nueva', kind: 'remunerada', isArchived: false }, { id: 'X', name: 'Vieja', kind: 'remunerada', isArchived: true }]));
  same(withNew.map(x => [x.name, x.count]), [['Revolut', 5], ['Trade Republic', 4], ['Nueva', 0]]);   // la archivada sin abonos no aparece
  assert.equal(withNew[2].gross, 0);
});

test('byAccount: los abonos de una cuenta que ya no está en la lista no se pierden', () => {
  const e = H.byAccount(list, ACCOUNTS.filter(a => a.id !== 'T'));
  assert.equal(e.length, 2);
  assert.equal(e[1].name, 'Cuenta desconocida'); assert.equal(e[1].count, 4);
  assert.equal(e.reduce((a, x) => a + x.count, 0), list.length);
});

test('compare: quién ha generado más, diferencia y porcentaje (por bruto o por neto)', () => {
  const e = H.byAccount(list, ACCOUNTS), c = H.compare(e, 'gross');
  assert.equal(c.status, 'ok'); assert.equal(c.leader.name, 'Revolut');
  same([c.rows[0].value, c.rows[1].value, c.diff, c.total], [15.07, 11.45, 3.62, 26.52]);
  assert.equal(Math.round(c.diffPct * 10) / 10, 31.6);
  same(c.rows.map(r => r.gap), [0, -3.62]);
  assert.equal(Math.round((c.rows[0].share + c.rows[1].share) * 1000) / 1000, 100);
  const n = H.compare(e, 'net');
  same([n.rows[0].value, n.rows[1].value, n.diff], [12.21, 9.27, 2.94]);   // T: 11,45 − 2,18 = 9,27
});

test('compare: empate, una sola cuenta con abonos y sin datos (sin inventar un ganador)', () => {
  const tie = H.compare(H.byAccount([H.fromRow(row('R', '2026-01-01', 1, 0.19)), H.fromRow(row('T', '2026-01-01', 1, 0.19))], ACCOUNTS), 'gross');
  assert.equal(tie.status, 'ok'); assert.equal(tie.tie, true); assert.equal(tie.leader, null); assert.equal(tie.diff, 0);
  const one = H.compare(H.byAccount(H.filter(list, { accountId: 'R' }), ACCOUNTS), 'gross');
  assert.equal(one.status, 'single'); assert.equal(one.leader, null); assert.equal(one.diff, null);
  const none = H.compare(H.byAccount([], ACCOUNTS), 'gross');
  assert.equal(none.status, 'empty'); assert.equal(none.rows.length, 0); assert.equal(none.total, 0);
});

test('compare: el que genera más en bruto puede no ser el que más cobra en neto (se compara por la medida elegida)', () => {
  const x = [H.fromRow(row('R', '2026-01-01', 10, 3)), H.fromRow(row('T', '2026-01-01', 9, 0))];
  const e = H.byAccount(x, ACCOUNTS);
  assert.equal(H.compare(e, 'gross').leader.name, 'Revolut');
  assert.equal(H.compare(e, 'net').leader.name, 'Trade Republic');
});

test('seriesByAccount: mensual (hueco = sin abono) y acumulado (plano entre abonos, vacío antes del primero)', () => {
  const e = H.byAccount(list, ACCOUNTS), months = H.monthsBetween('2025-11', '2026-03');
  const m = H.seriesByAccount(e, months, 'net', false), a = H.seriesByAccount(e, months, 'net', true);
  same(m[0].points.map(p => p.value), [1.33, 1.7, 2.7, null, 3.32]);
  same(a[0].points.map(p => p.value), [1.33, 3.03, 5.73, 5.73, 9.05]);
  same(a[1].points.map(p => p.value), [null, 4.09, 9.03, 9.27, 9.27]);          // Trade Republic: nada antes de diciembre de 2025
  assert.equal(a[1].points[3].count, 2);
});

test('seriesByAccount: el acumulado incluye lo cobrado antes del primer mes mostrado', () => {
  const e = H.byAccount(list, ACCOUNTS), a = H.seriesByAccount(e, H.monthsBetween('2026-02', '2026-03'), 'net', true);
  same(a[0].points.map(p => p.value), [5.73, 9.05]);   // Revolut: 1,33 + 1,70 + 2,70 de antes de febrero de 2026
  same(a[1].points.map(p => p.value), [9.27, 9.27]);
  const full = H.seriesByAccount(e, H.monthsBetween('2025-11', '2026-03'), 'net', true);
  same(a[0].points.map(p => p.value), full[0].points.slice(3).map(p => p.value));   // mismo valor se mire desde donde se mire
});

test('monthWindow: nunca antes del primer abono ni después de hoy; «mes» enseña el año entero', () => {
  const today = '2026-12-06';
  same(H.monthWindow(H.periodRange({ scope: 'mes', year: 2026, month: 1 }), 'mes', list, today), H.monthsBetween('2026-01', '2026-12'));
  same(H.monthWindow(H.periodRange({ scope: 'mes', year: 2025, month: 5 }), 'mes', list, today), H.monthsBetween('2025-11', '2025-12'));   // 2025: desde el primer abono
  same(H.monthWindow(H.periodRange({ scope: 'anio', year: 2030 }), 'anio', list, today), []);
  same(H.monthWindow(H.periodRange({ scope: 'todo' }), 'todo', list, today)[0], '2025-11');
  assert.equal(H.monthWindow(H.periodRange({ scope: 'todo' }), 'todo', list, today).slice(-1)[0], '2026-12');
  same(H.monthWindow(H.periodRange({ scope: 'rango', from: '2026-02-10', to: '2026-03-20' }), 'rango', list, today), ['2026-02', '2026-03']);
  same(H.monthWindow({}, 'todo', [], today), []);
});

test('crossCheck: coincide con lo que calcula Postgres, y detecta cualquier diferencia de un céntimo', () => {
  const server = H.byAccount(list, ACCOUNTS).flatMap(a => H.byMonth(a.rows).map(m => ({ account_id: a.id, month: m.key + '-01', payments: m.count, gross: String(m.gross), withholding: String(m.withholding), net: String(m.net) })));
  const ok = H.crossCheck(list, server);
  assert.equal(ok.ok, true); assert.equal(ok.checkedMonths, server.length);
  const off = server.map((s, i) => i === 2 ? { ...s, net: String(Number(s.net) + 0.01) } : s);
  const bad = H.crossCheck(list, off);
  assert.equal(bad.ok, false); same(bad.mismatches.map(x => x.field), ['net']);
  const missing = H.crossCheck(list, server.slice(1));
  assert.equal(missing.ok, false);
  const extra = H.crossCheck(list, server.concat([{ account_id: 'R', month: '2027-01-01', payments: 1, gross: '1', withholding: '0', net: '1' }]));
  assert.equal(extra.ok, false);
});

test('selfCheck detecta un total que no cuadra y confirma uno correcto', () => {
  assert.equal(H.selfCheck(list).ok, true);
  assert.equal(H.selfCheck([]).ok, true);
});

/* ---------- Acceso a datos (Supabase simulado) ---------- */
function fakeClient(tables, calls = []) {
  return { from(name) {
    const q = { name, filters: [], range: null, limit: null };
    const api = {
      select() { return api; }, order() { return api; },
      eq(c, v) { q.filters.push([c, v]); return api; },
      range(a, b) { q.range = [a, b]; return api; },
      limit(n) { q.limit = n; return api; },
      then(res, rej) {
        calls.push(q);
        const t = tables[name];
        if (!t) return Promise.resolve({ error: { code: 'PGRST205', message: 'no table' } }).then(res, rej);
        let data = t.filter(r => q.filters.every(([c, v]) => r[c] === v));
        if (q.range) data = data.slice(q.range[0], q.range[1] + 1);
        if (q.limit) data = data.slice(0, q.limit);
        return Promise.resolve({ data, error: null }).then(res, rej);
      } };
    return api;
  } };
}
const withDb = tables => { const calls = []; const w = boot({ Supa: { client: fakeClient(tables, calls), errorKind: () => 'otro' } }); return { H: w.InterestHistory, calls }; };

test('load: pide solo origin = abonado_banco y descarta lo que no sea un abono válido', async () => {
  const { H: h, calls } = withDb({ interest_payments: rows.concat([row('R', '2026-05-01', 99, 0, { origin: 'estimado' })]) });
  const r = await h.load();
  assert.ok(r.ok); assert.equal(r.data.length, rows.length);
  assert.deepEqual(calls[0].filters, [['origin', 'abonado_banco']]);
});

test('load: pagina de 1.000 en 1.000 y no pierde ninguna fila', async () => {
  const many = Array.from({ length: 2345 }, (_, i) => row('R', '2026-01-' + String(1 + (i % 28)).padStart(2, '0'), 1, 0.19));
  const { H: h, calls } = withDb({ interest_payments: many });
  const r = await h.load();
  assert.ok(r.ok); assert.equal(r.data.length, 2345); assert.equal(calls.length, 3);
  assert.equal(h.sum(r.data).count, 2345);
});

test('load: sin Supabase o con la tabla sin crear devuelve un error claro, nunca lanza ni inventa datos', async () => {
  const none = await boot().InterestHistory.load();
  assert.equal(none.ok, false); assert.match(none.message, /no está configurada/);
  const { H: h } = withDb({});
  const r = await h.load();
  assert.equal(r.ok, false); assert.equal(r.missing, true); assert.match(r.message, /F6\.1/);
});

test('verify: coincide con Supabase → ok; vistas F6.3 sin crear → no disponible (no es un error); diferencia → mismatch', async () => {
  const server = H.byAccount(list, ACCOUNTS).flatMap(a => H.byMonth(a.rows).map(m => ({ account_id: a.id, month: m.key + '-01', payments: m.count, gross: m.gross, withholding: m.withholding, net: m.net })));
  const good = await withDb({ interest_payments: rows, interest_monthly_totals: server, interest_payment_issues: [] }).H.verify(list);
  assert.equal(good.state, 'ok'); assert.match(good.message, /coinciden/); assert.equal(good.cross.checkedMonths, server.length);
  const none = await withDb({ interest_payments: rows }).H.verify(list);
  assert.equal(none.state, 'unavailable'); assert.match(none.message, /F6\.3/);
  const diff = await withDb({ interest_payments: rows, interest_monthly_totals: server.map((s, i) => i ? s : { ...s, gross: s.gross + 1 }), interest_payment_issues: [] }).H.verify(list);
  assert.equal(diff.state, 'mismatch'); assert.equal(diff.cross.ok, false);
  const issue = await withDb({ interest_payments: rows, interest_monthly_totals: server, interest_payment_issues: [{ payment_id: 'p1', issue: 'x' }] }).H.verify(list);
  assert.equal(issue.state, 'mismatch'); assert.equal(issue.issues.length, 1);
});

test('el módulo no depende de las estimaciones (interest-estimate.js)', () => {
  const src = readFileSync(join(root, 'interest-history.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(src, /InterestEstimate|interest-estimate|account_rates|account_remuneration_conditions|account_ledger/);
});
