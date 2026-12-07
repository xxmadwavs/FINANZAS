/* Resumen de cuentas (Inicio, bloque lateral). Interfaz; el cálculo está en Dashboard.accountsSummary.
   · Las cuentas llegan de inicio-ui.js (Accounts.list o el aviso «accountschange»): aquí no hay consultas y no se escribe ningún saldo a mano.
     Una cuenta nueva aparece sola en cuanto existe en Supabase.
   · Solo cuentas activas, con su saldo actual, el % que representa sobre el patrimonio total y su tipo (si lo tiene).
   · Al pulsar una cuenta se abre su ficha (la misma de Cuentas: CuentasUI.openDetail). Si aún no está disponible, se va a Cuentas.
   · Componentes de F1: .card, .label, .amount, .progress, .meta, .empty. */
(function () {
  'use strict';
  var host = document.getElementById('inicio-accounts');
  var D = window.Dashboard, A = window.Accounts;
  if (!host || !D || !A) return;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function amount(n, size) {
    var p = D.parts(n);
    return '<span class="amount amount--' + size + (p.neg ? ' amount--negative' : '') + '">' + (p.neg ? '−' : '') + p.int + '<span class="amount__decimals">,' + p.dec + '&nbsp;€</span></span>';
  }
  function pct(n) { return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %'; }
  var head = function (extra) { return '<div class="ac-head"><h3 id="ac-t">Cuentas</h3>' + (extra || '') + '</div>'; };

  function row(x) {
    var kind = x.kind && A.kinds[x.kind] ? A.kinds[x.kind] : null;
    var share = x.share == null ? '—' : pct(x.share), w = x.share == null ? 0 : Math.max(0, Math.min(100, x.share));
    var label = x.name + ', saldo ' + D.money(x.balance) + (x.share == null ? '' : ', ' + share + ' del patrimonio') + (kind ? ', ' + kind : '') + '. Abrir la ficha';
    return '<li><button type="button" class="ac-row" data-ac="' + esc(x.id) + '" aria-label="' + esc(label) + '">' +
      '<span class="ac-row__main"><span class="ac-row__name">' + esc(x.name) + '</span>' + (kind ? '<span class="meta">' + esc(kind) + '</span>' : '') + '</span>' +
      '<span class="ac-row__value">' + amount(x.balance, 'sm') + '<span class="meta ac-row__pct">' + esc(share) + '</span></span>' +
      '<span class="progress ac-row__bar" aria-hidden="true"><span class="progress__bar" style="width:' + w.toFixed(1) + '%"></span></span>' +
      icon('i-next', 'icon--sm ac-row__go') + '</button></li>';
  }

  function render(accounts) {
    var s = D.accountsSummary(accounts, A.initial);
    if (!s.count) {
      host.innerHTML = head() + '<div class="empty ac-empty">' + icon('i-accounts', 'icon--xl') + '<p>Aún no tienes cuentas activas.</p>' +
        '<a class="btn btn--secondary btn--sm" href="#cuentas">Ir a Cuentas</a></div>';
      return;
    }
    var notes = [];
    if (!s.hasShare) notes.push(s.total === 0 ? 'El patrimonio total es 0,00 €: no hay porcentajes que calcular.' : 'El patrimonio total es negativo: los porcentajes no tendrían sentido.');
    if (s.archived) notes.push(s.archived === 1 ? '1 cuenta archivada no cuenta en el patrimonio.' : s.archived + ' cuentas archivadas no cuentan en el patrimonio.');
    host.innerHTML = head('<span class="meta">' + s.count + (s.count === 1 ? ' activa' : ' activas') + '</span>') +
      '<ul class="ac-list" aria-labelledby="ac-t">' + s.rows.map(row).join('') + '</ul>' +
      '<div class="ac-total"><span class="label">Patrimonio total</span>' + amount(s.total, 'sm') + '</div>' +
      (notes.length ? '<p class="meta">' + esc(notes.join(' ')) + '</p>' : '');
  }

  host.addEventListener('click', function (e) {
    var b = e.target.closest('[data-ac]'); if (!b) return;
    var C = window.CuentasUI;
    if (C && C.openDetail) {
      C.openDetail(b.dataset.ac);
      if (document.querySelector('dialog[open]')) return;   // abierta
    }
    location.hash = '#cuentas';                              // Cuentas aún no tiene la lista: se abre la sección
  });

  host.addEventListener('click', function (e) { if (e.target.closest('[data-ac-retry]')) document.dispatchEvent(new CustomEvent('accountsretry')); });
  function error(msg) {
    host.innerHTML = head() + '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span>' + esc(msg) +
      ' <button type="button" class="btn btn--secondary btn--sm" data-ac-retry>Reintentar</button></span></div>';
  }
  window.AccountsSummaryUI = {
    error: error,
    loading: function () { if (!host.firstChild) host.innerHTML = head() + '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando cuentas…</div>'; },
    update: render
  };
})();
