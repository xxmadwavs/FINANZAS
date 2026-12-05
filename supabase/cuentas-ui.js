/* Apartado «Cuentas» (F4.1): lista las cuentas del usuario y permite crear las tres iniciales
   (Santander, Revolut, Trade Republic) con el saldo y la fecha que escriba el usuario.
   Solo usa componentes de F1 y los estados de F2.5 (App.ui / UI). Los datos van por window.Accounts. */
(function () {
  'use strict';
  var root = document.getElementById('cuentas-root');
  var A = window.Accounts, UI = window.UI;
  if (!root || !A || !UI) return;

  var accounts = [], drafts = {}, busy = false, loaded = false, editing = null;

  /* ---------- Utilidades de marcado ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function parts(n) { var p = Math.abs(n).toFixed(2).split('.'); return { neg: n < 0, int: group(p[0]), dec: p[1] }; }
  function moneyText(n) { var p = parts(n); return (p.neg ? '−' : '') + p.int + ',' + p.dec + ' €'; }
  function moneyHtml(n) {
    var p = parts(n);
    return '<span class="amount amount--lg' + (p.neg ? ' amount--negative' : '') + '">' + (p.neg ? '−' : '') + p.int + '<span class="amount__decimals">,' + p.dec + '&nbsp;€</span></span>';
  }
  function dateText(iso) {
    if (!iso) return 'sin fecha';
    var p = iso.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function setError(input, msg) {
    var id = input.id + '-e', old = document.getElementById(id);
    if (old) old.remove();
    if (!msg) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg);
    input.closest('.field').appendChild(s);
  }

  function fieldsHtml(prefix, balance, date) {
    return '<div class="field"><label class="label" for="' + prefix + '-b">Saldo inicial</label>' +
      '<div class="input-affix input-affix--amount"><input class="input input--amount" id="' + prefix + '-b" data-f="balance" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + esc(balance) + '"><span class="input-affix__suffix">€</span></div></div>' +
      '<div class="field"><label class="label" for="' + prefix + '-d">Fecha del saldo</label>' +
      '<input class="input" id="' + prefix + '-d" data-f="date" type="date" max="' + A.today() + '" value="' + esc(date) + '"></div>';
  }

  /* ---------- Pintado ---------- */
  function cardHtml(a) {
    var rem = a.kind === 'remunerada', kind = A.kinds[a.kind] || a.kind;
    return '<div class="card item-card" data-account="' + esc(a.id) + '">' +
      '<div class="item-card__head"><span class="icon-box">' + icon('i-bank') + '</span>' +
      '<div class="item-card__title"><span class="item-card__name">' + esc(a.name) + '</span><span class="meta icon-label icon-label--tight">' + icon(rem ? 'i-account-interest' : 'i-bank', 'icon--xs') + esc(kind) + '</span></div>' +
      '<button type="button" class="btn btn--ghost btn--icon btn--sm" data-edit="' + esc(a.id) + '" aria-label="Editar el saldo inicial de ' + esc(a.name) + '">' + icon('i-edit') + '</button></div>' +
      moneyHtml(a.balance) +
      '<div class="item-card__foot"><span>Saldo inicial: ' + esc(moneyText(a.openingBalance)) + ' · ' + esc(dateText(a.openingDate)) + '</span><span>' + (rem ? '<span class="badge badge--positive">Remunerada</span>' : '') + '</span></div></div>';
  }

  function setupHtml(miss) {
    var cards = miss.map(function (def) {
      var d = drafts[def.key] || {};
      return '<div class="card item-card" role="group" aria-labelledby="g-' + def.key + '" data-key="' + def.key + '">' +
        '<div class="item-card__head"><span class="icon-box">' + icon('i-bank') + '</span><div class="item-card__title"><span class="item-card__name" id="g-' + def.key + '">' + esc(def.name) + '</span>' +
        '<span class="meta icon-label icon-label--tight">' + icon(def.kind === 'remunerada' ? 'i-account-interest' : 'i-bank', 'icon--xs') + esc(A.kinds[def.kind]) + '</span><span class="meta">' + esc(def.role) + '</span></div></div>' +
        fieldsHtml('n-' + def.key, d.balance || '', d.date || A.today()) + '</div>';
    }).join('');
    return '<section class="card item-card" aria-labelledby="setup-t"><div><span class="label" id="setup-t">Cuentas iniciales</span>' +
      '<p class="meta" style="margin-top:var(--sp-1)">Escribe el saldo de cada cuenta y la fecha a la que corresponde. Las cuentas que dejes en blanco no se crean.</p></div>' +
      '<form id="setup-form" novalidate><div class="grid grid--3">' + cards + '</div>' +
      '<div class="form-actions" style="margin-top:var(--sp-4)"><button type="submit" class="btn btn--primary" id="setup-submit">' + icon('i-plus') + '<span class="btn__label">Crear cuentas</span></button></div></form></section>';
  }

  function captureDrafts() {
    root.querySelectorAll('[data-key]').forEach(function (g) {
      var b = g.querySelector('[data-f="balance"]'), d = g.querySelector('[data-f="date"]');
      if (b) drafts[g.dataset.key] = { balance: b.value, date: d ? d.value : '' };
    });
  }

  function render() {
    captureDrafts();
    var shown = accounts.filter(function (a) { return !a.isArchived; }), miss = A.missing(accounts), html = '<div class="layout">';
    if (shown.length) html += '<section aria-label="Mis cuentas"><div class="grid grid--3">' + shown.map(cardHtml).join('') + '</div></section>';
    if (miss.length) html += setupHtml(miss);
    root.innerHTML = html + '</div>';
  }

  /* ---------- Carga ---------- */
  function failState(r) {
    UI.show('cuentas', 'error', { error: r.network ? 'conexion' : 'carga', text: r.network ? undefined : r.message, onAction: function (a) { if (a === 'retry') load(); } });
  }
  function load() {
    UI.show('cuentas', 'loading', { label: 'Cargando cuentas…' });
    return A.list().then(function (r) {
      if (!r.ok) { failState(r); return false; }
      accounts = r.data; loaded = true; render(); UI.clear('cuentas'); return true;
    });
  }
  function refresh() {   // sin pantalla de carga: se usa al volver a la sección
    return A.list().then(function (r) { if (r.ok) { accounts = r.data; render(); } });
  }

  /* ---------- Crear las cuentas iniciales ---------- */
  function submitSetup(form) {
    if (busy) return;
    var items = [], firstBad = null, anyFilled = false;
    A.missing(accounts).forEach(function (def) {
      var g = form.querySelector('[data-key="' + def.key + '"]'), b = g.querySelector('[data-f="balance"]'), d = g.querySelector('[data-f="date"]');
      setError(b, ''); setError(d, '');
      if (!b.value.trim()) return;                       // en blanco = no se crea
      anyFilled = true;
      var v = A.validate(b.value, d.value);
      if (!v.ok) {
        if (v.errors.balance) { setError(b, v.errors.balance); firstBad = firstBad || b; }
        if (v.errors.date) { setError(d, v.errors.date); firstBad = firstBad || d; }
        return;
      }
      items.push({ def: def, balance: v.balance, date: v.date });
    });
    if (!anyFilled) {
      var first = form.querySelector('[data-f="balance"]');
      setError(first, 'Introduce el saldo de al menos una cuenta.'); first.focus(); return;
    }
    if (firstBad) { firstBad.focus(); return; }

    busy = true;
    var btn = $('setup-submit'); btn.disabled = true; btn.querySelector('.btn__label').textContent = 'Creando…';
    captureDrafts();
    var created = [], failed = null;
    items.reduce(function (p, it) {
      return p.then(function () {
        if (failed && (failed.r.network || failed.r.migration)) return;   // no se insiste si no hay conexión o falta la migración
        return A.create(it.def, it.balance, it.date).then(function (r) {
          if (r.ok) { created.push(it.def.key); delete drafts[it.def.key]; } else if (!failed) failed = { it: it, r: r };
        });
      });
    }, Promise.resolve()).then(function () {
      busy = false;
      return load();
    }).then(function () {
      if (created.length) UI.toast('success', created.length === 1 ? 'Cuenta creada.' : created.length + ' cuentas creadas.');
      if (failed) UI.toast.error((failed.r.duplicate ? failed.it.def.name + ': ' : 'No se ha podido crear ' + failed.it.def.name + '. ') + failed.r.message);
    });
  }

  /* ---------- Editar saldo y fecha ---------- */
  var dlg = document.createElement('dialog');
  dlg.className = 'modal modal--wide'; dlg.id = 'acc-edit'; dlg.setAttribute('aria-labelledby', 'acc-edit-t');
  dlg.innerHTML = '<form id="acc-edit-form" novalidate style="display:contents">' +
    '<div class="modal__head"><h3 class="modal__title" id="acc-edit-t">Editar saldo inicial</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
    '<div class="modal__body"><p class="meta" id="acc-edit-name"></p>' + fieldsHtml('acc-edit', '', '') + '</div>' +
    '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="acc-edit-save">Guardar cambios</button></div></form>';
  document.body.appendChild(dlg);
  dlg.addEventListener('click', function (e) { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });

  function openEdit(id) {
    var a = accounts.filter(function (x) { return x.id === id; })[0]; if (!a) return;
    editing = a;
    $('acc-edit-name').textContent = a.name + ' · ' + (A.kinds[a.kind] || a.kind);
    var b = $('acc-edit-b'), d = $('acc-edit-d');
    b.value = A.toInput(a.openingBalance); d.value = a.openingDate || ''; setError(b, ''); setError(d, '');
    dlg.showModal(); b.focus(); b.select();
  }
  $('acc-edit-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy || !editing) return;
    var b = $('acc-edit-b'), d = $('acc-edit-d'), v = A.validate(b.value, d.value);
    setError(b, v.errors.balance || ''); setError(d, v.errors.date || '');
    if (!v.ok) { (v.errors.balance ? b : d).focus(); return; }
    busy = true; var save = $('acc-edit-save'); save.disabled = true; save.textContent = 'Guardando…';
    A.update(editing.id, v.balance, v.date).then(function (r) {
      busy = false; save.disabled = false; save.textContent = 'Guardar cambios';
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close(); UI.toast.saved(); return refresh();
    });
  });

  /* ---------- Eventos ---------- */
  function $(id) { return document.getElementById(id); }
  root.addEventListener('submit', function (e) { if (e.target.id === 'setup-form') { e.preventDefault(); submitSetup(e.target); } });
  root.addEventListener('click', function (e) { var b = e.target.closest('[data-edit]'); if (b) openEdit(b.dataset.edit); });
  document.addEventListener('input', function (e) { if (e.target.getAttribute && e.target.getAttribute('aria-invalid')) setError(e.target, ''); });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === 'cuentas' && loaded && !busy) refresh(); });

  // La página privada solo se muestra con sesión válida (guardia de F3.2): se cargan los datos cuando la hay
  UI.show('cuentas', 'loading', { label: 'Cargando cuentas…' });
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok) load(); });
})();
