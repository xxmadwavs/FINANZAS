/* Resumen de remuneración (F6.5): bloque superior de la sección «Intereses». Interfaz; la lógica está en window.RemunerationSummary.
   · Tres bloques que no se mezclan: Rentabilidad configurada · Intereses estimados · Intereses cobrados; y un cuarto que compara estimado y abonado.
   · Todo sale de Supabase: accounts + account_rates (Accounts.list), account_ledger + account_remuneration_conditions (InterestEstimate.loadData),
     interest_payments (InterestHistory.load = solo 'abonado_banco'; aquí aparte los 'calculado') y la vista interest_monthly_totals para verificar.
   · No escribe nada: ni movimientos, ni abonos, ni saldos. Las estimaciones solo se pintan.
   · Reutiliza los componentes de F1 (.card, .table, .chart, .segmented, .badge, .notice) y los estilos de la sección (ih-*). */
(function () {
  'use strict';
  var root = document.getElementById('remuneracion-root');
  var R = window.RemunerationSummary, A = window.Accounts, E = window.InterestEstimate, H = window.InterestHistory, UI = window.UI;
  if (!root || !R || !A || !E || !H) return;

  var SEC = 'intereses', NBSP = ' ', WINDOW = 12;
  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var ABBR = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var st = { loaded: false, seq: 0, data: null, cmp: null, showPairs: 12 };
  var charts = {};

  /* ---------- Formato ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n, sign) { var p = Math.abs(n).toFixed(2).split('.'), neg = n < 0 && Math.abs(n) >= 0.005; return (neg ? '−' : sign && n >= 0.005 ? '+' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function minus(n) { return n > 0 ? '−' + fmt(n) : fmt(n); }
  function money(n, size, cls) { var t = fmt(n), i = t.lastIndexOf(','); return '<span class="amount amount--' + size + (cls ? ' ' + cls : '') + '">' + esc(t.slice(0, i)) + '<span class="amount__decimals">' + esc(t.slice(i)) + '</span></span>'; }
  function rate(n) { return n == null ? '—' : Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + NBSP + '%'; }
  function pct1(n) { var r = Math.round(n * 10) / 10; return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + NBSP + '%'; }
  function dateText(iso) { if (!iso) return '—'; var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function shortDate(iso) { var p = iso.split('-'); return +p[2] + ' ' + ABBR[+p[1] - 1]; }
  function monthLong(k) { var p = k.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
  function monthShort(k) { var p = k.split('-'); return ABBR[+p[1] - 1] + ' ' + p[0]; }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function badge(kind) {
    return kind === 'conf' ? '<span class="badge badge--secondary">Configurado</span>' : kind === 'est' ? '<span class="badge badge--pending">Estimado</span>' : '<span class="badge badge--positive">Dato real</span>';
  }
  function notice(kind, text, role) { var ic = { info: 'i-info', warning: 'i-warning', success: 'i-check', error: 'i-error' }[kind]; return '<p class="notice notice--' + kind + '" role="' + (role || 'status') + '" style="margin:0">' + icon(ic) + '<span>' + text + '</span></p>'; }

  /* ---------- Cuentas (mismo orden y color que la vista general y el histórico) ---------- */
  function sorted(list) {
    var order = (A.initial || []).map(function (d) { return String(d.bank).toLowerCase(); });
    return list.map(function (a, i) { var k = order.indexOf(String(a.bank || '').trim().toLowerCase()); return { a: a, k: k < 0 ? 99 : k, i: i }; })
      .sort(function (x, y) { return x.k - y.k || x.i - y.i; }).map(function (x) { return x.a; });
  }
  function colorOf(id) {
    var act = sorted(st.data.accounts).filter(function (a) { return !a.isArchived; }), i = -1;
    act.forEach(function (a, k) { if (a.id === id) i = k; });
    return i < 0 ? 'c5' : 'c' + (i % 5 + 1);
  }
  function nameOf(id) { var a = st.data.accounts.filter(function (x) { return x.id === id; })[0]; return a ? a.name : 'Cuenta desconocida'; }

  /* ---------- Gráficas (SVG como las del histórico) ---------- */
  var W = 300, HT = 200, TOP = 8;
  function grid() { var g = '', i; for (i = 0; i < 5; i++) { var y = i === 4 ? HT - 1 : i * (HT / 4); g += '<line x1="0" x2="' + W + '" y1="' + y + '" y2="' + y + '"/>'; } return '<g class="chart__grid">' + g + '</g>'; }
  function h(v, max) { return max > 0 ? Math.max(v / max * (HT - TOP), v > 0 ? 1 : 0) : 0; }
  function xLabels(months) {
    var n = months.length, out = '', i;
    function lab(k, y) { var p = k.split('-'); return '<span>' + ABBR[+p[1] - 1] + (y ? '<small>' + p[0].slice(2) + '</small>' : '') + '</span>'; }
    for (i = 0; i < n; i++) out += lab(months[i], i === 0 || months[i].slice(5) === '01');
    return '<div class="chart__x ih-x" aria-hidden="true">' + out + '</div>';
  }
  function plot(id, svg, label, months, tip) {
    charts[id] = { n: months.length, tip: tip };
    return '<div class="ov-plot ih-plot rm-plot" data-chart="' + id + '"><svg class="chart__plot" viewBox="0 0 ' + W + ' ' + HT + '" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' + grid() + svg + '</svg>' +
      '<div class="ov-guide" hidden></div><div class="chart-tooltip ov-tip" role="presentation" hidden></div></div>' + xLabels(months);
  }
  /* series: [{ cls, extra, points: [{ value|null, future }] }] → barras agrupadas por mes */
  function bars(series, n, max) {
    var slot = W / n, k = series.length || 1, bw = Math.max(1, slot * 0.8 / k), out = '';
    series.forEach(function (s, j) {
      s.points.forEach(function (p, i) {
        if (p.value == null || p.value <= 0) return;
        var hh = h(p.value, max);
        out += '<rect class="chart__bar ' + s.cls + (s.extra ? ' ' + s.extra : '') + (p.future ? ' rm-future' : '') + '" x="' + (i * slot + slot * 0.1 + j * bw).toFixed(2) + '" width="' + bw.toFixed(2) + '" y="' + (HT - hh).toFixed(2) + '" height="' + hh.toFixed(2) + '"/>';
      });
    });
    return out;
  }
  /* Líneas escalonadas (tipos de interés): el tipo se mantiene en todo el mes */
  function steps(series, n, max) {
    var slot = W / n, out = '';
    series.forEach(function (s) {
      var d = '', open = false;
      s.points.forEach(function (p, i) {
        if (p.value == null) { open = false; return; }
        var y = (HT - h(p.value, max)).toFixed(2), x0 = (i * slot).toFixed(2), x1 = ((i + 1) * slot).toFixed(2);
        d += (open ? 'L' + x0 + ' ' + y : 'M' + x0 + ' ' + y) + 'L' + x1 + ' ' + y; open = true;
      });
      if (d) out += '<path class="chart__line ' + s.cls + '" d="' + d + '"/>';
    });
    return out;
  }
  function maxOf(series) { var m = 0; series.forEach(function (s) { s.points.forEach(function (p) { if (p.value != null) m = Math.max(m, p.value); }); }); return m; }
  function tipLine(cls, name, value) { return '<span class="chart-legend__item ' + cls + '"><span>' + esc(name) + '</span><span class="amount amount--xs">' + esc(value) + '</span></span>'; }
  function legend(items) { return '<ul class="chart-legend" aria-label="Leyenda">' + items.map(function (x) { return '<li class="chart-legend__item ' + x[0] + '">' + esc(x[1]) + '</li>'; }).join('') + '</ul>'; }

  /* ---------- Cálculo de todo lo que se pinta ---------- */
  function compute() {
    var d = st.data, t = A.today(), months = R.lastMonths(t, WINDOW), out = { today: t, months: months, periods: R.periods(t), accounts: [] };
    var withRows = {}; d.paid.forEach(function (x) { withRows[x.accountId] = true; });
    sorted(d.accounts).filter(function (a) { return a.kind === 'remunerada' && (!a.isArchived || withRows[a.id]); }).forEach(function (a) {
      var ld = d.ledger[a.id], data = ld && ld.ok ? { movements: ld.movements, conditions: ld.conditions } : null, rows = d.paid.filter(function (x) { return x.accountId === a.id; });
      out.accounts.push({
        a: a, cls: colorOf(a.id), dataOk: !!data, dataMsg: ld && !ld.ok ? ld.message : null,
        conf: R.configured(a, data && !ld.conditionsMissing ? data.conditions : null, t),
        est: data && !a.isArchived ? R.estimates(a, data, t, E.estimate) : null,
        estMonths: data && !a.isArchived ? R.monthlyEstimates(a, data, months, t, E.estimate) : null,
        rates: R.rateSeries(a, months, t), rateHistory: R.rateHistory(a),
        received: R.received(rows, months), pending: R.pendingCalculated(d.calc.filter(function (x) { return x.accountId === a.id; })),
        pairs: R.pair(a, data, rows, t, E.estimate)
      });
    });
    out.received = R.received(d.paid, months);
    out.pending = R.pendingCalculated(d.calc);
    out.check = d.server ? R.crossCheck(d.paid, d.server) : null;
    return out;
  }

  /* ---------- 1) Rentabilidad configurada ---------- */
  function confCard(x) {
    var c = x.conf, a = x.a, cond = c.condition;
    function row(label, value) { return '<div class="item-card__foot"><span class="text-secondary">' + label + '</span><span>' + value + '</span></div>'; }
    var limits = !c.conditionsKnown ? '<span class="meta">No disponible</span>' : !cond ? '<span class="badge badge--warning">Sin guardar</span>'
      : (cond.maxBalance == null ? 'Sin tope' : 'Hasta ' + esc(fmt(cond.maxBalance))) + ' · ' + (cond.minBalance == null ? 'sin mínimo' : 'mínimo ' + esc(fmt(cond.minBalance)));
    return '<article class="card item-card ' + x.cls + '" aria-label="' + esc(a.name) + ': rentabilidad configurada"><div class="item-card__head"><span class="icon-box">' + icon('i-account-interest') + '</span>' +
      '<div class="item-card__title"><span class="item-card__name">' + esc(a.name) + '</span><span class="meta">' + (a.isArchived ? 'Archivada' : 'Remunerada') + '</span></div><span class="ih-dot" aria-hidden="true"></span></div>' +
      '<div class="grid grid--2" style="gap:var(--sp-3)"><div class="stat"><span class="label">TIN</span><span class="amount amount--md">' + esc(rate(c.tin)) + '</span></div><div class="stat"><span class="label">TAE</span><span class="amount amount--md">' + esc(c.tae == null ? 'No indicada' : rate(c.tae)) + '</span></div></div>' +
      row('Tipo aplicado desde', c.rateFrom ? esc(dateText(c.rateFrom)) : '<span class="badge badge--warning">Sin tipo vigente</span>') +
      (c.scheduled ? row('Próximo cambio', esc(dateText(c.scheduled.validFrom)) + ' · ' + esc(c.scheduled.tin != null ? 'TIN ' + rate(c.scheduled.tin) : 'TAE ' + rate(c.scheduled.tae))) : '') +
      row('Saldo remunerado', limits + (cond ? ' <span class="meta">(desde ' + esc(dateText(cond.validFrom)) + ')</span>' : '')) +
      row('Abono de intereses', esc(c.payout ? (A.payouts[c.payout] || c.payout) : 'Sin indicar')) +
      row('Inicio de la remuneración', esc(c.interestStart ? dateText(c.interestStart) : 'Sin indicar')) +
      (c.conditionsText ? '<div class="stat"><span class="label">Condiciones (texto)</span><span class="text-secondary">' + esc(c.conditionsText) + '</span><span class="meta">Solo referencia: el cálculo usa el tope y el mínimo guardados.</span></div>' : '') +
      (c.missing.length ? c.missing.map(function (m) { return notice('warning', esc(m)); }).join('') : '') + '</article>';
  }
  function ratesChart(c) {
    var series = c.accounts.map(function (x) { return { id: x.a.id, name: x.a.name, cls: x.cls, points: x.rates }; }), max = maxOf(series);
    if (!max) return '<p class="meta">No hay tipos de interés guardados en los últimos ' + WINDOW + ' meses.</p>';
    var label = 'Tipo de interés configurado por mes: ' + series.map(function (s) { var l = s.points[s.points.length - 1]; return s.name + ' ' + (l.value == null ? 'sin tipo' : l.type + ' ' + rate(l.value)); }).join(', ') + '.';
    return plot('rates', steps(series, c.months.length, max * 1.15), label, c.months, function (i) {
      return '<span class="meta">' + monthLong(c.months[i]) + '</span>' + series.map(function (s) { var p = s.points[i]; return tipLine(s.cls, s.name, p.value == null ? 'Sin tipo' : p.type + ' ' + rate(p.value)); }).join('');
    }) + legend(series.map(function (s) { return [s.cls, s.name]; })) +
      '<p class="meta">Tipo vigente a fin de cada mes (en el mes actual, el de hoy). Se muestra el TIN; si una vigencia solo tiene TAE, se indica.</p>';
  }
  function ratesTable(c) {
    var rows = [];
    c.accounts.forEach(function (x) { x.rateHistory.forEach(function (r) { rows.push({ x: x, r: r }); }); });
    if (!rows.length) return '';
    rows.sort(function (p, q) { return p.r.validFrom < q.r.validFrom ? 1 : p.r.validFrom > q.r.validFrom ? -1 : 0; });
    return '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Histórico de tipos de interés</caption><thead><tr><th scope="col">Desde</th><th scope="col">Cuenta</th><th scope="col" class="num">TIN</th><th scope="col" class="num">TAE</th><th scope="col" class="hide-sm">Estado</th><th scope="col" class="hide-sm">Nota</th></tr></thead><tbody>' +
      rows.map(function (o) {
        return '<tr><td>' + esc(dateText(o.r.validFrom)) + '</td><td><span class="ih-swatch ' + o.x.cls + '" aria-hidden="true"></span>' + esc(o.x.a.name) + '</td><td class="num">' + esc(rate(o.r.tin)) + '</td><td class="num">' + esc(rate(o.r.tae)) + '</td>' +
          '<td class="hide-sm">' + esc((A.rateStateLabels || {})[o.r.state] || '') + '</td><td class="hide-sm text-secondary">' + esc(o.r.note || '') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function confHtml(c) {
    return '<section class="card chart rm-block" aria-labelledby="rm-conf-t"><div class="chart__head"><h3 id="rm-conf-t">Rentabilidad configurada</h3>' + badge('conf') + '</div>' +
      '<p class="meta" style="margin:0">Lo que tienes guardado en cada cuenta: tipo de interés, condiciones y límites. No es dinero.</p>' +
      '<div class="grid ' + (c.accounts.length > 2 ? 'grid--3' : 'grid--2') + '">' + c.accounts.map(confCard).join('') + '</div>' +
      '<div class="chart__head"><h4>Evolución de los tipos configurados</h4><span class="meta">' + esc(monthLong(c.months[0])) + ' – ' + esc(monthLong(c.months[c.months.length - 1])) + '</span></div>' +
      ratesChart(c) + ratesTable(c) + '</section>';
  }

  /* ---------- 2) Intereses estimados ---------- */
  var EST_STATUS = { parcial: ['badge--warning', 'Parcial'], sin_datos: ['badge--secondary', 'Sin datos'] };
  function estCell(r) {
    if (!r) return '<td class="num"><span class="meta">—</span></td>';
    if (!r.ok) return '<td class="num"><span class="badge badge--secondary">No calculable</span></td>';
    if (r.status === 'sin_datos') return '<td class="num"><span class="badge badge--secondary">Sin datos</span></td>';
    var s = EST_STATUS[r.status];
    return '<td class="num"><span class="amount amount--sm">' + esc(fmt(r.gross)) + '</span><span class="meta" style="display:block">neto ' + esc(fmt(r.net)) + '</span>' + (s ? '<span class="badge ' + s[0] + '">' + s[1] + '</span>' : '') + '</td>';
  }
  function estWarnings(x) {
    if (!x.est) return x.a.isArchived ? notice('info', 'Cuenta archivada: no se estima.') : notice('warning', esc(x.dataMsg || 'No se han podido cargar los saldos y condiciones de la cuenta.'));
    var seen = {}, list = [];
    ['mtd', 'month', 'year'].forEach(function (k) {
      var r = x.est[k]; if (!r.ok) { if (!seen[r.message]) { seen[r.message] = 1; list.push(['warning', r.message]); } return; }
      r.warnings.forEach(function (w) { if (w.code === 'FUTURO' || seen[w.code]) return; seen[w.code] = 1; list.push([w.level === 'falta' ? 'warning' : 'info', w.message]); });
    });
    if (!list.length) return '';
    return '<details class="rm-details"><summary><span class="ih-swatch ' + x.cls + '" aria-hidden="true"></span>' + esc(x.a.name) + ': ' + count(list.length, 'aviso', 'avisos') + ' sobre los datos</summary>' +
      list.map(function (w) { return notice(w[0], esc(w[1])); }).join('') + '</details>';
  }
  function estChart(c) {
    var series = c.accounts.filter(function (x) { return x.estMonths; }).map(function (x) { return { name: x.a.name, cls: x.cls, extra: 'rm-est', points: x.estMonths }; }), max = maxOf(series);
    if (!max) return '<p class="meta">No hay datos suficientes para estimar los últimos meses.</p>';
    var label = 'Intereses brutos estimados por mes y cuenta: ' + series.map(function (s) { return s.name + ' ' + s.points.filter(function (p) { return p.value != null; }).map(function (p) { return monthShort(p.key) + ' ' + fmt(p.value); }).join(', '); }).join('; ') + '.';
    return plot('est', bars(series, c.months.length, max), label, c.months, function (i) {
      return '<span class="meta">' + monthLong(c.months[i]) + ' · estimado' + (series[0] && series[0].points[i].future ? ' (incluye proyección)' : '') + '</span>' +
        series.map(function (s) { var p = s.points[i]; return tipLine(s.cls, s.name, p.value == null ? 'Sin datos' : fmt(p.value) + (p.partial ? ' *' : '')); }).join('');
    }) + legend(series.map(function (s) { return [s.cls, s.name]; })) +
      '<p class="meta">Bruto estimado de cada mes natural. Barras con borde discontinuo: estimación. El mes en curso, más claro, incluye días futuros proyectados. * = mes con días sin datos.</p>';
  }
  function estHtml(c) {
    var p = c.periods, tot = { mtd: 0, month: 0, year: 0 }, ok = { mtd: true, month: true, year: true };
    var withEst = c.accounts.filter(function (x) { return x.est; });
    withEst.forEach(function (x) { ['mtd', 'month', 'year'].forEach(function (k) { var r = x.est[k]; if (r.ok && r.status !== 'sin_datos') tot[k] += Math.round(r.gross * 100); else ok[k] = false; }); });
    var head = '<thead><tr><th scope="col">Cuenta</th><th scope="col" class="num">Periodo actual<span class="meta" style="display:block">' + esc(shortDate(p.mtd.start)) + ' – ' + esc(shortDate(p.mtd.end)) + '</span></th>' +
      '<th scope="col" class="num">Mensual<span class="meta" style="display:block">' + esc(monthLong(c.today.slice(0, 7))) + '</span></th><th scope="col" class="num">Anual<span class="meta" style="display:block">' + c.today.slice(0, 4) + '</span></th></tr></thead>';
    var body = c.accounts.map(function (x) {
      return '<tr><td><span class="ih-swatch ' + x.cls + '" aria-hidden="true"></span>' + esc(x.a.name) + '</td>' + (x.est ? estCell(x.est.mtd) + estCell(x.est.month) + estCell(x.est.year) : '<td class="num" colspan="3"><span class="meta">Sin estimación</span></td>') + '</tr>';
    }).join('');
    function tcell(k) { return '<td class="num">' + (withEst.length ? esc(fmt(tot[k] / 100)) + (ok[k] ? '' : ' <span class="meta">(incompleto)</span>') : '—') + '</td>'; }
    var foot = withEst.length > 1 ? '<tfoot><tr><td>Total bruto estimado</td>' + tcell('mtd') + tcell('month') + tcell('year') + '</tr></tfoot>' : '';
    return '<section class="card chart rm-block rm-block--est" aria-labelledby="rm-est-t"><div class="chart__head"><h3 id="rm-est-t">Intereses estimados</h3>' + badge('est') + '</div>' +
      notice('info', '<b>Importes orientativos.</b> Calculados con los tipos, condiciones y saldos guardados. No son dinero recibido, no se guardan y no cambian ningún saldo. Pueden no coincidir con lo que abone el banco.') +
      '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Intereses estimados por cuenta</caption>' + head + '<tbody>' + body + '</tbody>' + foot + '</table></div>' +
      '<p class="meta">Importe grande: bruto estimado; debajo, neto con una retención orientativa del ' + E.DEFAULT_WITHHOLDING + ' %. Mensual y anual incluyen días aún no transcurridos: se proyectan con el saldo y el tipo de hoy.</p>' +
      c.accounts.map(estWarnings).join('') +
      '<div class="chart__head"><h4>Evolución de los intereses estimados</h4><span class="meta">Bruto por mes</span></div>' + estChart(c) + '</section>';
  }

  /* ---------- 3) Intereses cobrados ---------- */
  function receivedHtml(c) {
    var r = c.received, t = r.total, last = r.last;
    function card(cls, label, body, meta) { return '<section class="card item-card ih-card ' + cls + '"><div class="stat"><span class="label">' + label + '</span>' + body + '<span class="meta">' + meta + '</span></div></section>'; }
    var cards = '<div class="grid grid--4">' +
      card('ih-gross', '<span class="ih-key ih-gross" aria-hidden="true"></span>Total bruto cobrado', money(t.gross, 'lg', 'ih-gross'), count(t.count, 'abono', 'abonos')) +
      card('ih-wh', '<span class="ih-key ih-wh" aria-hidden="true"></span>Total retenciones', '<span class="amount amount--lg ih-wh">' + esc(minus(t.withholding)) + '</span>', 'Retenido por el banco') +
      card('ih-net', '<span class="ih-key ih-net" aria-hidden="true"></span>Total neto recibido', money(t.net, 'lg', 'ih-net'), 'Entrado en las cuentas') +
      card('', 'Último abono', last ? money(last.net, 'lg', 'ih-net') : '<span class="amount amount--lg">—</span>', last ? esc(dateText(last.paidOn)) + ' · ' + esc(nameOf(last.accountId)) : 'Sin abonos registrados') + '</div>';
    var accRows = c.accounts.map(function (x) {
      var a = x.received.total, l = x.received.last;
      return '<tr><td><span class="ih-swatch ' + x.cls + '" aria-hidden="true"></span>' + esc(x.a.name) + '</td><td class="num hide-sm">' + a.count + '</td>' +
        (a.count ? '<td class="num amount amount--sm ih-gross">' + esc(fmt(a.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(a.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(a.net)) + '</td>' : '<td class="num ih-nil" colspan="3">Sin abonos</td>') +
        '<td class="hide-sm">' + (l ? esc(dateText(l.paidOn)) + ' · ' + esc(fmt(l.net)) : '—') + '</td></tr>';
    }).join('');
    var accTable = '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Intereses cobrados por cuenta</caption><thead><tr><th scope="col">Cuenta</th><th scope="col" class="num hide-sm">Abonos</th>' +
      '<th scope="col" class="num ih-th ih-gross">Bruto</th><th scope="col" class="num ih-th ih-wh">Retención</th><th scope="col" class="num ih-th ih-net">Neto</th><th scope="col" class="hide-sm">Último abono</th></tr></thead><tbody>' + accRows + '</tbody></table></div>';

    // Evolución: neto por mes y cuenta (también es la comparación entre cuentas)
    var series = c.accounts.map(function (x) { return { name: x.a.name, cls: x.cls, points: x.received.byMonth.map(function (m) { return { key: m.key, value: m.empty ? null : m.net, count: m.count }; }) }; }), max = maxOf(series), chart;
    if (!max) chart = '<p class="meta">No hay abonos registrados en los últimos ' + WINDOW + ' meses.</p>';
    else chart = plot('rec', bars(series, c.months.length, max), 'Neto cobrado por mes y cuenta: ' + series.map(function (s) { return s.name + ' ' + s.points.filter(function (p) { return p.value != null; }).map(function (p) { return monthShort(p.key) + ' ' + fmt(p.value); }).join(', '); }).join('; ') + '.', c.months, function (i) {
      return '<span class="meta">' + monthLong(c.months[i]) + ' · cobrado</span>' + series.map(function (s) { var p = s.points[i]; return tipLine(s.cls, s.name, p.value == null ? 'Sin abonos' : fmt(p.value)); }).join('');
    }) + legend(series.map(function (s) { return [s.cls, s.name + ' · ' + fmt(c.accounts.filter(function (x) { return x.a.name === s.name; })[0].received.byMonth.reduce(function (n, m) { return n + Math.round(m.net * 100); }, 0) / 100) + ' en ' + WINDOW + ' meses']; }));

    var months = r.byMonth.slice().reverse().map(function (m) {
      return '<tr><td>' + esc(monthLong(m.key)) + '</td><td class="num hide-sm">' + m.count + '</td>' + (m.empty ? '<td class="num ih-nil" colspan="3">Sin abonos</td>' :
        '<td class="num amount amount--sm ih-gross">' + esc(fmt(m.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(m.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(m.net)) + '</td>') + '</tr>';
    }).join('');
    var years = r.byYear.slice().reverse().map(function (y) {
      return '<tr><td>' + y.key + '</td><td class="num hide-sm">' + y.count + '</td><td class="num amount amount--sm ih-gross">' + esc(fmt(y.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(y.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(y.net)) + '</td></tr>';
    }).join('');
    var th = '<th scope="col" class="num hide-sm">Abonos</th><th scope="col" class="num ih-th ih-gross">Bruto</th><th scope="col" class="num ih-th ih-wh">Retención</th><th scope="col" class="num ih-th ih-net">Neto</th>';
    var tables = '<div class="fi-hist"><div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Cobrado por mes</caption><thead><tr><th scope="col">Mes</th>' + th + '</tr></thead><tbody>' + months + '</tbody></table></div>' +
      '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Cobrado por año</caption><thead><tr><th scope="col">Año</th>' + th + '</tr></thead><tbody>' + (years || '<tr><td colspan="5" class="ih-nil">Sin abonos</td></tr>') + '</tbody></table></div></div>';

    var pend = c.pending.count ? notice('warning', '<b>' + count(c.pending.count, 'abono calculado', 'abonos calculados') + ' por la web (' + esc(fmt(c.pending.net)) + ' netos) pendiente' + (c.pending.count === 1 ? '' : 's') + ' de confirmar con el extracto.</b> No se suman aquí porque salen de una estimación, aunque ya cuentan en el saldo de la cuenta (crean su ingreso en Movimientos). Corrígelos con el importe real en el histórico para que pasen a cobrados.') : '';
    var chk = !c.check ? notice('info', 'No se ha podido comprobar con los totales de Supabase (vista «interest_monthly_totals», SQL F6.3).')
      : c.check.ok ? notice('success', 'Los totales coinciden con los de Supabase (interest_monthly_totals) y con el histórico de abajo.')
      : notice('error', '<b>Los totales no coinciden con Supabase.</b> ' + c.check.mismatches.slice(0, 6).map(function (m) { return esc(nameOf(m.accountId) + ' · ' + { gross: 'bruto', withholding: 'retención', net: 'neto', count: 'abonos' }[m.field] + ': aquí ' + (m.field === 'count' ? m.app : fmt(m.app)) + ', Supabase ' + (m.field === 'count' ? m.server : fmt(m.server))); }).join(' · '), 'alert');

    return '<section class="card chart rm-block" aria-labelledby="rm-rec-t"><div class="chart__head"><h3 id="rm-rec-t">Intereses cobrados</h3>' + badge('real') + '</div>' +
      '<p class="meta" style="margin:0">Solo los abonos registrados a partir del extracto del banco. Cada abono cuenta en el mes de su fecha de abono.</p>' +
      cards + pend + accTable + '<div class="chart__head"><h4>Evolución de los intereses cobrados</h4><span class="meta">Neto por mes · ' + esc(monthLong(c.months[0])) + ' – ' + esc(monthLong(c.months[c.months.length - 1])) + '</span></div>' +
      chart + tables + chk + '</section>';
  }

  /* ---------- 4) Estimado frente a abonado ---------- */
  function cmpHtml(c) {
    var list = c.accounts.filter(function (x) { return x.pairs.length; });
    var headHtml = '<div class="chart__head"><h3 id="rm-cmp-t">Estimado frente a abonado</h3><span>' + badge('est') + ' ' + badge('real') + '</span></div>';
    if (!list.length) return '<section class="card chart rm-block" aria-labelledby="rm-cmp-t">' + headHtml + '<p class="meta">Cuando haya abonos registrados se compararán aquí con la estimación de su mismo periodo.</p></section>';
    if (!st.cmp || !list.some(function (x) { return x.a.id === st.cmp; })) st.cmp = list[0].a.id;
    var x = list.filter(function (y) { return y.a.id === st.cmp; })[0], tot = R.pairTotals(x.pairs);
    var picker = list.length > 1 ? '<div class="segmented" role="group" aria-label="Cuenta que se compara">' + list.map(function (y) { return '<button type="button" data-rm-acc="' + esc(y.a.id) + '" aria-pressed="' + (y.a.id === st.cmp) + '">' + esc(y.a.name) + '</button>'; }).join('') + '</div>' : '';
    var summary = !tot.count ? notice('info', 'Ningún abono de ' + esc(x.a.name) + ' tiene datos suficientes para estimar su periodo.') :
      '<div class="grid grid--3"><div class="stat"><span class="label">Abonado (bruto)</span>' + money(tot.paid, 'md', 'ih-gross') + '<span class="meta">' + count(tot.count, 'abono comparado', 'abonos comparados') + '</span></div>' +
      '<div class="stat"><span class="label">Estimado (bruto)</span>' + money(tot.estimated, 'md') + '<span class="meta">Mismos periodos' + (tot.partial ? ' · ' + tot.partial + ' parcial' + (tot.partial === 1 ? '' : 'es') : '') + '</span></div>' +
      '<div class="stat"><span class="label">Diferencia (abonado − estimado)</span><span class="amount amount--md">' + esc(fmt(tot.diff, true)) + '</span><span class="meta">' + (tot.diffPct == null ? '' : esc(pct1(tot.diffPct)) + ' sobre lo estimado') + (tot.skipped ? ' · ' + tot.skipped + ' sin comparar' : '') + '</span></div></div>';

    // Gráfica: por mes de fin de periodo, bruto abonado (relleno) y estimado (discontinuo)
    var idx = {}; c.months.forEach(function (k, i) { idx[k] = i; });
    var real = c.months.map(function () { return { value: null }; }), est = c.months.map(function () { return { value: null }; });
    x.pairs.forEach(function (p) {
      var i = idx[p.payment.periodEnd.slice(0, 7)]; if (i == null || !p.comparable) return;
      real[i].value = (real[i].value || 0) + p.payment.gross; est[i].value = (est[i].value || 0) + p.estimate.gross;
    });
    var series = [{ cls: x.cls, points: real }, { cls: x.cls, extra: 'rm-est', points: est }], max = maxOf(series);
    var chart = max ? plot('cmp', bars(series, c.months.length, max), 'Bruto abonado frente a estimado por mes en ' + x.a.name + '.', c.months, function (i) {
      return '<span class="meta">' + monthLong(c.months[i]) + ' · ' + esc(x.a.name) + '</span>' + (real[i].value == null ? '<span class="meta">Sin abonos comparables</span>' :
        tipLine(x.cls, 'Abonado', fmt(real[i].value)) + tipLine(x.cls + ' rm-key-est', 'Estimado', fmt(est[i].value)) + tipLine('', 'Diferencia', fmt(real[i].value - est[i].value, true)));
    }) + legend([[x.cls, 'Abonado (dato real)'], [x.cls + ' rm-key-est', 'Estimado']]) : '<p class="meta">Sin abonos comparables en los últimos ' + WINDOW + ' meses.</p>';

    var shown = x.pairs.slice(0, st.showPairs);
    var rows = shown.map(function (p) {
      var e = p.estimate, pay = p.payment, s = e.ok ? EST_STATUS[e.status] : null;
      return '<tr><td>' + esc(dateText(pay.periodStart)) + ' – ' + esc(dateText(pay.periodEnd)) + '<span class="meta" style="display:block">Abonado el ' + esc(dateText(pay.paidOn)) + '</span></td>' +
        '<td class="num amount amount--sm ih-gross">' + esc(fmt(pay.gross)) + '</td>' +
        (p.comparable ? '<td class="num">' + esc(fmt(e.gross)) + (s ? ' <span class="badge ' + s[0] + '">' + s[1] + '</span>' : '') + '</td><td class="num">' + esc(fmt(p.diffGross, true)) + '</td><td class="num hide-sm">' + (p.diffPct == null ? '—' : esc(pct1(p.diffPct))) + '</td>' +
          '<td class="num hide-sm ih-net">' + esc(fmt(pay.net)) + '</td><td class="num hide-sm">' + esc(fmt(e.net)) + '</td>'
          : '<td class="num ih-nil" colspan="5">No se puede estimar este periodo' + (e.ok ? ': faltan datos (saldo o tipo)' : ': ' + esc(e.message)) + '</td>') + '</tr>';
    }).join('');
    var table = '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Abonos frente a estimación</caption><thead><tr><th scope="col">Periodo</th><th scope="col" class="num">Abonado bruto</th><th scope="col" class="num">Estimado bruto</th><th scope="col" class="num">Diferencia</th><th scope="col" class="num hide-sm">%</th><th scope="col" class="num hide-sm">Neto abonado</th><th scope="col" class="num hide-sm">Neto est.</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      (x.pairs.length > shown.length ? '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-rm-more>Mostrar más abonos</button></div>' : '');

    return '<section class="card chart rm-block" aria-labelledby="rm-cmp-t">' + headHtml + (picker ? '<div class="ov-controls">' + picker + '</div>' : '') + summary + chart + table +
      '<p class="meta">Cada abono se compara con la estimación de su mismo periodo. Que no coincidan es normal: el banco puede usar otra base de días, redondear cada día, aplicar el tipo con otro saldo o retener otro porcentaje (la estimación usa el ' + E.DEFAULT_WITHHOLDING + ' %). La diferencia solo orienta; el dato válido es el abonado.</p></section>';
  }

  /* ---------- Pintado ---------- */
  function render() {
    charts = {};
    var c = compute();
    if (!c.accounts.length) { root.innerHTML = ''; return; }   // sin cuentas remuneradas: el histórico de abajo ya explica qué hacer
    root.innerHTML = '<div class="fi-hist rm"><div class="chart__head"><h2 class="rm-title">Resumen de remuneración</h2><span class="meta">' + esc(c.accounts.map(function (x) { return x.a.name; }).join(' · ')) + ' · datos de Supabase</span></div>' +
      confHtml(c) + estHtml(c) + receivedHtml(c) + cmpHtml(c) +
      '<div class="chart__head"><h2 class="rm-title">Histórico de intereses cobrados</h2><span class="meta">Filtros, comparación entre cuentas y verificación detallada</span></div></div>';
  }
  function loadingHtml() { root.innerHTML = '<div class="card"><div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando el resumen de remuneración…</div></div>'; }
  function errorHtml(msg) {
    root.innerHTML = '<div class="card">' + notice('warning', 'No se ha podido cargar el resumen de remuneración: ' + esc(msg)) + '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-rm-retry>Reintentar</button></div></div>';
  }

  /* ---------- Carga (solo lectura) ---------- */
  function loadCalculated() {
    return Promise.resolve().then(function () {
      if (!window.Supa || !window.Supa.client) return { ok: true, data: [] };
      return window.Supa.client.from('interest_payments').select('account_id,paid_on,period_start,period_end,gross_amount,withholding_amount,net_amount,origin,created_at').eq('origin', R.ORIGIN_CALC).limit(1000)
        .then(function (r) {
          if (r.error) return { ok: true, data: [] };   // sin la migración F6.4 no hay calculados
          return { ok: true, data: (r.data || []).map(function (x) { return { accountId: x.account_id, paidOn: x.paid_on, periodStart: x.period_start, periodEnd: x.period_end, gross: Number(x.gross_amount), withholding: Number(x.withholding_amount), net: Number(x.net_amount), origin: x.origin, createdAt: x.created_at }; }) };
        });
    }).catch(function () { return { ok: true, data: [] }; });
  }
  function load(soft) {
    var my = ++st.seq;
    if (!soft || !st.loaded) loadingHtml();
    return Promise.all([A.list(), H.load(), loadCalculated(), H.loadServerMonthly()]).then(function (r) {
      if (my !== st.seq) return;
      if (!r[0].ok || !r[1].ok) { var bad = !r[0].ok ? r[0] : r[1]; if (soft && st.loaded) return; errorHtml(bad.message || 'error de carga'); return; }
      var rem = r[0].data.filter(function (a) { return a.kind === 'remunerada'; });
      return Promise.all(rem.map(function (a) { return E.loadData(a.id); })).then(function (ld) {
        if (my !== st.seq) return;
        var ledger = {}; rem.forEach(function (a, i) { ledger[a.id] = ld[i]; });
        st.data = { accounts: r[0].data, paid: r[1].data, calc: r[2].data, server: r[3].ok ? r[3].rows : null, ledger: ledger };
        st.loaded = true; render();
      });
    }).catch(function (e) { if (my === st.seq && !(soft && st.loaded)) errorHtml(String((e && e.message) || e)); });
  }

  /* ---------- Eventos ---------- */
  function showTip(p, clientX) {
    var ch = charts[p.dataset.chart], tip = p.querySelector('.ov-tip'), guide = p.querySelector('.ov-guide');
    if (!ch || !tip) return;
    var r = p.getBoundingClientRect(), i = Math.min(ch.n - 1, Math.max(0, Math.floor((clientX - r.left) / (r.width || 1) * ch.n))), x = (i + 0.5) / ch.n * r.width;
    tip.innerHTML = ch.tip(i); tip.hidden = false; guide.hidden = false;
    guide.style.left = x + 'px'; tip.style.left = x + 'px'; tip.style.transform = x > r.width * 0.55 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
  }
  function hideTips() { Array.prototype.forEach.call(root.querySelectorAll('.rm-plot .ov-tip, .rm-plot .ov-guide'), function (e) { e.hidden = true; }); }
  root.addEventListener('pointermove', function (e) { var p = e.target.closest && e.target.closest('.rm-plot'); if (p) showTip(p, e.clientX); else hideTips(); });
  root.addEventListener('pointerdown', function (e) { var p = e.target.closest && e.target.closest('.rm-plot'); if (p) showTip(p, e.clientX); });
  root.addEventListener('pointerleave', hideTips);
  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-rm-acc],[data-rm-more],[data-rm-retry]');
    if (!t) return;
    if (t.hasAttribute('data-rm-retry')) { load(); return; }
    if (t.hasAttribute('data-rm-acc')) { st.cmp = t.dataset.rmAcc; st.showPairs = 12; }
    else st.showPairs += 12;
    render();
    var f = root.querySelector(t.hasAttribute('data-rm-acc') ? '[data-rm-acc="' + st.cmp + '"]' : '[data-rm-more]'); if (f) f.focus();
  });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(true); });
  ['interestschange', 'movementschange', 'accountschange', 'estimateconditionschange'].forEach(function (n) { document.addEventListener(n, function () { if (window.App && App.section() === SEC) load(true); }); });

  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && window.App && App.section() === SEC && !st.seq) load(); });
})();
