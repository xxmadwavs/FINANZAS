/* Transferencias entre cuentas (F5.5): window.TransfersUI. Formulario propio y detalle de una transferencia.
   · Campos: cuenta de origen, cuenta de destino, importe, fecha y descripción opcional. Solo se ofrecen las cuentas ACTIVAS.
   · Se guarda UNA fila en transfers (origen, destino, importe, fecha, descripción). La vista account_ledger la reparte en dos patas
     (−importe en el origen, +importe en el destino), así que ambos saldos (account_balances) se actualizan solos y la transferencia
     se puede consultar desde cualquiera de las dos cuentas. Nunca se escribe en movements: no es ingreso ni gasto.
   · Mientras se escribe se ve cómo quedará cada saldo: «Envía» (origen, −importe) y «Recibe» (destino, +importe), en tono neutro.
   · Al guardar avisa con «movementschange»: Movimientos, la ficha de cuenta y la vista general de Cuentas ya lo escuchan.
   · Editar (F5.5b): open({ editId }) abre el mismo formulario con los datos de la transferencia. Se modifica la MISMA fila (UPDATE), así que
     ambas cuentas se recalculan solas. Si una de sus cuentas está archivada sigue apareciendo para no perderla; las demás solo si están activas.
   · Reglas y acceso a datos: window.Movements (validateTransfer / createTransfer). Aquí solo hay interfaz. */
