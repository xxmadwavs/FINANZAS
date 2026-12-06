/* Intereses automáticos (F6.4): window.InterestAuto. Genera solo el abono mensual de las cuentas remuneradas cuando se cierra el mes; no pinta nada.
   · Método (el de Trade Republic): interés bruto diario sobre el saldo al cierre de cada día, SIN retención; al acabar el mes se suman los días y
     entonces se resta la retención (19 % por defecto). Lo calcula el motor de estimación (InterestEstimate), que ya trabaja así.
   · El abono se guarda con la fecha del día 1 del mes siguiente (cuando lo ingresa el banco), origin = 'calculado', y crea su ingreso en
     Movimientos para que el saldo cuadre. Al corregirlo con el importe real del extracto pasa a 'abonado_banco' (Interests.update).
   · Solo genera si: la cuenta es remunerada, activa, con abono MENSUAL y fecha de inicio de remuneración; el mes ha terminado y ya ha llegado el día
     del abono; ningún abono (de cualquier origen) toca ese mes; el mes no está en interest_auto_skips (eliminado a mano); y la estimación no tiene
     huecos de saldo ni de tipo. Sin condiciones guardadas (tope/mínimo) SÍ genera, con el saldo total, y lo dice en las observaciones.
   · Solo mira los últimos 3 meses cerrados (y nunca antes del inicio de la remuneración), para no crear de golpe un histórico largo.
   · Nunca lanza: devuelve { ok, created, notes }. notes = motivos por los que un mes no se ha generado (para mostrarlos). */
