/* Estados generales (F2.5): carga, error, vacío y mensajes de confirmación.
   Solo genera marcado con los componentes de F1 (.empty, .notice, .toast, .loading, .spinner, .skeleton, .card, .btn).
   No hay datos, Supabase ni cálculos aquí: las secciones pedirán el estado que necesiten. */
(function (global) {
  'use strict';

  var handlers = {};   // acciones de estado registradas por sección (opcional)

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function merge(a, b) { var r = {}, k; for (k in a) r[k] = a[k]; for (k in b) if (b[k] !== undefined) r[k] = b[k]; return r; }

  /* ---------- Catálogo de mensajes ---------- */
  var EMPTY = {
    movimientos:  { icon: 'i-movements', title: 'Sin movimientos',          text: 'Los movimientos que registres aparecerán aquí.' },
    cuentas:      { icon: 'i-accounts',  title: 'Sin cuentas',              text: 'Las cuentas que añadas aparecerán aquí.' },
    objetivos:    { icon: 'i-goals',     title: 'Sin objetivos',            text: 'Los objetivos de ahorro que crees aparecerán aquí.' },
    presupuestos: { icon: 'i-budget',    title: 'Sin presupuestos',         text: 'Los presupuestos que definas aparecerán aquí.' },
    informes:     { icon: 'i-reports',   title: 'Sin informes disponibles', text: 'Los informes se mostrarán cuando haya datos suficientes.' },
    resultados:   { icon: 'i-search',    title: 'Sin resultados',           text: 'No hay coincidencias. Prueba con otros términos o quita los filtros.' }
  };
  var ERRORS = {
    carga:    { icon: 'i-error',   title: 'No se ha podido cargar la información', text: 'Ha ocurrido un problema al obtener los datos. Inténtalo de nuevo.', retry: true },
    conexion: { icon: 'i-warning', title: 'Sin conexión',                          text: 'No se pueden cargar los datos. Comprueba tu conexión e inténtalo de nuevo.', retry: true },
    seccion:  { icon: 'i-error',   title: 'No se puede abrir esta sección',        text: 'No está disponible en este momento. Puedes volver a Inicio e intentarlo más tarde.', retry: true, home: true }
  };
  var PAGE_ERRORS = {
    general:          { icon: 'i-error',   title: 'Algo no ha ido bien',   text: 'Ha ocurrido un error inesperado. Vuelve a Inicio o inténtalo de nuevo.', retry: true },
    'no-encontrada':  { icon: 'i-search',  title: 'Página no encontrada',  text: 'La dirección que buscas no existe o se ha movido.', retry: false },
    conexion:         { icon: 'i-warning', title: 'Sin conexión',          text: 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.', retry: true },
    acceso:           { icon: 'i-error',   title: 'No se puede acceder',   text: 'No tienes acceso a esta página o no está disponible en este momento.', retry: false }
  };

  /* ---------- Marcado de los estados ---------- */
  function button(action, label, tag, href) {
    return tag === 'a'
      ? '<a class="btn btn--secondary btn--sm" href="' + esc(href) + '">' + esc(label) + '</a>'
      : '<button type="button" class="btn btn--secondary btn--sm" data-state-action="' + esc(action) + '">' + esc(label) + '</button>';
  }

  function html(kind, o) {
    o = o || {};
    if (kind === 'loading') {
      var label = o.label || 'Cargando…';
      if (o.variant === 'skeleton') {
        return '<div class="card" aria-busy="true"><span class="skeleton skeleton--w40" aria-hidden="true"></span><span class="skeleton skeleton--lg" aria-hidden="true"></span><span class="skeleton skeleton--w70" aria-hidden="true"></span><span class="visually-hidden" role="status">' + esc(label) + '</span></div>';
      }
      return '<div class="card" aria-busy="true"><div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>' + esc(label) + '</div></div>';
    }
    var btns = [], d;
    if (kind === 'empty') {
      d = merge(EMPTY[o.empty] || {}, o);
      if (o.action) btns.push(o.action.href ? button('', o.action.label, 'a', o.action.href) : button(o.action.id || 'action', o.action.label));
      return '<div class="empty empty--compact">' + icon(d.icon || 'i-info', 'icon--xl') + '<h3>' + esc(d.title || 'Sin datos') + '</h3><p>' + esc(d.text || '') + '</p>' +
        (btns.length ? '<div class="form-actions">' + btns.join('') + '</div>' : '') + '</div>';
    }
    if (kind === 'error') {
      d = merge(ERRORS[o.error] || ERRORS.carga, o);
      if (d.retry) btns.push(button('retry', 'Reintentar'));
      if (d.home) btns.push(button('', 'Volver a Inicio', 'a', '#inicio'));
      return '<div class="empty empty--compact" role="alert">' + icon(d.icon, 'icon--xl') + '<h3>' + esc(d.title) + '</h3><p>' + esc(d.text) + '</p>' +
        (btns.length ? '<div class="form-actions">' + btns.join('') + '</div>' : '') + '</div>';
    }
    return '';
  }

  function render(el, kind, o) { el.innerHTML = html(kind, o); return el; }

  /* ---------- Estados dentro de una sección ----------
     show(sección, 'loading' | 'empty' | 'error', opciones) sustituye el contenido de la sección por el estado.
     clear(sección) lo retira y devuelve el contenido. */
  function sectionEl(id) { return document.querySelector('[data-section="' + id + '"]'); }
  function hostOf(s, create) {
    var host = null;
    Array.prototype.forEach.call(s.children, function (c) { if (c.hasAttribute('data-state')) host = c; });
    if (!host && create) { host = document.createElement('div'); host.setAttribute('data-state', ''); host.hidden = true; s.insertBefore(host, s.firstChild); }
    return host;
  }

  function show(id, kind, o) {
    var s = sectionEl(id); if (!s) return false;
    o = merge({}, o);
    if (id === 'inicio') o.home = false;   // ya estás en Inicio
    var host = hostOf(s, true);
    Array.prototype.forEach.call(s.children, function (c) {
      if (c !== host && !c.hidden) { c.hidden = true; c.setAttribute('data-hid-by-state', ''); }
    });
    render(host, kind, o);
    host.setAttribute('data-kind', kind);
    host.hidden = false;
    if (typeof o.onAction === 'function') handlers[id] = o.onAction; else delete handlers[id];
    return true;
  }

  function clear(id) {
    var s = sectionEl(id); if (!s) return false;
    var host = hostOf(s, false);
    if (host) { host.hidden = true; host.innerHTML = ''; host.removeAttribute('data-kind'); }
    Array.prototype.forEach.call(s.children, function (c) {
      if (c.hasAttribute('data-hid-by-state')) { c.hidden = false; c.removeAttribute('data-hid-by-state'); }
    });
    delete handlers[id];
    return true;
  }

  function stateOf(id) { var s = sectionEl(id), h = s && hostOf(s, false); return h && !h.hidden ? h.getAttribute('data-kind') : null; }

  // Botones de los estados: «Reintentar» y las acciones opcionales. Cada sección escucha 'stateaction' o registra onAction.
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-state-action]') : null;
    if (!b) return;
    var s = b.closest('[data-section]'), section = s ? s.dataset.section : null, action = b.getAttribute('data-state-action');
    if (section && typeof handlers[section] === 'function') handlers[section](action);
    document.dispatchEvent(new CustomEvent('stateaction', { detail: { section: section, action: action } }));
  });

  /* ---------- Mensajes flotantes (confirmación, aviso, error) ---------- */
  var TOAST_ICON = { success: 'i-check', warning: 'i-warning', error: 'i-error', info: 'i-info' };
  var region = null;
  function getRegion() {
    if (region && document.body.contains(region)) return region;
    region = document.createElement('div');
    region.className = 'toast-region';
    region.setAttribute('role', 'region');
    region.setAttribute('aria-label', 'Mensajes');
    document.body.appendChild(region);
    return region;
  }

  function dismiss(t) { if (t && t.parentNode) { clearTimeout(t._timer); t.parentNode.removeChild(t); } }

  function toast(type, message, o) {
    o = o || {};
    if (!TOAST_ICON[type]) type = 'info';
    var r = getRegion(), existing = null;
    Array.prototype.forEach.call(r.children, function (c) { if (c._key === type + '|' + message) existing = c; });
    if (existing) return existing;   // el mismo mensaje no se apila

    var t = document.createElement('div');
    t.className = 'notice notice--' + type + ' toast';
    t.setAttribute('role', type === 'error' ? 'alert' : 'status');
    t._key = type + '|' + message;
    t.innerHTML = icon(TOAST_ICON[type]) + '<span>' + (o.title ? '<span class="notice__title">' + esc(o.title) + '</span>' : '') + esc(message) + '</span>' +
      '<button type="button" class="btn btn--icon btn--ghost btn--sm notice__close" aria-label="Cerrar mensaje">' + icon('i-close') + '</button>';
    t.querySelector('.notice__close').addEventListener('click', function () { dismiss(t); });

    // Éxito y avisos se cierran solos (se pausan con el puntero o el foco); los errores esperan a que se cierren
    var ms = o.duration !== undefined ? o.duration : (type === 'error' ? 0 : type === 'warning' ? 7000 : 4000);
    function start() { clearTimeout(t._timer); if (ms > 0) t._timer = setTimeout(function () { dismiss(t); }, ms); }
    function stop() { clearTimeout(t._timer); }
    t.addEventListener('mouseenter', stop); t.addEventListener('mouseleave', start);
    t.addEventListener('focusin', stop); t.addEventListener('focusout', start);

    while (r.children.length >= 3) dismiss(r.firstChild);   // como mucho tres a la vez
    r.appendChild(t);
    start();
    return t;
  }
  toast.saved     = function (o) { return toast('success', 'Cambios guardados.', o); };
  toast.completed = function (o) { return toast('success', 'Operación completada.', o); };
  toast.done      = function (o) { return toast('success', 'Acción realizada correctamente.', o); };
  toast.error     = function (message, o) { return toast('error', message || 'No se ha podido completar la acción. Inténtalo de nuevo.', o); };
  toast.warning   = function (message, o) { return toast('warning', message, o); };
  toast.info      = function (message, o) { return toast('info', message, o); };

  /* ---------- Conexión: avisa al perderla y al recuperarla ---------- */
  function watchConnection() {
    if (document.getElementById('netbar')) return;   // la app tiene su propio aviso de conexión (conexion-ui.js)
    var offline = null;
    function lost() { if (offline && offline.parentNode) return; offline = toast('warning', 'Es posible que algunos datos no se actualicen hasta que se recupere.', { title: 'Sin conexión', duration: 0 }); }
    function back() { if (offline) { dismiss(offline); offline = null; toast('success', 'Conexión recuperada.'); } }
    window.addEventListener('offline', lost);
    window.addEventListener('online', back);
    if (navigator.onLine === false) lost();
  }

  global.UI = { html: html, render: render, show: show, clear: clear, stateOf: stateOf, toast: toast, dismiss: dismiss, watchConnection: watchConnection, catalog: { empty: EMPTY, error: ERRORS, page: PAGE_ERRORS } };
})(window);
