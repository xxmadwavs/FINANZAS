/* Apartado «Cuentas» (F4.1 + F4.2): lista las cuentas con todos sus datos, permite crear las tres iniciales
   (Santander, Revolut, Trade Republic) y editar cada cuenta: datos generales, estado, condiciones y tipos de interés.
   · Los tipos (TIN/TAE) se registran con su fecha de vigencia y nunca se sobrescriben: cada cambio es una línea nueva del histórico.
   · No se calcula ni se rellena ningún tipo: lo escribe el usuario.
   F4.3: si existe la vista general (overview-ui.js), ella pinta las tarjetas de las cuentas activas; este archivo conserva la ficha, la edición,
   las archivadas y la creación de las cuentas iniciales, y le avisa con el evento «accountschange» cada vez que cambian los datos.
   Solo usa componentes de F1 y los estados de F2.5 (App.ui / UI). Los datos van por window.Accounts. */
(function () {
  'use strict';
  var root = document.getElementById('cuentas-root');
  var A = window.Accounts, UI = window.UI;
  if (!root || !A || !UI) return;

  var accounts = [], meta = { pending: false }, drafts = {}, busy = false, loaded = false;
  var editing = null, rating = null, detailId = null, returnTo = null, showArchived = false, ackLow = false;

  /* ---------- Utilidades de marcado ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function parts(n) { var p = Math.abs(n).toFixed(2).split('.'); return { neg: n < 0, int: group(p[0]), dec: p[1] }; }
  function moneyText(n) { var p = parts(n); return (p.neg ? '−' : '') + p.int + ',' + p.dec + ' €'; }
  function moneyHtml(n) {
    var p = parts(n);
    return '<span class="amount amount--lg' + (p.neg ? ' amount--negative' : '') + '">' + (p.neg ? '−' : '') + p.int + '<span class="amount__decimals">,' + p.dec + '&nbsp;€</span></span>';
  }
  function dateText(iso) {
    if (!iso) return 'sin fecha';
    var p = iso.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function stampText(ts) {
    var d = new Date(ts);
    return isNaN(d.getTime()) ? 'sin fecha' : d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function pctText(n) { return n == null ? 'Sin indicar' : Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + '\u00a0%'; }
  function byId(id) { return accounts.filter(function (x) { return x.id === id; })[0]; }

  function setError(input, msg) {
    var id = input.id + '-e', old = document.getElementById(id);
    if (old) old.remove();
    if (!msg) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg);
    input.closest('.field').appendChild(s);
  }

  /* ---------- Campos de formulario ---------- */
  function fieldsHtml(prefix, balance, date) {
    return '<div class="field"><label class="label" for="' + prefix + '-b">Saldo inicial</label>' +
      '<div class="input-affix input-affix--amount"><input class="input input--amount" id="' + prefix + '-b" data-f="balance" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + esc(balance) + '"><span class="input-affix__suffix">€</span></div></div>' +
      '<div class="field"><label class="label" for="' + prefix + '-d">Fecha del saldo</label>' +
      '<input class="input" id="' + prefix + '-d" data-f="date" type="date" max="' + A.today() + '" value="' + esc(date) + '"></div>';
  }
  function textField(id, label, extra) {
    return '<div class="field"><label class="label" for="' + id + '">' + label + '</label><input class="input" id="' + id + '" type="text" maxlength="60" autocomplete="off"' + (extra || '') + '></div>';
  }
  function selectField(id, label, options, hint) {
    return '<div class="field"><label class="label" for="' + id + '">' + label + '</label><select class="select" id="' + id + '">' +
      options.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('') + '</select>' +
      (hint ? '<span class="field__hint">' + hint + '</span>' : '') + '</div>';
  }
  function pctField(id, label) {
    return '<div class="field"><label class="label" for="' + id + '">' + label + '</label>' +
      '<div class="input-affix"><input class="input" id="' + id + '" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="input-affix__suffix">%</span></div></div>';
  }
  function entries(obj) { return Object.keys(obj).map(function (k) { return [k, obj[k]]; }); }

  /* ---------- Pintado: tarjetas ---------- */
  function row(label, html) { return '<div class="item-card__foot"><span>' + label + '</span><span class="text-secondary">' + html + '</span></div>'; }

  function cardHtml(a) {
    var rem = a.kind === 'remunerada', kind = A.kinds[a.kind] || a.kind, r = a.currentRate;
    var rows = row('Entidad', esc(a.bank)) +
      row('Saldo inicial', esc(moneyText(a.openingBalance)) + ' · ' + esc(dateText(a.openingDate))) +
      row('Estado', a.isArchived ? '<span class="badge badge--secondary">Archivada</span>' : 'Activa');
    if (rem) rows += row('TIN · TAE vigentes', r ? esc(pctText(r.tin)) + ' · ' + esc(pctText(r.tae)) : 'Sin indicar') +
      row('Abono de intereses', a.interestPayout ? esc(A.payouts[a.interestPayout]) : 'Sin indicar');
    return '<div class="card item-card' + (a.isArchived ? ' card--secondary' : '') + '" data-account="' + esc(a.id) + '">' +
      '<div class="item-card__head"><span class="icon-box">' + icon('i-bank') + '</span>' +
      '<div class="item-card__title"><span class="item-card__name">' + esc(a.name) + '</span><span class="meta icon-label icon-label--tight">' + icon(rem ? 'i-account-interest' : 'i-bank', 'icon--xs') + esc(kind) + '</span></div>' +
      '<button type="button" class="btn btn--ghost btn--icon btn--sm" data-edit="' + esc(a.id) + '" aria-label="Editar ' + esc(a.name) + '">' + icon('i-edit') + '</button></div>' +
      '<div class="stat">' + moneyHtml(a.balance) + '<span class="meta">Saldo actual calculado</span></div>' +
      '<div class="item-card" style="gap:var(--sp-2)">' + rows + '</div>' +
      '<div class="form-actions" style="justify-content:flex-start;margin-top:auto"><button type="button" class="btn btn--secondary btn--sm" data-detail="' + esc(a.id) + '" aria-label="Ver la ficha de ' + esc(a.name) + '">' + icon('i-info') + '<span class="btn__label">Ver ficha</span></button></div></div>';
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
    var active = accounts.filter(function (a) { return !a.isArchived; }), archived = accounts.filter(function (a) { return a.isArchived; }), miss = A.missing(accounts), html = '<div class="layout">';
    if (meta.pending) html += '<div class="notice notice--warning" role="status">' + icon('i-warning') + '<span>Falta ejecutar en Supabase el SQL «F4.2-informacion-cuentas». Hasta entonces no se podrán guardar los datos nuevos de las cuentas ni sus tipos de interés.</span></div>';
    if (active.length && !window.AccountsOverviewUI) html += '<section aria-label="Mis cuentas"><div class="grid grid--3">' + active.map(cardHtml).join('') + '</div></section>';
    if (archived.length) {
      html += '<div><button type="button" class="btn btn--secondary btn--sm" data-toggle-archived aria-expanded="' + showArchived + '">' + (showArchived ? 'Ocultar archivadas' : 'Mostrar archivadas (' + archived.length + ')') + '</button></div>';
      if (showArchived) html += '<section aria-label="Cuentas archivadas"><div class="grid grid--3">' + archived.map(cardHtml).join('') + '</div></section>';
    }
    if (miss.length) html += setupHtml(miss);
    root.innerHTML = html + '</div>';
  }

  /* ---------- Carga ---------- */
  function failState(r) {
    UI.show('cuentas', 'error', { error: r.network ? 'conexion' : 'carga', text: r.network ? undefined : r.message, onAction: function (a) { if (a === 'retry') load(); } });
  }
  function apply(r) {
    accounts = r.data; meta = r.meta || { pending: false }; render();
    document.dispatchEvent(new CustomEvent('accountschange', { detail: { accounts: accounts, meta: meta } }));   // F4.3: la vista general se repinta
  }
  function load() {
    UI.show('cuentas', 'loading', { label: 'Cargando cuentas…' });
    return A.list().then(function (r) {
      if (!r.ok) { failState(r); return false; }
      apply(r); loaded = true; UI.clear('cuentas'); return true;
    });
  }
  function refresh() {   // sin pantalla de carga: se usa al volver a la sección y tras guardar
    return A.list().then(function (r) { if (r.ok) { apply(r); if (dlgDetail.open && detailId) fillDetail(detailId); } return r; });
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

  /* ---------- Diálogos ---------- */
  function dialog(id, title, body, foot, wide) {
    var d = document.createElement('dialog');
    d.className = 'modal' + (wide ? ' modal--wide' : ''); d.id = id; d.setAttribute('aria-labelledby', id + '-t');
    d.innerHTML = '<form id="' + id + '-form" novalidate style="display:contents">' +
      '<div class="modal__head"><h3 class="modal__title" id="' + id + '-t">' + title + '</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body">' + body + '</div><div class="modal__foot">' + foot + '</div></form>';
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    return d;
  }

  /* --- Ficha (solo lectura): todos los datos de la cuenta, condiciones e histórico de tipos --- */
  var dlgDetail = dialog('acc-detail', 'Ficha de la cuenta', '<div id="acc-detail-body" style="display:contents"></div>',
    '<button type="button" class="btn btn--secondary" data-close>Cerrar</button><button type="button" class="btn btn--primary" id="acc-detail-edit">Editar cuenta</button>', true);
  dlgDetail.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); });

  function ratesTable(a) {
    if (!a.rates.length) return '<p class="meta">Todavía no hay tipos registrados. Los tipos solo se guardan cuando los escribes tú.</p>';
    var BADGE = { vigente: 'badge badge--positive', programado: 'badge badge--pending', corregido: 'badge badge--secondary', anterior: 'badge' };
    return '<ul style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:var(--sp-2)" aria-label="Histórico de tipos de interés">' + a.rates.map(function (r) {
      return '<li class="card card--secondary item-card" style="gap:var(--sp-1);padding:var(--sp-3) var(--sp-4)">' +
        '<div class="item-card__foot" style="align-items:center"><span class="text-secondary">Desde ' + esc(dateText(r.validFrom)) + '</span><span class="' + BADGE[r.state] + '">' + esc(A.rateStateLabels[r.state]) + '</span></div>' +
        '<div class="text-secondary">TIN ' + esc(pctText(r.tin)) + ' · TAE ' + esc(pctText(r.tae)) + '</div>' +
        (r.note ? '<div class="meta" style="white-space:pre-wrap;overflow-wrap:anywhere">' + esc(r.note) + '</div>' : '') + '</li>';
    }).join('') + '</ul>';
  }

  function detailHtml(a) {
    var rem = a.kind === 'remunerada', r = a.currentRate;
    var h = '<div class="item-card" style="gap:var(--sp-2)"><span class="label">Datos de la cuenta</span>' +
      row('Nombre', esc(a.name)) + row('Entidad bancaria', esc(a.bank)) + row('Tipo de cuenta', esc(A.kinds[a.kind] || a.kind)) +
      row('Estado', a.isArchived ? '<span class="badge badge--secondary">Archivada</span>' : 'Activa') +
      row('Saldo inicial', esc(moneyText(a.openingBalance))) + row('Fecha del saldo inicial', esc(dateText(a.openingDate))) +
      row('Saldo actual (calculado)', esc(moneyText(a.balance))) + row('Fecha de creación', a.createdAt ? esc(stampText(a.createdAt)) : 'Sin indicar') + '</div>';
    if (!rem) return h;
    h += '<div class="item-card" style="gap:var(--sp-2)"><span class="label">Remuneración</span>' +
      row('TIN vigente', esc(pctText(r && r.tin))) + row('TAE vigente', esc(pctText(r && r.tae))) +
      row('Tipos vigentes desde', r ? esc(dateText(r.validFrom)) : 'Sin indicar') +
      row('Inicio de la remuneración', a.interestStart ? esc(dateText(a.interestStart)) : 'Sin indicar') +
      row('Abono de intereses', a.interestPayout ? esc(A.payouts[a.interestPayout]) : 'Sin indicar') + '</div>' +
      '<div class="item-card" style="gap:var(--sp-1)"><span class="label">Condiciones o notas</span>' +
      (a.conditions ? '<p class="text-secondary" style="white-space:pre-wrap;overflow-wrap:anywhere">' + esc(a.conditions) + '</p>' : '<p class="meta">Sin condiciones indicadas.</p>') + '</div>' +
      '<div class="item-card" style="gap:var(--sp-3)">' +
      '<div class="item-card__head"><div class="item-card__title"><span class="label">Histórico de tipos</span></div>' +
      '<button type="button" class="btn btn--secondary btn--sm" data-rate="' + esc(a.id) + '">' + icon('i-plus') + '<span class="btn__label">' + (a.rates.length ? 'Actualizar tipos' : 'Registrar tipos') + '</span></button></div>' +
      ratesTable(a) +
      '<p class="meta">El histórico no se modifica: cada cambio se añade con su fecha de vigencia y los intereses ya registrados no cambian.</p></div>';
    return h;
  }

  function fillDetail(id) {
    var a = byId(id); if (!a) { dlgDetail.close(); return; }
    detailId = id;
    $('acc-detail-t').textContent = a.name;
    $('acc-detail-body').innerHTML = (window.Ficha ? '<div id="acc-ficha" style="display:contents"></div>' : '') + detailHtml(a);
    if (window.Ficha) window.Ficha.mount($('acc-ficha'), a, function () { return accounts; });   // F4.4: saldo, evolución, totales e historial de la cuenta
  }
  function openDetail(id) { if (!byId(id)) return; fillDetail(id); if (!dlgDetail.open) dlgDetail.showModal(); }

  /* --- Edición de la cuenta --- */
  var KIND_OPTS = entries(A.kinds), STATUS_OPTS = [['activa', 'Activa'], ['archivada', 'Archivada']], PAYOUT_OPTS = [['', 'Sin indicar']].concat(entries(A.payouts));
  var dlgEdit = dialog('acc-edit', 'Editar cuenta',
    textField('acc-edit-n', 'Nombre', '') + textField('acc-edit-bank', 'Entidad bancaria', '') +
    selectField('acc-edit-k', 'Tipo de cuenta', KIND_OPTS, '') + fieldsHtml('acc-edit', '', '') +
    selectField('acc-edit-s', 'Estado', STATUS_OPTS, 'Archivar una cuenta la oculta de la lista; no se borra ningún dato ni movimiento.') +
    '<p class="notice notice--warning" id="acc-edit-kindnote" hidden style="margin:0">' + icon('i-warning') + '<span>Esta cuenta tiene tipos de interés registrados. Se conservan, pero no se podrán registrar nuevos mientras la cuenta no sea remunerada.</span></p>' +
    '<div id="acc-edit-rem"><div class="grid" style="gap:var(--sp-4)"><span class="label">Remuneración</span>' +
    '<div class="field"><label class="label" for="acc-edit-is">Inicio de la remuneración</label><input class="input" id="acc-edit-is" type="date"></div>' +
    selectField('acc-edit-ip', 'Periodicidad de abono de intereses', PAYOUT_OPTS, '') +
    '<div class="field"><label class="label" for="acc-edit-c">Condiciones o notas</label><textarea class="input textarea" id="acc-edit-c" maxlength="2000" rows="4"></textarea>' +
    '<span class="field__hint">Por ejemplo, límites de saldo o requisitos del banco. Los tipos TIN/TAE se cambian desde la ficha, en «Actualizar tipos», para conservar el histórico.</span></div></div></div>',
    '<button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="acc-edit-save">Guardar cambios</button>', true);

  var EDIT_FIELDS = [['name', 'acc-edit-n'], ['bank', 'acc-edit-bank'], ['kind', 'acc-edit-k'], ['balance', 'acc-edit-b'], ['date', 'acc-edit-d'], ['interestStart', 'acc-edit-is'], ['interestPayout', 'acc-edit-ip'], ['conditions', 'acc-edit-c']];

  function syncKind() {
    var rem = $('acc-edit-k').value === 'remunerada';
    $('acc-edit-rem').hidden = !rem;
    $('acc-edit-kindnote').hidden = !(editing && editing.kind === 'remunerada' && !rem && editing.rates.length);
  }
  function openEdit(id, from) {
    var a = byId(id); if (!a) return;
    editing = a; returnTo = from || null;
    if (dlgDetail.open) dlgDetail.close();
    $('acc-edit-t').textContent = 'Editar ' + a.name;
    $('acc-edit-n').value = a.name; $('acc-edit-bank').value = a.bank; $('acc-edit-k').value = a.kind;
    $('acc-edit-b').value = A.toInput(a.openingBalance); $('acc-edit-d').value = a.openingDate || '';
    $('acc-edit-s').value = a.isArchived ? 'archivada' : 'activa';
    $('acc-edit-is').value = a.interestStart || ''; $('acc-edit-ip').value = a.interestPayout || ''; $('acc-edit-c').value = a.conditions || '';
    EDIT_FIELDS.forEach(function (f) { setError($(f[1]), ''); });
    syncKind();
    dlgEdit.showModal(); $('acc-edit-n').focus();
  }
  $('acc-edit-k').addEventListener('change', syncKind);
  $('acc-edit-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy || !editing) return;
    var v = A.validateAccount({
      name: $('acc-edit-n').value, bank: $('acc-edit-bank').value, kind: $('acc-edit-k').value,
      balance: $('acc-edit-b').value, date: $('acc-edit-d').value, status: $('acc-edit-s').value,
      interestStart: $('acc-edit-is').value, interestPayout: $('acc-edit-ip').value, conditions: $('acc-edit-c').value
    }), first = null;
    EDIT_FIELDS.forEach(function (f) { var el = $(f[1]); setError(el, v.errors[f[0]] || ''); if (v.errors[f[0]] && !first) first = el; });
    if (!v.ok) { first.focus(); return; }
    busy = true; var save = $('acc-edit-save'); save.disabled = true; save.textContent = 'Guardando…';
    A.save(editing.id, v.values).then(function (r) {
      busy = false; save.disabled = false; save.textContent = 'Guardar cambios';
      if (!r.ok) { UI.toast.error(r.message); return; }
      var id = editing.id, back = returnTo;
      dlgEdit.close(); UI.toast.saved();
      return refresh().then(function () { if (back === 'detail') openDetail(id); });
    });
  });

  /* --- Registro de tipos de interés (siempre una línea nueva del histórico) --- */
  var dlgRate = dialog('acc-rate', 'Actualizar tipos de interés',
    '<p class="meta" id="acc-rate-current"></p>' +
    pctField('acc-rate-tin', 'TIN (tipo de interés nominal)') + pctField('acc-rate-tae', 'TAE') +
    '<div class="field"><label class="label" for="acc-rate-d">Vigente desde</label><input class="input" id="acc-rate-d" type="date"><span class="field__hint" id="acc-rate-dup" hidden>Ya hay un tipo con esta fecha de vigencia. El nuevo lo sustituirá y el anterior quedará en el histórico como «Corregido».</span></div>' +
    '<div class="field"><label class="label" for="acc-rate-n">Condiciones de este periodo (opcional)</label><textarea class="input textarea" id="acc-rate-n" maxlength="500" rows="3"></textarea></div>' +
    '<p class="meta">Se añade una línea nueva al histórico. Los tipos anteriores y los intereses ya registrados no se modifican.</p>',
    '<button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="acc-rate-save">Registrar</button>', true);

  var RATE_FIELDS = [['tin', 'acc-rate-tin'], ['tae', 'acc-rate-tae'], ['validFrom', 'acc-rate-d'], ['note', 'acc-rate-n']];

  function checkDup() {
    var v = $('acc-rate-d').value;
    $('acc-rate-dup').hidden = !(rating && v && rating.rates.some(function (r) { return r.validFrom === v; }));
  }
  function openRate(id, from) {
    var a = byId(id); if (!a || a.kind !== 'remunerada') return;
    rating = a; returnTo = from || null; ackLow = false;
    if (dlgDetail.open) dlgDetail.close();
    var r = a.currentRate;
    $('acc-rate-t').textContent = a.rates.length ? 'Actualizar tipos de interés' : 'Registrar tipos de interés';
    $('acc-rate-current').textContent = a.name + ' · ' + (r ? 'Vigente: TIN ' + pctText(r.tin) + ' · TAE ' + pctText(r.tae) + ' desde ' + dateText(r.validFrom) + '.' : 'Todavía no hay tipos registrados.');
    $('acc-rate-tin').value = r ? A.rateToInput(r.tin) : ''; $('acc-rate-tae').value = r ? A.rateToInput(r.tae) : '';
    $('acc-rate-d').value = A.today(); $('acc-rate-n').value = '';
    RATE_FIELDS.forEach(function (f) { setError($(f[1]), ''); });
    checkDup();
    dlgRate.showModal(); $('acc-rate-tin').focus(); $('acc-rate-tin').select();
  }
  dlgRate.addEventListener('input', function (e) { ackLow = false; if (e.target && e.target.id === 'acc-rate-d') checkDup(); });
  $('acc-rate-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy || !rating) return;
    var v = A.validateRate({ tin: $('acc-rate-tin').value, tae: $('acc-rate-tae').value, validFrom: $('acc-rate-d').value, note: $('acc-rate-n').value }), first = null, cur = rating.currentRate;
    if (v.ok && cur && v.values.tin === cur.tin && v.values.tae === cur.tae && !v.values.note && v.values.validFrom > cur.validFrom) {
      v.ok = false; v.errors.tin = 'Estos tipos son iguales a los vigentes. Cambia algún valor o añade una nota.';
    }
    RATE_FIELDS.forEach(function (f) { var el = $(f[1]); setError(el, v.errors[f[0]] || ''); if (v.errors[f[0]] && !first) first = el; });
    if (!v.ok) { first.focus(); return; }
    if (v.lowTae && !ackLow) {   // aviso no bloqueante: normalmente el TAE no es menor que el TIN
      ackLow = true; setError($('acc-rate-tae'), 'El TAE es menor que el TIN. Revisa que no estén cambiados; si es correcto, pulsa «Registrar» otra vez.'); $('acc-rate-tae').focus(); return;
    }
    busy = true; var save = $('acc-rate-save'); save.disabled = true; save.textContent = 'Guardando…';
    A.addRate(rating.id, v.values).then(function (r) {
      busy = false; save.disabled = false; save.textContent = 'Registrar';
      if (!r.ok) { UI.toast.error(r.message); return; }
      var id = rating.id, back = returnTo;
      dlgRate.close(); UI.toast('success', 'Tipos registrados. Los intereses anteriores no se modifican.');
      return refresh().then(function () { if (back === 'detail') openDetail(id); });
    });
  });

  /* Si se abrió desde la ficha, al cerrar (guardar, cancelar o Esc) se vuelve a ella */
  function backToDetail() { var back = returnTo; returnTo = null; if (back === 'detail' && detailId) openDetail(detailId); }
  dlgEdit.addEventListener('close', backToDetail);
  dlgRate.addEventListener('close', backToDetail);

  /* ---------- Eventos ---------- */
  $('acc-detail-edit').addEventListener('click', function () { if (detailId) openEdit(detailId, 'detail'); });
  root.addEventListener('submit', function (e) { if (e.target.id === 'setup-form') { e.preventDefault(); submitSetup(e.target); } });
  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-edit], [data-detail], [data-toggle-archived]');
    if (!t) return;
    if (t.hasAttribute('data-toggle-archived')) { showArchived = !showArchived; render(); return; }
    if (t.dataset.edit) openEdit(t.dataset.edit, null); else openDetail(t.dataset.detail);
  });
  dlgDetail.addEventListener('click', function (e) { var b = e.target.closest('[data-rate]'); if (b) openRate(b.dataset.rate, 'detail'); });
  document.addEventListener('input', function (e) { if (e.target.getAttribute && e.target.getAttribute('aria-invalid')) setError(e.target, ''); });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === 'cuentas' && loaded && !busy) refresh(); });

  // F4.3: la vista general abre la ficha y la edición desde sus tarjetas y pide un refresco cuando se registra un movimiento
  window.CuentasUI = {
    openDetail: openDetail,
    openEdit: function (id) { openEdit(id, null); },
    refresh: function () { return loaded && !busy ? refresh() : Promise.resolve(); }
  };

  // La página privada solo se muestra con sesión válida (guardia de F3.2): se cargan los datos cuando la hay
  UI.show('cuentas', 'loading', { label: 'Cargando cuentas…' });
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok) load(); });
})();
