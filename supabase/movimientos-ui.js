/* Apartado «Movimientos» (F5.1): lista los movimientos del mes elegido identificando su tipo (Ingreso, Gasto, Transferencia)
   y permite registrar un ingreso o un gasto desde «Nuevo movimiento» y modificarlo con el lápiz de cada fila (mismo formulario, F5.5b). Las transferencias tienen su propio formulario (transfers-ui.js, «Nueva transferencia»).
   · Ingreso en verde, Gasto en rojo, Transferencia en el acento neutro y sin signo: no es ingreso ni gasto.
   · Intereses bancarios: son un Ingreso; se distinguen por su categoría (insignia dorada), no por un tipo propio.
   · Reutiliza los componentes de F1 (.table--tx, .segmented, .badge, .modal…) y los estados de F2.5. Los datos van por window.Movements.
   Filtros (F5.6): periodo (mes, año, fechas o todo), tipo, cuenta, categoría, importe y texto, combinables. Se guardan en App.filters (se conservan al cambiar de sección y al recargar);
   los que Supabase resuelve (fechas, tipo, cuenta, categoría, importe) van en la consulta y el texto se busca en lo ya cargado. «Limpiar filtros» vuelve al mes elegido arriba, sin más filtros.
   Avisa con el evento «movementschange» al guardar: la ficha de cuenta y la vista general de Cuentas ya lo escuchan. */