(function () {
  'use strict';
  var M = window.Movements, A = window.Accounts, UI = window.UI;
  if (!M || !A || !UI) return;

  var NBSP = '\u00a0';
  var st = { accounts: [], requestId: null, busy: false, edit: null }, dlg = null, dlgDetail = null;

  /* ---------- Utilidades de marcado ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n, sign) { var neg = n < 0 && Math.abs(n) >= 0.005, p = Math.abs(n).toFixed(2).split('.'); return (neg ? '−' : sign && n > 0 ? '+' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function dateText(iso) { if (!iso) return 'Sin fecha'; var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }); }
  function round2(n) { return Math.round(n * 100) / 100; }
  function byId(id) { return st.accounts.filter(function (a) { return a.id === id; })[0] || null; }
  function active() { return st.accounts.filter(function (a) { return !a.isArchived; }); }
  // Cuentas que se pueden elegir: las activas y, al editar, las que ya usa la transferencia aunque estén archivadas
  function choices() { var e = st.edit; return st.accounts.filter(function (a) { return !a.isArchived || (e && (a.id === e.fromId || a.id === e.toId)); }); }
  function newRequestId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2);
  }
  function shell(id, titleId, title, body, foot, cls) {
    var d = document.createElement('dialog');
    d.className = 'modal' + (cls ? ' ' + cls : ''); d.id = id; d.setAttribute('aria-labelledby', titleId);
    d.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="' + titleId + '">' + title + '</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' + body + foot;
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    return d;
  }

  /* ---------- «Envía» → «Recibe» ---------- */
  // leg: { role: 'out'|'in', name, amount, before, after } (before/after = saldos de la cuenta; opcionales)
  function legHtml(leg) {
    var out = leg.role === 'out', sign = leg.amount == null ? '' : '<span class="amount amount--sm amount--neutral">' + fmt(out ? -leg.amount : leg.amount, true) + '</span>';
    var bal = leg.before == null ? '' : '<span class="meta">Saldo ' + esc(fmt(leg.before)) + (leg.after == null ? '' : ' → <b class="num">' + esc(fmt(leg.after)) + '</b>') + '</span>';
    return '<div class="tf-leg tf-leg--' + leg.role + '"><span class="label">' + (out ? 'Envía el dinero' : 'Recibe el dinero') + '</span>' +
      '<span class="tf-leg__name">' + esc(leg.name || '—') + '</span>' + sign + bal + '</div>';
  }
  function flowHtml(out, inn) { return legHtml(out) + '<span class="tf-flow__arrow">' + icon('i-transfer', 'icon--accent') + '<span class="visually-hidden">hacia</span></span>' + legHtml(inn); }

  /* ---------- Formulario ---------- */
  function build() {
    var body = '<div class="modal__body"><p class="field__hint">Mueve dinero entre dos de tus cuentas. No cuenta como ingreso ni como gasto.</p>' +
      '<div class="field field--required"><label class="label" for="tf-from">Cuenta de origen</label><select class="select" id="tf-from"></select></div>' +
      '<div class="field field--required"><label class="label" for="tf-to">Cuenta de destino</label><select class="select" id="tf-to"></select></div>' +
      '<div class="field field--required"><label class="label" for="tf-amount">Importe</label><div class="input-affix input-affix--amount"><input class="input input--amount" id="tf-amount" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="input-affix__suffix">€</span></div></div>' +
      '<div class="field field--required"><label class="label" for="tf-date">Fecha</label><input class="input" id="tf-date" type="date"></div>' +
      '<div class="field"><label class="label" for="tf-desc">Descripción <span class="meta">(opcional)</span></label><input class="input" id="tf-desc" type="text" maxlength="200" autocomplete="off" placeholder="Ej.: ahorro del mes"></div>' +
      '<div class="tf-flow" id="tf-flow" role="status" aria-live="polite"></div><div id="tf-warn"></div></div>';
    var foot = '<div class="modal__foot"><button type="button" class="btn btn--danger" id="tf-delete" hidden style="margin-right:auto">' + icon('i-delete') + '<span class="btn__label">Eliminar</span></button><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="tf-save">Guardar transferencia</button></div>';
    var d = shell('tf-new', 'tf-new-t', 'Nueva transferencia', body, foot);
    // el formulario envuelve cabecera, cuerpo y pie, igual que «Nuevo movimiento»
    var form = document.createElement('form'); form.id = 'tf-form'; form.noValidate = true; form.style.display = 'contents';
    while (d.firstChild) form.appendChild(d.firstChild);
    d.appendChild(form);
    form.addEventListener('submit', submit);
    d.addEventListener('input', function (e) { if (e.target.getAttribute && e.target.getAttribute('aria-invalid')) setError(e.target, ''); preview(); });
    d.addEventListener('change', onChange);
    return d;
  }
  function setError(input, msg) {
    var id = input.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg);
    input.closest('.field').appendChild(s);
  }
  function options(list) { return list.map(function (a) { return '<option value="' + esc(a.id) + '">' + esc(a.name + (a.isArchived ? ' (archivada)' : '') + ' · ' + fmt(a.balance)) + '</option>'; }).join(''); }

  // Origen y destino nunca pueden ser la misma cuenta: si eliges una que ya está en el otro campo, el otro pasa a una cuenta distinta
  function onChange(e) {
    var id = e.target && e.target.id;
    if (id === 'tf-from' || id === 'tf-to') {
      var from = $('tf-from'), to = $('tf-to');
      if (from.value === to.value) {
        var other = id === 'tf-from' ? to : from, alt = choices().filter(function (a) { return a.id !== e.target.value; })[0];
        if (alt) other.value = alt.id;
        setError(other, '');
      }
      setError(from, ''); setError(to, '');
    }
    preview();
  }

  // Cómo quedará cada saldo con el importe escrito (solo informa; el saldo real lo calcula la base de datos)
  function preview() {
    if (!dlg) return;
    var from = byId($('tf-from').value), to = byId($('tf-to').value), n = A.parseAmount($('tf-amount').value), ok = !n.error && n.value > 0;
    if (!from || !to) { $('tf-flow').innerHTML = ''; $('tf-warn').innerHTML = ''; return; }
    var a = ok ? n.value : null, same = from.id === to.id, e = st.edit;
    // Al editar, el saldo actual ya incluye la transferencia original: se parte del saldo SIN ella para calcular el resultado
    function base(acc) { return e ? acc.balance + (acc.id === e.fromId ? e.amount : 0) - (acc.id === e.toId ? e.amount : 0) : acc.balance; }
    var fAfter = ok && !same ? round2(base(from) - a) : null, tAfter = ok && !same ? round2(base(to) + a) : null;
    $('tf-flow').innerHTML = flowHtml(
      { role: 'out', name: from.name, amount: a, before: from.balance, after: fAfter },
      { role: 'in', name: to.name, amount: a, before: to.balance, after: tAfter });
    $('tf-warn').innerHTML = fAfter != null && fAfter < 0 ? '<p class="notice notice--warning" role="status">' + icon('i-warning') + '<span>El saldo de ' + esc(from.name) + ' quedaría en ' + esc(fmt(fAfter)) + '. Puedes guardarla igualmente.</span></p>' : '';
  }

  // opts: { fromId, toId } para una transferencia nueva con cuentas elegidas · { editId } para modificar una existente
  function open(opts) {
    opts = opts || {};
    if (st.busy) return;
    return Promise.all([A.list(), opts.editId ? M.loadOne('transferencia', opts.editId) : Promise.resolve(null)]).then(function (res) {
      var r = res[0], one = res[1];
      if (!r.ok) { UI.toast.error(r.message); return; }
      if (one && !one.ok) { UI.toast.error(one.message); return; }
      st.accounts = r.data; st.edit = one ? one.row : null;
      if (!st.edit && active().length < 2) { UI.toast.warning('Para transferir necesitas al menos dos cuentas activas. Crea o reactiva una en Cuentas.'); return; }
      var acc = choices();
      if (!dlg) dlg = build();
      var e = st.edit, from, to;
      if (e) { from = e.fromId; to = e.toId; }
      else {
        from = byId(opts.fromId) && !byId(opts.fromId).isArchived ? opts.fromId : acc[0].id;
        to = byId(opts.toId) && !byId(opts.toId).isArchived && opts.toId !== from ? opts.toId : (acc.filter(function (a) { return a.id !== from; })[0] || acc[0]).id;
      }
      $('tf-new-t').textContent = e ? 'Editar transferencia' : 'Nueva transferencia';
      $('tf-save').textContent = e ? 'Guardar cambios' : 'Guardar transferencia';
      $('tf-delete').hidden = !e;
      $('tf-from').innerHTML = options(acc); $('tf-to').innerHTML = options(acc);
      $('tf-from').value = from; $('tf-to').value = to;
      $('tf-amount').value = e ? A.toInput(e.amount) : ''; $('tf-desc').value = e ? e.description : '';
      $('tf-date').value = e ? e.date : A.today(); $('tf-date').max = A.today();
      ['tf-from', 'tf-to', 'tf-amount', 'tf-date', 'tf-desc'].forEach(function (id) { setError($(id), ''); });
      st.requestId = newRequestId();   // un token por apertura: repetir el envío no guarda la transferencia dos veces
      preview();
      if (!dlg.open) dlg.showModal();
      $('tf-amount').focus();
    });
  }

  var FIELD = { fromId: 'tf-from', toId: 'tf-to', amount: 'tf-amount', date: 'tf-date', description: 'tf-desc' };
  function submit(e) {
    e.preventDefault();
    if (st.busy) return;
    var v = M.validateTransfer({ fromId: $('tf-from').value, toId: $('tf-to').value, amount: $('tf-amount').value, date: $('tf-date').value, description: $('tf-desc').value, requestId: st.requestId },
      choices().map(function (a) { return a.id; }));
    var first = null;
    Object.keys(FIELD).forEach(function (k) { var el = $(FIELD[k]); setError(el, v.errors[k] || ''); if (v.errors[k] && !first) first = el; });
    if (!v.ok) { if (first) first.focus(); return; }
    var editing = st.edit, label = editing ? 'Guardar cambios' : 'Guardar transferencia';
    st.busy = true; $('tf-save').disabled = true; $('tf-save').textContent = 'Guardando…';
    (editing ? M.update('transferencia', editing.id, v.values) : M.createTransfer(v.values)).then(function (r) {
      st.busy = false; $('tf-save').disabled = false; $('tf-save').textContent = label;
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close();
      var f = byId(v.values.fromId), t = byId(v.values.toId);
      UI.toast('success', 'Transferencia de ' + fmt(v.values.amount) + (editing ? ' actualizada' : ' registrada') + (f && t ? ': ' + f.name + ' → ' + t.name : '') + '.');
      document.dispatchEvent(new CustomEvent('movementschange'));
    });
  }

  // Eliminar desde el formulario de edición: pide confirmación en el diálogo de Movimientos (MovementsUI.remove)
  document.addEventListener('click', function (e) {
    if (!e.target.closest('#tf-delete') || !st.edit || !window.MovementsUI || !window.MovementsUI.remove) return;
    var x = st.edit; if (dlg && dlg.open) dlg.close();
    window.MovementsUI.remove({ type: 'transferencia', id: x.id, description: x.description, amount: x.amount, date: x.date });
  });

  /* ---------- Detalle ---------- */
  // item: movimiento de tipo transferencia de Movements.build ({ fromName, toName, amount, date, description })
  function detail(item) {
    if (!item || item.type !== 'transferencia') return;
    if (!dlgDetail) {
      dlgDetail = shell('tf-detail', 'tf-detail-t', 'Transferencia', '<div class="modal__body" id="tf-detail-body"></div>',
        '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cerrar</button><button type="button" class="btn btn--primary" id="tf-detail-edit">Editar</button></div>');
      $('tf-detail-edit').addEventListener('click', function () { var id = dlgDetail.dataset.tfId; dlgDetail.close(); if (id) open({ editId: id }); });
    }
    dlgDetail.dataset.tfId = item.id || ''; $('tf-detail-edit').hidden = !item.id;
    function line(l, v) { return '<div class="item-card__foot"><span>' + l + '</span><span class="text-secondary">' + v + '</span></div>'; }
    $('tf-detail-body').innerHTML = '<div class="tf-flow">' + flowHtml({ role: 'out', name: item.fromName, amount: item.amount }, { role: 'in', name: item.toName, amount: item.amount }) + '</div>' +
      '<div class="item-card" style="gap:var(--sp-2)">' + line('Importe', '<span class="amount amount--sm amount--neutral">' + esc(fmt(item.amount)) + '</span>') + line('Fecha', esc(dateText(item.date))) +
      line('Descripción', esc(item.description || 'Sin descripción')) + line('Cuenta que envía', esc(item.fromName || '—')) + line('Cuenta que recibe', esc(item.toName || '—')) + '</div>' +
      '<p class="meta">Es una única operación entre tus cuentas: aparece en las dos, cambia sus saldos y no cuenta como ingreso ni como gasto.</p>';
    dlgDetail.showModal();
  }

  window.TransfersUI = { open: open, edit: function (id) { return open({ editId: id }); }, detail: detail };

  // Botones de la cabecera y de los estados vacíos
  document.addEventListener('click', function (e) { if (e.target.closest('[data-tf-new]')) open(); });
  var btn = document.getElementById('new-transfer');
  if (btn) btn.addEventListener('click', function () { open(); });
})();
