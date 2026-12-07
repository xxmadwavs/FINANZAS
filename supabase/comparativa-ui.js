/* Comparativa de presupuestos (F9.4): pestaña «Comparativa» de la sección Presupuestos. Solo lectura.
   · Presupuesto frente a gasto real mes a mes (histórico anual) del total o de una categoría, con gráfica y tabla exacta.
   · Evolución del gasto en los últimos meses; comparación entre dos meses elegidos (total y por categoría, en € y %);
     reparto por categorías del mes del selector de periodo, con presupuesto, diferencia y variación respecto al mes anterior.
   · Cálculos en window.BudgetCompare (mismas reglas que el seguimiento). Meses sin movimientos: «Sin movimientos», nunca 0 €;
     meses sin presupuesto: «Sin presupuesto», distinto de un presupuesto de 0 €.
   · Reutiliza .card, .chart, .chart-legend, .table, .segmented, .field y las gráficas SVG (ov-plot) de Ahorros e Intereses.
   La pinta presupuestos-ui.js: BudgetCompareView.html(ctx) y BudgetCompareView.bind(root, rerender). */
(function () {
  'use strict';
  var X = window.BudgetCompare, B = window.Budgets, A = window.Accounts, C = window.Categories;
  if (!X || !B || !A) return;

  var SEC = 'presupuestos', NBSP = ' ';
  var MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  var ABBR = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var W = 300, HT = 200, charts = {}, ctx = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n, sign) { var p = Math.abs(n).toFixed(2).split('.'); return (n <= -0.005 ? '−' : sign && n >= 0.005 ? '+' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function money(n, size, tone, sign) {
    var t = fmt(n, sign), i = t.lastIndexOf(',');
    return '<span class="amount amount--' + size + (tone ? ' amount--' + tone : '') + '">' + esc(t.slice(0, i)) + '<span class="amount__decimals">' + esc(t.slice(i)) + '</span></span>';
  }
  function pct(n, sign) { return n == null ? '—' : (n <= -0.05 ? '−' : sign && n >= 0.05 ? '+' : '') + Math.abs(n).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + NBSP + '%'; }
  function monthLong(k) { var p = k.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
  function monthShort(k) { var p = k.split('-'); return ABBR[+p[1] - 1] + ' ' + p[0]; }
  function nameOf(id) {
    if (id == null) return 'Todos los gastos';
    if (id === '__none__') return 'Sin categoría';
    var c = ctx.cats.filter(function (x) { return x.id === id; })[0];
    return c ? c.name + (c.is_archived ? ' (archivada)' : '') : 'Categoría desconocida';
  }
  function get(k) { return App.filters.get(SEC, k); }
  function set(k, v) { App.filters.set(SEC, k, v); }
  function opt(v, label, sel) { return '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function meta(t) { return '<span class="meta">' + esc(t) + '</span>'; }

  /* Celdas con los estados sin inventar datos */
  function budgetCell(v) { return v == null ? meta('Sin presupuesto') : money(v, 'sm'); }
  function spentCell(v) { return v == null ? meta('Sin movimientos') : money(v, 'sm'); }
  function diffCell(r) {
    if (r.budget == null || r.spent == null) return meta('—');
    return money(r.diff, 'sm', r.diff < 0 ? 'negative' : '', false) + (r.diff < 0 ? '<br>' + meta('exceso') : '');
  }
  function pctCell(r) { return r.state === 'cero' ? meta('Presupuesto de 0 €') : r.pct == null ? meta('—') : '<span' + (r.pct > 100 ? ' class="bc-over"' : '') + '>' + pct(r.pct) + '</span>'; }
  /* Variación del gasto: subir es gastar más (en rojo), bajar es gastar menos (en verde) */
  function varCell(v, short) {
    if (!v) return meta(short ? '—' : 'Sin comparación');
    if (v.dir === 'igual') return '<span class="bc-var">= ' + esc(fmt(0)) + '</span>';
    var up = v.dir === 'sube';
    return '<span class="bc-var bc-var--' + (up ? 'up' : 'down') + '">' + (up ? '↑ ' : '↓ ') + esc(fmt(v.delta, true)) + (v.pct == null ? '' : ' (' + esc(pct(v.pct, true)) + ')') + '</span>' +
      (short ? '' : '<span class="visually-hidden">' + (up ? ' Aumenta' : ' Disminuye') + '</span>');
  }
  function varText(v) { return !v ? 'sin comparación' : v.dir === 'igual' ? 'igual' : (v.dir === 'sube' ? 'aumenta ' : 'disminuye ') + fmt(Math.abs(v.delta)) + (v.pct == null ? '' : ' (' + pct(Math.abs(v.pct)) + ')'); }

  /* ---------- Gráficas SVG (mismo marcado que Ahorros e Intereses) ---------- */
  function grid() { var g = '', i; for (i = 0; i < 5; i++) { var y = i === 4 ? HT - 1 : i * (HT / 4); g += '<line x1="0" x2="' + W + '" y1="' + y + '" y2="' + y + '"/>'; } return '<g class="chart__grid">' + g + '</g>'; }
  function xLabels(keys) {
    var n = keys.length, step = n > 12 ? Math.ceil(n / 6) : 1, out = '';
    keys.forEach(function (k, i) { var p = k.split('-'), show = i % step === 0 || i === n - 1; out += '<span>' + (show ? ABBR[+p[1] - 1] + (i === 0 || p[1] === '01' || step > 1 ? '<small>' + p[0].slice(2) + '</small>' : '') : '') + '</span>'; });
    return '<div class="chart__x ih-x" aria-hidden="true">' + out + '</div>';
  }
  function plot(id, svg, label, keys, tip) {
    charts[id] = { n: keys.length, tip: tip };
    return '<div class="ov-plot ih-plot bc-plot" data-chart="' + id + '"><svg class="chart__plot" viewBox="0 0 ' + W + ' ' + HT + '" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' + grid() + svg + '</svg>' +
      '<div class="ov-guide" hidden></div><div class="chart-tooltip ov-tip" role="presentation" hidden></div></div>' + xLabels(keys);
  }
  function hgt(v, max) { return max > 0 ? Math.max(v / max * (HT - 8), v > 0 ? 1 : 0) : 0; }
  function tipLine(name, value, cls) { return '<span class="chart-legend__item' + (cls ? ' ' + cls : '') + '"><span>' + esc(name) + '</span><span class="amount amount--xs">' + esc(value) + '</span></span>'; }
  function legend(items) { return '<ul class="chart-legend" aria-label="Leyenda">' + items.map(function (x) { return '<li class="chart-legend__item ' + x[0] + '">' + esc(x[1]) + '</li>'; }).join('') + '</ul>'; }

  /* 1) Presupuesto frente a gasto real, mes a mes, de un año */
  function yearCard(keys, obj, year) {
    var rows = X.series(ctx.items, ctx.budgets, keys, ctx.today, obj), tot = X.yearTotals(rows), name = nameOf(obj);
    var max = 0; rows.forEach(function (r) { max = Math.max(max, r.budget || 0, r.spent || 0); });
    var slot = W / keys.length, bw = Math.max(1, slot * 0.32), svg = '';
    rows.forEach(function (r, i) {
      var x0 = i * slot + slot * 0.16;
      if (r.budget != null && r.budget > 0) { var h1 = hgt(r.budget, max); svg += '<rect class="chart__bar bc-bud" x="' + x0.toFixed(2) + '" width="' + bw.toFixed(2) + '" y="' + (HT - h1).toFixed(2) + '" height="' + h1.toFixed(2) + '"/>'; }
      if (r.spent != null && r.spent > 0) {
        // Gasto hasta el límite en el color de gastos; lo que lo supera, encima y en otro color (exceso)
        var h2 = hgt(r.spent, max), x1 = (x0 + bw + slot * 0.04).toFixed(2), over = r.state === 'superado' || r.state === 'cero', hb = over && r.budget > 0 ? hgt(r.budget, max) : 0;
        if (!over || hb > 0) svg += '<rect class="chart__bar bc-spent" x="' + x1 + '" width="' + bw.toFixed(2) + '" y="' + (HT - (over ? hb : h2)).toFixed(2) + '" height="' + (over ? hb : h2).toFixed(2) + '"/>';
        if (over) svg += '<rect class="chart__bar bc-spent--over" x="' + x1 + '" width="' + bw.toFixed(2) + '" y="' + (HT - h2).toFixed(2) + '" height="' + Math.max(1, h2 - hb - (hb > 0 ? 1.5 : 0)).toFixed(2) + '"/>';
      }
    });
    var chart = rows.every(function (r) { return r.spent == null && r.budget == null; }) ? '<p class="meta">No hay movimientos ni presupuestos en ' + year + '.</p>'
      : plot('bc-year', svg, 'Presupuesto frente a gasto real de ' + name + ' en ' + year, keys, function (i) {
        var r = rows[i];
        return '<span class="meta">' + esc(monthLong(r.key)) + '</span>' + tipLine('Presupuestado', r.budget == null ? 'Sin presupuesto' : fmt(r.budget), 'bc-key-bud') +
          tipLine('Gastado', r.spent == null ? 'Sin movimientos' : fmt(r.spent), 'bc-key-spent') +
          (r.budget != null && r.spent != null ? tipLine(r.diff < 0 ? 'Exceso' : 'Diferencia', fmt(Math.abs(r.diff)), '') : '') +
          (r.pct != null ? '<span class="meta">' + esc(pct(r.pct)) + ' consumido</span>' : '') + (r.vsPrev ? '<span class="meta">Vs mes anterior: ' + esc(varText(r.vsPrev)) + '</span>' : '');
      }) + legend([['bc-key-bud', obj == null ? 'Presupuesto total' : 'Presupuesto de la categoría'], ['bc-key-spent', 'Gasto real'], ['bc-key-over', 'Exceso sobre el presupuesto']]);
    var body = rows.map(function (r) {
      return '<tr data-bc-month="' + r.key + '"><th scope="row">' + esc(monthLong(r.key)) + '</th><td class="num">' + budgetCell(r.budget) + '</td><td class="num">' + spentCell(r.spent) + '</td><td class="num">' + diffCell(r) + '</td>' +
        '<td class="num">' + pctCell(r) + '</td><td class="num hide-sm">' + varCell(r.vsPrev, true) + '</td></tr>';
    }).join('');
    var c = tot.compared;
    var foot = '<tr><th scope="row">Total ' + year + '</th><td class="num">' + (tot.budget == null ? meta('Sin presupuesto') : money(tot.budget, 'sm') + '<br>' + meta(tot.monthsWithBudget + (tot.monthsWithBudget === 1 ? ' mes' : ' meses'))) + '</td>' +
      '<td class="num">' + (tot.spent == null ? meta('Sin movimientos') : money(tot.spent, 'sm') + '<br>' + meta(tot.monthsWithData + (tot.monthsWithData === 1 ? ' mes' : ' meses'))) + '</td>' +
      '<td class="num">' + (c ? money(c.diff, 'sm', c.diff < 0 ? 'negative' : '') : meta('—')) + '</td><td class="num">' + (c ? pctCell(c) : meta('—')) + '</td><td class="hide-sm"></td></tr>';
    return '<section class="card chart" aria-labelledby="bc-year-t"><div class="chart__head"><h3 id="bc-year-t">Presupuesto frente a gasto real · ' + esc(name) + ' · ' + year + '</h3></div>' + chart +
      '<div class="table-wrap"><table class="table ih-table bc-table"><caption class="visually-hidden">Presupuesto y gasto por mes de ' + esc(name) + ' en ' + year + '</caption><thead><tr><th scope="col">Mes</th><th scope="col" class="num">Presupuestado</th><th scope="col" class="num">Gastado</th>' +
      '<th scope="col" class="num">Diferencia</th><th scope="col" class="num">% consumido</th><th scope="col" class="num hide-sm">Vs mes anterior</th></tr></thead><tbody>' + body + '</tbody><tfoot>' + foot + '</tfoot></table></div>' +
      '<p class="meta" style="margin:0">Diferencia = presupuesto − gasto (en rojo, el exceso). El total anual de diferencia y % solo suma los meses que tienen a la vez presupuesto y movimientos.</p></section>';
  }

  /* 2) Evolución del gasto (hasta 24 meses) */
  function evoCard(all, obj) {
    var keys = all.slice(-24), rows = X.series(ctx.items, ctx.budgets, keys, ctx.today, obj), vals = rows.filter(function (r) { return r.spent != null; });
    if (!vals.length) return '';
    var max = 0; rows.forEach(function (r) { max = Math.max(max, r.spent || 0, r.budget || 0); });
    var slot = W / keys.length, d = '', open = false, dots = '', bud = '', bOpen = false;
    function y(v) { return (HT - 4 - hgt(v, max)).toFixed(2); }
    rows.forEach(function (r, i) {
      var x = ((i + 0.5) * slot).toFixed(2);
      if (r.spent == null) open = false; else { d += (open ? 'L' : 'M') + x + ' ' + y(r.spent); open = true; dots += '<circle class="bc-dot" cx="' + x + '" cy="' + y(r.spent) + '" r="2.5"/>'; }
      if (r.budget == null) bOpen = false; else { bud += (bOpen ? 'L' : 'M') + (i * slot).toFixed(2) + ' ' + y(r.budget) + 'L' + ((i + 1) * slot).toFixed(2) + ' ' + y(r.budget); bOpen = true; }
    });
    var hi = vals.reduce(function (a, r) { return r.spent > a.spent ? r : a; }), lo = vals.reduce(function (a, r) { return r.spent < a.spent ? r : a; });
    return '<section class="card chart" aria-labelledby="bc-evo-t"><div class="chart__head"><h3 id="bc-evo-t">Evolución del gasto · ' + esc(nameOf(obj)) + '</h3><span class="meta">' + esc(monthShort(keys[0])) + ' – ' + esc(monthShort(keys[keys.length - 1])) + '</span></div>' +
      plot('bc-evo', (bud ? '<path class="chart__line chart__line--compare" d="' + bud + '"/>' : '') + '<path class="chart__line bc-line" d="' + d + '"/>' + dots, 'Evolución mensual del gasto de ' + nameOf(obj), keys, function (i) {
        var r = rows[i];
        return '<span class="meta">' + esc(monthLong(r.key)) + '</span>' + tipLine('Gastado', r.spent == null ? 'Sin movimientos' : fmt(r.spent), 'bc-key-spent') + tipLine('Presupuestado', r.budget == null ? 'Sin presupuesto' : fmt(r.budget), 'bc-key-bud') +
          '<span class="meta">Vs mes anterior: ' + esc(varText(r.vsPrev)) + '</span>';
      }) + legend([['bc-key-spent', 'Gasto real'], ['bc-key-bud bc-key-dash', 'Presupuesto (si lo hay)']]) +
      '<div class="grid grid--2 bc-stats"><div class="stat"><span class="label">Mes con más gasto</span>' + money(hi.spent, 'md') + meta(monthLong(hi.key)) + '</div>' +
      '<div class="stat"><span class="label">Mes con menos gasto</span>' + money(lo.spent, 'md') + meta(monthLong(lo.key)) + '</div></div></section>';
  }

  /* 3) Comparar dos meses */
  function hbars(rows, cls) {
    var max = 0; rows.forEach(function (r) { cls.forEach(function (c) { max = Math.max(max, r[c[0]] || 0); }); });
    return rows.map(function (r) {
      return '<div class="bc-hrow"><span class="bc-hname">' + esc(nameOf(r.id)) + '</span><span class="bc-hbars">' + cls.map(function (c) {
        var v = r[c[0]];
        return '<span class="bc-hbar ' + c[1] + '"><span style="width:' + (v == null || max <= 0 ? 0 : Math.max(v > 0 ? 1 : 0, v / max * 55)).toFixed(1) + '%"></span><span class="bc-hval">' + (v == null ? 'Sin movimientos' : esc(fmt(v))) + '</span></span>';
      }).join('') + '</span></div>';
    }).join('');
  }
  function compareCard(all) {
    if (all.length < 1) return '';
    var kb = get('cmpB'), ka = get('cmpA');
    if (all.indexOf(kb) < 0) kb = all.indexOf(ctx.month) >= 0 ? ctx.month : all[all.length - 1];
    if (all.indexOf(ka) < 0 || ka === kb) ka = all[Math.max(0, all.indexOf(kb) - 1)];
    var c = X.compare(ctx.items, ctx.budgets, ka, kb, ctx.today);
    function sel(id, label, val) { return '<div class="field"><label class="label" for="' + id + '">' + label + '</label><select class="select" id="' + id + '">' + all.slice().reverse().map(function (k) { return opt(k, monthLong(k), k === val); }).join('') + '</select></div>'; }
    function side(k, m, v) {
      return '<div class="stat"><span class="label">' + esc(monthLong(k)) + '</span>' + (m.spent == null ? '<span class="meta">Sin movimientos</span>' : money(m.spent, 'lg')) +
        '<span class="meta">' + (v.budget == null ? 'Sin presupuesto total' : 'Presupuesto ' + fmt(v.budget) + (v.diff == null ? '' : v.diff < 0 ? ' · exceso ' + fmt(-v.diff) : ' · sobran ' + fmt(v.diff))) + '</span></div>';
    }
    var t = c.total, head = !t ? '<span class="meta">No se puede comparar: ' + (c.a.spent == null && c.b.spent == null ? 'ninguno de los dos meses tiene' : (c.a.spent == null ? monthLong(ka) : monthLong(kb)) + ' no tiene') + ' movimientos.</span>'
      : '<span class="bc-big">' + (t.dir === 'igual' ? 'El gasto es igual' : 'El gasto ' + (t.dir === 'sube' ? 'ha aumentado' : 'ha disminuido')) + '</span>' + varCell(t);
    var rows = c.rows.map(function (r) { return '<tr><th scope="row">' + esc(nameOf(r.id)) + '</th><td class="num">' + spentCell(r.a) + '</td><td class="num">' + spentCell(r.b) + '</td><td class="num">' + varCell(r.change, true) + '</td></tr>'; }).join('');
    return '<section class="card chart" aria-labelledby="bc-cmp-t"><div class="chart__head"><h3 id="bc-cmp-t">Comparar dos meses</h3></div>' +
      '<div class="fi-filters bc-pick">' + sel('bc-a', 'Mes de referencia', ka) + sel('bc-b', 'Comparar con', kb) + '</div>' +
      '<div class="grid grid--2 bc-stats">' + side(ka, c.a, c.budgetA) + side(kb, c.b, c.budgetB) + '</div><div class="bc-verdict" role="status">' + head + '</div>' +
      (c.rows.length ? '<div class="bc-hchart" role="img" aria-label="Gasto por categoría en ' + esc(monthLong(ka)) + ' y ' + esc(monthLong(kb)) + '">' + hbars(c.rows, [['a', 'bc-key-bud'], ['b', 'bc-key-spent']]) + '</div>' +
        legend([['bc-key-bud', monthLong(ka)], ['bc-key-spent', monthLong(kb)]]) : '') +
      '<div class="table-wrap"><table class="table ih-table bc-table"><caption class="visually-hidden">Gasto por categoría en dos meses</caption><thead><tr><th scope="col">Categoría</th><th scope="col" class="num">' + esc(monthShort(ka)) + '</th><th scope="col" class="num">' + esc(monthShort(kb)) + '</th><th scope="col" class="num">Variación</th></tr></thead>' +
      '<tbody>' + (rows || '<tr><td colspan="4" class="meta">Sin gastos en ninguno de los dos meses.</td></tr>') + '</tbody><tfoot><tr><th scope="row">Total</th><td class="num">' + spentCell(c.a.spent) + '</td><td class="num">' + spentCell(c.b.spent) + '</td><td class="num">' + varCell(c.total, true) + '</td></tr></tfoot></table></div></section>';
  }

  /* 4) Por categorías en el mes del selector de periodo */
  function catCard(k) {
    var r = X.byCategory(ctx.items, ctx.budgets, k, ctx.today, ctx.cats), m = r.month;
    var head = '<div class="chart__head"><h3 id="bc-cat-t">Por categorías · ' + esc(monthLong(k)) + '</h3><span class="meta">' + (m.spent == null ? 'Sin movimientos' : 'Gasto real ' + esc(fmt(m.spent))) + '</span></div>';
    if (!r.rows.length) return '<section class="card chart" aria-labelledby="bc-cat-t">' + head + '<p class="meta">' + (m.has ? 'No hay gastos ni presupuestos por categoría este mes ni el anterior.' : 'No hay movimientos registrados en este mes.') + '</p></section>';
    var dist = r.rows.filter(function (x) { return x.spent > 0; });
    var top = dist.reduce(function (a, x) { return Math.max(a, x.share || 0); }, 0);
    var bars = dist.map(function (x) {
      return '<div class="bc-hrow"><span class="bc-hname">' + esc(nameOf(x.id)) + '</span><span class="bc-hbars"><span class="bc-hbar bc-key-spent"><span style="width:' + Math.max(1, top > 0 ? x.share / top * 55 : 0).toFixed(1) + '%"></span><span class="bc-hval">' + esc(fmt(x.spent)) + ' · ' + esc(pct(x.share)) + '</span></span></span></div>';
    }).join('');
    var body = r.rows.map(function (x) {
      return '<tr><th scope="row">' + esc(nameOf(x.id)) + '</th><td class="num">' + (x.id === '__none__' ? meta('—') : budgetCell(x.budget)) + '</td><td class="num">' + spentCell(x.spent) + '</td><td class="num">' + diffCell(x) + '</td>' +
        '<td class="num">' + varCell(x.vsPrev, true) + '</td><td class="num hide-sm">' + (x.share == null ? meta('—') : pct(x.share)) + '</td></tr>';
    }).join('');
    return '<section class="card chart" aria-labelledby="bc-cat-t">' + head +
      (dist.length ? '<h4 class="sv-h4">Reparto del gasto</h4><div class="bc-hchart" role="img" aria-label="Reparto del gasto por categorías en ' + esc(monthLong(k)) + '">' + bars + '</div>' : '') +
      '<div class="table-wrap"><table class="table ih-table bc-table"><caption class="visually-hidden">Presupuesto y gasto por categoría en ' + esc(monthLong(k)) + '</caption><thead><tr><th scope="col">Categoría</th><th scope="col" class="num">Presupuesto</th><th scope="col" class="num">Gasto real</th><th scope="col" class="num">Diferencia</th>' +
      '<th scope="col" class="num">Vs ' + esc(monthShort(X.shift(k, -1)).split(' ')[0]) + '</th><th scope="col" class="num hide-sm">% del total</th></tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<p class="meta" style="margin:0">La variación compara el gasto de cada categoría con ' + esc(monthLong(X.shift(k, -1)).toLowerCase()) + '. El mes se elige con el selector de periodo.</p></section>';
  }

  function html(c) {
    ctx = c; charts = {};
    var all = X.months(c.items, c.budgets, c.today);
    if (!all.length) return '<div class="fi-hist"><p class="meta">Todavía no hay movimientos ni presupuestos: la comparativa empezará con el primer mes que tenga datos.</p></div>';
    var years = []; all.forEach(function (k) { var y = +k.slice(0, 4); if (years.indexOf(y) < 0) years.push(y); });
    var year = +get('cmpAnio'); if (years.indexOf(year) < 0) year = years.indexOf(+c.month.slice(0, 4)) >= 0 ? +c.month.slice(0, 4) : years[years.length - 1];
    var now = c.today.slice(0, 7), keys = []; for (var m = 1; m <= 12; m++) { var k = year + '-' + (m < 10 ? '0' : '') + m; if (k <= now) keys.push(k); }
    // Qué se compara: el total o una categoría de gastos (con presupuesto o gasto en algún momento)
    var ids = {}; c.items.forEach(function (x) { if (x.type === 'gasto' && x.categoryId) ids[x.categoryId] = true; }); c.budgets.forEach(function (b) { if (b.category_id) ids[b.category_id] = true; });
    var catIds = Object.keys(ids).sort(function (a, b) { return nameOf(a).localeCompare(nameOf(b), 'es'); }), obj = get('cmpVer');
    if (obj !== '__none__' && catIds.indexOf(obj) < 0) obj = null;
    var tools = '<div class="fi-filters bc-tools"><div class="field"><label class="label" for="bc-year">Año</label><select class="select" id="bc-year">' + years.slice().reverse().map(function (y) { return opt(y, String(y), y === year); }).join('') + '</select></div>' +
      '<div class="field"><label class="label" for="bc-obj">Ver</label><select class="select" id="bc-obj">' + opt('', 'Todos los gastos (presupuesto total)', obj == null) +
      '<optgroup label="Una categoría">' + catIds.map(function (id) { return opt(id, nameOf(id), id === obj); }).join('') + opt('__none__', 'Sin categoría', obj === '__none__') + '</optgroup></select></div></div>';
    return '<div class="fi-hist bc-root">' + tools +
      '<p class="meta" style="margin:0">Gasto real: gastos registrados y confirmados hasta hoy, sin transferencias entre tus cuentas, ingresos ni intereses. «Presupuestado» es el presupuesto total del mes (las categorías se comparan con el suyo). Cada presupuesto cuenta solo en sus meses.</p>' +
      yearCard(keys, obj, year) + evoCard(all, obj) + '<div class="grid grid--2 bc-pair">' + compareCard(all) + catCard(c.month) + '</div></div>';
  }

  /* ---------- Eventos ---------- */
  function showTip(p, clientX) {
    var ch = charts[p.dataset.chart], tip = p.querySelector('.ov-tip'), guide = p.querySelector('.ov-guide');
    if (!ch || !tip) return;
    var r = p.getBoundingClientRect(), i = Math.min(ch.n - 1, Math.max(0, Math.floor((clientX - r.left) / (r.width || 1) * ch.n))), x = (i + 0.5) / ch.n * r.width;
    tip.innerHTML = ch.tip(i); tip.hidden = false; guide.hidden = false;
    guide.style.left = x + 'px'; tip.style.left = x + 'px'; tip.style.transform = x > r.width * 0.55 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
  }
  function bind(root, rerender) {
    function hide() { Array.prototype.forEach.call(root.querySelectorAll('.bc-plot .ov-tip, .bc-plot .ov-guide'), function (e) { e.hidden = true; }); }
    root.addEventListener('pointermove', function (e) { var p = e.target.closest && e.target.closest('.bc-plot'); if (p) showTip(p, e.clientX); else hide(); });
    root.addEventListener('pointerdown', function (e) { var p = e.target.closest && e.target.closest('.bc-plot'); if (p) showTip(p, e.clientX); });
    root.addEventListener('pointerleave', hide);
    root.addEventListener('change', function (e) {
      var id = e.target.id, map = { 'bc-year': 'cmpAnio', 'bc-obj': 'cmpVer', 'bc-a': 'cmpA', 'bc-b': 'cmpB' };
      if (!map[id]) return;
      set(map[id], e.target.value || null); rerender();
      var el = document.getElementById(id); if (el) el.focus();
    });
  }

  window.BudgetCompareView = { html: html, bind: bind };
})();
