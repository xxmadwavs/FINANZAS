/* Periodo del Dashboard (Inicio): window.DashPeriod. Solo cálculo; no pinta nada ni accede a la red.
   · Tres clases de periodo, guardadas en App.filters('inicio', 'periodo') (se conservan al navegar y al recargar):
       – null      → MES: el mes global de la app (App.period), compartido con las demás secciones.
       – 'anio:AAAA'                     → AÑO natural (solo Inicio).
       – 'rango:AAAA-MM-DD:AAAA-MM-DD'   → PERSONALIZADO, ambos días incluidos (solo Inicio).
   · Atajos: mes actual, mes anterior, año actual, año anterior y personalizado.
   · Flechas: el mes avanza mes a mes, el año año a año y el personalizado un tramo de la misma duración.
   · Periodo anterior equivalente (para comparar): el mes anterior, el año anterior o el tramo de la misma duración justo antes.
   · Agrupación de la gráfica: por días en un mes o en un personalizado de hasta 62 días; por meses en un año o en uno más largo. */
(function (global) {
  'use strict';

  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var ABBR = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
  var DAY = 86400000, MAX_DAYS_DAILY = 62, MAX_YEARS = 10;

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function iso(y, m0, d) { return y + '-' + pad(m0 + 1) + '-' + pad(d); }
  function daysIn(y, m0) { return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate(); }
  function toT(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function fromT(t) { var d = new Date(t); return iso(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
  function addDays(s, n) { return fromT(toT(s) + n * DAY); }
  function span(a, b) { return Math.round((toT(b) - toT(a)) / DAY) + 1; }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function validIso(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2] - 1, d = +m[3];
    if (y < 1900 || y > 2200 || mo < 0 || mo > 11 || d < 1 || d > daysIn(y, mo)) return null;
    return iso(y, mo, d);
  }
  function dayText(s, withYear) { var p = s.split('-'); return +p[2] + ' ' + ABBR[+p[1] - 1] + (withYear === false ? '' : ' ' + p[0]); }
  function rangeText(a, b) { return a.slice(0, 4) === b.slice(0, 4) ? dayText(a, false) + ' – ' + dayText(b) : dayText(a) + ' – ' + dayText(b); }
  function monthKeys(a, b) {
    var out = [], y = +a.slice(0, 4), m = +a.slice(5, 7) - 1, ey = +b.slice(0, 4), em = +b.slice(5, 7) - 1;
    while (y < ey || (y === ey && m <= em)) { out.push(y + '-' + pad(m + 1)); m++; if (m > 11) { m = 0; y++; } }
    return out;
  }
  function monthLabel(y, m0) { return cap(MONTHS[m0]) + ' ' + y; }

  /* Periodo a partir del estado guardado. app = App.period() ({ year, month 0-11 }); today = AAAA-MM-DD. */
  function resolve(state, app, today) {
    var P, s = String(state || ''), m;
    if ((m = /^anio:(\d{4})$/.exec(s)) && +m[1] >= 1900 && +m[1] <= 2200) {
      var y = +m[1];
      P = { kind: 'anio', year: y, from: y + '-01-01', to: y + '-12-31', label: 'Año ' + y, title: 'año ' + y,
            prev: { from: (y - 1) + '-01-01', to: (y - 1) + '-12-31', label: 'Año ' + (y - 1) } };
    } else if ((m = /^rango:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(s)) && validate(m[1], m[2]).ok) {
      var a = m[1], b = m[2], n = span(a, b), pa = addDays(a, -n), pb = addDays(a, -1);
      P = { kind: 'rango', from: a, to: b, label: rangeText(a, b), title: 'del ' + dayText(a) + ' al ' + dayText(b),
            prev: { from: pa, to: pb, label: rangeText(pa, pb) } };
    } else {
      var yy = app.year, mm = app.month, py = mm === 0 ? yy - 1 : yy, pm = mm === 0 ? 11 : mm - 1;
      P = { kind: 'mes', year: yy, month: mm, from: iso(yy, mm, 1), to: iso(yy, mm, daysIn(yy, mm)), label: monthLabel(yy, mm), title: MONTHS[mm] + ' de ' + yy,
            prev: { from: iso(py, pm, 1), to: iso(py, pm, daysIn(py, pm)), label: monthLabel(py, pm) } };
    }
    P.days = span(P.from, P.to);
    P.group = P.kind === 'mes' || (P.kind === 'rango' && P.days <= MAX_DAYS_DAILY) ? 'dia' : 'mes';
    P.months = monthKeys(P.from, P.to);
    P.monthFrom = P.months[0] + '-01';                                                   // meses completos que toca el periodo
    var lk = P.months[P.months.length - 1]; P.monthTo = lk + '-' + pad(daysIn(+lk.slice(0, 4), +lk.slice(5, 7) - 1));
    P.whole = P.from === P.monthFrom && P.to === P.monthTo;
    P.until = P.to < today ? P.to : today;                                                // datos reales: hasta hoy como mucho
    P.started = P.from <= today;
    P.current = P.from <= today && today <= P.to;
    P.key = P.kind + ':' + P.from + ':' + P.to;
    P.preset = presetOf(P, today);
    return P;
  }

  function presets(today) {
    var y = +today.slice(0, 4), m = +today.slice(5, 7) - 1, py = m === 0 ? y - 1 : y, pm = m === 0 ? 11 : m - 1;
    return [
      { id: 'mes-actual', label: 'Mes actual', state: null, app: { year: y, month: m } },
      { id: 'mes-anterior', label: 'Mes anterior', state: null, app: { year: py, month: pm } },
      { id: 'anio-actual', label: 'Año actual', state: 'anio:' + y },
      { id: 'anio-anterior', label: 'Año anterior', state: 'anio:' + (y - 1) }
    ];
  }
  function presetOf(P, today) {
    var hit = null;
    presets(today).forEach(function (p) {
      if (p.state === null ? P.kind === 'mes' && P.year === p.app.year && P.month === p.app.month : P.kind === 'anio' && 'anio:' + P.year === p.state) hit = p.id;
    });
    return hit;
  }

  /* Flecha anterior (dir = −1) o siguiente (+1). Devuelve { state, app? }: app = nuevo mes global (solo para MES). */
  function shift(P, dir) {
    if (P.kind === 'anio') return { state: 'anio:' + (P.year + dir) };
    if (P.kind === 'rango') return { state: 'rango:' + addDays(P.from, dir * P.days) + ':' + addDays(P.to, dir * P.days) };
    var m = P.month + dir, y = P.year + (m < 0 ? -1 : m > 11 ? 1 : 0);
    return { state: null, app: { year: y, month: (m + 12) % 12 } };
  }

  /* Periodo personalizado: fechas AAAA-MM-DD (las de <input type="date">). { ok, from, to, errors: { from?, to? } } */
  function validate(fromRaw, toRaw) {
    var e = {}, a = validIso(fromRaw), b = validIso(toRaw);
    if (!String(fromRaw || '').trim()) e.from = 'Indica la fecha de inicio.'; else if (!a) e.from = 'Fecha no válida.';
    if (!String(toRaw || '').trim()) e.to = 'Indica la fecha de fin.'; else if (!b) e.to = 'Fecha no válida.';
    if (a && b && a > b) e.to = 'La fecha de fin no puede ser anterior a la de inicio.';
    else if (a && b && span(a, b) > MAX_YEARS * 366) e.to = 'El periodo no puede superar ' + MAX_YEARS + ' años.';
    return { ok: !e.from && !e.to, from: a, to: b, errors: e };
  }

  var api = { resolve: resolve, presets: presets, shift: shift, validate: validate, dayText: dayText, rangeText: rangeText, monthKeys: monthKeys, addDays: addDays, span: span,
    MONTHS: MONTHS, ABBR: ABBR, MAX_DAYS_DAILY: MAX_DAYS_DAILY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.DashPeriod = api;
})(typeof window !== 'undefined' ? window : globalThis);
