/* Sin conexión · aviso en la parte de arriba del contenido (usa window.Net, 'netchange' y 'queuecounts' de cola-ui.js).
   · Sin conexión: desde cuándo son los datos guardados, que se pueden registrar ingresos y gastos (se enviarán después) y cuántos hay sin enviar.
   · Con conexión y movimientos sin enviar (pendientes, con error o por revisar): cuántos, con botón «Ver».
   · Al volver la conexión, si se estaban viendo copias: botón para recargar con los datos del servidor. */
(function () {
  'use strict';
  var bar = document.getElementById('netbar');
  if (!bar || !window.Net) return;
  var title = document.getElementById('netbar-title'), text = document.getElementById('netbar-text'), btn = document.getElementById('netbar-reload');
  var qbtn = document.getElementById('netbar-queue');
  var sawOffline = false, q = { sinEnviar: 0, error: 0, conflicto: 0 }, use = bar.querySelector('use');
  function setIcon(id) { if (use) use.setAttribute('href', 'sprite.svg#' + id); }

  function when(at) {
    var d = new Date(at), now = new Date();
    var hm = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return 'hoy a las ' + hm;
    return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) + ', ' + hm;
  }
  function queueText() {
    if (!q.sinEnviar) return '';
    var t = q.sinEnviar === 1 ? '1 movimiento sin enviar' : q.sinEnviar + ' movimientos sin enviar', extra = [];
    if (q.error) extra.push(q.error + ' con error');
    if (q.conflicto) extra.push(q.conflicto + ' por revisar');
    return t + (extra.length ? ' (' + extra.join(', ') + ')' : '') + '.';
  }
  function render() {
    var s = Net.state(), offline = !s.online;
    if (offline || s.offlineData) sawOffline = true;
    var back = sawOffline && navigator.onLine !== false && s.online;
    qbtn.hidden = !q.sinEnviar;
    if (offline) {
      bar.hidden = false;
      bar.className = 'notice notice--warning netbar'; setIcon('i-warning');
      title.textContent = 'Sin conexión';
      var base = s.offlineData || window.__nudOffline
        ? 'Estás viendo los datos guardados en este dispositivo' + (s.oldestAt ? ' (actualizados ' + when(s.oldestAt) + ')' : '') + '. '
        : 'No se puede conectar con el servidor. Lo que no se haya visto antes en este dispositivo no está disponible. ';
      text.textContent = base + 'Puedes registrar ingresos y gastos: se enviarán cuando vuelva la conexión. ' + queueText();
      btn.hidden = true;
      return;
    }
    if (back) {
      bar.hidden = false;
      bar.className = 'notice notice--info netbar'; setIcon('i-info');
      title.textContent = 'Conexión recuperada';
      text.textContent = 'Vuelve a cargar para ver los datos actualizados. ' + queueText();
      btn.hidden = false;
      return;
    }
    if (q.sinEnviar) {
      bar.hidden = false;
      bar.className = 'notice ' + (q.error || q.conflicto ? 'notice--warning' : 'notice--info') + ' netbar'; setIcon(q.error || q.conflicto ? 'i-warning' : 'i-info');
      title.textContent = q.error || q.conflicto ? 'Hay movimientos que revisar' : 'Enviando movimientos guardados sin conexión';
      text.textContent = queueText() + ' No cuentan en saldos ni informes hasta que Supabase los confirme.';
      btn.hidden = true;
      return;
    }
    bar.hidden = true;
  }
  btn.addEventListener('click', function () { location.reload(); });
  window.addEventListener('netchange', render);
  window.addEventListener('queuecounts', function (e) { q = e.detail || q; render(); });
  window.addEventListener('online', function () {
    // Comprobación real: una petición ligera al servidor (no guarda nada)
    if (window.Supa && Supa.check) Supa.check().then(function (r) { if (r.ok) Net._setOnline(); render(); }, render); else render();
  });
  render();
})();
