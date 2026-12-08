/* Instalación de la app (PWA): window.Instalar. Solo decide; no pinta nada ni accede a la red.
   · La instalación la hace SIEMPRE el navegador. La app solo ofrece su botón cuando el navegador lo permite
     (evento beforeinstallprompt: Chrome, Edge, Samsung Internet, Opera… en Android, Windows, macOS y Linux).
     Donde no existe ese evento (Safari en iPhone/iPad/Mac, Firefox) no se muestra nada: se instala desde el menú del navegador.
   · Ya instalada: si se está usando en su ventana propia (display-mode standalone, etc.), se dice en Ajustes y no se ofrece nada.
     En una pestaña normal con la app ya instalada, Chrome y Edge no lanzan el evento, así que tampoco se ofrece.
   · Aviso en Inicio, discreto: uno por sesión como mucho; si se cierra o se rechaza, no vuelve hasta pasados 30 días;
     nunca en la app instalada ni justo después de instalarla. */
(function (global) {
  'use strict';

  var PAUSE_DAYS = 30;
  var DAY = 86400000;
  var MODES = ['standalone', 'window-controls-overlay', 'minimal-ui', 'fullscreen', 'tabbed'];

  // ¿Se está usando la app instalada (ventana propia)? matches(q) = window.matchMedia(q).matches; iosStandalone = navigator.standalone
  function standalone(matches, iosStandalone) {
    if (iosStandalone === true) return true;
    for (var i = 0; i < MODES.length; i++) if (matches('(display-mode: ' + MODES[i] + ')')) return true;
    return false;
  }

  /* s = { standalone, canPrompt (hay un beforeinstallprompt guardado), section, pausedUntil (ms o null),
           shownThisSession, installedNow (appinstalled en esta sesión), now (ms) }
     → { card: 'oculta' | 'instalar' | 'instalada', notice: bool } */
  function decide(s) {
    if (s.standalone) return { card: 'instalada', notice: false };
    if (s.installedNow) return { card: 'oculta', notice: false };
    if (!s.canPrompt) return { card: 'oculta', notice: false };
    var paused = s.pausedUntil != null && s.now < s.pausedUntil;
    return { card: 'instalar', notice: s.section === 'inicio' && !s.shownThisSession && !paused };
  }

  // Hasta cuándo se calla el aviso tras cerrarlo o rechazar la instalación
  function pauseUntil(now) { return now + PAUSE_DAYS * DAY; }
  // Valor guardado → número válido o null (ignora basura y fechas absurdas, más de 30 días en el futuro)
  function readPause(raw, now) {
    var n = Number(raw);
    if (!raw || !isFinite(n) || n <= 0 || n > now + PAUSE_DAYS * DAY + DAY) return null;
    return n;
  }

  var api = { standalone: standalone, decide: decide, pauseUntil: pauseUntil, readPause: readPause, PAUSE_DAYS: PAUSE_DAYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Instalar = api;
})(typeof window !== 'undefined' ? window : globalThis);
