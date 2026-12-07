/* Resumen de ahorros (Inicio). Interfaz; el cálculo está en Dashboard.savingsSummary (que reutiliza Savings, Goals y RemunerationSummary).
   Los datos llegan de inicio-ui.js: Movements.load (todo), Goals.list, InterestHistory.load e InterestEstimate.loadData. Aquí no hay consultas.
   · Ahorro acumulado (ingresos − gastos desde el primer movimiento) y «Asignado a objetivos» se muestran por separado: lo asignado es dinero
     reservado dentro de tus cuentas, ya incluido en el patrimonio; no se suma a nada.
   · Solo objetivos ACTIVOS, con barra de progreso, conseguido y restante. Al pulsar uno se abre su detalle (el de la pestaña Objetivos).
   · Intereses del periodo del Dashboard: cobrados (solo abonos del banco) y, aparte y con otro estilo, lo generado según la estimación
     (no es dinero recibido). El ahorro acumulado y los objetivos NO dependen del periodo.
   · Componentes de F1: .card, .label, .amount, .progress, .badge, .meta, .empty, .btn. */
(function () {
  'use strict';
  var host = document.getElementById('inicio-savings');
  var D = window.Dashboard;
  if (!host || !D) return;
  var SHOW = 3;
  var MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function amount(n, size, tone, sign) {
    var p = D.parts(n), neg = p.neg, t = tone || (neg ? 'negative' : '');
    return '<span class="amount amount--' + size + (t ? ' amount--' + t : '') + '">' + (neg ? '−' : sign && n >= 0.005 ? '+' : '') + p.int + '<span class="amount__decimals">,' + p.dec + '&nbsp;€</span></span>';
  }
  function pct(n) { return n.toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' %'; }
  function monthYear(key) { var p = String(key).split('-'); return MONTHS[+p[1] - 1] + ' de ' + p[0]; }
  function shortDay(iso) { var p = iso.split('-'); return +p[2] + ' ' + MONTHS[+p[1] - 1].slice(0, 3) + ' ' + p[0]; }
  function head() {
    return '<div class="sv2-head"><h3 id="sv2-t">Ahorros</h3><a class="btn btn--ghost btn--sm" href="#ahorros" data-sv2-tab="resumen">Ver ahorros' + icon('i-next', 'icon--sm') + '</a></div>';
  }
  function stat(label, body, meta, cls) {
    return '<div class="stat sv2-stat' + (cls ? ' ' + cls : '') + '"><span class="label">' + label + '</span>' + body + '<span class="meta">' + meta + '</span></div>';
  }

  function goalRow(g) {
    var status = g.reached ? '<span class="sv2-goal__state"><span class="badge badge--positive">Conseguido</span>' + (g.excess > 0 ? '<span class="meta">+' + esc(D.money(g.excess)) + ' de más</span>' : '') + '</span>'
      : '<span class="meta">Faltan ' + esc(D.money(g.remaining)) + '</span>';
    var label = g.name + ': ' + D.money(g.achieved) + ' de ' + D.money(g.target) + ', ' + pct(g.percent) + (g.reached ? ', conseguido' : ', faltan ' + D.money(g.remaining)) + '. Ver el objetivo';
    return '<li><button type="button" class="sv2-goal" data-sv2-goal="' + esc(g.id) + '" aria-label="' + esc(label) + '">' +
      '<span class="sv2-goal__top"><span class="sv2-goal__name">' + esc(g.name) + '</span><span class="sv2-goal__pct">' + esc(pct(g.percent)) + '</span></span>' +
      '<span class="progress' + (g.reached ? ' progress--positive' : '') + '" aria-hidden="true"><span class="progress__bar" style="width:' + g.bar.toFixed(1) + '%"></span></span>' +
      '<span class="sv2-goal__foot"><span class="meta"><span class="num">' + esc(D.money(g.achieved)) + '</span> de <span class="num">' + esc(D.money(g.target)) + '</span></span>' + status + '</span></button></li>';
  }

  // d = { items, calc, goals, contributions, goalsMissing, paid, est, estimate, P, today, error }
  function render(d) {
    if (d.error) {
      host.innerHTML = head() + '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span><span class="notice__title">No se ha podido cargar el resumen de ahorros</span>' + esc(d.error) +
        ' <button type="button" class="btn btn--secondary btn--sm" data-sv2-retry>Reintentar</button></span></div>';
      return;
    }
    var s = D.savingsSummary({ items: d.items, calcIds: d.calc, goals: d.goals, contributions: d.contributions, paid: d.paid, est: d.est, estimate: d.estimate, P: d.P, today: d.today }), i = s.interest;
    var top = '<div class="sv2-grid">' +
      stat('Ahorro acumulado', amount(s.accumulated, 'md', null, true), s.firstMonth ? 'Ingresos − gastos desde ' + esc(monthYear(s.firstMonth)) + ' · no depende del periodo' : 'Aún no hay ingresos ni gastos') +
      stat('Asignado a objetivos', amount(s.assigned, 'md'), 'Reservado dentro de tus cuentas: ya está en el patrimonio, no se suma') + '</div>';

    var goals;
    if (d.goalsMissing) goals = '<p class="meta">Los objetivos no están disponibles todavía.</p>';
    else if (!s.goals.length) goals = '<div class="sv2-none"><span class="meta">No tienes objetivos activos' + (s.paused ? ' (' + s.paused + (s.paused === 1 ? ' en pausa' : ' en pausa') + ')' : '') + '.</span>' +
      '<a class="btn btn--secondary btn--sm" href="#ahorros" data-sv2-tab="objetivos">' + icon('i-goals', 'icon--sm') + 'Ir a objetivos</a></div>';
    else {
      var more = s.goals.length - SHOW;
      goals = '<ul class="sv2-goals" aria-label="Objetivos activos">' + s.goals.slice(0, SHOW).map(goalRow).join('') + '</ul>' +
        (more > 0 || s.paused ? '<p class="meta">' + (more > 0 ? '<a href="#ahorros" data-sv2-tab="objetivos">Ver ' + more + (more === 1 ? ' objetivo activo más' : ' objetivos activos más') + '</a>' : '') +
          (more > 0 && s.paused ? ' · ' : '') + (s.paused ? s.paused + (s.paused === 1 ? ' objetivo en pausa no se muestra.' : ' objetivos en pausa no se muestran.') : '') + '</p>' : '');
    }

    var est, range = i.from === i.until ? 'el ' + shortDay(i.from) : 'del ' + shortDay(i.from) + ' al ' + shortDay(i.until);
    if (!i.started) est = '<span class="meta">El periodo aún no ha empezado</span>';
    else if (!i.remunerated) est = '<span class="meta">Sin cuentas remuneradas</span>';
    else if (i.estimated == null) est = '<span class="meta">No se puede estimar' + (i.estimatedMissing.length ? ' (' + esc(i.estimatedMissing.join(', ')) + ')' : '') + '</span>';
    else est = amount(i.estimated, 'md', 'neutral');
    var interest = '<div class="sv2-sub"><h4 class="label">Intereses · ' + esc(i.label) + '</h4></div><div class="sv2-grid sv2-int">' +
      stat('Cobrados', amount(i.net, 'md', 'positive'),
        !i.started ? 'El periodo aún no ha empezado' : !i.net ? 'Ningún interés cobrado en el periodo'
          : 'Netos' + (i.count ? ': ' + i.count + (i.count === 1 ? ' abono del banco' : ' abonos del banco') + ' (bruto ' + esc(D.money(i.gross)) + ')' : '') +
            (i.manual ? (i.count ? ' y ' : ': ') + esc(D.money(i.manual)) + ' registrados como ingreso sin detalle de abono' : '') + '. Están dentro de los ingresos.') +
      stat('Generados <span class="badge badge--secondary sv2-est">Estimación</span>', est,
        i.started && i.remunerated ? 'Brutos, ' + esc(range) + '. No es dinero recibido y no se suma a lo cobrado' + (i.estimatedPartial ? ' (faltan datos de algunos días)' : '') + '.' : 'Las estimaciones salen de las cuentas remuneradas.', 'sv2-stat--est') + '</div>';

    host.innerHTML = head() + top + '<div class="sv2-sub"><h4 class="label">Objetivos activos</h4></div>' + goals + interest;
  }

  function goTab(tab) { if (window.App) App.filters.set('ahorros', 'pestana', tab === 'objetivos' ? 'objetivos' : null); }
  host.addEventListener('click', function (e) {
    if (e.target.closest('[data-sv2-retry]')) { document.dispatchEvent(new CustomEvent('savingsretry')); return; }
    var l = e.target.closest('[data-sv2-tab]'); if (l) { goTab(l.dataset.sv2Tab); return; }   // el enlace sigue a #ahorros
    var g = e.target.closest('[data-sv2-goal]'); if (!g) return;
    if (window.GoalsUI && window.GoalsUI.openDetail) window.GoalsUI.openDetail(g.dataset.sv2Goal);
    else { goTab('objetivos'); location.hash = '#ahorros'; }
  });

  window.SavingsSummaryUI = {
    loading: function () { if (!host.firstChild) host.innerHTML = head() + '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando ahorros…</div>'; },
    update: render
  };
})();
