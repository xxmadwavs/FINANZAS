/* Aviso de versión nueva y actualización segura (eventos de sw-registro.js).
   · Aviso discreto (mensaje flotante) con «Actualizar» y «Más tarde». Nunca recarga por su cuenta.
   · «Más tarde» (o cerrar el aviso): no vuelve a salir en esta sesión del navegador para esa versión. La versión nueva sigue esperando:
     se ofrece de nuevo al volver a abrir la app, y si se cierran todas las pestañas el navegador la activa al abrir (sin recargar nada en uso).
   · Al pulsar «Actualizar»:
       1. Si hay un formulario o ventana abierta, pide terminarlo primero (no se pierde lo que se está escribiendo).
       2. Movimientos pendientes de enviar (cola sin conexión, IndexedDB): si hay conexión y existe la sincronización, se intenta enviarlos.
          Si siguen pendientes, se avisa de que se conservan (la actualización no toca IndexedDB) y se deja elegir.
       3. Se activa la versión nueva y la página recarga cuando ya controla la nueva (sw-registro.js). La sesión y los datos locales se conservan.
       4. Si no se activa en 15 s o la versión nueva deja de estar disponible, se sigue con la actual y se avisa.
   · Si otra pestaña actualiza, esta lo avisa y ofrece volver a cargar (tampoco recarga sola). */
