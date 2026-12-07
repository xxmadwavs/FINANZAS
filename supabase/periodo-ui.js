/* Selector de periodo del Dashboard (cabecera de Inicio): window.DashPeriodUI. La lógica está en window.DashPeriod.
   · Sustituye en Inicio al selector de mes de la cabecera, con el mismo aspecto (.period__bar, .period__panel, .chip).
   · ‹ › avanzan según el periodo: mes a mes, año a año o un tramo de la misma duración.
   · Panel: atajos (mes actual, mes anterior, año actual, año anterior) y periodo personalizado con validación de fechas.
   · Estado: un mes se comparte con las demás secciones (App.setPeriod); año y personalizado se guardan solo para Inicio
     (App.filters('inicio', 'periodo')) y se conservan al navegar y al recargar.
   · Cada cambio emite «dashperiodchange» (detail: el periodo). Quien necesite el periodo usa DashPeriodUI.current(): un único estado. */
(function () {
  'use strict';
  var host = document.getElementById('dash-period'), P = window.DashPeriod;
  if (!host || !P || !window.App) return;
  var SEC = 'inicio', KEY = 'periodo';
  function $(id) { return document.getElementById(id); }
  function today() { return window.Accounts && Accounts.today ? Accounts.today() : new Date().toISOString().slice(0, 10); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function current() { return P.resolve(App.filters.get(SEC, KEY), App.period(), today()); }

  host.innerHTML =
    '<div class="period__bar">' +
      '<button type="button" class="period__step" id="dp-prev">' + icon('i-prev', 'icon--sm') + '</button>' +
      '<button type="button" class="period__current" id="dp-toggle" aria-haspopup="true" aria-expanded="false" aria-controls="dp-panel">' +
        icon('i-calendar', 'icon--sm') + '<span id="dp-label"></span>' + icon('i-expand', 'icon--sm') + '</button>' +
      '<button type="button" class="period__step" id="dp-next">' + icon('i-next', 'icon--sm') + '</button>' +
    '</div>' +
    '<div class="period__panel dp-panel" id="dp-panel" role="group" aria-label="Elegir el periodo del resumen" hidden>' +
      '<div class="dp-presets" id="dp-presets" role="group" aria-label="Atajos"></div>' +
      '<form class="dp-custom" id="dp-form" novalidate>' +
        '<span class="label" id="dp-custom-t">Personalizado</span>' +
        '<div class="dp-dates">' +
          '<div class="field"><label for="dp-from">Desde</label><input class="input" type="date" id="dp-from" min="1900-01-01" max="2200-12-31"></div>' +
          '<div class="field"><label for="dp-to">Hasta</label><input class="input" type="date" id="dp-to" min="1900-01-01" max="2200-12-31"></div>' +
        '</div>' +
        '<div class="dp-errors" id="dp-errors" aria-live="polite"></div>' +
        '<button type="submit" class="btn btn--primary btn--sm">Aplicar</button>' +
      '</form>' +
    '</div>';
  var toggle = $('dp-toggle'), panel = $('dp-panel');

  function unit(p) { return p.kind === 'anio' ? 'año' : p.kind === 'rango' ? 'tramo de ' + p.days + (p.days === 1 ? ' día' : ' días') : 'mes'; }
  function paint() {
    var p = current();
    $('dp-label').textContent = p.label;
    $('dp-prev').setAttribute('aria-label', (p.kind === 'anio' ? 'Año' : p.kind === 'rango' ? 'Tramo' : 'Mes') + ' anterior (' + unit(p) + ')');
    $('dp-next').setAttribute('aria-label', (p.kind === 'anio' ? 'Año' : p.kind === 'rango' ? 'Tramo' : 'Mes') + ' siguiente (' + unit(p) + ')');
    toggle.setAttribute('aria-label', 'Periodo del resumen: ' + p.title + '. Cambiar');
    $('dp-presets').innerHTML = P.presets(today()).map(function (x) {
      return '<button type="button" class="chip" data-dp="' + x.id + '" aria-pressed="' + (p.preset === x.id) + '">' + icon('i-check', 'icon--xs') + esc(x.label) + '</button>';
    }).join('') + '<button type="button" class="chip" data-dp="rango" aria-pressed="' + (p.kind === 'rango') + '">' + icon('i-check', 'icon--xs') + 'Personalizado</button>';
    var st = $('period-status'); if (st && App.section() === SEC) st.textContent = 'Periodo del resumen: ' + p.title;
  }

  /* Aplica un cambio { state, app? }: el mes global (si lo hay) y el estado de Inicio. Un único aviso «dashperiodchange» al final. */
  function apply(ch) {
    var before = current().key;
    App.filters.set(SEC, KEY, ch.state || null);
    if (ch.app) { var a = App.period(); if (a.year !== ch.app.year || a.month !== ch.app.month) App.setPeriod(ch.app.year, ch.app.month); }
    paint();
    var p = current();
    if (p.key !== before) document.dispatchEvent(new CustomEvent('dashperiodchange', { detail: p }));
  }

  function openPanel() {
    var p = current();
    $('dp-from').value = p.from; $('dp-to').value = p.to; showErrors({});
    panel.hidden = false; toggle.setAttribute('aria-expanded', 'true');
    var on = panel.querySelector('[aria-pressed="true"]'); (on || panel.querySelector('[data-dp]')).focus();
  }
  function closePanel(returnFocus) { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); if (returnFocus) toggle.focus(); }
  function showErrors(e) {
    ['from', 'to'].forEach(function (k) {
      var inp = $('dp-' + k);
      if (e[k]) { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', 'dp-err-' + k); } else { inp.removeAttribute('aria-invalid'); inp.removeAttribute('aria-describedby'); }
    });
    $('dp-errors').innerHTML = ['from', 'to'].filter(function (k) { return e[k]; }).map(function (k) {
      return '<span class="field__error" id="dp-err-' + k + '">' + icon('i-error', 'icon--xs') + (k === 'from' ? 'Desde: ' : 'Hasta: ') + esc(e[k]) + '</span>';
    }).join('');
  }

  $('dp-prev').addEventListener('click', function () { apply(P.shift(current(), -1)); });
  $('dp-next').addEventListener('click', function () { apply(P.shift(current(), 1)); });
  toggle.addEventListener('click', function () { panel.hidden ? openPanel() : closePanel(false); });
  panel.addEventListener('click', function (e) {
    var b = e.target.closest('[data-dp]'); if (!b) return;
    if (b.dataset.dp === 'rango') { $('dp-from').focus(); return; }
    var x = P.presets(today()).filter(function (q) { return q.id === b.dataset.dp; })[0];
    apply({ state: x.state, app: x.app }); closePanel(true);
  });
  $('dp-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = P.validate($('dp-from').value, $('dp-to').value);
    showErrors(v.errors);
    if (!v.ok) { $(v.errors.from ? 'dp-from' : 'dp-to').focus(); return; }
    apply({ state: 'rango:' + v.from + ':' + v.to }); closePanel(true);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) { e.preventDefault(); closePanel(true); } });
  document.addEventListener('click', function (e) { if (!panel.hidden && !host.contains(e.target)) closePanel(false); });
  // El mes global puede cambiar desde otra sección: si Inicio está en modo mes, la etiqueta lo sigue
  document.addEventListener('periodchange', paint);
  document.addEventListener('sectionchange', function (e) { if (e.detail.section !== SEC) closePanel(false); paint(); });

  paint();
  window.DashPeriodUI = { current: current, apply: apply };
})();
