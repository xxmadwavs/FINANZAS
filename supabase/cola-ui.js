/* Movimientos sin enviar · pantalla (usa window.SyncQueue de cola.js y el evento 'queuechange').
   · Movimientos: bloque «Movimientos sin enviar» encima del historial, aparte de lo guardado en Supabase (no suma en nada).
   · Ventana de detalle: cada operación con su estado (Sin enviar · Enviando · Enviado · Error · Revisar), el detalle del error y sus acciones:
     Reintentar, Enviar igualmente (solo posible duplicado) y Descartar (borra la operación de ESTE dispositivo; nunca toca Supabase).
   · Ajustes → «Este dispositivo»: versión de la app, copia para usar sin conexión, movimientos sin enviar y borrar la copia local
     (la cola se conserva). */
(function () {
  'use strict';
  var Q = window.SyncQueue, UI = window.UI;
  if (!Q || !UI) return;
  var root = document.getElementById('cola-root');
  var NBSP = ' ', dlg = null, items = [], armed = {};
  var LABEL = { pendiente: 'Sin enviar', enviando: 'Enviando…', sincronizado: 'Enviado', error: 'Error', conflicto: 'Revisar' };
  var BADGE = { pendiente: 'badge--pending', enviando: 'badge--secondary', sincronizado: 'badge--positive', error: 'badge--negative', conflicto: 'badge--warning' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { var p = Math.abs(Number(n) || 0).toFixed(2).split('.'); return p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1] + NBSP + '€'; }
  function day(iso) { var p = String(iso || '').split('-'); return p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }
  function when(t) { return t ? new Date(t).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; }
  function icon(id) { return '<svg class="icon" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function what(x) {
    var p = x.p;
    if (!p) return '<span class="cola-row__title">Movimiento no disponible</span>';
    return '<span class="cola-row__title">' + (p.type === 'gasto' ? 'Gasto' : 'Ingreso') + ' · <span class="amount amount--xs">' + (p.type === 'gasto' ? '−' : '+') + money(p.amount) + '</span></span>' +
      '<span class="meta">' + esc(day(p.date)) + (p.accountName ? ' · ' + esc(p.accountName) : '') + (p.categoryName ? ' · ' + esc(p.categoryName) : '') + (p.description ? ' · «' + esc(p.description) + '»' : '') + '</span>';
  }
  function badge(st) { return '<span class="badge ' + BADGE[st] + '">' + LABEL[st] + '</span>'; }

  /* ---------- Bloque en Movimientos ---------- */
  function renderBlock(c) {
    if (!root) return;
    var open = items.filter(function (x) { return x.state !== 'sincronizado'; });
    root.hidden = !open.length;
    if (!open.length) { root.innerHTML = ''; return; }
    var parts = [];
    if (c.pendiente + c.enviando) parts.push((c.pendiente + c.enviando) + ' sin enviar');
    if (c.error) parts.push(c.error + ' con error');
    if (c.conflicto) parts.push(c.conflicto + ' por revisar');
    root.innerHTML = '<section class="card cola-block" aria-labelledby="cola-block-t">' +
      '<div class="cola-block__head"><h3 class="cola-block__title" id="cola-block-t">Movimientos sin enviar</h3><span class="meta">' + esc(parts.join(' · ')) + '</span></div>' +
      '<p class="meta">Están guardados solo en este dispositivo. No cuentan en saldos, tarjetas, informes ni presupuestos hasta que Supabase los confirme.</p>' +
      '<ul class="cola-list">' + open.slice(0, 5).map(function (x) { return '<li class="cola-row"><span class="cola-row__main">' + what(x) + '</span>' + badge(x.state) + '</li>'; }).join('') + '</ul>' +
      '<div><button type="button" class="btn btn--secondary btn--sm" data-cola-open>' + (open.length > 5 ? 'Ver los ' + open.length : 'Ver detalles') + '</button></div></section>';
  }

  /* ---------- Ventana de detalle ---------- */
  function ensureDialog() {
    if (dlg) return dlg;
    dlg = document.createElement('dialog');
    dlg.className = 'modal modal--wide'; dlg.id = 'cola-dlg'; dlg.setAttribute('aria-labelledby', 'cola-dlg-t');
    dlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="cola-dlg-t">Movimientos sin enviar</h3>' +
      '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body" id="cola-dlg-body"></div>' +
      '<div class="modal__foot"><span class="meta" id="cola-dlg-net"></span><button type="button" class="btn btn--primary" id="cola-send">Enviar ahora</button></div>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', onClick);
    return dlg;
  }
  function row(x) {
    var e = x.error, acts = [];
    if (x.state === 'pendiente' || x.state === 'error' || x.state === 'conflicto') {
      if (x.state !== 'pendiente') acts.push('<button type="button" class="btn btn--secondary btn--sm" data-retry="' + esc(x.id) + '">Reintentar</button>');
      if (x.state === 'conflicto' && e && e.canForce) acts.push('<button type="button" class="btn btn--secondary btn--sm" data-force="' + esc(x.id) + '">Enviar igualmente</button>');
      acts.push('<button type="button" class="btn btn--ghost btn--sm" data-discard="' + esc(x.id) + '">' + (armed[x.id] ? 'Confirmar: descartar' : 'Descartar') + '</button>');
    }
    var detail = x.state === 'sincronizado' ? '<span class="meta">Enviado ' + esc(when(x.syncedAt)) + '. Ya está en Supabase.</span>'
      : '<span class="meta">Guardado ' + esc(when(x.createdAt)) + (x.attempts ? ' · ' + x.attempts + (x.attempts === 1 ? ' intento' : ' intentos') : '') + '</span>';
    var err = e && x.state !== 'sincronizado' && e.message
      ? '<details class="cola-err"' + (x.state === 'pendiente' ? '' : ' open') + '><summary>' + (x.state === 'conflicto' ? 'Qué hay que revisar' : 'Detalle') + '</summary><p>' + esc(e.message) + '</p>' +
        (e.code || e.kind ? '<p class="meta">Código: ' + esc([e.kind, e.code].filter(Boolean).join(' · ')) + (e.at ? ' · ' + esc(when(e.at)) : '') + '</p>' : '') + '</details>' : '';
    return '<li class="cola-item cola-item--' + x.state + '"><div class="cola-row"><span class="cola-row__main">' + what(x) + detail + '</span>' + badge(x.state) + '</div>' + err +
      (acts.length ? '<div class="cola-actions">' + acts.join('') + '</div>' : '') + '</li>';
  }
  function renderDialog() {
    if (!dlg) return;
    var open = items.filter(function (x) { return x.state !== 'sincronizado'; }), done = items.filter(function (x) { return x.state === 'sincronizado'; });
    var html = '<p class="meta">Se guardan solo en este dispositivo hasta que Supabase confirma cada uno. Cada movimiento tiene un identificador propio: aunque se reintente, nunca se registra dos veces.</p>';
    html += open.length ? '<ul class="cola-items">' + open.map(row).join('') + '</ul>' : '<p class="cola-empty">No hay movimientos sin enviar.</p>';
    if (done.length) html += '<h4 class="cola-sub">Enviados en los últimos 7 días</h4><ul class="cola-items">' + done.map(row).join('') + '</ul>';
    document.getElementById('cola-dlg-body').innerHTML = html;
    var online = navigator.onLine !== false, send = document.getElementById('cola-send');
    send.hidden = !open.some(function (x) { return x.state === 'pendiente'; });
    send.disabled = !online;
    document.getElementById('cola-dlg-net').textContent = online ? '' : 'Sin conexión: se enviarán solos cuando vuelva.';
  }
  function openDialog() { ensureDialog(); renderDialog(); if (!dlg.open) dlg.showModal(); }

  function onClick(e) {
    var t = e.target;
    if (t === dlg || t.closest('[data-close]')) { dlg.close(); return; }
    var b = t.closest('button');
    if (!b) return;
    if (b.id === 'cola-send') { b.disabled = true; b.textContent = 'Enviando…'; Q.flush().then(function (r) { b.textContent = 'Enviar ahora'; result(r); }); return; }
    if (b.dataset.retry) { b.disabled = true; Q.retry(b.dataset.retry).then(function () { return Q.count(); }).then(function () { refresh(); }); return; }
    if (b.dataset.force) { b.disabled = true; Q.retry(b.dataset.force, { force: true }).then(refresh); return; }
    if (b.dataset.discard) {
      var id = b.dataset.discard;
      if (!armed[id]) { armed[id] = true; renderDialog(); setTimeout(function () { delete armed[id]; renderDialog(); }, 5000); return; }
      delete armed[id];
      Q.discard(id).then(function (ok) { UI.toast(ok ? 'success' : 'error', ok ? 'Movimiento descartado. No se ha enviado a Supabase.' : 'No se ha podido descartar.'); refresh(); });
    }
  }
  function result(r) {
    refresh();
    if (r && r.sent) UI.toast('success', r.sent === 1 ? '1 movimiento enviado a Supabase.' : r.sent + ' movimientos enviados a Supabase.');
    else if (r && r.skipped) UI.toast('warning', 'Hace falta conexión y una sesión válida para enviarlos.');
  }

  /* ---------- Ajustes · Este dispositivo ---------- */
  function swVersion() {
    return new Promise(function (ok) {
      var c = navigator.serviceWorker && navigator.serviceWorker.controller;
      var fallback = function () { var s = document.querySelector('script[src*="?v="]'); ok(s ? (s.getAttribute('src').split('?v=')[1] || '—') : '—'); };
      if (!c) return fallback();
      try {
        var ch = new MessageChannel(), t = setTimeout(fallback, 1500);
        ch.port1.onmessage = function (e) { clearTimeout(t); ok(e.data && e.data.version || '—'); };
        c.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
      } catch (e) { fallback(); }
    });
  }
  function renderDevice(c) {
    var v = document.getElementById('disp-version'), off = document.getElementById('disp-offline'), q = document.getElementById('disp-queue');
    if (!v) return;
    swVersion().then(function (x) { v.textContent = x; });
    var u = window.Net && Net.storedUser(), S = window.OfflineStore;
    if (!S || !S.available || !u) { off.textContent = 'No disponible en este navegador.'; }
    else S.info(u.id).then(function (i) {
      off.textContent = i.reads ? 'Copia cifrada de lo consultado, actualizada ' + when(i.newestAt) + '.' : 'Todavía no hay datos guardados.';
      document.getElementById('disp-borrar').disabled = !i.reads;
    });
    q.textContent = c.sinEnviar ? c.sinEnviar + (c.error || c.conflicto ? ' (' + [c.error ? c.error + ' con error' : '', c.conflicto ? c.conflicto + ' por revisar' : ''].filter(Boolean).join(', ') + ')' : '') : 'Ninguno';
  }
  function bindDevice() {
    var ver = document.getElementById('disp-ver'), del = document.getElementById('disp-borrar');
    if (ver) ver.addEventListener('click', openDialog);
    if (del) del.addEventListener('click', function () {
      if (del.dataset.armed !== '1') { del.dataset.armed = '1'; del.textContent = 'Confirmar: borrar la copia'; setTimeout(function () { del.dataset.armed = ''; del.textContent = 'Borrar datos guardados'; }, 5000); return; }
      del.dataset.armed = ''; del.textContent = 'Borrar datos guardados';
      var u = window.Net && Net.storedUser();
      if (!u || !window.OfflineStore) return;
      // Se borra la copia para usar sin conexión; la cola de movimientos sin enviar (y su clave) se conserva
      OfflineStore.wipeUser(u.id, { keepQueue: true }).then(function () { UI.toast('success', 'Copia local borrada. Los movimientos sin enviar se conservan.'); refresh(); });
    });
  }

  /* ---------- Refresco ---------- */
  var pendingRefresh = null;
  function refresh() {
    if (pendingRefresh) return pendingRefresh;
    pendingRefresh = Promise.all([Q.list(), Q.count()]).then(function (r) {
      items = r[0]; renderBlock(r[1]); renderDialog(); renderDevice(r[1]);
      window.__nudQueueCounts = r[1];
      window.dispatchEvent(new CustomEvent('queuecounts', { detail: r[1] }));
    }).catch(function () {}).then(function () { pendingRefresh = null; });
    return pendingRefresh;
  }
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('[data-cola-open]')) openDialog(); });
  window.addEventListener('queuechange', refresh);
  window.addEventListener('online', refresh);
  window.addEventListener('offline', refresh);
  window.ColaUI = { open: openDialog, refresh: refresh };
  bindDevice();
  refresh();
})();
