/* Tarjetas principales del Dashboard (Inicio): Ingresos, Gastos y Ahorro del periodo + Patrimonio total.
   · Cálculo en window.Dashboard (reglas de Savings y AccountsOverview); aquí solo se cargan los datos y se pinta.
   · Datos de Supabase, sin consultas nuevas: Movements.load(año, mes) (solo el mes elegido), Accounts.list(), Savings.loadCalculatedIds() y,
     para la gráfica de evolución (patrimonio-ui.js), AccountsOverview.loadHistory() (vista account_balance_history, la misma que usa Cuentas).
   · Se actualiza: al entrar en Inicio, al cambiar el periodo (solo recarga los movimientos del mes), al registrar o editar movimientos o
     intereses («movementschange», «interestschange») y al cambiar las cuentas («accountschange»: trae las cuentas ya cargadas, no se vuelven a pedir).
     Si el aviso llega estando en otra sección, se recarga al volver a Inicio.
   · Solo lectura. Componentes de F1: .layout/.col-3, .card.stat, .stat__head, .amount, .stat__delta, .skeleton, .notice. */
(function () {
  'use strict';
  var root = document.getElementById('inicio-kpis');
  var D = window.Dashboard, S = window.Savings, A = window.Accounts, M = window.Movements, O = window.AccountsOverview;
  if (!root || !D || !S || !A || !M) return;
  var SEC = 'inicio';
  var MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  var st = { accounts: null, items: null, itemsKey: null, calc: null, hist: null, dirty: { mov: true, acc: true, calc: true, hist: true }, busy: false, again: false, error: null };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id) { return '<svg class="icon icon--sm" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function amount(n, tone) {
    var p = D.parts(n);
    return '<span class="amount amount--md' + (tone ? ' amount--' + tone : '') + '">' + (p.neg ? '−' : '') + p.int + '<span class="amount__decimals">,' + p.dec + '&nbsp;€</span></span>';
  }
  function key() { var p = App.period(); return p.year + '-' + p.month; }
  function periodText() { var p = App.period(); return MONTHS[p.month] + ' ' + p.year; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  var CARDS = [
    { id: 'income',  label: 'Ingresos del periodo', icon: 'i-income' },
    { id: 'expense', label: 'Gastos del periodo',   icon: 'i-expense' },
    { id: 'saving',  label: 'Ahorro del periodo',   icon: 'i-savings' },
    { id: 'worth',   label: 'Patrimonio total',     icon: 'i-balance' }
  ];
  function card(c, body, note) {
    return '<section class="card stat col-3 kpi" aria-labelledby="kpi-' + c.id + '-l" data-kpi="' + c.id + '">' +
      '<div class="stat__head"><span class="label" id="kpi-' + c.id + '-l">' + c.label + '</span>' + icon(c.icon) + '</div>' + body +
      '<span class="stat__delta">' + note + '</span></section>';
  }

  function paintLoading() {
    root.setAttribute('aria-busy', 'true');
    root.innerHTML = CARDS.map(function (c) { return card(c, '<span class="skeleton skeleton--lg" aria-hidden="true"></span>', '<span class="visually-hidden">Cargando…</span>&nbsp;'); }).join('');
  }
  function paintError(msg) {
    root.removeAttribute('aria-busy');
    root.innerHTML = '<div class="notice notice--error col-12" role="alert"><svg class="icon" aria-hidden="true" focusable="false"><use href="sprite.svg#i-error"/></svg>' +
      '<span><span class="notice__title">No se han podido cargar los indicadores</span>' + esc(msg) + ' <button type="button" class="btn btn--secondary btn--sm" data-kpi-retry>Reintentar</button></span></div>';
  }
  function paint() {
    var k = D.cards(st.items, st.accounts, A.today(), st.calc), per = esc(periodText());
    var inNote = k.interest > 0 ? 'Incluye ' + esc(D.money(k.interest)) + ' de intereses cobrados' : per;
    var exNote = k.future ? plural(k.future, 'gasto previsto aún no cuenta', 'gastos previstos aún no cuentan') : per;
    var svNote = k.rate == null ? 'Ingresos − gastos' : k.rate.toLocaleString('es-ES', { maximumFractionDigits: 1 }) + '&nbsp;% de los ingresos';
    var wNote = plural(k.activeAccounts, 'cuenta activa', 'cuentas activas') + ' · saldo actual';
    root.removeAttribute('aria-busy');
    root.innerHTML =
      card(CARDS[0], amount(k.income, 'positive'), inNote) +
      card(CARDS[1], amount(k.expense, 'negative'), exNote) +
      card(CARDS[2], amount(k.saving, k.saving < 0 ? 'negative' : ''), svNote) +
      card(CARDS[3], amount(k.worth, k.worth < 0 ? 'negative' : ''), wNote);
  }

  // Gráfica de evolución: recibe las cuentas ya cargadas y el histórico (o por qué no lo hay)
  function chart() {
    var C = window.WorthChartUI;
    if (!C || !st.accounts || !st.hist) return;
    C.update({ accounts: st.accounts, rows: st.hist.rows, message: st.hist.message, error: st.hist.error, today: A.today() });
  }

  /* Carga solo lo que haya cambiado. Una sola carga a la vez: si llega otro aviso mientras tanto, se repite al terminar
     (así no se pierde ningún resultado y el mes que se pinta es siempre el elegido). */
  function load() {
    if (App.section() !== SEC) return;
    if (st.busy) { st.again = true; return; }
    var p = App.period(), want = key(), d = st.dirty;
    if (want !== st.itemsKey) d.mov = true;
    if (!d.mov && !d.acc && !d.calc && !d.hist && !st.error) { paint(); chart(); return; }
    if (!st.items || !st.accounts || st.itemsKey !== want || st.error) paintLoading();
    var jobs = [
      d.mov ? M.load(p.year, p.month) : null,
      d.acc ? A.list() : null,
      d.calc ? S.loadCalculatedIds() : null,
      d.hist && O ? O.loadHistory() : null
    ];
    if (d.hist && window.WorthChartUI && !st.hist) window.WorthChartUI.loading();
    d.mov = d.acc = d.calc = d.hist = false;
    st.busy = true;
    return Promise.all(jobs).then(function (r) {
      var bad = r[0] && !r[0].ok ? r[0] : r[1] && !r[1].ok ? r[1] : null;
      if (bad) {
        if (r[0] && !r[0].ok) st.dirty.mov = true;
        if (r[1] && !r[1].ok) st.dirty.acc = true;
        if (r[3]) st.dirty.hist = true;
        st.error = bad; paintError(bad.network ? 'Comprueba tu conexión e inténtalo de nuevo.' : bad.message || ''); return;
      }
      if (r[0]) { st.items = r[0].items; st.itemsKey = want; }
      if (r[1]) st.accounts = r[1].data;
      if (r[2]) st.calc = r[2].ids;
      if (r[3]) {
        if (r[3].ok) st.hist = { rows: r[3].rows };
        else if (r[3].pending) st.hist = { rows: null, message: r[3].message };                       // falta la vista: sin histórico, se explica
        else { st.hist = { rows: null, error: r[3].message }; st.dirty.hist = true; }                  // fallo de red: se puede reintentar
      }
      st.error = null;
      if (want === key()) { paint(); chart(); } else st.again = true;                                 // el mes cambió mientras cargaba
    }).then(function () {
      st.busy = false;
      if (st.again) { st.again = false; load(); }
    });
  }

  function mark(parts) { parts.forEach(function (x) { st.dirty[x] = true; }); load(); }
  root.addEventListener('click', function (e) { if (e.target.closest('[data-kpi-retry]')) load(); });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(); });
  document.addEventListener('periodchange', load);
  document.addEventListener('movementschange', function () { mark(['mov', 'acc', 'hist']); });    // un movimiento cambia ingresos/gastos, saldos e histórico
  document.addEventListener('interestschange', function () { mark(['mov', 'acc', 'calc', 'hist']); });
  // Lo que del histórico depende de las cuentas: saldo y fecha iniciales y si está archivada (los movimientos ya avisan con «movementschange»)
  function sign(list) { return (list || []).map(function (a) { return [a.id, a.openingBalance, a.openingDate, a.isArchived].join('|'); }).sort().join(';'); }
  document.addEventListener('accountschange', function (e) {
    var list = e.detail && e.detail.accounts;
    if (!list) { mark(['acc', 'hist']); return; }
    if (!st.accounts || sign(list) !== sign(st.accounts)) st.dirty.hist = true;
    st.accounts = list; st.dirty.acc = false; load();                                              // ya vienen cargadas: no se vuelven a pedir
  });
  document.addEventListener('worthretry', function () { mark(['hist']); });

  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r && r.ok) load(); });
})();
