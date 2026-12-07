/* Últimos movimientos (Inicio). Interfaz; el formato de cada fila está en Dashboard.recentRow y los datos llegan de inicio-ui.js
   (Dashboard.recentInPeriod sobre los movimientos del periodo ya cargados: los más recientes dentro del periodo del Dashboard y hasta hoy).
   · Ingresos, gastos, transferencias e ingresos por intereses se distinguen por icono, etiqueta y color (los mismos de Movimientos).
   · Una transferencia es UNA fila con origen → destino y sin signo: no es ingreso ni gasto.
   · Los pendientes llevan su etiqueta; los movimientos con fecha futura no salen (aún no han pasado).
   · Al pulsar: ingreso o gasto → su edición (MovementsUI.edit); transferencia → su detalle (TransfersUI.detail), desde el que se edita.
   · Componentes de F1: .card, .icon-box, .badge, .amount, .meta, .empty, .btn. */
(function () {
  'use strict';
  var host = document.getElementById('inicio-recent');
  var D = window.Dashboard;
  if (!host || !D) return;
  var LIMIT = 8, byKey = {};
  var ICON = {
    ingreso:       { ico: 'i-income',   ic: 'icon--income',  badge: 'badge--positive' },
    interes:       { ico: 'i-interest', ic: 'icon--income',  badge: 'badge--warning' },
    gasto:         { ico: 'i-expense',  ic: 'icon--expense', badge: 'badge--negative' },
    transferencia: { ico: 'i-transfer', ic: 'icon--accent',  badge: 'badge--accent' }
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function dateText(iso, withYear) {
    var p = String(iso).split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString('es-ES', withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }).replace('.', '');
  }
  function head(P) {
    return '<div class="lm-head"><div class="lm-head__t"><h3 id="lm-t">Últimos movimientos</h3>' + (P ? '<span class="meta">' + esc(P.label) + (P.current ? ' · hasta hoy' : '') + '</span>' : '') + '</div><a class="btn btn--ghost btn--sm" href="#movimientos">Ver todos' + icon('i-next', 'icon--sm') + '</a></div>';
  }

  function row(r, thisYear) {
    var m = ICON[r.kind], date = dateText(r.date, r.date.slice(0, 4) !== thisYear);
    var where = r.kind === 'transferencia'
      ? '<span class="tf-route"><span><span class="visually-hidden">De </span>' + esc(r.from) + '</span><span aria-hidden="true">→</span><span><span class="visually-hidden"> a </span>' + esc(r.to) + '</span></span>'
      : esc(r.account);
    var meta = '<time datetime="' + esc(r.date) + '">' + esc(date) + '</time>' + (r.category ? '<span>' + esc(r.category) + '</span>' : '') + '<span>' + where + '</span>';
    var action = r.kind === 'transferencia' ? 'Ver la transferencia' : 'Editar ' + (r.kind === 'gasto' ? 'el gasto' : 'el ingreso');
    return '<li><button type="button" class="lm-row" data-lm="' + esc(r.key) + '"' + (r.id ? '' : ' disabled') + ' aria-label="' + esc(r.label + ': ' + r.title + ', ' + r.amount + ', ' + date + '. ' + action) + '">' +
      '<span class="icon-box icon-box--sm">' + icon(m.ico, 'icon--sm ' + m.ic) + '</span>' +
      '<span class="lm-row__main"><span class="lm-row__title">' + esc(r.title) + '</span><span class="meta lm-row__meta">' + meta + '</span></span>' +
      '<span class="lm-row__side"><span class="amount amount--sm amount--' + r.tone + '">' + esc(r.amount) + '</span>' +
      '<span class="lm-row__tags"><span class="badge ' + m.badge + '">' + esc(r.label) + '</span>' +
      (r.pending ? '<span class="badge badge--pending">Pendiente</span>' : '') + (r.calculated ? '<span class="badge badge--secondary">Calculado</span>' : '') + '</span></span></button></li>';
  }

  // d = { items (ya del periodo, máx. LIMIT), calc ({ movementId: true }), today, P, error }
  function render(d) {
    if (d.error) {
      host.innerHTML = head(d.P) + '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span><span class="notice__title">No se han podido cargar los últimos movimientos</span>' + esc(d.error) +
        ' <button type="button" class="btn btn--secondary btn--sm" data-lm-retry>Reintentar</button></span></div>';
      return;
    }
    var items = d.items || [];                                   // Movements.recent ya devuelve como máximo LIMIT
    byKey = {}; items.forEach(function (x) { byKey[x.key] = x; });
    if (!items.length) {
      host.innerHTML = head(d.P) + '<div class="empty lm-empty">' + icon('i-movements', 'icon--xl') + '<p>' + (d.P && !d.P.started ? 'Este periodo aún no ha empezado.' : 'No hay movimientos en este periodo.') + '</p>' +
        '<a class="btn btn--secondary btn--sm" href="#movimientos">Ver todos los movimientos</a></div>';
      return;
    }
    var y = String(d.today).slice(0, 4);
    host.innerHTML = head(d.P) + '<ul class="lm-list" aria-labelledby="lm-t">' + items.map(function (x) { return row(D.recentRow(x, d.calc), y); }).join('') + '</ul>';
  }

  host.addEventListener('click', function (e) {
    if (e.target.closest('[data-lm-retry]')) { document.dispatchEvent(new CustomEvent('recentretry')); return; }
    var b = e.target.closest('[data-lm]'); if (!b) return;
    var x = byKey[b.dataset.lm]; if (!x || !x.id) return;
    if (x.type === 'transferencia') { if (window.TransfersUI) window.TransfersUI.detail(x); else location.hash = '#movimientos'; }
    else if (window.MovementsUI) window.MovementsUI.edit('movimiento', x.id);
    else location.hash = '#movimientos';
  });

  window.RecentMovementsUI = {
    LIMIT: LIMIT,
    loading: function () { if (!host.firstChild) host.innerHTML = head() + '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando movimientos…</div>'; },
    update: render
  };
})();
