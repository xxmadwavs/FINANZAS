/* Resumen de ahorros (F7.1): sección «Ahorros». Interfaz; las reglas están en window.Savings.
   · Dinero en cuentas (total ahorrado) y reparto: saldos ACTUALES de Supabase (Accounts.list → vista account_balances, F4) con
     AccountsOverview.summarize: solo cuentas activas, cada euro contado una vez (una transferencia no duplica nada).
   · Ahorro de un periodo: Ingresos − Gastos del libro account_ledger (Movements.load), sin transferencias, pendientes, gastos futuros ni
     abonos de intereses «calculados». Los intereses cobrados sí cuentan como ingreso. Las estimaciones no son movimientos: no pueden entrar.
   · Periodo: mes (el de la cabecera), año, fechas o todo. Se guarda en App.filters('ahorros'). La evolución nunca empieza antes del primer movimiento.
   · Solo lectura: no escribe nada en Supabase. Reutiliza .card, .stat, .table, .chart, .segmented, .progress, .notice. */
(function () {
  'use strict';
  var root = document.getElementById('ahorros-root');
  var S = window.Savings, A = window.Accounts, M = window.Movements, O = window.AccountsOverview, UI = window.UI;
  if (!root || !S || !A || !M || !O) return;

  var SEC = 'ahorros', NBSP = ' ';
  var MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  var ABBR = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var SCOPES = [['mes', 'Mes'], ['anio', 'Año'], ['rango', 'Fechas'], ['todo', 'Todo']];
  var st = { loaded: false, seq: 0, items: [], accounts: [], calc: {}, calcMissing: false };
  var charts = {};

  /* ---------- Formato ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n, sign) { var p = Math.abs(n).toFixed(2).split('.'), neg = n < 0 && Math.abs(n) >= 0.005; return (neg ? '−' : sign && n >= 0.005 ? '+' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function money(n, size, sign) {
    var t = fmt(n, sign), i = t.lastIndexOf(','), tone = sign ? (n <= -0.005 ? ' amount--negative' : n >= 0.005 ? ' amount--positive' : '') : n <= -0.005 ? ' amount--negative' : '';
    return '<span class="amount amount--' + size + tone + '">' + esc(t.slice(0, i)) + '<span class="amount__decimals">' + esc(t.slice(i)) + '</span></span>';
  }
  function pct(n) { return n == null ? '—' : (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + NBSP + '%'; }
  function dateText(iso) { var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function monthLong(k) { var p = k.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
  function monthShort(k) { var p = k.split('-'); return ABBR[+p[1] - 1] + ' ' + p[0]; }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function notice(kind, text) { var ic = { info: 'i-info', warning: 'i-warning' }[kind]; return '<p class="notice notice--' + kind + '" role="status" style="margin:0">' + icon(ic) + '<span>' + text + '</span></p>'; }
  function pk(y, m) { return y + '-' + (m < 9 ? '0' : '') + (m + 1); }

  /* ---------- Filtros (mismo patrón que Intereses) ---------- */
  function mode() { var a = App.filters.get(SEC, 'ambito'); return a === 'anio' || a === 'rango' || a === 'todo' ? a : 'mes'; }
  function year() { var y = Number(App.filters.get(SEC, 'anio')); return y >= 1900 && y <= 2200 ? y : App.period().year; }
  function view() { return App.filters.get(SEC, 'vista') === 'anual' ? 'anual' : 'mensual'; }
  function range() {
    var m = mode(), p = App.period(), g = App.filters.get(SEC), r = S.periodRange({ scope: m, year: m === 'mes' ? p.year : year(), month: p.month, from: g.desde, to: g.hasta });
    if (r.from && r.to && r.from > r.to) r.invalid = true;
    return r;
  }
  function periodText() {
    var m = mode(), p = App.period(), r = range();
    if (m === 'mes') return MONTHS[p.month] + ' ' + p.year;
    if (m === 'anio') return 'Año ' + year();
    if (m === 'todo') return 'Todo el historial';
    return r.from && r.to ? dateText(r.from) + ' – ' + dateText(r.to) : r.from ? 'Desde el ' + dateText(r.from) : r.to ? 'Hasta el ' + dateText(r.to) : 'Todo el historial';
  }
  function opt(v, l, sel) { return '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(l) + '</option>'; }
  function fld(id, label, control) { return '<div class="field"><label class="label" for="' + id + '">' + label + '</label>' + control + '</div>'; }
  function yearOptions(sel) {
    var t = A.today(), f = S.firstMonth(st.items, t, st.calc), lo = Math.min(+(f || t).slice(0, 4), sel), hi = Math.max(+t.slice(0, 4), sel), out = '';
    for (var y = hi; y >= lo; y--) out += opt(y, y, y === sel);
    return out;
  }
  function filtersHtml() {
    var m = mode(), p = App.period(), g = App.filters.get(SEC), r = range(), extra = '';
    if (m === 'mes') extra = fld('sv-f-month', 'Mes', '<select class="select" id="sv-f-month">' + MONTHS.map(function (n, i) { return opt(i, n, i === p.month); }).join('') + '</select>') +
      fld('sv-f-year', 'Año', '<select class="select" id="sv-f-year">' + yearOptions(p.year) + '</select>');
    else if (m === 'anio') extra = fld('sv-f-year', 'Año', '<select class="select" id="sv-f-year">' + yearOptions(year()) + '</select>');
    else if (m === 'rango') extra = fld('sv-f-from', 'Desde', '<input class="input" id="sv-f-from" type="date" value="' + esc(g.desde || '') + '">') + fld('sv-f-to', 'Hasta', '<input class="input" id="sv-f-to" type="date" value="' + esc(g.hasta || '') + '">');
    return '<div class="mv-bar"><div class="segmented" role="group" aria-label="Periodo">' + SCOPES.map(function (o) {
      return '<button type="button" data-sv-scope="' + o[0] + '" aria-pressed="' + (m === o[0]) + '"' + (o[0] === 'todo' ? ' aria-label="Todo el historial"' : '') + '>' + o[1] + '</button>'; }).join('') + '</div></div>' +
      (extra ? '<div class="fi-filters">' + extra + '</div>' : '') + (r.invalid ? notice('warning', 'La fecha final es anterior a la inicial: no hay periodo que calcular.') : '');
  }

  /* ---------- Gráficas ---------- */
  var W = 300, HT = 200;
  function grid() { var g = '', i; for (i = 0; i < 5; i++) { var y = i === 4 ? HT - 1 : i * (HT / 4); g += '<line x1="0" x2="' + W + '" y1="' + y + '" y2="' + y + '"/>'; } return '<g class="chart__grid">' + g + '</g>'; }
  function xLabels(keys, annual) {
    var n = keys.length, out = '', step = n > 12 ? Math.ceil(n / 6) : 1;
    keys.forEach(function (k, i) {
      if (annual) { out += '<span>' + k + '</span>'; return; }
      var p = k.split('-'), show = i % step === 0 || i === n - 1;
      out += '<span>' + (show ? ABBR[+p[1] - 1] + (i === 0 || p[1] === '01' || step > 1 ? '<small>' + p[0].slice(2) + '</small>' : '') : '') + '</span>';
    });
    return '<div class="chart__x ih-x" aria-hidden="true">' + out + '</div>';
  }
  function plot(id, svg, label, keys, tip, annual) {
    charts[id] = { n: keys.length, tip: tip };
    return '<div class="ov-plot ih-plot sv-plot" data-chart="' + id + '"><svg class="chart__plot" viewBox="0 0 ' + W + ' ' + HT + '" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' + grid() + svg + '</svg>' +
      '<div class="ov-guide" hidden></div><div class="chart-tooltip ov-tip" role="presentation" hidden></div></div>' + xLabels(keys, annual);
  }
  function scale(vals) { var lo = Math.min(0, Math.min.apply(null, vals)), hi = Math.max(0, Math.max.apply(null, vals)); if (lo === hi) hi = lo + 1; return function (v) { return (hi - v) / (hi - lo) * (HT - 8) + 4; }; }
  // Barras del ahorro de cada periodo (verde si es positivo, rojo si es negativo) con la línea del cero
  function barsSvg(rows) {
    var vals = rows.map(function (r) { return r.saving; }), Y = scale(vals), slot = W / rows.length, bw = Math.max(1, slot * 0.6), z = Y(0), out = '';
    rows.forEach(function (r, i) {
      if (r.empty) return;
      var y = Y(r.saving), top = Math.min(y, z), h = Math.max(Math.abs(y - z), r.saving !== 0 ? 1 : 0);
      out += '<rect class="chart__bar ' + (r.saving < 0 ? 'sv-neg' : 'sv-pos') + '" x="' + (i * slot + (slot - bw) / 2).toFixed(2) + '" width="' + bw.toFixed(2) + '" y="' + top.toFixed(2) + '" height="' + h.toFixed(2) + '"/>';
    });
    return out + '<line class="sv-zero" x1="0" x2="' + W + '" y1="' + z.toFixed(2) + '" y2="' + z.toFixed(2) + '"/>';
  }
  function lineSvg(rows) {
    var Y = scale(rows.map(function (r) { return r.accumulated; })), slot = W / rows.length;
    var d = rows.map(function (r, i) { return (i ? 'L' : 'M') + ((i + 0.5) * slot).toFixed(2) + ' ' + Y(r.accumulated).toFixed(2); }).join('');
    return (rows.length === 1 ? '<path class="chart__dot c1" d="' + d + 'h0.01"/>' : '<path class="chart__line c1" d="' + d + '"/>') + '<line class="sv-zero" x1="0" x2="' + W + '" y1="' + Y(0).toFixed(2) + '" y2="' + Y(0).toFixed(2) + '"/>';
  }
  function tipLine(name, value, cls) { return '<span class="chart-legend__item' + (cls ? ' ' + cls : '') + '"><span>' + esc(name) + '</span><span class="amount amount--xs">' + esc(value) + '</span></span>'; }
  function tipRow(label, r) {
    return '<span class="meta">' + esc(label) + '</span>' + (r.empty ? '<span class="meta">Sin movimientos</span>' :
      tipLine('Ingresos', fmt(r.income), 'sv-key-in') + tipLine('Gastos', (r.expense ? '−' : '') + fmt(r.expense), 'sv-key-out') + tipLine('Ahorro', fmt(r.saving, true), r.saving < 0 ? 'sv-neg' : 'sv-pos') + '<span class="meta">Ahorro: ' + esc(pct(r.rate)) + ' de los ingresos</span>');
  }

  /* ---------- Bloques ---------- */
  function cardsHtml(sum, per, yr, yKey) {
    function card(id, label, body, meta) { return '<section class="card item-card" aria-labelledby="' + id + '"><div class="stat"><span class="label" id="' + id + '">' + label + '</span>' + body + '<span class="meta">' + meta + '</span></div></section>'; }
    var n = sum.active.length;
    return '<div class="grid grid--4">' +
      card('sv-k-total', 'Total ahorrado', money(sum.total, 'lg'), 'Dinero en ' + count(n, 'cuenta activa', 'cuentas activas') + ' hoy · no depende del periodo') +
      card('sv-k-per', 'Ahorro · ' + esc(periodText()), money(per.saving, 'lg', true), per.count ? 'Ingresos ' + esc(fmt(per.income)) + ' − gastos ' + esc(fmt(per.expense)) : 'Sin ingresos ni gastos en el periodo') +
      card('sv-k-year', 'Ahorro anual · ' + yKey, money(yr.saving, 'lg', true), yKey === A.today().slice(0, 4) ? 'Del 1 de enero a hoy' : 'Año completo') +
      card('sv-k-rate', 'Ingresos destinados al ahorro', '<span class="amount amount--lg' + (per.rate != null && per.rate < 0 ? ' amount--negative' : '') + '">' + esc(per.rate == null ? '—' : pct(per.rate)) + '</span>',
        per.rate == null ? 'No se puede calcular: no hay ingresos en el periodo' : per.rate < 0 ? 'Se ha gastado más de lo ingresado' : 'Ahorro ÷ ingresos de ' + esc(periodText())) + '</div>';
  }
  function notesHtml(per) {
    var out = [];
    if (per.interest) out.push('Incluye ' + esc(fmt(per.interest)) + ' de intereses bancarios cobrados como ingreso.');
    if (per.transfers) out.push(count(per.transfers, 'transferencia', 'transferencias') + ' entre tus cuentas (' + esc(fmt(per.transferred)) + ') no cuentan: no son ingreso ni gasto.');
    if (per.pending) out.push(count(per.pending, 'movimiento pendiente no cuenta', 'movimientos pendientes no cuentan') + ' hasta confirmarse.');
    if (per.future) out.push(count(per.future, 'gasto previsto (fecha futura) no cuenta', 'gastos previstos (fecha futura) no cuentan') + ' todavía.');
    var html = out.length ? '<p class="meta" style="margin:0">' + out.join(' ') + '</p>' : '';
    if (per.calculated) html += notice('info', '<b>' + count(per.calculated, 'abono de intereses calculado', 'abonos de intereses calculados') + ' por la web (' + esc(fmt(per.calculatedAmount)) + ')</b> no ' + (per.calculated === 1 ? 'cuenta' : 'cuentan') + ' como ingreso hasta confirmarlo con el extracto en Intereses, aunque ya ' + (per.calculated === 1 ? 'está' : 'están') + ' en el saldo.');
    if (st.calcMissing) html += notice('warning', 'No se ha podido saber qué abonos de intereses son calculados: si los hay, cuentan como ingreso.');
    return html;
  }
  function accountsHtml(sum) {
    var list = sum.active, rows = list.map(function (a, i) {
      var sh = sum.shares[a.id], c = 'c' + (i % 5 + 1);
      return '<tr><td><span class="ih-swatch ' + c + '" aria-hidden="true"></span>' + esc(a.name) + '</td><td class="hide-sm">' + esc((A.kinds || {})[a.kind] || a.kind || '') + '</td>' +
        '<td class="num">' + money(a.balance, 'sm') + '</td><td class="num"><div class="sv-share"><div class="progress" aria-hidden="true"><div class="progress__bar ' + c + '" style="width:' + Math.min(100, Math.max(0, sh)).toFixed(1) + '%;background:var(--s)"></div></div><span>' + (a.balance > 0 && sum.hasShare ? esc(pct(sh)) : '—') + '</span></div></td></tr>';
    }).join('');
    return '<section class="card chart" aria-labelledby="sv-acc-t"><div class="chart__head"><h3 id="sv-acc-t">Distribución entre cuentas</h3><span class="meta">Saldos actuales · ' + esc(A.today().split('-').reverse().join('/')) + '</span></div>' +
      (list.length ? '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Dinero en cada cuenta</caption><thead><tr><th scope="col">Cuenta</th><th scope="col" class="hide-sm">Tipo</th><th scope="col" class="num">Saldo</th><th scope="col" class="num">% del total</th></tr></thead>' +
        '<tbody>' + rows + '</tbody><tfoot><tr><td>Total</td><td class="hide-sm"></td><td class="num">' + money(sum.total, 'sm') + '</td><td class="num">' + (sum.hasShare ? '100,0' + NBSP + '%' : '—') + '</td></tr></tfoot></table></div>' : '<p class="meta">No hay cuentas activas.</p>') +
      (sum.hasNegative ? '<p class="meta">Las cuentas con saldo negativo no entran en el reparto, pero sí restan del total.</p>' : '') +
      '<p class="meta">Cada euro se cuenta una vez, en la cuenta donde está. Las cuentas archivadas no suman. Para ver los movimientos de una cuenta, abre su ficha en Cuentas.</p></section>';
  }
  function evolutionHtml(r) {
    var t = A.today(), m = mode(), annual = view() === 'anual', rows, keys, label;
    if (annual) {
      rows = S.byYear(st.items, t, st.calc).filter(function (y) { return (!r.from || y.key >= r.from.slice(0, 4)) && (!r.to || y.key <= r.to.slice(0, 4)); });
      rows.forEach(function (y) { y.empty = y.count === 0; });
      keys = rows.map(function (y) { return y.key; });
    } else {
      var from = m === 'mes' ? r.from.slice(0, 4) + '-01' : r.from ? r.from.slice(0, 7) : null, to = m === 'mes' ? r.from.slice(0, 4) + '-12' : r.to ? r.to.slice(0, 7) : null;
      rows = S.byMonth(st.items, t, st.calc, from, to); keys = rows.map(function (x) { return x.key; });
    }
    var seg = '<div class="segmented" role="group" aria-label="Evolución"><button type="button" data-sv-view="mensual" aria-pressed="' + !annual + '">Mensual</button><button type="button" data-sv-view="anual" aria-pressed="' + annual + '">Anual</button></div>';
    var head = '<div class="chart__head"><h3 id="sv-evo-t">Evolución del ahorro</h3>' + seg + '</div>';
    if (!rows.length || rows.every(function (x) { return x.empty; })) return '<section class="card chart" aria-labelledby="sv-evo-t">' + head + '<div class="empty empty--compact">' + icon('i-savings', 'icon--xl') + '<p>No hay movimientos registrados en este periodo. La evolución empieza con el primer movimiento.</p></div></section>';
    var nameOf = function (k) { return annual ? 'Año ' + k : monthLong(k); };
    label = (annual ? 'Ahorro por año: ' : 'Ahorro por mes: ') + rows.filter(function (x) { return !x.empty; }).map(function (x) { return (annual ? x.key : monthShort(x.key)) + ' ' + fmt(x.saving, true); }).join(', ') + '.';
    var bars = plot('bars', barsSvg(rows), label, keys, function (i) { return tipRow(nameOf(keys[i]), rows[i]); }, annual) +
      '<ul class="chart-legend" aria-label="Leyenda"><li class="chart-legend__item sv-pos">Ahorro (ingresos − gastos)</li><li class="chart-legend__item sv-neg">Se gastó más de lo ingresado</li></ul>';
    var acc = '';
    if (!annual) {
      acc = '<div class="chart__head"><h4 class="sv-h4">Ahorro acumulado</h4><span class="meta">Suma del ahorro mensual desde el primer movimiento (' + esc(monthLong(S.firstMonth(st.items, t, st.calc))) + ')</span></div>' +
        plot('acc', lineSvg(rows), 'Ahorro acumulado: ' + fmt(rows[rows.length - 1].accumulated, true) + ' en ' + monthShort(rows[rows.length - 1].key) + '.', keys, function (i) {
          return '<span class="meta">' + monthLong(keys[i]) + '</span>' + tipLine('Acumulado', fmt(rows[i].accumulated, true), 'c1') + tipLine('Ese mes', fmt(rows[i].saving, true));
        }) + '<p class="meta">Es lo ahorrado con tus ingresos y gastos, no el dinero total: el total también incluye los saldos con los que empezaste cada cuenta.</p>';
    }
    var body = rows.slice().reverse().map(function (x) {
      return '<tr><td>' + esc(nameOf(x.key)) + (annual && x.partial ? ' <span class="meta">(parcial)</span>' : '') + '</td>' + (x.empty ? '<td class="num ih-nil" colspan="4">Sin movimientos</td>' :
        '<td class="num amount amount--sm amount--positive">' + esc(fmt(x.income)) + '</td><td class="num amount amount--sm' + (x.expense ? ' amount--negative">−' : '">') + esc(fmt(x.expense)) + '</td><td class="num">' + money(x.saving, 'sm', true) + '</td><td class="num hide-sm">' + esc(pct(x.rate)) + '</td>') + '</tr>';
    }).join('');
    var table = '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Ahorro por ' + (annual ? 'año' : 'mes') + '</caption><thead><tr><th scope="col">' + (annual ? 'Año' : 'Mes') + '</th><th scope="col" class="num">Ingresos</th><th scope="col" class="num">Gastos</th><th scope="col" class="num">Ahorro</th><th scope="col" class="num hide-sm">% ahorrado</th></tr></thead><tbody>' + body + '</tbody></table></div>';
    return '<section class="card chart" aria-labelledby="sv-evo-t">' + head + '<span class="meta">' + esc(annual ? 'Años con movimientos' : monthLong(keys[0]) + ' – ' + monthLong(keys[keys.length - 1])) + '</span>' + bars + acc + table + '</section>';
  }

  /* ---------- Pintado ---------- */
  function render() {
    charts = {};
    var t = A.today(), sum = O.summarize(sorted(st.accounts)), r = range(), m = mode();
    var per = r.invalid ? S.total([], t, st.calc) : S.total(S.between(st.items, r.from, r.to), t, st.calc);
    var yKey = String(m === 'mes' ? App.period().year : m === 'anio' ? year() : +t.slice(0, 4)), yr = S.total(S.between(st.items, yKey + '-01-01', yKey + '-12-31'), t, st.calc);
    var first = S.firstMonth(st.items, t, st.calc);
    root.innerHTML = '<div class="fi-hist">' + filtersHtml() + cardsHtml(sum, per, yr, yKey) + notesHtml(per) +
      (!first ? notice('info', 'Todavía no hay ingresos ni gastos registrados: el ahorro aparecerá con el primer movimiento.') : '') +
      accountsHtml(sum) + rateHtml(per, yr, yKey) +
      evolutionHtml(r) + '</div>';
  }
  function rateHtml(per, yr, yKey) {
    function row(label, x) {
      var w = x.rate == null ? 0 : Math.min(100, Math.max(0, x.rate));
      return '<div class="item-card" style="gap:var(--sp-2)"><div class="item-card__foot"><span>' + esc(label) + '</span><span class="amount amount--sm' + (x.rate != null && x.rate < 0 ? ' amount--negative' : '') + '">' + esc(x.rate == null ? 'No calculable' : pct(x.rate)) + '</span></div>' +
        '<div class="progress progress--positive" aria-hidden="true"><div class="progress__bar" style="width:' + w.toFixed(1) + '%"></div></div>' +
        '<span class="meta">' + (x.rate == null ? 'Sin ingresos en el periodo' : 'Ahorro ' + esc(fmt(x.saving, true)) + ' de ' + esc(fmt(x.income)) + ' ingresados') + '</span></div>';
    }
    var t = A.today(), all = S.total(st.items, t, st.calc);
    return '<section class="card chart" aria-labelledby="sv-rate-t"><div class="chart__head"><h3 id="sv-rate-t">Porcentaje de ingresos ahorrado</h3><span class="meta">Ahorro ÷ ingresos × 100</span></div>' +
      row(periodText(), per) + (mode() === 'anio' ? '' : row('Año ' + yKey, yr)) + row('Todo el historial', all) + '</section>';
  }
  function sorted(list) {
    var order = (A.initial || []).map(function (d) { return String(d.bank).toLowerCase(); });
    return list.map(function (a, i) { var k = order.indexOf(String(a.bank || '').trim().toLowerCase()); return { a: a, k: k < 0 ? 99 : k, i: i }; })
      .sort(function (x, y) { return x.k - y.k || x.i - y.i; }).map(function (x) { return x.a; });
  }

  /* ---------- Carga (solo lectura) ---------- */
  function loadCalcIds() {
    return Promise.resolve().then(function () {
      return window.Supa.client.from('interest_payments').select('movement_id').eq('origin', 'calculado').limit(5000);
    }).then(function (r) {
      if (r.error) return { ok: /interest_payments|PGRST205|42P01/.test(String(r.error.code) + r.error.message) ? true : false, ids: {} };   // sin tabla de intereses: no hay calculados
      var ids = {}; (r.data || []).forEach(function (x) { ids[x.movement_id] = true; }); return { ok: true, ids: ids };
    }).catch(function () { return { ok: false, ids: {} }; });
  }
  function load(soft) {
    var my = ++st.seq;
    if (!soft || !st.loaded) UI.show(SEC, 'loading', { label: 'Cargando ahorros…' });
    return Promise.all([A.list(), M.load(null, null, { all: true }), loadCalcIds()]).then(function (r) {
      if (my !== st.seq) return;
      var bad = !r[0].ok ? r[0] : !r[1].ok ? r[1] : null;
      if (bad) {
        if (soft && st.loaded) { UI.toast.error(bad.message); return; }
        UI.show(SEC, 'error', { error: bad.network ? 'conexion' : 'carga', text: bad.network ? undefined : bad.message, onAction: function (a) { if (a === 'retry') load(); } });
        return;
      }
      st.accounts = r[0].data; st.items = r[1].items; st.calc = r[2].ids; st.calcMissing = !r[2].ok; st.loaded = true;
      UI.clear(SEC); render();
    });
  }

  /* ---------- Eventos ---------- */
  function showTip(p, x0) {
    var ch = charts[p.dataset.chart], tip = p.querySelector('.ov-tip'), guide = p.querySelector('.ov-guide');
    if (!ch || !tip) return;
    var b = p.getBoundingClientRect(), i = Math.min(ch.n - 1, Math.max(0, Math.floor((x0 - b.left) / (b.width || 1) * ch.n))), x = (i + 0.5) / ch.n * b.width;
    tip.innerHTML = ch.tip(i); tip.hidden = false; guide.hidden = false;
    guide.style.left = x + 'px'; tip.style.left = x + 'px'; tip.style.transform = x > b.width * 0.55 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
  }
  function hideTips() { Array.prototype.forEach.call(root.querySelectorAll('.sv-plot .ov-tip, .sv-plot .ov-guide'), function (e) { e.hidden = true; }); }
  root.addEventListener('pointermove', function (e) { var p = e.target.closest && e.target.closest('.sv-plot'); if (p) showTip(p, e.clientX); else hideTips(); });
  root.addEventListener('pointerdown', function (e) { var p = e.target.closest && e.target.closest('.sv-plot'); if (p) showTip(p, e.clientX); });
  root.addEventListener('pointerleave', hideTips);
  function rerender(sel) { render(); var n = sel && root.querySelector(sel); if (n) n.focus(); }
  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-sv-scope],[data-sv-view]'); if (!t) return;
    if (t.hasAttribute('data-sv-scope')) {
      var next = t.dataset.svScope, p = App.period();
      App.filters.set(SEC, 'ambito', next === 'mes' ? null : next);
      if (next === 'anio' && !App.filters.get(SEC, 'anio')) App.filters.set(SEC, 'anio', String(p.year));
      if (next === 'rango' && !App.filters.get(SEC, 'desde') && !App.filters.get(SEC, 'hasta')) { App.filters.set(SEC, 'desde', pk(p.year, p.month) + '-01'); App.filters.set(SEC, 'hasta', S.monthEnd(pk(p.year, p.month))); }
      rerender('[data-sv-scope="' + next + '"]');
    } else { App.filters.set(SEC, 'vista', t.dataset.svView === 'mensual' ? null : t.dataset.svView); rerender('[data-sv-view="' + t.dataset.svView + '"]'); }
  });
  root.addEventListener('change', function (e) {
    var el = e.target, id = el.id, p = App.period();
    if (id === 'sv-f-month') App.setPeriod(p.year, Number(el.value));
    else if (id === 'sv-f-year') { if (mode() === 'mes') App.setPeriod(Number(el.value), p.month); else { App.filters.set(SEC, 'anio', el.value); rerender('#sv-f-year'); } }
    else if (id === 'sv-f-from' || id === 'sv-f-to') { App.filters.set(SEC, id === 'sv-f-from' ? 'desde' : 'hasta', el.value.trim()); rerender('#' + id); }
  });
  document.addEventListener('periodchange', function () { if (App.section() === SEC && st.loaded) render(); });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(true); });
  ['movementschange', 'accountschange', 'interestschange'].forEach(function (n) { document.addEventListener(n, function () { if (App.section() === SEC) load(true); }); });

  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && App.section() === SEC && !st.seq) load(); });
})();
