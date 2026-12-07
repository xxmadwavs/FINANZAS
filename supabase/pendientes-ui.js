/* Pendientes (F10.3): pestaña «Pendientes» de Movimientos. Revisar los movimientos generados desde las recurrencias antes de que cuenten.
   · Al entrar en la app y cada vez que cambian recurrencias, movimientos o cuentas, pide a Supabase que genere los pendientes que tocan
     (hasta 7 días vista; sin duplicados aunque se recargue). Muestra cuántos hay en el menú «Movimientos» y en la pestaña.
   · Cada pendiente: nombre, tipo, importe, cuenta, categoría y fecha prevista. Confirmar (crea el ingreso/gasto real y actualiza saldos e
     informes), editar antes de confirmar u omitir. Debajo, el histórico con su estado (pendiente, confirmado, omitido, cancelado).
   · Las pestañas las pinta recurrentes-ui.js; este archivo expone window.PendingView. */
(function () {
  'use strict';
  var root = document.getElementById('pendientes-root');
  var O = window.Occurrences, A = window.Accounts, C = window.Categories, M = window.Movements, UI = window.UI;
  if (!root || !O || !A || !UI) return;

  var SEC = 'movimientos', NBSP = ' ';
  var st = { loaded: false, seq: 0, pending: [], history: [], accounts: [], cats: [], variable: {}, missing: false, busy: false, hist: 'todos', count: 0, today: null }, dlg = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function fmt(n) { var p = Math.abs(n).toFixed(2).split('.'); return p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1] + NBSP + '€'; }
  function money(n, type) {
    var t = (type === 'gasto' ? '−' : '+') + fmt(n), i = t.lastIndexOf(',');
    return '<span class="amount amount--sm amount--' + (type === 'gasto' ? 'negative' : 'positive') + '">' + esc(t.slice(0, i)) + '<span class="amount__decimals">' + esc(t.slice(i)) + '</span></span>';
  }
  function dateText(iso, year) { if (!iso) return ''; var p = String(iso).slice(0, 10).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', year === false ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }); }
  function today() { return st.today || A.today(); }
  function accName(id) { var a = st.accounts.filter(function (x) { return x.id === id; })[0]; return a ? a.name + (a.isArchived ? ' (archivada)' : '') : 'Cuenta no disponible'; }
  function catOf(id) { return st.cats.filter(function (c) { return c.id === id; })[0] || null; }
  function chip(id) {
    var c = id ? catOf(id) : null;
    if (!c) return '<span class="meta">Sin categoría</span>';
    var s = C && C.styleOf ? C.styleOf(c) : { icon: 'i-categories', color: 'gray' };
    return '<span class="cat-chip cat-' + s.color + '">' + icon(s.icon, 'icon--sm') + '<span>' + esc(c.name) + '</span></span>';
  }
  /* Recurrencia con importe variable (F10.4): el importe del pendiente es una estimación y se revisa antes de confirmar */
  function isVar(o) { return !!(o.recurrence_id && st.variable[o.recurrence_id]) && !o.edited; }
  function typeBadge(t) { return '<span class="badge ' + (t === 'gasto' ? 'badge--negative' : 'badge--positive') + '">' + (t === 'gasto' ? 'Gasto' : 'Ingreso') + '</span>'; }
  function setError(el, msg) {
    var host = el.closest('.field') || el, id = el.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { el.removeAttribute('aria-invalid'); return; }
    el.setAttribute('aria-invalid', 'true');
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg); host.appendChild(s);
  }

  /* ---------- Contador (menú «Movimientos» y pestaña) ---------- */
  function paintCount(n) {
    st.count = n;
    Array.prototype.forEach.call(document.querySelectorAll('[data-nav="movimientos"]'), function (a) {
      var c = a.querySelector('.nav__count');
      if (!n) { if (c) c.remove(); return; }
      if (!c) { c = document.createElement('span'); c.className = 'nav__count'; a.appendChild(c); }
      c.textContent = n > 99 ? '99+' : String(n);
      c.setAttribute('aria-label', n === 1 ? '1 movimiento pendiente de confirmar' : n + ' movimientos pendientes de confirmar');
    });
    document.dispatchEvent(new CustomEvent('pendingcountchange', { detail: { count: n } }));
  }

  /* ---------- Generar (en Supabase) y contar ---------- */
  var running = null, again = false;
  function sync() {
    if (running) { again = true; return running; }
    running = O.generate(7).then(function (g) {
      if (g.ok && g.data && g.data.today) st.today = g.data.today;
      if (!g.ok) { st.missing = !!g.missing; return null; }
      st.missing = false;
      return O.list('pendiente').then(function (r) { if (r.ok) { st.pending = r.data; paintCount(r.data.length); } return g.data; });
    }).then(function (x) {
      running = null;
      if (again) { again = false; return sync(); }
      if (visible()) load(true);
      return x;
    }, function () { running = null; });
    return running;
  }
  function visible() { return window.App && App.section() === SEC && !root.hidden; }

  /* ---------- Vista ---------- */
  var HIST = [['todos', 'Todos'], ['confirmado', 'Confirmados'], ['omitido', 'Omitidos'], ['cancelado', 'Cancelados']];
  var BADGE = { pendiente: 'badge--warning', confirmado: 'badge--positive', omitido: '', cancelado: 'badge--negative' };
  function render() {
    if (st.missing) { root.innerHTML = '<div class="fi-hist"><p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>' + esc(O.MSG.migracion) + ' Sin él no se generan pendientes.</span></p></div>'; return; }
    var t = today();
    var rows = st.pending.map(function (o) {
      var late = o.due_date < t, fut = o.occurred_on > t;
      return '<tr data-oc-row="' + esc(o.id) + '"><td><span>' + esc(dateText(o.due_date)) + '</span><br><span class="meta' + (late ? ' oc-late' : '') + '">' + esc(O.when(o.due_date, t)) + '</span>' +
        (o.occurred_on !== o.due_date ? '<br><span class="meta">se registrará el ' + esc(dateText(o.occurred_on, false)) + '</span>' : '') + '</td>' +
        '<td><span class="rc-name">' + esc(o.name) + '</span>' + (o.edited ? ' <span class="meta">(editado)</span>' : '') + '<br>' + typeBadge(o.type) + '</td>' +
        '<td class="num">' + money(o.amount, o.type) + (isVar(o) ? '<br><span class="meta oc-late">importe estimado: revísalo</span>' : '') + '</td><td class="hide-sm">' + esc(accName(o.account_id)) + '</td><td class="hide-sm">' + chip(o.category_id) + '</td>' +
        '<td class="tx-col-act"><div class="oc-actions"><button type="button" class="btn btn--primary btn--sm" data-oc-confirm="' + esc(o.id) + '"' + (fut ? ' data-future="1"' : '') + ' aria-label="' + esc('Confirmar ' + o.name + ' del ' + dateText(o.due_date)) + '">' + icon('i-check') + '<span class="btn__label">Confirmar</span></button>' +
        '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-oc-edit="' + esc(o.id) + '" aria-label="' + esc('Editar ' + o.name + ' antes de confirmar') + '" title="Editar">' + icon('i-edit') + '</button>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-oc-skip="' + esc(o.id) + '" aria-label="' + esc('Omitir ' + o.name + ' del ' + dateText(o.due_date)) + '">Omitir</button></div></td></tr>';
    }).join('');
    var pend = '<section class="fi-hist" aria-labelledby="oc-h"><div class="chart__head"><h3 id="oc-h">' + icon('i-history') + ' Pendientes de confirmar (' + st.pending.length + ')</h3></div>' +
      '<p class="meta" style="margin:0">Se generan desde tus recurrencias activas hasta 7 días vista. No cambian los saldos ni cuentan en informes hasta que los confirmes; al confirmar se crea el ingreso o gasto real en Movimientos.</p>' +
      (rows ? '<div class="table-wrap"><table class="table ih-table rc-table"><caption class="visually-hidden">Movimientos pendientes de confirmar</caption><thead><tr><th scope="col">Fecha prevista</th><th scope="col">Recurrencia</th><th scope="col" class="num">Importe</th>' +
        '<th scope="col" class="hide-sm">Cuenta</th><th scope="col" class="hide-sm">Categoría</th><th scope="col" class="tx-col-act"><span class="visually-hidden">Acciones</span></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="meta">No tienes movimientos pendientes. Aparecerán aquí cuando se acerque la fecha de una recurrencia activa.</p>') + '</section>';
    var hs = st.history.filter(function (o) { return o.status !== 'pendiente' && (st.hist === 'todos' || o.status === st.hist); });
    var seg = '<div class="segmented" role="group" aria-label="Histórico que se muestra">' + HIST.map(function (h) { return '<button type="button" data-oc-hist="' + h[0] + '" aria-pressed="' + (st.hist === h[0]) + '">' + h[1] + '</button>'; }).join('') + '</div>';
    var hrows = hs.slice(0, 100).map(function (o) {
      var det = o.status === 'confirmado' ? 'Confirmado el ' + dateText(o.confirmed_at) + ' · registrado el ' + dateText(o.occurred_on) : o.status === 'omitido' ? 'Omitido el ' + dateText(o.skipped_at)
        : (o.cancel_reason || 'Cancelado') + (o.cancelled_at ? ' · ' + dateText(o.cancelled_at) : '');
      return '<tr><td>' + esc(dateText(o.due_date)) + '</td><td><span class="rc-name">' + esc(o.name) + '</span>' + (o.recurrence_id ? '' : ' <span class="meta">(recurrencia eliminada)</span>') + '<br>' + typeBadge(o.type) + '</td>' +
        '<td class="num">' + money(o.amount, o.type) + '</td><td><span class="badge ' + BADGE[o.status] + '">' + O.STATUS[o.status] + '</span><br><span class="meta">' + esc(det) + '</span></td></tr>';
    }).join('');
    var hist = '<section class="fi-hist" aria-labelledby="oc-hh"><div class="chart__head"><h3 id="oc-hh">Histórico de generaciones</h3>' + seg + '</div>' +
      (hrows ? '<div class="table-wrap"><table class="table ih-table rc-table"><caption class="visually-hidden">Histórico de movimientos generados</caption><thead><tr><th scope="col">Fecha prevista</th><th scope="col">Recurrencia</th><th scope="col" class="num">Importe</th><th scope="col">Estado</th></tr></thead><tbody>' + hrows + '</tbody></table></div>'
        : '<p class="meta">Aún no hay movimientos confirmados, omitidos ni cancelados.</p>') + '</section>';
    root.innerHTML = '<div class="fi-hist">' + pend + hist + '</div>';
  }

  /* ---------- Editar / confirmar ---------- */
  function build() {
    dlg = document.createElement('dialog'); dlg.className = 'modal'; dlg.id = 'oc-dlg'; dlg.setAttribute('aria-labelledby', 'oc-dlg-t');
    dlg.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="oc-dlg-t"></h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><p class="meta" id="oc-dlg-info" style="margin:0"></p>' +
      '<div class="field field--required"><label class="label" for="oc-name">Nombre</label><input class="input" id="oc-name" maxlength="80" autocomplete="off"></div>' +
      '<div class="grid grid--2"><div class="field field--required"><label class="label" for="oc-amount">Importe (€)</label><input class="input" id="oc-amount" inputmode="decimal" autocomplete="off"></div>' +
      '<div class="field field--required"><label class="label" for="oc-date">Fecha del movimiento</label><input class="input" type="date" id="oc-date"></div></div>' +
      '<div class="field field--required"><label class="label" for="oc-acc">Cuenta</label><select class="select" id="oc-acc"></select></div>' +
      '<div class="field"><label class="label" for="oc-cat">Categoría</label><select class="select" id="oc-cat"></select></div>' +
      '<p class="meta" style="margin:0">«Guardar» solo cambia el pendiente. «Confirmar» crea el movimiento real: cambia el saldo de la cuenta y cuenta en los informes.</p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="button" class="btn btn--secondary" id="oc-save">Guardar</button><button type="submit" class="btn btn--primary" id="oc-ok">' + icon('i-check') + '<span class="btn__label">Confirmar</span></button></div></form>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg || e.target.closest('[data-close]')) { if (!st.busy) dlg.close(); return; }
      if (e.target.closest('#oc-save')) save(false);
    });
    dlg.addEventListener('input', function (e) { if (e.target.id) setError(e.target, ''); });
    dlg.addEventListener('change', function (e) { if (e.target.id) setError(e.target, ''); });
    dlg.addEventListener('cancel', function (e) { if (st.busy) e.preventDefault(); });
    dlg.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); save(true); });
  }
  function byId(id) { return st.pending.filter(function (o) { return o.id === id; })[0] || null; }
  function open(id, confirmFocus) {
    var o = byId(id); if (!o || st.busy) return;
    if (!dlg) build();
    dlg.dataset.id = o.id;
    var accs = st.accounts.filter(function (a) { return !a.isArchived || a.id === o.account_id; });
    $('oc-acc').innerHTML = accs.map(function (a) { return '<option value="' + esc(a.id) + '"' + (a.id === o.account_id ? ' selected' : '') + '>' + esc(a.name) + (a.isArchived ? ' (archivada)' : '') + '</option>'; }).join('');
    var cats = st.cats.filter(function (c) { return c.kind === o.type && (!c.is_archived || c.id === o.category_id); }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'es'); });
    $('oc-cat').innerHTML = '<option value="">Sin categoría</option>' + cats.map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === o.category_id ? ' selected' : '') + '>' + esc(c.name) + (c.is_archived ? ' (archivada)' : '') + '</option>'; }).join('');
    $('oc-name').value = o.name; $('oc-amount').value = A.toInput(o.amount);
    var t = today(); $('oc-date').value = confirmFocus && o.occurred_on > t ? t : o.occurred_on;
    $('oc-dlg-t').textContent = (o.type === 'gasto' ? 'Gasto' : 'Ingreso') + ' previsto · ' + o.name;
    $('oc-dlg-info').textContent = 'Fecha prevista: ' + dateText(o.due_date) + ' (' + O.when(o.due_date, t) + ').' + (confirmFocus && o.occurred_on > t ? ' Aún no ha llegado: para confirmarlo ahora se registrará con la fecha de hoy (puedes cambiarla).' : '') +
      (isVar(o) ? ' El importe de esta recurrencia puede variar: ' + fmt(o.amount) + ' es tu estimación; pon el importe real.' : '');
    ['oc-name', 'oc-amount', 'oc-date', 'oc-acc', 'oc-cat'].forEach(function (x) { setError($(x), ''); });
    dlg.showModal();
    (confirmFocus ? $('oc-ok') : $('oc-amount')).focus();
  }
  function read() { return { name: $('oc-name').value, amount: $('oc-amount').value, accountId: $('oc-acc').value, categoryId: $('oc-cat').value, date: $('oc-date').value }; }
  function save(confirming) {
    if (st.busy) return;
    var o = byId(dlg.dataset.id); if (!o) { dlg.close(); return; }
    var v = O.validate(read(), o, st.accounts, st.cats, A.parseAmount, A.parseDate, today(), confirming);
    var map = { name: 'oc-name', amount: 'oc-amount', date: 'oc-date', account: 'oc-acc', category: 'oc-cat' }, first = null;
    Object.keys(map).forEach(function (k) { setError($(map[k]), v.errors[k] || ''); if (v.errors[k] && !first) first = $(map[k]); });
    if (!v.ok) { first.focus(); return; }
    busy(true);
    (confirming ? O.confirm(o.id, v.values) : O.update(o.id, v.values)).then(function (r) {
      busy(false);
      if (!r.ok) { UI.toast.error(r.message); if (/OCC_(ALREADY|NOT_PENDING|NOT_FOUND)/.test(String(r.error && r.error.message))) { dlg.close(); after(false); } return; }
      dlg.close();
      UI.toast('success', confirming ? confirmedText(o, v.values) : 'Pendiente actualizado: ' + v.values.name + '. Todavía no cuenta en saldos.');
      after(confirming);
    });
  }
  function confirmedText(o, v) { return (o.type === 'gasto' ? 'Gasto' : 'Ingreso') + ' confirmado: ' + v.name + ', ' + fmt(v.amount) + ' en ' + accName(v.account_id) + ' el ' + dateText(v.occurred_on) + '. Ya cuenta en el saldo y los informes.'; }
  function quickConfirm(id, btn) {
    var o = byId(id); if (!o || st.busy) return;
    if (o.occurred_on > today() || isVar(o)) { open(id, true); if (isVar(o)) { $('oc-amount').focus(); $('oc-amount').select(); } return; }   // fecha futura o importe variable: se revisa antes
    var v = O.validate({ name: o.name, amount: A.toInput(o.amount), accountId: o.account_id, categoryId: o.category_id || '', date: o.occurred_on }, o, st.accounts, st.cats, A.parseAmount, A.parseDate, today(), true);
    if (!v.ok) { open(id, true); setTimeout(function () { save(true); }, 0); return; }   // muestra qué hay que corregir
    busy(true, btn);
    O.confirm(o.id, v.values).then(function (r) {
      busy(false, btn);
      if (!r.ok) { UI.toast.error(r.message); after(false); return; }
      UI.toast('success', confirmedText(o, v.values)); after(true);
    });
  }
  function skip(id, btn) {
    var o = byId(id); if (!o || st.busy) return;
    busy(true, btn);
    O.skip(id).then(function (r) {
      busy(false, btn);
      if (!r.ok) { UI.toast.error(r.message); after(false); return; }
      UI.toast('success', 'Omitido: ' + o.name + ' del ' + dateText(o.due_date) + '. No se registrará y no volverá a aparecer.'); after(false);
    });
  }
  // Tras una acción, la lista se vuelve a pintar y otra fila ocupa el sitio del botón pulsado: un doble clic no debe tocar esa otra fila
  function busy(on, btn) { st.busy = on; if (!on) st.calmUntil = Date.now() + 700; if (btn) btn.disabled = on; if (dlg) Array.prototype.forEach.call(dlg.querySelectorAll('.modal__foot .btn'), function (b) { b.disabled = on; }); }
  /* Tras confirmar, el resto de la app (saldos, movimientos, informes, presupuestos) se actualiza con el evento de siempre */
  function after(changedMovements) {
    if (changedMovements) document.dispatchEvent(new CustomEvent('movementschange', { detail: { source: 'recurrencias' } }));
    else load(true);
  }

  /* ---------- Carga ---------- */
  function load(soft) {
    var my = ++st.seq;
    if (!soft || !st.loaded) root.innerHTML = '<div class="card"><div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando pendientes…</div></div>';
    var cats = M && M.load ? M.load(null, null, { all: true }).then(function (r) { return r.ok ? r.categories || [] : []; }) : Promise.resolve([]);
    var recs = window.Recurrences && window.Recurrences.list ? window.Recurrences.list().then(function (x) { return x.ok ? x.data : []; }, function () { return []; }) : Promise.resolve([]);
    return Promise.all([O.list('pendiente'), O.list(null, 300), A.list(), cats, recs]).then(function (r) {
      if (my !== st.seq) return;
      if (!r[0].ok) { st.missing = !!r[0].missing; if (st.missing) { st.loaded = true; render(); return; } root.innerHTML = '<div class="card"><p class="notice notice--error" role="alert" style="margin:0">' + icon('i-error') + '<span>' + esc(r[0].message) + '</span></p></div>'; return; }
      st.variable = {}; (r[4] || []).forEach(function (x) { if (x.amount_variable) st.variable[x.id] = true; });
      st.missing = false; st.pending = r[0].data; st.history = r[1].ok ? r[1].data : []; st.accounts = r[2].ok ? r[2].data : []; st.cats = r[3]; st.loaded = true;
      paintCount(st.pending.length); render();
    }).catch(function (e) {
      if (my !== st.seq) return;
      root.innerHTML = '<div class="card"><p class="notice notice--error" role="alert" style="margin:0">' + icon('i-error') + '<span>No se han podido cargar los pendientes (' + esc(String((e && e.message) || e)) + ').</span></p></div>';
    });
  }

  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-oc-confirm],[data-oc-edit],[data-oc-skip],[data-oc-hist]'); if (!t) return;
    if (!t.hasAttribute('data-oc-hist') && (st.busy || Date.now() < (st.calmUntil || 0))) return;
    if (t.hasAttribute('data-oc-confirm')) quickConfirm(t.dataset.ocConfirm, t);
    else if (t.hasAttribute('data-oc-edit')) open(t.dataset.ocEdit, false);
    else if (t.hasAttribute('data-oc-skip')) skip(t.dataset.ocSkip, t);
    else { st.hist = t.dataset.ocHist; render(); var b = root.querySelector('[data-oc-hist="' + st.hist + '"]'); if (b) b.focus(); }
  });
  ['movementschange', 'recurrenceschange', 'accountschange', 'categorieschange'].forEach(function (ev) { document.addEventListener(ev, function () { sync(); }); });
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok) sync(); });

  window.PendingView = { load: function () { return load(st.loaded); }, sync: sync, count: function () { return st.count; } };
})();
