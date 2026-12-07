/* Evolución del patrimonio (Inicio): window.WorthHistory. Solo cálculo; no pinta nada ni accede a la red.
   · Fuente: el histórico de saldos de Supabase (vista account_balance_history: saldo de cada cuenta al cierre de cada día con movimientos,
     a partir de su saldo inicial y del libro account_ledger) convertido en series por AccountsOverview.buildHistory (F4.3):
       – solo cuentas activas (como el «Patrimonio total»); nada anterior al inicio del seguimiento de cada cuenta;
       – el total existe desde el primer día en que TODAS las cuentas activas tienen seguimiento;
       – entre dos movimientos el saldo no cambia (se toma el último saldo conocido, nunca se interpola).
     Ingresos, gastos e intereses abonados cambian los saldos; una transferencia resta en una cuenta y suma lo mismo en otra, así que
     reparte el dinero sin cambiar el total.
   · Vista «mes»: patrimonio al cierre de cada día del mes elegido, frente al mes anterior (mismo día del mes).
     Vista «año»: patrimonio al cierre de cada mes del año elegido (el mes en curso, a día de hoy), frente al año anterior (mismo mes).
   · Sin datos para un punto (antes del seguimiento o después de hoy) → v = null: la gráfica no lo dibuja ni lo rellena. */
(function (global) {
  'use strict';

  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var ABBR = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
  function O() { return global.AccountsOverview || (typeof require === 'function' ? require('./overview.js') : null); }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function iso(y, m0, d) { return y + '-' + pad(m0 + 1) + '-' + pad(d); }
  function daysIn(y, m0) { return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate(); }
  function round2(n) { return Math.round(n * 100) / 100; }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function dayText(isoDay) { var p = isoDay.split('-'); return +p[2] + ' ' + ABBR[+p[1] - 1] + ' ' + p[0]; }

  /* Patrimonio total al cierre del día isoDay, o null si ese día no hay datos (antes del seguimiento completo o después de hoy). */
  function valueOn(h, isoDay, todayIso) {
    if (!h || !h.total || isoDay > todayIso) return null;
    var t = O().toT(isoDay);
    if (t < h.total.start) return null;
    var v = O().valueAt(h.total.points, t);
    return v == null ? null : round2(v);
  }

  function monthSeries(h, y, m0, todayIso) {
    var n = daysIn(y, m0), pts = [];
    for (var d = 1; d <= n; d++) { var day = iso(y, m0, d); pts.push({ i: d, iso: day, label: dayText(day), v: valueOn(h, day, todayIso), today: day === todayIso }); }
    return { label: cap(MONTHS[m0]) + ' ' + y, short: cap(MONTHS[m0]), points: pts };
  }
  function yearSeries(h, y, todayIso) {
    var pts = [];
    for (var m = 0; m < 12; m++) {
      var first = iso(y, m, 1), end = iso(y, m, daysIn(y, m)), partial = first <= todayIso && end > todayIso, day = partial ? todayIso : end;
      pts.push({ i: m + 1, iso: day, label: partial ? cap(MONTHS[m]) + ' ' + y + ' (a ' + dayText(todayIso) + ')' : 'Cierre de ' + MONTHS[m] + ' ' + y,
        v: first > todayIso ? null : valueOn(h, day, todayIso), partial: partial });
    }
    return { label: String(y), short: String(y), points: pts };
  }

  /* Comparación en la misma posición: el último punto con datos del periodo elegido frente al punto equivalente del anterior
     (mismo día del mes / mismo mes). Si el mes anterior es más corto (31 frente a 30), se usa su último día. */
  function compare(cur, prev) {
    var k = -1;
    cur.points.forEach(function (p, i) { if (p.v != null) k = i; });
    if (k < 0) return null;
    var c = cur.points[k], p = prev.points[Math.min(k, prev.points.length - 1)];
    if (!p || p.v == null) return { cur: c, prev: p || null, diff: null, pct: null };
    var diff = round2(c.v - p.v);
    return { cur: c, prev: p, diff: diff, pct: p.v !== 0 ? diff / Math.abs(p.v) * 100 : null };
  }

  /* accounts: Accounts.list().data (se filtran las activas); rows: filas de account_balance_history o null si no hay histórico;
     view: 'mes' | 'anio'; period: { year, month (0-11) }; todayIso: AAAA-MM-DD. */
  function build(accounts, rows, view, period, todayIso) {
    var active = (accounts || []).filter(function (a) { return !a.isArchived; });
    var h = rows == null ? null : O().buildHistory(active, rows, todayIso);
    var y = period.year, m = period.month, cur, prev;
    if (view === 'anio') { cur = yearSeries(h, y, todayIso); prev = yearSeries(h, y - 1, todayIso); }
    else { cur = monthSeries(h, y, m, todayIso); var py = m === 0 ? y - 1 : y, pm = m === 0 ? 11 : m - 1; prev = monthSeries(h, py, pm, todayIso); }
    var has = function (s) { return s.points.some(function (p) { return p.v != null; }); };
    var startIso = h && h.total ? O().toIso(h.total.start) : null;
    // Movimientos con fecha futura: el saldo actual (account_balances) ya los incluye; aquí cuentan en su fecha. futureNet = lo que suman.
    var future = false, futureNet = 0;
    if (h) h.series.forEach(function (s) {
      var last = s.points[s.points.length - 1];
      if (last && last.t > h.today) { future = true; futureNet += last.v - (O().valueAt(s.points, h.today) || 0); }
    });
    return {
      view: view, cur: cur, prev: prev, n: Math.max(cur.points.length, prev.points.length),
      hasCur: has(cur), hasPrev: has(prev), compare: compare(cur, prev),
      status: rows == null ? 'sin_historico' : !active.length ? 'sin_cuentas' : !h.total ? 'sin_inicio' : 'ok',
      start: startIso, startText: startIso ? dayText(startIso) : null,
      missingStart: h ? h.notes.noStart : [], mismatch: h ? h.notes.mismatch : [], future: future, futureNet: round2(futureNet),
      archived: (accounts || []).length - active.length
    };
  }

  var api = { build: build, valueOn: valueOn, compare: compare, dayText: dayText, MONTHS: MONTHS, ABBR: ABBR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.WorthHistory = api;
})(typeof window !== 'undefined' ? window : globalThis);