(function (global) {
  'use strict';

  var LOOKBACK = 3, DEFAULT_WITHHOLDING = 19;
  var BLOCKING = { SIN_SALDO: 1, SIN_TIPO: 1, SIN_INICIO: 1 };   // sin esto el cálculo no es de fiar: no se genera
  var NOTE_TEXT = 'Calculado automáticamente con el tipo guardado y una retención del 19 %. Corrígelo con el importe real de tu extracto.';
  var MSG = {
    sinPeriodicidad: 'Para que los intereses se generen solos, indica en la cuenta que el abono es «Mensual» (Editar cuenta).',
    migracion: 'Falta una actualización de la base de datos para generar los intereses solos. Ejecuta el SQL «F6.4-intereses-automaticos» en Supabase.',
    generico: 'No se han podido generar los intereses automáticamente.'
  };

  /* ---------- Fechas (días enteros, sin horas) ---------- */
  function validIso(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return false;
    var y = +m[1], mo = +m[2], d = +m[3], t = new Date(Date.UTC(y, mo - 1, d));
    return y >= 1900 && y <= 2200 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
  }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function monthStart(key) { return key + '-01'; }
  function monthEnd(key) { var p = key.split('-'); return key + '-' + pad(new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate()); }
  function shiftMonth(key, n) { var p = key.split('-'), t = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1)); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1); }
  function monthName(key) { var p = key.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, 1)).toLocaleDateString('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }); }

  /* Meses cerrados que hay que mirar: del más antiguo al más reciente. Un mes está cerrado cuando ya ha llegado el día 1 del siguiente. */
  function monthsToCheck(interestStart, today) {
    if (!validIso(interestStart) || !validIso(today)) return [];
    var last = shiftMonth(today.slice(0, 7), -1), first = shiftMonth(last, -(LOOKBACK - 1)), from = interestStart.slice(0, 7);
    if (from > first) first = from;
    var out = [];
    for (var k = first; k <= last; k = shiftMonth(k, 1)) out.push(k);
    return out;
  }

  /* ¿Se generan intereses solos en esta cuenta? Devuelve { ok } o { ok: false, silent, message } */
  function eligibility(account) {
    if (!account || account.kind !== 'remunerada' || account.isArchived) return { ok: false, silent: true };
    if (!validIso(account.interestStart)) return { ok: false, silent: true };
    if (!account.interestPayout) return { ok: false, silent: false, message: MSG.sinPeriodicidad };
    if (account.interestPayout !== 'mensual') return { ok: false, silent: true };
    return { ok: true };
  }

  function overlaps(p, start, end) { return p && p.periodStart <= end && p.periodEnd >= start; }

  /* ---------- Plan (lógica pura) ----------
     inp: { account, today, payments, skips: ['AAAA-MM-01'], movements, conditions, withholdingPct, estimate (opcional: InterestEstimate.estimate) }
     Devuelve { create: [values de Interests.validate + origin], notes: [{ month, message }] } */
  function plan(inp) {
    var out = { create: [], notes: [] }, a = inp && inp.account, el = eligibility(a);
    if (!el.ok) { if (!el.silent) out.notes.push({ month: null, message: el.message }); return out; }
    var est = inp.estimate || (global.InterestEstimate && global.InterestEstimate.estimate);
    if (typeof est !== 'function') return out;
    var skips = inp.skips || [], payments = inp.payments || [];

    monthsToCheck(a.interestStart, inp.today).forEach(function (key) {
      var start = monthStart(key), end = monthEnd(key), paidOn = shiftMonth(key, 1) + '-01';
      var pStart = a.interestStart > start ? a.interestStart : start;
      if (pStart > end || paidOn > inp.today) return;
      if (skips.indexOf(start) >= 0) return;
      if (payments.some(function (p) { return overlaps(p, pStart, end); })) return;

      var r = est({ start: pStart, end: end, openingBalance: a.openingBalance, openingDate: a.openingDate, interestStart: a.interestStart,
        movements: inp.movements || [], rates: a.rates || [], conditions: inp.conditions || [], conditionsText: a.conditions,
        withholdingPct: inp.withholdingPct == null ? DEFAULT_WITHHOLDING : inp.withholdingPct, today: inp.today });
      if (!r || !r.ok) { out.notes.push({ month: key, message: 'No se ha generado ' + monthName(key) + ': ' + ((r && r.message) || 'no se pudo calcular') }); return; }
      var blocker = (r.warnings || []).filter(function (w) { return BLOCKING[w.code]; })[0];
      if (blocker || r.status === 'sin_datos') {
        out.notes.push({ month: key, message: 'No se ha generado ' + monthName(key) + ': ' + (blocker ? blocker.message : 'no hay datos suficientes para calcularlo.') });
        return;
      }
      if (!(r.gross > 0) || !(r.net > 0)) return;   // mes sin intereses: no hay nada que abonar (la tabla exige importes positivos)
      out.create.push({ accountId: a.id, paidOn: paidOn, periodStart: pStart, periodEnd: end, gross: r.gross, withholding: r.withholding, net: r.net,
        received: r.net, notes: NOTE_TEXT, origin: 'calculado', requestId: null });
    });
    return out;
  }

  var pure = { MSG: MSG, LOOKBACK: LOOKBACK, monthsToCheck: monthsToCheck, eligibility: eligibility, plan: plan };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.InterestAuto = pure; return; }

  /* ---------- Acceso a datos ---------- */
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error('SUPA_NO_CONFIG'); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }
  function isMissing(err) {
    var code = (err && err.code) || '', m = String((err && err.message) || '');
    return code === 'PGRST202' || code === '42883' || code === 'PGRST205' || code === '42P01' || /interest_auto_skips|p_origin/i.test(m) && /schema cache|does not exist/i.test(m);
  }
  function failure(err) {
    return { ok: false, created: 0, notes: [{ month: null, message: isMissing(err) ? MSG.migracion : MSG.generico }], error: err };
  }

  var running = {};   // una sola ejecución a la vez por cuenta: varias vistas pueden pedirla a la vez
  function run(account, today) {
    var key = account && account.id;
    if (!key) return Promise.resolve({ ok: true, created: 0, notes: [] });
    if (running[key]) return running[key];
    var p = Promise.resolve().then(function () {
      var E = global.InterestEstimate, I = global.Interests, el = eligibility(account);
      if (!el.ok) return { ok: true, created: 0, notes: el.silent ? [] : [{ month: null, message: el.message }] };
      if (!E || !I) return { ok: true, created: 0, notes: [] };
      var t = today || (global.Accounts && global.Accounts.today());
      return Promise.all([
        E.loadData(account.id), I.list(account.id),
        db().from('interest_auto_skips').select('month_start').eq('account_id', account.id)
      ]).then(function (r) {
        if (!r[0].ok || !r[1].ok) return { ok: false, created: 0, notes: [], error: r[0].ok ? r[1] : r[0] };
        if (r[2].error) return failure(r[2].error);   // sin saber qué meses se eliminaron a mano, no se genera nada
        var skips = (r[2].data || []).map(function (x) { return x.month_start; });
        var pl = plan({ account: account, today: t, payments: r[1].data, skips: skips, movements: r[0].movements, conditions: r[0].conditions });
        var created = 0, chain = Promise.resolve({ ok: true });
        pl.create.forEach(function (v) {
          chain = chain.then(function (prev) {
            if (!prev.ok) return prev;
            return db().rpc('register_interest_payment', I.buildParams(v, account.name)).then(function (x) {
              if (!x.error) { created++; return { ok: true }; }
              if (x.error.code === '23505' || /INTEREST_PERIOD_OVERLAP/.test(x.error.message || '')) return { ok: true };   // otra pestaña lo acaba de generar (o ya hay abono de ese mes): no se duplica
              return { ok: false, error: x.error };
            });
          });
        });
        return chain.then(function (last) {
          if (!last.ok) { var f = failure(last.error); f.created = created; return f; }
          return { ok: true, created: created, notes: pl.notes };
        });
      });
    }).catch(failure);
    running[key] = p;
    p.then(function () { delete running[key]; }, function () { delete running[key]; });
    return p;
  }

  global.InterestAuto = Object.assign({ run: run }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
