/* Histórico de intereses (F6.3): sección «Intereses». Consulta de los intereses REALMENTE cobrados en las cuentas remuneradas (Revolut, Trade Republic y las que se añadan).
   · Datos: window.InterestHistory (tabla interest_payments de Supabase). Aquí solo hay interfaz: nada escrito a mano y ninguna estimación.
     Las estimaciones (F6.2) no se leen en ningún momento: no pueden entrar en ningún total histórico.
   · Los abonos se cargan una vez y los filtros se aplican en el navegador (cambian al instante): periodo (mes, año, fechas o todo) y cuenta.
     Se guardan en App.filters («intereses») y se conservan al cambiar de sección y al recargar.
   · Un abono cuenta en el mes y el año de su fecha de abono. Un mes sin abonos se muestra como «—», no como 0 €.
   · Bruto (blanco), retención (rojo, con signo «−») y neto recibido (verde) se distinguen por color, por texto y por signo.
   · Verificación: al cargar se comparan los totales con los que calcula Postgres (SQL F6.3). Si algo no coincide, se avisa.
   · Reutiliza los componentes de F1 (.card, .table, .chart, .segmented, .badge, .notice, .chip…) y los estados de F2.5. */
(function () {
  'use strict';
  var root = document.getElementById('intereses-root');
  var H = window.InterestHistory, A = window.Accounts, UI = window.UI;
  if (!root || !H || !A || !UI) return;

  var SEC = 'intereses', NBSP = ' ', SHOW = 25, SHOW_MONTHS = 24;
  var MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  var ABBR = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var SCOPES = [['mes', 'Mes'], ['anio', 'Año'], ['rango', 'Fechas'], ['todo', 'Todo']];
  var st = { rows: [], accounts: [], loaded: false, verify: null, shownAbonos: SHOW, shownMonths: SHOW_MONTHS, seq: 0 };
  var charts = {};   // datos de cada gráfica para el cursor / tacto

  /* ---------- Formato y marcado ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function parts(n) { var p = Math.abs(n).toFixed(2).split('.'); return { neg: n < 0 && Math.abs(n) >= 0.005, int: group(p[0]), dec: p[1] }; }
  function fmt(n, sign) { var p = parts(n); return (p.neg ? '−' : sign && n > 0 ? '+' : '') + p.int + ',' + p.dec + NBSP + '€'; }
  function minus(n) { return n > 0 ? '−' + fmt(n) : fmt(n); }                  // retención: siempre con «−» (es lo que se resta del bruto)
  function moneyHtml(text, size, cls) {
    var i = text.lastIndexOf(','), body = text.slice(0, i), dec = text.slice(i);
    return '<span class="amount amount--' + size + (cls ? ' ' + cls : '') + '">' + esc(body) + '<span class="amount__decimals">' + esc(dec) + '</span></span>';
  }
  function money(n, size, cls) { return moneyHtml(fmt(n), size, cls); }
  function moneyMinus(n, size, cls) { return moneyHtml(minus(n), size, cls); }
  function pct(n) { return n.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + NBSP + '%'; }
  function dateText(iso) { var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function monthLong(key) { var p = key.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
  function monthShort(key) { var p = key.split('-'); return ABBR[+p[1] - 1] + ' ' + p[0]; }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function today() { return A.today(); }
  function pk(y, m) { return y + '-' + (m < 9 ? '0' : '') + (m + 1); }          // (año, mes 0-11) → 'AAAA-MM'

  /* ---------- Cuentas ---------- */
  function sortedAccounts() {   // mismo orden que la vista general de Cuentas: las iniciales primero, después por creación
    var order = (A.initial || []).map(function (d) { return String(d.bank).toLowerCase(); });
    return st.accounts.map(function (a, i) { var k = order.indexOf(String(a.bank || '').trim().toLowerCase()); return { a: a, k: k < 0 ? 99 : k, i: i }; })
      .sort(function (x, y) { return x.k - y.k || x.i - y.i; }).map(function (x) { return x.a; });
  }
  // Mismo color que tiene la cuenta en la vista general de Cuentas (según su posición entre las cuentas activas)
  function colorOf(id) {
    var act = sortedAccounts().filter(function (a) { return !a.isArchived; }), i = -1;
    act.forEach(function (a, k) { if (a.id === id) i = k; });
    return i < 0 ? 'c5' : 'c' + (i % 5 + 1);
  }
  function nameOf(id) { var a = st.accounts.filter(function (x) { return x.id === id; })[0]; return a ? a.name : 'Cuenta desconocida'; }
  function remunerated() { return sortedAccounts().filter(function (a) { return a.kind === 'remunerada'; }); }
  function accountChoices() {   // las remuneradas activas y las archivadas que tengan abonos
    var withRows = {}; st.rows.forEach(function (r) { withRows[r.accountId] = true; });
    return remunerated().filter(function (a) { return !a.isArchived || withRows[a.id]; });
  }

  /* ---------- Filtros guardados ---------- */
  function mode() { var a = App.filters.get(SEC, 'ambito'); return a === 'anio' || a === 'rango' || a === 'todo' ? a : 'mes'; }
  function year() { var y = Number(App.filters.get(SEC, 'anio')); return y >= 1900 && y <= 2200 ? y : App.period().year; }
  function accountId() { var id = App.filters.get(SEC, 'cuenta'); return id && accountChoices().some(function (a) { return a.id === id; }) ? id : null; }
  function measure() { return App.filters.get(SEC, 'medida') === 'net' ? 'net' : 'gross'; }
  function view() { return App.filters.get(SEC, 'vista') === 'acumulado' ? 'acumulado' : 'mensual'; }
  function range() {
    var m = mode(), p = App.period(), g = App.filters.get(SEC);
    return H.periodRange({ scope: m, year: m === 'mes' ? p.year : year(), month: p.month, from: g.desde, to: g.hasta });
  }

  /* Todo lo que se pinta sale de aquí, calculado una sola vez por pintado. */
  function compute() {
    var m = mode(), r = range(), acc = accountId(), t = today();
    var inPeriod = H.filter(st.rows, { from: r.from, to: r.to });                               // todas las cuentas, en el periodo
    var scoped = acc ? inPeriod.filter(function (x) { return x.accountId === acc; }) : inPeriod; // la cuenta elegida, en el periodo
    var ofAccount = acc ? st.rows.filter(function (x) { return x.accountId === acc; }) : st.rows;   // la cuenta elegida, sin periodo (anual y acumulado)
    var winScoped = H.monthWindow(r, m, ofAccount, t), winAll = H.monthWindow(r, m, st.rows, t);
    var monthRows = winScoped.length ? H.filter(ofAccount, { from: H.monthStart(winScoped[0]), to: H.monthEnd(winScoped[winScoped.length - 1]) }) : [];
    return {
      mode: m, range: r, accountId: acc, inPeriod: inPeriod, scoped: scoped, ofAccount: ofAccount,
      total: H.sum(scoped), months: winScoped.length ? H.byMonth(monthRows, winScoped[0], winScoped[winScoped.length - 1]) : [],
      years: H.byYear(ofAccount), all: H.sum(ofAccount), bounds: H.bounds(ofAccount),
      entries: H.byAccount(inPeriod, sortedAccounts()), winAll: winAll
    };
  }
  function periodText(c) {
    var m = c.mode, p = App.period();
    var txt = m === 'mes' ? MONTHS[p.month] + ' ' + p.year : m === 'anio' ? 'Año ' + year() : m === 'todo' ? 'Todo el historial'
      : c.range.from && c.range.to ? dateText(c.range.from) + ' – ' + dateText(c.range.to) : c.range.from ? 'Desde el ' + dateText(c.range.from) : c.range.to ? 'Hasta el ' + dateText(c.range.to) : 'Todo el historial';
    return txt + (c.accountId ? ' · ' + nameOf(c.accountId) : '');
  }

  /* ---------- Filtros (pintado) ---------- */
  function opt(value, label, sel) { return '<option value="' + esc(value) + '"' + (sel ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function fld(id, label, control, cls) { return '<div class="field' + (cls ? ' ' + cls : '') + '"><label class="label" for="' + id + '">' + label + '</label>' + control + '</div>'; }
  function yearOptions(sel) {
    var cur = new Date().getFullYear(), b = H.bounds(st.rows), lo = Math.min(cur, b ? +b.first.slice(0, 4) : cur, sel), hi = Math.max(cur, b ? +b.last.slice(0, 4) : cur, sel), list = [], y;
    for (y = hi; y >= lo; y--) list.push(y);
    return list.map(function (n) { return opt(n, n, n === sel); }).join('');
  }
  function seg(label, items, current, attr) {
    return '<div class="segmented" role="group" aria-label="' + label + '">' + items.map(function (o) {
      return '<button type="button" ' + attr + '="' + o[0] + '" aria-pressed="' + (current === o[0]) + '"' + (o[0] === 'todo' ? ' aria-label="Todo el historial"' : '') + '>' + o[1] + '</button>';
    }).join('') + '</div>';
  }
  function setError(input, msg) {
    var id = input.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg);
    input.closest('.field').appendChild(s);
  }
  function tags(c) {
    var t = [], m = c.mode;
    if (m === 'anio') t.push({ k: 'periodo', text: 'Año: ' + year() });
    else if (m === 'todo') t.push({ k: 'periodo', text: 'Todo el historial' });
    else if (m === 'rango') t.push({ k: 'periodo', text: c.range.from || c.range.to ? 'Fechas: ' + (c.range.from && c.range.to ? dateText(c.range.from) + ' – ' + dateText(c.range.to) : c.range.from ? 'desde ' + dateText(c.range.from) : 'hasta ' + dateText(c.range.to)) : 'Fechas sin definir' });
    if (c.accountId) t.push({ k: 'cuenta', text: 'Cuenta: ' + nameOf(c.accountId) });
    return t;
  }
  function renderFilters() {
    var m = mode(), p = App.period(), g = App.filters.get(SEC), r = range(), acc = accountId(), period = '';
    if (m === 'mes') period = fld('ih-f-month', 'Mes', '<select class="select" id="ih-f-month">' + MONTHS.map(function (n, i) { return opt(i, n, i === p.month); }).join('') + '</select>') + fld('ih-f-year', 'Año', '<select class="select" id="ih-f-year">' + yearOptions(p.year) + '</select>');
    else if (m === 'anio') period = fld('ih-f-year', 'Año', '<select class="select" id="ih-f-year">' + yearOptions(year()) + '</select>');
    else if (m === 'rango') period = fld('ih-f-from', 'Desde', '<input class="input" id="ih-f-from" type="date" value="' + esc(g.desde || '') + '"' + (r.to ? ' max="' + r.to + '"' : '') + '>') +
      fld('ih-f-to', 'Hasta', '<input class="input" id="ih-f-to" type="date" value="' + esc(g.hasta || '') + '"' + (r.from ? ' min="' + r.from + '"' : '') + '>');
    var accounts = fld('ih-f-acc', 'Cuenta remunerada', '<select class="select" id="ih-f-acc">' + opt('', 'Todas las cuentas', !acc) + accountChoices().map(function (a) { return opt(a.id, a.name + (a.isArchived ? ' (archivada)' : ''), a.id === acc); }).join('') + '</select>');
    $('ih-top').innerHTML = '<div class="mv-bar">' + seg('Periodo', SCOPES, m, 'data-ih-scope') +
      (window.InterestsUI ? '<button type="button" class="btn btn--secondary btn--sm" data-int-new style="margin-left:auto">' + icon('i-plus') + '<span class="btn__label">Registrar intereses</span></button>' : '') + '</div>' +
      '<div class="fi-filters">' + period + accounts + '</div><div id="ih-active" class="mv-tags" role="group" aria-label="Filtros activos"></div>';
    var e = H.periodRange({ scope: m, year: year(), month: p.month, from: g.desde, to: g.hasta }).errors;
    ['from', 'to'].forEach(function (k) { var el = $('ih-f-' + k); if (el) setError(el, e[k] || ''); });
    renderActive();
  }
  function renderActive() {
    var t = tags({ mode: mode(), range: range(), accountId: accountId() }), el = $('ih-active');
    if (!el) return;
    el.innerHTML = t.length ? '<span class="meta">Filtros activos:</span>' + t.map(function (x) {
      return '<button type="button" class="chip mv-tag" data-ih-remove="' + x.k + '" aria-label="Quitar filtro: ' + esc(x.text) + '">' + esc(x.text) + icon('i-close', 'icon--xs') + '</button>';
    }).join('') + '<button type="button" class="btn btn--ghost btn--sm" data-ih-clear>Limpiar filtros</button>' : '<span class="meta">Sin filtros activos.</span>';
  }

  /* ---------- Gráficas (SVG con los componentes de F1) ---------- */
  var W = 300, HT = 200, TOP = 8;
  function gridSvg() { var g = '', i; for (i = 0; i < 5; i++) { var y = i === 4 ? HT - 1 : i * (HT / 4); g += '<line x1="0" x2="' + W + '" y1="' + y + '" y2="' + y + '"/>'; } return '<g class="chart__grid">' + g + '</g>'; }
  function hOf(c, maxC) { return maxC > 0 ? Math.max(c / maxC * (HT - TOP), c > 0 ? 1 : 0) : 0; }
  function xLabels(months) {
    var n = months.length, out = '', i, prevYear = null, cross = months.length && months[0].slice(0, 4) !== months[n - 1].slice(0, 4);
    function label(k, withYear) { var p = k.split('-'); return '<span>' + ABBR[+p[1] - 1] + (withYear ? '<small>' + p[0].slice(2) + '</small>' : '') + '</span>'; }
    if (n <= 12) { for (i = 0; i < n; i++) { var y = months[i].slice(0, 4); out += label(months[i], i === 0 || (cross && y !== prevYear)); prevYear = y; } }
    else { var L = 5; for (i = 0; i < L; i++) out += label(months[Math.round(i * (n - 1) / (L - 1))], true); }
    return '<div class="chart__x ih-x" aria-hidden="true">' + out + '</div>';
  }
  function plotHtml(id, svg, label, months, tip) {
    charts[id] = { months: months, tip: tip };
    return '<div class="ov-plot ih-plot" data-chart="' + id + '"><svg class="chart__plot" viewBox="0 0 ' + W + ' ' + HT + '" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' + gridSvg() + svg + '</svg>' +
      '<div class="ov-guide" hidden></div><div class="chart-tooltip ov-tip" role="presentation" hidden></div></div>' + xLabels(months);
  }
  // Barras apiladas: neto (verde) + retención (rojo) = bruto. Solo los meses con abonos tienen barra.
  function stackSvg(months, maxC, selKey) {
    var n = months.length, slot = W / n, bw = Math.max(1, slot * 0.66), out = '';
    months.forEach(function (m, i) {
      if (m.empty) return;
      var x = (i * slot + (slot - bw) / 2).toFixed(2), hn = hOf(m._c.net, maxC), hw = hOf(m._c.withholding, maxC), dim = selKey && m.key !== selKey ? ' ih-dim' : '';
      out += '<rect class="chart__bar ih-net' + dim + '" x="' + x + '" width="' + bw.toFixed(2) + '" y="' + (HT - hn).toFixed(2) + '" height="' + hn.toFixed(2) + '"/>';
      if (hw > 0) out += '<rect class="chart__bar ih-wh' + dim + '" x="' + x + '" width="' + bw.toFixed(2) + '" y="' + (HT - hn - hw).toFixed(2) + '" height="' + hw.toFixed(2) + '"/>';
    });
    return out;
  }
  // Barras agrupadas: una por cuenta y mes
  function groupedSvg(series, n, maxC) {
    var slot = W / n, k = series.length, bw = Math.max(1, slot * 0.8 / k), out = '';
    series.forEach(function (s, j) {
      s.points.forEach(function (p, i) {
        if (p.value == null) return;
        var h = hOf(Math.round(p.value * 100), maxC);
        out += '<rect class="chart__bar ' + s.cls + '" x="' + (i * slot + slot * 0.1 + j * bw).toFixed(2) + '" width="' + bw.toFixed(2) + '" y="' + (HT - h).toFixed(2) + '" height="' + h.toFixed(2) + '"/>';
      });
    });
    return out;
  }
  // Líneas del acumulado: una por cuenta, solo desde su primer abono (antes no hay nada que dibujar)
  function linesSvg(series, n, maxC) {
    var slot = W / n, out = '';
    function X(i) { return ((i + 0.5) * slot).toFixed(2); }
    function Y(v) { return (HT - hOf(Math.round(v * 100), maxC)).toFixed(2); }
    series.forEach(function (s) {
      var seg = [], segs = [];
      s.points.forEach(function (p, i) { if (p.value == null) { if (seg.length) segs.push(seg); seg = []; } else seg.push(i); });
      if (seg.length) segs.push(seg);
      segs.forEach(function (ix) {
        if (ix.length === 1) { out += '<path class="chart__dot ' + s.cls + '" d="M' + X(ix[0]) + ' ' + Y(s.points[ix[0]].value) + 'h0.01"/>'; return; }
        out += '<path class="chart__line ' + s.cls + '" d="' + ix.map(function (i, k) { return (k ? 'L' : 'M') + X(i) + ' ' + Y(s.points[i].value); }).join('') + '"/>';
      });
    });
    return out;
  }

  /* ---------- Bloques ---------- */
  function keyed(cls, text) { return '<span class="ih-key ' + cls + '" aria-hidden="true"></span>' + text; }
  function emptyBlock(title, text, extra) {
    return '<div class="empty empty--compact">' + icon('i-interest', 'icon--xl') + '<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>' + (extra || '') + '</div>';
  }

  function summaryHtml(c) {
    var t = c.total, last = H.bounds(c.scoped);
    function card(cls, id, label, body, meta) {
      return '<section class="card item-card ih-card ' + cls + '" aria-labelledby="' + id + '"><div class="stat"><span class="label" id="' + id + '">' + label + '</span>' + body + '<span class="meta">' + meta + '</span></div></section>';
    }
    return '<div class="grid grid--4" role="group" aria-label="Resumen de ' + esc(periodText(c)) + '">' +
      card('ih-gross', 'ih-k-g', keyed('ih-gross', 'Intereses brutos'), money(t.gross, 'lg', 'ih-gross'), 'Antes de retenciones') +
      card('ih-wh', 'ih-k-w', keyed('ih-wh', 'Retenciones fiscales'), moneyMinus(t.withholding, 'lg', 'ih-wh'), 'Retenido por el banco') +
      card('ih-net', 'ih-k-n', keyed('ih-net', 'Intereses netos'), money(t.net, 'lg', 'ih-net'), 'Recibido en la cuenta') +
      card('', 'ih-k-c', 'Número de abonos', '<span class="amount amount--lg">' + t.count + '</span>', last ? 'Último abono: ' + esc(dateText(last.last)) : '') + '</div>';
  }

  /* --- Evolución mensual: gráfica + tabla --- */
  function monthlyHtml(c) {
    var months = c.months, withData = months.filter(function (m) { return !m.empty; });
    if (!withData.length) return '';
    var maxC = Math.max.apply(null, withData.map(function (m) { return m._c.gross; })), sel = c.mode === 'mes' ? pk(App.period().year, App.period().month) : null;
    var label = 'Intereses por mes de ' + monthLong(months[0].key) + ' a ' + monthLong(months[months.length - 1].key) + ': ' + withData.map(function (m) { return monthShort(m.key) + ' ' + fmt(m.net) + ' netos'; }).join(', ') + '.';
    var chart = plotHtml('evo', stackSvg(months, maxC, sel), label, months.map(function (m) { return m.key; }), function (i) {
      var m = months[i];
      return '<span class="meta">' + monthLong(m.key) + '</span>' + (m.empty ? '<span class="meta">Sin abonos registrados</span>' :
        tipLine('ih-gross', 'Bruto', fmt(m.gross)) + tipLine('ih-wh', 'Retención', minus(m.withholding)) + tipLine('ih-net', 'Neto', fmt(m.net)) + '<span class="meta">' + count(m.count, 'abono', 'abonos') + '</span>');
    });
    var legend = '<ul class="chart-legend" aria-label="Leyenda"><li class="chart-legend__item ih-net">Neto recibido</li><li class="chart-legend__item ih-wh">Retención</li><li class="chart-legend__item"><span class="meta">Neto + retención = bruto (altura total de la barra)</span></li></ul>';
    var rows = months.slice().reverse(), shown = rows.slice(0, st.shownMonths), t = H.sum(months.filter(function (m) { return !m.empty; }).map(function (m) { return { gross: m.gross, withholding: m.withholding, net: m.net }; }));
    var body = shown.map(function (m) {
      var cur = m.key === sel ? ' aria-current="true" class="ih-current"' : '';
      return '<tr' + cur + '><td>' + esc(monthLong(m.key)) + '</td><td class="num hide-sm">' + m.count + '</td>' +
        (m.empty ? '<td class="num ih-nil" colspan="3">Sin abonos</td>' : '<td class="num amount amount--sm ih-gross">' + esc(fmt(m.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(m.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(m.net)) + '</td>') + '</tr>';
    }).join('');
    var foot = '<tr><td>Total mostrado</td><td class="num hide-sm">' + withData.reduce(function (a, m) { return a + m.count; }, 0) + '</td><td class="num amount amount--sm ih-gross">' + esc(fmt(t.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(t.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(t.net)) + '</td></tr>';
    return '<section class="card chart" aria-labelledby="ih-m-t"><div class="chart__head"><h3 id="ih-m-t">Evolución mensual</h3><span class="meta">' + esc(monthLong(months[0].key)) + ' – ' + esc(monthLong(months[months.length - 1].key)) + (c.accountId ? ' · ' + esc(nameOf(c.accountId)) : '') + '</span></div>' +
      chart + legend +
      '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Totales por mes</caption><thead><tr><th scope="col">Mes</th><th scope="col" class="num hide-sm">Abonos</th>' + thead() + '</tr></thead><tbody>' + body + '</tbody><tfoot>' + foot + '</tfoot></table></div>' +
      (rows.length > shown.length ? '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-ih-more-months>Mostrar más meses</button></div>' : '') +
      '<p class="meta">Cada abono cuenta en el mes en que el banco lo ingresó. «Sin abonos» = no hay ningún abono registrado ese mes.</p></section>';
  }
  function thead() {
    return '<th scope="col" class="num ih-th ih-gross">Bruto</th><th scope="col" class="num ih-th ih-wh">Retención</th><th scope="col" class="num ih-th ih-net">Neto</th>';
  }
  function tipLine(cls, name, value) { return '<span class="chart-legend__item ' + cls + '"><span>' + name + '</span><span class="amount amount--xs">' + esc(value) + '</span></span>'; }

  /* --- Total anual y total acumulado --- */
  function annualHtml(c) {
    var selYear = c.mode === 'mes' ? App.period().year : c.mode === 'anio' ? year() : null;
    var rows = c.years.slice().reverse().map(function (y) {
      return '<tr' + (+y.key === selYear ? ' aria-current="true" class="ih-current"' : '') + '><td>' + y.key + '</td><td class="num hide-sm">' + y.count + '</td><td class="num amount amount--sm ih-gross">' + esc(fmt(y.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(y.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(y.net)) + '</td></tr>';
    }).join('');
    var a = c.all;
    return '<section class="card chart" aria-labelledby="ih-y-t"><div class="chart__head"><h3 id="ih-y-t">Total anual</h3><span class="meta">' + (c.accountId ? esc(nameOf(c.accountId)) + ' · ' : '') + 'No depende del periodo elegido</span></div>' +
      '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Totales por año</caption><thead><tr><th scope="col">Año</th><th scope="col" class="num hide-sm">Abonos</th>' + thead() + '</tr></thead><tbody>' + rows + '</tbody>' +
      '<tfoot><tr><td>Acumulado</td><td class="num hide-sm">' + a.count + '</td><td class="num amount amount--sm ih-gross">' + esc(fmt(a.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(a.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(a.net)) + '</td></tr></tfoot></table></div></section>';
  }
  function accumulatedHtml(c) {
    var a = c.all, b = c.bounds;
    function line(cls, l, v) { return '<div class="item-card__foot"><span>' + keyed(cls, l) + '</span>' + v + '</div>'; }
    return '<section class="card item-card" aria-labelledby="ih-a-t"><div class="stat"><span class="label" id="ih-a-t">Total acumulado</span>' + money(a.net, 'hero', 'ih-net') +
      '<span class="meta">Neto recibido desde el primer registro' + (b ? ' (' + esc(dateText(b.first)) + ')' : '') + '</span></div>' +
      line('ih-gross', 'Bruto', money(a.gross, 'sm', 'ih-gross')) + line('ih-wh', 'Retenciones', moneyMinus(a.withholding, 'sm', 'ih-wh')) +
      '<div class="item-card__foot"><span>Abonos</span><span class="text-secondary">' + a.count + '</span></div>' +
      (c.accountId ? '<span class="meta">Cuenta: ' + esc(nameOf(c.accountId)) + '</span>' : '') + '<span class="meta">Suma de todos los abonos registrados; no depende del periodo.</span></section>';
  }

  /* --- Por cuenta --- */
  function accountsHtml(c) {
    var entries = c.entries, win = c.winAll;
    if (!entries.length) return '';
    var ctx = H.byAccount(st.rows, sortedAccounts()), series = H.seriesByAccount(ctx, win, 'net', false), maxC = 0;   // la gráfica enseña el contexto (p. ej. el año del mes elegido)
    series.forEach(function (s) { s.points.forEach(function (p) { if (p.value != null) maxC = Math.max(maxC, Math.round(p.value * 100)); }); });
    var cards = entries.map(function (e, i) {
      var cls = colorOf(e.id), last = H.bounds(e.rows), has = e.count > 0, body;
      if (!has) {
        var ever = st.rows.some(function (r) { return r.accountId === e.id; });
        body = '<div class="empty empty--compact" style="padding:var(--sp-4) 0;border:0">' + '<p>' + (ever ? 'Sin abonos en este periodo.' : 'Todavía no hay intereses registrados en esta cuenta.') + '</p>' +
          (!ever && window.InterestsUI && st.accounts.some(function (a) { return a.id === e.id && !a.isArchived; }) ? '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-int-new="' + esc(e.id) + '">Registrar intereses</button></div>' : '') + '</div>';
      } else {
        var s = series.filter(function (x) { return x.id === e.id; })[0], mini = '', n = win.length, slot = W / n, bw = Math.max(1, slot * 0.66);
        s.points.forEach(function (p, k) { if (p.value == null) return; var h = hOf(Math.round(p.value * 100), maxC); mini += '<rect class="chart__bar ih-net" x="' + (k * slot + (slot - bw) / 2).toFixed(2) + '" width="' + bw.toFixed(2) + '" y="' + (HT - h).toFixed(2) + '" height="' + h.toFixed(2) + '"/>'; });
        var id = 'acc' + i;
        body = '<div class="item-card" style="gap:var(--sp-2)">' + line3(e) + '</div>' +
          '<div class="item-card" style="gap:var(--sp-2)"><span class="meta">Neto por mes</span>' + plotHtml(id, mini, 'Neto recibido por mes en ' + e.name + ': ' + s.points.filter(function (p) { return p.value != null; }).map(function (p) { return monthShort(p.key) + ' ' + fmt(p.value); }).join(', ') + '.', win, function (k) {
            var p = s.points[k]; return '<span class="meta">' + monthLong(p.key) + '</span>' + (p.value == null ? '<span class="meta">Sin abonos registrados</span>' : tipLine('ih-net', 'Neto', fmt(p.value)) + '<span class="meta">' + count(p.count, 'abono', 'abonos') + '</span>');
          }) + '</div>' + (last ? '<span class="meta">Último abono: ' + esc(dateText(last.last)) + '</span>' : '');
      }
      return '<article class="card item-card ' + cls + (c.accountId === e.id ? ' ih-selected' : '') + '" aria-label="' + esc(e.name) + '"><div class="item-card__head"><span class="icon-box">' + icon('i-account-interest') + '</span>' +
        '<div class="item-card__title"><span class="item-card__name">' + esc(e.name) + '</span><span class="meta">' + (has ? count(e.count, 'abono', 'abonos') : 'Sin abonos') + '</span></div><span class="ih-dot" aria-hidden="true"></span></div>' + body + '</article>';
    }).join('');
    return '<section aria-labelledby="ih-c-t" class="fi-hist"><div class="chart__head"><h3 id="ih-c-t">Por cuenta</h3><span class="meta">' + esc(periodText({ mode: c.mode, range: c.range, accountId: null })) + ' · todas las cuentas remuneradas</span></div>' +
      '<div class="grid ' + (entries.length > 2 ? 'grid--3' : 'grid--2') + '">' + cards + '</div></section>';
  }
  function line3(e) {
    function l(cls, label, v) { return '<div class="item-card__foot"><span>' + keyed(cls, label) + '</span>' + v + '</div>'; }
    return l('ih-gross', 'Bruto cobrado', money(e.gross, 'sm', 'ih-gross')) + l('ih-wh', 'Retenciones', moneyMinus(e.withholding, 'sm', 'ih-wh')) + l('ih-net', 'Neto recibido', money(e.net, 'sm', 'ih-net'));
  }

  /* --- Comparación --- */
  function compareHtml(c) {
    var cmp = H.compare(c.entries, measure()), m = measure(), word = m === 'net' ? 'neto' : 'bruto';
    var head = '<div class="chart__head"><h3 id="ih-cmp-t">Comparación entre cuentas</h3><div class="ov-controls">' + seg('Comparar por', [['gross', 'Bruto'], ['net', 'Neto']], m, 'data-ih-measure') + '</div></div>';
    if (cmp.status === 'empty') return '<section class="card chart" aria-labelledby="ih-cmp-t">' + head + emptyBlock('Sin datos que comparar', 'No hay intereses registrados en este periodo en ninguna cuenta.') + '</section>';
    var verdict;
    if (cmp.status === 'single') verdict = '<p class="notice notice--info" role="status">' + icon('i-info') + '<span>Solo <b>' + esc(cmp.rows[0].name) + '</b> tiene intereses registrados en este periodo. No hay otra cuenta con la que compararla.</span></p>';
    else if (cmp.tie) verdict = '<p class="notice notice--info" role="status">' + icon('i-info') + '<span><b>Empate:</b> ' + esc(cmp.rows[0].name) + ' y ' + esc(cmp.rows[1].name) + ' han generado lo mismo en ' + word + ' (' + esc(fmt(cmp.rows[0].value)) + ').</span></p>';
    else verdict = '<div class="ih-verdict" role="status"><span class="label">Ha generado más (' + word + ')</span><span class="ih-verdict__name">' + icon('i-interest', 'icon--income') + esc(cmp.leader.name) + '</span>' +
      '<span class="meta">' + esc(fmt(cmp.rows[0].value)) + ' frente a ' + esc(fmt(cmp.rows[1].value)) + ' de ' + esc(cmp.rows[1].name) + '. Diferencia: <b class="num">' + esc(fmt(cmp.diff)) + '</b>' + (cmp.diffPct != null ? ' (' + esc(pct(cmp.diffPct)) + ' más)' : '') + '.</span></div>';
    var table = '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Comparación entre cuentas</caption><thead><tr><th scope="col">Cuenta</th><th scope="col" class="num hide-sm">Abonos</th>' + thead() + '<th scope="col" class="num hide-sm">% del ' + word + '</th><th scope="col" class="num">Diferencia</th></tr></thead><tbody>' +
      cmp.rows.map(function (r, i) {
        return '<tr><td><span class="ih-swatch ' + colorOf(r.id) + '" aria-hidden="true"></span>' + esc(r.name) + (i === 0 && cmp.leader ? ' <span class="badge badge--positive">Más intereses</span>' : '') + '</td><td class="num hide-sm">' + r.count + '</td>' +
          '<td class="num amount amount--sm ih-gross">' + esc(fmt(r.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(r.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(r.net)) + '</td>' +
          '<td class="num hide-sm">' + esc(pct(r.share)) + '</td><td class="num">' + (r.gap === 0 ? '—' : esc(fmt(r.gap))) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    var note = '<p class="meta">Se comparan todas las cuentas remuneradas con abonos en el periodo (el filtro de cuenta no se aplica aquí). Diferencia = importe de la cuenta menos el de la que más ha generado.</p>';
    // Evolución en el tiempo
    var acc = view() === 'acumulado', win = c.winAll;
    var shownSeries = H.seriesByAccount(cmp.rows.map(function (r) { return { id: r.id, name: r.name, rows: st.rows.filter(function (x) { return x.accountId === r.id; }) }; }), win, m, acc).map(function (s) { s.cls = colorOf(s.id); return s; }), maxC = 0;
    shownSeries.forEach(function (s) { s.points.forEach(function (p) { if (p.value != null) maxC = Math.max(maxC, Math.round(p.value * 100)); }); });
    var evo = '';
    if (win.length) {
      var label = (acc ? 'Interés acumulado ' : 'Interés mensual ') + word + ' por cuenta: ' + shownSeries.map(function (s) { var last = s.points.filter(function (p) { return p.value != null; }).pop(); return s.name + (last ? ' ' + fmt(last.value) + ' en ' + monthShort(last.key) : ' sin datos'); }).join(', ') + '.';
      evo = '<div class="ov-controls"><span class="label">Evolución</span>' + seg('Tipo de evolución', [['mensual', 'Mensual'], ['acumulado', 'Acumulado']], view(), 'data-ih-view') + '</div>' +
        plotHtml('cmp', acc ? linesSvg(shownSeries, win.length, maxC) : groupedSvg(shownSeries, win.length, maxC), label, win, function (i) {
          return '<span class="meta">' + monthLong(win[i]) + '</span>' + shownSeries.map(function (s) { var p = s.points[i]; return '<span class="chart-legend__item ' + s.cls + '"><span>' + esc(s.name) + '</span><span class="amount amount--xs">' + (p.value == null ? '—' : esc(fmt(p.value))) + '</span></span>'; }).join('');
        }) +
        '<ul class="chart-legend" aria-label="Cuentas">' + shownSeries.map(function (s) {
          var tot = cmp.rows.filter(function (r) { return r.id === s.id; })[0];
          return '<li class="chart-legend__item ' + s.cls + '"><span>' + esc(s.name) + '</span><span class="amount amount--xs">' + esc(fmt(tot.value)) + '</span></li>';
        }).join('') + '</ul>' +
        '<p class="meta">' + (acc ? 'Suma de los abonos desde el primer registro de cada cuenta; la línea empieza en su primer abono y continúa plana hasta el siguiente.' : 'Intereses de cada mes (' + word + ') entre ' + esc(monthLong(win[0])) + ' y ' + esc(monthLong(win[win.length - 1])) + '. Si no hay barra, ese mes no tiene abonos registrados.') + '</p>';
    }
    return '<section class="card chart" aria-labelledby="ih-cmp-t">' + head + verdict + table + note + evo + '</section>';
  }

  /* --- Detalle de abonos --- */
  function detailHtml(c) {
    var list = c.scoped.slice().sort(function (a, b) { return a.paidOn < b.paidOn ? 1 : a.paidOn > b.paidOn ? -1 : a.createdAt < b.createdAt ? 1 : -1; });
    if (!list.length) return '';
    var shown = list.slice(0, st.shownAbonos);
    return '<section class="card chart" aria-labelledby="ih-d-t"><div class="chart__head"><h3 id="ih-d-t">Abonos registrados</h3><span class="meta">' + count(list.length, 'abono', 'abonos') + ' · ' + esc(periodText(c)) + '</span></div>' +
      '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Abonos de intereses</caption><thead><tr><th scope="col">Fecha de abono</th><th scope="col">Cuenta</th><th scope="col" class="hide-sm">Periodo</th>' + thead() + '</tr></thead><tbody>' +
      shown.map(function (x) {
        return '<tr><td>' + esc(dateText(x.paidOn)) + '</td><td><span class="ih-swatch ' + colorOf(x.accountId) + '" aria-hidden="true"></span>' + esc(nameOf(x.accountId)) + '</td><td class="hide-sm">' + esc(dateText(x.periodStart)) + ' – ' + esc(dateText(x.periodEnd)) + '</td>' +
          '<td class="num amount amount--sm ih-gross">' + esc(fmt(x.gross)) + '</td><td class="num amount amount--sm ih-wh">' + esc(minus(x.withholding)) + '</td><td class="num amount amount--sm ih-net">' + esc(fmt(x.net)) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      (list.length > shown.length ? '<p class="meta" role="status">Mostrando ' + shown.length + ' de ' + list.length + ' abonos</p><div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-ih-more>Mostrar más</button></div>' : '') + '</section>';
  }

  /* --- Verificación con Supabase --- */
  function verifyHtml() {
    var v = st.verify, head = '<div class="chart__head"><h3 id="ih-v-t">Verificación con Supabase</h3>' +
      '<button type="button" class="btn btn--ghost btn--sm" data-ih-recheck' + (!v ? ' aria-busy="true"' : '') + '>Volver a comprobar</button></div>', body;
    if (!v) body = '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Comprobando los totales…</div>';
    else if (v.state === 'ok') body = '<p class="notice notice--success" role="status">' + icon('i-check') + '<span><b>' + esc(v.message) + '</b> ' + count(v.self.count, 'abono', 'abonos') + ' · ' + count(v.cross.checkedMonths, 'mes con cuenta comprobado', 'meses con cuenta comprobados') +
      '. Suma de meses = suma de años = acumulado = suma de abonos' + (v.issuesAvailable ? ', y cada abono cuadra con su ingreso en Movimientos.' : '.') + '</span></p>';
    else if (v.state === 'unavailable') body = '<p class="notice notice--info" role="status">' + icon('i-info') + '<span>' + esc(v.message) + (v.self && v.self.ok ? ' Mientras tanto, los totales de esta pantalla son coherentes entre sí (meses, años y acumulado suman lo mismo).' : '') + '</span></p>';
    else if (v.state === 'error') body = '<p class="notice notice--warning" role="status">' + icon('i-warning') + '<span>No se ha podido comprobar con Supabase: ' + esc(v.message) + '</span></p>';
    else {
      var items = [];
      (v.self.problems || []).forEach(function (p) { items.push(esc(p)); });
      (v.cross ? v.cross.mismatches : []).slice(0, 10).forEach(function (x) {
        var lbl = { gross: 'bruto', withholding: 'retención', net: 'neto', count: 'abonos' }[x.field];
        items.push(esc(nameOf(x.accountId) + ' · ' + monthShort(x.month) + ' · ' + lbl + ': aquí ' + (x.field === 'count' ? x.app : fmt(x.app)) + ', Supabase ' + (x.field === 'count' ? x.server : fmt(x.server))));
      });
      (v.issues || []).forEach(function (x) { items.push(esc(x.issue)); });
      body = '<p class="notice notice--error" role="alert">' + icon('i-error') + '<span><b>' + esc(v.message) + '</b> No des estos totales por buenos hasta revisarlo.</span></p>' + (items.length ? '<ul class="ih-issues">' + items.map(function (i) { return '<li>' + i + '</li>'; }).join('') + '</ul>' : '');
    }
    return '<section class="card chart" aria-labelledby="ih-v-t" id="ih-verify-card">' + head + body + '</section>';
  }
  function renderVerify() { var el = $('ih-verify'); if (el) el.innerHTML = verifyHtml(); }

  /* ---------- Pintado ---------- */
  function shell() {
    if ($('ih-body')) return;
    root.innerHTML = '<div class="fi-hist"><p class="visually-hidden" id="ih-status" role="status" aria-live="polite"></p><div id="ih-top" class="fi-hist"></div><div id="ih-body" class="fi-hist"></div></div>';
  }
  function renderBody() {
    var c = compute(), out = '';
    charts = {};
    if (!st.rows.length) {
      var hasAcc = remunerated().length > 0;
      $('ih-top').innerHTML = '';
      $('ih-body').innerHTML = '<div class="card">' + (hasAcc ? emptyBlock('Todavía no hay intereses registrados', 'Aquí aparecerá el histórico de intereses de tus cuentas remuneradas cuando registres los que ya te ha abonado el banco. No se muestran estimaciones.',
        window.InterestsUI ? '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-int-new>' + icon('i-plus') + '<span class="btn__label">Registrar intereses</span></button></div>' : '')
        : emptyBlock('No hay cuentas remuneradas', 'Crea una cuenta remunerada en Cuentas para empezar a registrar sus intereses.', '<div class="form-actions"><a class="btn btn--secondary btn--sm" href="#cuentas">Ir a Cuentas</a></div>')) + '</div>';
      $('ih-status').textContent = 'No hay intereses registrados.';
      return;
    }
    if (!c.scoped.length) {
      out += '<div class="card">' + emptyBlock('Sin abonos en este periodo', 'No hay intereses registrados en ' + periodText(c) + '. Prueba con otro periodo u otra cuenta.',
        '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-ih-clear>Limpiar filtros</button></div>') + '</div>';
    } else {
      out += summaryHtml(c);
    }
    out += monthlyHtml(c);
    out += '<div class="layout"><div class="col-8">' + annualHtml(c) + '</div><div class="col-4">' + accumulatedHtml(c) + '</div></div>';
    out += accountsHtml(c);
    out += compareHtml(c);
    out += detailHtml(c);
    out += '<div id="ih-verify">' + verifyHtml() + '</div>';
    $('ih-body').innerHTML = out;
    $('ih-status').textContent = c.scoped.length ? periodText(c) + ': ' + count(c.total.count, 'abono', 'abonos') + ', bruto ' + fmt(c.total.gross) + ', retenciones ' + minus(c.total.withholding) + ', neto ' + fmt(c.total.net) + '.' : 'Sin abonos en ' + periodText(c) + '.';
  }
  function renderAll() { shell(); if (st.rows.length) renderFilters(); renderBody(); }
  // Repintar quita el foco: se devuelve al mismo control
  function keepFocus(fn) {
    var a = document.activeElement, sel = null;
    if (a && root.contains(a)) {
      var d = a.dataset || {};
      sel = a.id ? '#' + a.id : d.ihScope ? '[data-ih-scope="' + d.ihScope + '"]' : d.ihMeasure ? '[data-ih-measure="' + d.ihMeasure + '"]' : d.ihView ? '[data-ih-view="' + d.ihView + '"]' : a.hasAttribute('data-ih-more') ? '[data-ih-more]' : a.hasAttribute('data-ih-more-months') ? '[data-ih-more-months]' : a.hasAttribute('data-ih-recheck') ? '[data-ih-recheck]' : null;
    }
    fn();
    var n = sel && root.querySelector(sel); if (n) n.focus();
  }

  /* ---------- Carga ---------- */
  function runVerify(my) {
    st.verify = null; renderVerify();
    if (!st.rows.length) return;
    H.verify(st.rows).then(function (v) { if (my !== undefined && my !== st.seq) return; st.verify = v; keepFocus(renderVerify); });
  }
  // soft: ya hay datos en pantalla; se refrescan sin ocultarlos (si falla, un aviso y se conserva lo que hay)
  function load(soft) {
    var my = ++st.seq;
    soft = !!soft && st.loaded;
    if (!soft) UI.show(SEC, 'loading', { label: 'Cargando intereses…' });
    return Promise.all([H.load(), A.list()]).then(function (r) {
      if (my !== st.seq) return;
      var d = r[0], acc = r[1], bad = !d.ok ? d : !acc.ok ? acc : null;
      if (bad) {
        if (soft) { UI.toast.error(bad.message); return; }
        UI.show(SEC, 'error', { error: bad.network ? 'conexion' : 'carga', text: bad.network ? undefined : bad.message, onAction: function (a) { if (a === 'retry') load(); } });
        return;
      }
      st.rows = d.data; st.accounts = acc.data; st.loaded = true; st.shownAbonos = SHOW; st.shownMonths = SHOW_MONTHS;
      UI.clear(SEC); keepFocus(renderAll); runVerify(my);
    });
  }

  /* ---------- Cursor / tacto sobre las gráficas ---------- */
  function showTip(plot, clientX) {
    var ch = charts[plot.dataset.chart], tip = plot.querySelector('.ov-tip'), guide = plot.querySelector('.ov-guide');
    if (!ch || !tip) return;
    var r = plot.getBoundingClientRect(), n = ch.months.length, i = Math.min(n - 1, Math.max(0, Math.floor((clientX - r.left) / (r.width || 1) * n)));
    tip.innerHTML = ch.tip(i); tip.hidden = false; guide.hidden = false;
    var x = (i + 0.5) / n * r.width;
    guide.style.left = x + 'px'; tip.style.left = x + 'px'; tip.style.transform = x > r.width * 0.55 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
  }
  function hideTips() { Array.prototype.forEach.call(root.querySelectorAll('.ih-plot .ov-tip, .ih-plot .ov-guide'), function (e) { e.hidden = true; }); }
  root.addEventListener('pointermove', function (e) { var p = e.target.closest && e.target.closest('.ih-plot'); if (p) showTip(p, e.clientX); else hideTips(); });
  root.addEventListener('pointerdown', function (e) { var p = e.target.closest && e.target.closest('.ih-plot'); if (p) showTip(p, e.clientX); });
  root.addEventListener('pointerleave', hideTips);
  root.addEventListener('pointercancel', hideTips);

  /* ---------- Eventos ---------- */
  function refresh(withFilters) { st.shownAbonos = SHOW; st.shownMonths = SHOW_MONTHS; keepFocus(function () { if (withFilters) renderFilters(); else renderActive(); renderBody(); }); }
  function setScope(next) {
    var p = App.period();
    if (next === mode()) return;
    App.filters.set(SEC, 'ambito', next === 'mes' ? null : next);
    if (next === 'anio') App.filters.set(SEC, 'anio', String(p.year));
    if (next === 'rango' && !App.filters.get(SEC, 'desde') && !App.filters.get(SEC, 'hasta')) { App.filters.set(SEC, 'desde', H.monthStart(pk(p.year, p.month))); App.filters.set(SEC, 'hasta', H.monthEnd(pk(p.year, p.month))); }   // se parte del mes elegido
    refresh(true);
  }
  function removeFilter(k) {
    if (k === 'periodo') ['ambito', 'anio', 'desde', 'hasta'].forEach(function (key) { App.filters.set(SEC, key, null); });
    else App.filters.set(SEC, k, null);
    refresh(true);
    var first = root.querySelector('.mv-tags button'); if (first) first.focus();
  }
  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-ih-scope],[data-ih-measure],[data-ih-view],[data-ih-remove],[data-ih-clear],[data-ih-more],[data-ih-more-months],[data-ih-recheck]');
    if (!t) return;
    if (t.hasAttribute('data-ih-scope')) setScope(t.dataset.ihScope);
    else if (t.hasAttribute('data-ih-measure')) { App.filters.set(SEC, 'medida', t.dataset.ihMeasure === 'gross' ? null : t.dataset.ihMeasure); keepFocus(renderBody); }
    else if (t.hasAttribute('data-ih-view')) { App.filters.set(SEC, 'vista', t.dataset.ihView === 'mensual' ? null : t.dataset.ihView); keepFocus(renderBody); }
    else if (t.hasAttribute('data-ih-remove')) removeFilter(t.dataset.ihRemove);
    else if (t.hasAttribute('data-ih-clear')) { App.filters.clear(SEC); refresh(true); var s = root.querySelector('[data-ih-scope]'); if (s) s.focus(); }
    else if (t.hasAttribute('data-ih-more')) { st.shownAbonos += SHOW; keepFocus(renderBody); }
    else if (t.hasAttribute('data-ih-more-months')) { st.shownMonths += SHOW_MONTHS; keepFocus(renderBody); }
    else if (t.hasAttribute('data-ih-recheck')) { runVerify(st.seq); }
  });
  root.addEventListener('change', function (e) {
    var el = e.target, id = el.id, p = App.period();
    if (id === 'ih-f-month') App.setPeriod(p.year, Number(el.value));                 // el mes es el periodo global de la cabecera: 'periodchange' repinta
    else if (id === 'ih-f-year') { if (mode() === 'mes') App.setPeriod(Number(el.value), p.month); else { App.filters.set(SEC, 'anio', el.value); refresh(false); } }
    else if (id === 'ih-f-acc') { App.filters.set(SEC, 'cuenta', el.value); refresh(false); }
    else if (id === 'ih-f-from' || id === 'ih-f-to') { App.filters.set(SEC, id === 'ih-f-from' ? 'desde' : 'hasta', el.value.trim()); refresh(true); }
  });
  // Cambios de mes desde la cabecera (o desde el selector de aquí): solo se repinta, los abonos ya están cargados
  document.addEventListener('periodchange', function () { if (App.section() === SEC && st.loaded) refresh(true); });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(true); });
  // Un abono nuevo (formulario «Registrar intereses») o un cambio en Movimientos modifican los totales: se vuelve a pedir todo a Supabase
  ['interestschange', 'movementschange'].forEach(function (n) { document.addEventListener(n, function () { if (App.section() === SEC) load(true); }); });

  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && App.section() === SEC && !st.loaded && !st.seq) load(); });
})();
