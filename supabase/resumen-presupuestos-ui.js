/* Resumen de presupuestos (Inicio). Interfaz; el cálculo está en Dashboard.budgetsSummary (Budgets.spent/usage + BudgetAlerts.resolve/level).
   · Periodo: el del Dashboard. Un mes: seguimiento normal. Año o personalizado: límite ACUMULADO de los meses del periodo en que se aplica cada
     presupuesto (los meses a medias cuentan enteros). Los gastos son los que ya carga inicio-ui.js (sin consultas nuevas);
     aquí solo llegan además los presupuestos (Budgets.list) y los umbrales de aviso (BudgetAlerts.listSettings).
   · Solo gastos reales: sin transferencias, ingresos, intereses, pendientes ni gastos con fecha futura.
   · Barra por presupuesto y tres estados que se distinguen por color, etiqueta e icono: dentro del límite · cerca del límite (aviso configurado
     alcanzado) · excedido. El bloque NO lanza mensajes: los avisos los da BudgetAlerts una sola vez (contador del menú y un aviso breve).
   · Componentes de F1: .card, .progress, .badge, .notice, .empty, .btn. */
(function () {
  'use strict';
  var host = document.getElementById('inicio-budgets');
  var D = window.Dashboard;
  if (!host || !D) return;
  var SHOW = 4;
  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var STATE = {
    excedido:     { label: 'Excedido',          badge: 'badge--negative', bar: 'progress--negative' },
    proximo:      { label: 'Cerca del límite',  badge: 'badge--warning',  bar: 'progress--warning' },
    normal:       { label: 'Dentro del límite', badge: 'badge--positive', bar: '' },
    'sin-limite': { label: 'Sin límite válido', badge: 'badge--secondary', bar: '' }
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function pct(n) { return n == null ? '—' : n.toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' %'; }
  function monthText(k) { var p = k.split('-'); return MONTHS[+p[1] - 1] + ' ' + p[0]; }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function head(P) {
    var txt = P ? (P.kind === 'mes' ? P.label : P.label + ' · ' + P.months.length + ' meses' + (P.whole ? '' : ' completos (' + cap(monthText(P.months[0])) + ' – ' + monthText(P.months[P.months.length - 1]) + ')')) : '';
    return '<div class="bs-head"><div><h3 id="bs-t">Presupuestos</h3>' + (P ? '<span class="meta">' + esc(txt) + ' · solo gastos reales</span>' : '') + '</div>' +
      '<a class="btn btn--ghost btn--sm" href="#presupuestos">Ver presupuestos' + icon('i-next', 'icon--sm') + '</a></div>';
  }

  function item(r, wide) {
    var m = STATE[r.state], tag = r.state === 'proximo' ? 'Aviso del ' + r.threshold + ' %' : m.label;
    var rest = r.state === 'excedido' ? '<span class="bs-rest bs-rest--over">Exceso <b class="num">' + esc(D.money(r.excess)) + '</b></span>'
      : '<span class="bs-rest">Quedan <b class="num">' + esc(D.money(r.remaining)) + '</b></span>';
    var name = r.scope === 'total' ? 'Presupuesto total' : r.name;
    return '<li class="bs-item bs-item--' + r.state + (wide ? ' bs-item--total' : '') + '" aria-label="' + esc(name + ': ' + D.money(r.spent) + ' gastados de ' + D.money(r.limit) + ', ' + pct(r.pct) + '. ' + tag) + '">' +
      '<div class="bs-item__top"><span class="bs-item__name">' + esc(name) + (r.scope === 'total' ? '<span class="meta"> · todos los gastos</span>' : '') + '</span>' +
      '<span class="badge ' + m.badge + '">' + esc(tag) + '</span></div>' +
      '<span class="progress ' + m.bar + '" aria-hidden="true"><span class="progress__bar" style="width:' + (r.bar || 0).toFixed(1) + '%"></span></span>' +
      '<div class="bs-item__foot"><span class="meta"><b class="num bs-spent">' + esc(D.money(r.spent)) + '</b> de <span class="num">' + esc(D.money(r.limit)) + '</span> · ' + esc(pct(r.pct)) + '</span>' + rest + '</div>' +
      (r.of > 1 ? '<span class="meta bs-acc">Límite acumulado: ' + (r.monthly != null ? esc(D.money(r.monthly)) + ' × ' : '') + r.months + (r.months === 1 ? ' mes' : ' meses') + (r.months < r.of ? ' de ' + r.of + ' (no se aplica en todos)' : '') + '</span>' : '') + '</li>';
  }

  // d = { budgets, settings, missing, items, cats, P (DashPeriod), today, error }
  function render(d) {
    var P = d.P;
    if (d.error) {
      host.innerHTML = head(P) + '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span><span class="notice__title">No se ha podido cargar el resumen de presupuestos</span>' + esc(d.error) +
        ' <button type="button" class="btn btn--secondary btn--sm" data-bs-retry>Reintentar</button></span></div>';
      return;
    }
    var s = D.budgetsSummary({ budgets: d.budgets, items: d.items, settings: d.settings, cats: d.cats, months: P.months, today: d.today });
    if (!s.any) {
      host.innerHTML = head(null) + '<div class="empty bs-empty">' + icon('i-budget', 'icon--xl') + '<p><b>Aún no tienes presupuestos</b></p>' +
        '<p class="meta">Pon un límite de gasto mensual, total o por categoría, y aquí verás cuánto llevas gastado.</p>' +
        (d.missing ? '<p class="meta">Falta ejecutar el SQL «F9.1-presupuestos» en Supabase.</p>' : '<button type="button" class="btn btn--primary btn--sm" data-bs-new>' + icon('i-plus', 'icon--sm') + 'Crear presupuesto</button>') + '</div>';
      return;
    }
    if (!s.inMonth) {
      host.innerHTML = head(P) + '<div class="empty bs-empty"><p>Ningún presupuesto se aplica en ' + esc(P.title) + '.</p><a class="btn btn--secondary btn--sm" href="#presupuestos">Ver presupuestos</a></div>';
      return;
    }
    var c = s.count, chips = [];
    if (c.excedido) chips.push('<span class="badge badge--negative">' + c.excedido + (c.excedido === 1 ? ' excedido' : ' excedidos') + '</span>');
    if (c.proximo) chips.push('<span class="badge badge--warning">' + c.proximo + ' cerca del límite</span>');
    if (c.normal) chips.push('<span class="badge badge--positive">' + c.normal + ' dentro del límite</span>');
    var more = s.cats.length - SHOW, notes = [];
    if (more > 0) notes.push('<a href="#presupuestos">Ver ' + more + (more === 1 ? ' presupuesto más' : ' presupuestos más') + '</a>');
    if (s.skipped.pendiente || s.skipped.futuro) notes.push((s.skipped.pendiente + s.skipped.futuro) + ((s.skipped.pendiente + s.skipped.futuro) === 1 ? ' gasto pendiente o con fecha futura aún no cuenta.' : ' gastos pendientes o con fecha futura aún no cuentan.'));
    host.innerHTML = head(P) + '<div class="bs-chips" role="status">' + chips.join('') + '</div>' +
      '<ul class="bs-list" aria-labelledby="bs-t">' + (s.total ? item(s.total, true) : '') + s.cats.slice(0, SHOW).map(function (r) { return item(r, false); }).join('') + '</ul>' +
      (notes.length ? '<p class="meta">' + notes.join(' · ') + '</p>' : '');
  }

  host.addEventListener('click', function (e) {
    if (e.target.closest('[data-bs-retry]')) { document.dispatchEvent(new CustomEvent('budgetsretry')); return; }
    if (e.target.closest('[data-bs-new]')) { if (window.BudgetsUI && window.BudgetsUI.create) window.BudgetsUI.create(); else location.hash = '#presupuestos'; }
  });

  window.BudgetsSummaryUI = {
    loading: function () { if (!host.firstChild) host.innerHTML = head(null) + '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando presupuestos…</div>'; },
    update: render
  };
})();
