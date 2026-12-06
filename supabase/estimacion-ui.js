/* Estimación de intereses (F6.2): window.EstimateUI. Apartado «Estimación de intereses» en la ficha de cada cuenta remunerada.
   · Periodo: mes, año o rango de fechas. Resultado ESTIMADO (etiqueta «Estimado»), siempre separado de los intereses ABONADOS por el banco.
   · Muestra los avisos de datos que faltan, el método y los datos usados (tipos, condiciones, saldo inicial, tramos).
   · Las condiciones de remuneración estructuradas (tope, mínimo) se guardan en account_remuneration_conditions con histórico.
   · No escribe en movements ni en interest_payments: una estimación nunca es un ingreso.
   · Reglas de cálculo y acceso a datos: window.InterestEstimate. Aquí solo hay interfaz. */
(function () {
  'use strict';
  var E = window.InterestEstimate, A = window.Accounts, UI = window.UI, I = window.Interests;
  if (!E || !A || !UI) return;

  var NBSP = ' ';
  var hosts = [], dlg = null, dst = { accountId: null, busy: false };

  /* ---------- Utilidades de marcado ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n) { var p = Math.abs(n).toFixed(2).split('.'); return (n < 0 && Math.abs(n) >= 0.005 ? '−' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function pct(n) { return Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + NBSP + '%'; }
  function dateText(iso) { if (!iso) return 'Sin fecha'; var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function monthText(key) { var p = key.split('-'); return new Date(+p[0], +p[1] - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }); }
  function setError(input, msg) {
    var id = input.id + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg);
    input.closest('.field').appendChild(s);
  }

  /* ---------- Estado de cada ficha ---------- */
  function previousMonth() {
    var t = A.today().split('-'), y = +t[0], m = +t[1] - 1;
    if (m < 1) { m = 12; y--; }
    return y + '-' + (m < 10 ? '0' : '') + m;
  }
  function newView() { var t = A.today(); return { mode: 'mes', month: previousMonth(), year: t.slice(0, 4), from: t.slice(0, 8) + '01', to: t }; }
  function periodOf(v) {
    if (v.mode === 'mes') return E.periodFor('mes', v.month);
    if (v.mode === 'anio') return E.periodFor('anio', v.year);
    return { start: v.from, end: v.to };
  }

  /* ---------- Resultado ---------- */
  var STATUS = {
    fiable:    { badge: 'badge--positive', text: 'Con los datos guardados' },
    parcial:   { badge: 'badge--warning',  text: 'Estimación parcial' },
    sin_datos: { badge: 'badge--secondary', text: 'Sin datos suficientes' }
  };
  var STATE_TEXT = { antes_inicio: 'No remunera aún', sin_saldo: 'Sin saldo conocido', sin_tipo: 'Sin tipo vigente', sin_remunerado: 'No remunera' };

  function warningsHtml(list) {
    if (!list.length) return '';
    return list.map(function (w) {
      var missing = w.level === 'falta';
      return '<p class="notice notice--' + (missing ? 'warning' : 'info') + '" role="status" style="margin:0">' + icon(missing ? 'i-warning' : 'i-info') + '<span>' + esc(w.message) + '</span></p>';
    }).join('');
  }

  function paidHtml(h, r) {
    if (!h.payments) return '<p class="meta">No se han podido cargar los intereses abonados, así que no se pueden comparar con la estimación.</p>';
    var p = E.paidInRange(h.payments, r.period.start, r.period.end);
    var body = p.count
      ? 'Neto <b class="num">' + esc(fmt(p.net)) + '</b> (bruto ' + esc(fmt(p.gross)) + ' · retención ' + esc(fmt(p.withholding)) + ') en ' + p.count + (p.count === 1 ? ' abono registrado' : ' abonos registrados') + ' cuyo periodo está dentro de estas fechas.'
      : 'No hay abonos registrados cuyo periodo esté dentro de estas fechas.';
    var extra = p.partial ? ' ' + p.partial + (p.partial === 1 ? ' abono toca' : ' abonos tocan') + ' el periodo solo en parte y no se suman.' : '';
    return '<div class="card card--secondary item-card" style="gap:var(--sp-1);padding:var(--sp-3) var(--sp-4)"><div class="item-card__foot" style="align-items:center"><span class="label">Abonado por el banco</span><span class="badge badge--positive">Dato real</span></div>' +
      '<span class="text-secondary">' + body + extra + '</span><span class="meta">Son los intereses que tú has registrado a partir del extracto. No se mezclan con la estimación.</span></div>';
  }

  function monthsHtml(r) {
    if (r.byMonth.length < 2) return '';
    return '<div class="card card--flush table-wrap"><table class="table"><caption class="visually-hidden">Estimación por meses</caption><thead><tr><th>Mes</th><th class="num">Días</th><th class="num">Bruto est.</th><th class="num">Retención</th><th class="num">Neto est.</th></tr></thead><tbody>' +
      r.byMonth.map(function (m) {
        return '<tr><td>' + esc(monthText(m.month)) + (m.daysMissing ? ' <span class="badge badge--warning">' + m.daysMissing + ' d sin datos</span>' : '') + '</td><td class="num">' + m.days + '</td><td class="num">' + esc(fmt(m.gross)) + '</td><td class="num">' + esc(fmt(m.withholding)) + '</td><td class="num">' + esc(fmt(m.net)) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function segmentsHtml(r) {
    return '<div class="card card--flush table-wrap"><table class="table"><caption class="visually-hidden">Tramos del cálculo</caption><thead><tr><th>Desde</th><th>Hasta</th><th class="num">Días</th><th class="num">Saldo total</th><th class="num">Saldo remunerado</th><th>Tipo</th><th class="num">Bruto est.</th><th>Nota</th></tr></thead><tbody>' +
      r.segments.map(function (g) {
        var rate = g.rateType ? g.rateType + NBSP + pct(g.ratePct) : '—';
        var note = [STATE_TEXT[g.state] && g.state !== 'sin_remunerado' ? STATE_TEXT[g.state] : '', g.note].filter(Boolean).join(' · ');
        return '<tr><td>' + esc(dateText(g.from)) + '</td><td>' + esc(dateText(g.to)) + '</td><td class="num">' + g.days + '</td><td class="num">' + (g.balance == null ? '—' : esc(fmt(g.balance))) + '</td><td class="num">' +
          (g.remunerated == null ? '—' : esc(fmt(g.remunerated))) + '</td><td>' + esc(rate) + '</td><td class="num">' + (g.rateType ? esc(fmt(g.gross)) : '—') + '</td><td style="white-space:normal;min-width:16rem">' + esc(note) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function dataUsedHtml(h, r) {
    var i = r.inputs, li = function (t) { return '<li>' + t + '</li>'; };
    var rates = i.rates.length ? i.rates.map(function (x) {
      return li('Desde ' + esc(dateText(x.validFrom)) + ': ' + (x.tin != null ? 'TIN ' + esc(pct(x.tin)) : '') + (x.tin != null && x.tae != null ? ' · ' : '') + (x.tae != null ? 'TAE ' + esc(pct(x.tae)) : '') + (x.tin != null && x.tae != null ? ' (se calcula con el TIN)' : ''));
    }).join('') : li('Ningún tipo vigente en estas fechas.');
    var conds = i.conditions.length ? i.conditions.map(function (c) {
      return li('Desde ' + esc(dateText(c.validFrom)) + ': tope ' + (c.maxBalance == null ? 'sin tope' : esc(fmt(c.maxBalance))) + ' · mínimo ' + (c.minBalance == null ? 'sin mínimo' : esc(fmt(c.minBalance))));
    }).join('') : li('Ninguna condición guardada: no se ha aplicado tope ni mínimo.');
    return '<ul class="meta" style="margin:0;padding-left:var(--sp-5);display:flex;flex-direction:column;gap:var(--sp-1)">' +
      li('Saldo inicial: ' + (i.openingBalance == null ? 'sin indicar' : esc(fmt(i.openingBalance)) + (i.openingDate ? ' a fecha de ' + esc(dateText(i.openingDate)) : ''))) +
      li('Inicio de la remuneración: ' + (i.interestStart ? esc(dateText(i.interestStart)) : 'sin indicar')) +
      li('Movimientos confirmados de la cuenta: ' + i.movementsUsed) +
      '</ul><span class="label">Tipos de interés aplicados</span><ul class="meta" style="margin:0;padding-left:var(--sp-5)">' + rates + '</ul>' +
      '<span class="label">Condiciones aplicadas</span><ul class="meta" style="margin:0;padding-left:var(--sp-5)">' + conds + '</ul>';
  }

  function resultHtml(h) {
    var v = h.view, p = periodOf(v);
    if (!p) return '<p class="notice notice--info" role="status" style="margin:0">' + icon('i-info') + '<span>Elige un periodo.</span></p>';
    var r = E.estimate({ start: p.start, end: p.end, openingBalance: h.account.openingBalance, openingDate: h.account.openingDate, interestStart: h.account.interestStart,
      movements: h.data.movements, rates: h.account.rates || [], conditions: h.data.conditions, conditionsText: h.account.conditions, today: A.today() });
    if (!r.ok) return '<p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>' + esc(r.message) + '</span></p>';

    var st = STATUS[r.status], none = r.status === 'sin_datos';
    var head = '<div class="card card--secondary item-card" style="gap:var(--sp-2);padding:var(--sp-4)">' +
      '<div class="item-card__foot" style="align-items:center"><span class="label">Intereses estimados · ' + esc(dateText(r.period.start)) + ' – ' + esc(dateText(r.period.end)) + ' (' + r.period.days + ' días)</span>' +
      '<span><span class="badge badge--pending">Estimado</span> <span class="badge ' + st.badge + '">' + st.text + '</span></span></div>' +
      (none ? '<span class="text-secondary">No hay datos suficientes para estimar este periodo.</span>'
        : '<div><span class="amount amount--lg">' + esc(fmt(r.net)) + '</span> <span class="meta">neto estimado</span></div>' +
          '<span class="meta">Bruto ' + esc(fmt(r.gross)) + ' · retención del ' + esc(pct(r.withholdingPct)) + ' ' + esc(fmt(r.withholding)) + '</span>') +
      '<span class="meta">Es una estimación, no un ingreso: no se guarda en Movimientos y puede diferir de lo que abone el banco.</span></div>';

    return head + warningsHtml(r.warnings) + paidHtml(h, r) + monthsHtml(r) +
      '<details><summary class="label" style="cursor:pointer">Método y datos utilizados</summary><div style="display:flex;flex-direction:column;gap:var(--sp-3);margin-top:var(--sp-3)">' +
      '<ul class="meta" style="margin:0;padding-left:var(--sp-5);display:flex;flex-direction:column;gap:var(--sp-1)">' + r.method.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' +
      dataUsedHtml(h, r) + '<span class="label">Tramos del cálculo</span>' + segmentsHtml(r) +
      '<span class="meta">Los importes de los tramos se muestran sin redondear a céntimos; el redondeo se hace por mes.</span></div></details>';
  }

  /* ---------- Condiciones guardadas ---------- */
  function conditionsHtml(h) {
    var d = h.data, rows = d.conditions.slice().sort(function (a, b) { return a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : a.createdAt < b.createdAt ? 1 : -1; });
    var cur = null, t = A.today();
    E.latestByDate(d.conditions).forEach(function (c) { if (c.validFrom <= t) cur = c; });
    var list = d.conditionsMissing
      ? '<p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>' + esc(E.MSG.migracion) + '</span></p>'
      : rows.length ? '<ul style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:var(--sp-1)" aria-label="Condiciones de remuneración">' + rows.map(function (c) {
          var vig = cur && c.id === cur.id;
          return '<li class="meta">Desde ' + esc(dateText(c.validFrom)) + ': tope ' + (c.maxBalance == null ? 'sin tope' : '<b class="num">' + esc(fmt(c.maxBalance)) + '</b>') + ' · mínimo ' + (c.minBalance == null ? 'sin mínimo' : '<b class="num">' + esc(fmt(c.minBalance)) + '</b>') +
            (c.note ? ' · ' + esc(c.note) : '') + (vig ? ' <span class="badge badge--positive">Vigente</span>' : '') + '</li>';
        }).join('') + '</ul>'
        : '<p class="meta">Todavía no hay condiciones guardadas (tope de saldo remunerado, saldo mínimo). Sin ellas la estimación es parcial: se usa el saldo total y no se supone ningún tope.</p>';
    var free = h.account.conditions ? '<p class="meta" style="white-space:pre-wrap;overflow-wrap:anywhere">Condiciones escritas en la cuenta (texto libre, solo de referencia; no se aplican al cálculo): ' + esc(h.account.conditions) + '</p>' : '';
    return '<div style="display:flex;flex-direction:column;gap:var(--sp-2)"><div class="item-card__foot" style="align-items:center"><span class="label">Condiciones de remuneración</span>' +
      '<button type="button" class="btn btn--secondary btn--sm" data-est-cond' + (d.conditionsMissing ? ' disabled' : '') + '>' + icon('i-plus') + '<span class="btn__label">Añadir condiciones</span></button></div>' + list + free + '</div>';
  }

  /* ---------- Marco, controles y carga ---------- */
  function controlsHtml(h) {
    var v = h.view;
    function sel(val, txt) { return '<option value="' + val + '"' + (v.mode === val ? ' selected' : '') + '>' + txt + '</option>'; }
    return '<div class="grid grid--2" style="gap:var(--sp-4)">' +
      '<div class="field"><label class="label" for="est-mode-' + esc(h.account.id) + '">Periodo</label><select class="select" id="est-mode-' + esc(h.account.id) + '" data-est-mode>' + sel('mes', 'Un mes') + sel('anio', 'Un año') + sel('rango', 'Rango de fechas') + '</select></div>' +
      (v.mode === 'mes' ? '<div class="field"><label class="label" for="est-month-' + esc(h.account.id) + '">Mes</label><input class="input" type="month" id="est-month-' + esc(h.account.id) + '" data-est-month value="' + esc(v.month) + '"></div>'
        : v.mode === 'anio' ? '<div class="field"><label class="label" for="est-year-' + esc(h.account.id) + '">Año</label><input class="input" type="number" min="1900" max="2200" step="1" id="est-year-' + esc(h.account.id) + '" data-est-year value="' + esc(v.year) + '"></div>'
        : '<div class="grid grid--2" style="gap:var(--sp-4)"><div class="field"><label class="label" for="est-from-' + esc(h.account.id) + '">Desde</label><input class="input" type="date" id="est-from-' + esc(h.account.id) + '" data-est-from value="' + esc(v.from) + '"></div>' +
          '<div class="field"><label class="label" for="est-to-' + esc(h.account.id) + '">Hasta</label><input class="input" type="date" id="est-to-' + esc(h.account.id) + '" data-est-to value="' + esc(v.to) + '"></div></div>') + '</div>';
  }
  function frame(h, inner) {
    return '<div class="item-card__head"><div class="item-card__title"><span class="label">Estimación de intereses</span> <span class="badge badge--pending">Estimado</span></div></div>' + inner;
  }
  function paint(h, html) { if (h.el.isConnected) h.el.innerHTML = html; }
  function draw(h) {
    if (!h.el.isConnected) return;
    h.el.innerHTML = frame(h, controlsHtml(h) + '<div data-est-out style="display:flex;flex-direction:column;gap:var(--sp-3)">' + resultHtml(h) + '</div>' + conditionsHtml(h));
  }
  function drawResult(h) { var out = h.el.querySelector('[data-est-out]'); if (out) out.innerHTML = resultHtml(h); }

  function load(h) {
    paint(h, frame(h, '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando datos para la estimación…</div>'));
    var my = ++h.seq;
    return Promise.all([E.loadData(h.account.id), I ? I.list(h.account.id) : Promise.resolve({ ok: false })]).then(function (r) {
      if (my !== h.seq) return;
      if (!r[0].ok) {
        paint(h, frame(h, '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span>' + esc(r[0].message) + ' <button type="button" class="btn btn--secondary btn--sm" data-est-retry>Reintentar</button></span></div>'));
        return;
      }
      h.data = r[0]; h.payments = r[1].ok ? r[1].data : null;
      draw(h);
    });
  }

  // host: elemento donde pintar. account: cuenta de Accounts.list() (con rates). Solo para cuentas remuneradas.
  function mount(host, account) {
    if (!host || !account || account.kind !== 'remunerada') return;
    hosts = hosts.filter(function (h) { return h.el.isConnected && h.el !== host; });
    var h = { el: host, account: account, seq: 0, view: newView(), data: null, payments: null };
    host.className = 'item-card'; host.style.gap = 'var(--sp-3)';
    hosts.push(h);
    var first = !host.__estBound; host.__estBound = true; host.__estH = h;   // los listeners se ponen una sola vez por elemento y leen siempre el estado actual
    if (first) bind(host);
    return load(h);
  }
  function bind(host) {
    host.addEventListener('change', function (e) {
      var h = host.__estH, t = e.target; if (!t || !h || !h.data) return;
      if (t.matches('[data-est-mode]')) { h.view.mode = t.value; draw(h); return; }
      if (t.matches('[data-est-month]')) h.view.month = t.value;
      else if (t.matches('[data-est-year]')) h.view.year = t.value;
      else if (t.matches('[data-est-from]')) h.view.from = t.value;
      else if (t.matches('[data-est-to]')) h.view.to = t.value;
      else return;
      drawResult(h);
    });
    host.addEventListener('click', function (e) {
      var h = host.__estH; if (!h) return;
      if (e.target.closest('[data-est-retry]')) load(h);
      var b = e.target.closest('[data-est-cond]'); if (b && !b.disabled) openCond(h.account);
    });
  }
  function reload() { hosts = hosts.filter(function (h) { return h.el.isConnected; }); hosts.forEach(load); }
  ['movementschange', 'interestschange', 'estimateconditionschange'].forEach(function (n) { document.addEventListener(n, reload); });

  /* ---------- Formulario de condiciones ---------- */
  var FIELD = { validFrom: 'estc-from', maxBalance: 'estc-max', minBalance: 'estc-min', note: 'estc-note' };
  function moneyField(id, label, hint) {
    return '<div class="field"><label class="label" for="' + id + '">' + label + ' <span class="meta">(opcional)</span></label><div class="input-affix input-affix--amount"><input class="input input--amount" id="' + id + '" inputmode="decimal" autocomplete="off" placeholder="Sin límite"><span class="input-affix__suffix">€</span></div><span class="field__hint">' + hint + '</span></div>';
  }
  function buildDialog() {
    var d = document.createElement('dialog');
    d.className = 'modal'; d.id = 'est-cond'; d.setAttribute('aria-labelledby', 'est-cond-t');
    d.innerHTML = '<form id="estc-form" novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="est-cond-t">Condiciones de remuneración</h3>' +
      '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div><div class="modal__body">' +
      '<p class="field__hint">Escribe solo lo que el banco indica. Dejar un límite vacío significa que has comprobado que no existe: no se supone nada por ti. Se guarda como una vigencia nueva y el histórico se conserva.</p>' +
      '<div class="field field--required"><label class="label" for="estc-from">Se aplican desde</label><input class="input" type="date" id="estc-from"><span class="field__hint">Primer día en que valen estas condiciones.</span></div>' +
      moneyField('estc-max', 'Tope de saldo remunerado', 'Solo se remunera hasta este saldo.') + moneyField('estc-min', 'Saldo mínimo', 'Si el saldo total del día es menor, ese día no se remunera nada.') +
      '<div class="field"><label class="label" for="estc-note">Observaciones <span class="meta">(opcional)</span></label><textarea class="input textarea" id="estc-note" maxlength="500" rows="2"></textarea></div></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="estc-save">Guardar condiciones</button></div></form>';
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    d.querySelector('form').addEventListener('submit', submitCond);
    d.addEventListener('input', function (e) { if (e.target.getAttribute && e.target.getAttribute('aria-invalid')) setError(e.target, ''); });
    return d;
  }
  function openCond(account) {
    if (dst.busy) return;
    if (!dlg) dlg = buildDialog();
    dst.accountId = account.id;
    ['estc-max', 'estc-min', 'estc-note'].forEach(function (id) { $(id).value = ''; });
    $('estc-from').value = account.interestStart || A.today();
    Object.keys(FIELD).forEach(function (k) { setError($(FIELD[k]), ''); });
    if (!dlg.open) dlg.showModal();
    $('estc-from').focus();
  }
  function submitCond(e) {
    e.preventDefault();
    if (dst.busy) return;
    var v = E.validateCondition({ validFrom: $('estc-from').value, maxBalance: $('estc-max').value, minBalance: $('estc-min').value, note: $('estc-note').value }), first = null;
    Object.keys(FIELD).forEach(function (k) { var el = $(FIELD[k]); setError(el, v.errors[k] || ''); if (v.errors[k] && !first) first = el; });
    if (!v.ok) { if (first) first.focus(); return; }
    var btn = $('estc-save'); dst.busy = true; btn.disabled = true; btn.textContent = 'Guardando…';
    E.saveCondition(dst.accountId, v.values).then(function (r) {
      dst.busy = false; btn.disabled = false; btn.textContent = 'Guardar condiciones';
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close(); UI.toast('success', 'Condiciones guardadas.');
      document.dispatchEvent(new CustomEvent('estimateconditionschange'));
    });
  }

  window.EstimateUI = { mount: mount };
})();
