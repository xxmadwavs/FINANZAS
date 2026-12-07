/* Objetivos de ahorro (F7.2): pestaña «Objetivos» de la sección «Ahorros» (la otra pestaña es el resumen de F7.1). Interfaz; reglas y datos en window.Goals.
   · Formulario «Nuevo objetivo»: nombre, descripción, cantidad objetivo, cantidad acumulada inicial (0 por defecto), fecha de inicio,
     fecha deseada de finalización, cuentas relacionadas (una o varias, solo las del usuario y activas) y estado (fijo en «Activo» al crear).
   · Listado de objetivos guardados en Supabase. Un objetivo es dinero reservado dentro de tus cuentas: no se muestra como cuenta ni toca saldos.
   · F7.4 · Seguimiento: cada objetivo muestra conseguido (inicial + aportaciones − retiradas, NUNCA el saldo de las cuentas), restante, porcentaje,
     barra, fechas y fecha estimada por el ritmo real de aportaciones. Grupos: Activos, Alcanzados, Pausados y Finalizados.
     Detalle de cada objetivo con su historial, y formularios para aportar, retirar y cambiar el estado. Nada de esto toca movimientos ni saldos.
   · F7.5 · Cada operación lleva cuenta (una del objetivo). Se pueden editar y eliminar. «Dinero reservado por cuenta»: saldo real, reservado y
     libre (lo reservado es parte del saldo, no dinero extra). «Historial de operaciones» de todos los objetivos.
   · Reutiliza .modal, .field, .check, .card, .progress, .badge, .segmented y .empty. */
