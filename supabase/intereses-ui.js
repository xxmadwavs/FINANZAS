/* Intereses abonados (F6.1): window.InterestsUI. Formulario «Registrar intereses» y listado de abonos en la ficha de cada cuenta remunerada.
   · Campos: cuenta remunerada activa, importe recibido, fecha de abono, periodo (desde / hasta), bruto, retención (0 si no hay), neto y observaciones.
   · Las cuentas salen de Supabase (Accounts.list): remuneradas y activas, también las que se añadan en el futuro.
   · Al escribir bruto y retención se propone el neto (y el recibido); se pueden corregir a mano. La comprobación final la hace Interests.validate.
   · Se guarda con Interests.create: ingreso en movements + detalle fiscal en interest_payments, en una sola operación.
   · Al guardar avisa con «movementschange» (saldo, ficha y vista general se refrescan) e «interestschange» (este listado).
   · F6.4: cada abono se puede corregir (Editar) o eliminar. Los abonos «Calculados» los genera la web sola (window.InterestAuto) al cerrarse el mes;
     al corregirlos con el importe real del extracto pasan a «Abonado por el banco».
   · Reglas y acceso a datos: window.Interests. Aquí solo hay interfaz. */
(function () {
  'use strict';
  var I = window.Interests, A = window.Accounts, UI = window.UI;
  if (!I || !A || !UI) return;

  var NBSP = ' ';
  var st = { accounts: [], requestId: null, busy: false, touched: {}, editing: null }, dlg = null, ddlg = null, hosts = [], delPending = null;

  /* ---------- Utilidades de marcado ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n) { var p = Math.abs(n).toFixed(2).split('.'); return (n < 0 && Math.abs(n) >= 0.005 ? '−' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function dateText(iso) { if (!iso) return 'Sin fecha'; var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function newRequestId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2);
  }
  function byId(id) { return st.accounts.filter(function (a) { return a.id === id; })[0] || null; }

  function setError(input, msg) {
    var id = input.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg);
    input.closest('.field').appendChild(s);
  }
  function moneyField(id, label, hint, required) {
    return '<div class="field' + (required === false ? '' : ' field--required') + '"><label class="label" for="' + id + '">' + label + '</label>' +
      '<div class="input-affix input-affix--amount"><input class="input input--amount" id="' + id + '" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="input-affix__suffix">€</span></div>' +
      (hint ? '<span class="field__hint">' + hint + '</span>' : '') + '</div>';
  }
  function dateField(id, label, hint) {
    return '<div class="field field--required"><label class="label" for="' + id + '">' + label + '</label><input class="input" id="' + id + '" type="date">' + (hint ? '<span class="field__hint">' + hint + '</span>' : '') + '</div>';
  }

  /* ---------- Formulario ---------- */
  var FIELD = { accountId: 'int-acc', received: 'int-received', paidOn: 'int-paid', periodStart: 'int-from', periodEnd: 'int-to', gross: 'int-gross', withholding: 'int-wh', net: 'int-net', notes: 'int-notes' };
  var GRID = ' class="grid grid--2" style="gap:var(--sp-4)"';

  function build() {
    var body = '<div class="modal__body"><p class="field__hint" id="int-hint"></p>' +
      '<div class="field field--required"><label class="label" for="int-acc">Cuenta remunerada</label><select class="select" id="int-acc"></select></div>' +
      '<div' + GRID + '>' + dateField('int-from', 'Periodo: desde', 'Primer día al que corresponden los intereses.') + dateField('int-to', 'Periodo: hasta', 'Último día. Puede ser anterior al abono.') + '</div>' +
      dateField('int-paid', 'Fecha de abono', 'Día en que el banco ingresó los intereses.') +
      '<div' + GRID + '>' + moneyField('int-gross', 'Importe bruto', 'Antes de retención.') + moneyField('int-wh', 'Retención fiscal', 'Escribe 0 si no hay.') + '</div>' +
      '<div' + GRID + '>' + moneyField('int-net', 'Importe neto', 'Bruto menos retención.') + moneyField('int-received', 'Importe recibido', 'Lo que ha entrado en la cuenta.') + '</div>' +
      '<div class="field"><label class="label" for="int-notes">Observaciones <span class="meta">(opcional)</span></label><textarea class="input textarea" id="int-notes" maxlength="' + I.NOTES_MAX + '" rows="3" placeholder="Ej.: abono del mes de noviembre"></textarea></div>' +
      '<div id="int-check" role="status" aria-live="polite"></div></div>';
    var foot = '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="int-save">Guardar intereses</button></div>';
    var d = document.createElement('dialog');
    d.className = 'modal'; d.id = 'int-new'; d.setAttribute('aria-labelledby', 'int-new-t');
    d.innerHTML = '<form id="int-form" novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="int-new-t">Registrar intereses</h3>' +
      '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' + body + foot + '</form>';
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    d.querySelector('form').addEventListener('submit', submit);
    d.addEventListener('input', onInput);
    d.addEventListener('change', onInput);
    return d;
  }

  // Lo que el usuario toca a mano (neto o recibido) ya no se sobrescribe con la propuesta
  function onInput(e) {
    var t = e.target, id = t && t.id;
    if (!id) return;
    if (t.getAttribute('aria-invalid')) setError(t, '');
    if (e.type === 'input' && (id === 'int-net' || id === 'int-received')) st.touched[id] = true;
    if (id === 'int-gross' || id === 'int-wh') {
      var n = I.suggestNet($('int-gross').value, $('int-wh').value);
      if (n != null) {
        if (!st.touched['int-net']) { $('int-net').value = A.toInput(n); setError($('int-net'), ''); }
        if (!st.touched['int-received']) { $('int-received').value = $('int-net').value; setError($('int-received'), ''); }
      }
    }
    if (id === 'int-net' && !st.touched['int-received']) $('int-received').value = $('int-net').value;
    check();
  }

  // Resumen de la comprobación mientras se escribe: bruto − retención = neto
  function check() {
    var g = A.parseAmount($('int-gross').value), w = A.parseAmount($('int-wh').value), n = A.parseAmount($('int-net').value), host = $('int-check');
    if (g.error || w.error || n.error || g.value <= 0 || w.value < 0) { host.innerHTML = ''; return; }
    var ok = I.netMatches(g.value, w.value, n.value);
    host.innerHTML = '<p class="meta">Bruto <b class="num">' + esc(fmt(g.value)) + '</b> − retención <b class="num">' + esc(fmt(w.value)) + '</b> = <b class="num">' + esc(fmt(Math.round((g.value - w.value) * 100) / 100)) + '</b>' +
      (ok ? ' · el neto cuadra.' : ' · el neto escrito (' + esc(fmt(n.value)) + ') no cuadra.') + '</p>';
  }

  function accountOptions(list) { return list.map(function (a) { return '<option value="' + esc(a.id) + '">' + esc(a.name + (a.bank && a.bank !== a.name ? ' · ' + a.bank : '')) + '</option>'; }).join(''); }

  // opts: { accountId } para abrir con una cuenta elegida
  var HINT_NEW = 'Solo intereses que el banco ya ha abonado, tal como aparecen en tu extracto. Los de los meses cerrados se generan solos y los puedes corregir desde la lista.';
  var HINT_EDIT = 'Escribe los importes reales de tu extracto. Al guardar, el ingreso de Movimientos y el saldo de la cuenta se actualizan, y el abono pasa a ser dato del banco.';
  function mode(editing) {
    st.editing = editing || null;
    $('int-new-t').textContent = editing ? 'Editar intereses' : 'Registrar intereses';
    $('int-hint').textContent = editing ? HINT_EDIT : HINT_NEW;
    $('int-save').textContent = editing ? 'Guardar cambios' : 'Guardar intereses';
    $('int-acc').disabled = !!editing;
  }

  function open(opts) {
    opts = opts || {};
    if (st.busy) return;
    return A.list().then(function (r) {
      if (!r.ok) { UI.toast.error(r.message); return; }
      st.accounts = I.eligible(r.data);
      if (!st.accounts.length) { UI.toast.warning('No hay cuentas remuneradas activas. Crea o reactiva una en Cuentas.'); return; }
      if (!dlg) dlg = build();
      mode(null);
      $('int-acc').innerHTML = accountOptions(st.accounts);
      $('int-acc').value = byId(opts.accountId) ? opts.accountId : st.accounts[0].id;
      ['int-from', 'int-to', 'int-gross', 'int-net', 'int-received', 'int-notes'].forEach(function (id) { $(id).value = ''; });
      $('int-wh').value = A.toInput(0);
      $('int-paid').value = A.today(); $('int-paid').max = A.today();
      st.touched = {};
      Object.keys(FIELD).forEach(function (k) { setError($(FIELD[k]), ''); });
      st.requestId = newRequestId();   // un token por apertura: repetir el envío no guarda el abono dos veces
      check();
      if (!dlg.open) dlg.showModal();
      $('int-from').focus();
    });
  }

  // x: abono de la lista (Interests.fromRow); account: la cuenta de su ficha
  function openEdit(x, account) {
    if (st.busy || !x || !account) return;
    if (!dlg) dlg = build();
    mode(x);
    st.accounts = [account];
    $('int-acc').innerHTML = accountOptions(st.accounts); $('int-acc').value = account.id;
    $('int-from').value = x.periodStart; $('int-to').value = x.periodEnd;
    $('int-paid').value = x.paidOn; $('int-paid').max = A.today();
    $('int-gross').value = A.toInput(x.gross); $('int-wh').value = A.toInput(x.withholding);
    $('int-net').value = A.toInput(x.net); $('int-received').value = A.toInput(x.received);
    $('int-notes').value = I.isCalculated(x) ? '' : x.notes;   // la nota «Calculado automáticamente» ya no será cierta tras corregirlo
    st.touched = {};
    Object.keys(FIELD).forEach(function (k) { setError($(FIELD[k]), ''); });
    check();
    if (!dlg.open) dlg.showModal();
    $('int-gross').focus();
  }

  function submit(e) {
    e.preventDefault();
    if (st.busy) return;
    var editing = st.editing;
    var v = I.validate({ accountId: $('int-acc').value, received: $('int-received').value, paidOn: $('int-paid').value, periodStart: $('int-from').value, periodEnd: $('int-to').value,
      gross: $('int-gross').value, withholding: $('int-wh').value, net: $('int-net').value, notes: $('int-notes').value, requestId: st.requestId },
      st.accounts.map(function (a) { return a.id; }));
    var first = null;
    Object.keys(FIELD).forEach(function (k) { var el = $(FIELD[k]); setError(el, v.errors[k] || ''); if (v.errors[k] && !first) first = el; });
    if (!v.ok) { if (first) first.focus(); return; }
    var acc = byId(v.values.accountId), btn = $('int-save'), label = editing ? 'Guardar cambios' : 'Guardar intereses';
    st.busy = true; btn.disabled = true; btn.textContent = 'Guardando…';
    (editing ? I.update(editing.id, v.values, acc.name) : I.create(v.values, acc.name)).then(function (r) {
      st.busy = false; btn.disabled = false; btn.textContent = label;
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close();
      UI.toast('success', editing ? 'Intereses corregidos: ' + fmt(v.values.received) + ' en ' + acc.name + '.' : 'Intereses de ' + fmt(v.values.received) + ' registrados en ' + acc.name + '.');
      document.dispatchEvent(new CustomEvent('movementschange'));
      document.dispatchEvent(new CustomEvent('interestschange'));
    });
  }

  /* ---------- Listado en la ficha de la cuenta ---------- */
  function listHtml(rows) {
    if (!rows.length) return '<p class="meta">Todavía no hay intereses registrados. Los de los meses cerrados se generan solos; también puedes registrar uno a mano.</p>';
    var t = I.totals(rows.filter(function (x) { return !I.isCalculated(x); })), nCalc = rows.filter(I.isCalculated).length;
    return '<ul style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:var(--sp-2)" aria-label="Intereses abonados">' + rows.map(function (x) {
      function line(l, v) { return '<div class="item-card__foot"><span>' + l + '</span><span class="text-secondary">' + v + '</span></div>'; }
      var calc = I.isCalculated(x);
      return '<li class="card card--secondary item-card" style="gap:var(--sp-1);padding:var(--sp-3) var(--sp-4)">' +
        '<div class="item-card__foot" style="align-items:center"><span class="text-secondary">Abonado el ' + esc(dateText(x.paidOn)) + '</span>' +
        (calc ? '<span class="badge badge--pending">Calculado</span>' : '<span class="badge badge--positive">Abonado por el banco</span>') + '</div>' +
        line('Periodo', esc(dateText(x.periodStart)) + ' – ' + esc(dateText(x.periodEnd))) +
        line('Bruto', '<span class="num">' + esc(fmt(x.gross)) + '</span>') + line('Retención', '<span class="num">' + esc(fmt(x.withholding)) + '</span>') +
        line('Neto recibido', '<span class="amount amount--sm amount--positive">' + esc(fmt(x.received)) + '</span>') +
        (x.notes ? '<div class="meta" style="white-space:pre-wrap;overflow-wrap:anywhere">' + esc(x.notes) + '</div>' : '') +
        '<div class="item-card__foot" style="justify-content:flex-end;gap:var(--sp-2)"><button type="button" class="btn btn--secondary btn--sm" data-int-edit="' + esc(x.id) + '">' + (calc ? 'Corregir con el dato real' : 'Editar') + '</button>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-int-del="' + esc(x.id) + '">Eliminar</button></div></li>';
    }).join('') + '</ul>' +
      '<p class="meta">Total abonado por el banco (' + t.count + (t.count === 1 ? ' abono' : ' abonos') + '): bruto <b class="num">' + esc(fmt(t.gross)) + '</b> · retenciones <b class="num">' + esc(fmt(t.withholding)) + '</b> · neto <b class="num">' + esc(fmt(t.net)) + '</b>' +
      (nCalc ? '. ' + nCalc + (nCalc === 1 ? ' abono calculado no se suma' : ' abonos calculados no se suman') + ' hasta que lo corrijas con el dato real.' : '') + '</p>';
  }
  function paint(h, html) { if (h.el.isConnected) h.el.innerHTML = html; }
  function frame(h, inner) {
    return '<div class="item-card__head"><div class="item-card__title"><span class="label">Intereses abonados</span></div>' +
      '<button type="button" class="btn btn--secondary btn--sm" data-int-new="' + esc(h.account.id) + '"' + (h.account.isArchived ? ' disabled' : '') + '>' + icon('i-plus') + '<span class="btn__label">Registrar intereses</span></button></div>' + inner;
  }
  function load(h) {
    paint(h, frame(h, '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando intereses…</div>'));
    var my = ++h.seq;
    var auto = window.InterestAuto ? window.InterestAuto.run(h.account) : Promise.resolve({ ok: true, created: 0, notes: [] });
    return auto.then(function (a) {
      if (a.created) {   // ya hay abonos nuevos: se avisa al resto de la app (saldos, estimación, vista general)
        document.dispatchEvent(new CustomEvent('movementschange'));
        document.dispatchEvent(new CustomEvent('interestschange'));
      }
      h.notes = a.notes || [];
      return I.list(h.account.id);
    }).then(function (r) {
      if (my !== h.seq) return;
      if (!r.ok) { paint(h, frame(h, '<div class="notice notice--' + (r.missing ? 'warning' : 'error') + '" role="status">' + icon(r.missing ? 'i-warning' : 'i-error') + '<span>' + esc(r.message) + '</span></div>')); return; }
      h.rows = r.data;
      var notes = (h.notes || []).map(function (n) { return '<p class="notice notice--info" role="status" style="margin:0">' + icon('i-info') + '<span>' + esc(n.message) + '</span></p>'; }).join('');
      paint(h, frame(h, notes + listHtml(r.data)));
    });
  }
  // host: elemento donde pintar. account: cuenta de Accounts.list(). Solo para cuentas remuneradas.
  function mount(host, account) {
    if (!host || !account || account.kind !== 'remunerada') return;
    hosts = hosts.filter(function (h) { return h.el.isConnected && h.el !== host; });
    var h = { el: host, account: account, seq: 0 };
    host.className = 'item-card'; host.style.gap = 'var(--sp-3)';
    hosts.push(h);
    return load(h);
  }
  document.addEventListener('interestschange', function () { hosts = hosts.filter(function (h) { return h.el.isConnected; }); hosts.forEach(load); });

  /* ---------- Eliminar ---------- */
  function buildDelete() {
    var d = document.createElement('dialog');
    d.className = 'modal'; d.id = 'int-del'; d.setAttribute('aria-labelledby', 'int-del-t');
    d.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="int-del-t">Eliminar intereses</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><p id="int-del-text"></p><p class="meta" id="int-del-meta"></p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="button" class="btn btn--danger-solid" id="int-del-ok">Eliminar</button></div>';
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    d.querySelector('#int-del-ok').addEventListener('click', doDelete);
    return d;
  }
  function askDelete(x, account) {
    if (!x || st.busy) return;
    if (!ddlg) ddlg = buildDelete();
    delPending = { x: x, name: account ? account.name : '' };
    $('int-del-text').textContent = '¿Eliminar los intereses de ' + fmt(x.received) + ' del ' + dateText(x.paidOn) + (account ? ' de ' + account.name : '') + '?';
    $('int-del-meta').textContent = 'Se elimina también su ingreso en Movimientos y el saldo de la cuenta se recalcula.' + (I.isCalculated(x) ? ' Este mes no se volverá a generar solo.' : '') + ' Esta acción no se puede deshacer.';
    $('int-del-ok').disabled = false; $('int-del-ok').textContent = 'Eliminar';
    ddlg.showModal(); $('int-del-ok').focus();
  }
  function doDelete() {
    if (st.busy || !delPending) return;
    var p = delPending, ok = $('int-del-ok');
    st.busy = true; ok.disabled = true; ok.textContent = 'Eliminando…';
    I.remove(p.x).then(function (r) {
      st.busy = false; ok.disabled = false; ok.textContent = 'Eliminar';
      if (!r.ok) { UI.toast.error(r.message); return; }
      delPending = null; ddlg.close();
      UI.toast('success', 'Intereses eliminados.');
      document.dispatchEvent(new CustomEvent('movementschange'));
      document.dispatchEvent(new CustomEvent('interestschange'));
    });
  }

  function rowOf(btn, attr) {
    var li = btn.closest('li'), host = li && li.parentElement && li.parentElement.parentElement, h = null, id = btn.getAttribute(attr);
    hosts.forEach(function (x) { if (x.el === host || x.el.contains(btn)) h = x; });
    var x = h && (h.rows || []).filter(function (r) { return r.id === id; })[0];
    return x ? { x: x, account: h.account } : null;
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-int-edit]');
    if (b && !b.disabled) { var r = rowOf(b, 'data-int-edit'); if (r) openEdit(r.x, r.account); return; }
    b = e.target.closest('[data-int-del]');
    if (b && !b.disabled) { var d = rowOf(b, 'data-int-del'); if (d) askDelete(d.x, d.account); }
  });

  window.InterestsUI = { open: open, mount: mount, edit: openEdit, remove: askDelete };

  // Botones «Registrar intereses» (ficha de la cuenta y apartado Cuentas). Con valor, abren con esa cuenta elegida.
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-int-new]');
    if (!b || b.disabled) return;
    open({ accountId: b.dataset.intNew || undefined });   // si la ficha está abierta, el formulario se apila encima (diálogo modal)
  });
})();
