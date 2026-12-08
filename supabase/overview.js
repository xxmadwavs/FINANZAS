/* Vista general de Cuentas (F4.3): window.AccountsOverview. Cálculo y acceso a datos; no pinta nada.
   · Saldos y patrimonio: salen de las cuentas ya cargadas por window.Accounts (saldo = vista account_balances de Supabase).
   · Distribución: se calcula sobre los saldos ACTUALES de las cuentas activas. Un saldo negativo no es una porción: se deja fuera
     del reparto (y se avisa), nunca se oculta del patrimonio.
   · Evolución: SOLO datos históricos de Supabase (vista account_balance_history, ver sql/F4.3-evolucion-saldos.sql).
       – Nada anterior a la fecha de inicio del seguimiento de cada cuenta (opening_date): no se rellena ni se inventa.
       – Entre dos movimientos el saldo no cambia, así que se dibuja en escalón (no se interpola ningún valor intermedio).
       – El patrimonio total empieza el día en que TODAS las cuentas activas ya tienen seguimiento; antes sumaría solo parte del dinero.
       – Si falta el histórico, solo se devuelven puntos reales: el saldo inicial y el actual de cada cuenta, y el total de hoy.
   · Las transferencias mueven dinero entre cuentas: cambian el saldo de cada una, pero nunca son ingresos ni gastos.
     Aquí solo se leen saldos, así que ni siquiera entran en la ecuación.
   Ninguna función de acceso a datos lanza: devuelve { ok, … } con el mensaje en español. */