(function () {
  'use strict';
  var UI = window.UI;
  if (!UI || !UI.toast) return;
  var LATER = 'nud.update.later', TIMEOUT = 15000, SYNC_TIMEOUT = 20000;
  var waiting = null, waitingVersion = null, notice = null, busy = false, timer = null, dlg = null, otherTab = null;

  function versionOf(w) {
    return new Promise(function (ok) {
      try {
        var ch = new MessageChannel(), t = setTimeout(function () { ok(null); }, 2000);
        ch.port1.onmessage = function (e) { clearTimeout(t); ok(e.data && e.data.version || null); };
        w.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
      } catch (e) { ok(null); }
    });
  }
  function postponed(v) { try { return !!v && sessionStorage.getItem(LATER) === v; } catch (e) { return false; } }
  function postpone() { try { if (waitingVersion) sessionStorage.setItem(LATER, waitingVersion); } catch (e) {} }

  function buttons(el, labels, handlers) {
    var row = document.createElement('span');
    row.className = 'toast-actions';
    labels.forEach(function (l, i) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn--sm ' + (i ? 'btn--ghost' : 'btn--primary'); b.textContent = l;
      b.addEventListener('click', handlers[i]); row.appendChild(b);
    });
    el.querySelector('span').appendChild(row);
    return row;
  }
  function hideNotice() { if (notice) UI.dismiss(notice); notice = null; }
  function setBusy(on, label) {
    if (!notice) return;
    var b = notice.querySelectorAll('.toast-actions .btn');
    if (b[0]) { b[0].disabled = on; b[0].textContent = on ? (label || 'Actualizando…') : 'Actualizar'; }
    if (b[1]) b[1].disabled = on;
  }

  function show() {
    if (notice || !waiting) return;
    notice = UI.toast('info', 'Actualiza cuando te venga bien. Tu sesión y tus datos se conservan.', { title: 'Hay una versión nueva de Ni un Duro', duration: 0 });
    notice.classList.add('update-notice');
    buttons(notice, ['Actualizar', 'Más tarde'], [apply, function () { postpone(); hideNotice(); }]);
    notice.querySelector('.notice__close').addEventListener('click', function () { postpone(); notice = null; });
  }

  function fail(msg) {
    busy = false; clearTimeout(timer); window.__nudApplyingUpdate = false;
    setBusy(false);
    UI.toast('error', msg || 'No se ha podido activar la versión nueva. Sigues con la actual; vuelve a intentarlo más tarde.', { title: 'Actualización' });
  }

  function editing() {
    return Array.prototype.some.call(document.querySelectorAll('dialog[open]'), function (d) { return d.id !== 'more-sheet' && d.id !== 'upd-pending'; });
  }
  function currentUid() { var u = window.Net && Net.storedUser && Net.storedUser(); return u ? u.id : null; }
  function pendingCount() {
    var S = window.OfflineStore;
    return S && S.queueCount ? S.queueCount(currentUid() || undefined) : Promise.resolve(0);
  }
  // Intenta enviar la cola antes de actualizar (solo si hay conexión y la sincronización está disponible). Devuelve cuántas quedan.
  function trySync(n) {
    var Q = window.SyncQueue;
    if (!n || navigator.onLine === false || !Q || typeof Q.flush !== 'function') return Promise.resolve(n);
    setBusy(true, 'Enviando pendientes…');
    return Promise.race([Promise.resolve().then(function () { return Q.flush(); }).catch(function () {}), new Promise(function (r) { setTimeout(r, SYNC_TIMEOUT); })])
      .then(pendingCount);
  }

  function pendingDialog(n) {
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.className = 'modal'; dlg.id = 'upd-pending'; dlg.setAttribute('aria-labelledby', 'upd-pending-t');
      dlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="upd-pending-t">Movimientos sin enviar</h3></div>' +
        '<div class="modal__body"><p id="upd-pending-text"></p><p class="meta">La actualización no borra la cola de pendientes ni tu sesión.</p></div>' +
        '<div class="modal__foot"><button type="button" class="btn btn--secondary" id="upd-pending-no">Ahora no</button>' +
        '<button type="button" class="btn btn--primary" id="upd-pending-ok">Actualizar igualmente</button></div>';
      document.body.appendChild(dlg);
    }
    document.getElementById('upd-pending-text').textContent = (n === 1 ? 'Tienes 1 movimiento guardado en este dispositivo que aún no se ha enviado.' :
      'Tienes ' + n + ' movimientos guardados en este dispositivo que aún no se han enviado.') + ' Seguirán guardados y se enviarán cuando haya conexión.';
    return new Promise(function (ok) {
      var yes = document.getElementById('upd-pending-ok'), no = document.getElementById('upd-pending-no');
      function done(v) { yes.onclick = no.onclick = dlg.oncancel = null; if (dlg.open) dlg.close(); ok(v); }
      yes.onclick = function () { done(true); }; no.onclick = function () { done(false); }; dlg.oncancel = function () { done(false); };
      dlg.showModal(); yes.focus();
    });
  }

  function activate() {
    var w = waiting;
    if (!w || w.state === 'redundant') return fail('La versión nueva ya no está disponible. Sigues con la actual; se volverá a comprobar más tarde.');
    window.__nudApplyingUpdate = true;          // sw-registro.js recargará al cambiar de versión
    setBusy(true);
    timer = setTimeout(function () { fail(); }, TIMEOUT);
    try { w.postMessage({ type: 'SKIP_WAITING' }); } catch (e) { fail(); }
  }

  function apply() {
    if (busy) return;
    if (editing()) { UI.toast('warning', 'Termina o cierra lo que estás editando y vuelve a pulsar «Actualizar».', { title: 'Actualización' }); return; }
    busy = true; setBusy(true, 'Comprobando…');
    pendingCount().then(trySync).then(function (n) {
      if (!n) return activate();
      setBusy(false);
      return pendingDialog(n).then(function (go) { if (go) activate(); else { busy = false; } });
    }).catch(function () { fail(); });
  }

  window.addEventListener('swwaiting', function (e) {
    var w = e.detail && e.detail.worker;
    if (!w || w === waiting) return;
    waiting = w;
    versionOf(w).then(function (v) { waitingVersion = v || 'nueva'; if (!postponed(waitingVersion)) show(); });
  });
  window.addEventListener('swredundant', function (e) {
    if (e.detail && e.detail.worker === waiting) { waiting = null; hideNotice(); if (busy) fail(); }
  });
  window.addEventListener('swcontrollerchange', function () {
    // Otra pestaña ha activado la versión nueva: esta sigue con su código hasta recargar
    hideNotice(); waiting = null;
    if (otherTab) return;
    otherTab = UI.toast('info', 'Ni un Duro se ha actualizado en otra pestaña. Vuelve a cargar esta cuando termines lo que estás haciendo.', { title: 'Versión nueva activada', duration: 0 });
    buttons(otherTab, ['Volver a cargar'], [function () { location.reload(); }]);
  });
  // Por si sw-registro.js ya la anunció antes de cargar este archivo
  if (window.__nudWaiting) window.dispatchEvent(new CustomEvent('swwaiting', { detail: { worker: window.__nudWaiting } }));
})();
