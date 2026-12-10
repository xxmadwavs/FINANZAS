/* Simulador de gastos futuros · cálculo puro (window.Simulator). No accede a la red: recibe los datos y devuelve números.
   · Base: media mensual REAL de ingresos y gastos de los últimos meses completos (Savings.byMonth: mismas reglas que Inicio y Ahorros:
     confirmados, sin transferencias, sin intereses estimados ni movimientos futuros). Se puede sustituir por un sueldo y gastos escritos a mano.
   · Conceptos «y si…»: { name, amount (> 0), kind: 'gasto'|'ingreso', freq: 'mensual'|'trimestral'|'anual'|'unico', from: 'AAAA-MM', to: 'AAAA-MM'|null }.
     mensual = todos los meses desde «from»; trimestral = cada 3 meses desde «from»; anual = una vez al año en el mes de «from»; unico = solo en «from».
   · Proyección: los 12 meses siguientes al actual, con y sin el escenario. Todo en céntimos para que cuadre exacto.
   · Es una estimación: supone que los ingresos y gastos de cada mes serán como la media. Nunca crea movimientos ni cambia saldos. */
(function (global) {
  'use strict';

  var KINDS = ['gasto', 'ingreso'], FREQS = ['mensual', 'trimestral', 'anual', 'unico'];
  var MAX_ITEMS = 30, MONTHS = 12, BASE_MONTHS = 6;
  var FREQ_LABEL = { mensual: 'Cada mes', trimestral: 'Cada 3 meses', anual: 'Una vez al año', unico: 'Una sola vez' };

  function c(n) { return Math.round(Number(n) * 100); }
  function eur(x) { return x / 100; }
  function ym(s) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || '')); }
  function idx(k) { return +k.slice(0, 4) * 12 + (+k.slice(5, 7) - 1); }
  function key(i) { var y = Math.floor(i / 12), m = i % 12 + 1; return y + '-' + (m < 10 ? '0' : '') + m; }
  function addMonths(k, n) { return key(idx(k) + n); }

  /* Comprueba un concepto. → { ok, value } o { ok:false, errors: { campo: mensaje } } */
  function validateItem(it) {
    var e = {}, v = {};
    it = it && typeof it === 'object' ? it : {};
    v.name = String((it && it.name) || '').trim();
    if (!v.name) e.name = 'Escribe un nombre.'; else if (v.name.length > 60) e.name = 'Máximo 60 caracteres.';
    var a = typeof it.amount === 'string' ? Number(String(it.amount).replace(/\./g, '').replace(',', '.')) : Number(it && it.amount);
    if (!isFinite(a) || a <= 0) e.amount = 'Pon un importe mayor que 0.'; else if (a > 1e9) e.amount = 'Importe demasiado alto.'; else v.amount = Math.round(a * 100) / 100;
    v.kind = KINDS.indexOf(it && it.kind) >= 0 ? it.kind : null; if (!v.kind) e.kind = 'Elige gasto o ingreso.';
    v.freq = FREQS.indexOf(it && it.freq) >= 0 ? it.freq : null; if (!v.freq) e.freq = 'Elige la frecuencia.';
    v.from = ym(it && it.from) ? it.from : null; if (!v.from) e.from = 'Elige el mes de inicio.';
    v.to = it && it.to ? (ym(it.to) ? it.to : undefined) : null;
    if (v.to === undefined) e.to = 'Mes de fin no válido.'; else if (v.to && v.from && v.to < v.from) e.to = 'El fin no puede ser anterior al inicio.';
    return Object.keys(e).length ? { ok: false, errors: e } : { ok: true, value: v };
  }
  // Lista guardada → solo los conceptos válidos (lo que venga mal de la base de datos se ignora, sin romper la pantalla)
  function cleanItems(list) {
    return (Array.isArray(list) ? list : []).slice(0, MAX_ITEMS).map(validateItem).filter(function (r) { return r.ok; }).map(function (r) { return r.value; });
  }

  // ¿Se paga (o se cobra) este concepto en el mes k?
  function occurs(it, k) {
    var d = idx(k) - idx(it.from);
    if (d < 0 || (it.to && k > it.to)) return false;
    if (it.freq === 'mensual') return true;
    if (it.freq === 'trimestral') return d % 3 === 0;
    if (it.freq === 'anual') return d % 12 === 0;
    return d === 0;
  }
  // Equivalente mensual de un concepto (para «cuánto supone al mes»): mensual ×1, trimestral ÷3, anual ÷12, único 0
  function monthlyEquivalent(it) { return it.freq === 'mensual' ? c(it.amount) : it.freq === 'trimestral' ? Math.round(c(it.amount) / 3) : it.freq === 'anual' ? Math.round(c(it.amount) / 12) : 0; }

  /* Base a partir de la serie mensual real (Savings.byMonth de los meses completos). Solo cuenta los meses desde que hay datos.
     → { income, expense, saving, months (cuántos), from, to } en euros, o null si no hay ningún mes con datos. */
  function baseFrom(series) {
    var ms = (series || []).filter(function (m) { return m && m.key; });
    if (!ms.length || ms.every(function (m) { return m.empty; })) return null;
    var inc = 0, exp = 0;
    ms.forEach(function (m) { inc += c(m.income); exp += c(m.expense); });
    var n = ms.length, i = Math.round(inc / n), x = Math.round(exp / n);
    return { income: eur(i), expense: eur(x), saving: eur(i - x), months: n, from: ms[0].key, to: ms[n - 1].key };
  }
  // Meses completos que sirven de base: los BASE_MONTHS anteriores al actual
  function baseRange(todayIso) {
    var cur = String(todayIso).slice(0, 7);
    return { from: addMonths(cur, -BASE_MONTHS), to: addMonths(cur, -1) };
  }

  /* ---------- Gastos fijos (F14.2) ----------
     · Recurrentes (Movimientos → Recurrentes): solo los GASTOS no pausados, con su frecuencia real (semanal, cada 2 semanas, mensual,
       cada 2/3/6 meses, anual), su fecha de inicio y de fin. Se cuentan las fechas que caen en cada mes.
     · Otros fijos del simulador: { name, amount, freq: mensual|bimestral|trimestral|semestral|anual, payMonth (1-12, no para mensual), end ('AAAA-MM'|null) }.
       Se entienden como gastos que YA pagas: no tienen fecha de inicio. */
  var FIXED_FREQS = { mensual: 1, bimestral: 2, trimestral: 3, semestral: 6, anual: 12 };
  var FIXED_LABEL = { mensual: 'Cada mes', bimestral: 'Cada 2 meses', trimestral: 'Cada 3 meses', semestral: 'Cada 6 meses', anual: 'Una vez al año' };
  var REC_MONTHS = { mensual: 1, bimestral: 2, trimestral: 3, semestral: 6, anual: 12 }, REC_DAYS = { semanal: 7, quincenal: 14 };

  function validateFixed(f) {
    f = f && typeof f === 'object' ? f : {};
    var e = {}, v = {};
    v.name = String(f.name || '').trim();
    if (!v.name) e.name = 'Escribe un nombre.'; else if (v.name.length > 60) e.name = 'Máximo 60 caracteres.';
    var a = Number(f.amount);
    if (!isFinite(a) || a <= 0) e.amount = 'Pon un importe mayor que 0.'; else if (a > 1e9) e.amount = 'Importe demasiado alto.'; else v.amount = Math.round(a * 100) / 100;
    v.freq = FIXED_FREQS[f.freq] ? f.freq : null; if (!v.freq) e.freq = 'Elige la frecuencia.';
    v.payMonth = v.freq === 'mensual' ? null : (+f.payMonth >= 1 && +f.payMonth <= 12 ? +f.payMonth : null);
    if (v.freq && v.freq !== 'mensual' && !v.payMonth) e.payMonth = 'Elige en qué mes se paga.';
    v.end = f.end ? (ym(f.end) ? f.end : undefined) : null; if (v.end === undefined) e.end = 'Mes de fin no válido.';
    return Object.keys(e).length ? { ok: false, errors: e } : { ok: true, value: v };
  }
  function fixedOccurs(f, k) {
    if (f.end && k > f.end) return false;
    var p = FIXED_FREQS[f.freq]; if (!p) return false;
    if (p === 1) return true;
    return ((+k.slice(5, 7) - f.payMonth) % p + p) % p === 0;
  }
  function fixedMonthly(f) { return Math.round(c(f.amount) / (FIXED_FREQS[f.freq] || 1)); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function isoAdd(isoD, days) { var p = isoD.split('-'), t = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + days)); return t.getUTCFullYear() + '-' + pad2(t.getUTCMonth() + 1) + '-' + pad2(t.getUTCDate()); }
  function lastDayOf(k) { return new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7), 0)).getUTCDate(); }
  // ¿Cuenta esta recurrencia como gasto fijo? Gastos, con importe, no pausados y de una frecuencia conocida
  function recurrenceCounts(r) { return !!r && r.type === 'gasto' && r.status !== 'pausado' && Number(r.amount) > 0 && !!(REC_MONTHS[r.frequency] || REC_DAYS[r.frequency]) && /^\d{4}-\d{2}-\d{2}/.test(String(r.start_date || '')); }
  // Céntimos de una recurrencia en cada mes de [fromKey, toKey]: { 'AAAA-MM': céntimos }
  function recurrenceByMonth(r, fromKey, toKey) {
    var out = {};
    if (!recurrenceCounts(r)) return out;
    var start = String(r.start_date).slice(0, 10), end = r.end_date ? String(r.end_date).slice(0, 10) : null, a = c(r.amount);
    var lastIso = toKey + '-' + pad2(lastDayOf(toKey));
    function add(isoD) { var k = isoD.slice(0, 7); if (k >= fromKey && k <= toKey && (!end || isoD <= end)) out[k] = (out[k] || 0) + a; }
    if (REC_MONTHS[r.frequency]) {
      var m = REC_MONTHS[r.frequency], sk = start.slice(0, 7), day = +start.slice(8, 10);
      for (var n = 0; n < 1200; n++) {
        var k = addMonths(sk, n * m); if (k > toKey) break;
        add(k + '-' + pad2(Math.min(day, lastDayOf(k))));
      }
    } else {
      var step = REC_DAYS[r.frequency], d = start;
      // Saltar rápido hasta cerca del primer mes que interesa
      var fromIso = fromKey + '-01';
      if (d < fromIso) { var t0 = Date.parse(start + 'T00:00:00Z'), t1 = Date.parse(fromIso + 'T00:00:00Z'); d = isoAdd(start, Math.floor((t1 - t0) / 86400000 / step) * step); }
      for (var i = 0; i < 2000 && d <= lastIso; i++) { add(d); d = isoAdd(d, step); }
    }
    return out;
  }
  function recurrenceMonthly(r) {
    if (!recurrenceCounts(r)) return 0;
    return REC_MONTHS[r.frequency] ? Math.round(c(r.amount) / REC_MONTHS[r.frequency]) : Math.round(c(r.amount) * 365 / 12 / REC_DAYS[r.frequency]);
  }
  /* Fijos de cada mes de `keys` (céntimos): recurrentes + otros fijos. → { 'AAAA-MM': céntimos } */
  function fixedByMonth(recs, extras, keys) {
    var out = {}, lo = keys[0], hi = keys[keys.length - 1];
    keys.forEach(function (k) { out[k] = 0; });
    (recs || []).forEach(function (r) { var m = recurrenceByMonth(r, lo, hi); Object.keys(m).forEach(function (k) { if (k in out) out[k] += m[k]; }); });
    (extras || []).forEach(function (f) { keys.forEach(function (k) { if (fixedOccurs(f, k)) out[k] += c(f.amount); }); });
    return out;
  }
  /* Separa la media real en fijos + variables, en los MISMOS meses de la base, para no contar los fijos dos veces.
     Los «otros fijos» se dan por pagados en esos meses (son gastos que ya tienes). → { fixed, variable, negative } en euros */
  function splitBase(base, recs, extras) {
    if (!base) return null;
    var keys = []; for (var k = base.from; k <= base.to; k = addMonths(k, 1)) keys.push(k);
    var f = fixedByMonth(recs, extras, keys), tot = keys.reduce(function (t, k) { return t + f[k]; }, 0), avg = Math.round(tot / keys.length);
    var v = c(base.expense) - avg;
    return { fixed: eur(avg), variable: eur(Math.max(0, v)), negative: v < 0 };
  }
  function monthKeys(todayIso) { var first = addMonths(String(todayIso).slice(0, 7), 1), out = []; for (var n = 0; n < MONTHS; n++) out.push(addMonths(first, n)); return out; }

  /* Proyección. base = { income, expense } (euros al mes), worth = patrimonio actual (euros o null), items válidos, todayIso.
     Con gastos fijos (F14.2): base = { income, variable, fixed: { 'AAAA-MM': euros }, incomes: { 'AAAA-MM': euros } }:
     gastos del mes = variables + fijos de ese mes; ingresos del mes = el sueldo de ese mes si se ha escrito, si no el base.
     → { months: [{ key, income, expense, extraExpense, extraIncome, saving, savingBase, acc, accBase }], summary } */
  function project(base, items, todayIso, worth) {
    var Ib = c(base.income), first = addMonths(String(todayIso).slice(0, 7), 1), split = base.fixed != null;
    var acc = 0, accBase = 0, months = [], negative = [], negativeBase = 0, incTot = 0, fixTot = 0;
    for (var n = 0; n < MONTHS; n++) {
      var k = addMonths(first, n), xe = 0, xi = 0;
      var I = base.incomes && base.incomes[k] != null ? c(base.incomes[k]) : Ib;
      var fx = split ? c(base.fixed[k] || 0) : 0, E = split ? c(base.variable) + fx : c(base.expense);
      items.forEach(function (it) { if (occurs(it, k)) { if (it.kind === 'gasto') xe += c(it.amount); else xi += c(it.amount); } });
      var s = I + xi - E - xe, sb = I - E;
      acc += s; accBase += sb; incTot += I; fixTot += fx;
      if (s < 0) negative.push(k);
      if (sb < 0) negativeBase++;
      months.push({ key: k, salary: eur(I), fixed: eur(fx), income: eur(I + xi), expense: eur(E + xe), extraExpense: eur(xe), extraIncome: eur(xi), saving: eur(s), savingBase: eur(sb), acc: eur(acc), accBase: eur(accBase) });
    }
    var I = Math.round(incTot / MONTHS), E = Math.round((incTot - accBase) / MONTHS);   // medias de los 12 meses (sueldo y gastos sin el escenario)
    var totE = months.reduce(function (t, m) { return t + c(m.extraExpense); }, 0), totI = months.reduce(function (t, m) { return t + c(m.extraIncome); }, 0);
    var recurring = items.filter(function (it) { return it.kind === 'gasto'; }).reduce(function (t, it) { return t + monthlyEquivalent(it); }, 0);
    var avgExtra = Math.round(totE / MONTHS), avgSaving = Math.round(acc / MONTHS), w = worth == null ? null : c(worth);
    return {
      months: months,
      summary: {
        first: first, last: months[MONTHS - 1].key,
        extraExpense12: eur(totE), extraIncome12: eur(totI),
        avgExtraExpense: eur(avgExtra),                                     // media mensual de lo que añade el escenario en estos 12 meses
        recurringMonthly: eur(recurring),                                   // equivalente mensual de los gastos periódicos (sin los únicos)
        pctOfIncome: I > 0 ? avgExtra / I * 100 : null,                     // % del sueldo medio que se llevan los gastos nuevos
        savingBefore: eur(I - E), savingAfter: eur(avgSaving),
        rateBefore: I > 0 ? (I - E) / I * 100 : null, rateAfter: I > 0 ? avgSaving / (I + Math.round(totI / MONTHS)) * 100 : null,
        total12Before: eur(accBase), total12After: eur(acc), difference12: eur(acc - accBase),
        worthNow: w == null ? null : eur(w), worthBefore: w == null ? null : eur(w + accBase), worthAfter: w == null ? null : eur(w + acc),
        negativeMonths: negative, negativeBase: negativeBase > 0,
        avgIncome: eur(I), avgFixed: eur(Math.round(fixTot / MONTHS)), avgExpenseBase: eur(E)
      }
    };
  }

  var api = { KINDS: KINDS, FREQS: FREQS, FREQ_LABEL: FREQ_LABEL, MAX_ITEMS: MAX_ITEMS, MONTHS: MONTHS, BASE_MONTHS: BASE_MONTHS,
    FIXED_FREQS: FIXED_FREQS, FIXED_LABEL: FIXED_LABEL, validateFixed: validateFixed, fixedOccurs: fixedOccurs, fixedMonthly: function (f) { return eur(fixedMonthly(f)); },
    recurrenceCounts: recurrenceCounts, recurrenceByMonth: recurrenceByMonth, recurrenceMonthly: function (r) { return eur(recurrenceMonthly(r)); },
    fixedByMonth: fixedByMonth, splitBase: splitBase, monthKeys: monthKeys,
    validateItem: validateItem, cleanItems: cleanItems, occurs: occurs, monthlyEquivalent: monthlyEquivalent, baseFrom: baseFrom, baseRange: baseRange,
    project: project, addMonths: addMonths };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Simulator = api;
})(typeof window !== 'undefined' ? window : globalThis);
