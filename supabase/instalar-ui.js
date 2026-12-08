/* Opción de instalar la app (Ajustes) y aviso discreto en Inicio. La decisión está en instalar.js (window.Instalar).
   · Usa el instalador del propio navegador: se guarda su evento beforeinstallprompt y se lanza con prompt() al pulsar «Instalar».
     Al guardarlo, Chrome en Android no muestra su barra automática; su menú («Instalar app» / «Añadir a pantalla de inicio») y el icono
     de la barra de direcciones en el ordenador siguen funcionando como siempre.
   · Sin evento (Safari, Firefox, ya instalada…) no se muestra nada.
   · Solo se guarda en el navegador hasta cuándo callar el aviso (una fecha). Nada personal. */
(function () {
  'use strict';
  var I = window.Instalar;
  var wrap = document.getElementById('instalar-wrap');
  if (!I || !wrap) return;
  var text = document.getElementById('instalar-text'), btn = document.getElementById('instalar-btn');
  var KEY = 'nud.instalar.pausa', NOTICE_DELAY = 3000;
  var deferred = null, installedNow = false, shownThisSession = false, notice = null, timer = null;

  function mq(q) { return !!(window.matchMedia && window.matchMedia(q).matches); }
  function isStandalone() { return I.standalone(mq, navigator.standalone); }
  function pausedUntil() { try { return I.readPause(localStorage.getItem(KEY), Date.now()); } catch (e) { return null; } }
  function pause() { try { localStorage.setItem(KEY, String(I.pauseUntil(Date.now()))); } catch (e) {} }
  function section() { return window.App && App.section ? App.section() : (location.hash.replace('#', '') || 'inicio'); }

  function render() {
    var d = I.decide({ standalone: isStandalone(), canPrompt: !!deferred, section: section(), pausedUntil: pausedUntil(),
      shownThisSession: shownThisSession, installedNow: installedNow, now: Date.now() });
    wrap.hidden = d.card === 'oculta';
    btn.hidden = d.card !== 'instalar';
    text.textContent = d.card === 'instalada'
      ? 'Estás usando Ni un Duro instalada, en su propia ventana. Para desinstalarla, hazlo desde los ajustes del dispositivo o desde el menú de esta ventana.'
      : 'Instálala en este dispositivo para abrirla con su icono, en su propia ventana y sin la barra del navegador. Tus datos siguen en tu cuenta.';
    if (d.card !== 'instalar') hideNotice();
    clearTimeout(timer);
    if (d.notice) timer = setTimeout(function () { if (I.decide({ standalone: isStandalone(), canPrompt: !!deferred, section: section(), pausedUntil: pausedUntil(),
      shownThisSession: shownThisSession, installedNow: installedNow, now: Date.now() }).notice) showNotice(); }, NOTICE_DELAY);
  }

  function showNotice() {
    if (!window.UI || !UI.toast || navigator.onLine === false || document.querySelector('.update-notice')) return;   // sin conexión, o con el aviso de versión nueva, no se propone instalar
    shownThisSession = true;
    notice = UI.toast('info', 'Ábrela con su icono y en su propia ventana, como cualquier otra app.', { title: 'Instala Ni un Duro', duration: 0 });
    notice.classList.add('install-notice');
    var row = document.createElement('span');
    row.className = 'install-notice__actions';
    row.innerHTML = '<button type="button" class="btn btn--primary btn--sm">Instalar</button><button type="button" class="btn btn--ghost btn--sm">Ahora no</button>';
    notice.querySelector('span').appendChild(row);
    row.children[0].addEventListener('click', install);
    row.children[1].addEventListener('click', function () { pause(); hideNotice(); });
    notice.querySelector('.notice__close').addEventListener('click', pause);   // cerrar con × también lo calla 30 días
  }
  function hideNotice() { if (notice && window.UI) UI.dismiss(notice); notice = null; }

  function install() {
    var e = deferred;
    if (!e) return;
    deferred = null;                      // cada evento solo puede lanzarse una vez
    hideNotice();
    btn.disabled = true;
    Promise.resolve().then(function () { return e.prompt(); }).then(function () { return e.userChoice; }).then(function (choice) {
      if (!choice || choice.outcome !== 'accepted') pause();   // rechazada: no volver a insistir en 30 días
    }).catch(function () {}).then(function () { btn.disabled = false; render(); });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();                   // sin barra automática: la app la ofrece en Ajustes y, como mucho, con un aviso
    deferred = e;
    render();
  });
  window.addEventListener('appinstalled', function () {
    installedNow = true; deferred = null; hideNotice(); render();
    if (window.UI) UI.toast('success', 'Ni un Duro se ha instalado. Ya puedes abrirla desde su icono.');
  });
  btn.addEventListener('click', install);
  document.addEventListener('sectionchange', render);
  if (window.matchMedia) {
    var m = window.matchMedia('(display-mode: standalone)');
    if (m.addEventListener) m.addEventListener('change', render);
  }
  render();
})();
