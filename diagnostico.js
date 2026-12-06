/* Tarjeta «Conexión con Supabase» de Ajustes (F3.1): muestra si hay configuración y permite comprobar la conexión.
   Solo usa componentes de F1 (.card, .label, .status, .loading, .spinner, .btn). Se puede quitar sin afectar a nada más. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var st = $('supa-status'), detail = $('supa-detail'), btn = $('supa-check');
  if (!st || !window.Supa) return;
  if (window.App) window.App.supa = window.Supa;

  function icon(id) { return '<svg class="icon icon--xs" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function set(cls, ico, text, more) {
    st.className = 'status' + (cls ? ' status--' + cls : '');
    st.innerHTML = icon(ico) + text;
    detail.textContent = more || '';
  }

  var s = Supa.status();
  if (!s.configured) { set('warning', 'i-warning', 'Sin configurar', Supa.messages[s.problem]); }
  else { set('', 'i-info', 'Configurado', 'Proyecto ' + s.host + '. Pulsa «Comprobar conexión» para verificarlo.'); }

  btn.addEventListener('click', function () {
    btn.disabled = true;
    st.className = 'loading'; st.innerHTML = '<span class="spinner" aria-hidden="true"></span>Comprobando…'; detail.textContent = '';
    Supa.check().then(function (r) {
      if (r.ok) set('success', 'i-check', 'Conectado', r.message + ' (' + r.ms + ' ms)');
      else set(r.reason === 'sin-configurar' ? 'warning' : 'error', r.reason === 'sin-configurar' ? 'i-warning' : 'i-error', r.reason === 'sin-configurar' ? 'Sin configurar' : 'Sin conexión', r.message);
    }).then(function () { btn.disabled = false; });
  });
})();
