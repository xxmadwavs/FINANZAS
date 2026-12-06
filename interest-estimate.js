/* Estimación de intereses (F6.2): window.InterestEstimate. Reglas de cálculo y acceso a datos; no pinta nada.
   · Es una ESTIMACIÓN: nunca se guarda en movements ni en interest_payments, y nunca es el interés realmente abonado.
   · El periodo se parte en tramos cada vez que cambia el saldo (movimientos confirmados de account_ledger), el tipo (account_rates),
     las condiciones (account_remuneration_conditions), el inicio de remuneración, el saldo inicial, el hoy, o empieza un mes natural.
   · Base de días: real/365. El saldo de un día es el saldo AL CIERRE de ese día (incluye los movimientos de ese mismo día).
   · TIN → interés simple del tramo:  saldo remunerado × TIN × días / 365   (sin capitalizar dentro del tramo).
     TAE → tasa diaria equivalente:    saldo remunerado × días × ((1 + TAE)^(1/365) − 1)   (igual que el TIN: sin capitalizar dentro del tramo,
           así el resultado no cambia por cómo se parta el periodo en tramos)
     Nunca se usa un tipo como si fuera el otro. Si una vigencia tiene los dos, se calcula con el TIN y se avisa.
     Los intereses de un tramo no se reinvierten en el saldo del siguiente.
   · Saldo remunerado = saldo total, limitado por el tope y a 0 si el saldo total no llega al mínimo. Sin condiciones guardadas NO se supone
     ninguna: se calcula con el saldo total y la estimación queda como PARCIAL.
   · Retención: porcentaje configurable (19 % por defecto) sobre el bruto de cada mes natural, redondeado a céntimos.
   · Lo que falta (saldo, tipo, condiciones, inicio de remuneración, días futuros) se avisa en `warnings` y el estado pasa a «parcial».
   Ninguna función de datos lanza: devuelven { ok, … }. */
