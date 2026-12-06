/* Categorías (F8.1): sección «Categorías». Solo consulta: los dos grupos (gastos e ingresos) con su icono, color y número de movimientos.
   · Datos de Supabase: public.categories (RLS: solo las del usuario) y cuántos movimientos usa cada una (public.movements).
   · Antes de cargar crea las categorías iniciales que falten (Categories.ensure). No crea, edita ni borra nada más.
   · Reutiliza .card, .grid, .badge, .notice y los estados de F2.5. */
(function () {
  'use strict';
  var root = document.getElementById('categorias-root');
  var C = window.Categories, UI = window.UI;
  if (!root || !C || !UI) return;

  var SEC = 'categorias', PAGE = 1000, MAX_PAGES = 30;
  var st = { loaded: false, seq: 0 };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function cardHtml(c, uses) {
    var s = C.styleOf(c), n = uses[c.id] || 0;
    return '<article class="card item-card cat-card cat-' + s.color + '" aria-label="' + esc(c.name) + '"><div class="item-card__head"><span class="icon-box cat-box">' + icon(s.icon) + '</span>' +
      '<div class="item-card__title"><span class="item-card__name">' + esc(c.name) + '</span><span class="meta">' + (n ? count(n, 'movimiento', 'movimientos') : 'Sin movimientos') +
      (/^intereses bancarios$/i.test(String(c.name).trim()) && c.kind === 'ingreso' ? ' · intereses realmente cobrados' : '') + '</span></div></div></article>';
  }
  function groupHtml(kind, list, uses) {
    var title = kind === 'gasto' ? 'Categorías de gastos' : 'Categorías de ingresos';
    var meta = kind === 'gasto' ? 'Solo se pueden usar en gastos' : 'Solo se pueden usar en ingresos';
    return '<section class="fi-hist" aria-labelledby="cat-h-' + kind + '"><div class="chart__head"><h3 id="cat-h-' + kind + '">' + icon(kind === 'gasto' ? 'i-expense' : 'i-income', kind === 'gasto' ? 'icon--expense' : 'icon--income') + ' ' + title + '</h3><span class="meta">' + count(list.length, 'categoría', 'categorías') + ' · ' + meta + '</span></div>' +
      (list.length ? '<div class="grid grid--3">' + list.map(function (c) { return cardHtml(c, uses); }).join('') + '</div>' : '<p class="meta">No hay categorías en este grupo.</p>') + '</section>';
  }
  function render(cats, uses, ens) {
    var g = C.group(cats), dup = C.duplicates(cats), notes = '';
    if (ens && ens.missing) notes += '<p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>Falta ejecutar el SQL «F8.1-categorias» en Supabase: hasta entonces no se crean las categorías iniciales ni se guardan iconos y colores.</span></p>';
    if (dup.length) notes += '<p class="notice notice--info" role="status" style="margin:0">' + icon('i-info') + '<span>Hay categorías repetidas de antes (' + esc(dup.join(', ')) + '). Se conservan con sus movimientos; no se crearán más repetidas.</span></p>';
    if (g.other.length) notes += '<p class="notice notice--info" role="status" style="margin:0">' + icon('i-info') + '<span>' + count(g.other.length, 'categoría no pertenece', 'categorías no pertenecen') + ' a ningún grupo (' + esc(g.other.map(function (c) { return c.name; }).join(', ')) + ') y no se ofrece en los formularios.</span></p>';
    root.innerHTML = '<div class="fi-hist"><p class="meta" style="margin:0">Los ingresos y los gastos usan grupos de categorías distintos. Las transferencias entre tus cuentas no llevan categoría. «Intereses bancarios» es la categoría de los intereses realmente cobrados.</p>' +
      notes + groupHtml('gasto', g.gasto, uses) + groupHtml('ingreso', g.ingreso, uses) + '</div>';
  }

  /* ---------- Carga (solo lectura, salvo crear las iniciales que falten) ---------- */
  function usage(c) {
    var out = {};
    function page(n) {
      return c.from('movements').select('category_id').not('category_id', 'is', null).range(n * PAGE, n * PAGE + PAGE - 1).then(function (r) {
        if (r.error) throw r.error;
        (r.data || []).forEach(function (x) { out[x.category_id] = (out[x.category_id] || 0) + 1; });
        if ((r.data || []).length === PAGE && n + 1 < MAX_PAGES) return page(n + 1);
      });
    }
    return page(0).then(function () { return out; });
  }
  function load(soft) {
    var my = ++st.seq;
    if (!soft || !st.loaded) UI.show(SEC, 'loading', { label: 'Cargando categorías…' });
    var c = window.Supa && window.Supa.client;
    if (!c) { UI.show(SEC, 'error', { error: 'carga' }); return Promise.resolve(); }
    return C.ensure().then(function (ens) {
      return Promise.all([c.from('categories').select('*').order('name', { ascending: true }), usage(c)]).then(function (r) {
        if (my !== st.seq) return;
        if (r[0].error) throw r[0].error;
        st.loaded = true; UI.clear(SEC); render(r[0].data || [], r[1], ens);
      });
    }).catch(function (e) {
      if (my !== st.seq) return;
      var net = window.Supa && window.Supa.errorKind && window.Supa.errorKind(e) === 'conexion';
      UI.show(SEC, 'error', { error: net ? 'conexion' : 'carga', onAction: function (a) { if (a === 'retry') load(); } });
    });
  }

  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(true); });
  document.addEventListener('movementschange', function () { if (window.App && App.section() === SEC) load(true); });
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && window.App && App.section() === SEC && !st.seq) load(); });
})();
