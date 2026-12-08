/* Sin conexión · aviso en la parte de arriba del contenido (usa window.Net y el evento 'netchange').
   · Sin conexión y mostrando datos guardados: desde cuándo son, y que no se pueden hacer cambios.
   · Sin conexión y sin datos guardados de lo que se ha pedido: aviso de que falta la conexión.
   · Al volver la conexión, si se estaban viendo copias: botón para recargar con los datos del servidor. */
(function () {
  'use strict';
  var bar = document.getElementById('netbar');
  if (!bar || !window.Net) return;
  var title = document.getElementById('netbar-title'), text = document.getElementById('netbar-text'), btn = document.getElementById('netbar-reload');
  var sawOffline = false;

  function when(at) {
    var d = new Date(at), now = new Date();
    var hm = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return 'hoy a las ' + hm;
    return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) + ', ' + hm;
  }
  function render() {
    var s = Net.state(), back = sawOffline && (navigator.onLine !== false) && (s.online || !s.offlineData);
    if (!s.online || s.offlineData) sawOffline = true;
    if (s.online && !sawOffline) { bar.hidden = true; return; }
    bar.hidden = false;
    if (!s.online && (s.offlineData || window.__nudOffline)) {
      bar.className = 'notice notice--warning netbar';
      title.textContent = 'Sin conexión';
      text.textContent = s.oldestAt
        ? 'Estás viendo los datos guardados en este dispositivo (actualizados ' + when(s.oldestAt) + '). Los cambios se podrán hacer cuando vuelva la conexión.'
        : 'Estás viendo los datos guardados en este dispositivo. Los cambios se podrán hacer cuando vuelva la conexión.';
      btn.hidden = true;
    } else if (!s.online) {
      bar.className = 'notice notice--warning netbar';
      title.textContent = 'Sin conexión';
      text.textContent = 'No se puede conectar con el servidor. Lo que no se haya visto antes en este dispositivo no está disponible.';
      btn.hidden = true;
    } else {
      bar.className = 'notice notice--info netbar';
      title.textContent = 'Conexión recuperada';
      text.textContent = back ? 'Vuelve a cargar para ver los datos actualizados.' : '';
      btn.hidden = false;
    }
  }
  btn.addEventListener('click', function () { location.reload(); });
  window.addEventListener('netchange', render);
  window.addEventListener('online', function () {
    // Comprobación real: una petición ligera al servidor (no guarda nada)
    if (window.Supa && Supa.check) Supa.check().then(function (r) { if (r.ok) Net._setOnline(); render(); }, render); else render();
  });
  render();
})();
