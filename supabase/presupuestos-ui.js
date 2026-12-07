/* Presupuestos (F9.1–F9.4): sección «Presupuestos», con las pestañas Seguimiento y Comparativa (esta en comparativa-ui.js).
   · Arriba, el mes elegido en el selector de periodo: gastado, disponible y % de cada presupuesto que se aplica ese mes.
   · Debajo, todos los presupuestos: activos, programados y anteriores (finalizados), con su periodo. Crear y editar (nombre, límite, meses).
   · El gasto sale de los movimientos reales (Movements.load) con las reglas de window.Budgets. No crea ni cambia movimientos ni saldos.
   · Reutiliza .card, .item-card, .grid, .table, .modal, .field, .segmented, .progress, .badge, .notice y los estados de F2.5. */
(function () {
  'use strict';
  var root = document.getElementById('presupuestos-root');
  var B = window.Budgets, X = window.BudgetAlerts, C = window.Categories, M = window.Movements, A = window.Accounts, UI = window.UI;
  if (!root || !B || !X || !C || !M || !A || !UI) return;

  var SEC = 'presupuestos', NBSP = ' ';
  // Compatibilidad con un categories.js anterior a F8.2 (sin active): mismas reglas, aquí
  var activeCats = typeof C.active === 'function' ? C.active : function (cats) { return (cats || []).filter(function (c) { return !c.is_archived; }); };
  var st = { loaded: false, seq: 0, budgets: [], cats: [], items: [], missing: false, busy: false, view: 'vigentes', settings: [], log: [], logMonth: null, alertsMissing: false, fresh: {} }, dlg = null, adlg = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n) { var p = Math.abs(n).toFixed(2).split('.'); return (n <= -0.005 ? '−' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function money(n, size, neg) {
    var t = fmt(n), i = t.lastIndexOf(',');
    return '<span class="amount amount--' + size + (neg ? ' amount--negative' : '') + '">' + esc(t.slice(0, i)) + '<span class="amount__decimals">' + esc(t.slice(i)) + '</span></span>';
  }
  function pct(n) { return n.toLocaleString('es-ES', { maximumFractionDigits: 1 }) + NBSP + '%'; }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function catOf(id) { return st.cats.filter(function (c) { return c.id === id; })[0] || null; }
  function title(b) { if (b.scope === 'total') return 'Todos los gastos'; var c = catOf(b.category_id); return c ? c.name : 'Categoría desconocida'; }
  function byId(id) { return st.budgets.filter(function (b) { return b.id === id; })[0] || null; }
  function monthNow() { var p = App.period(); return B.monthKey(p.year, p.month); }
  function setError(el, msg) {
    var host = el.closest('.field') || el, id = el.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { el.removeAttribute('aria-invalid'); return; }
    el.setAttribute('aria-invalid', 'true');
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg); host.appendChild(s);
  }

  /* ---------- Consumo del mes ---------- */
  function headOf(b) {
    if (b.scope === 'total') return '<span class="icon-box">' + icon('i-budget') + '</span>';
    var c = catOf(b.category_id), s = C.styleOf(c || { kind: 'gasto' });
    return '<span class="icon-box cat-box cat-' + s.color + '">' + icon(s.icon) + '</span>';
  }
  var STATE = { dentro: ['badge--positive', 'Dentro del límite'], superado: ['badge--negative', 'Superado'], 'sin-limite': ['badge--warning', 'Sin límite válido'] };
  function useCard(b, s, k) {
    var u = B.usage(b, s), name = title(b), st8 = STATE[u.state], n = B.detail(b, st.items, k, A.today()).items.length;
    var lv = u.state === 'dentro' ? X.level(u, X.resolve(st.settings, b)) : null;
    if (lv) st8 = ['badge--warning', 'Aviso · ' + lv.threshold + ' %'];
    var pctText = u.pct == null ? '—' : pct(u.pct);
    return '<article class="card item-card bg-card bg-card--' + u.state + '" aria-label="' + esc(name) + '" data-bg-card="' + esc(b.id) + '"><div class="item-card__head">' + headOf(b) +
      '<div class="item-card__title"><span class="item-card__name">' + esc(name) + (B.fixed(b) ? ' ' + '<span class="badge badge--accent bg-fixed" title="Se repite todos los meses con el mismo límite">' + icon('i-repeat', 'icon--xs') + 'Fijo</span>' : '') + '</span><span class="meta">' + (b.name ? esc(b.name) + ' · ' : '') + esc(B.rangeText(b)) + '</span></div>' +
      '</div>' +
      '<div class="bg-meter"><div class="progress progress--lg' + (u.state === 'dentro' ? '' : ' progress--negative') + '" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + u.bar.toFixed(0) + '" aria-valuetext="' + esc(pctText + ' consumido') + '" aria-label="Consumo de ' + esc(name) + '"><div class="progress__bar" style="width:' + u.bar.toFixed(1) + '%"></div></div>' +
      '<span class="bg-pct' + (u.over ? ' bg-pct--over' : '') + '" data-bg-pct>' + pctText + '</span></div>' +
      '<dl class="bg-nums"><div><dt class="meta">Presupuestado</dt><dd data-bg-limit>' + money(u.limit, 'sm') + '</dd></div>' +
      '<div><dt class="meta">Gastado</dt><dd data-bg-spent>' + money(u.spent, 'sm') + '</dd></div>' +
      '<div><dt class="meta">' + (u.over ? 'Exceso' : 'Restante') + '</dt><dd data-bg-left>' + (u.over ? money(-u.excess, 'sm', true) : money(u.remaining, 'sm')) + '</dd></div></dl>' +
      '<div class="bg-foot"><span class="bg-state"><span class="badge ' + st8[0] + '">' + st8[1] + '</span><span class="meta">' + (u.over ? 'Te has pasado ' + esc(fmt(u.excess)) + ' (' + pctText + ' del límite).' : u.state === 'sin-limite' ? 'El límite no es válido: edítalo con un importe mayor que 0.' : 'Quedan ' + esc(fmt(u.remaining)) + ' este mes.') + '</span></span>' +
      '<button type="button" class="btn btn--ghost btn--sm" data-bg-detail="' + esc(b.id) + '">' + icon('i-movements') + '<span class="btn__label">Ver gastos (' + n + ')</span></button></div></article>';
  }
  function monthHtml() {
    var k = monthNow(), today = A.today(), m = B.forMonth(st.budgets, k, st.cats), s = B.spent(st.items, k, today), notes = [];
    var head = '<div class="chart__head"><h3 id="bg-h-mes">' + icon('i-budget') + ' ' + esc(cap(B.monthText(k))) + '</h3><span class="mv-bar"><span class="meta">Gasto real del mes: ' + esc(fmt(s.total)) + '</span>' +
      '<button type="button" class="btn btn--primary btn--sm" data-bg-new>' + icon('i-plus') + '<span class="btn__label">Nuevo presupuesto</span></button></span></div>';
    if (!m.total && !m.cats.length) return '<section class="fi-hist" aria-labelledby="bg-h-mes">' + head + '<p class="meta">No hay presupuestos para este mes. Crea uno total o por categoría; se aplicará a cada mes desde el que elijas.</p></section>';
    if (k > today.slice(0, 7)) notes.push('Mes futuro: aún no tiene gastos reales.');
    else if (k === today.slice(0, 7)) notes.push('Mes en curso: gastos hasta hoy.');
    if (s.skipped.pendiente || s.skipped.futuro) notes.push('No cuentan ' + [s.skipped.pendiente ? count(s.skipped.pendiente, 'gasto pendiente', 'gastos pendientes') : '', s.skipped.futuro ? count(s.skipped.futuro, 'gasto con fecha futura', 'gastos con fecha futura') : ''].filter(Boolean).join(' ni ') + '.');
    return '<section class="fi-hist" aria-labelledby="bg-h-mes">' + head +
      '<p class="meta" style="margin:0">Solo cuentan los gastos registrados; las transferencias entre tus cuentas, los ingresos y los intereses no. El total incluye cada gasto una vez (también los que no tienen categoría); los límites por categoría se miden sobre esos mismos gastos, no se suman al total. ' + esc(notes.join(' ')) + '</p>' +
      '<div class="grid grid--3">' + (m.total ? useCard(m.total, s, k) : '') + m.cats.map(function (b) { return useCard(b, s, k); }).join('') + '</div></section>';
  }

  /* ---------- Todos los presupuestos ---------- */
  var VIEWS = [['vigentes', 'Activos y programados'], ['anteriores', 'Anteriores']];
  function listHtml() {
    var g = B.byStatus(st.budgets, A.today()), rows = st.view === 'anteriores' ? g.finalizado : g.activo.concat(g.programado);
    var seg = '<div class="segmented" role="group" aria-label="Presupuestos que se muestran">' + VIEWS.map(function (v) {
      var n = v[0] === 'anteriores' ? g.finalizado.length : g.activo.length + g.programado.length;
      return '<button type="button" data-bg-view="' + v[0] + '" aria-pressed="' + (st.view === v[0]) + '">' + v[1] + ' (' + n + ')</button>'; }).join('') + '</div>';
    var badge = { activo: '<span class="badge badge--positive">Activo</span>', programado: '<span class="badge badge--accent">Programado</span>', finalizado: '<span class="badge">Finalizado</span>' };
    var body = rows.map(function (b) {
      var nm = title(b), c = b.scope === 'categoria' ? catOf(b.category_id) : null;
      return '<tr data-bg-row="' + esc(b.id) + '"><td>' + esc(nm) + (c && c.is_archived ? ' <span class="meta">(archivada)</span>' : '') + (b.name ? '<br><span class="meta">' + esc(b.name) + '</span>' : '') + '</td>' +
        '<td class="hide-sm">' + (b.scope === 'total' ? 'Total' : 'Categoría') + '</td><td class="num">' + money(b.amount, 'sm') + '</td><td>' + (B.fixed(b) ? '<span class="badge badge--accent bg-fixed" title="Se repite todos los meses con el mismo límite">' + icon('i-repeat', 'icon--xs') + 'Fijo</span>' + ' ' : '') + esc(B.rangeText(b)) + '</td><td>' + badge[B.status(b, A.today())] + '</td>' +
        '<td class="tx-col-act"><button type="button" class="btn btn--icon btn--ghost btn--sm" data-bg-edit="' + esc(b.id) + '" aria-label="' + esc('Editar presupuesto «' + nm + '» ' + B.rangeText(b)) + '" title="Editar">' + icon('i-edit') + '</button><button type="button" class="btn btn--icon btn--ghost btn--sm" data-bg-del="' + esc(b.id) + '" aria-label="' + esc('Eliminar presupuesto «' + nm + '» ' + B.rangeText(b)) + '" title="Eliminar">' + icon('i-delete') + '</button></td></tr>';
    }).join('');
    return '<section class="fi-hist" aria-labelledby="bg-h-all"><div class="chart__head"><h3 id="bg-h-all">Todos los presupuestos</h3>' + seg + '</div>' +
      (rows.length ? '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Presupuestos</caption><thead><tr><th scope="col">Presupuesto</th><th scope="col" class="hide-sm">Tipo</th><th scope="col" class="num">Límite mensual</th><th scope="col">Periodo</th><th scope="col">Estado</th><th scope="col" class="tx-col-act"><span class="visually-hidden">Acciones</span></th></tr></thead><tbody>' + body + '</tbody></table></div>'
        : '<p class="meta">' + (st.view === 'anteriores' ? 'Todavía no hay presupuestos finalizados.' : 'No hay presupuestos activos ni programados.') + '</p>') + '</section>';
  }
  /* ---------- Avisos del mes (F9.3) ---------- */
  function timeText(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }); }
  function alertsHtml() {
    var k = monthNow(), head = '<div class="chart__head"><h3 id="bg-h-av">' + icon('i-warning') + ' Avisos de ' + esc(B.monthText(k)) + '</h3>' +
      '<button type="button" class="btn btn--secondary btn--sm" data-bg-alerts-cfg>' + icon('i-settings') + '<span class="btn__label">Configurar avisos</span></button></div>';
    if (st.alertsMissing) return '<section class="fi-hist" aria-labelledby="bg-h-av">' + head + '<p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>Falta ejecutar el SQL «F9.3-avisos-presupuestos» en Supabase para guardar avisos y umbrales.</span></p></section>';
    var s = B.spent(st.items, k, A.today()), rows = st.logMonth === k ? st.log : [];
    // Un aviso por presupuesto: el umbral más alto alcanzado este mes, con los anteriores como historial
    var groups = {}, order = [];
    rows.forEach(function (a) { if (!groups[a.budget_id]) { groups[a.budget_id] = []; order.push(a.budget_id); } groups[a.budget_id].push(a); });
    order.sort(function (x, y) {
      var gx = groups[x], gy = groups[y], ox = gx.some(function (a) { return a.kind === 'superado'; }), oy = gy.some(function (a) { return a.kind === 'superado'; });
      if (ox !== oy) return ox ? -1 : 1;
      var lx = gx.map(function (a) { return a.created_at; }).sort().pop(), ly = gy.map(function (a) { return a.created_at; }).sort().pop();
      return lx < ly ? 1 : lx > ly ? -1 : 0;
    });
    var list = order.map(function (id) {
      var g = groups[id].slice().sort(function (x, y) { return x.threshold - y.threshold || (x.created_at < y.created_at ? -1 : 1); }), top = g[g.length - 1];
      var b = byId(id), name = b ? title(b) : 'Presupuesto', over = top.kind === 'superado', now = b ? B.usage(b, s) : null, isNew = g.some(function (a) { return st.fresh[a.id]; });
      var then = 'Al saltar: ' + (top.pct == null ? '—' : pct(Number(top.pct))) + ' consumido, ' + (Number(top.remaining) < 0 ? 'exceso ' + fmt(-Number(top.remaining)) : 'quedaban ' + fmt(Number(top.remaining))) + '.';
      var cur = now ? ' Ahora: ' + (now.pct == null ? '—' : pct(now.pct)) + ', ' + (now.over ? 'exceso ' + fmt(now.excess) : 'quedan ' + fmt(now.remaining)) + '.' : '';
      var hist = g.map(function (a) { return (a.kind === 'superado' ? 'superado' : a.threshold + ' %') + ' (' + timeText(a.created_at) + ')'; }).join(' · ');
      return '<li class="bg-alert bg-alert--' + (over ? 'over' : 'info') + '" data-bg-alert="' + esc(id) + '"><span class="bg-alert__icon">' + icon(over ? 'i-error' : 'i-info') + '</span>' +
        '<div class="bg-alert__body"><span class="bg-alert__title">' + esc(name) + ' · ' + (over ? 'límite superado' : 'ha alcanzado el ' + top.threshold + ' %') + (isNew ? ' <span class="badge badge--accent">Nuevo</span>' : '') + '</span>' +
        '<span class="meta">' + esc(then + cur) + '</span><span class="meta bg-alert__hist">Avisos de este mes: ' + esc(hist) + '</span></div></li>';
    }).join('');
    return '<section class="fi-hist" aria-labelledby="bg-h-av">' + head +
      (list ? '<ul class="bg-alerts" aria-label="Avisos del mes">' + list + '</ul>' : '<p class="meta">' + (k > A.today().slice(0, 7) ? 'Mes futuro: los avisos se generan durante el mes en curso.' : k < A.today().slice(0, 7) ? 'No se registraron avisos en este mes.' : 'Ningún presupuesto ha alcanzado todavía un umbral de aviso este mes.') + '</p>') +
      '<p class="meta" style="margin:0">Cada aviso se muestra una vez por presupuesto y mes. Las transferencias entre tus cuentas nunca cuentan.</p></section>';
  }
  /* Al ver la sección, los avisos sin leer se marcan como vistos (se mantiene la etiqueta «Nuevo» hasta salir). */
  function markSeen() {
    if (App.section() !== SEC || !X.unread()) return;
    st.log.forEach(function (a) { if (!a.read_at) st.fresh[a.id] = true; });
    X.markRead();
  }
  function loadLog(soft) {
    var k = monthNow();
    return Promise.all([X.listLog(k), X.listSettings()]).then(function (r) {
      if (r[0].ok) { st.log = r[0].data; st.logMonth = k; }
      if (r[1].ok) st.settings = r[1].data;
      st.alertsMissing = !!(r[0].missing || r[1].missing);
      if (soft && st.loaded && App.section() === SEC) render();
    });
  }

  /* Configurar umbrales: total, común de categorías o excepción de una categoría */
  function cfgTarget() { var v = $('bg-a-target').value; return v.indexOf('cat:') === 0 ? { target: 'categoria', category: v.slice(4) } : { target: v, category: null }; }
  function cfgRow(t) { return st.settings.filter(function (x) { return x.target === t.target && (x.category_id || null) === (t.category || null); })[0] || null; }
  function fillCfg() {
    var t = cfgTarget(), own = cfgRow(t), inherit = t.target === 'categoria' && !own && $('bg-a-inherit').checked;
    var common = X.resolve(st.settings, { scope: 'categoria', category_id: null });
    var shown = t.target === 'total' ? X.resolve(st.settings, { scope: 'total' }) : t.target === 'categoria' && own ? X.resolve(st.settings, { scope: 'categoria', category_id: t.category }) : common;
    $('bg-a-inherit-f').hidden = t.target !== 'categoria';
    shown.levels.forEach(function (l, i) { $('bg-a-on' + (i + 1)).checked = l.on; $('bg-a-p' + (i + 1)).value = l.pct; });
    $('bg-a-over').checked = shown.over;
    Array.prototype.forEach.call(adlg.querySelectorAll('[data-a-field]'), function (el) { el.disabled = inherit; });
    $('bg-a-hint').textContent = t.target === 'total' ? 'Se aplica al presupuesto total.' : t.target === 'categorias' ? 'Se aplica a todas las categorías que no tengan una configuración propia.'
      : inherit ? 'Esta categoría usa la configuración común de categorías.' : 'Configuración propia de esta categoría; no cambia la común.';
    ['bg-a-p1', 'bg-a-p2', 'bg-a-p3'].forEach(function (x) { setError($(x), ''); });
  }
  function openCfg() {
    if (st.busy) return;
    if (st.alertsMissing) { UI.toast.error(X.MSG.migracion); return; }
    if (!adlg) {
      adlg = document.createElement('dialog'); adlg.className = 'modal'; adlg.id = 'bg-a-dlg'; adlg.setAttribute('aria-labelledby', 'bg-a-t');
      var lv = [1, 2, 3].map(function (i) {
        return '<div class="bg-a-row"><label class="check"><input type="checkbox" id="bg-a-on' + i + '" data-a-field><span>Aviso ' + i + '</span></label>' +
          '<div class="field"><label class="visually-hidden" for="bg-a-p' + i + '">Porcentaje del aviso ' + i + '</label><span class="bg-a-pct"><input class="input" id="bg-a-p' + i + '" inputmode="numeric" maxlength="2" data-a-field><span class="meta">%</span></span></div></div>';
      }).join('');
      adlg.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="bg-a-t">Configurar avisos</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
        '<div class="modal__body"><div class="field"><label class="label" for="bg-a-target">Aplicar a</label><select class="select" id="bg-a-target"></select><span class="field__hint" id="bg-a-hint"></span></div>' +
        '<label class="check" id="bg-a-inherit-f"><input type="checkbox" id="bg-a-inherit"><span>Usar la configuración común de categorías</span></label>' +
        '<fieldset class="field" style="border:0;margin:0;padding:0"><legend class="label">Avisos al alcanzar un % del límite</legend>' + lv + '</fieldset>' +
        '<label class="check"><input type="checkbox" id="bg-a-over" data-a-field><span>Aviso especial al superar el límite (más del 100 %)</span></label>' +
        '<p class="meta" style="margin:0">Cada aviso se muestra una sola vez por presupuesto y mes. Los cambios se aplican desde ahora; los avisos ya mostrados no se borran.</p></div>' +
        '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="bg-a-save">Guardar</button></div></form>';
      document.body.appendChild(adlg);
      adlg.addEventListener('click', function (e) { if (e.target === adlg || e.target.closest('[data-close]')) adlg.close(); });
      adlg.addEventListener('change', function (e) { if (e.target.id === 'bg-a-target' || e.target.id === 'bg-a-inherit') { if (e.target.id === 'bg-a-target') $('bg-a-inherit').checked = !cfgRow(cfgTarget()); fillCfg(); } });
      adlg.addEventListener('input', function (e) { if (/^bg-a-p/.test(e.target.id)) setError(e.target, ''); });
      adlg.querySelector('form').addEventListener('submit', saveCfg);
    }
    var cats = C.group(activeCats(st.cats).filter(function (c) { return c.kind === 'gasto'; })).gasto;
    $('bg-a-target').innerHTML = '<option value="total">Presupuesto total</option><option value="categorias">Todas las categorías (común)</option><optgroup label="Excepción para una categoría">' +
      cats.map(function (c) { return '<option value="cat:' + esc(c.id) + '">' + esc(c.name) + (cfgRow({ target: 'categoria', category: c.id }) ? ' · propia' : '') + '</option>'; }).join('') + '</optgroup>';
    $('bg-a-inherit').checked = true;
    fillCfg();
    if (!adlg.open) adlg.showModal();
    $('bg-a-target').focus();
  }
  function saveCfg(e) {
    e.preventDefault();
    if (st.busy) return;
    var t = cfgTarget(), own = cfgRow(t), btn = $('bg-a-save'), job;
    if (t.target === 'categoria' && $('bg-a-inherit').checked) {
      if (!own) { adlg.close(); return; }
      job = X.removeOverride(own.id);
    } else {
      var v = X.validate({ pct1: $('bg-a-p1').value, pct2: $('bg-a-p2').value, pct3: $('bg-a-p3').value, on1: $('bg-a-on1').checked, on2: $('bg-a-on2').checked, on3: $('bg-a-on3').checked, on_over: $('bg-a-over').checked });
      var first = null; ['pct1', 'pct2', 'pct3'].forEach(function (k, i) { setError($('bg-a-p' + (i + 1)), v.errors[k] || ''); if (v.errors[k] && !first) first = $('bg-a-p' + (i + 1)); });
      if (!v.ok) { first.focus(); return; }
      job = X.saveSettings(t.target, t.category, v.values, st.settings);
    }
    st.busy = true; btn.disabled = true;
    job.then(function (r) {
      st.busy = false; btn.disabled = false;
      if (!r.ok) { UI.toast.error(r.message); return; }
      adlg.close(); UI.toast('success', 'Avisos guardados.');
      loadLog(true).then(function () { document.dispatchEvent(new CustomEvent('budgetalertsettingschange')); });
    });
  }

  /* Pestañas: Seguimiento (F9.1–F9.3) y Comparativa (F9.4) */
  function view() { return App.filters.get(SEC, 'vista') === 'comparativa' ? 'comparativa' : 'seguimiento'; }
  function render() {
    if (st.missing) { root.innerHTML = '<div class="fi-hist"><p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>Falta ejecutar el SQL «F9.1-presupuestos» en Supabase para poder crear presupuestos.</span></p></div>'; return; }
    var tab = view(), tabs = '<div class="mv-bar"><div class="segmented" role="group" aria-label="Apartado de Presupuestos">' +
      '<button type="button" data-bg-tab="seguimiento" aria-pressed="' + (tab === 'seguimiento') + '">Seguimiento</button><button type="button" data-bg-tab="comparativa" aria-pressed="' + (tab === 'comparativa') + '">Comparativa</button></div></div>';
    if (tab === 'comparativa' && window.BudgetCompareView) {
      root.innerHTML = '<div class="fi-hist">' + tabs + window.BudgetCompareView.html({ items: st.items, budgets: st.budgets, cats: st.cats, today: A.today(), month: monthNow() }) + '</div>';
    } else root.innerHTML = '<div class="fi-hist">' + tabs + monthHtml() + alertsHtml() + listHtml() + '</div>';
    markSeen();
  }

  /* ---------- Crear / editar ---------- */
  function build() {
    dlg = document.createElement('dialog'); dlg.className = 'modal'; dlg.id = 'bg-dlg'; dlg.setAttribute('aria-labelledby', 'bg-dlg-t');
    dlg.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="bg-dlg-t"></h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><div class="field" id="bg-scope-f"><span class="label">Tipo</span><div class="segmented" role="group" aria-label="Tipo de presupuesto"><button type="button" data-scope="total">Total del mes</button><button type="button" data-scope="categoria">Por categoría</button></div>' +
      '<span class="field__hint" id="bg-scope-h"></span></div>' +
      '<div class="field field--required" id="bg-cat-f"><label class="label" for="bg-cat">Categoría de gastos</label><select class="select" id="bg-cat"></select></div>' +
      '<div class="field field--required"><label class="label" for="bg-amount">Límite mensual (€)</label><input class="input" id="bg-amount" inputmode="decimal" autocomplete="off" placeholder="0,00"></div>' +
      '<div class="grid grid--2"><div class="field field--required"><label class="label" for="bg-start">Desde (mes)</label><input class="input" type="month" id="bg-start" placeholder="AAAA-MM"></div>' +
      '<div class="field" id="bg-end-f"><label class="label" for="bg-end">Hasta (mes)</label><input class="input" type="month" id="bg-end" placeholder="AAAA-MM"><span class="field__hint">Último mes en que se aplica.</span></div></div>' +
      '<label class="check"><input type="checkbox" id="bg-fixed"><span>Fijo: se repite todos los meses con el mismo límite, sin fecha de fin</span></label>' +
      '<div class="field"><label class="label" for="bg-name">Nombre (opcional)</label><input class="input" id="bg-name" maxlength="' + B.NAME_MAX + '" autocomplete="off"></div>' +
      '<p class="meta" id="bg-note" style="margin:0"></p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--ghost bg-del-btn" id="bg-del" hidden>' + icon('i-delete') + '<span class="btn__label">Eliminar</span></button><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="bg-save">Guardar</button></div></form>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg || e.target.closest('[data-close]')) { dlg.close(); return; }
      if (e.target.closest('#bg-del')) { var id = dlg.dataset.edit; dlg.close(); openDelete(id); return; }
      var s = e.target.closest('[data-scope]'); if (s && !dlg.dataset.edit) { dlg.dataset.scope = s.dataset.scope; setError($('bg-cat'), ''); setError($('bg-start'), ''); sync(); }
    });
    dlg.addEventListener('input', function (e) { if (e.target.id) setError(e.target, ''); });
    dlg.addEventListener('change', function (e) { if (e.target.id === 'bg-fixed') { syncFixed(); if (!e.target.checked) $('bg-end').focus(); } if (e.target.id) setError(e.target, ''); if (e.target.id === 'bg-cat') setError($('bg-start'), ''); });
    dlg.querySelector('form').addEventListener('submit', submit);
  }
  function syncFixed() {
    var fx = $('bg-fixed').checked; $('bg-end-f').hidden = fx; if (fx) setError($('bg-end'), '');
  }
  function sync() {
    var sc = dlg.dataset.scope, ed = dlg.dataset.edit ? byId(dlg.dataset.edit) : null;
    Array.prototype.forEach.call(dlg.querySelectorAll('[data-scope]'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.scope === sc)); b.disabled = !!ed; });
    $('bg-cat-f').hidden = sc !== 'categoria'; $('bg-cat').disabled = !!ed;
    $('bg-scope-h').textContent = ed ? 'El tipo y la categoría no se cambian. Para otro límite desde un mes, desmarca «Fijo», pon un mes de fin y crea uno nuevo.'
      : sc === 'total' ? 'Límite para la suma de todos tus gastos del mes, con o sin categoría.' : 'Límite para los gastos de una categoría.';
  }
  function open(id) {
    if (st.busy || st.missing) return;
    var ed = id ? byId(id) : null; if (id && !ed) return;
    if (!dlg) build();
    var k = monthNow(), act = activeCats(st.cats).filter(function (c) { return c.kind === 'gasto'; });
    var opts = act.slice();
    if (ed && ed.category_id && !act.some(function (c) { return c.id === ed.category_id; })) opts.push(catOf(ed.category_id) || { id: ed.category_id, name: 'Categoría desconocida' });
    opts = C.group(opts).gasto.concat(C.group(opts).other);
    $('bg-cat').innerHTML = '<option value="">Elige una categoría</option>' + opts.map(function (c) { return '<option value="' + esc(c.id) + '"' + (ed && ed.category_id === c.id ? ' selected' : '') + '>' + esc(c.name) + (c.is_archived ? ' (archivada)' : '') + '</option>'; }).join('');
    dlg.dataset.edit = ed ? ed.id : ''; dlg.dataset.scope = ed ? ed.scope : (B.forMonth(st.budgets, k, st.cats).total ? 'categoria' : 'total');
    $('bg-dlg-t').textContent = ed ? 'Editar presupuesto · ' + title(ed) : 'Nuevo presupuesto';
    $('bg-amount').value = ed ? A.toInput(ed.amount) : '';
    $('bg-start').value = ed ? B.startKey(ed) : k;
    $('bg-end').value = ed ? (B.endKey(ed) || '') : '';
    $('bg-fixed').checked = !ed || !ed.end_date; syncFixed();
    $('bg-name').value = ed && ed.name ? ed.name : '';
    $('bg-note').textContent = ed ? 'Si cambias el límite, el nuevo importe se aplica a todos los meses de este presupuesto, también a los pasados.' : 'Se aplica a cada mes natural del periodo. Solo puede haber un presupuesto total y uno por categoría en cada mes.';
    ['bg-cat', 'bg-amount', 'bg-start', 'bg-end', 'bg-name', 'bg-scope-f'].forEach(function (x) { setError($(x), ''); });
    $('bg-save').textContent = ed ? 'Guardar cambios' : 'Crear presupuesto';
    $('bg-del').hidden = !ed;
    sync();
    if (!dlg.open) dlg.showModal();
    $('bg-amount').focus();
  }
  function submit(e) {
    e.preventDefault();
    if (st.busy) return;
    var ed = dlg.dataset.edit ? byId(dlg.dataset.edit) : null;
    var v = B.validate({ scope: dlg.dataset.scope, categoryId: $('bg-cat').value, name: $('bg-name').value, amount: $('bg-amount').value, start: $('bg-start').value.trim(), end: $('bg-fixed').checked ? '' : $('bg-end').value.trim() },
      st.budgets, st.cats, ed, A.parseAmount);
    var map = { scope: 'bg-scope-f', category: 'bg-cat', amount: 'bg-amount', start: 'bg-start', end: 'bg-end', name: 'bg-name' }, first = null;
    Object.keys(map).forEach(function (k) { setError($(map[k]), v.errors[k] || ''); if (v.errors[k] && !first) first = $(map[k]); });
    if (!v.ok) { first.focus(); return; }
    var btn = $('bg-save'), label = btn.textContent; st.busy = true; btn.disabled = true; btn.textContent = 'Guardando…';
    (ed ? B.update(ed.id, v.values) : B.create(v.values)).then(function (r) {
      st.busy = false; btn.disabled = false; btn.textContent = label;
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close();
      UI.toast('success', (ed ? 'Presupuesto actualizado: ' : 'Presupuesto creado: ') + title(r.row) + ', ' + fmt(r.row.amount) + ' al mes, ' + B.rangeText(r.row) + '.');
      load(true); document.dispatchEvent(new CustomEvent('budgetschange'));
    });
  }

  /* ---------- Detalle de gastos de un presupuesto (mes elegido) ---------- */
  var xdlg = null;
  function dateText(iso) { var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }); }
  function openDetail(id) {
    var b = byId(id); if (!b) return;
    var k = monthNow(), d = B.detail(b, st.items, k, A.today()), u = B.usage(b, B.spent(st.items, k, A.today())), name = title(b), tot = b.scope === 'total';
    if (!xdlg) {
      xdlg = document.createElement('dialog'); xdlg.className = 'modal modal--wide'; xdlg.id = 'bg-det'; xdlg.setAttribute('aria-labelledby', 'bg-det-t');
      document.body.appendChild(xdlg);
      xdlg.addEventListener('click', function (e) { if (e.target === xdlg || e.target.closest('[data-close]')) xdlg.close(); });
    }
    xdlg.dataset.budget = b.id;
    var rows = d.items.map(function (x) {
      var c = x.categoryId ? catOf(x.categoryId) : null;
      var sub = (tot ? (c ? c.name : 'Sin categoría') + ' · ' : '') + (x.accountName || '');
      return '<tr><td>' + esc(dateText(x.date)) + '</td><td class="bg-det-desc">' + esc(x.description || 'Gasto') + '<br><span class="meta">' + esc(sub) + '</span></td><td class="num">' + money(-x.amount, 'sm', true) + '</td></tr>';
    }).join('');
    var skip = [d.skipped.pendiente ? count(d.skipped.pendiente, 'gasto pendiente', 'gastos pendientes') : '', d.skipped.futuro ? count(d.skipped.futuro, 'gasto con fecha futura', 'gastos con fecha futura') : ''].filter(Boolean).join(' y ');
    xdlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="bg-det-t">Gastos · ' + esc(name) + ' · ' + esc(B.monthText(k)) + '</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><p class="meta" style="margin:0">' + (tot ? 'Todos los gastos registrados del mes, con o sin categoría.' : 'Solo los gastos con la categoría «' + esc(name) + '».') + ' Sin transferencias entre tus cuentas, ingresos ni intereses.' +
      (skip ? ' No cuentan todavía: ' + esc(skip) + '.' : '') + '</p>' +
      (d.items.length ? '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Gastos del presupuesto</caption><thead><tr><th scope="col">Fecha</th><th scope="col">Concepto</th>' +
        '<th scope="col" class="num">Importe</th></tr></thead><tbody>' + rows + '</tbody><tfoot><tr><th scope="row" colspan="2" class="bg-det-total">Total gastado · ' + count(d.items.length, 'gasto', 'gastos') + '</th><td class="num" data-bg-det-total>' + money(d.total, 'sm') + '</td></tr></tfoot></table></div>'
        : '<p class="meta">No hay gastos de este presupuesto en ' + esc(B.monthText(k)) + '.</p>') +
      '<p class="meta" style="margin:0">Presupuestado ' + esc(fmt(u.limit)) + ' · gastado ' + esc(fmt(u.spent)) + ' · ' + (u.over ? 'exceso ' + esc(fmt(u.excess)) : 'restante ' + esc(fmt(u.remaining))) + ' · ' + (u.pct == null ? '—' : pct(u.pct)) + ' consumido.</p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cerrar</button></div>';
    if (!xdlg.open) xdlg.showModal();
  }

  /* ---------- Eliminar (con confirmación) ---------- */
  var ddlg = null;
  function openDelete(id) {
    var b = byId(id); if (!b || st.busy) return;
    if (!ddlg) {
      ddlg = document.createElement('dialog'); ddlg.className = 'modal'; ddlg.id = 'bg-del-dlg'; ddlg.setAttribute('aria-labelledby', 'bg-del-t');
      document.body.appendChild(ddlg);
      ddlg.addEventListener('click', function (e) {
        if (e.target === ddlg || e.target.closest('[data-close]')) { ddlg.close(); return; }
        var ok = e.target.closest('[data-bg-del-ok]'); if (!ok || st.busy) return;
        var bud = byId(ok.dataset.bgDelOk), name = bud ? title(bud) : 'Presupuesto';
        st.busy = true; ok.disabled = true;
        B.remove(ok.dataset.bgDelOk).then(function (r) {
          st.busy = false; ok.disabled = false;
          if (!r.ok) { UI.toast.error(r.message); return; }
          ddlg.close(); UI.toast('success', 'Presupuesto eliminado: ' + name + '.');
          load(true); document.dispatchEvent(new CustomEvent('budgetschange'));
        });
      });
    }
    var cur = B.status(b, A.today()) !== 'finalizado' && !B.endKey(b);
    ddlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="bg-del-t">Eliminar presupuesto · ' + esc(title(b)) + '</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><p style="margin:0">Se eliminará el límite de ' + esc(fmt(b.amount)) + ' al mes (' + esc(B.rangeText(b)) + ') de todos sus meses, también del seguimiento y la comparativa de meses pasados, junto con sus avisos.</p>' +
      '<p class="meta" style="margin:0">Tus movimientos y saldos no cambian.' + (cur ? ' Si solo quieres que deje de aplicarse a partir de ahora, edítalo y ponle un mes de fin: así conservas el historial.' : '') + ' Esta acción no se puede deshacer.</p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="button" class="btn btn--danger" data-bg-del-ok="' + esc(b.id) + '">' + icon('i-delete') + '<span class="btn__label">Eliminar</span></button></div>';
    ddlg.showModal();
    ddlg.querySelector('[data-close].btn--secondary').focus();
  }

  /* ---------- Carga (presupuestos, categorías y movimientos; solo lectura salvo crear/editar) ---------- */
  function load(soft) {
    var my = ++st.seq;
    if (!soft || !st.loaded) UI.show(SEC, 'loading', { label: 'Cargando presupuestos…' });
    // Las categorías llegan con los movimientos (Movements.load): no depende de Categories.list (F8.2) por si esa versión no está publicada
    return (typeof C.ensure === 'function' ? C.ensure() : Promise.resolve()).then(function () { return Promise.all([B.list(), M.load(null, null, { all: true })]); }).then(function (r) {
      r = [r[0], { ok: r[1].ok, data: r[1].categories || [], message: r[1].message, network: r[1].network }, r[1]];
      if (my !== st.seq) return;
      var bad = !r[0].ok ? r[0] : !r[1].ok ? r[1] : !r[2].ok ? r[2] : null;
      if (bad) {
        if (soft && st.loaded) { UI.toast.error(bad.message); return; }
        UI.show(SEC, 'error', { error: bad.network ? 'conexion' : 'carga', text: bad.network ? undefined : bad.message, onAction: function (a) { if (a === 'retry') load(); } });
        return;
      }
      st.budgets = r[0].data; st.missing = !!r[0].missing; st.cats = r[1].data; st.items = r[2].items || []; st.loaded = true;
      return loadLog(false).then(function () { if (my !== st.seq) return; UI.clear(SEC); render();
      if (xdlg && xdlg.open) { if (byId(xdlg.dataset.budget)) openDetail(xdlg.dataset.budget); else xdlg.close(); }   // el detalle abierto también se actualiza
      });
    }).catch(function (e) {   // nunca se queda en «Cargando…»
      if (my !== st.seq) return;
      if (soft && st.loaded) { UI.toast.error('No se han podido actualizar los presupuestos.'); return; }
      UI.show(SEC, 'error', { error: 'carga', text: 'No se han podido cargar los presupuestos (' + String((e && e.message) || e) + '). Recarga la página; si sigue, revisa que estén publicados todos los archivos.', onAction: function (a) { if (a === 'retry') load(); } });
    });
  }

  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-bg-del],[data-bg-new],[data-bg-edit],[data-bg-view],[data-bg-detail],[data-bg-alerts-cfg],[data-bg-tab]'); if (!t) return;
    if (t.hasAttribute('data-bg-del')) { openDelete(t.dataset.bgDel); return; }
    if (t.hasAttribute('data-bg-tab')) { App.filters.set(SEC, 'vista', t.dataset.bgTab === 'comparativa' ? 'comparativa' : null); render(); var f = root.querySelector('[data-bg-tab="' + t.dataset.bgTab + '"]'); if (f) f.focus(); return; }
    if (t.hasAttribute('data-bg-alerts-cfg')) openCfg();
    else if (t.hasAttribute('data-bg-detail')) openDetail(t.dataset.bgDetail);
    else if (t.hasAttribute('data-bg-new')) open(null);
    else if (t.hasAttribute('data-bg-edit')) open(t.dataset.bgEdit);
    else { st.view = t.dataset.bgView; render(); var b = root.querySelector('[data-bg-view="' + st.view + '"]'); if (b) b.focus(); }
  });
  if (window.BudgetCompareView) window.BudgetCompareView.bind(root, function () { render(); });
  document.addEventListener('periodchange', function () { if (App.section() === SEC && st.loaded) { render(); loadLog(true); } });
  document.addEventListener('budgetalertschange', function (e) { if (App.section() === SEC && st.loaded) { (e.detail.fresh || []).forEach(function (a) { st.fresh[a.id] = true; }); loadLog(true); } });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(true); else st.fresh = {}; });
  ['movementschange', 'categorieschange', 'accountschange'].forEach(function (ev) { document.addEventListener(ev, function () { if (App.section() === SEC) load(true); }); });
  // Acceso desde Inicio: abre la sección y, con los datos cargados, el formulario «Nuevo presupuesto»
  window.BudgetsUI = { create: function () {
    if (window.App) App.go(SEC);
    return Promise.resolve(st.loaded ? null : load(true)).then(function () { open(null); });
  } };
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && window.App && App.section() === SEC && !st.seq) load(); });
})();
