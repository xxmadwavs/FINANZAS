/* Gráfica «Evolución del patrimonio» (Inicio, bloque principal). Interfaz; el cálculo está en window.WorthHistory.
   · Los datos (cuentas + histórico de saldos de Supabase) los carga inicio-ui.js y llegan con WorthChartUI.update(): aquí no hay consultas.
   · El periodo es el del Dashboard (DashPeriodUI): la agrupación la decide el periodo — por días en un mes o en un personalizado corto,
     por meses en un año o en un personalizado largo — y siempre se compara con el periodo anterior equivalente.
   · Periodo elegido: línea continua blanca (--chart-line). Periodo anterior: línea discontinua gris (--chart-compare), como en la guía de F1.
     Además del color, se distinguen por el trazo y la leyenda.
   · Puntos sin histórico: no se dibujan ni se rellenan (la línea se corta).
   · Valores concretos: al pasar el ratón o el dedo, con las flechas del teclado y en la tabla «Ver los valores». */
(function () {
  'use strict';
  var host = document.getElementById('inicio-worth');
  var W = window.WorthHistory, D = window.Dashboard;
  if (!host || !W || !D) return;
  var VW = 600, VH = 200;
  var data = null, model = null, active = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function money(n) { return D.money(n); }
  function signed(n) { return (n > 0.004 ? '+' : '') + D.money(n); }
  function pct(n) { return (n > 0.04 ? '+' : n < -0.04 ? '−' : '') + Math.abs(n).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %'; }
  function axisMoney(n, step) {
    var dec = step < 1 ? 2 : 0;
    return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('es-ES', { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: 'always' }) + ' €';
  }
  var curP = null;
  function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  // Cómo se nombra un punto: un día («7 dic 2026») o un mes («Noviembre 2026», «Diciembre 2026 (a 7 dic 2026)»)
  function pointText(m, pt) { return m.group === 'mes' ? cap(pt.label.replace(/^Cierre de /, '')) : W.dayText(pt.iso); }

  /* ---------- Escala vertical: 4–5 líneas con valores redondos ---------- */
  function niceStep(span) {
    var raw = span / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  }
  function scale(vals) {
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi - lo < 1) { lo -= 50; hi += 50; }
    var step = niceStep(hi - lo), a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, ticks = [];
    for (var v = a; v <= b + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
    return { lo: a, hi: b, step: step, ticks: ticks };
  }

  /* ---------- Trazos: tramos de puntos seguidos con datos (un hueco corta la línea) ---------- */
  function X(i, n) { return n > 1 ? (i - 1) / (n - 1) * VW : VW / 2; }
  function pathFor(points, n, Y, cls) {
    var out = '', seg = [];
    function flush() {
      if (seg.length === 1) out += '<path class="chart__dot wc-dot ' + cls + '" d="M' + seg[0][0] + ' ' + seg[0][1] + 'h0.01"/>';
      else if (seg.length) out += '<path class="chart__line ' + cls + '" d="' + seg.map(function (p, k) { return (k ? 'L' : 'M') + p[0] + ' ' + p[1]; }).join('') + '"/>';
      seg = [];
    }
    points.forEach(function (p) { if (p.v == null) flush(); else seg.push([X(p.i, n).toFixed(2), Y(p.v).toFixed(2)]); });
    flush();
    return out;
  }

  /* ---------- Bloques ---------- */
  function head() {
    var P = curP;
    return '<div class="chart__head"><h3 id="wc-t">Evolución del patrimonio</h3>' +
      (P ? '<span class="meta">' + esc(P.label) + ' · ' + (P.group === 'mes' ? 'cierre de cada mes' : 'cierre de cada día') + ' · frente a ' + esc(P.prev.label) + '</span>' : '') + '</div>';
  }
  function empty(title, text) {
    return head() + '<div class="empty wc-empty">' + icon('i-reports', 'icon--xl') + '<p><b>' + esc(title) + '</b></p>' + (text ? '<p class="meta">' + text + '</p>' : '') + '</div>';
  }
  function summary(m) {
    var c = m.compare;
    if (!c) return '';
    var closing = function (pt) { return m.group === 'mes' && /^Cierre de /.test(pt.label); };
    var when = closing(c.cur) ? 'Patrimonio al ' + c.cur.label.replace(/^Cierre de /, 'cierre de ') : 'Patrimonio a ' + W.dayText(c.cur.iso) + (c.cur.iso === data.today ? ' (hoy)' : '');
    var prevWhen = c.prev ? (closing(c.prev) ? c.prev.label.replace(/^Cierre de /, 'cierre de ') : W.dayText(c.prev.iso)) : '';
    var delta = c.diff == null ? '<span class="stat__delta">Sin datos de ' + esc(m.prev.label.toLowerCase()) + ' para comparar</span>'
      : '<span class="stat__delta"><span class="amount amount--sm ' + (c.diff > 0.004 ? 'amount--positive' : c.diff < -0.004 ? 'amount--negative' : '') + '">' + esc(signed(c.diff)) + (c.pct == null ? '' : ' (' + esc(pct(c.pct)) + ')') + '</span> frente al ' + esc(prevWhen) + '</span>';
    return '<div class="stat wc-sum"><span class="label">' + esc(when) + '</span><span class="amount amount--lg">' + esc(money(c.cur.v)) + '</span>' + delta + '</div>';
  }
  function xLabels(m) {
    var n = m.n, out = '', idx = [], pts = m.cur.points, years = {};
    pts.forEach(function (p) { years[p.iso.slice(0, 4)] = 1; });
    var multi = Object.keys(years).length > 1;
    if (m.group === 'mes') { var stepM = Math.max(1, Math.ceil(n / 12)); for (var i = 1; i <= n; i += stepM) idx.push(i); }
    else if (m.kind === 'mes') { idx = [1, 8, 15, 22]; if (n - 22 >= 4) idx.push(n); }
    else { var stepD = Math.max(1, Math.ceil((n - 1) / 4)); for (var j = 1; j < n; j += stepD) idx.push(j); if (n - idx[idx.length - 1] >= stepD / 2 || idx.length === 1) idx.push(n); }
    idx.forEach(function (i, k) {
      var pt = pts[i - 1]; if (!pt) return;
      var text = m.group === 'mes' ? W.ABBR[pt.month] + (multi ? ' ' + String(pt.year).slice(2) : '') : m.kind === 'mes' ? String(i) : W.dayText(pt.iso).replace(/ \d{4}$/, '');
      var left = X(i, n) / VW * 100, shift = left < 0.5 ? '0' : left > 99.5 ? '-100%' : '-50%';
      out += '<span class="' + (m.group === 'mes' && idx.length > 6 && k % 2 === 1 ? 'wc-x-odd' : '') + '" style="left:' + left.toFixed(3) + '%;transform:translateX(' + shift + ')">' + esc(text) + '</span>';
    });
    return '<div class="wc-x" aria-hidden="true">' + out + '</div>';
  }
  function tableHtml(m) {
    var rows = '';
    for (var k = 0; k < m.n; k++) {
      var c = m.cur.points[k], p = m.prev.points[k];
      if ((!c || c.v == null) && (!p || p.v == null)) continue;
      var d = c && p && c.v != null && p.v != null ? c.v - p.v : null;
      var head1 = c ? (m.group === 'mes' ? cap(W.MONTHS[c.month]) + ' ' + c.year : m.kind === 'mes' ? String(k + 1) : W.dayText(c.iso)) : m.kind === 'mes' ? String(k + 1) : 'Día ' + (k + 1) + ' (' + W.dayText(p.iso) + ' en el anterior)';
      rows += '<tr><th scope="row">' + esc(head1) + '</th>' +
        '<td class="num">' + (c && c.v != null ? esc(money(c.v)) : '<span class="meta">Sin datos</span>') + '</td>' +
        '<td class="num">' + (p && p.v != null ? esc(money(p.v)) : '<span class="meta">Sin datos</span>') + '</td>' +
        '<td class="num">' + (d == null ? '—' : esc(signed(d))) + '</td></tr>';
    }
    return '<details class="wc-data"><summary>Ver los valores</summary><div class="table-wrap"><table class="table">' +
      '<caption class="visually-hidden">Patrimonio total ' + (m.group === 'mes' ? 'al cierre de cada mes' : 'al cierre de cada día') + ': ' + esc(m.cur.label) + ' frente a ' + esc(m.prev.label) + '</caption>' +
      '<thead><tr><th scope="col">' + (m.group === 'mes' ? 'Mes' : m.kind === 'mes' ? 'Día' : 'Fecha') + '</th><th scope="col" class="num">' + esc(m.cur.label) + '</th><th scope="col" class="num">' + esc(m.prev.label) + '</th><th scope="col" class="num">Diferencia</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div></details>';
  }
  function notes(m) {
    var out = [];
    if (m.group === 'mes') out.push('Cada punto es el patrimonio al cierre del mes; el mes en curso, a día de hoy' + (m.kind === 'rango' ? ', y un mes que el periodo corta, en su último día' : '') + '.');
    else out.push('Cada punto es el patrimonio al cierre del día' + (m.kind === 'rango' ? '; se compara con el mismo número de días justo antes' : '') + '.');
    out.push('Ingresos, gastos e intereses abonados cambian el total; las transferencias entre tus cuentas solo cambian el reparto.');
    var starts = m.start && (m.cur.points.some(function (p) { return p.v == null && p.iso < m.start; }) || m.prev.points.some(function (p) { return p.v == null && p.iso < m.start; }));
    if (starts) out.push('Hay histórico desde el ' + esc(m.startText) + ' (primer día con todas las cuentas activas en seguimiento). Antes no hay datos y no se dibuja nada.');
    else if (!m.hasPrev) out.push(esc(m.prev.label) + ' no tiene histórico.');
    if (m.archived) out.push('Las cuentas archivadas no cuentan, igual que en el patrimonio total.');
    if (m.future) out.push(m.futureNet ? 'El «Patrimonio total» de arriba es el saldo actual y ya incluye ' + esc(signed(m.futureNet)) + ' de movimientos con fecha futura; en la gráfica aparecerán en su fecha.' : 'Los movimientos con fecha futura aparecerán en la gráfica cuando llegue su fecha.');
    return '<p class="meta wc-notes">' + out.join(' ') + '</p>';
  }

  function chart(m) {
    var vals = [];
    [m.cur, m.prev].forEach(function (s) { s.points.forEach(function (p) { if (p.v != null) vals.push(p.v); }); });
    var sc = scale(vals), Y = function (v) { return VH - (v - sc.lo) / (sc.hi - sc.lo) * VH; };
    var grid = sc.ticks.map(function (t) { return '<line x1="0" x2="' + VW + '" y1="' + Y(t).toFixed(2) + '" y2="' + Y(t).toFixed(2) + '"/>'; }).join('');
    var ylab = sc.ticks.map(function (t) { return '<span style="top:' + ((VH - (t - sc.lo) / (sc.hi - sc.lo) * VH) / VH * 100).toFixed(3) + '%">' + esc(axisMoney(t, sc.step)) + '</span>'; }).join('');
    var last = m.compare ? m.compare.cur : null;
    var label = 'Evolución del patrimonio: ' + m.cur.label + ' frente a ' + m.prev.label + '.' +
      (last ? ' Último dato: ' + money(last.v) + (m.compare.diff == null ? '.' : ', ' + signed(m.compare.diff) + ' frente al periodo anterior.') : ' Sin datos en ' + m.cur.label + '.') +
      ' Usa las flechas para recorrer los puntos.';
    var svg = '<svg class="chart__plot" viewBox="0 0 ' + VW + ' ' + VH + '" preserveAspectRatio="none" aria-hidden="true" focusable="false">' +
      '<g class="chart__grid">' + grid + '</g>' + pathFor(m.prev.points, m.n, Y, 'chart__line--compare wc-prev') + pathFor(m.cur.points, m.n, Y, 'wc-cur') +
      (last ? '<path class="chart__dot wc-dot wc-cur" d="M' + X(last.i, m.n).toFixed(2) + ' ' + Y(last.v).toFixed(2) + 'h0.01"/>' : '') + '</svg>';
    model = { m: m, Y: Y };
    return head() + summary(m) +
      '<p class="wc-read" id="wc-read" aria-hidden="true"><span class="meta">Toca la gráfica para ver el valor de cada punto.</span></p>' +
      '<div class="wc-frame"><div class="wc-y" aria-hidden="true">' + ylab + '</div>' +
      '<div class="ov-plot wc-plot" id="wc-plot" tabindex="0" role="img" aria-label="' + esc(label) + '">' + svg +
      '<div class="ov-guide" hidden></div><span class="wc-mark wc-mark--cur" hidden></span><span class="wc-mark wc-mark--prev" hidden></span>' +
      '<div class="chart-tooltip ov-tip" id="wc-tip" role="status" aria-live="polite" hidden></div></div>' + xLabels(m) + '</div>' +
      '<ul class="chart-legend" aria-label="Series de la gráfica"><li class="chart-legend__item wc-key-cur">' + esc(m.cur.label) + '</li>' +
      '<li class="chart-legend__item wc-key-prev">' + esc(m.prev.label) + (m.hasPrev ? '' : ' · sin datos') + '</li></ul>' +
      notes(m) + tableHtml(m);
  }

  /* ---------- Punto activo (ratón, dedo o teclado) ---------- */
  function show(k) {
    if (!model) return;
    var m = model.m, plot = document.getElementById('wc-plot'), tip = document.getElementById('wc-tip');
    if (!plot || !tip) return;
    k = Math.max(0, Math.min(m.n - 1, k)); active = k;
    var c = m.cur.points[k], p = m.prev.points[k], x = X(k + 1, m.n) / VW * 100;
    function line(cls, pt, fallback) {
      return '<span class="chart-legend__item ' + cls + '"><span>' + esc(pt ? (pointText(m, pt)) : fallback) + '</span>' +
        '<span class="amount amount--xs">' + (pt && pt.v != null ? esc(money(pt.v)) : 'Sin datos') + '</span></span>';
    }
    var diff = c && p && c.v != null && p.v != null ? c.v - p.v : null;
    tip.innerHTML = '<span class="meta">Patrimonio total</span>' + line('wc-key-cur', c, (m.group === 'mes' ? 'Mes ' : 'Día ') + (k + 1) + ' · no existe en ' + m.cur.label) + line('wc-key-prev', p, (m.group === 'mes' ? 'Mes ' : 'Día ') + (k + 1) + ' · no existe en ' + m.prev.label) +
      (diff == null ? '' : '<span class="chart-legend__item wc-key-none"><span>Diferencia</span><span class="amount amount--xs">' + esc(signed(diff)) + '</span></span>');
    tip.hidden = false;
    var read = document.getElementById('wc-read');                                                    // móvil: los mismos valores en una franja que no tapa la gráfica
    if (read) read.innerHTML = line('wc-key-cur', c, 'Día ' + (k + 1) + ' · no existe') + line('wc-key-prev', p, 'Día ' + (k + 1) + ' · no existe') +
      (diff == null ? '' : '<span class="chart-legend__item wc-key-none"><span>Diferencia</span><span class="amount amount--xs">' + esc(signed(diff)) + '</span></span>');
    tip.style.left = x + '%'; tip.style.transform = x > 55 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)';
    var g = plot.querySelector('.ov-guide'); g.hidden = false; g.style.left = x + '%';
    [['cur', c], ['prev', p]].forEach(function (s) {
      var el = plot.querySelector('.wc-mark--' + s[0]);
      if (s[1] && s[1].v != null) { el.hidden = false; el.style.left = x + '%'; el.style.top = (model.Y(s[1].v) / VH * 100) + '%'; } else el.hidden = true;
    });
  }
  function hide() {
    var plot = document.getElementById('wc-plot'); if (!plot) return;
    Array.prototype.forEach.call(plot.querySelectorAll('.ov-guide, .ov-tip, .wc-mark'), function (e) { e.hidden = true; });
    var read = document.getElementById('wc-read'); if (read) read.innerHTML = '<span class="meta">Toca la gráfica para ver el valor de cada punto.</span>';
    active = null;
  }
  function fromPointer(e) {
    var plot = document.getElementById('wc-plot'); if (!plot || !model) return;
    var b = plot.getBoundingClientRect(), f = (e.clientX - b.left) / (b.width || 1);
    show(Math.round(f * (model.m.n - 1)));
  }

  /* ---------- Pintado ---------- */
  function render() {
    if (!data) return;
    hide(); model = null;
    var html;
    if (data.error) html = head() + '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span><span class="notice__title">No se ha podido cargar el histórico de saldos</span>' + esc(data.error) + ' <button type="button" class="btn btn--secondary btn--sm" data-wc-retry>Reintentar</button></span></div>';
    else {
      var m = W.build(data.accounts, data.rows, curP, data.today, data.future);
      if (m.status === 'sin_historico') html = empty('Todavía no hay histórico de saldos disponible', esc(data.message || 'Sin el histórico no se puede dibujar la evolución: no se rellena con datos inventados.'));
      else if (m.status === 'sin_cuentas') html = empty('Aún no tienes cuentas activas', 'La evolución aparecerá cuando registres tus cuentas y sus movimientos.');
      else if (m.status === 'sin_inicio') html = empty('Todavía no hay histórico disponible', 'Falta la fecha del saldo inicial de: ' + esc(m.missingStart.join(', ')) + '. Sin ella no se sabe desde cuándo hay datos.');
      else if (!m.hasCur && !m.hasPrev) html = empty('No hay histórico para ' + m.cur.label + ' ni para ' + m.prev.label,
        m.start ? (m.cur.points[0].iso > data.today ? 'Ese periodo todavía no ha llegado. ' : '') + 'El histórico empieza el ' + esc(m.startText) + '.' : '');
      else html = chart(m) + (m.mismatch.length ? '<div class="notice notice--warning">' + icon('i-warning') + '<span>El último saldo del histórico de ' + esc(m.mismatch.join(', ')) + ' no coincide con su saldo actual. Revisa sus movimientos pendientes o con fecha futura.</span></div>' : '');
    }
    host.removeAttribute('aria-busy');
    var open = host.querySelector('.wc-data[open]');
    host.innerHTML = html;
    if (open) { var d = host.querySelector('.wc-data'); if (d) d.open = true; }
  }

  host.addEventListener('click', function (e) {
    if (e.target.closest('[data-wc-retry]')) document.dispatchEvent(new CustomEvent('worthretry'));
  });
  host.addEventListener('pointermove', function (e) { if (e.target.closest && e.target.closest('#wc-plot')) fromPointer(e); });
  host.addEventListener('pointerdown', function (e) { if (e.target.closest && e.target.closest('#wc-plot')) fromPointer(e); });
  host.addEventListener('pointerleave', function (e) { if (e.pointerType !== 'touch') hide(); });   // con el dedo, el valor se queda hasta el siguiente toque
  host.addEventListener('focusout', function (e) { if (e.target.id === 'wc-plot') hide(); });
  host.addEventListener('keydown', function (e) {
    if (e.target.id !== 'wc-plot' || !model) return;
    var n = model.m.n, k = active == null ? (model.m.compare ? model.m.compare.cur.i - 1 : 0) : active;
    var next = { ArrowLeft: k - 1, ArrowRight: k + 1, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) { if (e.key === 'Escape') hide(); return; }
    e.preventDefault(); show(active == null && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') ? k : next);
  });

  window.WorthChartUI = {
    loading: function () { if (data) return; host.setAttribute('aria-busy', 'true'); host.innerHTML = head() + '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando evolución…</div>'; },
    // d = { accounts, rows (null si no hay histórico), message, error, today }
    update: function (d) { data = d; curP = d.P; render(); },
    render: render
  };
})();
