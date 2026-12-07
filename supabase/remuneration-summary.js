/* Resumen de remuneración (F6.5): window.RemunerationSummary. Reúne en un solo sitio, para cada cuenta remunerada, tres cosas que NUNCA se mezclan:
   1) Rentabilidad CONFIGURADA: tipo vigente (account_rates), condiciones (account_remuneration_conditions + texto libre de accounts).
   2) Intereses ESTIMADOS: los calcula InterestEstimate.estimate con los datos de Supabase. Orientativos; no se guardan ni tocan saldos.
   3) Intereses COBRADOS: solo interest_payments con origin = 'abonado_banco' (los mismos que el histórico y la vista interest_monthly_totals).
      Los abonos 'calculado' (F6.4) se cuentan aparte como «pendientes de confirmar»: salen del motor de estimación, no del extracto.
   · Periodos de la estimación: «periodo actual» = del día 1 del mes a hoy; «mensual» = mes en curso completo; «anual» = año natural en curso
     completo. Los días futuros se proyectan con el último saldo y el tipo vigente (lo hace el motor y lo avisa).
   · Comparación: cada abono real se empareja con la estimación de SU MISMO periodo (period_start – period_end). La diferencia es
     abonado − estimado; no se da por error que no coincidan.
   · Dinero en céntimos enteros. Lógica pura (sin red ni DOM): se prueba con node --test tests/remuneration-summary.test.mjs. */