(function () {
  'use strict';
  var root = document.getElementById('movimientos-root');
  var M = window.Movements, UI = window.UI, btnNew = document.getElementById('new-tx');
  if (!root || !M || !UI) return;

  var NBSP = '\u00a0', SEC = 'movimientos';
  var SHOW = 50, shown = SHOW;   // fuera del mes (año, fechas, todo) se pintan de 50 en 50
  var data = { items: [], accounts: [], categories: [] }, loaded = false, busy = false, seq = 0, form = { type: 'gasto', editId: null, editRow: null };

  /* ---------- Utilidades de marcado ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n, sign) { var neg = n < 0 && Math.abs(n) >= 0.005, p = Math.abs(n).toFixed(2).split('.'); return (neg ? '−' : sign && n > 0 ? '+' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function dateText(iso) { if (!iso) return 'Sin fecha'; var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function today() { return window.Accounts && Accounts.today ? Accounts.today() : new Date().toISOString().slice(0, 10); }

  // Tipo → icono, insignia, color del importe y clase de la franja lateral (las de la ficha de cuenta, ya definidas en styles.css)
  var META = {
    ingreso:       { ico: 'i-income',   ic: 'icon--income', badge: 'badge badge--positive', tone: 'positive', row: 'fi-row--income' },
    gasto:         { ico: 'i-expense',  ic: 'icon--expense', badge: 'badge badge--negative', tone: 'negative', row: 'fi-row--expense' },
    transferencia: { ico: 'i-transfer', ic: 'icon--accent',  badge: 'badge badge--accent',   tone: 'neutral',  row: 'fi-row--transfer_in' }
  };
  var FILTERS = [['all', 'Todos']].concat(M.ORDER.map(function (t) { return [t, M.TYPES[t].plural]; }));

  var MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  var PERIODS = [['mes', 'Mes'], ['anio', 'Año'], ['rango', 'Fechas'], ['todo', 'Todo']];
  var KEYS = { 'mv-f-from': ['desde', 'from'], 'mv-f-to': ['hasta', 'to'], 'mv-f-min': ['min', 'min'], 'mv-f-max': ['max', 'max'] };   // campo → [clave guardada, clave del error]
  var moreOpen = null, textTimer = null;

  function filter() { var f = App.filters.get(SEC, 'tipo'); return M.TYPES[f] ? f : 'all'; }
  // Periodo: «mes» (el elegido arriba, por defecto), «anio», «rango» (desde / hasta) o «todo» (todo el historial)
  function mode() { var a = App.filters.get(SEC, 'ambito'); return a === 'anio' || a === 'rango' || a === 'todo' ? a : 'mes'; }
  function year() { var y = Number(App.filters.get(SEC, 'anio')); return y >= 1900 && y <= 2200 ? y : App.period().year; }
  function parsed() { return M.parseFilters(App.filters.get(SEC)); }
  function periodRange() {
    var m = mode(), p = App.period();
    if (m === 'mes') return M.monthRange(p.year, p.month);
    if (m === 'anio') return { from: year() + '-01-01', to: year() + '-12-31' };
    if (m === 'rango') { var v = parsed().values; return { from: v.from, to: v.to }; }
    return null;
  }
  function inPeriod(iso) { var r = periodRange(); return !r || ((!r.from || iso >= r.from) && (!r.to || iso <= r.to)); }
  // Filtros que se envían a Supabase: los guardados (solo los válidos) con el periodo ya convertido en fechas
  function queryFilters() { var r = periodRange() || {}; return Object.assign({}, parsed().values, { from: r.from || null, to: r.to || null }); }
  function fetchData() { return M.load(0, 0, { filters: queryFilters() }); }
  // Los guardados sin la cuenta o la categoría que ya no existen o no corresponden al tipo
  function current() { return M.reconcileFilters(parsed().values, data.accounts, data.categories); }
  function nameOf(list, id) { var x = list.filter(function (o) { return o.id === id; })[0]; return x ? x.name : 'Desconocida'; }

  // Filtros activos para mostrarlos como etiquetas. k = qué se quita al pulsar la etiqueta. El mes elegido arriba es el punto de partida, no un filtro.
  function tags(v) {
    var t = [], m = mode();
    if (m === 'anio') t.push({ k: 'periodo', text: 'Año: ' + year() });
    else if (m === 'todo') t.push({ k: 'periodo', text: 'Todo el historial' });
    else if (m === 'rango') t.push({ k: 'periodo', text: v.from || v.to ? 'Fechas: ' + (v.from && v.to ? dateText(v.from) + ' – ' + dateText(v.to) : v.from ? 'desde ' + dateText(v.from) : 'hasta ' + dateText(v.to)) : 'Fechas sin definir' });
    if (v.type) t.push({ k: 'tipo', text: 'Tipo: ' + M.TYPES[v.type].label });
    if (v.accountId) t.push({ k: 'cuenta', text: 'Cuenta: ' + nameOf(data.accounts, v.accountId) });
    if (v.categoryId) t.push({ k: 'categoria', text: 'Categoría: ' + nameOf(data.categories, v.categoryId) });
    if (v.min != null || v.max != null) t.push({ k: 'importe', text: 'Importe: ' + (v.min != null && v.max != null ? fmt(v.min) + ' – ' + fmt(v.max) : v.min != null ? 'desde ' + fmt(v.min) : 'hasta ' + fmt(v.max)) });
    if (v.text) t.push({ k: 'texto', text: 'Texto: «' + v.text + '»' });
    return t;
  }
  function moreCount(v) { return (v.accountId ? 1 : 0) + (v.categoryId ? 1 : 0) + (v.min != null || v.max != null ? 1 : 0); }

  /* ---------- Lista ---------- */
  function rowHtml(x) {
    var m = META[x.type], t = M.TYPES[x.type], ico = x.interest ? 'i-interest' : m.ico, ic = x.interest ? 'icon--income' : m.ic;
    var title = x.description || (x.type === 'transferencia' ? 'Transferencia' : x.category || t.label);
    var cuenta = x.type === 'transferencia'
      ? '<span class="tf-route"><span><span class="visually-hidden">Envía: </span>' + esc(x.fromName || '—') + '</span><span aria-hidden="true">→</span><span><span class="visually-hidden">Recibe: </span>' + esc(x.toName || '—') + '</span></span>'
      : esc(x.accountName);
    var cat = x.interest ? '<span class="badge badge--warning">' + esc(x.category) + '</span>' : x.category ? catChip(x.categoryId, x.category) : '—';
    var tone = x.pending ? 'pending' : m.tone;
    var amount = x.type === 'transferencia' ? fmt(x.amount) : fmt(x.signed, true);
    return '<tr class="fi-row ' + m.row + '"><td class="tx-col-date">' + esc(dateText(x.date)) + '</td>' +
      '<td class="tx-col-desc"><span class="icon-box icon-box--sm tx-ico">' + icon(ico, 'icon--sm ' + ic) + '</span><span>' + esc(title) + '</span></td>' +
      '<td class="tx-col-type"><span class="' + m.badge + '">' + t.label + '</span>' + (x.pending ? ' <span class="badge badge--pending">Pendiente</span>' : '') + (M.isPlanned(x, today()) ? ' <span class="badge badge--secondary">Previsto</span>' : '') + '</td>' +
      '<td class="tx-col-cat">' + cat + '</td>' +
      '<td class="tx-col-acc">' + cuenta + '</td>' +
      '<td class="num amount amount--sm amount--' + tone + '">' + amount + '</td>' +
      '<td class="tx-col-act"><span class="tx-cell-actions">' + (x.type === 'transferencia' ? '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-mv-detail="' + esc(x.key) + '" aria-label="Ver detalles de la transferencia">' + icon('i-info') + '</button>' : '') +
      (x.id ? '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-mv-edit="' + esc(x.key) + '" aria-label="Editar ' + (x.type === 'transferencia' ? 'la transferencia' : x.type === 'gasto' ? 'el gasto' : 'el ingreso') + '">' + icon('i-edit') + '</button>' : '') +
      (x.id ? '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-mv-delete="' + esc(x.key) + '" aria-label="Eliminar ' + (x.type === 'transferencia' ? 'la transferencia' : x.type === 'gasto' ? 'el gasto' : 'el ingreso') + '">' + icon('i-delete') + '</button>' : '') + '</span></td></tr>';
  }
  // Resumen de lo que se ve: las transferencias no son ingresos ni gastos, se muestran aparte y no cuentan en el balance
  function summaryHtml(list, filtered) {
    var t = M.totals(list);
    return '<p class="meta" id="mv-summary">' + (filtered ? 'Con los filtros: ' : '') + 'Ingresos <b class="num">' + fmt(t.income) + '</b> · Gastos <b class="num">' + fmt(t.expense) + '</b> · Balance <b class="num">' + fmt(t.net, true) + '</b>' +
      (t.transfers ? ' · Transferencias entre cuentas <b class="num">' + fmt(t.transferred) + '</b> (no cuentan como ingreso ni gasto)' : '') + '</p>';
  }

  /* ---------- Filtros ---------- */
  function shell() {
    if ($('mv-results')) return;
    root.innerHTML = '<div class="fi-hist"><div id="mv-filters" class="fi-hist"></div><div id="mv-active" class="mv-tags" role="group" aria-label="Filtros activos"></div><div id="mv-results" class="fi-hist"></div></div>';
  }
  // Repintar los campos quita el foco: se devuelve al mismo control
  function keepFocus(fn) {
    var a = document.activeElement, sel = null;
    if (a && root.contains(a)) sel = a.id ? '#' + a.id : a.dataset.mvFilter ? '[data-mv-filter="' + a.dataset.mvFilter + '"]' : a.dataset.mvScope ? '[data-mv-scope="' + a.dataset.mvScope + '"]' : a.hasAttribute('data-mv-more-toggle') ? '[data-mv-more-toggle]' : null;
    fn();
    var n = sel && root.querySelector(sel); if (n) n.focus();
  }
  function opt(value, label, sel) { return '<option value="' + esc(value) + '"' + (sel ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function fld(id, label, control, cls) { return '<div class="field' + (cls ? ' ' + cls : '') + '"><label class="label" for="' + id + '">' + label + '</label>' + control + '</div>'; }
  function yearOptions(sel) {
    var y = new Date().getFullYear(), list = [], i;
    for (i = y + 1; i >= y - 9; i--) list.push(i);
    if (list.indexOf(sel) < 0) { list.push(sel); list.sort(function (a, b) { return b - a; }); }
    return list.map(function (n) { return opt(n, n, n === sel); }).join('');
  }
  function seg(label, items, current, attr) {
    return '<div class="segmented" role="group" aria-label="' + label + '">' + items.map(function (o) {
      return '<button type="button" ' + attr + '="' + o[0] + '" aria-pressed="' + (current === o[0]) + '"' + (o[0] === 'todo' ? ' aria-label="Todo el historial"' : '') + '>' + o[1] + '</button>';
    }).join('') + '</div>';
  }
  function renderFilters() {
    shell();
    var m = mode(), p = App.period(), f = filter(), v = current(), g = App.filters.get(SEC), n = moreCount(v), period = '';
    if (moreOpen === null) moreOpen = n > 0 || window.matchMedia('(min-width: 861px)').matches;
    if (m === 'mes') period = fld('mv-f-month', 'Mes', '<select class="select" id="mv-f-month">' + MONTHS.map(function (name, i) { return opt(i, name, i === p.month); }).join('') + '</select>') + fld('mv-f-year', 'Año', '<select class="select" id="mv-f-year">' + yearOptions(p.year) + '</select>');
    else if (m === 'anio') period = fld('mv-f-year', 'Año', '<select class="select" id="mv-f-year">' + yearOptions(year()) + '</select>');
    else if (m === 'rango') period = fld('mv-f-from', 'Desde', '<input class="input" id="mv-f-from" type="date" value="' + esc(g.desde || '') + '"' + (v.to ? ' max="' + v.to + '"' : '') + '>') +
      fld('mv-f-to', 'Hasta', '<input class="input" id="mv-f-to" type="date" value="' + esc(g.hasta || '') + '"' + (v.from ? ' min="' + v.from + '"' : '') + '>');
    var search = fld('mv-f-text', 'Buscar', '<div class="input-affix input-affix--icon"><span class="input-affix__icon">' + icon('i-search') + '</span><input class="input" id="mv-f-text" type="search" autocomplete="off" placeholder="Descripción, cuenta, importe…" value="' + esc(g.texto || '') + '"></div>', 'mv-search');
    var acc = fld('mv-f-acc', 'Cuenta', '<select class="select" id="mv-f-acc">' + opt('', 'Todas', !v.accountId) + data.accounts.map(function (a) { return opt(a.id, a.name + (a.isArchived ? ' (archivada)' : ''), a.id === v.accountId); }).join('') + '</select>');
    var cats = M.filterCategories(data.categories, f === 'all' ? null : f);
    function grp(label, kind) { var l = cats.filter(function (c) { return c.kind === kind; }); return l.length ? '<optgroup label="' + label + '">' + l.map(function (c) { return opt(c.id, c.name, c.id === v.categoryId); }).join('') + '</optgroup>' : ''; }
    var cat = fld('mv-f-cat', 'Categoría', '<select class="select" id="mv-f-cat"' + (f === 'transferencia' ? ' disabled aria-describedby="mv-f-cat-h"' : '') + '>' + opt('', f === 'transferencia' ? 'No aplica' : 'Todas', !v.categoryId) +
      (f === 'all' ? grp('Ingresos', 'ingreso') + grp('Gastos', 'gasto') : cats.map(function (c) { return opt(c.id, c.name, c.id === v.categoryId); }).join('')) + '</select>' +
      (f === 'transferencia' ? '<span class="field__hint" id="mv-f-cat-h">Las transferencias no tienen categoría.</span>' : ''));
    function money(id, key, label) { return fld(id, label, '<div class="input-affix"><input class="input" id="' + id + '" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' + esc(g[key] || '') + '"><span class="input-affix__suffix">€</span></div>'); }
    $('mv-filters').innerHTML = '<div class="mv-bar">' + seg('Periodo', PERIODS, m, 'data-mv-scope') + seg('Tipo de movimiento', FILTERS, f, 'data-mv-filter') +
      '<button type="button" class="btn btn--secondary btn--sm" data-mv-more-toggle aria-expanded="' + moreOpen + '" aria-controls="mv-more">' + icon('i-filter') + '<span class="btn__label"></span></button></div>' +
      '<div class="fi-filters">' + period + search + '</div>' +
      '<div class="fi-filters" id="mv-more"' + (moreOpen ? '' : ' hidden') + '>' + acc + cat + money('mv-f-min', 'min', 'Importe mínimo') + money('mv-f-max', 'max', 'Importe máximo') + '</div>';
    showErrors();
  }
  function showErrors() { var e = parsed().errors; Object.keys(KEYS).forEach(function (id) { var el = $(id); if (el) setError(el, e[KEYS[id][1]] || ''); }); }
  function renderActive() {
    var v = current(), t = tags(v), n = moreCount(v), b = root.querySelector('[data-mv-more-toggle] .btn__label');
    if (b) b.textContent = 'Más filtros' + (n ? ' (' + n + ')' : '');
    $('mv-active').innerHTML = t.length ? '<span class="meta">Filtros activos:</span>' + t.map(function (x) {
      return '<button type="button" class="chip mv-tag" data-mv-remove="' + x.k + '" aria-label="Quitar filtro: ' + esc(x.text) + '">' + esc(x.text) + icon('i-close', 'icon--xs') + '</button>';
    }).join('') + '<button type="button" class="btn btn--ghost btn--sm" data-mv-clear>Limpiar filtros</button>' : '<span class="meta">Sin filtros activos.</span>';
  }
  function setBusy(b) { var el = $('mv-results'); if (el) { el.classList.toggle('mv-busy', b); el.setAttribute('aria-busy', String(b)); } }

  function renderResults() {
    var v = current(), m = mode(), paged = m !== 'mes', t = tags(v), onlyPeriod = t.every(function (x) { return x.k === 'periodo'; });
    var list = M.search(data.items.filter(function (x) { return M.matches(x, filter()); }), v.text);
    var body;
    if (!data.items.length && onlyPeriod) body = '<div class="empty empty--compact">' + icon('i-movements', 'icon--xl') + '<h3>Sin movimientos</h3><p>' + (m === 'todo' ? 'Aún no has registrado ningún movimiento.' : 'No hay movimientos en este periodo.') + '</p><div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-mv-new>Nuevo movimiento</button><button type="button" class="btn btn--ghost btn--sm" data-tf-new>Nueva transferencia</button></div></div>';
    else if (!list.length) body = '<div class="empty empty--compact">' + icon('i-search', 'icon--xl') + '<h3>Sin resultados</h3><p>Ningún movimiento coincide con los filtros elegidos.</p><div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-mv-clear>Limpiar filtros</button></div></div>';
    else body = '<div class="card card--flush table-wrap"><table class="table table--tx"><thead><tr><th>Fecha</th><th>Descripción</th><th>Tipo</th><th>Categoría</th><th class="tx-col-acc">Cuenta</th><th class="num">Importe</th><th class="tx-col-act"><span class="visually-hidden">Acciones</span></th></tr></thead><tbody>' +
      (paged ? list.slice(0, shown) : list).map(rowHtml).join('') + '</tbody></table></div>' + summaryHtml(list, t.length > 0) +
      '<p class="meta" role="status">' + (paged && list.length > shown ? 'Mostrando ' + shown + ' de ' + list.length + ' movimientos' : list.length + (list.length === 1 ? ' movimiento' : ' movimientos')) + '</p>' +
      (paged && list.length > shown ? '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-mv-more>Mostrar más</button></div>' : '');
    var pl = M.plannedTotal(list, today());
    var planned = pl.count ? '<p class="notice notice--info" role="status">' + icon('i-info') + '<span>' + (m === 'mes' ? 'Gastos previstos este mes: ' : 'Gastos previstos: ') + '<b class="num">' + fmt(pl.total) + '</b> (' + pl.count + (pl.count === 1 ? ' gasto' : ' gastos') + ' con fecha posterior a hoy).</span></p>' : '';
    $('mv-results').innerHTML = planned + body;
  }

  /* ---------- Carga ---------- */
  // Quita de lo guardado la cuenta o la categoría que Supabase ya no reconoce (borradas, o que no corresponden al tipo). Devuelve si cambió algo.
  function dropStale(applied) {
    var changed = false;
    if (App.filters.get(SEC, 'cuenta') && !applied.accountId) { App.filters.set(SEC, 'cuenta', null); changed = true; }
    if (App.filters.get(SEC, 'categoria') && !applied.categoryId) { App.filters.set(SEC, 'categoria', null); changed = true; }
    return changed;
  }
  // soft: se cambió un filtro con la lista ya en pantalla; no se oculta nada, solo se atenúa el listado mientras llega el resultado
  function load(soft) {
    var my = ++seq;
    soft = !!soft && loaded;
    if (soft) setBusy(true); else UI.show(SEC, 'loading', { label: 'Cargando movimientos…' });
    return fetchData().then(function (r) {
      if (my !== seq) return;
      if (!r.ok) {
        if (soft) { setBusy(false); $('mv-results').innerHTML = '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span>' + esc(r.message) + '</span><button type="button" class="btn btn--secondary btn--sm" data-mv-retry>Reintentar</button></div>'; return; }
        UI.show(SEC, 'error', { error: r.network ? 'conexion' : 'carga', text: r.network ? undefined : r.message, onAction: function (a) { if (a === 'retry') load(); } }); return;
      }
      data = r; loaded = true; shown = SHOW;
      var dropped = dropStale(r.filters);
      if (!soft || dropped) keepFocus(renderFilters);
      renderActive(); renderResults(); setBusy(false);
      if (!soft) UI.clear(SEC);
    });
  }

  /* ---------- Formulario «Nuevo movimiento» ---------- */
  function dialog() {
    var d = document.createElement('dialog');
    d.className = 'modal'; d.id = 'mv-new'; d.setAttribute('aria-labelledby', 'mv-new-t');
    d.innerHTML = '<form id="mv-new-form" novalidate style="display:contents">' +
      '<div class="modal__head"><h3 class="modal__title" id="mv-new-t">Nuevo movimiento</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><div class="segmented segmented--block" role="group" aria-label="Tipo de movimiento" id="mv-type">' +
      M.FORM_TYPES.map(function (t) { return '<button type="button" data-mv-type="' + t + '" aria-pressed="false">' + M.TYPES[t].label + '</button>'; }).join('') + '</div>' +
      '<p class="field__hint" id="mv-hint"></p>' +
      '<div class="field field--required"><label class="label" for="mv-amount">Importe</label><div class="input-affix input-affix--amount"><input class="input input--amount" id="mv-amount" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="input-affix__suffix">€</span></div></div>' +
      '<div class="field field--required"><label class="label" for="mv-desc">Descripción</label><input class="input" id="mv-desc" type="text" maxlength="200" autocomplete="off" placeholder="Ej.: supermercado"></div>' +
      '<div class="field field--required"><label class="label" for="mv-date">Fecha</label><input class="input" id="mv-date" type="date"></div>' +
      '<div id="mv-simple"><div class="field field--required"><label class="label" for="mv-acc" id="mv-acc-label">Cuenta</label><select class="select" id="mv-acc"></select></div>' +
      '<div class="field"><label class="label" for="mv-cat">Categoría</label><select class="select" id="mv-cat"></select><span id="mv-cat-prev" class="cat-prev" aria-live="polite"></span><span class="field__hint" id="mv-cat-hint"></span></div>' +
      '<div id="mv-notes-field" hidden><div class="field"><label class="label" for="mv-notes">Notas</label><textarea class="input textarea" id="mv-notes" rows="3" maxlength="1000" placeholder="Opcional"></textarea></div></div></div>' +
      '</div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--danger" id="mv-delete" hidden style="margin-right:auto">' + icon('i-delete') + '<span class="btn__label">Eliminar</span></button><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="mv-save">Guardar</button></div></form>';
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    return d;
  }
  var dlg = dialog();

  function setError(input, msg) {
    var id = input.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg);
    input.closest('.field').appendChild(s);
  }
  // F8.1 · Categoría con su icono y color
  function catById(id) { return data.categories.filter(function (c) { return c.id === id; })[0] || null; }
  function catChip(id, name) {
    var c = catById(id), stl = window.Categories ? Categories.styleOf(c || { kind: 'gasto' }) : { icon: 'cat-tag', color: 'gray' };
    return '<span class="cat-chip cat-' + stl.color + '">' + icon(stl.icon, 'icon--sm') + '<span>' + esc(name) + '</span></span>';
  }
  function catPreview() {
    var host = $('mv-cat-prev'); if (!host) return;
    var c = catById($('mv-cat').value);
    host.innerHTML = c ? catChip(c.id, c.name) + (window.Categories && !Categories.fits(c, form.type) ? ' <span class="badge badge--warning">Del otro grupo</span>' : '') +
      (c.is_archived ? ' <span class="badge badge--secondary">Archivada</span>' : '') : '';
  }
  function options(list, placeholder) {
    return (placeholder ? '<option value="">' + esc(placeholder) + '</option>' : '') + list.map(function (o) { return '<option value="' + esc(o.id) + '">' + esc(o.name) + '</option>'; }).join('');
  }
  var HINTS = {
    ingreso: 'Aumenta el saldo de la cuenta. Los intereses de las cuentas remuneradas se registran con «Registrar intereses» (Cuentas o Intereses), que guarda también el periodo, el bruto y la retención.',
    gasto: 'Reduce el saldo de la cuenta. Con una fecha futura se registra como gasto previsto.'
  };
  function activeAccounts() { return data.accounts.filter(function (a) { return !a.isArchived; }); }
  // Al editar, la cuenta que ya tiene el movimiento sigue disponible aunque esté archivada; las demás solo si están activas
  function choices() { return data.accounts.filter(function (a) { return !a.isArchived || (form.editRow && a.id === form.editRow.accountId); }); }
  function setMode(editing) {
    $('mv-new-t').textContent = editing ? (form.type === 'gasto' ? 'Editar gasto' : 'Editar ingreso') : 'Nuevo movimiento';
    $('mv-type').hidden = !!editing;   // el tipo no se cambia al editar: un gasto sigue siendo gasto
    $('mv-save').textContent = editing ? 'Guardar cambios' : 'Guardar';
    $('mv-delete').hidden = !editing;
  }

  // Ingreso o gasto: cambia el rótulo de la cuenta, las categorías y si se admite fecha futura (las transferencias tienen su propio formulario)
  function setType(t) {
    form.type = t;
    Array.prototype.forEach.call(document.querySelectorAll('[data-mv-type]'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.mvType === t)); });
    $('mv-hint').textContent = HINTS[t];
    $('mv-acc-label').textContent = t === 'ingreso' ? 'Cuenta de destino' : 'Cuenta de pago';
    $('mv-notes-field').hidden = false;
    $('mv-date').max = t === 'gasto' ? '' : today();   // solo el gasto admite fecha futura
    var cats = M.categoryOptions(window.Categories ? Categories.active(data.categories) : data.categories, t), keep = $('mv-cat').value;   // F8.2: sin archivadas
    $('mv-cat').innerHTML = options(cats, 'Sin categoría');
    $('mv-cat').value = cats.some(function (c) { return c.id === keep; }) ? keep : '';
    catPreview();
    $('mv-cat-hint').textContent = t === 'ingreso' ? 'Para intereses de una cuenta remunerada usa «Registrar intereses»: un ingreso suelto con «' + M.INTEREST_CATEGORY + '» no entra en el histórico de intereses.' : '';
    ['mv-amount', 'mv-desc', 'mv-date', 'mv-acc', 'mv-cat', 'mv-notes'].forEach(function (id) { setError($(id), ''); });
  }
  // Token del envío: uno por cada vez que se abre el formulario. Con él, repetir el envío no guarda el movimiento dos veces.
  function newRequestId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2);
  }
  function monthText(iso) { var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }); }
  function openNew() {
    if (!loaded) { UI.toast.warning('Los movimientos aún se están cargando. Inténtalo de nuevo en un momento.'); return; }
    var acc = activeAccounts();
    if (!acc.length) { UI.toast.warning('Primero necesitas al menos una cuenta activa. Créala en Cuentas.'); return; }
    $('mv-amount').value = ''; $('mv-desc').value = ''; $('mv-notes').value = ''; $('mv-date').value = today(); $('mv-date').max = today();
    form.requestId = newRequestId(); form.editId = null; form.editRow = null;
    $('mv-acc').innerHTML = options(acc);
    setType(filter() === 'ingreso' ? 'ingreso' : 'gasto'); setMode(false);
    dlg.showModal(); $('mv-amount').focus();
  }

  /* Modificar un ingreso o un gasto: abre el mismo formulario con los datos guardados (se leen de la tabla movements).
     kind 'transferencia' se delega en TransfersUI. */
  function openEdit(kind, id) {
    if (kind === 'transferencia') { if (window.TransfersUI) window.TransfersUI.edit(id); return; }
    if (!loaded) { UI.toast.warning('Los movimientos aún se están cargando. Inténtalo de nuevo en un momento.'); return; }
    return M.loadOne('movimiento', id).then(function (r) {
      if (!r.ok) { UI.toast.error(r.message); return; }
      var row = r.row; form.editId = row.id; form.editRow = row; form.requestId = null;
      $('mv-acc').innerHTML = options(choices());
      setType(row.type); setMode(true);
      $('mv-acc').value = row.accountId;
      $('mv-amount').value = Accounts.toInput(row.amount); $('mv-desc').value = row.description; $('mv-date').value = row.date; $('mv-notes').value = row.notes || '';
      if (row.categoryId && !Array.prototype.some.call($('mv-cat').options, function (o) { return o.value === row.categoryId; })) {
        var old = catById(row.categoryId);   // movimiento antiguo con categoría del otro grupo: se conserva tal cual mientras no la cambies
        if (old) $('mv-cat').insertAdjacentHTML('beforeend', '<option value="' + esc(old.id) + '">' + esc(old.name) + (old.is_archived ? ' (archivada)' : ' (del otro grupo)') + '</option>');
      }
      if (row.categoryId) $('mv-cat').value = row.categoryId;
      catPreview();
      dlg.showModal(); $('mv-amount').focus();
    });
  }
  window.MovementsUI = { edit: openEdit };

  // «Ingreso de 64,20 € registrado en Santander.» / «Gasto de 64,20 € registrado en Santander.»
  // Si la fecha cae en otro mes que el del historial abierto, se dice dónde verlo.
  function movementMessage(v) {
    var acc = data.accounts.filter(function (a) { return a.id === v.accountId; })[0], same = inPeriod(v.date);
    return (M.isPlanned(v, today()) ? 'Gasto previsto' : M.TYPES[v.type].label) + ' de ' + fmt(v.amount) + (M.isPlanned(v, today()) ? ' para el ' + dateText(v.date) + ', registrado' : ' registrado') + (acc ? ' en ' + acc.name : '') + '.' + (same ? '' : ' Aparece en el historial de ' + monthText(v.date) + '.');
  }
  var FIELD = { amount: 'mv-amount', description: 'mv-desc', date: 'mv-date', accountId: 'mv-acc', categoryId: 'mv-cat', notes: 'mv-notes' };
  $('mv-type').addEventListener('click', function (e) { var b = e.target.closest('[data-mv-type]'); if (b) setType(b.dataset.mvType); });
  dlg.addEventListener('input', function (e) { if (e.target.getAttribute && e.target.getAttribute('aria-invalid')) setError(e.target, ''); });
  dlg.addEventListener('change', function (e) { if (e.target.getAttribute && e.target.getAttribute('aria-invalid')) setError(e.target, ''); if (e.target.id === 'mv-cat') catPreview(); });
  $('mv-new-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    var v = M.validate({ type: form.type, amount: $('mv-amount').value, date: $('mv-date').value, description: $('mv-desc').value,
      accountId: $('mv-acc').value, categoryId: $('mv-cat').value, notes: $('mv-notes').value, requestId: form.requestId }, (form.editId ? choices() : activeAccounts()).map(function (a) { return a.id; }));
    var first = null;
    Object.keys(FIELD).forEach(function (k) { var el = $(FIELD[k]); setError(el, v.errors[k] || ''); if (v.errors[k] && !first) first = el; });
    if (!v.ok) { if (first) first.focus(); return; }
    var editing = form.editId, row = form.editRow, label = editing ? 'Guardar cambios' : 'Guardar';
    busy = true; $('mv-save').disabled = true; $('mv-save').textContent = 'Guardando…';
    // Nombres de cuenta y categoría solo para mostrarlo si se queda sin enviar (no van a Supabase)
    var named = editing ? v.values : Object.assign({}, v.values, { accountName: (data.accounts.filter(function (a) { return a.id === v.values.accountId; })[0] || {}).name || '',
      categoryName: (catById(v.values.categoryId) || {}).name || '' });
    (editing ? M.update('movimiento', editing, v.values, { clearNotes: !!(row && row.hasNotes) }) : M.create(named)).then(function (r) {
      busy = false; $('mv-save').disabled = false; $('mv-save').textContent = label;
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close();
      if (r.queued) {   // sin conexión: guardado solo en este dispositivo (supabase/cola.js)
        UI.toast('warning', 'Se ha guardado en este dispositivo y se enviará cuando vuelva la conexión. Hasta entonces no cuenta en saldos ni informes.', { title: (v.values.type === 'gasto' ? 'Gasto' : 'Ingreso') + ' sin enviar' });
        return;
      }
      UI.toast('success', editing ? 'Cambios guardados.' : movementMessage(v.values));
      document.dispatchEvent(new CustomEvent('movementschange'));
    });
  });

  /* ---------- Eliminar ---------- */
  var cdlg = null, pending = null;
  function confirmDialog() {
    var d = document.createElement('dialog');
    d.className = 'modal'; d.id = 'mv-del'; d.setAttribute('aria-labelledby', 'mv-del-t');
    d.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="mv-del-t">Eliminar movimiento</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><p id="mv-del-text"></p><p class="meta" id="mv-del-meta"></p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="button" class="btn btn--danger-solid" id="mv-del-ok">Eliminar</button></div>';
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    d.querySelector('#mv-del-ok').addEventListener('click', doDelete);
    return d;
  }
  // x: { type, id, description, amount, date }  (de la lista o, al editar, de la fila cargada)
  function askDelete(x) {
    if (!x || !x.id || busy) return;
    if (!cdlg) cdlg = confirmDialog();
    var tr = x.type === 'transferencia', what = tr ? 'la transferencia' : x.type === 'gasto' ? 'el gasto' : 'el ingreso';
    pending = { kind: tr ? 'transferencia' : 'movimiento', id: x.id, done: tr ? 'Transferencia eliminada.' : x.type === 'gasto' ? 'Gasto eliminado.' : 'Ingreso eliminado.' };
    $('mv-del-t').textContent = tr ? 'Eliminar transferencia' : x.type === 'gasto' ? 'Eliminar gasto' : 'Eliminar ingreso';
    $('mv-del-text').textContent = '¿Eliminar ' + what + (x.description ? ' «' + x.description + '»' : '') + ' de ' + fmt(x.amount) + ' del ' + dateText(x.date) + '?';
    $('mv-del-meta').textContent = tr ? 'Desaparecerá de las dos cuentas y sus saldos se recalcularán. Esta acción no se puede deshacer.' : 'El saldo de la cuenta se recalculará. Esta acción no se puede deshacer.';
    $('mv-del-ok').disabled = false; $('mv-del-ok').textContent = 'Eliminar';
    cdlg.showModal(); $('mv-del-ok').focus();
  }
  function doDelete() {
    if (busy || !pending) return;
    var p = pending;
    busy = true; $('mv-del-ok').disabled = true; $('mv-del-ok').textContent = 'Eliminando…';
    M.remove(p.kind, p.id).then(function (r) {
      busy = false; $('mv-del-ok').disabled = false; $('mv-del-ok').textContent = 'Eliminar';
      if (!r.ok) { UI.toast.error(r.message); return; }
      pending = null; cdlg.close(); if (dlg.open) dlg.close();
      UI.toast('success', p.done);
      document.dispatchEvent(new CustomEvent('movementschange'));
    });
  }
  $('mv-delete').addEventListener('click', function () {
    var row = form.editRow; if (!row) return;
    askDelete({ type: row.type, id: row.id, description: row.description, amount: row.amount, date: row.date });
  });
  window.MovementsUI.remove = askDelete;

  /* ---------- Eventos ---------- */
  // Un filtro que Supabase resuelve ha cambiado: se vuelve a consultar sin ocultar los filtros
  function refresh() { shown = SHOW; renderActive(); load(true); }
  function setFilterType(tipo) {
    App.filters.set(SEC, 'tipo', tipo);
    var cid = App.filters.get(SEC, 'categoria');
    if (cid && !M.filterCategories(data.categories, tipo).some(function (c) { return c.id === cid; })) App.filters.set(SEC, 'categoria', null);   // la categoría no corresponde al nuevo tipo
    keepFocus(renderFilters); refresh();
  }
  function setScope(next) {
    var p = App.period(), r;
    if (next === mode()) return;
    App.filters.set(SEC, 'ambito', next === 'mes' ? null : next);
    if (next === 'anio') App.filters.set(SEC, 'anio', String(p.year));
    if (next === 'rango' && !App.filters.get(SEC, 'desde') && !App.filters.get(SEC, 'hasta')) { r = M.monthRange(p.year, p.month); App.filters.set(SEC, 'desde', r.from); App.filters.set(SEC, 'hasta', r.to); }   // se parte del mes elegido
    keepFocus(renderFilters); refresh();
  }
  function removeFilter(k) {
    if (k === 'periodo') ['ambito', 'anio', 'desde', 'hasta'].forEach(function (key) { App.filters.set(SEC, key, null); });
    else if (k === 'tipo') { setFilterType(null); return; }
    else if (k === 'importe') { App.filters.set(SEC, 'min', null); App.filters.set(SEC, 'max', null); }
    else App.filters.set(SEC, k, null);
    if (k === 'texto') clearTimeout(textTimer);
    renderFilters(); refresh();
    var first = root.querySelector('.mv-tags button'); if (first) first.focus();
  }
  function clearAll() {
    clearTimeout(textTimer);
    App.filters.clear(SEC);
    renderFilters(); refresh();
    var s = $('mv-f-text'); if (s) s.focus();
  }

  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-mv-filter],[data-mv-new],[data-mv-detail],[data-mv-edit],[data-mv-delete],[data-mv-scope],[data-mv-more],[data-mv-more-toggle],[data-mv-remove],[data-mv-clear],[data-mv-retry]');
    if (!t) return;
    if (t.hasAttribute('data-mv-scope')) { setScope(t.dataset.mvScope); return; }
    if (t.hasAttribute('data-mv-filter')) { setFilterType(t.dataset.mvFilter === 'all' ? null : t.dataset.mvFilter); return; }
    if (t.hasAttribute('data-mv-remove')) { removeFilter(t.dataset.mvRemove); return; }
    if (t.hasAttribute('data-mv-clear')) { clearAll(); return; }
    if (t.hasAttribute('data-mv-retry')) { load(true); return; }
    if (t.hasAttribute('data-mv-more-toggle')) { moreOpen = !moreOpen; $('mv-more').hidden = !moreOpen; t.setAttribute('aria-expanded', String(moreOpen)); return; }
    if (t.hasAttribute('data-mv-more')) { shown += SHOW; renderResults(); return; }
    if (t.hasAttribute('data-mv-delete')) {
      askDelete(data.items.filter(function (x) { return x.key === t.dataset.mvDelete; })[0]);
      return;
    }
    if (t.hasAttribute('data-mv-edit')) {
      var it = data.items.filter(function (x) { return x.key === t.dataset.mvEdit; })[0];
      if (it && it.id) openEdit(it.type === 'transferencia' ? 'transferencia' : 'movimiento', it.id);
      return;
    }
    if (t.hasAttribute('data-mv-new')) { openNew(); return; }
    if (t.hasAttribute('data-mv-detail')) {
      var item = data.items.filter(function (x) { return x.key === t.dataset.mvDetail; })[0];
      if (item && window.TransfersUI) window.TransfersUI.detail(item);
      return;
    }
  });
  // Selectores y campos de fecha / importe: se aplican al elegir o al salir del campo (así no se consulta con un importe a medio escribir)
  root.addEventListener('change', function (e) {
    var el = e.target, id = el.id, p = App.period();
    if (id === 'mv-f-month') App.setPeriod(p.year, Number(el.value));            // el mes es el periodo global de la cabecera: 'periodchange' recarga
    else if (id === 'mv-f-year') { if (mode() === 'mes') App.setPeriod(Number(el.value), p.month); else { App.filters.set(SEC, 'anio', el.value); refresh(); } }
    else if (id === 'mv-f-acc') { App.filters.set(SEC, 'cuenta', el.value); refresh(); }
    else if (id === 'mv-f-cat') { App.filters.set(SEC, 'categoria', el.value); refresh(); }
    else if (KEYS[id]) {
      App.filters.set(SEC, KEYS[id][0], el.value.trim()); showErrors();
      if (id === 'mv-f-from' || id === 'mv-f-to') renderFilters();             // los límites min / max del otro campo de fecha cambian
      refresh();
    }
  });
  // La búsqueda de texto no consulta a Supabase: filtra lo ya cargado, con una pequeña espera mientras se escribe
  root.addEventListener('input', function (e) {
    if (e.target.id !== 'mv-f-text') return;
    var value = e.target.value;
    clearTimeout(textTimer);
    textTimer = setTimeout(function () { App.filters.set(SEC, 'texto', value); shown = SHOW; renderActive(); renderResults(); }, 200);
  });
  if (btnNew) btnNew.addEventListener('click', openNew);
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC && !busy) load(); });
  document.addEventListener('periodchange', function () { if (App.section() === SEC && mode() === 'mes') { if (loaded) keepFocus(renderFilters); load(true); } });
  // Tras guardar (o si cambia algo desde otra sección) se vuelve a pedir todo: el formulario siempre usa cuentas y categorías al día
  document.addEventListener('movementschange', function () {
    if (App.section() === SEC) load();
    else fetchData().then(function (res) { if (res.ok) { data = res; loaded = true; } });
  });

  // La página privada solo se muestra con sesión válida (guardia de F3.2): se cargan los datos cuando la hay
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) {
    if (!r.ok) return;
    if (App.section() === SEC) load(); else fetchData().then(function (res) { if (res.ok) { data = res; loaded = true; } });
  });
})();
