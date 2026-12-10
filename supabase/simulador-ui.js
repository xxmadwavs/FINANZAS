/* Informes · Simulador de gastos futuros. Interfaz; el cálculo está en simulador.js (window.Simulator) y los datos en simulations.js.
   · Escenarios guardados en Supabase (tabla simulations, solo los propios). Crear, renombrar y borrar.
   · Base: media real de los últimos 6 meses completos (editable por escenario; vacío = automático).
   · Conceptos «y si…»: nombre, importe, gasto o ingreso, frecuencia, desde y hasta.
   · Resultado: gasto nuevo al mes, % del sueldo, ahorro mensual y en 12 meses con y sin el escenario, patrimonio estimado,
     meses en negativo y gráfica del ahorro acumulado (con el escenario: línea continua; sin él: discontinua, como el resto de gráficas).
   · Es una estimación: nunca crea movimientos ni cambia saldos. */
(function () {
  'use strict';
  var root = document.getElementById('informes-sim');
  var Sim = window.Simulator, DB = window.Simulations, D = window.Dashboard, A = window.Accounts, UI = window.UI;
  if (!root || !Sim || !DB || !D || !A) return;
  var SEC = 'informes', VW = 600, VH = 200;
  var st = { loaded: false, busy: false, list: [], cur: null, base: null, worth: null, range: null, baseErr: null, listErr: null, missing: false, editing: null, armedDel: false,
    recs: [], fixed: [], fixedMissing: false, fixedErr: null, fEditing: null };
  var model = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function money(n) { return D.money(n); }
  function signed(n) { return (n > 0.004 ? '+' : '') + D.money(n); }
  function pct(n) { return n == null ? '—' : n.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %'; }
  var MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  function monthText(k, short) { var m = MES[+k.slice(5, 7) - 1]; return (short ? m.slice(0, 3) : m) + ' ' + k.slice(0, 4); }
  function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  function today() { return A.today(); }
  function toInput(n) { return n == null ? '' : A.toInput ? A.toInput(n) : String(n).replace('.', ','); }

  /* ---------- Carga ---------- */
  function load() {
    if (st.busy) return;
    st.busy = true;
    if (!st.loaded) root.innerHTML = '<section class="card col-12 sim-card" aria-busy="true"><span class="label">Simulador de gastos futuros</span><span class="meta">Cargando…</span></section>';
    Promise.all([DB.list(), DB.loadBase(), DB.listFixed()]).then(function (r) {
      st.busy = false; st.loaded = true;
      st.missing = !!r[0].missingTable; st.listErr = r[0].ok ? null : r[0].message;
      if (r[0].ok) { st.list = r[0].items; if (!st.cur || !st.list.some(function (s) { return s.id === st.cur; })) st.cur = st.list.length ? st.list[0].id : null; }
      st.baseErr = r[1].ok ? null : r[1].message;
      if (r[1].ok) { st.base = r[1].base; st.worth = r[1].worth; st.range = r[1].range; st.recs = (r[1].recs || []).filter(Sim.recurrenceCounts); }
      st.fixedMissing = !!r[2].missing || !DB.has142(); st.fixedErr = r[2].ok ? null : r[2].message; if (r[2].ok) st.fixed = r[2].items;
      render();
    });
  }
  function current() { return st.list.filter(function (s) { return s.id === st.cur; })[0] || null; }
  function extras() { return st.fixed.map(function (f) { var v = Sim.validateFixed(f); return v.ok ? v.value : null; }).filter(Boolean); }
  function split() { return st.base ? Sim.splitBase(st.base, st.recs, extras()) : null; }
  /* Base del escenario: sueldo base, gastos variables (media real menos fijos, o escritos a mano) y fijos de cada mes proyectado */
  function effectiveBase(s) {
    var b = st.base || { income: 0, expense: 0 }, sp = split(), keys = Sim.monthKeys(today()), fx = Sim.fixedByMonth(st.recs, extras(), keys), fixed = {};
    keys.forEach(function (k) { fixed[k] = fx[k] / 100; });
    return { income: s && s.baseIncome != null ? s.baseIncome : b.income,
      variable: s && s.baseExpense != null ? s.baseExpense : sp ? sp.variable : b.expense,
      fixed: fixed, incomes: (s && s.incomeMonths) || {}, split: sp,
      manual: !!(s && (s.baseIncome != null || s.baseExpense != null)) };
  }

  /* ---------- Guardado ---------- */
  function save(changes, ok) {
    var s = current(); if (!s) return Promise.resolve();
    return DB.update(s.id, changes).then(function (r) {
      if (!r.ok) { UI.toast.error(r.message); render(); return; }
      st.list = st.list.map(function (x) { return x.id === r.item.id ? r.item : x; });
      if (ok) UI.toast('success', ok);
      render();
    });
  }

  /* ---------- Pintado ---------- */
  function intro() {
    return '<div class="chart__head"><h3 id="sim-t">Simulador de gastos futuros</h3></div>' +
      '<p class="meta sim-intro">Prueba gastos o ingresos nuevos (un entrenador, una suscripción, una subida de sueldo…) y mira cómo cambiarían tu ahorro y lo que te queda del sueldo en los próximos 12 meses. Es una estimación: no crea movimientos ni cambia saldos.</p>';
  }
  function scenarioBar() {
    var s = current();
    var opts = st.list.map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === st.cur ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('');
    return '<div class="sim-bar">' +
      (st.list.length ? '<div class="field sim-bar__pick"><label class="label" for="sim-pick">Escenario</label><select class="select" id="sim-pick">' + opts + '</select></div>' : '') +
      '<form class="sim-bar__new" id="sim-new" novalidate><div class="field"><label class="label" for="sim-new-name">' + (st.list.length ? 'Nuevo escenario' : 'Crea tu primer escenario') + '</label>' +
      '<div class="sim-inline"><input class="input" id="sim-new-name" maxlength="60" placeholder="p. ej. Entrenador + nutricionista" autocomplete="off"><button type="submit" class="btn btn--secondary">' + icon('i-plus') + 'Crear</button></div></div></form>' +
      (s ? '<div class="sim-bar__acts"><button type="button" class="btn btn--ghost btn--sm" id="sim-rename">Renombrar</button>' +
        '<button type="button" class="btn btn--ghost btn--sm" id="sim-del">' + (st.armedDel ? 'Confirmar: borrar «' + esc(s.name) + '»' : 'Borrar escenario') + '</button></div>' : '') +
      '</div>';
  }
  function baseCard(s) {
    var b = effectiveBase(s), auto = st.base, sp = b.split;
    var src = auto ? 'Media real de ' + esc(monthText(auto.from)) + (auto.months > 1 ? ' a ' + esc(monthText(auto.to)) : '') + ' (' + auto.months + (auto.months === 1 ? ' mes completo' : ' meses completos') + '): ingresos ' + esc(money(auto.income)) + ' y gastos ' + esc(money(auto.expense)) + ' al mes' +
        (sp ? ', de los que ' + esc(money(sp.fixed)) + ' son gastos fijos y ' + esc(money(sp.variable)) + ' variables.' : '.')
      : 'Todavía no hay meses completos con movimientos para calcular la media: escribe tu sueldo y tus gastos variables.';
    return '<section class="card col-12 sim-card" aria-labelledby="sim-base-t"><div class="chart__head"><h3 id="sim-base-t">Punto de partida</h3>' +
      '<span class="meta">' + (b.manual ? 'Escrito a mano en este escenario' : 'Automático') + '</span></div>' +
      '<p class="meta">' + src + ' Mismas reglas que Inicio: sin transferencias ni intereses estimados. Los gastos fijos van aparte (más abajo) para no contarlos dos veces.</p>' +
      (sp && sp.negative ? '<div class="notice notice--warning">' + icon('i-warning') + '<span>Tus gastos fijos suman más que tu gasto medio real de esos meses. Revisa los importes o escribe tus gastos variables a mano.</span></div>' : '') +
      '<div class="sim-grid2">' +
      '<div class="field"><label class="label" for="sim-inc">Sueldo base al mes</label><input class="input" id="sim-inc" inputmode="decimal" placeholder="' + esc(auto ? toInput(auto.income) : '0,00') + '" value="' + esc(s && s.baseIncome != null ? toInput(s.baseIncome) : '') + '"></div>' +
      '<div class="field"><label class="label" for="sim-exp">Gastos variables al mes</label><input class="input" id="sim-exp" inputmode="decimal" placeholder="' + esc(sp ? toInput(sp.variable) : auto ? toInput(auto.expense) : '0,00') + '" value="' + esc(s && s.baseExpense != null ? toInput(s.baseExpense) : '') + '"></div>' +
      '</div><div class="sim-inline"><span class="field__hint">Déjalo vacío para usar la media real. El sueldo de meses concretos se cambia en «Sueldo de cada mes».</span>' + (b.manual ? '<button type="button" class="btn btn--ghost btn--sm" id="sim-auto">Usar la media real</button>' : '') + '</div></section>';
  }
  /* ---------- Sueldo de cada mes ---------- */
  function salaryCard(s) {
    var b = effectiveBase(s), keys = Sim.monthKeys(today()), over = s.incomeMonths || {}, n = Object.keys(over).filter(function (k) { return keys.indexOf(k) >= 0; }).length;
    if (st.fixedMissing) return '<section class="card col-12 sim-card"><div class="chart__head"><h3>Sueldo de cada mes</h3></div><div class="notice notice--info">' + icon('i-info') + '<span>' + esc(DB.messages.tabla142) + '</span></div></section>';
    return '<section class="card col-12 sim-card" aria-labelledby="sim-sal-t"><div class="chart__head"><h3 id="sim-sal-t">Sueldo de cada mes</h3><span class="meta">' + (n ? n + (n === 1 ? ' mes cambiado' : ' meses cambiados') : 'Todos con el sueldo base') + '</span></div>' +
      '<p class="meta">Cambia solo los meses distintos: paga extra, una subida, un mes con menos horas… Vacío = sueldo base (' + esc(money(b.income)) + ').</p>' +
      '<div class="sim-months">' + keys.map(function (k) {
        return '<div class="field"><label class="label" for="sim-m-' + k + '">' + esc(cap(monthText(k))) + '</label><input class="input" id="sim-m-' + k + '" data-sim-month="' + k + '" inputmode="decimal" placeholder="' + esc(toInput(b.income)) + '" value="' + esc(over[k] != null ? toInput(over[k]) : '') + '"></div>';
      }).join('') + '</div>' + (n ? '<div><button type="button" class="btn btn--ghost btn--sm" id="sim-m-reset">Volver todos al sueldo base</button></div>' : '') + '</section>';
  }
  /* ---------- Gastos fijos ---------- */
  var MESES_OPT = MES.map(function (m, i) { return '<option value="' + (i + 1) + '">' + cap(m) + '</option>'; });
  function fixedCard() {
    var keys = Sim.monthKeys(today()), recs = st.recs, ex = st.fixed, fe = st.fEditing, e = fe != null ? ex.filter(function (f) { return f.id === fe; })[0] : null;
    var fx = Sim.fixedByMonth(recs, extras(), keys), avg = keys.reduce(function (t, k) { return t + fx[k]; }, 0) / keys.length / 100;
    var recRows = recs.length ? '<ul class="sim-items">' + recs.map(function (r) {
      return '<li class="sim-item"><span class="sim-item__main"><span>' + esc(r.name) + ' · <span class="amount amount--xs">−' + esc(money(r.amount)) + '</span></span>' +
        '<span class="meta">' + esc((window.Recurrences && Recurrences.freq(r.frequency) || {}).label || r.frequency) + (r.frequency === 'mensual' ? '' : ' · ≈ ' + esc(money(Sim.recurrenceMonthly(r))) + ' al mes') + (r.end_date ? ' · hasta ' + esc(monthText(String(r.end_date).slice(0, 7))) : '') + '</span></span></li>';
    }).join('') + '</ul>' : '<p class="meta">No tienes gastos recurrentes activos.</p>';
    var exRows = ex.length ? '<ul class="sim-items">' + ex.map(function (f) {
      return '<li class="sim-item' + (fe === f.id ? ' is-editing' : '') + '"><span class="sim-item__main"><span>' + esc(f.name) + ' · <span class="amount amount--xs">−' + esc(money(f.amount)) + '</span></span>' +
        '<span class="meta">' + esc(Sim.FIXED_LABEL[f.freq] || f.freq) + (f.payMonth && f.freq !== 'mensual' ? ' · en ' + esc(MES[f.payMonth - 1]) + (f.freq !== 'anual' ? ' (primer pago del año)' : '') : '') + (f.freq !== 'mensual' ? ' · ≈ ' + esc(money(Sim.fixedMonthly(f))) + ' al mes' : '') + (f.end ? ' · hasta ' + esc(monthText(f.end)) : '') + '</span></span>' +
        '<span class="sim-item__acts"><button type="button" class="btn btn--ghost btn--sm" data-fx-edit="' + esc(f.id) + '">Editar</button><button type="button" class="btn btn--ghost btn--sm" data-fx-rm="' + esc(f.id) + '">Quitar</button></span></li>';
    }).join('') + '</ul>' : '<p class="meta">Añade aquí los fijos que no tengas en Recurrentes: luz, agua, móvil, internet, seguros…</p>';
    var v = e || { name: '', amount: '', freq: 'mensual', payMonth: null, end: null };
    var form = st.fixedMissing ? '<div class="notice notice--info">' + icon('i-info') + '<span>' + esc(DB.messages.tabla142) + '</span></div>' :
      '<form class="sim-form" id="fx-form" novalidate><h4 class="sim-form__t">' + (e ? 'Editar gasto fijo' : 'Añadir otro gasto fijo') + '</h4><div class="sim-grid">' +
      '<div class="field" id="fx-f-name"><label class="label" for="fx-name">Concepto</label><input class="input" id="fx-name" maxlength="60" value="' + esc(v.name) + '" placeholder="Luz" autocomplete="off"></div>' +
      '<div class="field" id="fx-f-amount"><label class="label" for="fx-amount">Importe</label><input class="input" id="fx-amount" inputmode="decimal" value="' + esc(e ? toInput(v.amount) : '') + '" placeholder="0,00"></div>' +
      '<div class="field"><label class="label" for="fx-freq">Frecuencia</label><select class="select" id="fx-freq">' + Object.keys(Sim.FIXED_FREQS).map(function (f) { return '<option value="' + f + '"' + (f === v.freq ? ' selected' : '') + '>' + esc(Sim.FIXED_LABEL[f]) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field" id="fx-f-pay"' + (v.freq === 'mensual' ? ' hidden' : '') + '><label class="label" for="fx-pay">Se paga en</label><select class="select" id="fx-pay">' + MESES_OPT.map(function (o, i) { return i + 1 === (v.payMonth || +today().slice(5, 7)) ? o.replace('">', '" selected>') : o; }).join('') + '</select></div>' +
      '<div class="field"><label class="label" for="fx-end">Hasta</label><select class="select" id="fx-end">' + monthOptions(v.end, true) + '</select></div>' +
      '</div><div class="sim-inline"><button type="submit" class="btn btn--primary">' + (e ? 'Guardar cambios' : 'Añadir') + '</button>' + (e ? '<button type="button" class="btn btn--ghost" id="fx-cancel">Cancelar</button>' : '') + '</div></form>';
    return '<section class="card col-12 sim-card" aria-labelledby="sim-fx-t"><div class="chart__head"><h3 id="sim-fx-t">Gastos fijos</h3><span class="meta">≈ ' + esc(money(avg)) + ' al mes de media</span></div>' +
      '<p class="meta">Son los mismos en todos los escenarios. Se cuentan en el mes en que toca pagarlos.</p>' +
      '<h4 class="sim-form__t">De tus Recurrentes</h4>' + recRows + '<p class="field__hint">Se cambian en Movimientos → Recurrentes. Solo cuentan los gastos activos.</p>' +
      '<h4 class="sim-form__t">Otros gastos fijos</h4>' + (st.fixedErr ? '<p class="meta">' + esc(st.fixedErr) + '</p>' : exRows) + form + '</section>';
  }
  function monthOptions(sel, withNone) {
    var first = Sim.addMonths(today().slice(0, 7), 1), out = withNone ? '<option value=""' + (!sel ? ' selected' : '') + '>Sin fin</option>' : '';
    var keys = []; for (var i = 0; i < 24; i++) keys.push(Sim.addMonths(first, i));
    if (sel && keys.indexOf(sel) < 0) keys.unshift(sel);
    return out + keys.map(function (k) { return '<option value="' + k + '"' + (k === sel ? ' selected' : '') + '>' + esc(cap(monthText(k))) + '</option>'; }).join('');
  }
  function itemsCard(s) {
    var items = s.items, ed = st.editing, e = ed != null && ed >= 0 ? items[ed] : null;
    var rows = items.length ? '<ul class="sim-items">' + items.map(function (it, i) {
      return '<li class="sim-item' + (ed === i ? ' is-editing' : '') + '"><span class="sim-item__main"><span>' + esc(it.name) + ' · <span class="amount amount--xs">' + (it.kind === 'gasto' ? '−' : '+') + esc(money(it.amount)) + '</span></span>' +
        '<span class="meta">' + esc(Sim.FREQ_LABEL[it.freq]) + ' · ' + (it.freq === 'unico' ? 'en ' : 'desde ') + esc(monthText(it.from)) + (it.to && it.freq !== 'unico' ? ' hasta ' + esc(monthText(it.to)) : '') + '</span></span>' +
        '<span class="sim-item__acts"><button type="button" class="btn btn--ghost btn--sm" data-sim-edit="' + i + '">Editar</button><button type="button" class="btn btn--ghost btn--sm" data-sim-rm="' + i + '">Quitar</button></span></li>';
    }).join('') + '</ul>' : '<p class="meta">Añade lo que quieras probar: por ejemplo, «Entrenador personal», 200 €, cada mes.</p>';
    var v = e || { name: '', amount: '', kind: 'gasto', freq: 'mensual', from: Sim.addMonths(today().slice(0, 7), 1), to: null };
    var form = items.length >= Sim.MAX_ITEMS && !e ? '<p class="meta">Máximo ' + Sim.MAX_ITEMS + ' conceptos por escenario.</p>' :
      '<form class="sim-form" id="sim-form" novalidate><h4 class="sim-form__t">' + (e ? 'Editar concepto' : 'Añadir concepto') + '</h4>' +
      '<div class="segmented" role="group" aria-label="Tipo"><button type="button" data-sim-kind="gasto" aria-pressed="' + (v.kind === 'gasto') + '">Gasto</button><button type="button" data-sim-kind="ingreso" aria-pressed="' + (v.kind === 'ingreso') + '">Ingreso</button></div>' +
      '<div class="sim-grid">' +
      '<div class="field" id="sim-f-name"><label class="label" for="sim-name">Concepto</label><input class="input" id="sim-name" maxlength="60" value="' + esc(v.name) + '" placeholder="Entrenador personal" autocomplete="off"></div>' +
      '<div class="field" id="sim-f-amount"><label class="label" for="sim-amount">Importe</label><input class="input" id="sim-amount" inputmode="decimal" value="' + esc(e ? toInput(v.amount) : '') + '" placeholder="0,00"></div>' +
      '<div class="field"><label class="label" for="sim-freq">Frecuencia</label><select class="select" id="sim-freq">' + Sim.FREQS.map(function (f) { return '<option value="' + f + '"' + (f === v.freq ? ' selected' : '') + '>' + esc(Sim.FREQ_LABEL[f]) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label class="label" for="sim-from">' + (v.freq === 'unico' ? 'Mes' : 'Desde') + '</label><select class="select" id="sim-from">' + monthOptions(v.from) + '</select></div>' +
      '<div class="field" id="sim-f-to"' + (v.freq === 'unico' ? ' hidden' : '') + '><label class="label" for="sim-to">Hasta</label><select class="select" id="sim-to">' + monthOptions(v.to, true) + '</select></div>' +
      '</div><div class="sim-inline"><button type="submit" class="btn btn--primary">' + (e ? 'Guardar cambios' : 'Añadir') + '</button>' + (e ? '<button type="button" class="btn btn--ghost" id="sim-cancel">Cancelar</button>' : '') + '</div></form>';
    return '<section class="card col-12 sim-card" aria-labelledby="sim-items-t"><div class="chart__head"><h3 id="sim-items-t">Gastos e ingresos nuevos</h3>' +
      '<span class="meta">' + items.length + (items.length === 1 ? ' concepto' : ' conceptos') + '</span></div>' + rows + form + '</section>';
  }

  /* ---------- Resultado ---------- */
  function tile(label, main, sub) { return '<div class="sim-tile"><span class="label">' + label + '</span><span class="amount amount--sm">' + main + '</span>' + (sub ? '<span class="meta">' + sub + '</span>' : '') + '</div>'; }
  function niceStep(span) { var raw = span / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }
  function scale(vals) {
    var lo = Math.min.apply(null, vals.concat([0])), hi = Math.max.apply(null, vals.concat([0]));
    if (hi - lo < 1) { lo -= 50; hi += 50; }
    var step = niceStep(hi - lo), a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, ticks = [];
    for (var v = a; v <= b + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
    return { lo: a, hi: b, step: step, ticks: ticks };
  }
  function X(i) { return i / 11 * VW; }
  function axisMoney(n) { return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('es-ES', { maximumFractionDigits: 0, useGrouping: 'always' }) + ' €'; }
  function chart(p) {
    var ms = p.months, vals = [];
    ms.forEach(function (m) { vals.push(m.acc, m.accBase); });
    var sc = scale(vals), Y = function (v) { return VH - (v - sc.lo) / (sc.hi - sc.lo) * VH; };
    var grid = sc.ticks.map(function (t) { return '<line x1="0" x2="' + VW + '" y1="' + Y(t).toFixed(2) + '" y2="' + Y(t).toFixed(2) + '"' + (t === 0 ? ' class="sim-zero"' : '') + '/>'; }).join('');
    var ylab = sc.ticks.map(function (t) { return '<span style="top:' + (Y(t) / VH * 100).toFixed(3) + '%">' + esc(axisMoney(t)) + '</span>'; }).join('');
    function path(key, cls) { return '<path class="chart__line ' + cls + '" d="' + ms.map(function (m, i) { return (i ? 'L' : 'M') + X(i).toFixed(2) + ' ' + Y(m[key]).toFixed(2); }).join('') + '"/>'; }
    var xl = ms.map(function (m, i) {
      var t = MES[+m.key.slice(5) - 1].slice(0, 3) + (i === 0 || m.key.slice(5) === '01' ? ' ' + m.key.slice(2, 4) : '');   // «ene 27»
      var left = X(i) / VW * 100;
      return '<span class="' + (i % 2 ? 'wc-x-odd' : '') + (i % 3 ? ' sim-x-3' : '') + '" style="left:' + left.toFixed(2) + '%;transform:translateX(' + (i === 0 ? '0' : i === 11 ? '-100%' : '-50%') + ')">' + esc(t) + '</span>';
    }).join('');
    var s = p.summary, label = 'Ahorro acumulado de ' + monthText(s.first) + ' a ' + monthText(s.last) + ': con el escenario ' + money(s.total12After) + ', sin él ' + money(s.total12Before) + '. Usa las flechas para recorrer los meses.';
    model = { p: p, Y: Y };
    return '<h4 class="sim-chart-t">Ahorro acumulado en los próximos 12 meses</h4>' +
      '<p class="wc-read" id="sim-read" aria-hidden="true"><span class="meta">Toca la gráfica para ver el valor de cada mes.</span></p>' +
      '<div class="wc-frame"><div class="wc-y" aria-hidden="true">' + ylab + '</div>' +
      '<div class="ov-plot wc-plot" id="sim-plot" tabindex="0" role="img" aria-label="' + esc(label) + '">' +
      '<svg class="chart__plot" viewBox="0 0 ' + VW + ' ' + VH + '" preserveAspectRatio="none" aria-hidden="true" focusable="false"><g class="chart__grid">' + grid + '</g>' +
      path('accBase', 'chart__line--compare wc-prev') + path('acc', 'wc-cur') + '</svg>' +
      '<div class="ov-guide" hidden></div><span class="wc-mark wc-mark--cur" hidden></span><span class="wc-mark wc-mark--prev" hidden></span>' +
      '<div class="chart-tooltip ov-tip" id="sim-tip" role="status" aria-live="polite" hidden></div></div><div class="wc-x" aria-hidden="true">' + xl + '</div></div>' +
      '<ul class="chart-legend" aria-label="Series de la gráfica"><li class="chart-legend__item wc-key-cur">Con el escenario</li><li class="chart-legend__item wc-key-prev">Sin el escenario</li></ul>';
  }
  function table(p) {
    return '<details class="wc-data"><summary>Ver los valores mes a mes</summary><div class="table-wrap"><table class="table"><thead><tr><th scope="col">Mes</th><th scope="col" class="num">Gastos nuevos</th>' +
      '<th scope="col" class="num">Ingresos nuevos</th><th scope="col" class="num">Ahorro del mes</th><th scope="col" class="num">Sin el escenario</th><th scope="col" class="num">Acumulado</th></tr></thead><tbody>' +
      p.months.map(function (m) {
        return '<tr><th scope="row">' + esc(cap(monthText(m.key))) + '</th><td class="num">' + esc(money(m.salary)) + '</td><td class="num">' + esc(money(m.fixed)) + '</td><td class="num">' + esc(m.extraExpense ? '−' + money(m.extraExpense) : '—') + '</td><td class="num">' + esc(m.extraIncome ? '+' + money(m.extraIncome) : '—') +
          '</td><td class="num">' + esc(money(m.saving)) + '</td><td class="num">' + esc(money(m.savingBase)) + '</td><td class="num">' + esc(money(m.acc)) + '</td></tr>';
      }).join('') + '</tbody></table></div></details>';
  }
  function resultCard(s) {
    var b = effectiveBase(s);
    if (!(b.income > 0) && !(b.variable > 0)) return '<section class="card col-12 sim-card"><div class="chart__head"><h3>Resultado</h3></div><p class="meta">Escribe tus ingresos y gastos al mes para ver el resultado.</p></section>';
    var p = Sim.project(b, s.items, today(), st.worth), u = p.summary, hasItems = s.items.length > 0;
    var warn = u.negativeMonths.length ? '<div class="notice notice--warning">' + icon('i-warning') + '<span><span class="notice__title">' + (u.negativeMonths.length === 1 ? 'Un mes en negativo' : u.negativeMonths.length + ' meses en negativo') + '</span>' +
      'Con este escenario gastarías más de lo que ingresas en ' + esc(u.negativeMonths.map(function (k) { return monthText(k); }).join(', ')) + '. Ese dinero saldría de tus ahorros.</span></div>' : '';
    var tiles = '<div class="sim-tiles">' +
      tile('Gastos nuevos al mes', esc(money(u.avgExtraExpense)), u.recurringMonthly !== u.avgExtraExpense ? esc(money(u.extraExpense12)) + ' en 12 meses (incluye pagos únicos o no mensuales)' : esc(money(u.extraExpense12)) + ' en 12 meses') +
      tile('Parte del sueldo', esc(pct(u.pctOfIncome)), 'de tu sueldo medio de ' + esc(money(u.avgIncome)) + ' al mes en estos 12 meses') +
      tile('Gastos fijos al mes', esc(money(u.avgFixed)), 'de media, más ' + esc(money(b.variable)) + ' de gastos variables') +
      tile('Ahorro al mes', esc(money(u.savingAfter)), 'ahora ' + esc(money(u.savingBefore)) + (u.rateAfter != null ? ' · ' + esc(pct(u.rateAfter)) + ' de lo que ingresas (ahora ' + esc(pct(u.rateBefore)) + ')' : '')) +
      tile('Ahorro en 12 meses', esc(money(u.total12After)), 'sin el escenario ' + esc(money(u.total12Before)) + ' · ' + esc(signed(u.difference12))) +
      (u.worthAfter != null ? tile('Patrimonio estimado en ' + esc(monthText(u.last)), esc(money(u.worthAfter)), 'sin el escenario ' + esc(money(u.worthBefore)) + ' · hoy ' + esc(money(u.worthNow))) : '') +
      '</div>';
    return '<section class="card chart col-12 wc sim-card" aria-labelledby="sim-res-t"><div class="chart__head"><h3 id="sim-res-t">Resultado</h3><span class="meta">' + esc(cap(monthText(u.first))) + ' – ' + esc(monthText(u.last)) + '</span></div>' +
      (hasItems ? '' : '<p class="meta">Aún no hay conceptos: el resultado es tu situación actual.</p>') + warn + tiles + chart(p) + table(p) +
      '<p class="meta sim-note">Estimación: sueldo de cada mes, gastos fijos en el mes en que tocan y gastos variables según tu media. Los meses reales pueden variar. No incluye intereses.</p></section>';
  }
  function render() {
    model = null;
    var html;
    if (st.missing) html = '<section class="card col-12 sim-card">' + intro() + '<div class="notice notice--warning">' + icon('i-warning') + '<span><span class="notice__title">Falta un paso en Supabase</span>' + esc(DB.messages.tabla) + '</span></div></section>';
    else if (st.listErr) html = '<section class="card col-12 sim-card">' + intro() + '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span>' + esc(st.listErr) + ' <button type="button" class="btn btn--secondary btn--sm" data-sim-retry>Reintentar</button></span></div></section>';
    else {
      var s = current();
      html = '<section class="card col-12 sim-card">' + intro() + scenarioBar() + '</section>' +
        (st.baseErr ? '<div class="notice notice--warning col-12">' + icon('i-warning') + '<span>No se ha podido calcular la media real: ' + esc(st.baseErr) + ' Puedes escribir los importes a mano. <button type="button" class="btn btn--secondary btn--sm" data-sim-retry>Reintentar</button></span></div>' : '') +
        (s ? baseCard(s) + salaryCard(s) + fixedCard() + itemsCard(s) + resultCard(s) : '');
    }
    root.innerHTML = html;
    bindChart();
  }

  /* ---------- Gráfica: punto activo ---------- */
  function show(k) {
    if (!model) return;
    var p = model.p, plot = document.getElementById('sim-plot'), tip = document.getElementById('sim-tip'); if (!plot || !tip) return;
    k = Math.max(0, Math.min(11, k));
    var m = p.months[k], x = X(k) / VW * 100;
    function line(cls, t, v) { return '<span class="chart-legend__item ' + cls + '"><span>' + t + '</span><span class="amount amount--xs">' + esc(money(v)) + '</span></span>'; }
    var inner = '<span class="meta">' + esc(cap(monthText(m.key))) + ' · ahorro acumulado</span>' + line('wc-key-cur', 'Con el escenario', m.acc) + line('wc-key-prev', 'Sin el escenario', m.accBase) +
      '<span class="chart-legend__item wc-key-none"><span>Diferencia</span><span class="amount amount--xs">' + esc(signed(m.acc - m.accBase)) + '</span></span>';
    tip.innerHTML = inner; tip.hidden = false;
    var read = document.getElementById('sim-read'); if (read) read.innerHTML = inner;
    tip.style.left = x + '%'; tip.style.transform = x > 55 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)';
    var g = plot.querySelector('.ov-guide'); g.hidden = false; g.style.left = x + '%';
    [['cur', m.acc], ['prev', m.accBase]].forEach(function (s) { var el = plot.querySelector('.wc-mark--' + s[0]); el.hidden = false; el.style.left = x + '%'; el.style.top = (model.Y(s[1]) / VH * 100) + '%'; });
    plot.dataset.k = k;
  }
  function hide() {
    var plot = document.getElementById('sim-plot'); if (!plot) return;
    Array.prototype.forEach.call(plot.querySelectorAll('.ov-guide, .ov-tip, .wc-mark'), function (e) { e.hidden = true; });
    var read = document.getElementById('sim-read'); if (read) read.innerHTML = '<span class="meta">Toca la gráfica para ver el valor de cada mes.</span>';
    delete plot.dataset.k;
  }
  function bindChart() {
    var plot = document.getElementById('sim-plot'); if (!plot) return;
    function at(e) { var b = plot.getBoundingClientRect(); show(Math.round((e.clientX - b.left) / (b.width || 1) * 11)); }
    plot.addEventListener('pointermove', at); plot.addEventListener('pointerdown', at);
    plot.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') hide(); });
    plot.addEventListener('blur', hide);
    plot.addEventListener('keydown', function (e) {
      var k = plot.dataset.k == null ? -1 : +plot.dataset.k;
      if (e.key === 'ArrowRight') { e.preventDefault(); show(k + 1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); show(k < 0 ? 11 : k - 1); }
      else if (e.key === 'Home') { e.preventDefault(); show(0); } else if (e.key === 'End') { e.preventDefault(); show(11); } else if (e.key === 'Escape') hide();
    });
  }

  /* ---------- Acciones ---------- */
  function amountOf(id) { var el = document.getElementById(id), t = el ? el.value.trim() : ''; if (!t) return { empty: true }; var a = A.parseAmount(t); return a.error || !(a.value >= 0) ? { error: true } : { value: a.value }; }
  function setErr(fieldId, inputId, msg) {
    var host = document.getElementById(fieldId), el = document.getElementById(inputId); if (!host || !el) return;
    var old = host.querySelector('.field__error'); if (old) old.remove();
    if (!msg) { el.removeAttribute('aria-invalid'); return; }
    el.setAttribute('aria-invalid', 'true');
    var s = document.createElement('span'); s.className = 'field__error'; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg); host.appendChild(s);
  }
  var kindSel = 'gasto';
  root.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var s = current();
    if (b.hasAttribute('data-sim-retry')) { load(); return; }
    if (b.dataset.simKind) { kindSel = b.dataset.simKind; Array.prototype.forEach.call(root.querySelectorAll('[data-sim-kind]'), function (x) { x.setAttribute('aria-pressed', String(x === b)); }); return; }
    if (b.id === 'sim-del' && s) {
      if (!st.armedDel) { st.armedDel = true; render(); setTimeout(function () { if (st.armedDel) { st.armedDel = false; render(); } }, 5000); return; }
      st.armedDel = false;
      DB.remove(s.id).then(function (r) {
        if (!r.ok) { UI.toast.error(r.message); render(); return; }
        st.list = st.list.filter(function (x) { return x.id !== s.id; }); st.cur = st.list.length ? st.list[0].id : null; st.editing = null;
        UI.toast('success', 'Escenario borrado.'); render();
      });
      return;
    }
    if (b.id === 'sim-rename' && s) {
      var bar = root.querySelector('.sim-bar__acts');
      bar.innerHTML = '<form class="sim-inline" id="sim-rename-f"><label class="visually-hidden" for="sim-rename-in">Nuevo nombre</label><input class="input" id="sim-rename-in" maxlength="60" value="' + esc(s.name) + '"><button type="submit" class="btn btn--secondary btn--sm">Guardar</button><button type="button" class="btn btn--ghost btn--sm" id="sim-rename-x">Cancelar</button></form>';
      document.getElementById('sim-rename-in').focus(); return;
    }
    if (b.id === 'sim-rename-x') { render(); return; }
    if (b.id === 'sim-auto') { save({ baseIncome: null, baseExpense: null }, 'Se usa otra vez la media real.'); return; }
    if (b.dataset.simEdit != null) { st.editing = +b.dataset.simEdit; kindSel = s.items[st.editing].kind; render(); var f = document.getElementById('sim-name'); if (f) f.focus(); return; }
    if (b.id === 'sim-cancel') { st.editing = null; kindSel = 'gasto'; render(); return; }
    if (b.id === 'sim-m-reset' && s) { save({ incomeMonths: {} }, 'Todos los meses vuelven al sueldo base.'); return; }
    if (b.dataset.fxEdit) { st.fEditing = b.dataset.fxEdit; render(); var fn = document.getElementById('fx-name'); if (fn) fn.focus(); return; }
    if (b.id === 'fx-cancel') { st.fEditing = null; render(); return; }
    if (b.dataset.fxRm) {
      DB.removeFixed(b.dataset.fxRm).then(function (r) {
        if (!r.ok) { UI.toast.error(r.message); return; }
        st.fixed = st.fixed.filter(function (f) { return f.id !== b.dataset.fxRm; }); st.fEditing = null; render();
      });
      return;
    }
    if (b.dataset.simRm != null && s) { var i = +b.dataset.simRm, items = s.items.slice(); items.splice(i, 1); st.editing = null; save({ items: items }); return; }
  });
  root.addEventListener('change', function (e) {
    var t = e.target, s = current();
    if (t.id === 'sim-pick') { st.cur = t.value; st.editing = null; st.armedDel = false; render(); return; }
    if (t.id === 'fx-freq') { var pay = document.getElementById('fx-f-pay'); if (pay) pay.hidden = t.value === 'mensual'; return; }
    if (t.dataset && t.dataset.simMonth && s) {
      var am = amountOf(t.id);
      if (am.error) { UI.toast.error('Escribe un importe válido, por ejemplo 2.150 o 2.150,50.'); return; }
      var months = Object.assign({}, s.incomeMonths || {});
      if (am.empty) delete months[t.dataset.simMonth]; else months[t.dataset.simMonth] = am.value;
      save({ incomeMonths: months });
      return;
    }
    if (t.id === 'sim-freq') { var to = document.getElementById('sim-f-to'), lab = root.querySelector('label[for="sim-from"]'); if (to) to.hidden = t.value === 'unico'; if (lab) lab.textContent = t.value === 'unico' ? 'Mes' : 'Desde'; return; }
    if ((t.id === 'sim-inc' || t.id === 'sim-exp') && s) {
      var a = amountOf(t.id);
      if (a.error) { UI.toast.error('Escribe un importe válido, por ejemplo 1.850 o 1.850,50.'); return; }
      var ch = {}; ch[t.id === 'sim-inc' ? 'baseIncome' : 'baseExpense'] = a.empty ? null : a.value;
      save(ch);
    }
  });
  root.addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, s = current();
    if (f.id === 'sim-new') {
      var name = document.getElementById('sim-new-name').value.trim();
      if (!name) { document.getElementById('sim-new-name').focus(); UI.toast.error('Escribe un nombre para el escenario.'); return; }
      DB.create(name).then(function (r) {
        if (!r.ok) { UI.toast.error(r.message); return; }
        st.list.push(r.item); st.cur = r.item.id; st.editing = null; render();
        var n = document.getElementById('sim-name'); if (n) n.focus();
      });
      return;
    }
    if (f.id === 'fx-form') {
      var fa = amountOf('fx-amount'), freq = document.getElementById('fx-freq').value;
      var fv = Sim.validateFixed({ name: document.getElementById('fx-name').value, amount: fa.value != null ? fa.value : fa.empty ? 0 : NaN, freq: freq,
        payMonth: freq === 'mensual' ? null : +document.getElementById('fx-pay').value, end: document.getElementById('fx-end').value || null });
      setErr('fx-f-name', 'fx-name', fv.ok ? '' : fv.errors.name);
      setErr('fx-f-amount', 'fx-amount', fv.ok ? '' : fv.errors.amount);
      if (!fv.ok) return;
      var editingId = st.fEditing;
      (editingId ? DB.updateFixed(editingId, fv.value) : DB.createFixed(fv.value)).then(function (r) {
        if (!r.ok) { UI.toast.error(r.message); return; }
        if (editingId) st.fixed = st.fixed.map(function (x) { return x.id === editingId ? r.item : x; }); else st.fixed.push(r.item);
        st.fEditing = null; render();
        if (editingId) UI.toast('success', 'Gasto fijo actualizado.');
      });
      return;
    }
    if (f.id === 'sim-rename-f' && s) { save({ name: document.getElementById('sim-rename-in').value }, 'Escenario renombrado.'); return; }
    if (f.id === 'sim-form' && s) {
      var amt = amountOf('sim-amount');
      var v = Sim.validateItem({ name: document.getElementById('sim-name').value, amount: amt.value != null ? amt.value : amt.empty ? 0 : NaN, kind: kindSel,
        freq: document.getElementById('sim-freq').value, from: document.getElementById('sim-from').value, to: document.getElementById('sim-freq').value === 'unico' ? null : document.getElementById('sim-to').value || null });
      setErr('sim-f-name', 'sim-name', v.ok ? '' : v.errors.name);
      setErr('sim-f-amount', 'sim-amount', v.ok ? '' : v.errors.amount);
      if (!v.ok) { if (v.errors.to) UI.toast.error(v.errors.to); return; }
      var items = s.items.slice(), was = st.editing;
      if (was != null) items[was] = v.value; else items.push(v.value);
      st.editing = null; kindSel = 'gasto';
      save({ items: items }, was != null ? 'Concepto actualizado.' : null);
    }
  });

  function dirty() { st.loaded = st.loaded && true; if (window.App && App.section() === SEC) load(); else st.stale = true; }
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC && (!st.loaded || st.stale)) { st.stale = false; load(); } });
  ['movementschange', 'accountschange', 'recurrenceschange'].forEach(function (ev) { document.addEventListener(ev, dirty); });
  if (window.App && App.section && App.section() === SEC) load();
})();