(function (global) {
  'use strict';

  var ORIGIN_PAID = 'abonado_banco', ORIGIN_CALC = 'calculado';

  /* ---------- Fechas y dinero ---------- */
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function cents(n) { return Math.round(Number(n) * 100); }
  function eur(c) { return c / 100; }
  function monthEnd(key) { var p = key.split('-'); return key + '-' + pad(new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate()); }
  function shiftMonth(key, n) { var p = key.split('-'), t = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1)); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1); }
  /* Meses AAAA-MM desde n−1 meses antes del mes de hoy hasta el mes de hoy (ambos incluidos) */
  function lastMonths(today, n) { var cur = today.slice(0, 7), out = []; for (var i = n - 1; i >= 0; i--) out.push(shiftMonth(cur, -i)); return out; }

  /* Los tres periodos de la estimación */
  function periods(today) {
    var m = today.slice(0, 7), y = today.slice(0, 4);
    return { mtd: { start: m + '-01', end: today }, month: { start: m + '-01', end: monthEnd(m) }, year: { start: y + '-01-01', end: y + '-12-31' } };
  }

  /* ---------- 1) Configurado ---------- */
  /* Vigencia aplicable un día: la última con fecha <= día; a igual fecha, la creada más tarde (mismo criterio que account_rates). */
  function applicable(rows, day) {
    var best = null;
    (rows || []).forEach(function (r) {
      if (!r || !r.validFrom || r.validFrom > day) return;
      if (!best || r.validFrom > best.validFrom || (r.validFrom === best.validFrom && String(r.createdAt || '') >= String(best.createdAt || ''))) best = r;
    });
    return best;
  }
  function nextScheduled(rows, day) {   // próxima vigencia programada (fecha futura), si la hay
    var n = null;
    (rows || []).forEach(function (r) { if (r && r.validFrom > day && r.state !== 'corregido' && (!n || r.validFrom < n.validFrom)) n = r; });
    return n;
  }
  /* account: de Accounts.list(); conditions: de InterestEstimate.loadData (null si no se pudieron cargar). */
  function configured(account, conditions, today) {
    var rate = applicable((account.rates || []).filter(function (r) { return r.tin != null || r.tae != null; }), today);
    var cond = conditions ? applicable(conditions, today) : null, missing = [];
    if (!rate) missing.push('No hay un tipo de interés (TIN o TAE) vigente hoy.');
    if (!account.interestStart) missing.push('Falta la fecha de inicio de la remuneración.');
    if (conditions && !cond) missing.push('No hay condiciones guardadas (tope de saldo, saldo mínimo): se desconoce el límite remunerado.');
    if (!conditions) missing.push('No se han podido cargar las condiciones de remuneración.');
    return {
      accountId: account.id, name: account.name,
      tin: rate ? rate.tin : null, tae: rate ? rate.tae : null, rateFrom: rate ? rate.validFrom : null, rateNote: rate ? rate.note || null : null,
      scheduled: nextScheduled(account.rates, today),
      interestStart: account.interestStart || null, payout: account.interestPayout || null, conditionsText: account.conditions || null,
      condition: cond ? { validFrom: cond.validFrom, maxBalance: cond.maxBalance, minBalance: cond.minBalance, note: cond.note || null } : null,
      conditionsKnown: !!conditions, balance: account.balance, missing: missing
    };
  }
  /* Vigencias de tipo para la tabla del histórico (sin las corregidas), de la más reciente a la más antigua */
  function rateHistory(account) {
    return (account.rates || []).filter(function (r) { return r.state !== 'corregido'; })
      .slice().sort(function (a, b) { return a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : 0; });
  }
  /* Tipo aplicable el último día de cada mes (o hoy, si es el mes en curso). Prioridad TIN; si solo hay TAE, se marca. null = sin tipo. */
  function rateSeries(account, months, today) {
    var rows = (account.rates || []).filter(function (r) { return r.tin != null || r.tae != null; });
    return months.map(function (k) {
      var day = monthEnd(k) > today ? today : monthEnd(k), r = applicable(rows, day);
      return { key: k, value: r ? (r.tin != null ? Number(r.tin) : Number(r.tae)) : null, type: r ? (r.tin != null ? 'TIN' : 'TAE') : null, from: r ? r.validFrom : null };
    });
  }

  /* ---------- 2) Estimado ---------- */
  function inputFor(account, data, start, end, today) {
    return { start: start, end: end, openingBalance: account.openingBalance, openingDate: account.openingDate, interestStart: account.interestStart,
      movements: data.movements || [], rates: account.rates || [], conditions: data.conditions || [], conditionsText: account.conditions, today: today };
  }
  function slim(r) {
    if (!r || !r.ok) return { ok: false, message: (r && r.message) || 'No se ha podido calcular.' };
    return { ok: true, status: r.status, gross: r.gross, withholding: r.withholding, net: r.net, withholdingPct: r.withholdingPct,
      daysKnown: r.daysKnown, daysMissing: r.daysMissing, warnings: r.warnings, period: r.period, byMonth: r.byMonth };
  }
  /* Las tres estimaciones de una cuenta. est = InterestEstimate.estimate. data = { movements, conditions } de InterestEstimate.loadData. */
  function estimates(account, data, today, est) {
    var p = periods(today), out = {};
    Object.keys(p).forEach(function (k) { out[k] = slim(est(inputFor(account, data, p[k].start, p[k].end, today))); });
    return out;
  }
  /* Estimación mes a mes en una ventana (una sola llamada al motor). value = null si el mes no tiene ningún día con datos. */
  function monthlyEstimates(account, data, months, today, est) {
    if (!months.length) return [];
    var r = est(inputFor(account, data, months[0] + '-01', monthEnd(months[months.length - 1]), today)), by = {};
    if (!r || !r.ok) return months.map(function (k) { return { key: k, value: null, net: null, partial: true, future: k > today.slice(0, 7) }; });
    r.byMonth.forEach(function (m) { by[m.month] = m; });
    return months.map(function (k) {
      var m = by[k], none = !m || m.daysMissing >= m.days;
      return { key: k, value: none ? null : m.gross, net: none ? null : m.net, partial: !!m && m.daysMissing > 0, future: k >= today.slice(0, 7) };
    });
  }

  /* ---------- 3) Cobrado ---------- */
  function onlyPaid(rows) { return (rows || []).filter(function (x) { return x && x.origin === ORIGIN_PAID; }); }
  function sum(rows) {
    var g = 0, w = 0, n = 0, c = 0;
    (rows || []).forEach(function (x) { g += cents(x.gross); w += cents(x.withholding); n += cents(x.net); c++; });
    return { gross: eur(g), withholding: eur(w), net: eur(n), count: c, _c: { gross: g, withholding: w, net: n } };
  }
  function lastOf(rows) {
    var l = null;
    (rows || []).forEach(function (x) { if (!l || x.paidOn > l.paidOn || (x.paidOn === l.paidOn && String(x.createdAt || '') > String(l.createdAt || ''))) l = x; });
    return l;
  }
  function groupBy(rows, fn) { var m = {}; (rows || []).forEach(function (x) { var k = fn(x); (m[k] = m[k] || []).push(x); }); return m; }
  /* Totales cobrados (por fecha de abono, como el histórico y la vista de Postgres). months = ventana para la serie mensual. */
  function received(rows, months) {
    var paid = onlyPaid(rows), bm = groupBy(paid, function (x) { return x.paidOn.slice(0, 7); }), by = groupBy(paid, function (x) { return x.paidOn.slice(0, 4); });
    return {
      total: sum(paid), last: lastOf(paid),
      byMonth: (months || []).map(function (k) { var t = sum(bm[k]); return { key: k, gross: t.gross, withholding: t.withholding, net: t.net, count: t.count, empty: !t.count }; }),
      byYear: Object.keys(by).sort().map(function (k) { var t = sum(by[k]); return { key: k, gross: t.gross, withholding: t.withholding, net: t.net, count: t.count }; })
    };
  }
  /* Abonos 'calculado' (F6.4): no son cobros confirmados por el banco. Se informan aparte. */
  function pendingCalculated(rows) { var c = (rows || []).filter(function (x) { return x && x.origin === ORIGIN_CALC; }); var t = sum(c); return { count: t.count, net: t.net, gross: t.gross, last: lastOf(c) }; }

  /* ---------- Estimado vs. abonado ---------- */
  /* Cada abono real de la cuenta frente a la estimación de su mismo periodo. Del más reciente al más antiguo. */
  function pair(account, data, payments, today, est) {
    return onlyPaid(payments).filter(function (p) { return p.accountId === account.id; })
      .sort(function (a, b) { return a.paidOn < b.paidOn ? 1 : a.paidOn > b.paidOn ? -1 : 0; })
      .map(function (p) {
        var e = data ? slim(est(inputFor(account, data, p.periodStart, p.periodEnd, today))) : { ok: false, message: 'No se han podido cargar los datos de la cuenta.' };
        var usable = e.ok && e.status !== 'sin_datos';
        return { payment: p, estimate: e, comparable: usable,
          diffGross: usable ? eur(cents(p.gross) - cents(e.gross)) : null, diffNet: usable ? eur(cents(p.net) - cents(e.net)) : null,
          diffPct: usable && cents(e.gross) > 0 ? (cents(p.gross) - cents(e.gross)) / cents(e.gross) * 100 : null };
      });
  }
  /* Resumen de los pares comparables: suma de abonado y de estimado (bruto) y su diferencia. */
  function pairTotals(pairs) {
    var a = 0, e = 0, n = 0, partial = 0, skipped = 0;
    (pairs || []).forEach(function (x) {
      if (!x.comparable) { skipped++; return; }
      a += cents(x.payment.gross); e += cents(x.estimate.gross); n++; if (x.estimate.status === 'parcial') partial++;
    });
    return { count: n, partial: partial, skipped: skipped, paid: eur(a), estimated: eur(e), diff: eur(a - e), diffPct: e > 0 ? (a - e) / e * 100 : null };
  }

  /* ---------- Verificación con Supabase ---------- */
  /* Compara los totales cobrados (por cuenta) con la suma de la vista interest_monthly_totals. serverRows: { account_id, payments, gross, withholding, net } */
  function crossCheck(rows, serverRows) {
    var app = {}, srv = {}, mism = [];
    function add(map, id, g, w, n, c) { var t = map[id] = map[id] || { gross: 0, withholding: 0, net: 0, count: 0 }; t.gross += g; t.withholding += w; t.net += n; t.count += c; }
    onlyPaid(rows).forEach(function (x) { add(app, x.accountId, cents(x.gross), cents(x.withholding), cents(x.net), 1); });
    (serverRows || []).forEach(function (r) { add(srv, r.account_id, cents(r.gross), cents(r.withholding), cents(r.net), Number(r.payments) || 0); });
    Object.keys(app).concat(Object.keys(srv)).filter(function (id, i, a) { return a.indexOf(id) === i; }).forEach(function (id) {
      var x = app[id] || { gross: 0, withholding: 0, net: 0, count: 0 }, y = srv[id] || { gross: 0, withholding: 0, net: 0, count: 0 };
      ['gross', 'withholding', 'net', 'count'].forEach(function (f) {
        if (x[f] !== y[f]) mism.push({ accountId: id, field: f, app: f === 'count' ? x[f] : eur(x[f]), server: f === 'count' ? y[f] : eur(y[f]) });
      });
    });
    return { ok: !mism.length, mismatches: mism, accounts: Object.keys(app).length };
  }

  var api = { ORIGIN_PAID: ORIGIN_PAID, ORIGIN_CALC: ORIGIN_CALC, periods: periods, inputFor: inputFor, lastMonths: lastMonths, monthEnd: monthEnd, applicable: applicable,
    configured: configured, rateHistory: rateHistory, rateSeries: rateSeries, estimates: estimates, monthlyEstimates: monthlyEstimates,
    received: received, pendingCalculated: pendingCalculated, pair: pair, pairTotals: pairTotals, crossCheck: crossCheck, sum: sum };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.RemunerationSummary = api;
})(typeof window !== 'undefined' ? window : globalThis);
