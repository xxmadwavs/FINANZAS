/* Registra el Service Worker (sw.js). Si el navegador no lo admite o falla, la app sigue funcionando igual, solo sin caché offline. */
(function () {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (reg) {
      // Al volver a la pestaña se comprueba si hay una versión nueva publicada
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') reg.update().catch(function () {});
      });
    }).catch(function (err) { console.warn('[SW] No se ha podido registrar:', err && err.message); });
  });
})();
