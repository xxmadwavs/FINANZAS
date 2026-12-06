/* Ficha individual de cuenta (F4.4): window.Ficha.
   Pinta, dentro de la ficha de la cuenta, su saldo, evolución, ingresos, gastos, transferencias, intereses e historial de movimientos.
   · Datos solo de Supabase: vista account_ledger (un apunte por cuenta y movimiento) y account_balance_history (evolución). Todo filtrado por account_id.
   · Cada pata de una transferencia aparece UNA vez, en su cuenta: no se duplican y nunca cuentan como ingreso ni gasto.
   · Los intereses se separan de los ingresos (kind / origen / categoría «intereses») y los movimientos pendientes no suman en los totales.
   · Comprobación: saldo inicial + totales = saldo calculado de la cuenta (account_balances). Si no cuadra, se avisa.
   · Se repinta con los eventos «movementschange» y «accountschange». Solo usa componentes de F1. */
(function (global) {
  'use strict';
  var NBSP = '\u00a0', PAGE = 1000, MAX_PAGES = 30, SHOW = 25;
  var TYPES = { income: 'Ingreso', expense: 'Gasto', transfer_in: 'Transferencia recibida', transfer_out: 'Transferencia enviada', interest: 'Intereses' };
  var FILTERS = [['all', 'Todos'], ['income', 'Ingresos'], ['expense', 'Gastos'], ['transfer', 'Transferencias'], ['interest', 'Intereses']];

  /* ---------- Lógica pura (se puede probar sin navegador) ---------- */
  function round2(n) { return Math.round(n * 100) / 100; }
  function isPending(r) { return /pend/i.test(String(r.status || '')); }

  // Tipo de un apunte. La dirección de una transferencia sale del signo del importe, no de un texto.
  function classify(r, catName) {
    var k = String(r.kind || '').toLowerCase(), s = String(r.source || '').toLowerCase(), amt = Number(r.signed_amount) || 0;
    if (/inter[eé]s|interest/.test(k) || /inter[eé]s|interest/.test(s) || /inter[eé]s|interest/i.test(catName || '')) return 'interest';
    if (/transf/.test(k) || /transf/.test(s)) return amt < 0 ? 'transfer_out' : 'transfer_in';
    if (/ingres|income/.test(k)) return 'income';
    if (/gast|expense/.test(k)) return 'expense';
    return amt < 0 ? 'expense' : 'income';
  }

  // Quita apuntes repetidos de verdad (mismo origen, tipo, importe y día). Sin source_id no se toca nada.
  function dedupe(rows) {
    var seen = {};
    return rows.filter(function (r) {
      if (!r.source_id) return true;
      var key = [r.account_id, r.source, r.source_id, r.kind, r.signed_amount, r.occurred_on].join('|');
      if (seen[key]) return false;
      seen[key] = true; return true;
    });
  }

  // Totales del conjunto dado (sin pendientes). Importes siempre positivos salvo `net`.
  function totals(items) {
    var t = { income: 0, expense: 0, transfer_in: 0, transfer_out: 0, interest: 0, pending: 0, net: 0 };
    items.forEach(function (x) {
      if (x.pending) { t.pending++; return; }
      var a = Number(x.row.signed_amount) || 0;
      t[x.type] += Math.abs(a); t.net += a;
    });
    Object.keys(t).forEach(function (k) { if (k !== 'pending') t[k] = round2(t[k]); });
    return t;
  }

  function inRange(iso, from, to) { return (!from || iso >= from) && (!to || iso <= to); }
  function matches(x, f) { return f === 'all' || x.type === f || (f === 'transfer' && /^transfer_/.test(x.type)); }

  // Serie de saldos del tramo [from, to]: arranca con el saldo vigente el día `from` para que la línea no empiece en el aire.
  function series(rows, from, to) {
    var pts = rows.map(function (r) { return { d: r.day, v: Number(r.balance) }; }).sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
    if (from) {
      var before = null; pts.forEach(function (p) { if (p.d < from) before = p; });
      pts = pts.filter(function (p) { return p.d >= from; });
      if (before && (!pts.length || pts[0].d > from)) pts.unshift({ d: from, v: before.v });
    }
    if (to) pts = pts.filter(function (p) { return p.d <= to; });
    return pts;
  }

  var pure = { classify: classify, dedupe: dedupe, totals: totals, series: series, inRange: inRange, matches: matches };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (typeof document === 'undefined') return;

  /* ---------- Marcado ---------- */
  var A = global.Accounts, UI = global.UI;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id, cls) { return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function group(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmt(n, sign) { var neg = n < 0 && Math.abs(n) >= 0.005, p = Math.abs(n).toFixed(2).split('.'); return (neg ? '−' : sign && n > 0 ? '+' : '') + group(p[0]) + ',' + p[1] + NBSP + '€'; }
  function amountHtml(n, size, tone, sign) { return '<span class="amount amount--' + size + (tone ? ' amount--' + tone : '') + '">' + fmt(n, sign) + '</span>'; }
  function dateText(iso) { if (!iso) return 'Sin fecha'; var p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function pct(n) { return n == null ? 'Sin indicar' : Number(n).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + NBSP + '%'; }
  function today() { return A && A.today ? A.today() : new Date().toISOString().slice(0, 10); }

  var META = {   // tipo → icono, clase de insignia, color del importe
    income:       { ico: 'i-income',   ic: 'icon--income',  badge: 'badge badge--positive', tone: 'positive' },
    expense:      { ico: 'i-expense',  ic: 'icon--expense', badge: 'badge badge--negative', tone: 'negative' },
    transfer_in:  { ico: 'i-transfer', ic: 'icon--accent',  badge: 'badge badge--accent',   tone: 'neutral' },
    transfer_out: { ico: 'i-transfer', ic: 'icon--accent',  badge: 'badge badge--accent',   tone: 'neutral' },
    interest:     { ico: 'i-interest', ic: 'icon--income',  badge: 'badge badge--warning',  tone: 'positive' }
  };

  /* ---------- Estado por cuenta ---------- */
  var states = {};   // accountId → { from, to, filter, shown, data, status, detail, host, account }
  function stateOf(id) { return states[id] || (states[id] = { from: '', to: '', filter: 'all', shown: SHOW, data: null, status: 'idle', detail: null, host: null, account: null, seq: 0 }); }

  /* ---------- Datos ---------- */
  function fail(err) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || ''), network = false;
    try { network = !!(global.Supa && global.Supa.errorKind && global.Supa.errorKind(err) === 'conexion'); } catch (e) {}
    var missing = code === 'PGRST205' || code === '42P01' || /does not exist|not find/i.test(m);
    return { network: network, missing: missing,
      message: missing ? 'Falta una vista en Supabase (account_ledger o account_balance_history).' : network ? 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.' : 'No se han podido cargar los movimientos de la cuenta.' };
  }
  function pages(build) {
    var rows = [];
    function go(n) { return build().range(n * PAGE, n * PAGE + PAGE - 1).then(function (r) { if (r.error) throw r.error; rows = rows.concat(r.data || []); if ((r.data || []).length === PAGE && n + 1 < MAX_PAGES) return go(n + 1); }); }
    return go(0).then(function () { return rows; });
  }
  function load(id) {
    var st = stateOf(id), my = ++st.seq, c = global.Supa && global.Supa.client;
    if (!c) { st.status = 'error'; st.error = { message: 'Supabase no está configurado.' }; return draw(id), Promise.resolve(); }
    if (!st.data) { st.status = 'loading'; draw(id); }
    return Promise.all([
      pages(function () { return c.from('account_ledger').select('account_id,occurred_on,kind,signed_amount,status,category_id,source,source_id,description').eq('account_id', id).order('occurred_on', { ascending: false }); }),
      c.from('categories').select('id,name'),
      pages(function () { return c.from('account_balance_history').select('day,balance').eq('account_id', id).order('day', { ascending: true }); })
        .catch(function (e) { if (fail(e).missing) return []; throw e; })   // sin la vista del histórico la ficha sigue funcionando
    ]).then(function (r) {
      if (my !== st.seq) return;
      var cats = {}; (r[1].data || []).forEach(function (x) { cats[x.id] = x.name; });
      var items = dedupe(r[0]).map(function (row, i) {
        var cat = row.category_id ? cats[row.category_id] || null : null;
        return { row: row, i: i, cat: cat, type: classify(row, cat), pending: isPending(row) };
      }).sort(function (a, b) { return a.row.occurred_on < b.row.occurred_on ? 1 : a.row.occurred_on > b.row.occurred_on ? -1 : a.i - b.i; });
      st.data = { items: items, history: r[2] };
      st.status = 'ok'; draw(id);
    }).catch(function (e) { if (my !== st.seq) return; st.status = 'error'; st.error = fail(e); draw(id); });
  }

  // Otra pata de una transferencia (cuenta de origen o destino), solo para el detalle.
  function counterpart(st, item) {
    var c = global.Supa && global.Supa.client, r = item.row;
    if (!c || !r.source_id || !/^transfer_/.test(item.type)) return Promise.resolve();
    return c.from('account_ledger').select('account_id,signed_amount').eq('source_id', r.source_id).neq('account_id', r.account_id).limit(1).then(function (res) {
      var o = res.data && res.data[0], list = (st.accounts && st.accounts()) || [], acc = o && list.filter(function (a) { return a.id === o.account_id; })[0];
      item.other = acc ? acc.name : (o ? 'Otra cuenta' : null);
    }, function () {});
  }

  /* ---------- Pintado ---------- */
  function stat(label, ico, value, note) {
    return '<div class="card card--secondary stat fi-stat"><div class="stat__head"><span class="label">' + label + '</span>' + icon(ico) + '</div>' + value + (note ? '<span class="stat__delta">' + note + '</span>' : '') + '</div>';
  }
  function headHtml(a) {
    var rem = a.kind === 'remunerada', r = a.currentRate, kind = (A && A.kinds && A.kinds[a.kind]) || a.kind;
    return '<div class="card card--secondary fi-head"><div class="fi-head__main"><span class="icon-box">' + icon(rem ? 'i-account-interest' : 'i-bank') + '</span>' +
      '<div class="fi-head__txt"><h4 class="fi-name">' + esc(a.name) + '</h4><span class="meta">' + esc(a.bank) + ' · ' + esc(kind) + (a.isArchived ? ' · Archivada' : '') + '</span></div></div>' +
      '<div class="fi-head__bal"><span class="label">Saldo actual</span>' + amountHtml(a.balance, 'lg', a.balance < 0 ? 'negative' : '') + '</div>' +
      (rem ? '<div class="fi-head__rate"><span class="badge badge--accent">TIN ' + esc(pct(r && r.tin)) + '</span><span class="badge badge--accent">TAE ' + esc(pct(r && r.tae)) + '</span>' +
        (r ? '<span class="meta">Vigentes desde ' + esc(dateText(r.validFrom)) + '</span>' : '<span class="meta">Aún no hay tipos registrados</span>') + '</div>' : '') + '</div>';
  }
  function chartHtml(st, a) {
    var d = st.data, from = st.from, to = st.to || today(), pts = series(d.history, from, to), real = d.history.length > 0;
    if (!real) { pts = []; if (a.openingDate && (!from || a.openingDate >= from)) pts.push({ d: a.openingDate, v: a.openingBalance }); pts.push({ d: today(), v: a.balance }); }
    var head = '<div class="chart__head"><h4 id="fi-evo-t">Evolución del saldo</h4><span class="meta">' + (pts.length ? esc(dateText(pts[0].d)) + ' – ' + esc(dateText(pts[pts.length - 1].d)) : '') + '</span></div>';
    if (!pts.length) return '<section class="card chart" aria-labelledby="fi-evo-t">' + head + '<p class="meta">No hay saldo registrado en este periodo.</p></section>';
    function T(iso) { var p = iso.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
    var W = 300, H = 200, PAD = 8, t0 = T(pts[0].d), t1 = T(pts[pts.length - 1].d), span = t1 - t0, vals = pts.map(function (p) { return p.v; });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi - lo < 0.005) { var pad = Math.max(1, Math.abs(hi) * 0.05); lo -= pad; hi += pad; }
    function X(iso) { return span > 0 ? (T(iso) - t0) / span * W : W / 2; }
    function Y(v) { return H - PAD - (v - lo) / (hi - lo) * (H - 2 * PAD); }
    var grid = '', i, shape;
    for (i = 0; i < 5; i++) { var gy = i === 4 ? H - 1 : i * (H / 4); grid += '<line x1="0" x2="' + W + '" y1="' + gy + '" y2="' + gy + '"/>'; }
    if (pts.length === 1 || span <= 0) shape = pts.map(function (p) { return '<path class="chart__dot c1" d="M' + X(p.d).toFixed(2) + ' ' + Y(p.v).toFixed(2) + 'h0.01"/>'; }).join('');
    else {
      var dp = 'M' + X(pts[0].d).toFixed(2) + ' ' + Y(pts[0].v).toFixed(2);
      for (i = 1; i < pts.length; i++) dp += 'H' + X(pts[i].d).toFixed(2) + 'V' + Y(pts[i].v).toFixed(2);
      if (pts[pts.length - 1].d < to && !st.to) dp += 'H' + W;
      shape = '<path class="chart__area c1" d="' + dp + 'V' + (H - 1) + 'H' + X(pts[0].d).toFixed(2) + 'Z"/><path class="chart__line c1" d="' + dp + '"/>';
    }
    var xs = ''; for (i = 0; i < 5; i++) xs += '<span>' + (span > 0 ? new Date(t0 + span * i / 4).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : (i === 0 ? esc(dateText(pts[0].d)) : '')) + '</span>';
    var label = 'Evolución del saldo de ' + a.name + ': de ' + fmt(pts[0].v) + ' a ' + fmt(pts[pts.length - 1].v) + '.';
    return '<section class="card chart" aria-labelledby="fi-evo-t">' + head +
      '<svg class="chart__plot" viewBox="0 0 300 200" preserveAspectRatio="none" role="img" aria-label="' + esc(label) + '"><g class="chart__grid">' + grid + '</g>' + shape + '</svg>' +
      '<div class="chart__x" aria-hidden="true">' + xs + '</div>' +
      '<ul class="chart-legend" aria-label="Rango del saldo"><li class="chart-legend__item c1"><span>Mínimo</span><span class="amount amount--xs">' + fmt(Math.min.apply(null, vals)) + '</span></li><li class="chart-legend__item c1"><span>Máximo</span><span class="amount amount--xs">' + fmt(Math.max.apply(null, vals)) + '</span></li></ul>' +
      (real ? '' : '<p class="meta">Sin histórico en Supabase: solo se muestran el saldo inicial y el actual.</p>') + '</section>';
  }
  function rowHtml(x, idx) {
    var m = META[x.type], a = Number(x.row.signed_amount) || 0;
    return '<tr class="fi-row fi-row--' + x.type + '"><td class="tx-col-date">' + esc(dateText(x.row.occurred_on)) + '</td>' +
      '<td class="tx-col-desc"><span class="icon-box icon-box--sm tx-ico">' + icon(m.ico, 'icon--sm ' + m.ic) + '</span><span>' + esc(x.row.description || x.cat || TYPES[x.type]) + '</span></td>' +
      '<td class="tx-col-type"><span class="' + m.badge + '">' + TYPES[x.type] + '</span>' + (x.pending ? ' <span class="badge badge--pending">Pendiente</span>' : '') + '</td>' +
      '<td class="tx-col-cat">' + esc(x.cat || '—') + '</td>' +
      '<td class="num ' + 'amount amount--sm ' + (x.pending ? 'amount--pending' : 'amount--' + m.tone) + '">' + fmt(a, true) + '</td>' +
      '<td class="tx-col-act"><button type="button" class="btn btn--icon btn--ghost btn--sm" data-fi-detail="' + idx + '" aria-label="Ver detalles del movimiento">' + icon('i-info') + '</button></td></tr>';
  }
  function detailHtml(st, x) {
    var r = x.row, m = META[x.type];
    function line(l, v) { return '<div class="item-card__foot"><span>' + l + '</span><span class="text-secondary">' + v + '</span></div>'; }
    return '<div class="fi-detail-bar"><button type="button" class="btn btn--ghost btn--sm" data-fi-back>' + icon('i-back') + '<span class="btn__label">Volver al historial</span></button>' +
      (r.source_id ? '<button type="button" class="btn btn--secondary btn--sm" data-fi-edit>' + icon('i-edit') + '<span class="btn__label">Editar</span></button>' : '') + '</div>' +
      '<div class="item-card" style="gap:var(--sp-2)"><div class="item-card__head"><div class="item-card__title"><span class="icon-box">' + icon(m.ico, m.ic) + '</span><span class="item-card__name">' + esc(r.description || x.cat || TYPES[x.type]) + '</span></div>' +
      amountHtml(Number(r.signed_amount) || 0, 'md', x.pending ? 'pending' : m.tone, true) + '</div>' +
      line('Tipo', '<span class="' + m.badge + '">' + TYPES[x.type] + '</span>') + line('Fecha', esc(dateText(r.occurred_on))) +
      line('Estado', x.pending ? '<span class="badge badge--pending">Pendiente · no suma en los totales</span>' : esc(r.status || 'Confirmado')) +
      (/^transfer_/.test(x.type)
        ? line('Cuenta que envía', esc(x.type === 'transfer_out' ? st.account.name + ' (esta cuenta)' : x.other || 'No disponible')) + line('Cuenta que recibe', esc(x.type === 'transfer_in' ? st.account.name + ' (esta cuenta)' : x.other || 'No disponible'))
        : line('Cuenta', esc(st.account.name))) +
      line('Categoría', esc(x.cat || 'Sin categoría')) + line('Descripción', esc(r.description || 'Sin descripción')) + line('Origen del apunte', esc(r.source || 'Sin indicar')) + '</div>' +
      (/^transfer_/.test(x.type) ? '<p class="meta">Las transferencias mueven dinero entre cuentas propias: cambian el saldo, pero no son ingresos ni gastos.</p>' : '') +
      (x.type === 'interest' ? '<p class="meta">Los intereses se muestran aparte de los ingresos.</p>' : '');
  }
  function render(st) {
    var a = st.account, h = headHtml(a);
    if (st.status === 'loading' || st.status === 'idle') return h + '<div class="card" aria-busy="true"><div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>Cargando movimientos…</div></div>';
    if (st.status === 'error') return h + '<div class="notice notice--error" role="alert">' + icon('i-error') + '<span>' + esc(st.error.message) + ' <button type="button" class="btn btn--secondary btn--sm" data-fi-retry>Reintentar</button></span></div>';
    var d = st.data, all = d.items;
    if (st.detail != null) { var det = all.filter(function (x) { return x.i === st.detail; })[0]; if (det) return h + detailHtml(st, det); st.detail = null; }
    var scoped = all.filter(function (x) { return inRange(x.row.occurred_on, st.from, st.to); }), t = totals(scoped);
    var list = scoped.filter(function (x) { return matches(x, st.filter); }), shown = list.slice(0, st.shown);
    var rem = a.kind === 'remunerada', period = (st.from || st.to) ? 'En el periodo elegido' : 'Desde el inicio';
    var stats = '<div class="fi-stats" role="group" aria-label="Resumen de la cuenta">' +
      stat('Ingresos', 'i-income', amountHtml(t.income, 'md', 'positive'), period) + stat('Gastos', 'i-expense', amountHtml(t.expense, 'md', 'negative'), period) +
      stat('Transferencias recibidas', 'i-transfer', amountHtml(t.transfer_in, 'md', 'neutral'), 'No son ingresos') + stat('Transferencias enviadas', 'i-transfer', amountHtml(t.transfer_out, 'md', 'neutral'), 'No son gastos') +
      (rem || t.interest ? stat('Intereses generados', 'i-interest', amountHtml(t.interest, 'md', 'positive'), 'Aparte de los ingresos') : '') + '</div>';
    var warn = '';
    if (!st.from && !st.to) {   // con todo el historial, el saldo debe cuadrar con account_balances
      var calc = round2(a.openingBalance + t.net);
      if (Math.abs(calc - round2(a.balance)) >= 0.01) warn = '<p class="notice notice--warning" role="status">' + icon('i-warning') + '<span>Los movimientos de la ficha suman ' + fmt(calc) + ' y el saldo calculado de la cuenta es ' + fmt(a.balance) + '. Revisa que account_ledger y account_balances usen el mismo criterio.</span></p>';
    }
    if (t.pending) warn += '<p class="meta">' + t.pending + (t.pending === 1 ? ' movimiento pendiente no suma' : ' movimientos pendientes no suman') + ' en los totales.</p>';
    var filters = '<div class="fi-filters"><div class="field"><label class="label" for="fi-from">Desde</label><input class="input" id="fi-from" type="date" data-fi="from" max="' + (st.to || today()) + '" value="' + esc(st.from) + '"></div>' +
      '<div class="field"><label class="label" for="fi-to">Hasta</label><input class="input" id="fi-to" type="date" data-fi="to" min="' + esc(st.from) + '" max="' + today() + '" value="' + esc(st.to) + '"></div>' +
      ((st.from || st.to) ? '<button type="button" class="btn btn--secondary btn--sm" data-fi-clear>Quitar fechas</button>' : '') + '</div>' +
      '<div class="segmented" role="group" aria-label="Tipo de movimiento">' + FILTERS.map(function (f) { return '<button type="button" data-fi-type="' + f[0] + '" aria-pressed="' + (st.filter === f[0]) + '">' + f[1] + '</button>'; }).join('') + '</div>';
    var body = !list.length
      ? '<div class="empty empty--compact">' + icon('i-movements', 'icon--xl') + '<h3>Sin movimientos</h3><p>' + (all.length ? 'No hay movimientos con estos filtros.' : 'Los movimientos de esta cuenta aparecerán aquí.') + '</p></div>'
      : '<div class="card card--flush table-wrap"><table class="table table--tx"><thead><tr><th>Fecha</th><th>Descripción</th><th>Tipo</th><th>Categoría</th><th class="num">Importe</th><th class="tx-col-act"><span class="visually-hidden">Detalles</span></th></tr></thead><tbody>' + shown.map(function (x) { return rowHtml(x, x.i); }).join('') + '</tbody></table></div>' +
        '<p class="meta">' + shown.length + ' de ' + list.length + (list.length === 1 ? ' movimiento' : ' movimientos') + '</p>' + (list.length > shown.length ? '<button type="button" class="btn btn--secondary" data-fi-more>Mostrar más</button>' : '');
    return h + stats + warn + chartHtml(st, a) + '<section class="fi-hist" aria-labelledby="fi-hist-t"><h4 id="fi-hist-t" class="fi-name">Historial de movimientos</h4>' + filters + body + '</section>';
  }
  function draw(id) {
    var st = states[id]; if (!st || !st.host || !st.host.isConnected) return;
    var focus = document.activeElement && document.activeElement.id, scroll = st.host.closest('.modal__body');
    var top = scroll ? scroll.scrollTop : 0;
    st.host.innerHTML = render(st);
    if (scroll) scroll.scrollTop = top;
    if (focus) { var el = document.getElementById(focus); if (el && st.host.contains(el)) el.focus(); }
  }

  /* ---------- Eventos ---------- */
  function stOf(el) { var h = el.closest('[data-fi-host]'); return h && states[h.dataset.fiHost]; }
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-fi-detail],[data-fi-back],[data-fi-edit],[data-fi-type],[data-fi-clear],[data-fi-more],[data-fi-retry]'); if (!t) return;
    var st = stOf(t); if (!st) return;
    if (t.hasAttribute('data-fi-detail')) { st.detail = +t.dataset.fiDetail; var x = st.data.items.filter(function (i) { return i.i === st.detail; })[0]; draw(st.account.id); if (x) counterpart(st, x).then(function () { if (st.detail === x.i) draw(st.account.id); }); }
    else if (t.hasAttribute('data-fi-back')) { st.detail = null; draw(st.account.id); }
    else if (t.hasAttribute('data-fi-edit')) {   // ingreso, gasto o transferencia: se edita la misma operación desde cualquiera de sus cuentas
      var cur = st.data.items.filter(function (i) { return i.i === st.detail; })[0];
      if (cur && cur.row.source_id) {
        if (/^transfer_/.test(cur.type)) { if (global.TransfersUI) global.TransfersUI.edit(cur.row.source_id); }
        else if (global.MovementsUI) global.MovementsUI.edit('movimiento', cur.row.source_id);
      }
    }
    else if (t.hasAttribute('data-fi-type')) { st.filter = t.dataset.fiType; st.shown = SHOW; draw(st.account.id); }
    else if (t.hasAttribute('data-fi-clear')) { st.from = st.to = ''; st.shown = SHOW; draw(st.account.id); }
    else if (t.hasAttribute('data-fi-more')) { st.shown += SHOW; draw(st.account.id); }
    else load(st.account.id);
  });
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t.dataset || !t.dataset.fi) return;
    var st = stOf(t); if (!st) return;
    var v = t.value || ''; if (t.dataset.fi === 'from' && st.to && v > st.to) v = st.to; if (t.dataset.fi === 'to' && st.from && v && v < st.from) v = st.from;
    st[t.dataset.fi] = v; st.shown = SHOW; draw(st.account.id);
  });
  // Un movimiento o una transferencia nuevos refrescan la ficha abierta; un cambio de cuentas (saldo) solo la repinta.
  document.addEventListener('movementschange', function () { Object.keys(states).forEach(function (id) { var s = states[id]; if (s.host && s.host.isConnected) load(id); }); });

  /* ---------- API ---------- */
  global.Ficha = {
    // host: elemento donde pintar. account: cuenta de Accounts.list(). accounts: función que devuelve todas las cuentas (para nombrar la otra pata de una transferencia).
    mount: function (host, account, accounts) {
      var st = stateOf(account.id); st.host = host; st.account = account; st.accounts = accounts;
      host.dataset.fiHost = account.id; host.className = 'fi';
      draw(account.id);
      return load(account.id);
    },
    refreshAll: function () { Object.keys(states).forEach(function (id) { var s = states[id]; if (s.host && s.host.isConnected) load(id); }); },
    _pure: pure
  };
})(typeof window !== 'undefined' ? window : globalThis);
