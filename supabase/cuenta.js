/* Tarjeta «Cuenta» de Ajustes (F3.2): muestra el correo de la sesión y permite cerrarla.
   Solo usa componentes de F1 (.card, .label, .meta, .btn). Se puede quitar sin afectar a la protección de la página.
   Sin conexión (etapa 2): si hay movimientos sin enviar en este dispositivo, antes de cerrar sesión se avisa de que se borrarán
   (cerrar sesión borra los datos locales de ese usuario) y, si hay conexión, se ofrece enviarlos primero. */
(function () {
  var mail = document.getElementById('cuenta-email'), btn = document.getElementById('cuenta-salir');
  if (!mail || !btn || !window.Auth) return;
  var dlg = null;

  Auth.getSession().then(function (r) { mail.textContent = r.ok && r.user ? 'Sesión iniciada como ' + r.user.email + (r.offline ? ' (sin conexión)' : '') + '.' : ''; });

  function out() {
    btn.disabled = true; btn.textContent = 'Cerrando sesión…';
    Auth.signOut().then(function () { location.replace(Auth.pages.login); });
  }
  function ask(n) {
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.className = 'modal'; dlg.id = 'salir-pend'; dlg.setAttribute('aria-labelledby', 'salir-pend-t');
      dlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="salir-pend-t">Movimientos sin enviar</h3></div>' +
        '<div class="modal__body"><p id="salir-pend-text"></p><p class="meta" id="salir-pend-meta"></p></div>' +
        '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-v="no">Cancelar</button>' +
        '<button type="button" class="btn btn--danger-solid" data-v="borrar">Cerrar sesión y borrarlos</button>' +
        '<button type="button" class="btn btn--primary" data-v="enviar">Enviar y cerrar sesión</button></div>';
      document.body.appendChild(dlg);
    }
    var online = navigator.onLine !== false;
    document.getElementById('salir-pend-text').textContent = (n === 1 ? 'Tienes 1 movimiento' : 'Tienes ' + n + ' movimientos') +
      ' guardado' + (n === 1 ? '' : 's') + ' solo en este dispositivo. Si cierras sesión se borrará' + (n === 1 ? '' : 'n') + ' y no se enviará' + (n === 1 ? '' : 'n') + ' a Supabase.';
    document.getElementById('salir-pend-meta').textContent = online ? 'Puedes enviarlos ahora antes de salir.' : 'Ahora no hay conexión para enviarlos. Si no quieres perderlos, cancela y cierra sesión cuando se hayan enviado.';
    dlg.querySelector('[data-v="enviar"]').hidden = !online;
    return new Promise(function (ok) {
      function done(v) { dlg.onclick = dlg.oncancel = null; if (dlg.open) dlg.close(); ok(v); }
      dlg.onclick = function (e) { var b = e.target.closest('[data-v]'); if (b) done(b.dataset.v); };
      dlg.oncancel = function () { done('no'); };
      dlg.showModal();
    });
  }

  btn.addEventListener('click', function () {
    var Q = window.SyncQueue;
    if (!Q || !Q.available) return out();
    Q.count().then(function (c) {
      if (!c.sinEnviar) return out();
      return ask(c.sinEnviar).then(function (v) {
        if (v === 'borrar') return out();
        if (v !== 'enviar') return;
        btn.disabled = true; btn.textContent = 'Enviando…';
        return Q.flush().then(function () { return Q.count(); }).then(function (c2) {
          btn.disabled = false; btn.textContent = 'Cerrar sesión';
          if (!c2.sinEnviar) return out();
          if (window.UI) UI.toast('warning', 'Quedan ' + c2.sinEnviar + ' sin enviar (sin conexión, con error o por revisar). Revísalos en «Este dispositivo» antes de cerrar sesión.', { title: 'No se ha cerrado la sesión' });
        });
      });
    });
  });
})();
