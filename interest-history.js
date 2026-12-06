/* Histórico de intereses (F6.3): window.InterestHistory. Agregación, filtros, comparación y verificación; no pinta nada.
   · Fuente ÚNICA: public.interest_payments (intereses REALMENTE abonados por el banco; la tabla solo admite origin = 'abonado_banco').
     Este módulo no lee ni importa nada de interest-estimate.js: las estimaciones no pueden entrar en ningún total histórico.
   · Un abono pertenece al mes y al año de su FECHA DE ABONO (paid_on), el día en que el dinero entró en la cuenta.
   · Todo se suma en céntimos enteros (sin errores de coma flotante) y solo se convierte a euros al devolver el resultado.
   · Un mes sin abonos NO es un mes a 0 €: simplemente no hay nada registrado (count = 0). Nunca se rellena ni se inventa un importe.
   · Verificación: los totales mensuales calculados aquí se comparan con los que calcula Postgres (vista interest_monthly_totals) y se
     buscan abonos incoherentes con su ingreso en Movimientos (vista interest_payment_issues). SQL en «F6.3-historico-intereses».
   Ninguna función de acceso a datos lanza: devuelven { ok, … } con el mensaje en español. */
(function (global) {
  'use strict';

  var TABLE = 'interest_payments', MONTHLY = 'interest_monthly_totals', ISSUES = 'interest_payment_issues';
  var COLS = 'id,account_id,movement_id,paid_on,period_start,period_end,received_amount,gross_amount,withholding_amount,net_amount,origin,created_at';
  var PAGE = 1000, MAX_PAGES = 50, ORIGIN = 'abonado_banco';

  var MSG = {
    sinConfigurar: 'La conexión con Supabase no está configurada.',
    red:           'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    carga:         'No se han podido cargar los intereses registrados.',
    migracion:     'Falta la tabla de intereses. Ejecuta el SQL «F6.1-intereses-abonados» en Supabase.',
    truncado:      'Hay más abonos de los que se pueden cargar de una vez. Los totales no serían completos, así que no se muestran.'
  };

  /* ---------- Dinero y fechas (sin horas ni zonas) ---------- */
  function cents(n) { return Math.round(Number(n) * 100); }
  function eur(c) { return c / 100; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function validIso(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3], t = new Date(Date.UTC(y, mo - 1, d));
    return y >= 1900 && y <= 2200 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
  }
  function monthKey(iso) { return String(iso).slice(0, 7); }                  // AAAA-MM
  function yearKey(iso) { return String(iso).slice(0, 4); }                   // AAAA
  function monthIndex(key) { var p = key.split('-'); return +p[0] * 12 + (+p[1] - 1); }
  function keyOf(index) { return Math.floor(index / 12) + '-' + pad(index % 12 + 1); }
  function monthStart(key) { return key + '-01'; }
  function monthEnd(key) { var p = key.split('-'); return key + '-' + pad(new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate()); }
  function monthsBetween(fromKey, toKey) {
    var out = [], a = monthIndex(fromKey), b = monthIndex(toKey), i;
    for (i = a; i <= b; i++) out.push(keyOf(i));
    return out;
  }

  /* ---------- Abonos ---------- */
  // Fila de interest_payments → abono de la aplicación (en euros). Devuelve null si la fila no es un abono real y válido.
  function fromRow(r) {
    if (!r || r.origin !== ORIGIN || !validIso(r.paid_on)) return null;
    var g = Number(r.gross_amount), w = Number(r.withholding_amount), n = Number(r.net_amount);
    if (!isFinite(g) || !isFinite(w) || !isFinite(n)) return null;
    return { id: r.id, accountId: r.account_id, movementId: r.movement_id, paidOn: r.paid_on, periodStart: r.period_start, periodEnd: r.period_end,
      gross: g, withholding: w, net: n, received: Number(r.received_amount), origin: r.origin, createdAt: r.created_at || '' };
  }
  // Solo abonos reales (por si llegase cualquier otra cosa, no suma)
  function onlyPaid(list) { return (list || []).filter(function (x) { return x && x.origin === ORIGIN && validIso(x.paidOn); }); }

  /* Suma de una lista de abonos (céntimos internamente). { gross, withholding, net, count } en euros. */
  function sum(list) {
    var g = 0, w = 0, n = 0, c = 0;
    (list || []).forEach(function (x) { g += cents(x.gross); w += cents(x.withholding); n += cents(x.net); c++; });
    return { gross: eur(g), withholding: eur(w), net: eur(n), count: c, _c: { gross: g, withholding: w, net: n } };
  }
  function plain(t) { return { gross: t.gross, withholding: t.withholding, net: t.net, count: t.count }; }

  /* ---------- Filtros ---------- */
  /* Rango de fechas del filtro de periodo.
     f = { scope: 'mes'|'anio'|'rango'|'todo', year, month (0-11), from, to }.  Devuelve { from, to } (null = sin límite) y errors. */
  function periodRange(f) {
    f = f || {};
    var errors = {};
    if (f.scope === 'mes' && isFinite(f.year) && isFinite(f.month)) { var k = f.year + '-' + pad(f.month + 1); return { from: monthStart(k), to: monthEnd(k), errors: errors }; }
    if (f.scope === 'anio' && isFinite(f.year)) return { from: f.year + '-01-01', to: f.year + '-12-31', errors: errors };
    if (f.scope === 'rango') {
      var from = f.from || null, to = f.to || null;
      if (from && !validIso(from)) { errors.from = 'Introduce una fecha válida.'; from = null; }
      if (to && !validIso(to)) { errors.to = 'Introduce una fecha válida.'; to = null; }
      if (from && to && from > to) { errors.to = 'La fecha final no puede ser anterior a la inicial.'; to = null; }
      return { from: from, to: to, errors: errors };
    }
    return { from: null, to: null, errors: errors };
  }
  function inRange(iso, range) { return !range || ((!range.from || iso >= range.from) && (!range.to || iso <= range.to)); }
  /* f = { accountId, from, to }: cada campo vacío = sin filtro */
  function filter(list, f) {
    f = f || {};
    return onlyPaid(list).filter(function (x) { return (!f.accountId || x.accountId === f.accountId) && inRange(x.paidOn, f); });
  }

  /* ---------- Agrupaciones ---------- */
  function group(list, keyFn) {
    var map = {};
    onlyPaid(list).forEach(function (x) { (map[keyFn(x)] = map[keyFn(x)] || []).push(x); });
    return map;
  }

  /* Totales por mes. Devuelve { key: 'AAAA-MM', gross, withholding, net, count, empty } ordenados.
     Con fromKey/toKey la serie es CONTINUA (los meses sin abonos salen con count 0 y empty: true, sin importes inventados); si no se pasan,
     solo los meses con abonos. Nunca se extiende antes del primer abono ni más allá de toKey. */
  function byMonth(list, fromKey, toKey) {
    var g = group(list, function (x) { return monthKey(x.paidOn); }), keys = Object.keys(g).sort();
    if (fromKey && toKey) keys = monthsBetween(fromKey, toKey);
    return keys.map(function (k) {
      var t = sum(g[k] || []);
      return { key: k, gross: t.gross, withholding: t.withholding, net: t.net, count: t.count, empty: t.count === 0, _c: t._c };
    });
  }
  function byYear(list) {
    var g = group(list, function (x) { return yearKey(x.paidOn); });
    return Object.keys(g).sort().map(function (k) { var t = sum(g[k]); return { key: k, gross: t.gross, withholding: t.withholding, net: t.net, count: t.count, _c: t._c }; });
  }

  /* Acumulado de una serie mensual: suma progresiva (en céntimos) de gross / withholding / net desde el primer mes con datos. */
  function cumulative(months) {
    var g = 0, w = 0, n = 0, c = 0;
    return (months || []).map(function (m) {
      g += m._c ? m._c.gross : cents(m.gross); w += m._c ? m._c.withholding : cents(m.withholding); n += m._c ? m._c.net : cents(m.net); c += m.count;
      return { key: m.key, gross: eur(g), withholding: eur(w), net: eur(n), count: c, empty: m.empty };
    });
  }

  // Primer y último abono (por fecha de abono) de una lista
  function bounds(list) {
    var l = onlyPaid(list).map(function (x) { return x.paidOn; }).sort();
    return l.length ? { first: l[0], last: l[l.length - 1] } : null;
  }

  /* Por cuenta. accounts = [{ id, name, kind, isArchived }] (en el orden en que se quieren mostrar). Solo entran las cuentas remuneradas activas
     y las que tengan abonos (aunque estén archivadas); una cuenta sin abonos sale con count 0 (estado vacío, no «0 €»). */
  function byAccount(list, accounts) {
    var g = group(list, function (x) { return x.accountId; }), out = [], seen = {};
    (accounts || []).forEach(function (a) {
      var rows = g[a.id] || [];
      if (a.kind !== 'remunerada' || (a.isArchived && !rows.length)) return;
      seen[a.id] = true;
      var t = sum(rows);
      out.push({ id: a.id, name: a.name, gross: t.gross, withholding: t.withholding, net: t.net, count: t.count, rows: rows, _c: t._c });
    });
    Object.keys(g).forEach(function (id) {        // abonos de una cuenta que ya no está en la lista: se muestran, no se descartan
      if (seen[id]) return;
      var t = sum(g[id]);
      out.push({ id: id, name: 'Cuenta desconocida', gross: t.gross, withholding: t.withholding, net: t.net, count: t.count, rows: g[id], _c: t._c });
    });
    return out;
  }

  /* ---------- Comparación ---------- */
  /* entries = byAccount(...). measure = 'gross' | 'net'.
     status: 'empty' (ninguna cuenta con abonos) · 'single' (solo una cuenta tiene abonos: no hay con qué comparar) · 'ok'.
     Solo se comparan cuentas con abonos en el periodo. leader = la de mayor importe (null si hay empate en cabeza).
     diff = importe de la primera menos el de la segunda (en céntimos exactos → euros), para el caso de dos cuentas. */
  function compare(entries, measure) {
    var m = measure === 'net' ? 'net' : 'gross', withData = (entries || []).filter(function (e) { return e.count > 0; });
    var total = withData.reduce(function (a, e) { return a + e._c[m]; }, 0);
    var rows = withData.map(function (e) { return { id: e.id, name: e.name, gross: e.gross, withholding: e.withholding, net: e.net, count: e.count, value: eur(e._c[m]), _v: e._c[m], share: total > 0 ? e._c[m] / total * 100 : 0 }; })
      .sort(function (a, b) { return b._v - a._v; });
    var res = { measure: m, status: !withData.length ? 'empty' : withData.length === 1 ? 'single' : 'ok', rows: rows, leader: null, tie: false, diff: null, diffPct: null, total: eur(total) };
    if (res.status === 'ok') {
      var a = rows[0], b = rows[1];
      res.tie = a._v === b._v;
      res.leader = res.tie ? null : a;
      res.diff = eur(a._v - b._v);
      res.diffPct = b._v > 0 ? (a._v - b._v) / b._v * 100 : null;
      rows.forEach(function (r) { r.gap = eur(r._v - a._v); });          // 0 para la líder, negativo para las demás
    } else if (rows.length) rows[0].gap = 0;
    return res;
  }

  /* Serie mensual por cuenta sobre un mismo eje de meses. months = ['AAAA-MM', …]; cumulative: true → acumulado.
     Devuelve [{ id, name, points: [{ key, value, count }] }]. value = null donde la cuenta aún no tenía abonos (acumulado) o no hubo abono (mensual).
     El acumulado arranca en el primer abono de la cuenta aunque sea anterior al primer mes mostrado. */
  function seriesByAccount(entries, months, measure, accumulate) {
    var m = measure === 'net' ? 'net' : 'gross';
    return (entries || []).map(function (e) {
      var g = group(e.rows, function (x) { return monthKey(x.paidOn); }), first = e.rows.length ? bounds(e.rows).first.slice(0, 7) : null, run = 0;
      if (accumulate && months.length) onlyPaid(e.rows).forEach(function (x) { if (monthKey(x.paidOn) < months[0]) run += cents(x[m]); });   // lo cobrado antes del primer mes mostrado también suma
      return { id: e.id, name: e.name, points: months.map(function (k) {
        var t = sum(g[k] || []), c = t._c[m];
        if (accumulate) { run += c; return { key: k, value: first && k >= first ? eur(run) : null, count: t.count }; }
        return { key: k, value: t.count ? eur(c) : null, count: t.count };
      }) };
    });
  }

  /* ---------- Rango de meses que se enseña en la evolución ---------- */
  /* Con «mes» se enseña el año completo del mes elegido (para ver el contexto); con «año», ese año; con fechas, ese rango; con «todo», todo.
     Nunca antes del primer abono (nada anterior existe) ni después del mes de hoy (nada futuro se ha cobrado). Devuelve [] si no hay abonos. */
  function monthWindow(range, scope, list, todayIso) {
    var b = bounds(list);
    if (!b) return [];
    var from = b.first.slice(0, 7), to = todayIso ? todayIso.slice(0, 7) : b.last.slice(0, 7);
    if (to < b.last.slice(0, 7)) to = b.last.slice(0, 7);
    var lo = from, hi = to;
    if (range && range.from) lo = scope === 'mes' ? range.from.slice(0, 4) + '-01' : range.from.slice(0, 7);
    if (range && range.to) hi = scope === 'mes' ? range.to.slice(0, 4) + '-12' : range.to.slice(0, 7);
    if (lo < from) lo = from;
    if (hi > to) hi = to;
    return lo <= hi ? monthsBetween(lo, hi) : [];
  }

  /* ---------- Verificación ---------- */
  /* Coherencia interna: las sumas por mes, por año y el acumulado tienen que dar exactamente lo mismo que la suma directa de los abonos. */
  function selfCheck(list) {
    var all = onlyPaid(list), direct = sum(all)._c, months = byMonth(all), years = byYear(all), acc = cumulative(months);
    function tot(arr) { return arr.reduce(function (a, x) { a.gross += x._c.gross; a.withholding += x._c.withholding; a.net += x._c.net; a.count += x.count; return a; }, { gross: 0, withholding: 0, net: 0, count: 0 }); }
    var m = tot(months), y = tot(years), last = acc.length ? acc[acc.length - 1] : { gross: 0, withholding: 0, net: 0 }, problems = [];
    ['gross', 'withholding', 'net'].forEach(function (k) {
      if (m[k] !== direct[k]) problems.push('Suma mensual de ' + k + ' distinta de la suma directa.');
      if (y[k] !== direct[k]) problems.push('Suma anual de ' + k + ' distinta de la suma directa.');
      if (cents(last[k]) !== direct[k]) problems.push('Acumulado de ' + k + ' distinto de la suma directa.');
    });
    if (m.count !== all.length || y.count !== all.length) problems.push('El número de abonos no coincide.');
    return { ok: !problems.length, problems: problems, count: all.length };
  }

  /* Compara los totales calculados aquí con los que devuelve Postgres.
     serverRows = filas de interest_monthly_totals: { account_id, month ('AAAA-MM-01'), payments, gross, withholding, net }.
     Devuelve { ok, checkedMonths, mismatches: [{ accountId, month, field, app, server }] }. Compara por cuenta y mes, en céntimos. */
  function crossCheck(list, serverRows) {
    var mine = {}, theirs = {}, mismatches = [], keys = {};
    onlyPaid(list).forEach(function (x) {
      var k = x.accountId + '|' + monthKey(x.paidOn), r = mine[k] = mine[k] || { gross: 0, withholding: 0, net: 0, count: 0 };
      r.gross += cents(x.gross); r.withholding += cents(x.withholding); r.net += cents(x.net); r.count++;
    });
    (serverRows || []).forEach(function (s) {
      var k = s.account_id + '|' + monthKey(String(s.month)), r = theirs[k] = theirs[k] || { gross: 0, withholding: 0, net: 0, count: 0 };
      r.gross += cents(s.gross); r.withholding += cents(s.withholding); r.net += cents(s.net); r.count += Number(s.payments);
    });
    Object.keys(mine).concat(Object.keys(theirs)).forEach(function (k) { keys[k] = true; });
    Object.keys(keys).sort().forEach(function (k) {
      var a = mine[k] || { gross: 0, withholding: 0, net: 0, count: 0 }, s = theirs[k] || { gross: 0, withholding: 0, net: 0, count: 0 }, p = k.split('|');
      ['gross', 'withholding', 'net', 'count'].forEach(function (f) {
        if (a[f] !== s[f]) mismatches.push({ accountId: p[0], month: p[1], field: f, app: f === 'count' ? a[f] : eur(a[f]), server: f === 'count' ? s[f] : eur(s[f]) });
      });
    });
    return { ok: !mismatches.length, checkedMonths: Object.keys(keys).length, mismatches: mismatches };
  }

  var pure = { MSG: MSG, ORIGIN: ORIGIN, fromRow: fromRow, onlyPaid: onlyPaid, sum: sum, plain: plain, periodRange: periodRange, filter: filter, byMonth: byMonth, byYear: byYear,
    cumulative: cumulative, bounds: bounds, byAccount: byAccount, compare: compare, seriesByAccount: seriesByAccount, monthWindow: monthWindow,
    selfCheck: selfCheck, crossCheck: crossCheck, monthKey: monthKey, monthStart: monthStart, monthEnd: monthEnd, monthsBetween: monthsBetween, validIso: validIso, cents: cents };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.InterestHistory = pure; return; }

  /* ---------- Acceso a datos ---------- */
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }
  function failure(err, fallback) {
    var code = (err && err.code) || '', Supa = global.Supa, network = false, missing = code === 'PGRST205' || code === '42P01' || code === 'PGRST202' || code === '42883';
    try { network = !!(Supa && Supa.errorKind && Supa.errorKind(err) === 'conexion'); } catch (e) {}
    return { ok: false, message: code === 'SUPA_NO_CONFIG' ? MSG.sinConfigurar : network ? MSG.red : fallback, network: network, missing: missing };
  }

  /* Pide TODAS las filas de una consulta paginando (Supabase devuelve como máximo 1.000 por llamada).
     Si se llegase al tope de páginas, devuelve error en vez de unos totales incompletos. */
  function fetchAll(build) {
    var rows = [], page = 0;
    function next() {
      return build(page * PAGE, page * PAGE + PAGE - 1).then(function (r) {
        if (r.error) return { error: r.error };
        var data = r.data || [];
        rows = rows.concat(data);
        if (data.length < PAGE) return { rows: rows };
        if (++page >= MAX_PAGES) return { truncated: true };
        return next();
      });
    }
    return next();
  }

  /* Abonos registrados (RLS: solo los del usuario), solo de origen «abonado_banco». { ok, data, missing } */
  function load() {
    return Promise.resolve().then(function () {
      var c = db();
      return fetchAll(function (from, to) {
        return c.from(TABLE).select(COLS).eq('origin', ORIGIN).order('paid_on', { ascending: true }).order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
      });
    }).then(function (r) {
      if (r.error) { var f = failure(r.error, MSG.carga); if (f.missing) f.message = MSG.migracion; return f; }
      if (r.truncated) return { ok: false, message: MSG.truncado, network: false, missing: false };
      return { ok: true, data: r.rows.map(fromRow).filter(Boolean) };
    }).catch(function (e) { return failure(e, MSG.carga); });
  }

  /* Totales mensuales calculados por Postgres (vista interest_monthly_totals). { ok, rows } o { ok: false, missing } si falta el SQL F6.3. */
  function loadServerMonthly() {
    return Promise.resolve().then(function () {
      var c = db();
      return fetchAll(function (from, to) { return c.from(MONTHLY).select('account_id,month,payments,gross,withholding,net').order('month', { ascending: true }).order('account_id', { ascending: true }).range(from, to); });
    }).then(function (r) {
      if (r.error) return failure(r.error, MSG.carga);
      if (r.truncated) return { ok: false, message: MSG.truncado, missing: false };
      return { ok: true, rows: r.rows };
    }).catch(function (e) { return failure(e, MSG.carga); });
  }
  /* Abonos incoherentes con su ingreso en Movimientos (vista interest_payment_issues). Debe devolver 0 filas. */
  function loadIssues() {
    return Promise.resolve().then(function () {
      return db().from(ISSUES).select('payment_id,issue').limit(50);
    }).then(function (r) {
      if (r.error) return failure(r.error, MSG.carga);
      return { ok: true, rows: r.data || [] };
    }).catch(function (e) { return failure(e, MSG.carga); });
  }

  /* Verificación completa contra Supabase. list = abonos ya cargados.
     Resultado: { state: 'ok' | 'mismatch' | 'unavailable' | 'error', self, cross, issues, message } */
  function verify(list) {
    var self = selfCheck(list);
    return Promise.all([loadServerMonthly(), loadIssues()]).then(function (r) {
      var srv = r[0], iss = r[1];
      if (!srv.ok && srv.missing) return { state: 'unavailable', self: self, message: 'Para comparar con los totales de Supabase, ejecuta el SQL «F6.3-historico-intereses».' };
      if (!srv.ok) return { state: 'error', self: self, message: srv.message };
      var cross = crossCheck(list, srv.rows), issues = iss.ok ? iss.rows : null;
      var bad = !self.ok || !cross.ok || (issues && issues.length > 0);
      return { state: bad ? 'mismatch' : 'ok', self: self, cross: cross, issues: issues, issuesAvailable: iss.ok,
        message: bad ? 'Hay diferencias entre lo que se muestra y lo que hay en Supabase.' : 'Los totales coinciden con los registros de Supabase.' };
    });
  }

  global.InterestHistory = Object.assign({ load: load, loadServerMonthly: loadServerMonthly, loadIssues: loadIssues, verify: verify }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
