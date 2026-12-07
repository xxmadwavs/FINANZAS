/* Evolución del patrimonio (Inicio): window.WorthHistory. Solo cálculo; no pinta nada ni accede a la red.
   · Fuente: el histórico de saldos de Supabase (vista account_balance_history: saldo de cada cuenta al cierre de cada día con movimientos,
     a partir de su saldo inicial y del libro account_ledger) convertido en series por AccountsOverview.buildHistory (F4.3):
       – solo cuentas activas (como el «Patrimonio total»); nada anterior al inicio del seguimiento de cada cuenta;
       – el total existe desde el primer día en que TODAS las cuentas activas tienen seguimiento;
       – entre dos movimientos el saldo no cambia (se toma el último saldo conocido, nunca se interpola).
     Ingresos, gastos e intereses abonados cambian los saldos; una transferencia resta en una cuenta y suma lo mismo en otra, así que
     reparte el dinero sin cambiar el total.
   · El periodo llega de DashPeriod.resolve (mes, año o personalizado) con su agrupación:
       – por días: patrimonio al cierre de cada día del periodo, frente al mismo día del periodo anterior equivalente;
       – por meses: al cierre de cada mes (el mes en curso, a día de hoy; un mes cortado por el periodo, en su último día),
         frente al mismo mes del periodo anterior equivalente.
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

  function addDay(isoDay) { var p = isoDay.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + 1)); return iso(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
  /* Un punto por día de [from, to] */
  function daySeries(h, from, to, label, todayIso) {
    var pts = [], i = 0;
    for (var day = from; day <= to; day = addDay(day)) pts.push({ i: ++i, iso: day, label: dayText(day), v: valueOn(h, day, todayIso), today: day === todayIso });
    return { label: label, points: pts };
  }
  /* Un punto por mes de [from, to]: su cierre (o el último día del periodo); el mes en curso, a día de hoy */
  function monthSeries(h, from, to, label, todayIso) {
    var pts = [], y = +from.slice(0, 4), m = +from.slice(5, 7) - 1, i = 0;
    while (iso(y, m, 1) <= to) {
      var first = iso(y, m, 1) < from ? from : iso(y, m, 1), end = iso(y, m, daysIn(y, m)); if (end > to) end = to;
      var partial = first <= todayIso && end > todayIso, day = partial ? todayIso : end, cut = !partial && end !== iso(y, m, daysIn(y, m));
      pts.push({ i: ++i, iso: day, month: m, year: y, partial: partial,
        label: partial ? cap(MONTHS[m]) + ' ' + y + ' (a ' + dayText(todayIso) + ')' : cut ? cap(MONTHS[m]) + ' ' + y + ' (a ' + dayText(end) + ')' : 'Cierre de ' + MONTHS[m] + ' ' + y,
        v: first > todayIso ? null : valueOn(h, day, todayIso) });
      m++; if (m > 11) { m = 0; y++; }
    }
    return { label: label, points: pts };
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
     P: periodo de DashPeriod.resolve ({ from, to, label, group, prev: { from, to, label } }); todayIso: AAAA-MM-DD.
     future (opcional): movimientos confirmados con fecha futura por cuenta (Dashboard.futureByAccount). El saldo actual ya los incluye y el
     histórico puede no llegar a ellos: con este dato, el saldo de hoy de cada cuenta se compara con saldo actual − previstos, y solo se avisa
     si queda una diferencia sin explicar. */
  function build(accounts, rows, P, todayIso, future) {
    var active = (accounts || []).filter(function (a) { return !a.isArchived; });
    var h = rows == null ? null : O().buildHistory(active, rows, todayIso);
    var series = P.group === 'mes' ? monthSeries : daySeries;
    var cur = series(h, P.from, P.to, P.label, todayIso), prev = series(h, P.prev.from, P.prev.to, P.prev.label, todayIso);
    var has = function (s) { return s.points.some(function (p) { return p.v != null; }); };
    var startIso = h && h.total ? O().toIso(h.total.start) : null;
    // Movimientos con fecha futura: el saldo actual (account_balances) ya los incluye; aquí cuentan en su fecha. futureNet = lo que suman.
    var futureNet = 0;
    var mismatch = h ? h.notes.mismatch : [];
    if (h && future) {
      futureNet = 0;
      active.forEach(function (a) { futureNet += future[a.id] || 0; });
      mismatch = active.filter(function (a) {
        var s = h.series.filter(function (x) { return x.id === a.id; })[0], v = s && s.points.length ? O().valueAt(s.points, h.today) : null;
        return v != null && Math.abs(v - (a.balance - (future[a.id] || 0))) > 0.005;
      }).map(function (a) { return a.name; });
      future = Math.abs(futureNet) >= 0.005;
    } else if (h) h.series.forEach(function (s) {
      var last = s.points[s.points.length - 1];
      if (last && last.t > h.today) { future = true; futureNet += last.v - (O().valueAt(s.points, h.today) || 0); }
    });
    return {
      group: P.group, kind: P.kind, cur: cur, prev: prev, n: Math.max(cur.points.length, prev.points.length),
      hasCur: has(cur), hasPrev: has(prev), compare: compare(cur, prev),
      status: rows == null ? 'sin_historico' : !active.length ? 'sin_cuentas' : !h.total ? 'sin_inicio' : 'ok',
      start: startIso, startText: startIso ? dayText(startIso) : null,
      missingStart: h ? h.notes.noStart : [], mismatch: mismatch, future: !!future, futureNet: round2(futureNet),
      archived: (accounts || []).length - active.length
    };
  }

  var api = { build: build, valueOn: valueOn, compare: compare, dayText: dayText, MONTHS: MONTHS, ABBR: ABBR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.WorthHistory = api;
})(typeof window !== 'undefined' ? window : globalThis);
