/* Vista general de Cuentas (F4.3): patrimonio total, una tarjeta por cuenta, distribución del dinero y evolución de los saldos.
   · Los datos llegan de Supabase: las cuentas y sus saldos las carga cuentas-ui.js (evento «accountschange») y el histórico lo pide
     window.AccountsOverview.loadHistory(). Aquí no hay ninguna cantidad escrita a mano.
   · Se actualiza solo: al entrar en Cuentas, al guardar una cuenta, al volver a la pestaña y cuando otra parte de la app avisa con
       document.dispatchEvent(new CustomEvent('movementschange'))   ← lo disparará Movimientos al registrar un movimiento o una transferencia.
   · Las transferencias no son ingresos ni gastos: aquí solo se muestran saldos.
   Solo usa componentes de F1 (.card, .chart, .chart-legend, .progress, .segmented, .badge, .notice). */
(function () {
  'use strict';
  var host = document.getElementById('cuentas-overview');
  var A = window.Accounts, O = window.AccountsOverview, UI = window.UI;
  if (!host || !A || !O) return;
  window.AccountsOverviewUI = true;   // cuentas-ui.js deja de pintar su propia rejilla de tarjetas

  var accounts = [], hist = { status: 'idle', rows: null, message: '' }, mode = 'total', range = 'all', token = 0, shown = [];
  var RANGES = [['3m', '3 meses'], ['6m', '6 meses'], ['1y', '1 año'], ['all', 'Todo']];
  var NBSP = '\u00a0';

  /* ---------- Formato ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function parts(n) { var p = Math.abs(n).toFixed(2).split('.'); return { neg: n < 0 && Math.abs(n) >= 0.005, int: group(p[0]), dec: p[1] }; }
  function moneyText(n) { var p = parts(n); return (p.neg ? '−' : '') + p.int + ',' + p.dec + NBSP + '€'; }
  function moneyHtml(n, size) {
    var p = parts(n);
    return '<span class="amount amount--' + (size || 'lg') + (p.neg ? ' amount--negative' : '') + '">' + (p.neg ? '−' : '') + p.int + '<span class="amount__decimals">,' + p.dec + '&nbsp;€</span></span>';
  }
  function eur0(n) { var r = Math.round(n); return (r < 0 ? '−' : '') + group(Math.abs(r)) + NBSP + '€'; }
  function pct(n) { return n.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + NBSP + '%'; }
  function rate(n) { return n == null ? null : Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + NBSP + '%'; }
  function dateLong(t) { return new Date(t).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
  function dateAxis(t, withYear) {
    return new Date(t).toLocaleDateString('es-ES', withYear ? { month: 'short', year: '2-digit', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
  }
  function cls(i) { return 'c' + (i % 5 + 1); }

  /* Orden estable: Santander, Revolut, Trade Republic (las iniciales) y después las demás por creación */
  function sorted(list) {
    var order = A.initial.map(function (d) { return String(d.bank).toLowerCase(); });
    return list.map(function (a, i) { var k = order.indexOf(String(a.bank || '').trim().toLowerCase()); return { a: a, k: k < 0 ? 99 : k, i: i }; })
      .sort(function (x, y) { return x.k - y.k || x.i - y.i; }).map(function (x) { return x.a; });
  }

  /* ---------- Tarjetas ---------- */
  function topHtml(sum) {
    var n = sum.active.length;
    return '<section class="card item-card" aria-labelledby="ov-total-l"><div class="stat"><span class="label" id="ov-total-l">Patrimonio total</span>' +
      moneyHtml(sum.total, 'hero') +
      '<span class="meta">Suma de ' + n + (n === 1 ? ' cuenta activa' : ' cuentas activas') + ' · saldos actuales</span></div></section>';
  }

  function cardHtml(a, i, sum) {
    var rem = a.kind === 'remunerada', r = a.currentRate, share = sum.shares[a.id] || 0, kind = A.kinds[a.kind] || a.kind;
    var tae = r && r.tae != null ? rate(r.tae) : null, tin = r && r.tin != null ? rate(r.tin) : null;
    var shareText = a.balance < 0 ? 'Saldo negativo: no entra en el reparto' : sum.hasShare && a.balance > 0 ? pct(share) + ' del dinero entre cuentas' : 'Sin saldo que repartir';
    return '<article class="card item-card ' + cls(i) + '" data-account="' + esc(a.id) + '" aria-label="' + esc(a.name) + (rem ? ', cuenta remunerada' : '') + '">' +
      '<div class="item-card__head"><span class="icon-box">' + icon(rem ? 'i-account-interest' : 'i-bank') + '</span>' +
      '<div class="item-card__title"><span class="item-card__name">' + esc(a.name) + '</span>' +
      (rem ? '<span class="meta"><span class="badge badge--accent">Remunerada</span></span>' : '<span class="meta">' + esc(kind) + '</span>') + '</div></div>' +
      '<div class="stat">' + moneyHtml(a.balance, 'lg') + '<span class="meta">Saldo actual</span></div>' +
      '<div class="item-card" style="gap:var(--sp-2)"><div class="progress" aria-hidden="true"><div class="progress__bar" style="width:' + Math.min(100, Math.max(0, share)).toFixed(1) + '%;background:var(--s)"></div></div>' +
      '<span class="meta">' + esc(shareText) + '</span></div>' +
      (rem ? '<div class="item-card__foot"><span>TAE vigente</span><span class="text-secondary">' + (tae ? esc(tae) : 'Sin indicar') + '</span></div>' : '') +
      '<div class="form-actions" style="justify-content:flex-start;margin-top:auto">' +
      '<button type="button" class="btn btn--secondary btn--sm" data-ficha="' + esc(a.id) + '" aria-label="Ver la ficha de ' + esc(a.name) + '">' + icon('i-info') + '<span class="btn__label">Ver ficha</span></button>' +
      '<button type="button" class="btn btn--ghost btn--icon btn--sm" data-editar="' + esc(a.id) + '" aria-label="Editar ' + esc(a.name) + '">' + icon('i-edit') + '</button></div></article>';
  }

  /* ---------- Distribución (sobre los saldos actuales) ---------- */
  function distHtml(sum) {
    var C = 2 * Math.PI * 40, off = 0, arcs = '', items = '', pos = sum.active.filter(function (a) { return a.balance > 0; }).length;
    var desc = [];
    sum.active.forEach(function (a, i) {
      var sh = sum.shares[a.id] || 0;
      if (sh > 0) {
        var len = sh / 100 * C, g = pos > 1 && len > 3 ? 1.5 : 0;
        arcs += '<circle class="' + cls(i) + '" cx="50" cy="50" r="40" stroke="var(--s)" stroke-dasharray="' + (len - g).toFixed(2) + ' ' + (C - len + g).toFixed(2) + '" stroke-dashoffset="' + (-off).toFixed(2) + '"/>';
        off += len; desc.push(a.name + ' ' + pct(sh));
      }
      items += '<li class="chart-legend__item ' + cls(i) + '"><span>' + esc(a.name) + '</span><span class="amount amount--xs">' + (sh > 0 ? pct(sh) : '—') + '</span></li>';
    });
    var body;
    if (!sum.hasShare) {
      body = '<div class="empty" style="border:0;padding:var(--sp-6)">' + icon('i-reports', 'icon--xl') + '<p>No hay saldo positivo que repartir.</p></div>';
    } else {
      body = '<div class="chart__split"><svg class="chart__donut" viewBox="0 0 100 100" role="img" aria-label="Distribución del dinero entre cuentas: ' + esc(desc.join(', ')) + '"><g transform="rotate(-90 50 50)"><circle cx="50" cy="50" r="40" stroke="var(--chart-grid)"/>' + arcs + '</g></svg>' +
        '<ul class="chart-legend" aria-label="Porcentaje de cada cuenta">' + items + '</ul></div>';
    }
    return '<section class="card chart" aria-labelledby="ov-dist-t"><div class="chart__head"><h3 id="ov-dist-t">Distribución</h3><span class="meta">Saldos actuales</span></div>' + body +
      (sum.hasNegative ? '<p class="meta">Las cuentas con saldo negativo no entran en el reparto, pero sí restan del patrimonio total.</p>' : '') + '</section>';
  }

  /* ---------- Evolución ---------- */
  function seriesToShow(h) {
    var from = O.rangeStart(range, O.toIso(h.today));
    var list = mode === 'total'
      ? (h.total ? [{ key: 'total', name: 'Patrimonio total', c: 's-line', points: h.total.points, start: h.total.start }] : [])
      : h.series.map(function (s) { return { key: s.id, name: s.name, c: cls(s.idx), points: s.points, start: s.start }; });
    // start = inicio real del seguimiento (no el del recorte por periodo)
    return list.map(function (s) { return { key: s.key, name: s.name, c: s.c, points: O.clip(s.points, from), start: s.start }; }).filter(function (s) { return s.points.length; });
  }

  function plotHtml(list, t0, t1, fallback) {
    var W = 300, H = 200, PAD = 8, span = t1 - t0, vals = [];
    list.forEach(function (s) { s.points.forEach(function (p) { vals.push(p.v); }); });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), realLo = lo, realHi = hi;   // el margen visual no es un dato
    if (hi - lo < 0.005) { var d = Math.max(1, Math.abs(hi) * 0.05); lo -= d; hi += d; }
    function X(t) { return span > 0 ? (t - t0) / span * W : W / 2; }
    function Y(v) { return H - PAD - (v - lo) / (hi - lo) * (H - 2 * PAD); }
    var grid = '', i;
    for (i = 0; i < 5; i++) { var gy = i === 4 ? H - 1 : i * (H / 4); grid += '<line x1="0" x2="' + W + '" y1="' + gy + '" y2="' + gy + '"/>'; }
    var shapes = '';
    list.forEach(function (s) {
      var pts = s.points, dPath = '', k;
      if (fallback || pts.length === 1 || span <= 0) {            // sin tramo que dibujar: solo los puntos reales
        pts.forEach(function (p) { shapes += '<path class="chart__dot ' + s.c + '" d="M' + X(p.t).toFixed(2) + ' ' + Y(p.v).toFixed(2) + 'h0.01"/>'; });
        return;
      }
      // escalón: se mantiene el saldo hasta el día del siguiente movimiento
      dPath = 'M' + X(pts[0].t).toFixed(2) + ' ' + Y(pts[0].v).toFixed(2);
      for (k = 1; k < pts.length; k++) dPath += 'H' + X(pts[k].t).toFixed(2) + 'V' + Y(pts[k].v).toFixed(2);
      if (s.key === 'total') shapes += '<path class="chart__area ' + s.c + '" d="' + dPath + 'V' + (H - 1) + 'H' + X(pts[0].t).toFixed(2) + 'Z"/>';
      shapes += '<path class="chart__line ' + s.c + '" d="' + dPath + '"/>';
    });
    return { svg: '<g class="chart__grid">' + grid + '</g>' + shapes, lo: realLo, hi: realHi };
  }

  function evoHtml() {
    var head = function (extra) { return '<div class="chart__head"><h3 id="ov-evo-t">Evolución</h3><span class="meta">' + extra + '</span></div>'; };
    if (hist.status === 'idle' || hist.status === 'loading') {
      return '<section class="card chart" aria-labelledby="ov-evo-t" aria-busy="true">' + head('Saldos') + '<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando evolución…</div></section>';
    }
    var h = O.buildHistory(sorted(accounts).filter(function (a) { return !a.isArchived; }), hist.rows, A.today(), hist.future || null), notes = '', fallback = hist.rows == null;
    // h.series sigue el orden de las tarjetas (idx), así los colores coinciden
    var list = seriesToShow(h);
    shown = list;

    if (hist.status === 'pending') notes += '<p class="notice notice--warning" role="status">' + icon('i-warning') + '<span>' + esc(hist.message) + '</span></p>';
    else if (hist.status === 'error') notes += '<p class="notice notice--error" role="alert">' + icon('i-error') + '<span>' + esc(hist.message) + ' <button type="button" class="btn btn--secondary btn--sm" data-retry-history>Reintentar</button></span></p>';
    if (h.notes.mismatch.length) notes += '<p class="notice notice--warning" role="status">' + icon('i-warning') + '<span>El histórico de ' + esc(h.notes.mismatch.join(', ')) + ' no coincide con su saldo actual. Revisa que la vista account_balance_history use el mismo criterio que account_balances.</span></p>';

    var controls = '<div class="ov-controls"><div class="segmented" role="group" aria-label="Qué mostrar">' +
      '<button type="button" data-mode="total" aria-pressed="' + (mode === 'total') + '">Total</button><button type="button" data-mode="cuentas" aria-pressed="' + (mode === 'cuentas') + '">Por cuenta</button></div>' +
      '<div class="segmented" role="group" aria-label="Periodo de la gráfica">' + RANGES.map(function (r) { return '<button type="button" data-range="' + r[0] + '" aria-pressed="' + (range === r[0]) + '">' + r[1] + '</button>'; }).join('') + '</div></div>';

    if (!list.length) {
      var why = mode === 'total' && !h.total && h.series.length
        ? 'El patrimonio total necesita el saldo inicial y su fecha en todas las cuentas' + (h.notes.noStart.length ? ' (falta en ' + esc(h.notes.noStart.join(', ')) + ')' : '') + '.'
        : 'Aún no hay datos suficientes para esta gráfica.';
      return '<section class="card chart" aria-labelledby="ov-evo-t">' + head('Saldos') + controls + notes + '<div class="empty" style="border:0;padding:var(--sp-6)">' + icon('i-reports', 'icon--xl') + '<p>' + why + '</p></div></section>';
    }

    var t0 = Math.min.apply(null, list.map(function (s) { return s.points[0].t; })), t1 = h.today;
    var plot = plotHtml(list, t0, t1, fallback), withYear = (t1 - t0) > 300 * O.DAY, xs = '', n;
    var prevLbl = null;   // con un periodo corto (1-2 días) varias marcas caen en el mismo día: solo se escribe la primera
    for (n = 0; n < 5; n++) {
      var lbl = t1 > t0 ? dateAxis(t0 + (t1 - t0) * n / 4, withYear) : (n === 0 ? dateAxis(t0, withYear) : '');
      xs += '<span>' + (lbl === prevLbl ? '' : lbl) + '</span>'; if (lbl) prevLbl = lbl;
    }

    var cur = list.map(function (s) { return s.name + ' ' + moneyText(s.points[s.points.length - 1].v); }).join(', ');
    var label = 'Evolución de ' + (mode === 'total' ? 'el patrimonio total' : 'los saldos por cuenta') + ' desde ' + dateLong(t0) + '. Saldo actual: ' + cur + '.';
    var legend = '<ul class="chart-legend" aria-label="Series de la gráfica">' + list.map(function (s) {
      return '<li class="chart-legend__item ' + s.c + '"><span>' + esc(s.name) + '</span><span class="amount amount--xs">' + moneyText(s.points[s.points.length - 1].v) + '</span></li>';
    }).join('') + '</ul>';

    var foot = [];
    if (fallback) foot.push(mode === 'total' ? 'Sin histórico solo se conoce el patrimonio de hoy.' : 'Solo se muestran el saldo inicial y el saldo actual de cada cuenta.');
    else if (t1 <= t0) foot.push('El seguimiento empieza hoy: la gráfica se irá completando con los movimientos.');
    if (mode === 'total' && h.total && !fallback) foot.push('Patrimonio total desde ' + dateLong(h.total.start) + ', primer día con todas las cuentas en seguimiento.');
    if (mode === 'cuentas') foot.push(list.map(function (s) { return s.name + ' desde ' + dateLong(s.start); }).join(' · ') + '. Nada anterior al inicio del seguimiento.');
    if (h.notes.noStart.length && mode === 'cuentas') foot.push('Sin fecha de saldo inicial: ' + esc(h.notes.noStart.join(', ')) + '.');

    return '<section class="card chart" aria-labelledby="ov-evo-t">' + head(eur0(plot.lo) === eur0(plot.hi) ? 'Saldos' : 'De ' + eur0(plot.lo) + ' a ' + eur0(plot.hi)) + controls + notes +
      '<div class="ov-plot" id="ov-plot" data-t0="' + t0 + '" data-t1="' + t1 + '"><svg class="chart__plot" viewBox="0 0 300 200" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '">' + plot.svg + '</svg>' +
      '<div class="ov-guide" id="ov-guide" hidden></div><div class="chart-tooltip ov-tip" id="ov-tip" role="presentation" hidden></div></div>' +
      '<div class="chart__x" aria-hidden="true">' + xs + '</div>' + legend +
      (foot.length ? '<p class="meta">' + foot.join(' ') + '</p>' : '') + '</section>';
  }

  /* ---------- Pintado ---------- */
  function render() {
    var list = sorted(accounts), sum = O.summarize(list);
    if (!sum.active.length) { host.innerHTML = ''; return; }          // sin cuentas: lo gestiona cuentas-ui (cuentas iniciales)
    host.innerHTML = '<div class="layout">' +
      '<div class="col-12">' + topHtml(sum) + '</div>' +
      '<div class="col-12"><div class="grid grid--3" aria-label="Mis cuentas" role="group">' + sum.active.map(function (a, i) { return cardHtml(a, i, sum); }).join('') + '</div></div>' +
      '<div class="col-4" id="ov-dist">' + distHtml(sum) + '</div>' +
      '<div class="col-8" id="ov-evo">' + evoHtml() + '</div></div>';
  }
  function renderEvo() { var el = document.getElementById('ov-evo'); if (el) el.innerHTML = evoHtml(); }

  /* ---------- Histórico ---------- */
  function loadHistory() {
    var my = ++token;
    if (hist.status === 'idle') { hist.status = 'loading'; renderEvo(); }
    return O.loadHistory().then(function (r) {
      if (my !== token) return;                                        // llegó otra carga más reciente
      if (r.ok) hist = { status: 'ok', rows: r.rows, future: r.future || null, message: '' };
      else hist = { status: r.pending ? 'pending' : 'error', rows: null, message: r.message };
      renderEvo();
    });
  }

  /* ---------- Cursor / tacto sobre la gráfica ---------- */
  function showTip(clientX) {
    var plot = document.getElementById('ov-plot'), tip = document.getElementById('ov-tip'), guide = document.getElementById('ov-guide');
    if (!plot || !tip || !shown.length) return;
    var r = plot.getBoundingClientRect(), t0 = +plot.dataset.t0, t1 = +plot.dataset.t1;
    var f = Math.min(1, Math.max(0, (clientX - r.left) / (r.width || 1)));
    var t = t1 > t0 ? Math.round((t0 + f * (t1 - t0)) / O.DAY) * O.DAY : t0;
    var lines = shown.map(function (s) {
      var v = O.valueAt(s.points, t);
      return v == null ? '' : '<span class="chart-legend__item ' + s.c + '"><span>' + esc(s.name) + '</span><span class="amount amount--xs">' + moneyText(v) + '</span></span>';
    }).join('');
    if (!lines) { tip.hidden = true; guide.hidden = true; return; }
    tip.innerHTML = '<span class="meta">' + dateLong(t) + '</span>' + lines;
    tip.hidden = false; guide.hidden = false;
    var x = t1 > t0 ? (t - t0) / (t1 - t0) * r.width : r.width / 2;
    guide.style.left = x + 'px';
    tip.style.left = x + 'px'; tip.style.transform = x > r.width * 0.55 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)';
  }
  function hideTip() { var tip = document.getElementById('ov-tip'), g = document.getElementById('ov-guide'); if (tip) tip.hidden = true; if (g) g.hidden = true; }

  /* ---------- Eventos ---------- */
  host.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ficha && window.CuentasUI) window.CuentasUI.openDetail(b.dataset.ficha);
    else if (b.dataset.editar && window.CuentasUI) window.CuentasUI.openEdit(b.dataset.editar);
    else if (b.dataset.mode) { mode = b.dataset.mode; renderEvo(); var m = host.querySelector('[data-mode="' + mode + '"]'); if (m) m.focus(); }
    else if (b.dataset.range) { range = b.dataset.range; renderEvo(); var r = host.querySelector('[data-range="' + range + '"]'); if (r) r.focus(); }
    else if (b.hasAttribute('data-retry-history')) { hist.status = 'idle'; loadHistory(); }
  });
  host.addEventListener('pointermove', function (e) { if (e.target.closest && e.target.closest('#ov-plot')) showTip(e.clientX); });
  host.addEventListener('pointerdown', function (e) { if (e.target.closest && e.target.closest('#ov-plot')) showTip(e.clientX); });
  host.addEventListener('pointerleave', hideTip);
  host.addEventListener('pointercancel', hideTip);

  // Cuentas cargadas o actualizadas por cuentas-ui.js (alta, edición, volver a la sección…) → se repinta y se refresca el histórico
  document.addEventListener('accountschange', function (e) {
    accounts = (e.detail && e.detail.accounts) || [];
    render();
    if (accounts.some(function (a) { return !a.isArchived; })) loadHistory();
  });
  // Un movimiento o una transferencia nuevos cambian saldos e histórico: se vuelve a pedir todo a Supabase
  document.addEventListener('movementschange', function () { if (window.CuentasUI) window.CuentasUI.refresh(); });
  // Al volver a la pestaña con Cuentas abierta, se refresca (por si se registró algo desde otro dispositivo)
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && window.App && window.App.section() === 'cuentas' && window.CuentasUI) window.CuentasUI.refresh();
  });
})();
