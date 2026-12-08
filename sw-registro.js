/* Registra el Service Worker (sw.js) y vigila las versiones nuevas. Si el navegador no lo admite o falla, la app sigue funcionando
   igual, solo que sin caché offline ni avisos de actualización.
   · Comprueba si hay versión nueva al abrir, al volver a la pestaña y cada 30 minutos (sw.js se pide siempre al servidor).
   · Cuando una versión nueva queda instalada y ESPERANDO, lanza 'swwaiting' (supabase/actualizacion-ui.js avisa y pregunta).
   · Nunca recarga por su cuenta: solo cuando la propia página ha pedido activar la versión nueva (window.__nudApplyingUpdate).
     Si la versión cambia desde otra pestaña, lanza 'swcontrollerchange' para que esta avise sin recargar. */
(function () {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  var sw = navigator.serviceWorker, reg = null, lastCheck = 0, reloading = false, hadController = !!sw.controller;
  function fire(name, detail) { try { window.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) {} }
  function announce(w) {
    if (!sw.controller) return;                       // primera instalación: no hay nada que actualizar
    window.__nudWaiting = w;
    fire('swwaiting', { worker: w, registration: reg });
  }
  function track(w) {
    if (!w) return;
    if (w.state === 'installed') announce(w);
    w.addEventListener('statechange', function () {
      if (w.state === 'installed') announce(w);
      if (w.state === 'redundant') fire('swredundant', { worker: w });
    });
  }
  function check(force) {
    if (!reg || (!force && Date.now() - lastCheck < 60000)) return Promise.resolve();
    lastCheck = Date.now();
    return reg.update().catch(function () {});        // sin conexión: se intentará más tarde
  }
  sw.addEventListener('controllerchange', function () {
    if (window.__nudApplyingUpdate) { if (!reloading) { reloading = true; location.reload(); } return; }
    if (hadController) fire('swcontrollerchange', {});
    hadController = true;
  });
  window.addEventListener('load', function () {
    sw.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (r) {
      reg = r; lastCheck = Date.now();
      if (r.waiting) announce(r.waiting);
      if (r.installing) track(r.installing);
      r.addEventListener('updatefound', function () { track(r.installing); });
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(); });
      setInterval(function () { check(); }, 30 * 60 * 1000);
    }).catch(function (err) { console.warn('[SW] No se ha podido registrar:', err && err.message); });
  });
  window.NudSW = { check: function () { return check(true); }, registration: function () { return reg; } };
})();
