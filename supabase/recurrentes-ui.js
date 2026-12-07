/* Recurrentes (F10.1–F10.5): pestañas «Movimientos | Recurrentes» de la sección Movimientos y la pestaña Recurrentes.
   · Crear una recurrencia de ingreso o gasto (nombre, tipo, importe, cuenta activa, categoría del mismo tipo, frecuencia, inicio,
     fin opcional; se crea activa), consultarlas con sus próximas fechas y pausarlas o reanudarlas.
   · Las recurrencias son configuración: no crean movimientos, no cambian saldos y no cuentan en ningún resumen. Las fechas son una previsión.
   · Sin duplicados: la referencia del envío se crea al abrir el formulario y se mantiene en los reintentos.
   · Reutiliza .card, .table, .segmented, .modal, .field, .badge, .cat-chip y los estados de F2.5. */
(function () {
  'use strict';
  var root = document.getElementById('recurrentes-root'), tabsHost = document.getElementById('movimientos-tabs'), movRoot = document.getElementById('movimientos-root'), pendRoot = document.getElementById('pendientes-root');
  var R = window.Recurrences, A = window.Accounts, C = window.Categories, M = window.Movements, UI = window.UI;
  if (!root || !tabsHost || !movRoot || !R || !A || !UI) return;

  var SEC = 'movimientos', NBSP = ' ', LOOK = 3;
  var st = { loaded: false, seq: 0, items: [], accounts: [], cats: [], missing: false, server: false, busy: false, filter: 'todas' }, dlg = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function fmt(n) { var p = Math.abs(n).toFixed(2).split('.'); return p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1] + NBSP + '€'; }
  function money(n, type) {
    var t = (type === 'gasto' ? '−' : '+') + fmt(n), i = t.lastIndexOf(',');
    return '<span class="amount amount--sm amount--' + (type === 'gasto' ? 'negative' : 'positive') + '">' + esc(t.slice(0, i)) + '<span class="amount__decimals">' + esc(t.slice(i)) + '</span></span>';
  }
  function dateText(iso, year) { var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', year ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }); }
  function setError(el, msg) {
    var host = el.closest('.field') || el, id = el.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { el.removeAttribute('aria-invalid'); return; }
    el.setAttribute('aria-invalid', 'true');
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg); host.appendChild(s);
  }
  function accOf(id) { return st.accounts.filter(function (a) { return a.id === id; })[0] || null; }
  function catOf(id) { return st.cats.filter(function (c) { return c.id === id; })[0] || null; }
  function activeCats(type, keep) {
    return st.cats.filter(function (c) { return c.kind === type && (!c.is_archived || c.id === keep) && !R.isProtected(c); })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'es'); });
  }
  function chip(id) {
    var c = id ? catOf(id) : null;
    if (!c) return '<span class="meta">Sin categoría</span>';
    var s = C && C.styleOf ? C.styleOf(c) : { icon: 'i-categories', color: 'gray' };
    return '<span class="cat-chip cat-' + s.color + '">' + icon(s.icon, 'icon--sm') + '<span>' + esc(c.name) + '</span></span>';
  }

  /* ---------- Pestañas de «Movimientos» ---------- */
  function tab() { var t = App.filters.get(SEC, 'pestana'); return t === 'recurrentes' || (t === 'pendientes' && pendRoot) ? t : 'movimientos'; }
  function renderTabs() {
    var t = tab(), n = window.PendingView ? window.PendingView.count() : 0;
    tabsHost.innerHTML = '<div class="mv-bar"><div class="segmented" role="group" aria-label="Apartado de Movimientos">' +
      '<button type="button" data-rc-tab="movimientos" aria-pressed="' + (t === 'movimientos') + '">Movimientos</button>' +
      (pendRoot ? '<button type="button" data-rc-tab="pendientes" aria-pressed="' + (t === 'pendientes') + '">Pendientes' + (n ? ' <span class="nav__count rc-tab-count" aria-label="' + n + ' por confirmar">' + n + '</span>' : '') + '</button>' : '') +
      '<button type="button" data-rc-tab="recurrentes" aria-pressed="' + (t === 'recurrentes') + '">' + icon('i-repeat', 'icon--xs') + ' Recurrentes</button></div>' +
      (t === 'recurrentes' ? '<span class="mv-bar" style="margin-left:auto"><button type="button" class="btn btn--primary btn--sm" data-rc-new>' + icon('i-plus') + '<span class="btn__label">Nueva recurrencia</span></button></span>' : '') + '</div>';
    movRoot.hidden = t !== 'movimientos'; root.hidden = t !== 'recurrentes'; if (pendRoot) pendRoot.hidden = t !== 'pendientes';
  }

  /* ---------- Listado ---------- */
  var BADGE = { activo: ['badge--positive', 'Activa'], pausado: ['badge--warning', 'Pausada'], finalizado: ['', 'Finalizada'], programado: ['badge--accent', 'Programada'] };
  /* Próximas fechas: la primera la calcula Supabase (F10.2, con el «hoy» de España); las siguientes, la misma regla aquí.
     Si no coinciden (no debería), manda la de Supabase y se avisa en la consola. */
  function nextDates(r, today) {
    var local = R.upcoming(r, today, LOOK);
    if (!st.server || !('next_date' in r)) return local;
    if (!r.next_date) return [];
    if (local[0] !== r.next_date) { try { console.warn('[Recurrencias] Próxima fecha distinta en navegador y Supabase; se usa la de Supabase', r.id, local[0], r.next_date); } catch (x) {} }
    var after = R.upcoming(r, r.next_date, LOOK).filter(function (d) { return d > r.next_date; });
    return [r.next_date].concat(after).slice(0, LOOK);
  }
  function render() {
    if (st.missing) { root.innerHTML = '<div class="fi-hist"><p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>Falta ejecutar el SQL «F10.1-recurrencias» en Supabase para crear recurrencias.</span></p></div>'; return; }
    var today = (st.server && st.items[0] && st.items[0].today) || A.today(), rows = st.items.filter(function (r) { return st.filter === 'todas' || r.type === st.filter; });
    rows = rows.map(function (r) { return { r: r, s: R.state(r, today), next: nextDates(r, today) }; }).sort(function (a, b) {
      var oa = a.s === 'activo' || a.s === 'programado' ? 0 : 1, ob = b.s === 'activo' || b.s === 'programado' ? 0 : 1;
      if (oa !== ob) return oa - ob;
      var na = a.next[0] || '9999', nb = b.next[0] || '9999'; return na < nb ? -1 : na > nb ? 1 : String(a.r.name).localeCompare(String(b.r.name), 'es');
    });
    var count = function (t) { return st.items.filter(function (r) { return t === 'todas' || r.type === t; }).length; };
    var seg = '<div class="segmented" role="group" aria-label="Recurrencias que se muestran">' + [['todas', 'Todas'], ['gasto', 'Gastos'], ['ingreso', 'Ingresos']].map(function (v) {
      return '<button type="button" data-rc-filter="' + v[0] + '" aria-pressed="' + (st.filter === v[0]) + '">' + v[1] + ' (' + count(v[0]) + ')</button>'; }).join('') + '</div>';
    var body = rows.map(function (x) {
      var r = x.r, a = accOf(r.account_id), b = BADGE[x.s], f = R.freq(r.frequency);
      var next = x.s === 'finalizado' ? '<span class="meta">Sin más fechas</span>' : r.status === 'pausado' ? '<span class="meta">En pausa</span>' : x.next.length ? '<span>' + esc(dateText(x.next[0], true)) + '</span>' + (x.next.length > 1 ? '<br><span class="meta">luego ' + esc(x.next.slice(1).map(function (d) { return dateText(d, d.slice(0, 4) !== x.next[0].slice(0, 4)); }).join(', ')) + '</span>' : '') : '<span class="meta">Sin más fechas</span>';
      return '<tr data-rc-row="' + esc(r.id) + '"><td><span class="rc-name">' + esc(r.name) + '</span><br>' + chip(r.category_id) + '</td>' +
        '<td class="num">' + money(r.amount, r.type) + (r.amount_variable ? '<br><span class="meta">importe variable (estimado)</span>' : '') + '</td><td class="hide-sm">' + esc(a ? a.name + (a.isArchived ? ' (archivada)' : '') : 'Cuenta no disponible') + '</td>' +
        '<td>' + esc(f ? f.label : r.frequency) + '<br><span class="meta">' + esc('desde ' + dateText(r.start_date, true) + (r.end_date ? (x.s === 'finalizado' ? ' · finalizada el ' : ' hasta ') + dateText(r.end_date, true) : ', sin fin')) + '</span></td>' +
        '<td>' + next + '</td><td><span class="badge ' + b[0] + '">' + b[1] + '</span></td>' +
        '<td class="tx-col-act"><div class="oc-actions"><button type="button" class="btn btn--icon btn--ghost btn--sm" data-rc-edit="' + esc(r.id) + '" aria-label="' + esc('Editar ' + r.name) + '" title="Editar">' + icon('i-edit') + '</button>' +
        (window.Occurrences ? '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-rc-hist="' + esc(r.id) + '" aria-label="' + esc('Histórico de ' + r.name) + '" title="Histórico">' + icon('i-history') + '</button>' : '') +
        (x.s === 'finalizado' ? '' : '<button type="button" class="btn btn--ghost btn--sm" data-rc-status="' + esc(r.id) + '" data-to="' + (r.status === 'pausado' ? 'activo' : 'pausado') + '" aria-label="' + esc((r.status === 'pausado' ? 'Reactivar ' : 'Pausar ') + r.name) + '">' + (r.status === 'pausado' ? 'Reactivar' : 'Pausar') + '</button>' +
          '<button type="button" class="btn btn--ghost btn--sm" data-rc-finish="' + esc(r.id) + '" aria-label="' + esc('Finalizar ' + r.name) + '">Finalizar</button>') + '</div></td></tr>';
    }).join('');
    root.innerHTML = '<div class="fi-hist"><section class="fi-hist" aria-labelledby="rc-h"><div class="chart__head"><h3 id="rc-h">' + icon('i-repeat') + ' Ingresos y gastos recurrentes</h3>' + seg + '</div>' +
      '<p class="meta" style="margin:0">Son una previsión: no crean movimientos, no cambian los saldos y no cuentan como ingresos o gastos hasta que se registre y confirme el movimiento correspondiente.</p>' +
      (rows.length ? '<div class="table-wrap"><table class="table ih-table rc-table"><caption class="visually-hidden">Recurrencias</caption><thead><tr><th scope="col">Nombre</th><th scope="col" class="num">Importe</th><th scope="col" class="hide-sm">Cuenta</th>' +
        '<th scope="col">Frecuencia</th><th scope="col">Próxima fecha</th><th scope="col">Estado</th><th scope="col" class="tx-col-act"><span class="visually-hidden">Acciones</span></th></tr></thead><tbody>' + body + '</tbody></table></div>'
        : '<p class="meta">' + (st.items.length ? 'No hay recurrencias de este tipo.' : 'Todavía no tienes recurrencias. Crea una para tu nómina, el alquiler o tus suscripciones con «Nueva recurrencia».') + '</p>') + '</section></div>';
  }

  /* ---------- Crear ---------- */
  function build() {
    dlg = document.createElement('dialog'); dlg.className = 'modal'; dlg.id = 'rc-dlg'; dlg.setAttribute('aria-labelledby', 'rc-dlg-t');
    var freqs = R.FREQ.map(function (f) { return '<option value="' + f.id + '">' + esc(f.label) + '</option>'; }).join('');
    dlg.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="rc-dlg-t">Nueva recurrencia</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><div class="field" id="rc-type-f"><span class="label">Tipo de movimiento</span><div class="segmented" role="group" aria-label="Tipo de movimiento"><button type="button" data-rc-type="gasto">' + icon('i-expense', 'icon--xs') + ' Gasto</button><button type="button" data-rc-type="ingreso">' + icon('i-income', 'icon--xs') + ' Ingreso</button></div></div>' +
      '<div class="field" id="rc-sug-f"><span class="label">Sugerencias</span><div class="rc-sugs" id="rc-sugs" role="group" aria-label="Sugerencias de nombre y categoría"></div><span class="field__hint" id="rc-sug-h">Rellenan el nombre y, si ya la tienes, la categoría. El importe, la cuenta y las fechas los pones tú.</span></div>' +
      '<div class="field field--required"><label class="label" for="rc-name">Nombre</label><input class="input" id="rc-name" maxlength="' + R.NAME_MAX + '" autocomplete="off" placeholder="Escribe un nombre o elige una sugerencia"></div>' +
      '<div class="grid grid--2"><div class="field field--required"><label class="label" for="rc-amount" id="rc-amount-l">Importe (€)</label><input class="input" id="rc-amount" inputmode="decimal" autocomplete="off" placeholder="0,00"></div>' +
      '<div class="field field--required"><label class="label" for="rc-freq">Frecuencia</label><select class="select" id="rc-freq">' + freqs + '</select></div></div>' +
      '<label class="check" id="rc-var-f"><input type="checkbox" id="rc-var"><span>El importe puede variar (luz, agua, trabajos…): es una estimación y lo revisaré antes de confirmar cada pendiente</span></label>' +
      '<div class="field field--required"><label class="label" for="rc-acc">Cuenta</label><select class="select" id="rc-acc"></select></div>' +
      '<div class="field"><label class="label" for="rc-cat">Categoría</label><select class="select" id="rc-cat"></select><span class="field__hint" id="rc-cat-h"></span></div>' +
      '<div class="grid grid--2"><div class="field field--required"><label class="label" for="rc-start">Fecha de inicio</label><input class="input" type="date" id="rc-start"></div>' +
      '<div class="field"><label class="label" for="rc-end">Fecha de fin (opcional)</label><input class="input" type="date" id="rc-end"><span class="field__hint">Vacía: sin fecha límite.</span></div></div>' +
      '<div class="field" id="rc-status-new"><span class="label">Estado</span><span><span class="badge badge--positive">Activa</span> <span class="meta">Se crea activa; después puedes pausarla.</span></span></div>' +
      '<div class="field rc-pend" id="rc-pend-f" hidden><span class="label">Pendientes de esta recurrencia</span><span class="meta" id="rc-pend-h"></span>' +
        '<label class="check" id="rc-pend-ed-f" hidden><input type="checkbox" id="rc-pend-ed"><span id="rc-pend-ed-l"></span></label></div>' +
      '<div class="field" id="rc-status-f" hidden><label class="label" for="rc-status">Estado</label><select class="select" id="rc-status"><option value="activo">Activa</option><option value="pausado">Pausada</option></select></div>' +
      '<p class="meta rc-preview" id="rc-preview" style="margin:0" aria-live="polite"></p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="rc-save">Crear recurrencia</button></div></form>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg || e.target.closest('[data-close]')) { if (!st.busy) dlg.close(); return; }
      var sg = e.target.closest('[data-rc-sug]'); if (sg && !st.busy) { applySuggestion(sg.dataset.rcSug); return; }
      var t = e.target.closest('[data-rc-type]'); if (t && !st.busy) { dlg.dataset.type = t.dataset.rcType; setError($('rc-cat'), ''); syncType(); preview(); }
    });
    dlg.addEventListener('input', function (e) { if (e.target.id) setError(e.target, ''); preview(); });
    dlg.addEventListener('change', function (e) {
      if (e.target.id === 'rc-cat') { dlg.dataset.catTouched = '1'; $('rc-sug-h').textContent = SUG_HINT; }
      if (e.target.id === 'rc-var') syncVar();
      if (e.target.id) setError(e.target, ''); preview();
    });
    dlg.addEventListener('cancel', function (e) { if (st.busy) e.preventDefault(); });
    dlg.querySelector('form').addEventListener('submit', submit);
  }
  function editing() { return dlg && dlg.dataset.edit ? st.items.filter(function (x) { return x.id === dlg.dataset.edit; })[0] || null : null; }
  function syncType() {
    var t = dlg.dataset.type, cur = $('rc-cat').value, ed = editing();
    Array.prototype.forEach.call(dlg.querySelectorAll('[data-rc-type]'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.rcType === t)); });
    var opts = activeCats(t, ed && ed.category_id);
    $('rc-cat').innerHTML = '<option value="">Sin categoría</option>' + opts.map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === cur ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('');
    $('rc-cat-h').textContent = t === 'gasto' ? 'Solo categorías de gastos.' : 'Solo categorías de ingresos (los intereses tienen su propio registro).';
    $('rc-sugs').innerHTML = (R.SUGGESTIONS[t] || []).map(function (x) { return '<button type="button" class="btn btn--secondary btn--sm" data-rc-sug="' + esc(x.name) + '">' + esc(x.name) + '</button>'; }).join('');
    $('rc-sug-f').hidden = !!ed;
  }
  /* Sugerencia: pone el nombre (si está vacío o era otra sugerencia) y una categoría tuya que encaje (si no has elegido otra).
     Nunca pone importes, fechas ni cuentas, ni crea categorías. */
  var SUG_HINT = 'Rellenan el nombre y, si ya la tienes, la categoría. El importe, la cuenta y las fechas los pones tú.';
  function applySuggestion(name) {
    var t = dlg.dataset.type, sug = R.suggestion(t, name); if (!sug) return;
    var cur = $('rc-name').value.trim(), isSug = !cur || (R.SUGGESTIONS[t] || []).concat(R.SUGGESTIONS[t === 'gasto' ? 'ingreso' : 'gasto'] || []).some(function (x) { return x.name === cur; });
    if (isSug) $('rc-name').value = sug.name;
    var c = R.suggestCategory(sug, t, st.cats);
    if (dlg.dataset.catTouched !== '1') {
      if (c) { $('rc-cat').value = c.id; $('rc-sug-h').textContent = 'Categoría «' + c.name + '» elegida porque ya la tienes. Puedes cambiarla.'; }
      else { $('rc-cat').value = ''; $('rc-sug-h').textContent = 'No tienes una categoría para «' + sug.name + '»: elige otra o créala en Categorías (no se crea sola).'; }
    }
    Array.prototype.forEach.call(dlg.querySelectorAll('[data-rc-sug]'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.rcSug === sug.name)); });
    setError($('rc-name'), ''); setError($('rc-cat'), ''); preview();
    $('rc-amount').focus();
  }
  function syncVar() {
    var on = $('rc-var').checked;
    $('rc-amount-l').textContent = on ? 'Importe estimado (€)' : 'Importe (€)';
  }
  function preview() {
    var v = R.validate(read(), st.accounts, st.cats, A.parseAmount, A.parseDate, editing()), p = $('rc-preview');
    if (!v.values.start_date || !v.values.frequency) { p.textContent = ''; return; }
    var from = v.values.start_date > A.today() ? v.values.start_date : A.today(), next = R.upcoming({ frequency: v.values.frequency, start_date: v.values.start_date, end_date: v.values.end_date || null }, from, 4);
    p.innerHTML = next.length ? 'Próxima fecha prevista: <strong>' + esc(dateText(next[0], true)) + '</strong>' + (next.length > 1 ? ' · después ' + esc(next.slice(1).map(function (d) { return dateText(d, true); }).join(' · ')) : '') + '.'
      : 'Con esas fechas ya no quedan repeticiones a partir de hoy.';
  }
  function read() {
    return { name: $('rc-name').value, type: dlg.dataset.type, amount: $('rc-amount').value, accountId: $('rc-acc').value, categoryId: $('rc-cat').value,
      frequency: $('rc-freq').value, start: $('rc-start').value, end: $('rc-end').value, status: $('rc-status').value, variable: $('rc-var').checked };
  }
  function open(id) {
    if (st.busy || st.missing) { if (st.missing) UI.toast.error(R.MSG.migracion); return; }
    if (!dlg) build();
    var ed = id ? st.items.filter(function (x) { return x.id === id; })[0] : null; if (id && !ed) return;
    var acts = st.accounts.filter(function (a) { return !a.isArchived || (ed && a.id === ed.account_id); });
    $('rc-acc').innerHTML = (acts.length === 1 ? '' : '<option value="">Elige una cuenta</option>') + acts.map(function (a) { return '<option value="' + esc(a.id) + '">' + esc(a.name) + (a.bank && a.bank !== a.name ? ' · ' + esc(a.bank) : '') + '</option>'; }).join('');
    dlg.dataset.edit = ed ? ed.id : ''; dlg.dataset.type = ed ? ed.type : 'gasto'; dlg.dataset.ref = R.uuid();   // una referencia por formulario abierto: los reintentos no duplican
    $('rc-dlg-t').textContent = ed ? 'Editar recurrencia · ' + ed.name : 'Nueva recurrencia';
    $('rc-name').value = ed ? ed.name : ''; $('rc-amount').value = ed ? A.toInput(ed.amount) : ''; $('rc-freq').value = ed ? ed.frequency : 'mensual';
    $('rc-cat').innerHTML = ed && ed.category_id ? '<option value="' + esc(ed.category_id) + '"></option>' : ''; $('rc-cat').value = ed && ed.category_id ? ed.category_id : '';
    $('rc-start').value = ed ? ed.start_date : A.today(); $('rc-end').value = ed && ed.end_date ? ed.end_date : '';
    if (ed) $('rc-acc').value = ed.account_id;
    dlg.dataset.catTouched = ed ? '1' : ''; $('rc-sug-h').textContent = SUG_HINT;
    $('rc-var').checked = !!(ed && ed.amount_variable); $('rc-var-f').hidden = !R.hasVariable(); syncVar();
    $('rc-pend-f').hidden = true; $('rc-pend-ed').checked = false;
    if (ed && window.Occurrences) window.Occurrences.list('pendiente', 200, ed.id).then(function (r) {
      if (!r.ok || dlg.dataset.edit !== ed.id) return;
      var n = r.data.length, man = r.data.filter(function (o) { return o.edited; }).length;
      $('rc-pend-f').hidden = false;
      $('rc-pend-h').textContent = n ? 'Tiene ' + n + (n === 1 ? ' pendiente' : ' pendientes') + '. Los cambios se aplican a lo que se genere desde ahora' + (n - man ? ' y a los pendientes que no has tocado' : '') + '. Los movimientos ya confirmados no cambian nunca.'
        : 'Los cambios se aplican a lo que se genere desde ahora. Los movimientos ya confirmados no cambian nunca.';
      $('rc-pend-ed-f').hidden = !man; $('rc-pend-ed-l').textContent = 'Aplicar también ' + (man === 1 ? 'al pendiente que editaste' : 'a los ' + man + ' pendientes que editaste') + ' a mano';
    });
    $('rc-status').value = ed ? ed.status : 'activo'; $('rc-status-f').hidden = !ed; $('rc-status-new').hidden = !!ed;
    $('rc-save').textContent = ed ? 'Guardar cambios' : 'Crear recurrencia';
    ['rc-name', 'rc-amount', 'rc-acc', 'rc-cat', 'rc-freq', 'rc-start', 'rc-end', 'rc-type-f', 'rc-status'].forEach(function (x) { setError($(x), ''); });
    syncType(); preview();
    if (!acts.length) setError($('rc-acc'), 'No tienes cuentas activas. Crea o restaura una en Cuentas.');
    if (ed) $('rc-cat').value = ed.category_id || '';
    dlg.showModal(); $('rc-name').focus();
  }
  function submit(e) {
    e.preventDefault();
    if (st.busy) return;
    var ed = editing(), v = R.validate(read(), st.accounts, st.cats, A.parseAmount, A.parseDate, ed);
    var map = { name: 'rc-name', type: 'rc-type-f', amount: 'rc-amount', account: 'rc-acc', category: 'rc-cat', frequency: 'rc-freq', start: 'rc-start', end: 'rc-end', status: 'rc-status' }, first = null;
    Object.keys(map).forEach(function (k) { setError($(map[k]), v.errors[k] || ''); if (v.errors[k] && !first) first = $(map[k]); });
    if (!v.ok) { first.focus(); return; }
    var btn = $('rc-save'), label = btn.textContent; st.busy = true; btn.disabled = true; btn.textContent = 'Guardando…';
    (ed ? R.update(ed.id, v.values) : R.create(v.values, dlg.dataset.ref)).then(function (r) {
      st.busy = false; btn.disabled = false; btn.textContent = label;
      if (!r.ok) { UI.toast.error(r.message); return; }   // se mantiene la referencia: volver a pulsar no duplica
      if (ed && $('rc-pend-ed').checked && !$('rc-pend-ed-f').hidden) {
        R.refreshPending(ed.id, true).then(function (x) { if (!x.ok) UI.toast.error(x.message); document.dispatchEvent(new CustomEvent('recurrenceschange')); });
      }
      dlg.close();
      var f = R.freq(r.row.frequency);
      UI.toast('success', (ed ? 'Recurrencia actualizada: ' : r.duplicate ? 'Ya estaba guardada: ' : 'Recurrencia creada: ') + r.row.name + ', ' + fmt(r.row.amount) + ' ' + (f ? f.label.toLowerCase() : '') + '. No se ha creado ningún movimiento.');
      load(true); document.dispatchEvent(new CustomEvent('recurrenceschange'));
    });
  }

  /* ---------- Pausar / reanudar ---------- */
  function setStatus(id, to, btn) {
    if (st.busy) return;
    st.busy = true; if (btn) btn.disabled = true;
    R.setStatus(id, to).then(function (r) {
      st.busy = false; if (btn) btn.disabled = false;
      if (!r.ok) { UI.toast.error(r.message); return; }
      var nx = to === 'activo' ? R.upcoming(r.row, (st.server && st.items[0] && st.items[0].today) || A.today(), 1)[0] : null;
      UI.toast('success', to === 'pausado' ? 'Recurrencia pausada: ' + r.row.name + '. No se generará nada mientras esté pausada; su configuración y su histórico se conservan.'
        : 'Recurrencia reactivada: ' + r.row.name + '. ' + (nx ? 'Próxima fecha: ' + dateText(nx, true) + '. ' : '') + 'Las fechas del tiempo en pausa no se generan.');
      if (to === 'activo') { load(true); document.dispatchEvent(new CustomEvent('recurrenceschange')); return; }
      st.items = st.items.map(function (x) { return x.id === r.row.id ? r.row : x; }); render(); document.dispatchEvent(new CustomEvent('recurrenceschange'));
      var b = root.querySelector('[data-rc-status="' + id + '"]'); if (b) b.focus();
    });
  }

  /* ---------- Finalizar ---------- */
  var fdlg = null;
  function openFinish(id) {
    var r = st.items.filter(function (x) { return x.id === id; })[0]; if (!r || st.busy) return;
    if (!fdlg) {
      fdlg = document.createElement('dialog'); fdlg.className = 'modal'; fdlg.id = 'rc-fin'; fdlg.setAttribute('aria-labelledby', 'rc-fin-t');
      fdlg.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="rc-fin-t"></h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
        '<div class="modal__body"><div class="field field--required"><label class="label" for="rc-fin-d">Fecha de finalización</label><input class="input" type="date" id="rc-fin-d"><span class="field__hint">Último día en que se aplica.</span></div>' +
        '<p class="meta" style="margin:0" id="rc-fin-info"></p></div>' +
        '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="rc-fin-ok">Finalizar</button></div></form>';
      document.body.appendChild(fdlg);
      fdlg.addEventListener('click', function (e) { if (e.target === fdlg || e.target.closest('[data-close]')) { if (!st.busy) fdlg.close(); } });
      fdlg.addEventListener('input', function () { setError($('rc-fin-d'), ''); });
      fdlg.querySelector('form').addEventListener('submit', function (e) {
        e.preventDefault(); if (st.busy) return;
        var rec = st.items.filter(function (x) { return x.id === fdlg.dataset.id; })[0], d = $('rc-fin-d').value;
        if (!rec) { fdlg.close(); return; }
        if (!d) { setError($('rc-fin-d'), 'Elige la fecha de finalización.'); return; }
        if (d < rec.start_date) { setError($('rc-fin-d'), 'No puede ser anterior al inicio (' + dateText(rec.start_date, true) + ').'); return; }
        st.busy = true; $('rc-fin-ok').disabled = true;
        R.finish(rec, d).then(function (x) {
          st.busy = false; $('rc-fin-ok').disabled = false;
          if (!x.ok) { UI.toast.error(x.message); return; }
          fdlg.close(); UI.toast('success', 'Recurrencia finalizada: ' + rec.name + ', el ' + dateText(d, true) + '. Lo confirmado se conserva; no se generará nada después.');
          load(true); document.dispatchEvent(new CustomEvent('recurrenceschange'));
        });
      });
    }
    var t = (st.server && st.items[0] && st.items[0].today) || A.today();
    fdlg.dataset.id = r.id; $('rc-fin-t').textContent = 'Finalizar · ' + r.name;
    $('rc-fin-d').value = t < r.start_date ? r.start_date : t; $('rc-fin-d').min = r.start_date; setError($('rc-fin-d'), '');
    $('rc-fin-info').textContent = 'No se generarán movimientos después de esa fecha. Los confirmados, omitidos y el histórico se conservan; los pendientes posteriores se cancelan. Si cambias de idea, edítala y quita la fecha de fin.';
    fdlg.showModal(); $('rc-fin-d').focus();
  }

  /* ---------- Histórico de una recurrencia ---------- */
  var hdlg = null, hst = { id: null, filter: 'todos', rows: [], movs: {} };
  var HSTATE = [['todos', 'Todos'], ['pendiente', 'Pendientes'], ['confirmado', 'Confirmados'], ['omitido', 'Omitidos'], ['cancelado', 'Cancelados']];
  var HBADGE = { pendiente: 'badge--warning', confirmado: 'badge--positive', omitido: '', cancelado: 'badge--negative' };
  function openHistory(id) {
    var r = st.items.filter(function (x) { return x.id === id; })[0]; if (!r || !window.Occurrences) return;
    if (!hdlg) {
      hdlg = document.createElement('dialog'); hdlg.className = 'modal'; hdlg.id = 'rc-hist'; hdlg.setAttribute('aria-labelledby', 'rc-hist-t');
      document.body.appendChild(hdlg);
      hdlg.addEventListener('click', function (e) {
        if (e.target === hdlg || e.target.closest('[data-close]')) { hdlg.close(); return; }
        var f = e.target.closest('[data-rh-filter]'); if (f) { hst.filter = f.dataset.rhFilter; paintHistory(); var b = hdlg.querySelector('[data-rh-filter="' + hst.filter + '"]'); if (b) b.focus(); return; }
        var g = e.target.closest('[data-rh-goto]'); if (g) {   // ir al movimiento real en Movimientos (su mes)
          var p = g.dataset.rhGoto.split('-'); hdlg.close(); App.filters.set(SEC, 'pestana', null); renderTabs(); App.setPeriod(+p[0], +p[1] - 1);
        }
      });
    }
    hst.id = id; hst.filter = 'todos'; hst.rows = []; hst.movs = {};
    hdlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="rc-hist-t">Histórico · ' + esc(r.name) + '</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body" id="rc-hist-b"><div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando histórico…</div></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cerrar</button></div>';
    hdlg.showModal();
    var movs = M && M.load ? M.load(null, null, { all: true }).then(function (x) { return x.ok ? x.items || [] : []; }, function () { return []; }) : Promise.resolve([]);
    Promise.all([window.Occurrences.list(null, 500, id), movs]).then(function (x) {
      if (hst.id !== id) return;
      if (!x[0].ok) { $('rc-hist-b').innerHTML = '<p class="notice notice--error" role="alert" style="margin:0">' + icon('i-error') + '<span>' + esc(x[0].message) + '</span></p>'; return; }
      hst.rows = x[0].data.sort(function (a, b) { return a.due_date < b.due_date ? 1 : a.due_date > b.due_date ? -1 : 0; });
      (x[1] || []).forEach(function (m) { if (m && m.id) hst.movs[m.id] = m; });
      paintHistory();
    });
  }
  function paintHistory() {
    var b = $('rc-hist-b'); if (!b) return;
    var count = function (k) { return hst.rows.filter(function (o) { return k === 'todos' || o.status === k; }).length; };
    var seg = '<div class="segmented rc-hist-seg" role="group" aria-label="Estados que se muestran">' + HSTATE.map(function (h) { return '<button type="button" data-rh-filter="' + h[0] + '" aria-pressed="' + (hst.filter === h[0]) + '">' + h[1] + ' (' + count(h[0]) + ')</button>'; }).join('') + '</div>';
    var rows = hst.rows.filter(function (o) { return hst.filter === 'todos' || o.status === hst.filter; }).map(function (o) {
      var mv = o.movement_id ? hst.movs[o.movement_id] : null, st8 = window.Occurrences.STATUS[o.status];
      var rel = o.status === 'confirmado'
        ? (mv ? '<span>' + esc(dateText(mv.date, true)) + ' · ' + money(mv.amount, mv.type) + '</span><br><span class="meta">' + esc(accName(mv.accountId || o.account_id)) + '</span><br><button type="button" class="btn btn--ghost btn--sm" data-rh-goto="' + esc(mv.date) + '">Ver en Movimientos</button>'
          : '<span class="meta">Registrado el ' + esc(dateText(o.occurred_on, true)) + '</span>')
        : o.status === 'cancelado' ? '<span class="meta">' + esc(o.cancel_reason || 'Cancelado') + '</span>' : o.status === 'omitido' ? '<span class="meta">Omitido el ' + esc(dateText(String(o.skipped_at).slice(0, 10), true)) + '</span>' : '<span class="meta">Por confirmar</span>';
      return '<tr><td>' + esc(dateText(o.due_date, true)) + '</td><td class="num">' + money(o.amount, o.type) + '</td><td><span class="badge ' + HBADGE[o.status] + '">' + st8 + '</span></td>' +
        '<td>' + (o.confirmed_at ? esc(dateText(String(o.confirmed_at).slice(0, 10), true)) : '<span class="meta">—</span>') + '</td><td>' + rel + '</td></tr>';
    }).join('');
    b.innerHTML = seg + (rows ? '<div class="table-wrap"><table class="table ih-table rc-table"><caption class="visually-hidden">Histórico de la recurrencia</caption><thead><tr><th scope="col">Fecha prevista</th><th scope="col" class="num">Importe</th><th scope="col">Estado</th><th scope="col">Confirmado el</th><th scope="col">Movimiento real</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<p class="meta" style="margin:0">' + (hst.rows.length ? 'No hay registros con ese estado.' : 'Todavía no se ha generado ningún movimiento de esta recurrencia.') + '</p>') +
      '<p class="meta" style="margin:0">El histórico guarda el importe de cada fecha tal como se confirmó, omitió o canceló: editar la recurrencia no lo cambia.</p>';
  }
  function accName(id) { var a = accOf(id); return a ? a.name : 'Cuenta no disponible'; }

  /* ---------- Carga (solo lectura) ---------- */
  function load(soft) {
    var my = ++st.seq;
    if (!soft || !st.loaded) root.innerHTML = '<div class="card"><div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando recurrencias…</div></div>';
    var cats = M && M.load ? M.load(null, null, { all: true }).then(function (r) { return r.ok ? r.categories || [] : []; }) : Promise.resolve([]);
    return Promise.all([R.list(), A.list(), cats]).then(function (r) {
      if (my !== st.seq) return;
      var bad = !r[0].ok ? r[0] : !r[1].ok ? r[1] : null;
      if (bad) {
        if (soft && st.loaded) { UI.toast.error(bad.message); return; }
        root.innerHTML = '<div class="card"><p class="notice notice--error" role="alert" style="margin:0">' + icon('i-error') + '<span>' + esc(bad.message || 'No se han podido cargar las recurrencias.') + '</span></p><button type="button" class="btn btn--secondary btn--sm" data-rc-retry>Reintentar</button></div>';
        return;
      }
      st.items = r[0].data; st.missing = !!r[0].missing; st.server = !!r[0].server; st.accounts = r[1].data || []; st.cats = r[2]; st.loaded = true;
      render();
    }).catch(function (e) {
      if (my !== st.seq) return;
      root.innerHTML = '<div class="card"><p class="notice notice--error" role="alert" style="margin:0">' + icon('i-error') + '<span>No se han podido cargar las recurrencias (' + esc(String((e && e.message) || e)) + ').</span></p><button type="button" class="btn btn--secondary btn--sm" data-rc-retry>Reintentar</button></div>';
    });
  }

  function onClick(e) {
    var t = e.target.closest('[data-rc-tab],[data-rc-new],[data-rc-edit],[data-rc-hist],[data-rc-finish],[data-rc-filter],[data-rc-status],[data-rc-retry]'); if (!t) return;
    if (t.hasAttribute('data-rc-tab')) {
      App.filters.set(SEC, 'pestana', t.dataset.rcTab === 'movimientos' ? null : t.dataset.rcTab); renderTabs();
      if (tab() === 'recurrentes') load(st.loaded); else if (tab() === 'pendientes' && window.PendingView) window.PendingView.load();
      var b = tabsHost.querySelector('[data-rc-tab="' + t.dataset.rcTab + '"]'); if (b) b.focus();
    } else if (t.hasAttribute('data-rc-new')) open(null);
    else if (t.hasAttribute('data-rc-edit')) open(t.dataset.rcEdit);
    else if (t.hasAttribute('data-rc-filter')) { st.filter = t.dataset.rcFilter; render(); var f = root.querySelector('[data-rc-filter="' + st.filter + '"]'); if (f) f.focus(); }
    else if (t.hasAttribute('data-rc-status')) setStatus(t.dataset.rcStatus, t.dataset.to, t);
    else if (t.hasAttribute('data-rc-hist')) openHistory(t.dataset.rcHist);
    else if (t.hasAttribute('data-rc-finish')) openFinish(t.dataset.rcFinish);
    else load();
  }
  tabsHost.addEventListener('click', onClick);
  root.addEventListener('click', onClick);
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) { renderTabs(); if (tab() === 'recurrentes') load(st.loaded); else if (tab() === 'pendientes' && window.PendingView) window.PendingView.load(); } });
  document.addEventListener('pendingcountchange', function () { if (App.section() === SEC) { var f = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.rcTab : null; renderTabs(); if (f) { var b = tabsHost.querySelector('[data-rc-tab="' + f + '"]'); if (b) b.focus(); } } });
  ['accountschange', 'categorieschange'].forEach(function (ev) { document.addEventListener(ev, function () { if (App.section() === SEC && tab() === 'recurrentes') load(true); }); });
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && window.App && App.section() === SEC) { renderTabs(); if (tab() === 'recurrentes') load(); else if (tab() === 'pendientes' && window.PendingView) window.PendingView.load(); } });
})();
