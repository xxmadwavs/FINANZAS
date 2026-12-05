/* Tarjeta «Cuenta» de Ajustes (F3.2): muestra el correo de la sesión y permite cerrarla.
   Solo usa componentes de F1 (.card, .label, .meta, .btn). Se puede quitar sin afectar a la protección de la página. */
(function () {
  var mail = document.getElementById('cuenta-email'), btn = document.getElementById('cuenta-salir');
  if (!mail || !btn || !window.Auth) return;

  Auth.getSession().then(function (r) { mail.textContent = r.ok && r.user ? 'Sesión iniciada como ' + r.user.email + '.' : ''; });

  btn.addEventListener('click', function () {
    btn.disabled = true; btn.textContent = 'Cerrando sesión…';
    Auth.signOut().then(function () { location.replace(Auth.pages.login); });
  });
})();