(function (global) {
  'use strict';

  var BASIS = 365, DEFAULT_WITHHOLDING = 19, MAX_DAYS = 3660;
  var PAGE = 1000, MAX_PAGES = 50;
  var COND_TABLE = 'account_remuneration_conditions', COND_COLS = 'id,account_id,valid_from,max_balance,min_balance,note,created_at';

  var MSG = {
    sinConfigurar: 'La conexión con Supabase no está configurada.',
    red:           'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    carga:         'No se han podido cargar los datos para la estimación.',
    guardar:       'No se han podido guardar las condiciones. No se ha guardado nada.',
    sesion:        'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    permiso:       'No tienes permiso para hacer esto. Comprueba que la cuenta sea remunerada y que tu sesión siga activa.',
    reglas:        'Los importes no cumplen las reglas de la base de datos. No se ha guardado nada.',
    migracion:     'Falta una actualización de la base de datos. Ejecuta el SQL «F6.2-condiciones-remuneracion» en Supabase.'
  };

  /* ---------- Fechas y dinero (sin horas: días enteros en UTC) ---------- */
  function validIso(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3], t = new Date(Date.UTC(y, mo - 1, d));
    return y >= 1900 && y <= 2200 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
  }
  function dayNum(iso) { var p = iso.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
  function isoOf(n) { return new Date(n * 86400000).toISOString().slice(0, 10); }
  function cents(n) { return Math.round(Number(n) * 100); }
  function round2(n) { return Math.round(n * 100) / 100; }

  /* Mes o año → { start, end }. mode: 'mes' (value AAAA-MM) | 'anio' (value AAAA). null si no es válido. */
  function periodFor(mode, value) {
    var v = String(value || '').trim(), m;
    if (mode === 'mes' && (m = /^(\d{4})-(\d{2})$/.exec(v)) && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1900 && +m[1] <= 2200) {
      var last = new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
      return { start: m[1] + '-' + m[2] + '-01', end: m[1] + '-' + m[2] + '-' + (last < 10 ? '0' : '') + last };
    }
    if (mode === 'anio' && (m = /^(\d{4})$/.exec(v)) && +m[1] >= 1900 && +m[1] <= 2200) return { start: m[1] + '-01-01', end: m[1] + '-12-31' };
    return null;
  }

  /* Vigencias ordenadas por fecha. Si dos tienen la misma fecha, gana la creada más tarde (igual que account_rates). */
  function latestByDate(rows) {
    var best = {};
    (rows || []).forEach(function (r, i) {
      if (!r || !validIso(r.validFrom)) return;
      var b = best[r.validFrom], key = String(r.createdAt || '');
      if (!b || key >= b.key) best[r.validFrom] = { row: r, key: key, i: i };
    });
    return Object.keys(best).sort().map(function (d) { var r = best[d].row; return Object.assign({}, r, { day: dayNum(d) }); });
  }
  function lastAtOrBefore(list, day) { var r = null; for (var i = 0; i < list.length; i++) { if (list[i].day <= day) r = list[i]; else break; } return r; }

  function ranges(items) {   // tramos consecutivos con el mismo problema → [{from, to, days}]
    var out = [];
    items.forEach(function (s) {
      var l = out[out.length - 1];
      if (l && dayNum(s.from) === dayNum(l.to) + 1) { l.to = s.to; l.days += s.days; } else out.push({ from: s.from, to: s.to, days: s.days });
    });
    return out;
  }
  function dmy(iso) { var p = iso.split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function span(r) { return r.from === r.to ? dmy(r.from) : dmy(r.from) + ' – ' + dmy(r.to); }
  function num(n) { return Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 4 }); }

  /* ---------- Cálculo ----------
     inp: { start, end, openingBalance, openingDate, interestStart, movements: [{ date, amount (con signo), pending }],
            rates: [{ tin, tae, validFrom, createdAt }], conditions: [{ maxBalance, minBalance, validFrom, createdAt }],
            conditionsText, withholdingPct, today }
     Devuelve { ok, estimated: true, status: 'fiable' | 'parcial' | 'sin_datos', … } o { ok: false, message }. */
  function estimate(inp) {
    inp = inp || {};
    if (!validIso(inp.start) || !validIso(inp.end)) return { ok: false, message: 'Indica un periodo válido (fecha de inicio y de fin).' };
    var s = dayNum(inp.start), e = dayNum(inp.end);
    if (e < s) return { ok: false, message: 'El fin del periodo no puede ser anterior al inicio.' };
    if (e - s + 1 > MAX_DAYS) return { ok: false, message: 'El periodo es demasiado largo (máximo 10 años).' };
    var wh = inp.withholdingPct == null ? DEFAULT_WITHHOLDING : Number(inp.withholdingPct);
    if (!isFinite(wh) || wh < 0 || wh > 100) return { ok: false, message: 'La retención debe estar entre 0 y 100.' };

    var today = validIso(inp.today) ? dayNum(inp.today) : null;
    var openDay = validIso(inp.openingDate) ? dayNum(inp.openingDate) : null;
    var intStart = validIso(inp.interestStart) ? dayNum(inp.interestStart) : null;
    var hasOpening = inp.openingBalance != null && isFinite(Number(inp.openingBalance));
    var rates = latestByDate((inp.rates || []).filter(function (r) { return r && (r.tin != null || r.tae != null); }));
    var conds = latestByDate(inp.conditions || []);

    // Movimientos confirmados (los pendientes no suman, igual que en la ficha de la cuenta)
    var mv = [], pending = 0, before = 0;
    (inp.movements || []).forEach(function (m) {
      if (!m || !validIso(m.date) || !isFinite(Number(m.amount))) return;
      var d = dayNum(m.date);
      if (m.pending) { if (d >= s && d <= e) pending++; return; }
      if (openDay != null && d < openDay) before++;
      mv.push({ day: d, c: cents(m.amount) });
    });
    mv.sort(function (a, b) { return a.day - b.day; });

    // Puntos de corte: cada uno inicia un tramo nuevo
    var cut = {}; cut[s] = 1; cut[e + 1] = 1;
    function addCut(d) { if (d != null && d > s && d <= e) cut[d] = 1; }
    mv.forEach(function (m) { addCut(m.day); });
    rates.forEach(function (r) { addCut(r.day); });
    conds.forEach(function (c) { addCut(c.day); });
    addCut(intStart); addCut(openDay); if (today != null) addCut(today + 1);
    var t0 = new Date(s * 86400000), y = t0.getUTCFullYear(), mo = t0.getUTCMonth() + 1;
    for (var ms = Date.UTC(y, mo, 1) / 86400000; ms <= e; ms = Date.UTC(new Date(ms * 86400000).getUTCFullYear(), new Date(ms * 86400000).getUTCMonth() + 1, 1) / 86400000) addCut(ms);
    var pts = Object.keys(cut).map(Number).sort(function (a, b) { return a - b; });

    var idx = 0, run = hasOpening ? cents(inp.openingBalance) : 0;
    var segs = [], ratesUsed = {}, condsUsed = {};
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1] - 1, days = b - a + 1;
      while (idx < mv.length && mv[idx].day <= a) { run += mv[idx].c; idx++; }
      var seg = { from: isoOf(a), to: isoOf(b), days: days, month: isoOf(a).slice(0, 7), balance: null, remunerated: null, rateType: null, ratePct: null,
        rateFrom: null, conditionFrom: null, conditionKnown: false, state: 'ok', note: '', gross: 0, future: today != null && a > today };

      if (intStart != null && a < intStart) { seg.state = 'antes_inicio'; seg.note = 'Aún no había empezado la remuneración.'; segs.push(seg); continue; }
      if (!hasOpening || (openDay != null && a < openDay)) { seg.state = 'sin_saldo'; seg.note = 'No se conoce el saldo (anterior al saldo inicial de la cuenta).'; segs.push(seg); continue; }
      var bal = run / 100; seg.balance = bal;

      var cond = lastAtOrBefore(conds, a);
      if (!cond) { seg.remunerated = Math.max(bal, 0); seg.note = 'Sin condiciones guardadas: se usa el saldo total, sin tope ni mínimo.'; }
      else {
        seg.conditionKnown = true; seg.conditionFrom = isoOf(cond.day); condsUsed[cond.day] = cond;
        var max = cond.maxBalance == null ? null : Number(cond.maxBalance), min = cond.minBalance == null ? null : Number(cond.minBalance);
        if (bal <= 0) { seg.remunerated = 0; seg.note = 'Saldo no positivo: no se remunera.'; }
        else if (min != null && bal < min) { seg.remunerated = 0; seg.note = 'Saldo por debajo del mínimo (' + num(min) + ' €): no se remunera.'; }
        else if (max != null && bal > max) { seg.remunerated = max; seg.note = 'Limitado por el tope de ' + num(max) + ' €.'; }
        else seg.remunerated = bal;
      }

      var rate = lastAtOrBefore(rates, a);
      if (seg.remunerated === 0) { seg.state = 'sin_remunerado'; }
      else if (!rate) { seg.state = 'sin_tipo'; seg.note = 'No hay tipo de interés vigente en estas fechas.' + (seg.note ? ' ' + seg.note : ''); }
      else {
        seg.rateFrom = isoOf(rate.day); ratesUsed[rate.day] = rate;
        if (rate.tin != null) {
          seg.rateType = 'TIN'; seg.ratePct = Number(rate.tin);
          seg.gross = seg.remunerated * (seg.ratePct / 100) * days / BASIS;
          if (rate.tae != null) seg.note = (seg.note ? seg.note + ' ' : '') + 'La vigencia tiene también TAE (' + num(rate.tae) + ' %); se calcula con el TIN.';
        } else {
          seg.rateType = 'TAE'; seg.ratePct = Number(rate.tae);
          seg.gross = seg.remunerated * days * (Math.pow(1 + seg.ratePct / 100, 1 / BASIS) - 1);   // tasa diaria equivalente; no depende de los tramos
        }
      }
      segs.push(seg);
    }

    // Meses naturales: los tramos nunca cruzan de mes. Cada mes se redondea y el total es la suma de los meses.
    var months = {}, order = [];
    segs.forEach(function (g) {
      var m = months[g.month]; if (!m) { m = months[g.month] = { month: g.month, days: 0, daysMissing: 0, grossRaw: 0 }; order.push(g.month); }
      m.days += g.days; m.grossRaw += g.gross; if (g.state === 'sin_saldo' || g.state === 'sin_tipo') m.daysMissing += g.days;
    });
    var tot = { g: 0, w: 0 };
    var byMonth = order.map(function (k) {
      var m = months[k], g = cents(round2(m.grossRaw)), w = Math.round(g * wh / 100);
      tot.g += g; tot.w += w;
      return { month: k, days: m.days, daysMissing: m.daysMissing, gross: g / 100, withholding: w / 100, net: (g - w) / 100 };
    });

    // Avisos
    var warnings = [], missingDays = 0, knownDays = 0;
    segs.forEach(function (g) { if (g.state === 'sin_saldo' || g.state === 'sin_tipo') missingDays += g.days; else knownDays += g.days; });
    var rSaldo = ranges(segs.filter(function (g) { return g.state === 'sin_saldo'; }));
    var rTipo = ranges(segs.filter(function (g) { return g.state === 'sin_tipo'; }));
    if (rSaldo.length) warnings.push({ code: 'SIN_SALDO', level: 'falta', days: rSaldo.reduce(function (n, r) { return n + r.days; }, 0),
      message: 'No se conoce el saldo en ' + rSaldo.map(span).join('; ') + '. Esos días no se han incluido en la estimación.' });
    if (rTipo.length) warnings.push({ code: 'SIN_TIPO', level: 'falta', days: rTipo.reduce(function (n, r) { return n + r.days; }, 0),
      message: 'No hay un tipo de interés (TIN o TAE) vigente en ' + rTipo.map(span).join('; ') + '. Esos días no se han incluido en la estimación.' });
    var noCond = segs.filter(function (g) { return g.balance != null && g.state !== 'antes_inicio' && !g.conditionKnown; });
    if (noCond.length) warnings.push({ code: 'SIN_CONDICIONES', level: 'falta', days: noCond.reduce(function (n, g) { return n + g.days; }, 0),
      message: 'No hay condiciones de remuneración guardadas (tope de saldo, saldo mínimo) en ' + ranges(noCond).map(span).join('; ') + '. Se ha usado el saldo total sin tope ni mínimo, y puede no ser lo que remunera el banco.' +
        (inp.conditionsText ? ' Las condiciones escritas en texto libre no se aplican al cálculo.' : '') });
    if (intStart == null) warnings.push({ code: 'SIN_INICIO', level: 'falta', message: 'La cuenta no tiene fecha de inicio de remuneración. Se ha supuesto que remunera todo el periodo.' });
    var fut = today != null && e > today ? e - Math.max(s, today + 1) + 1 : 0;
    if (fut > 0) warnings.push({ code: 'FUTURO', level: 'falta', days: fut, message: 'El periodo incluye ' + fut + (fut === 1 ? ' día futuro' : ' días futuros') + ': se mantiene el último saldo conocido y el tipo vigente. Es una proyección.' });
    if (openDay == null && hasOpening) warnings.push({ code: 'SIN_FECHA_SALDO', level: 'falta', message: 'La cuenta no tiene fecha de saldo inicial. Se ha supuesto que el saldo inicial vale desde el principio del periodo.' });
    if (pending) warnings.push({ code: 'PENDIENTES', level: 'info', message: pending + (pending === 1 ? ' movimiento pendiente' : ' movimientos pendientes') + ' en el periodo no se han tenido en cuenta (no suman al saldo hasta confirmarse).' });
    if (before) warnings.push({ code: 'MOV_PREVIOS', level: 'info', message: before + (before === 1 ? ' movimiento es anterior' : ' movimientos son anteriores') + ' a la fecha de saldo inicial; se han sumado al saldo, como hace la ficha de la cuenta.' });

    var status = knownDays === 0 ? 'sin_datos' : warnings.some(function (w) { return w.level === 'falta'; }) ? 'parcial' : 'fiable';
    var used = function (o) { return Object.keys(o).map(Number).sort(function (x, y) { return x - y; }).map(function (k) { return o[k]; }); };
    return {
      ok: true, estimated: true, status: status, period: { start: inp.start, end: inp.end, days: e - s + 1 },
      gross: tot.g / 100, withholdingPct: wh, withholding: tot.w / 100, net: (tot.g - tot.w) / 100,
      daysKnown: knownDays, daysMissing: missingDays, segments: segs, byMonth: byMonth, warnings: warnings,
      inputs: { openingBalance: hasOpening ? Number(inp.openingBalance) : null, openingDate: inp.openingDate || null, interestStart: inp.interestStart || null,
        movementsUsed: mv.length, rates: used(ratesUsed), conditions: used(condsUsed) },
      method: methodLines(wh)
    };
  }

  function methodLines(wh) {
    return [
      'Base de días: real/365 (cada tramo cuenta sus días naturales y el año se toma de 365 días).',
      'Saldo: saldo inicial de la cuenta más los movimientos y transferencias confirmados. El saldo de un día es el del cierre de ese día.',
      'Tramos: el periodo se parte cuando cambia el saldo, el tipo de interés, las condiciones o empieza un mes.',
      'TIN: interés simple del tramo = saldo remunerado × TIN × días / 365.',
      'TAE: saldo remunerado × días × ((1 + TAE)^(1/365) − 1), su tasa diaria equivalente. El TIN y el TAE no se mezclan ni se convierten entre sí.',
      'Saldo remunerado: el saldo total limitado por el tope y a cero si no llega al mínimo. Sin condiciones guardadas se usa el saldo total y la estimación es parcial.',
      'Retención: ' + num(wh) + ' % del bruto de cada mes natural. Cada mes se redondea a céntimos y el total es la suma de los meses.',
      'Es una estimación: no se guarda como movimiento y puede diferir de lo que abone el banco.'
    ];
  }

  /* Total de intereses realmente abonados (interest_payments, origin = 'abonado_banco') cuyo periodo cae dentro de [start, end]. Es un dato aparte de la estimación. */
  function paidInRange(payments, start, end) {
    var t = { count: 0, gross: 0, withholding: 0, net: 0, partial: 0 };
    (payments || []).forEach(function (p) {
      if (p.origin === 'calculado') return;   // F6.4: un abono calculado por la propia web no es un dato real del banco
      if (p.periodEnd < start || p.periodStart > end) return;
      if (p.periodStart < start || p.periodEnd > end) { t.partial++; return; }   // abono que solo toca el periodo en parte: no se suma
      t.count++; t.gross += cents(p.gross); t.withholding += cents(p.withholding); t.net += cents(p.net);
    });
    return { count: t.count, partial: t.partial, gross: t.gross / 100, withholding: t.withholding / 100, net: t.net / 100 };
  }

  /* Valida el formulario de condiciones. i: { validFrom, maxBalance, minBalance, note }. Vacío = «sin tope» / «sin mínimo». */
  function validateCondition(i) {
    var A = global.Accounts, errors = {}, v = {};
    var d = A.parseDate(i.validFrom, true);
    if (d.error) errors.validFrom = 'Introduce la fecha desde la que se aplican estas condiciones.'; else v.validFrom = d.value;
    function money(raw, key, label) {
      if (String(raw == null ? '' : raw).trim() === '') { v[key] = null; return null; }
      var a = A.parseAmount(raw);
      if (a.error === 'format') errors[key] = 'Introduce un importe válido, por ejemplo 5.000,00.';
      else if (a.error === 'range') errors[key] = 'El importe es demasiado grande.';
      else if (a.value <= 0) errors[key] = label + ' debe ser mayor que 0. Si no hay, déjalo vacío.';
      else { v[key] = a.value; return a.value; }
      return null;
    }
    var max = money(i.maxBalance, 'maxBalance', 'El tope'), min = money(i.minBalance, 'minBalance', 'El mínimo');
    if (max != null && min != null && min > max) errors.minBalance = 'El mínimo no puede ser mayor que el tope.';
    var note = String(i.note || '').trim();
    if (note.length > 500) errors.note = 'Máximo 500 caracteres.'; else v.note = note || null;
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  var pure = { MSG: MSG, BASIS: BASIS, DEFAULT_WITHHOLDING: DEFAULT_WITHHOLDING, estimate: estimate, periodFor: periodFor, paidInRange: paidInRange,
    validateCondition: validateCondition, latestByDate: latestByDate, round2: round2 };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.InterestEstimate = pure; return; }

  /* ---------- Acceso a datos ---------- */
  function fail(err, fallback) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || ''), Supa = global.Supa, network = false, message;
    try { network = !!(Supa && Supa.errorKind && Supa.errorKind(err) === 'conexion'); } catch (x) {}
    var missing = code === 'PGRST205' || code === '42P01' || /account_remuneration_conditions/i.test(m) && /does not exist|schema cache/i.test(m);
    if (code === 'SUPA_NO_CONFIG') message = MSG.sinConfigurar;
    else if (network) message = MSG.red;
    else if (missing) message = MSG.migracion;
    else if (code === '28000' || code === 'PGRST301' || /jwt/i.test(m)) message = MSG.sesion;
    else if (code === '23514') message = MSG.reglas;
    else if (code === '42501' || /row-level security/i.test(m)) message = MSG.permiso;
    else message = fallback;
    return { ok: false, message: message, code: code, network: network, missing: missing, error: err };
  }
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }
  function pages(build) {
    var rows = [];
    function go(n) { return build().range(n * PAGE, n * PAGE + PAGE - 1).then(function (r) { if (r.error) throw r.error; rows = rows.concat(r.data || []); if ((r.data || []).length === PAGE && n + 1 < MAX_PAGES) return go(n + 1); }); }
    return go(0).then(function () { return rows; });
  }
  function dedupe(rows) {   // mismo criterio que la ficha: apuntes repetidos de verdad (mismo origen, tipo, importe y día)
    var seen = {};
    return rows.filter(function (r) {
      if (!r.source_id) return true;
      var key = [r.account_id, r.source, r.source_id, r.kind, r.signed_amount, r.occurred_on].join('|');
      if (seen[key]) return false; seen[key] = true; return true;
    });
  }
  function condFromRow(r) { return { id: r.id, accountId: r.account_id, validFrom: r.valid_from, maxBalance: r.max_balance == null ? null : Number(r.max_balance), minBalance: r.min_balance == null ? null : Number(r.min_balance), note: r.note || '', createdAt: r.created_at }; }

  /* Movimientos (account_ledger) y condiciones guardadas de una cuenta. { ok, movements, conditions, conditionsMissing } */
  function loadData(accountId) {
    return Promise.resolve().then(function () {
      var c = db();
      return Promise.all([
        pages(function () { return c.from('account_ledger').select('account_id,occurred_on,kind,signed_amount,status,source,source_id').eq('account_id', accountId).order('occurred_on', { ascending: true }); }),
        c.from(COND_TABLE).select(COND_COLS).eq('account_id', accountId).order('valid_from', { ascending: false }).order('created_at', { ascending: false })
      ]);
    }).then(function (r) {
      var cond = [], missing = false;
      if (r[1].error) { var f = fail(r[1].error, MSG.carga); if (f.missing) missing = true; else return f; } else cond = (r[1].data || []).map(condFromRow);
      var mv = dedupe(r[0]).map(function (x) { return { date: x.occurred_on, amount: Number(x.signed_amount), pending: /pend/i.test(String(x.status || '')) }; });
      return { ok: true, movements: mv, conditions: cond, conditionsMissing: missing };
    }).catch(function (e) { return fail(e, MSG.carga); });
  }

  /* Guarda una vigencia de condiciones (values viene de validateCondition). Solo crea; nunca toca movimientos ni tipos. */
  function saveCondition(accountId, v) {
    return Promise.resolve().then(function () {
      return db().from(COND_TABLE).insert({ account_id: accountId, valid_from: v.validFrom, max_balance: v.maxBalance, min_balance: v.minBalance, note: v.note });
    }).then(function (r) { return r.error ? fail(r.error, MSG.guardar) : { ok: true }; }).catch(function (e) { return fail(e, MSG.guardar); });
  }

  global.InterestEstimate = Object.assign({ loadData: loadData, saveCondition: saveCondition }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
