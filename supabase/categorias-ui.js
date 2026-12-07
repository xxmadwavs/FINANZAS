/* Categorías (F8.1 + F8.2): sección «Categorías». Consulta y gestión de las categorías de gastos e ingresos.
   · Crear (nombre, grupo, icono, color), editar (nombre, icono, color), archivar, restaurar y eliminar. Reglas en window.Categories y en Supabase.
   · Eliminar solo si la categoría no tiene movimientos; si los tiene, se ofrece archivarla. Nunca deja movimientos sin categoría.
   · Las archivadas se consultan aparte en cada grupo y se pueden restaurar. Los movimientos antiguos siguen mostrando su categoría.
   · «Intereses bancarios» (la de los intereses cobrados) solo permite cambiar icono y color.
   · Reutiliza .card, .grid, .modal, .field, .segmented, .badge, .notice y los estados de F2.5. */
(function () {
  'use strict';
  var root = document.getElementById('categorias-root');
  var C = window.Categories, UI = window.UI;
  if (!root || !C || !UI) return;

  var SEC = 'categorias';
  var st = { loaded: false, seq: 0, cats: [], uses: {}, ens: null, busy: false, openArchived: {} }, dlg = null, xdlg = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function byId(id) { return st.cats.filter(function (c) { return c.id === id; })[0] || null; }
  function setError(el, msg) {
    var host = el.closest('.field') || el, id = el.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { el.removeAttribute('aria-invalid'); return; }
    el.setAttribute('aria-invalid', 'true');
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg); host.appendChild(s);
  }

  /* ---------- Listado ---------- */
  function actionBtn(attr, id, ic, label, name) {
    return '<button type="button" class="btn btn--icon btn--ghost btn--sm" ' + attr + '="' + esc(id) + '" aria-label="' + esc(label + ' «' + name + '»') + '" title="' + esc(label) + '">' + icon(ic) + '</button>';
  }
  function cardHtml(c) {
    var s = C.styleOf(c), n = st.uses[c.id] || 0, prot = C.isProtected(c), arch = !!c.is_archived;
    var acts = arch ? '<button type="button" class="btn btn--secondary btn--sm" data-cat-restore="' + esc(c.id) + '">' + icon('i-restore') + '<span class="btn__label">Restaurar</span></button>'
      : actionBtn('data-cat-edit', c.id, 'i-edit', 'Editar', c.name) + (prot ? '' : actionBtn('data-cat-archive', c.id, 'i-archive', 'Archivar', c.name) + actionBtn('data-cat-delete', c.id, 'i-delete', 'Eliminar', c.name));
    return '<article class="card item-card cat-card cat-' + s.color + (arch ? ' cat-card--archived' : '') + '" aria-label="' + esc(c.name) + '"><div class="item-card__head"><span class="icon-box cat-box">' + icon(s.icon) + '</span>' +
      '<div class="item-card__title"><span class="item-card__name">' + esc(c.name) + '</span><span class="meta">' + (n ? count(n, 'movimiento', 'movimientos') : 'Sin movimientos') +
      (prot ? ' · intereses realmente cobrados' : '') + '</span></div><span class="cat-actions">' + acts + '</span></div></article>';
  }
  function groupHtml(kind) {
    var all = C.group(st.cats)[kind], list = all.filter(function (c) { return !c.is_archived; }), arch = all.filter(function (c) { return c.is_archived; });
    var title = kind === 'gasto' ? 'Categorías de gastos' : 'Categorías de ingresos';
    return '<section class="fi-hist" aria-labelledby="cat-h-' + kind + '"><div class="chart__head"><h3 id="cat-h-' + kind + '">' + icon(kind === 'gasto' ? 'i-expense' : 'i-income', kind === 'gasto' ? 'icon--expense' : 'icon--income') + ' ' + title + '</h3>' +
      '<span class="mv-bar"><span class="meta">' + count(list.length, 'activa', 'activas') + (arch.length ? ' · ' + count(arch.length, 'archivada', 'archivadas') : '') + '</span>' +
      '<button type="button" class="btn btn--secondary btn--sm" data-cat-new="' + kind + '">' + icon('i-plus') + '<span class="btn__label">Nueva</span></button></span></div>' +
      (list.length ? '<div class="grid grid--3">' + list.map(cardHtml).join('') + '</div>' : '<p class="meta">No hay categorías activas en este grupo.</p>') +
      (arch.length ? '<details class="cat-archived"' + (st.openArchived[kind] ? ' open' : '') + ' data-cat-arch="' + kind + '"><summary>Archivadas (' + arch.length + ') · no se ofrecen en movimientos nuevos</summary>' +
        '<div class="grid grid--3">' + arch.map(cardHtml).join('') + '</div></details>' : '') + '</section>';
  }
  function render() {
    var g = C.group(st.cats), dup = C.duplicates(st.cats), notes = '';
    if (st.ens && st.ens.missing) notes += '<p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>Falta ejecutar el SQL «F8.1-categorias» (y «F8.2-gestion-categorias») en Supabase.</span></p>';
    if (dup.length) notes += '<p class="notice notice--info" role="status" style="margin:0">' + icon('i-info') + '<span>Hay categorías repetidas de antes (' + esc(dup.join(', ')) + '). Puedes archivar o eliminar la que sobre.</span></p>';
    if (g.other.length) notes += '<p class="notice notice--info" role="status" style="margin:0">' + icon('i-info') + '<span>' + count(g.other.length, 'categoría no pertenece', 'categorías no pertenecen') + ' a ningún grupo (' + esc(g.other.map(function (c) { return c.name; }).join(', ')) + ') y no se ofrece en los formularios.</span></p>';
    root.innerHTML = '<div class="fi-hist"><p class="meta" style="margin:0">Los ingresos y los gastos usan grupos de categorías distintos. Las transferencias entre tus cuentas no llevan categoría. Si cambias el nombre, el icono o el color de una categoría, se ve en todos sus movimientos.</p>' +
      notes + groupHtml('gasto') + groupHtml('ingreso') + '</div>';
  }

  /* ---------- Crear / editar ---------- */
  function build() {
    dlg = document.createElement('dialog'); dlg.className = 'modal'; dlg.id = 'cat-dlg'; dlg.setAttribute('aria-labelledby', 'cat-dlg-t');
    dlg.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="cat-dlg-t"></h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><div class="field" id="cat-kind-f"><span class="label">Grupo</span><div class="segmented" role="group" aria-label="Grupo" id="cat-kind"><button type="button" data-kind="gasto">Gastos</button><button type="button" data-kind="ingreso">Ingresos</button></div>' +
      '<span class="field__hint" id="cat-kind-h"></span></div>' +
      '<div class="field field--required"><label class="label" for="cat-name">Nombre</label><input class="input" id="cat-name" maxlength="' + C.NAME_MAX + '" autocomplete="off"><span class="field__hint" id="cat-name-h"></span></div>' +
      '<fieldset class="field" id="cat-icon" style="border:0;margin:0;padding:0"><legend class="label">Icono</legend><div class="cat-picker" role="radiogroup" aria-label="Icono">' +
        C.ICONS.map(function (x) { return '<label class="cat-opt" title="' + esc(x[1]) + '"><input type="radio" name="cat-icon" value="' + x[0] + '" aria-label="' + esc(x[1]) + '">' + icon(x[0]) + '</label>'; }).join('') + '</div></fieldset>' +
      '<fieldset class="field" id="cat-color" style="border:0;margin:0;padding:0"><legend class="label">Color</legend><div class="cat-picker cat-picker--colors" role="radiogroup" aria-label="Color">' +
        C.COLORS.map(function (k) { return '<label class="cat-opt cat-' + k + '" title="' + C.COLOR_LABEL[k] + '"><input type="radio" name="cat-color" value="' + k + '" aria-label="' + C.COLOR_LABEL[k] + '"><span class="cat-dot" aria-hidden="true"></span></label>'; }).join('') + '</div></fieldset>' +
      '<div class="field"><span class="label">Vista previa</span><span id="cat-prev"></span></div></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="cat-save">Guardar</button></div></form>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg || e.target.closest('[data-close]')) { dlg.close(); return; }
      var k = e.target.closest('[data-kind]'); if (k && !dlg.dataset.edit) { dlg.dataset.kind = k.dataset.kind; sync(); }
    });
    dlg.addEventListener('input', function (e) { if (e.target.id === 'cat-name') setError(e.target, ''); sync(); });
    dlg.addEventListener('change', function () { setError($('cat-icon'), ''); setError($('cat-color'), ''); sync(); });
    dlg.querySelector('form').addEventListener('submit', submit);
  }
  function picked(name) { var x = dlg.querySelector('input[name="' + name + '"]:checked'); return x ? x.value : ''; }
  function sync() {
    var k = dlg.dataset.kind, ed = dlg.dataset.edit ? byId(dlg.dataset.edit) : null;
    Array.prototype.forEach.call(dlg.querySelectorAll('[data-kind]'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.kind === k)); b.disabled = !!ed; });
    $('cat-kind-h').textContent = ed ? 'El grupo no se puede cambiar: así sus movimientos no mezclan ingresos y gastos.' : k === 'gasto' ? 'Solo se podrá usar en gastos.' : 'Solo se podrá usar en ingresos.';
    var name = $('cat-name').value.trim() || 'Nombre de la categoría', ic = picked('cat-icon') || 'cat-tag', co = picked('cat-color') || 'gray';
    $('cat-prev').innerHTML = '<span class="cat-chip cat-' + co + '">' + icon(ic) + '<span>' + esc(name) + '</span></span>';
  }
  function open(kind, id) {
    if (st.busy) return;
    var ed = id ? byId(id) : null;
    if (id && !ed) return;
    if (!dlg) build();
    dlg.dataset.edit = ed ? ed.id : ''; dlg.dataset.kind = ed ? ed.kind : kind === 'ingreso' ? 'ingreso' : 'gasto';
    var s = C.styleOf(ed || { kind: dlg.dataset.kind });
    $('cat-dlg-t').textContent = ed ? 'Editar categoría' : 'Nueva categoría';
    $('cat-name').value = ed ? ed.name : ''; $('cat-name').disabled = !!(ed && C.isProtected(ed));
    $('cat-name-h').textContent = ed && C.isProtected(ed) ? 'La usan los intereses cobrados: solo se cambian el icono y el color.' : ed && st.uses[ed.id] ? 'El nuevo nombre se verá en sus ' + count(st.uses[ed.id], 'movimiento', 'movimientos') + '.' : '';
    Array.prototype.forEach.call(dlg.querySelectorAll('input[name="cat-icon"]'), function (r) { r.checked = r.value === s.icon; });
    Array.prototype.forEach.call(dlg.querySelectorAll('input[name="cat-color"]'), function (r) { r.checked = r.value === s.color; });
    ['cat-name', 'cat-icon', 'cat-color', 'cat-kind-f'].forEach(function (k) { setError($(k), ''); });
    $('cat-save').textContent = ed ? 'Guardar cambios' : 'Crear categoría';
    sync();
    if (!dlg.open) dlg.showModal();
    ($('cat-name').disabled ? dlg.querySelector('input[name="cat-icon"]:checked') : $('cat-name')).focus();
  }
  function submit(e) {
    e.preventDefault();
    if (st.busy) return;
    var ed = dlg.dataset.edit ? byId(dlg.dataset.edit) : null;
    var v = C.validate({ name: $('cat-name').value, kind: dlg.dataset.kind, icon: picked('cat-icon'), color: picked('cat-color') }, st.cats, ed);
    var map = { name: 'cat-name', icon: 'cat-icon', color: 'cat-color', kind: 'cat-kind-f' }, first = null;
    Object.keys(map).forEach(function (k) { setError($(map[k]), v.errors[k] || ''); if (v.errors[k] && !first) first = $(map[k]); });
    if (!v.ok) { (first.querySelector && first.querySelector('input') || first).focus(); return; }
    var btn = $('cat-save'), label = btn.textContent; st.busy = true; btn.disabled = true; btn.textContent = 'Guardando…';
    (ed ? C.update(ed.id, v.values) : C.create(v.values)).then(function (r) {
      st.busy = false; btn.disabled = false; btn.textContent = label;
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close();
      UI.toast('success', ed ? 'Categoría «' + v.values.name + '» actualizada.' : 'Categoría «' + v.values.name + '» creada.');
      changed();
    });
  }

  /* ---------- Archivar, restaurar, eliminar ---------- */
  function setArchived(id, archived) {
    var c = byId(id); if (!c || st.busy) return;
    st.busy = true;
    C.setArchived(id, archived).then(function (r) {
      st.busy = false;
      if (!r.ok) { UI.toast.error(r.message); return; }
      if (xdlg && xdlg.open) xdlg.close();
      if (archived) st.openArchived[c.kind] = true;
      UI.toast('success', archived ? '«' + c.name + '» archivada. Sus movimientos la conservan; ya no se ofrece en movimientos nuevos.' : '«' + c.name + '» restaurada.');
      changed();
    });
  }
  function askDelete(id) {
    var c = byId(id); if (!c || st.busy) return;
    var n = st.uses[c.id] || 0;
    if (!xdlg) {
      xdlg = document.createElement('dialog'); xdlg.className = 'modal'; xdlg.id = 'cat-del'; xdlg.setAttribute('aria-labelledby', 'cat-del-t');
      document.body.appendChild(xdlg);
      xdlg.addEventListener('click', function (e) {
        if (e.target === xdlg || e.target.closest('[data-close]')) { xdlg.close(); return; }
        var a = e.target.closest('[data-del-archive]'); if (a) { setArchived(a.dataset.delArchive, true); return; }
        var d = e.target.closest('[data-del-ok]'); if (!d || st.busy) return;
        st.busy = true; d.disabled = true;
        C.remove(d.dataset.delOk).then(function (r) {
          st.busy = false; d.disabled = false;
          if (!r.ok) { UI.toast.error(r.message); return; }
          xdlg.close(); UI.toast('success', 'Categoría eliminada.'); changed();
        });
      });
    }
    var head = '<div class="modal__head"><h3 class="modal__title" id="cat-del-t">Eliminar «' + esc(c.name) + '»</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>';
    xdlg.innerHTML = head + (n
      ? '<div class="modal__body"><p>No se puede eliminar: la usan <b>' + count(n, 'movimiento', 'movimientos') + '</b>. Si se eliminara, esos movimientos se quedarían sin categoría.</p>' +
        '<p class="meta">Puedes <b>archivarla</b>: sus movimientos la conservan, deja de ofrecerse en movimientos nuevos y podrás restaurarla cuando quieras.</p></div>' +
        '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="button" class="btn btn--primary" data-del-archive="' + esc(c.id) + '">' + icon('i-archive') + '<span class="btn__label">Archivar</span></button></div>'
      : '<div class="modal__body"><p>Ningún movimiento usa esta categoría. Se eliminará definitivamente.</p></div>' +
        '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="button" class="btn btn--danger" data-del-ok="' + esc(c.id) + '">' + icon('i-delete') + '<span class="btn__label">Eliminar</span></button></div>');
    if (!xdlg.open) xdlg.showModal();
  }
  function changed() { document.dispatchEvent(new CustomEvent('categorieschange')); load(true); }

  /* ---------- Carga ---------- */
  function load(soft) {
    var my = ++st.seq;
    if (!soft || !st.loaded) UI.show(SEC, 'loading', { label: 'Cargando categorías…' });
    return C.ensure().then(function (ens) {
      return Promise.all([C.list(), C.usage()]).then(function (r) {
        if (my !== st.seq) return;
        var bad = !r[0].ok ? r[0] : !r[1].ok ? r[1] : null;
        if (bad) { if (soft && st.loaded) { UI.toast.error(bad.message); return; } UI.show(SEC, 'error', { error: bad.network ? 'conexion' : 'carga', onAction: function (a) { if (a === 'retry') load(); } }); return; }
        st.cats = r[0].data; st.uses = r[1].data; st.ens = ens; st.loaded = true; UI.clear(SEC); render();
      });
    });
  }

  root.addEventListener('click', function (e) {
    var t = e.target.closest('[data-cat-new],[data-cat-edit],[data-cat-archive],[data-cat-restore],[data-cat-delete]'); if (!t) return;
    if (t.hasAttribute('data-cat-new')) open(t.dataset.catNew);
    else if (t.hasAttribute('data-cat-edit')) open(null, t.dataset.catEdit);
    else if (t.hasAttribute('data-cat-archive')) setArchived(t.dataset.catArchive, true);
    else if (t.hasAttribute('data-cat-restore')) setArchived(t.dataset.catRestore, false);
    else askDelete(t.dataset.catDelete);
  });
  root.addEventListener('toggle', function (e) { if (e.target.dataset && e.target.dataset.catArch) st.openArchived[e.target.dataset.catArch] = e.target.open; }, true);
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(true); });
  document.addEventListener('movementschange', function () { if (window.App && App.section() === SEC) load(true); });
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && window.App && App.section() === SEC && !st.seq) load(); });
})();