(function () {
  'use strict';
  var root = document.getElementById('objetivos-root'), tabsHost = document.getElementById('ahorros-tabs'), summary = document.getElementById('ahorros-root');
  var G = window.Goals, A = window.Accounts, UI = window.UI;
  if (!root || !tabsHost || !summary || !G || !A || !UI) return;

  var SEC = 'ahorros', NBSP = ' ';
  var EXAMPLES = ['Comprar una vivienda', 'Fondo de emergencia', 'Vacaciones', 'Compras importantes'];
  var STATUS_BADGE = { activo: 'badge--positive', pausado: 'badge--warning', completado: 'badge--accent', cancelado: 'badge--secondary' };
  var st = { goals: [], contributions: [], contributionsMissing: false, accounts: [], loaded: false, seq: 0, busy: false, requestId: null, detail: null, opsShown: 20, editing: null }, dlg = null, ddlg = null, cdlg = null, xdlg = null;
  var GROUPS = [['activo', 'Activos'], ['alcanzado', 'Alcanzados'], ['pausado', 'Pausados'], ['finalizado', 'Finalizados']];
  var GROUP_BADGE = { activo: ['badge--positive', 'Activo'], alcanzado: ['badge--accent', 'Alcanzado'], pausado: ['badge--warning', 'Pausado'] };

  /* ---------- Formato ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n) { var p = Math.abs(n).toFixed(2).split('.'); return (n < 0 && Math.abs(n) >= 0.005 ? '−' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function money(n, size) { var t = fmt(n), i = t.lastIndexOf(','); return '<span class="amount amount--' + size + '">' + esc(t.slice(0, i)) + '<span class="amount__decimals">' + esc(t.slice(i)) + '</span></span>'; }
  function dateText(iso) { var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  // uuid v4: se guarda en Supabase (client_ref) para que reenviar el mismo formulario no duplique la operación
  function newRequestId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function setError(el, msg) {
    var host = el.closest('.field') || el, id = (el.id || 'goal-acc') + '-e', old = $(id);
    if (old) old.remove();
    if (!msg) { el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); return; }
    el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', id);
    var s = document.createElement('span'); s.className = 'field__error'; s.id = id; s.innerHTML = icon('i-error', 'icon--xs') + esc(msg); host.appendChild(s);
  }

  /* ---------- Pestañas de «Ahorros» ---------- */
  function tab() { return App.filters.get(SEC, 'pestana') === 'objetivos' ? 'objetivos' : 'resumen'; }
  function renderTabs() {
    var t = tab();
    tabsHost.innerHTML = '<div class="mv-bar"><div class="segmented" role="group" aria-label="Apartado de Ahorros">' +
      '<button type="button" data-goal-tab="resumen" aria-pressed="' + (t === 'resumen') + '">Resumen</button><button type="button" data-goal-tab="objetivos" aria-pressed="' + (t === 'objetivos') + '">Objetivos</button></div>' +
      (t === 'objetivos' ? '<span class="mv-bar" style="margin-left:auto"><button type="button" class="btn btn--secondary btn--sm" data-goal-contrib="" data-kind="aportacion">' + icon('i-contribution') + '<span class="btn__label">Registrar operación</span></button>' +
        '<button type="button" class="btn btn--primary btn--sm" data-goal-new>' + icon('i-plus') + '<span class="btn__label">Nuevo objetivo</span></button></span>' : '') + '</div>';
    summary.hidden = t !== 'resumen'; root.hidden = t !== 'objetivos';
  }

  /* ---------- Listado ---------- */
  function accName(id) { var a = st.accounts.filter(function (x) { return x.id === id; })[0]; return a ? a.name + (a.isArchived ? ' (archivada)' : '') : 'Cuenta no disponible'; }
  // Redondeo normal a un decimal; sin alcanzar el objetivo nunca se muestra 100 % (99,96 % → 99,9 %)
  function pctText(n, reached) { var r = Math.round(n * 10) / 10; if (!reached && r >= 100) r = 99.9; return r.toLocaleString('es-ES', { maximumFractionDigits: 1 }) + NBSP + '%'; }
  function prOf(g) { return G.progress(g, st.contributions, A.today()); }
  function badgeOf(g, pr) {
    if (pr.group === 'finalizado') return '<span class="badge badge--secondary">' + esc(G.STATUS[g.status]) + '</span>';
    var b = GROUP_BADGE[pr.group]; return '<span class="badge ' + b[0] + '">' + b[1] + '</span>';
  }
  function estimateText(g, pr) {
    var e = pr.estimate;
    if (e.date) return esc(dateText(e.date)) + (e.onTime === true ? ' <span class="badge badge--positive">A tiempo</span>' : e.onTime === false ? ' <span class="badge badge--warning">Después de la fecha deseada</span>' : '');
    if (e.none === 'alcanzado') return 'Objetivo alcanzado';
    if (e.none === 'finalizado') return 'Objetivo finalizado';
    if (e.none === 'pausado') return 'Sin estimación (pausado)';
    return 'Sin estimación disponible';
  }
  function estimateWhy(pr) {
    var e = pr.estimate;
    if (e.date) return 'Ritmo real: ' + fmt(e.perMonth) + ' al mes (neto aportado desde el ' + dateText(e.fromDate) + ', ' + e.days + ' días). Faltan unos ' + e.daysLeft + ' días.';
    if (e.none === 'pocas') return 'Hacen falta al menos ' + G.MIN_CONTRIBUTIONS + ' aportaciones para estimar' + (e.needed ? ' (falta' + (e.needed === 1 ? ' 1' : 'n ' + e.needed) + ').' : '.');
    if (e.none === 'reciente') return 'Hacen falta al menos ' + G.MIN_DAYS + ' días desde la primera aportación (llevas ' + e.days + ').';
    if (e.none === 'ritmo') return 'Las retiradas igualan o superan a las aportaciones: con este ritmo no se alcanza.';
    return '';
  }
  function cardHtml(g) {
    var pr = prOf(g);
    function row(l, v) { return '<div class="item-card__foot"><span class="text-secondary">' + l + '</span><span>' + v + '</span></div>'; }
    var bar = '<div class="progress' + (pr.reached ? ' progress--positive' : '') + '" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pr.bar.toFixed(0) + '" aria-label="Progreso de ' + esc(g.name) + '"><div class="progress__bar" style="width:' + pr.bar.toFixed(1) + '%"></div></div>';
    var status = pr.reached ? '<span class="meta gl-reached">' + icon('i-check', 'icon--xs') + (pr.excess > 0 ? 'Objetivo superado en ' + esc(fmt(pr.excess)) : 'Objetivo alcanzado') + '</span>'
      : '<span class="meta">Faltan <b class="num">' + esc(fmt(pr.remaining)) + '</b></span>';
    return '<article class="card item-card gl-card gl-' + pr.group + '" aria-label="Objetivo ' + esc(g.name) + '"><div class="item-card__head"><span class="icon-box">' + icon(pr.reached ? 'i-check' : 'i-goals') + '</span>' +
      '<div class="item-card__title"><span class="item-card__name">' + esc(g.name) + '</span>' + (g.description ? '<span class="meta">' + esc(g.description) + '</span>' : '') + '</div>' + badgeOf(g, pr) + '</div>' +
      '<div class="item-card__foot" style="align-items:flex-end"><div class="stat"><span class="label">Conseguido</span>' + money(pr.achieved, 'lg') + '</div>' +
      '<div class="stat" style="text-align:right"><span class="label">Objetivo</span>' + money(pr.target, 'md') + '</div></div>' +
      '<div class="item-card" style="gap:var(--sp-2)">' + bar + '<div class="item-card__foot"><span class="amount amount--sm' + (pr.reached ? ' amount--positive' : '') + '">' + esc(pctText(pr.percent, pr.reached)) + '</span>' + status + '</div></div>' +
      row('Inicio', esc(dateText(g.startDate))) + row('Fecha deseada', g.targetDate ? esc(dateText(g.targetDate)) : 'Sin fecha') + row('Fecha estimada', estimateText(g, pr)) +
      '<div class="form-actions" style="justify-content:flex-start;margin-top:auto"><button type="button" class="btn btn--secondary btn--sm" data-goal-detail="' + esc(g.id) + '" aria-label="Ver detalles de ' + esc(g.name) + '">' + icon('i-info') + '<span class="btn__label">Ver detalles</span></button>' +
      (pr.group !== 'finalizado' ? '<button type="button" class="btn btn--ghost btn--sm" data-goal-contrib="' + esc(g.id) + '" data-kind="aportacion">' + icon('i-contribution') + '<span class="btn__label">Aportar</span></button>' : '') + '</div></article>';
  }
  function examplesHtml() {
    return '<div class="mv-tags" role="group" aria-label="Ejemplos de objetivo">' + EXAMPLES.map(function (e) { return '<button type="button" class="chip" data-goal-example="' + esc(e) + '">' + esc(e) + '</button>'; }).join('') + '</div>';
  }
  function render() {
    var note = '<p class="meta" style="margin:0">Un objetivo reserva una parte del dinero de tus cuentas para una meta. Lo conseguido son la cantidad inicial más tus aportaciones menos tus retiradas: no se toma del saldo de las cuentas, ni crea movimientos ni cambia saldos.</p>';
    if (!st.goals.length) {
      root.innerHTML = '<div class="fi-hist">' + note + '<div class="card"><div class="empty empty--compact">' + icon('i-goals', 'icon--xl') + '<h3>Todavía no tienes objetivos</h3>' +
        '<p>Crea uno para reservar dinero con un fin. Puedes empezar con un ejemplo:</p>' + examplesHtml() +
        '<div class="form-actions"><button type="button" class="btn btn--primary btn--sm" data-goal-new>' + icon('i-plus') + '<span class="btn__label">Nuevo objetivo</span></button></div></div></div></div>';
      return;
    }
    var by = {}, open = 0, sumT = 0, sumA = 0;
    st.goals.forEach(function (g) { var pr = prOf(g); (by[pr.group] = by[pr.group] || []).push(g); if (pr.group === 'activo' || pr.group === 'alcanzado') { open++; sumT += Math.round(pr.target * 100); sumA += Math.round(Math.min(pr.achieved, pr.target) * 100); } });
    var miss = st.contributionsMissing ? '<p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>' + esc(G.MSG.migracion4) + ' Hasta entonces, lo conseguido es solo la cantidad inicial.</span></p>' : '';
    var groups = GROUPS.map(function (gr) {
      var list = by[gr[0]] || [];
      if (!list.length) return '';
      return '<section class="fi-hist" aria-labelledby="gl-h-' + gr[0] + '"><div class="chart__head"><h3 id="gl-h-' + gr[0] + '">' + gr[1] + '</h3><span class="meta">' + list.length + '</span></div>' +
        '<div class="grid ' + (list.length > 2 ? 'grid--3' : 'grid--2') + '">' + list.slice().reverse().map(cardHtml).join('') + '</div></section>';
    }).join('');
    root.innerHTML = '<div class="fi-hist">' + note + miss +
      '<div class="grid grid--3"><section class="card item-card"><div class="stat"><span class="label">Objetivos en marcha</span><span class="amount amount--lg">' + open + '</span><span class="meta">Activos y alcanzados, de ' + st.goals.length + ' en total</span></div></section>' +
      '<section class="card item-card"><div class="stat"><span class="label">Conseguido</span>' + money(sumA / 100, 'lg') + '<span class="meta">Sin contar lo que supera cada objetivo</span></div></section>' +
      '<section class="card item-card"><div class="stat"><span class="label">Objetivo total</span>' + money(sumT / 100, 'lg') + '<span class="meta">' + (sumT ? pctText(sumA / sumT * 100, sumA >= sumT) + ' completado' : '—') + '</span></div></section></div>' +
      groups + allocationHtml() + opsHtml() + '</div>';
  }

  /* ---------- Detalle ---------- */
  function goalById(id) { return st.goals.filter(function (g) { return g.id === id; })[0] || null; }
  function detailHtml(g) {
    var pr = prOf(g);
    function row(l, v) { return '<div class="item-card__foot"><span class="text-secondary">' + l + '</span><span>' + v + '</span></div>'; }
    var hist = pr.history.length ? '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Aportaciones y retiradas</caption><thead><tr><th scope="col">Fecha</th><th scope="col">Tipo</th><th scope="col" class="hide-sm">Cuenta</th><th scope="col" class="num">Importe</th><th scope="col" class="num">Conseguido</th><th scope="col"><span class="visually-hidden">Acciones</span></th></tr></thead><tbody>' +
      pr.history.slice().reverse().map(function (c) {
        var out = c.kind === 'retirada';
        return '<tr><td>' + esc(dateText(c.date)) + (c.note ? '<span class="meta" style="display:block">' + esc(c.note) + '</span>' : '') + '</td><td>' + esc(G.KIND[c.kind]) + '</td><td class="hide-sm">' + esc(c.accountId ? accName(c.accountId) : 'Sin cuenta') + '</td><td class="num amount amount--sm ' + (out ? 'amount--negative">−' : 'amount--positive">+') + esc(fmt(c.amount)) + '</td><td class="num">' + esc(fmt(c.accumulated)) + '</td><td class="num">' + opActions(c, g) + '</td></tr>';
      }).join('') + '<tr><td>' + esc(dateText(g.startDate)) + '</td><td>Cantidad inicial</td><td class="hide-sm">—</td><td class="num">' + esc(fmt(g.initial)) + '</td><td class="num">' + esc(fmt(g.initial)) + '</td><td></td></tr></tbody></table></div>'
      : '<p class="meta">Sin aportaciones ni retiradas todavía. Lo conseguido es la cantidad inicial (' + esc(fmt(g.initial)) + ').</p>';
    var finished = pr.group === 'finalizado';
    return '<div class="modal__body">' +
      '<div class="item-card__head"><div class="item-card__title"><span class="item-card__name">' + esc(g.name) + '</span>' + (g.description ? '<span class="meta">' + esc(g.description) + '</span>' : '') + '</div>' + badgeOf(g, pr) + '</div>' +
      '<div class="progress' + (pr.reached ? ' progress--positive' : '') + '" aria-hidden="true"><div class="progress__bar" style="width:' + pr.bar.toFixed(1) + '%"></div></div>' +
      '<div class="grid grid--2" style="gap:var(--sp-3)"><div class="stat"><span class="label">Conseguido</span>' + money(pr.achieved, 'lg') + '<span class="meta">' + esc(pctText(pr.percent, pr.reached)) + ' del objetivo</span></div>' +
      '<div class="stat"><span class="label">' + (pr.reached ? (pr.excess > 0 ? 'Superado en' : 'Restante') : 'Restante') + '</span>' + money(pr.reached ? pr.excess : pr.remaining, 'lg') + '<span class="meta">Objetivo ' + esc(fmt(pr.target)) + '</span></div></div>' +
      row('Cantidad inicial', esc(fmt(g.initial))) + row('Aportado − retirado', esc((pr.contributed < 0 ? '−' : '+') + fmt(Math.abs(pr.contributed)))) +
      row('Fecha de inicio', esc(dateText(g.startDate))) + row('Fecha deseada', g.targetDate ? esc(dateText(g.targetDate)) : 'Sin fecha') +
      row('Fecha estimada', estimateText(g, pr)) + (estimateWhy(pr) ? '<span class="meta">' + esc(estimateWhy(pr)) + '</span>' : '') +
      row('Cuentas relacionadas', esc(g.accountIds.map(accName).join(', ') || '—')) +
      '<div class="field"><label class="label" for="goal-d-status">Estado</label><div class="mv-bar"><select class="select" id="goal-d-status" style="max-width:220px">' +
        Object.keys(G.STATUS).map(function (k) { return '<option value="' + k + '"' + (k === g.status ? ' selected' : '') + '>' + G.STATUS[k] + '</option>'; }).join('') + '</select>' +
        '<button type="button" class="btn btn--secondary btn--sm" data-goal-status="' + esc(g.id) + '">Cambiar estado</button></div>' +
        '<span class="field__hint">«Completado» y «Cancelado» finalizan el objetivo: ya no admite aportaciones ni retiradas.</span></div>' +
      '<div class="chart__head"><h4 class="sv-h4">Historial</h4>' + (!finished ? '<span class="mv-bar"><button type="button" class="btn btn--secondary btn--sm" data-goal-contrib="' + esc(g.id) + '" data-kind="aportacion">' + icon('i-contribution') + '<span class="btn__label">Aportar</span></button>' +
        '<button type="button" class="btn btn--ghost btn--sm" data-goal-contrib="' + esc(g.id) + '" data-kind="retirada"' + (pr.achieved > 0 ? '' : ' disabled') + '>' + icon('i-withdrawal') + '<span class="btn__label">Retirar</span></button></span>' : '') + '</div>' + hist +
      '<p class="meta">Las aportaciones y retiradas solo cambian lo asignado a este objetivo: no mueven dinero entre cuentas ni cambian saldos.</p></div>';
  }
  function openDetail(id) {
    var g = goalById(id); if (!g) return;
    st.detail = id;
    if (!ddlg) {
      ddlg = document.createElement('dialog'); ddlg.className = 'modal'; ddlg.id = 'goal-detail'; ddlg.setAttribute('aria-labelledby', 'goal-detail-t');
      document.body.appendChild(ddlg);
      ddlg.addEventListener('click', function (e) { if (e.target === ddlg || e.target.closest('[data-close]')) { ddlg.close(); return; } onClick(e); });
      ddlg.addEventListener('close', function () { st.detail = null; });
    }
    ddlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="goal-detail-t">Detalles del objetivo</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' + detailHtml(g);
    if (!ddlg.open) ddlg.showModal();
  }
  function changeStatus(id) {
    var g = goalById(id), sel = $('goal-d-status'); if (!g || !sel || sel.value === g.status || st.busy) return;
    st.busy = true;
    G.setStatus(id, sel.value).then(function (r) {
      st.busy = false;
      if (!r.ok) { UI.toast.error(r.message); return; }
      UI.toast('success', 'Estado de «' + g.name + '»: ' + G.STATUS[sel.value] + '.');
      document.dispatchEvent(new CustomEvent('goalschange'));
    });
  }

  /* ---------- Aportar / retirar / editar (F7.5) ---------- */
  function ctx() { return { accounts: st.accounts, goals: st.goals, contributions: st.contributions }; }
  function openGoals() { return st.goals.filter(function (g) { return g.status === 'activo' || g.status === 'pausado'; }); }
  function contribById(id) { return st.contributions.filter(function (c) { return c.id === id; })[0] || null; }
  function buildContribution() {
    cdlg = document.createElement('dialog'); cdlg.className = 'modal'; cdlg.id = 'goal-contrib'; cdlg.setAttribute('aria-labelledby', 'goal-c-t');
    cdlg.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="goal-c-t"></h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><p class="field__hint">Asignar dinero a un objetivo no lo mueve: sigue en el saldo de la cuenta, el patrimonio no cambia y no se crea ningún ingreso, gasto ni transferencia.</p>' +
      '<div class="field field--required"><label class="label" for="goal-c-goal">Objetivo</label><select class="select" id="goal-c-goal"></select></div>' +
      '<div class="field" id="goal-c-kind-f"><span class="label">Tipo de operación</span><div class="segmented" role="group" aria-label="Tipo de operación"><button type="button" data-c-kind="aportacion">Aportación</button><button type="button" data-c-kind="retirada">Retirada</button></div></div>' +
      '<div class="grid grid--2" style="gap:var(--sp-4)"><div class="field field--required"><label class="label" for="goal-c-amount">Importe</label><div class="input-affix input-affix--amount"><input class="input input--amount" id="goal-c-amount" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="input-affix__suffix">€</span></div></div>' +
      '<div class="field field--required"><label class="label" for="goal-c-date">Fecha</label><input class="input" id="goal-c-date" type="date"></div></div>' +
      '<div class="field field--required"><label class="label" for="goal-c-acc">Cuenta relacionada</label><select class="select" id="goal-c-acc"></select><span class="field__hint" id="goal-c-acc-h"></span></div>' +
      '<div class="field"><label class="label" for="goal-c-note">Descripción u observaciones <span class="meta">(opcional)</span></label><input class="input" id="goal-c-note" maxlength="' + G.NOTE_MAX + '" autocomplete="off"></div>' +
      '<p class="field__hint" id="goal-c-hint" role="status" aria-live="polite"></p></div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="goal-c-save">Guardar</button></div></form>';
    document.body.appendChild(cdlg);
    cdlg.addEventListener('click', function (e) {
      if (e.target === cdlg || e.target.closest('[data-close]')) { cdlg.close(); return; }
      var b = e.target.closest('[data-c-kind]'); if (b) { cdlg.dataset.kind = b.dataset.cKind; refreshForm(); }
    });
    cdlg.addEventListener('input', function (e) { if (e.target.getAttribute('aria-invalid')) setError(e.target, ''); });
    cdlg.addEventListener('change', function (e) {
      if (e.target.id === 'goal-c-goal') { cdlg.dataset.goal = e.target.value; fillAccounts(null); }
      refreshForm();
    });
    cdlg.querySelector('form').addEventListener('submit', submitContribution);
  }
  // Cuentas del objetivo, con lo que queda libre (saldo − reservado en objetivos abiertos), sin contar la operación que se edita
  function fillAccounts(selected) {
    var g = goalById(cdlg.dataset.goal), res = G.reservedByAccount(st.goals, st.contributions, st.editing ? st.editing.id : null);
    var list = st.accounts.filter(function (a) { return g && g.accountIds.indexOf(a.id) >= 0; });
    $('goal-c-acc').innerHTML = (list.length > 1 || !list.length ? '<option value="">Elige una cuenta</option>' : '') + list.map(function (a) {
      return '<option value="' + esc(a.id) + '">' + esc(a.name) + ' · libre ' + esc(fmt(Math.round((a.balance - (res[a.id] || 0)) * 100) / 100)) + '</option>';
    }).join('');
    $('goal-c-acc').value = selected && list.some(function (a) { return a.id === selected; }) ? selected : list.length === 1 ? list[0].id : '';
  }
  function refreshForm() {
    var g = goalById(cdlg.dataset.goal), k = cdlg.dataset.kind, ed = st.editing;
    Array.prototype.forEach.call(cdlg.querySelectorAll('[data-c-kind]'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.cKind === k)); });
    $('goal-c-t').textContent = ed ? 'Editar operación' : k === 'retirada' ? 'Registrar retirada' : 'Registrar aportación';
    if (!g) { $('goal-c-hint').textContent = ''; return; }
    $('goal-c-date').min = g.startDate;
    var pr = prOf(g), achieved = Math.round((pr.achieved - (ed ? (ed.kind === 'retirada' ? -ed.amount : ed.amount) : 0)) * 100) / 100;
    var acc = st.accounts.filter(function (a) { return a.id === $('goal-c-acc').value; })[0], res = G.reservedByAccount(st.goals, st.contributions, ed ? ed.id : null);
    $('goal-c-acc-h').textContent = acc ? acc.name + ': saldo ' + fmt(acc.balance) + ' · reservado en objetivos ' + fmt(res[acc.id] || 0) + ' · libre ' + fmt(Math.round((acc.balance - (res[acc.id] || 0)) * 100) / 100) + '. El saldo no cambia.' : 'Solo las cuentas relacionadas con el objetivo.';
    $('goal-c-hint').textContent = k === 'retirada' ? 'Puedes retirar como mucho lo acumulado en «' + g.name + '»: ' + fmt(achieved) + '.' : '«' + g.name + '» lleva ' + fmt(achieved) + ' de ' + fmt(pr.target) + '.';
  }
  /* opts: { goalId, kind } para registrar; { editId } para editar */
  function openContribution(goalId, kind, editId) {
    if (st.busy) return;
    var ed = editId ? contribById(editId) : null;
    if (editId && !ed) return;
    var goals = ed ? [goalById(ed.goalId)] : openGoals();
    if (!goals.length || !goals[0]) { UI.toast.warning('No hay objetivos activos o pausados. Crea uno o reactiva uno en sus detalles.'); return; }
    if (!cdlg) buildContribution();
    st.editing = ed;
    $('goal-c-goal').innerHTML = goals.map(function (g) { return '<option value="' + esc(g.id) + '">' + esc(g.name) + (g.status === 'pausado' ? ' (pausado)' : '') + '</option>'; }).join('');
    var gid = ed ? ed.goalId : goalId && goalById(goalId) ? goalId : goals[0].id;
    $('goal-c-goal').value = gid; $('goal-c-goal').disabled = !!ed || !!goalId; cdlg.dataset.goal = gid;
    cdlg.dataset.kind = ed ? ed.kind : kind === 'retirada' ? 'retirada' : 'aportacion';
    fillAccounts(ed ? ed.accountId : null);
    $('goal-c-amount').value = ed ? A.toInput(ed.amount) : ''; $('goal-c-date').value = ed ? ed.date : A.today(); $('goal-c-date').max = A.today(); $('goal-c-note').value = ed ? ed.note : '';
    ['goal-c-amount', 'goal-c-date', 'goal-c-note', 'goal-c-acc', 'goal-c-kind-f'].forEach(function (k) { setError($(k), ''); });
    $('goal-c-save').textContent = ed ? 'Guardar cambios' : 'Guardar';
    st.requestId = ed ? null : newRequestId();
    refreshForm();
    if (!cdlg.open) cdlg.showModal();
    $('goal-c-amount').focus();
  }
  function submitContribution(e) {
    e.preventDefault();
    if (st.busy) return;
    var g = goalById(cdlg.dataset.goal), pr = prOf(g), ed = st.editing;
    var v = G.validateContribution({ kind: cdlg.dataset.kind, amount: $('goal-c-amount').value, accountId: $('goal-c-acc').value, date: $('goal-c-date').value, note: $('goal-c-note').value,
      requestId: st.requestId, editingId: ed ? ed.id : null }, g, pr, null, ctx());
    var map = { amount: 'goal-c-amount', accountId: 'goal-c-acc', date: 'goal-c-date', note: 'goal-c-note', kind: 'goal-c-kind-f' }, first = null;
    Object.keys(map).forEach(function (k) { setError($(map[k]), v.errors[k] || ''); if (v.errors[k] && !first) first = $(map[k]); });
    if (!v.ok) { if (first && first.focus) first.focus(); return; }
    var btn = $('goal-c-save'), label = btn.textContent; st.busy = true; btn.disabled = true; btn.textContent = 'Guardando…';
    (ed ? G.updateContribution(ed.id, v.values) : G.addContribution(g.id, v.values)).then(function (r) {
      st.busy = false; btn.disabled = false; btn.textContent = label;
      if (!r.ok) { UI.toast.error(r.message); return; }
      cdlg.close();
      UI.toast('success', ed ? 'Operación actualizada en «' + g.name + '».' : (v.values.kind === 'retirada' ? 'Retirada de ' : 'Aportación de ') + fmt(v.values.amount) + ' en «' + g.name + '». El saldo de la cuenta no cambia.');
      document.dispatchEvent(new CustomEvent('goalschange'));
    });
  }
  function askDelete(id) {
    var c = contribById(id), g = c && goalById(c.goalId); if (!c || !g || st.busy) return;
    if (!xdlg) {
      xdlg = document.createElement('dialog'); xdlg.className = 'modal'; xdlg.id = 'goal-del'; xdlg.setAttribute('aria-labelledby', 'goal-del-t');
      document.body.appendChild(xdlg);
      xdlg.addEventListener('click', function (e) {
        if (e.target === xdlg || e.target.closest('[data-close]')) { xdlg.close(); return; }
        var b = e.target.closest('[data-del-ok]'); if (!b || st.busy) return;
        st.busy = true; b.disabled = true;
        G.removeContribution(b.dataset.delOk).then(function (r) {
          st.busy = false; b.disabled = false;
          if (!r.ok) { UI.toast.error(r.message); return; }
          xdlg.close(); UI.toast('success', 'Operación eliminada. El acumulado del objetivo se ha actualizado.');
          document.dispatchEvent(new CustomEvent('goalschange'));
        });
      });
    }
    var pr = prOf(g), after = Math.round((pr.achieved - (c.kind === 'retirada' ? -c.amount : c.amount)) * 100) / 100;
    xdlg.innerHTML = '<div class="modal__head"><h3 class="modal__title" id="goal-del-t">Eliminar ' + (c.kind === 'retirada' ? 'retirada' : 'aportación') + '</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      '<div class="modal__body"><p>' + esc(G.KIND[c.kind]) + ' de <b class="num">' + esc(fmt(c.amount)) + '</b> del ' + esc(dateText(c.date)) + ' en «' + esc(g.name) + '».</p>' +
      '<p class="meta">«' + esc(g.name) + '» pasará de ' + esc(fmt(pr.achieved)) + ' a ' + esc(fmt(Math.max(0, after))) + '. El saldo de la cuenta no cambia.</p>' +
      (after < 0 ? '<p class="notice notice--warning" role="status" style="margin:0">' + icon('i-warning') + '<span>No se puede: dejaría el objetivo en negativo.</span></p>' : '') + '</div>' +
      '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="button" class="btn btn--primary" data-del-ok="' + esc(c.id) + '"' + (after < 0 ? ' disabled' : '') + '>Eliminar</button></div>';
    if (!xdlg.open) xdlg.showModal();
  }
  function opActions(c, g) {
    if (!g || g.status === 'completado' || g.status === 'cancelado') return '';
    return '<span class="gl-actions"><button type="button" class="btn btn--icon btn--ghost btn--sm" data-op-edit="' + esc(c.id) + '" aria-label="Editar ' + esc(G.KIND[c.kind].toLowerCase()) + ' del ' + esc(dateText(c.date)) + '">' + icon('i-edit') + '</button>' +
      '<button type="button" class="btn btn--icon btn--ghost btn--sm" data-op-del="' + esc(c.id) + '" aria-label="Eliminar ' + esc(G.KIND[c.kind].toLowerCase()) + ' del ' + esc(dateText(c.date)) + '">' + icon('i-delete') + '</button></span>';
  }

  /* ---------- Dinero reservado por cuenta e historial general (F7.5) ---------- */
  function allocationHtml() {
    var al = G.accountAllocation(st.accounts, st.goals, st.contributions), tb = 0, tr = 0;
    al.forEach(function (a) { tb += Math.round(a.balance * 100); tr += Math.round(a.reserved * 100); });
    return '<section class="card chart" aria-labelledby="gl-al-t"><div class="chart__head"><h3 id="gl-al-t">Dinero reservado por cuenta</h3><span class="meta">Lo reservado es parte del saldo, no dinero extra</span></div>' +
      '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Saldo, reservado y libre por cuenta</caption><thead><tr><th scope="col">Cuenta</th><th scope="col" class="num">Saldo real</th><th scope="col" class="num">Reservado en objetivos</th><th scope="col" class="num">Libre</th></tr></thead><tbody>' +
      al.map(function (a) {
        return '<tr><td>' + esc(a.name) + '</td><td class="num">' + money(a.balance, 'sm') + '</td><td class="num">' + money(a.reserved, 'sm') + '</td><td class="num' + (a.over ? ' amount--negative' : '') + '">' + money(a.free, 'sm') + (a.over ? ' <span class="badge badge--warning">Reservado &gt; saldo</span>' : '') + '</td></tr>';
      }).join('') + '</tbody><tfoot><tr><td>Total (patrimonio)</td><td class="num">' + money(tb / 100, 'sm') + '</td><td class="num">' + money(tr / 100, 'sm') + '</td><td class="num">' + money((tb - tr) / 100, 'sm') + '</td></tr></tfoot></table></div>' +
      '<p class="meta">El patrimonio es la suma de los saldos reales. Reservar dinero en uno o varios objetivos no lo aumenta ni lo reduce: solo indica para qué está apartado. Los objetivos completados o cancelados ya no reservan.' +
      (al.some(function (a) { return a.over; }) ? ' «Reservado &gt; saldo»: la cuenta ha gastado dinero que estaba reservado; retira de algún objetivo para cuadrarlo.' : '') + '</p></section>';
  }
  function opsHtml() {
    var list = st.contributions.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : String(a.createdAt) < String(b.createdAt) ? 1 : -1; });
    var head = '<div class="chart__head"><h3 id="gl-ops-t">Historial de operaciones</h3><span class="meta">' + list.length + (list.length === 1 ? ' operación' : ' operaciones') + '</span></div>';
    if (!list.length) return '<section class="card chart" aria-labelledby="gl-ops-t">' + head + '<p class="meta">Todavía no hay aportaciones ni retiradas.</p></section>';
    var shown = list.slice(0, st.opsShown);
    return '<section class="card chart" aria-labelledby="gl-ops-t">' + head + '<div class="table-wrap"><table class="table ih-table"><caption class="visually-hidden">Aportaciones y retiradas de todos los objetivos</caption><thead><tr><th scope="col">Fecha</th><th scope="col">Objetivo</th><th scope="col">Tipo</th><th scope="col" class="hide-sm">Cuenta</th><th scope="col" class="num">Importe</th><th scope="col"><span class="visually-hidden">Acciones</span></th></tr></thead><tbody>' +
      shown.map(function (c) {
        var g = goalById(c.goalId), out = c.kind === 'retirada';
        return '<tr><td>' + esc(dateText(c.date)) + (c.note ? '<span class="meta" style="display:block">' + esc(c.note) + '</span>' : '') + '</td><td>' + esc(g ? g.name : '—') + '</td><td>' + esc(G.KIND[c.kind]) + '</td><td class="hide-sm">' + esc(c.accountId ? accName(c.accountId) : 'Sin cuenta') + '</td>' +
          '<td class="num amount amount--sm ' + (out ? 'amount--negative">−' : 'amount--positive">+') + esc(fmt(c.amount)) + '</td><td class="num">' + opActions(c, g) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      (list.length > shown.length ? '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-ops-more>Mostrar más</button></div>' : '') +
      '<p class="meta">+ aumenta lo acumulado en el objetivo; − lo reduce. Ninguna operación cambia el saldo de las cuentas.</p></section>';
  }

  /* ---------- Formulario ---------- */
  var GRID = ' class="grid grid--2" style="gap:var(--sp-4)"';
  function build() {
    function moneyField(id, label, hint, req) {
      return '<div class="field' + (req ? ' field--required' : '') + '"><label class="label" for="' + id + '">' + label + '</label><div class="input-affix input-affix--amount"><input class="input input--amount" id="' + id + '" inputmode="decimal" autocomplete="off" placeholder="0,00"><span class="input-affix__suffix">€</span></div>' +
        '<span class="field__hint">' + hint + '</span></div>';
    }
    var body = '<div class="modal__body"><p class="field__hint">Reserva una cantidad de tus cuentas para una meta. No crea ninguna cuenta ni cambia saldos.</p>' +
      '<div class="field field--required"><label class="label" for="goal-name">Nombre del objetivo</label><input class="input" id="goal-name" maxlength="' + G.NAME_MAX + '" autocomplete="off" placeholder="Ej.: Fondo de emergencia"></div>' +
      '<div class="field"><label class="label" for="goal-desc">Descripción <span class="meta">(opcional)</span></label><textarea class="input textarea" id="goal-desc" rows="2" maxlength="' + G.DESC_MAX + '"></textarea></div>' +
      '<div' + GRID + '>' + moneyField('goal-target', 'Cantidad objetivo', 'Mayor que 0.', true) + moneyField('goal-initial', 'Cantidad acumulada inicial', 'Lo que ya tienes reservado. 0 si empiezas de cero.', false) + '</div>' +
      '<div' + GRID + '><div class="field field--required"><label class="label" for="goal-start">Fecha de inicio</label><input class="input" id="goal-start" type="date"></div>' +
      '<div class="field"><label class="label" for="goal-end">Fecha deseada de finalización <span class="meta">(opcional)</span></label><input class="input" id="goal-end" type="date"></div></div>' +
      '<fieldset class="field field--required" id="goal-acc" style="border:0;margin:0;padding:0"><legend class="label">Cuentas relacionadas</legend><div id="goal-acc-list"></div><span class="field__hint">Una o varias. Solo tus cuentas activas.</span></fieldset>' +
      '<div class="field"><label class="label" for="goal-status">Estado</label><select class="select" id="goal-status" disabled>' + Object.keys(G.STATUS).map(function (k) { return '<option value="' + k + '"' + (k === 'activo' ? ' selected' : '') + '>' + G.STATUS[k] + '</option>'; }).join('') + '</select>' +
      '<span class="field__hint">Los objetivos nuevos empiezan siempre activos.</span></div></div>';
    var d = document.createElement('dialog');
    d.className = 'modal'; d.id = 'goal-new'; d.setAttribute('aria-labelledby', 'goal-new-t');
    d.innerHTML = '<form novalidate style="display:contents"><div class="modal__head"><h3 class="modal__title" id="goal-new-t">Nuevo objetivo</h3><button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Cerrar">' + icon('i-close') + '</button></div>' +
      body + '<div class="modal__foot"><button type="button" class="btn btn--secondary" data-close>Cancelar</button><button type="submit" class="btn btn--primary" id="goal-save">Crear objetivo</button></div></form>';
    document.body.appendChild(d);
    d.addEventListener('click', function (e) { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    d.addEventListener('input', function (e) { if (e.target.getAttribute('aria-invalid')) setError(e.target, ''); if (e.target.type === 'checkbox') setError($('goal-acc'), ''); });
    d.querySelector('form').addEventListener('submit', submit);
    return d;
  }
  var FIELD = { name: 'goal-name', description: 'goal-desc', target: 'goal-target', initial: 'goal-initial', startDate: 'goal-start', targetDate: 'goal-end', accountIds: 'goal-acc' };
  function eligible() { return st.accounts.filter(function (a) { return !a.isArchived; }); }
  function open(name) {
    if (st.busy) return;
    A.list().then(function (r) {
      if (!r.ok) { UI.toast.error(r.message); return; }
      st.accounts = r.data;
      var list = eligible();
      if (!list.length) { UI.toast.warning('No tienes cuentas activas. Crea una en Cuentas para relacionarla con el objetivo.'); return; }
      if (!dlg) dlg = build();
      $('goal-acc-list').innerHTML = list.map(function (a) { return '<label class="check"><input type="checkbox" name="goal-acc" value="' + esc(a.id) + '"' + (list.length === 1 ? ' checked' : '') + '><span>' + esc(a.name) + (a.bank && a.bank !== a.name ? ' <span class="meta">· ' + esc(a.bank) + '</span>' : '') + '</span></label>'; }).join('');
      $('goal-name').value = name || ''; $('goal-desc').value = ''; $('goal-target').value = ''; $('goal-initial').value = A.toInput(0);
      $('goal-start').value = A.today(); $('goal-end').value = ''; $('goal-status').value = 'activo';
      Object.keys(FIELD).forEach(function (k) { setError($(FIELD[k]), ''); });
      st.requestId = newRequestId();
      if (!dlg.open) dlg.showModal();
      (name ? $('goal-target') : $('goal-name')).focus();
    });
  }
  function submit(e) {
    e.preventDefault();
    if (st.busy) return;
    var ids = Array.prototype.map.call(dlg.querySelectorAll('input[name="goal-acc"]:checked'), function (x) { return x.value; });
    var v = G.validate({ name: $('goal-name').value, description: $('goal-desc').value, target: $('goal-target').value, initial: $('goal-initial').value,
      startDate: $('goal-start').value, targetDate: $('goal-end').value, accountIds: ids, requestId: st.requestId }, eligible().map(function (a) { return a.id; }));
    var first = null;
    Object.keys(FIELD).forEach(function (k) { var el = $(FIELD[k]); setError(el, v.errors[k] || ''); if (v.errors[k] && !first) first = k === 'accountIds' ? dlg.querySelector('input[name="goal-acc"]') : el; });
    if (!v.ok) { if (first) first.focus(); return; }
    var btn = $('goal-save'); st.busy = true; btn.disabled = true; btn.textContent = 'Guardando…';
    G.create(v.values).then(function (r) {
      st.busy = false; btn.disabled = false; btn.textContent = 'Crear objetivo';
      if (!r.ok) { UI.toast.error(r.message); return; }
      dlg.close();
      UI.toast('success', 'Objetivo «' + v.values.name + '» creado.');
      document.dispatchEvent(new CustomEvent('goalschange'));
    });
  }

  /* ---------- Carga ---------- */
  function load() {
    var my = ++st.seq;
    if (!st.loaded) root.innerHTML = '<div class="card"><div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando objetivos…</div></div>';
    return Promise.all([G.list(), A.list()]).then(function (r) {
      if (my !== st.seq) return;
      if (!r[0].ok || !r[1].ok) {
        var bad = !r[0].ok ? r[0] : r[1];
        root.innerHTML = '<div class="card"><p class="notice notice--' + (bad.missing ? 'warning' : 'error') + '" role="status" style="margin:0">' + icon(bad.missing ? 'i-warning' : 'i-error') + '<span>' + esc(bad.message) + '</span></p>' +
          '<div class="form-actions"><button type="button" class="btn btn--secondary btn--sm" data-goal-retry>Reintentar</button></div></div>';
        return;
      }
      st.goals = r[0].data; st.contributions = r[0].contributions || []; st.contributionsMissing = !!r[0].contributionsMissing; st.accounts = r[1].data; st.loaded = true; render();
      if (st.detail && ddlg && ddlg.open) openDetail(st.detail);   // el detalle abierto se actualiza con los datos nuevos
    });
  }

  /* ---------- Eventos ---------- */
  function onClick(e) {
    var t = e.target.closest('[data-goal-tab],[data-goal-new],[data-goal-example],[data-goal-retry],[data-goal-detail],[data-goal-contrib],[data-goal-status],[data-op-edit],[data-op-del],[data-ops-more]'); if (!t) return;
    if (t.hasAttribute('data-op-edit')) { openContribution(null, null, t.dataset.opEdit); return; }
    if (t.hasAttribute('data-op-del')) { askDelete(t.dataset.opDel); return; }
    if (t.hasAttribute('data-ops-more')) { st.opsShown += 20; render(); return; }
    if (t.hasAttribute('data-goal-detail')) { openDetail(t.dataset.goalDetail); return; }
    if (t.hasAttribute('data-goal-contrib')) { (st.loaded ? Promise.resolve() : load()).then(function () { openContribution(t.dataset.goalContrib || null, t.dataset.kind); }); return; }
    if (t.hasAttribute('data-goal-status')) { changeStatus(t.dataset.goalStatus); return; }
    if (t.hasAttribute('data-goal-tab')) {
      App.filters.set(SEC, 'pestana', t.dataset.goalTab === 'resumen' ? null : t.dataset.goalTab);
      renderTabs(); if (tab() === 'objetivos') load();
      var b = tabsHost.querySelector('[data-goal-tab="' + t.dataset.goalTab + '"]'); if (b) b.focus();
    } else if (t.hasAttribute('data-goal-new')) open();
    else if (t.hasAttribute('data-goal-example')) open(t.dataset.goalExample);
    else load();
  }
  tabsHost.addEventListener('click', onClick);
  root.addEventListener('click', onClick);
  document.addEventListener('goalschange', function () { if (App.section() === SEC) load(); });
  document.addEventListener('accountschange', function () { if (App.section() === SEC && tab() === 'objetivos') load(); });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) { renderTabs(); if (tab() === 'objetivos') load(); } });

  /* Acceso desde otras secciones (Inicio): abre el detalle de un objetivo, cargando los objetivos si aún no se han cargado.
     Si un objetivo cambia con el detalle abierto fuera de Ahorros, se recarga para que el detalle esté al día. */
  window.GoalsUI = { openDetail: function (id) { return (st.loaded ? Promise.resolve() : load()).then(function () { openDetail(id); }); } };
  document.addEventListener('goalschange', function () { if (App.section() !== SEC && st.detail) load(); });

  renderTabs();
  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r.ok && App.section() === SEC && tab() === 'objetivos') load(); });
})();