(function (global) {
  'use strict';

  var HISTORY = 'account_balance_history';
  var PAGE = 1000, MAX_PAGES = 30;          // Supabase devuelve como máximo 1.000 filas por consulta
  var DAY = 86400000;

  /* ---------- Fechas (AAAA-MM-DD ⇄ día UTC; sin horas, sin zonas) ---------- */
  function toT(iso) { var p = String(iso).split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function toIso(t) { var d = new Date(t); return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2); }
  function addMonths(iso, n) { var p = iso.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1)), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); return toIso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), Math.min(+p[2], last))); }
  function round2(n) { return Math.round(n * 100) / 100; }

  /* ---------- Resumen: patrimonio y reparto ---------- */
  // Solo cuentas activas (las archivadas no suman al patrimonio). Orden estable: el de la lista (creación).
  function summarize(accounts) {
    var active = (accounts || []).filter(function (a) { return !a.isArchived; });
    var total = round2(active.reduce(function (s, a) { return s + a.balance; }, 0));
    var positive = active.filter(function (a) { return a.balance > 0; });
    var base = round2(positive.reduce(function (s, a) { return s + a.balance; }, 0));
    var shares = {};
    active.forEach(function (a) { shares[a.id] = base > 0 && a.balance > 0 ? a.balance / base * 100 : 0; });
    return {
      active: active, total: total, base: base, shares: shares,
      hasNegative: active.some(function (a) { return a.balance < 0; }),
      hasShare: base > 0,
      remunerated: active.filter(function (a) { return a.kind === 'remunerada'; }).length
    };
  }

  /* ---------- Evolución ---------- */
  // Saldo de una serie en el instante t (último punto con t' ≤ t). null si t es anterior al inicio de la serie.
  function valueAt(points, t) {
    var v = null;
    for (var i = 0; i < points.length; i++) { if (points[i].t <= t) v = points[i].v; else break; }
    return v;
  }

  /* accounts: cuentas activas de Accounts.list(); rows: filas de la vista [{account_id, day, balance}] o null si no hay histórico;
     todayIso: AAAA-MM-DD de hoy. Devuelve { series[], total, notes{} } con t en ms UTC.
     future (opcional): { accountId: suma de movimientos CONFIRMADOS con fecha posterior a hoy } (ver futureByAccount). El saldo actual
     (account_balances) ya los incluye y el histórico puede no llegar a ellos: con este dato se compara el saldo de HOY del histórico con
     saldo actual − previstos, y solo se avisa si de verdad no cuadran (igual que en Inicio). */
  function buildHistory(accounts, rows, todayIso, future) {
    var tToday = toT(todayIso), byAcc = {}, notes = { mismatch: [], noStart: [], futureStart: [], fallback: rows == null };
    (rows || []).forEach(function (r) { (byAcc[r.account_id] = byAcc[r.account_id] || []).push({ t: toT(r.day), v: Number(r.balance) }); });

    var series = (accounts || []).map(function (a, i) {
      var pts = (byAcc[a.id] || []).sort(function (x, y) { return x.t - y.t; });
      var open = a.openingDate ? toT(a.openingDate) : null;
      if (open != null) pts = pts.filter(function (p) { return p.t >= open; });      // nada anterior al inicio del seguimiento
      if (rows == null) {                                                            // sin histórico: solo los dos puntos reales
        pts = [];
        if (open != null) pts.push({ t: open, v: a.openingBalance });
        if (open == null || open < tToday) pts.push({ t: tToday, v: a.balance });
      } else if (pts.length) {
        var last = pts[pts.length - 1];
        if (future) { var vt = valueAt(pts, tToday); if (vt != null && Math.abs(vt - (a.balance - (future[a.id] || 0))) > 0.005) notes.mismatch.push(a.name); }
        else if (Math.abs(last.v - a.balance) > 0.005) notes.mismatch.push(a.name);
        if (last.t < tToday) pts.push({ t: tToday, v: last.v });                    // sin movimientos desde entonces: mismo saldo hasta hoy
      }
      if (!pts.length) notes.noStart.push(a.name);
      else if (pts[0].t > tToday) notes.futureStart.push(a.name);
      return { id: a.id, name: a.name, idx: i, points: pts, start: pts.length ? pts[0].t : null };
    });

    // Patrimonio: desde que todas las cuentas activas tienen seguimiento
    var total = null;
    if (series.length && series.every(function (s) { return s.points.length; })) {
      var from = Math.max.apply(null, series.map(function (s) { return s.start; })), times = {};
      series.forEach(function (s) { s.points.forEach(function (p) { if (p.t >= from) times[p.t] = 1; }); });
      times[from] = 1;
      var ts = Object.keys(times).map(Number).sort(function (x, y) { return x - y; });
      total = { start: from, points: ts.map(function (t) {
        return { t: t, v: round2(series.reduce(function (sum, s) { return sum + valueAt(s.points, t); }, 0)) };
      }) };
      // Sin histórico no se puede saber cuánto sumaban las cuentas en el pasado: el único total real es el de hoy
      if (rows == null) total = { start: tToday, points: [{ t: tToday, v: round2(series.reduce(function (sum, s) { return sum + s.points[s.points.length - 1].v; }, 0)) }] };
    }
    return { series: series, total: total, notes: notes, today: tToday };
  }

  // Recorta una serie a partir de fromT sin inventar: el saldo de entrada es el último real anterior; si la serie empieza después, empieza ahí.
  function clip(points, fromT) {
    if (!points || !points.length) return [];
    if (fromT == null || fromT <= points[0].t) return points.slice();
    var out = [], carry = valueAt(points, fromT);
    out.push({ t: fromT, v: carry });
    points.forEach(function (p) { if (p.t > fromT) out.push(p); });
    return out;
  }
  // Inicio del rango elegido ('3m' | '6m' | '1y' | 'all'). null = todo lo disponible.
  function rangeStart(range, todayIso) {
    var n = { '3m': -3, '6m': -6, '1y': -12 }[range];
    return n ? toT(addMonths(todayIso, n)) : null;
  }

  /* ---------- Datos: histórico desde Supabase ---------- */
  function fail(err) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || ''), Supa = global.Supa, network = false;
    try { network = !!(Supa && Supa.errorKind && Supa.errorKind(err) === 'conexion'); } catch (e) {}
    var pending = code === 'PGRST205' || code === '42P01' || /account_balance_history/i.test(m) && /not find|does not exist|no existe/i.test(m);
    return { ok: false, pending: pending, network: network, error: err,
      message: pending ? 'Falta ejecutar en Supabase el SQL «F4.3-evolucion-saldos». Hasta entonces solo se muestran el saldo inicial y el saldo actual de cada cuenta.'
        : network ? 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.'
        : 'No se ha podido cargar la evolución de los saldos.' };
  }

  // Todas las filas del histórico (paginadas). { ok, rows } · { ok:false, pending, … }
  function loadHistory() {
    return Promise.resolve().then(function () {
      if (!global.Supa || !global.Supa.client) { var e = new Error('sin configurar'); e.code = 'SUPA_NO_CONFIG'; throw e; }
      var c = global.Supa.client, rows = [];
      function page(n) {
        return c.from(HISTORY).select('account_id,day,balance').order('day', { ascending: true }).order('account_id', { ascending: true })
          .range(n * PAGE, n * PAGE + PAGE - 1).then(function (r) {
            if (r.error) throw r.error;
            rows = rows.concat(r.data || []);
            if ((r.data || []).length === PAGE && n + 1 < MAX_PAGES) return page(n + 1);
          });
      }
      return page(0).then(function () {
        return loadFuture(c, global.Accounts && global.Accounts.today ? global.Accounts.today() : null).then(function (future) { return { ok: true, rows: rows, future: future }; });
      });
    }).catch(fail);
  }
  // Movimientos confirmados con fecha posterior a hoy, sumados por cuenta (libro account_ledger, con RLS). Si no se puede saber: null.
  function futureByAccount(rows) {
    var c = {};
    (rows || []).forEach(function (r) { if (!/pend/i.test(String(r.status || '')) && r.account_id) c[r.account_id] = (c[r.account_id] || 0) + Math.round(Number(r.signed_amount) * 100); });
    var out = {}; Object.keys(c).forEach(function (k) { out[k] = c[k] / 100; }); return out;
  }
  function loadFuture(c, todayIso) {
    if (!todayIso) return Promise.resolve(null);
    var tomorrow = toIso(toT(todayIso) + DAY);
    return c.from('account_ledger').select('account_id,signed_amount,status').gte('occurred_on', tomorrow).then(function (r) {
      return r.error ? null : futureByAccount(r.data);
    }, function () { return null; });
  }

  global.AccountsOverview = {
    summarize: summarize, buildHistory: buildHistory, futureByAccount: futureByAccount, clip: clip, rangeStart: rangeStart, valueAt: valueAt, loadHistory: loadHistory,
    toT: toT, toIso: toIso, DAY: DAY
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.AccountsOverview;
})(typeof window !== 'undefined' ? window : globalThis);
