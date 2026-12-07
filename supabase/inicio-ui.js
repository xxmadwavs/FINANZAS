/* Dashboard (Inicio): carga los datos una vez y alimenta todos los bloques. Pinta las tarjetas principales; el resto lo pintan sus módulos.
   · Periodo: un único estado, DashPeriodUI.current() (mes, año o personalizado; ver dash-period.js). Al cambiarlo solo se vuelven a pedir los
     movimientos del periodo; todo lo demás se recalcula con lo ya cargado.
   · Datos de Supabase (lo mismo que ya usan las demás secciones, sin consultas propias):
       – Movements.load: el mes elegido o, en un año o personalizado, los meses completos que toca el periodo (los presupuestos son mensuales).
         De ahí salen las tarjetas de ingresos, gastos y ahorro del periodo (solo los días del periodo), los últimos movimientos y los presupuestos.
       – Accounts.list (patrimonio total y resumen de cuentas: saldo ACTUAL, no depende del periodo) · Savings.loadCalculatedIds.
       – AccountsOverview.loadHistory: histórico de saldos para la evolución del patrimonio.
       – Ahorros: Movements.load (todo, para el ahorro acumulado), Goals.list, InterestHistory.load e InterestEstimate.loadData
         (la estimación de intereses del periodo se calcula al pintar).
       – Presupuestos: Budgets.list y BudgetAlerts.listSettings.
   · Se actualiza al entrar en Inicio, al cambiar el periodo («dashperiodchange» o el mes global «periodchange»), al registrar, editar o eliminar
     movimientos o intereses y al cambiar cuentas, objetivos, presupuestos, umbrales o categorías. Si el aviso llega estando en otra sección,
     se recarga al volver. Solo lectura. */
(function () {
  'use strict';
  var root = document.getElementById('inicio-kpis');
  var D = window.Dashboard, S = window.Savings, A = window.Accounts, M = window.Movements, O = window.AccountsOverview, DP = window.DashPeriod;
  if (!root || !D || !S || !A || !M || !DP) return;
  var SEC = 'inicio', ERR_NET = 'Comprueba tu conexión e inténtalo de nuevo.';
  var st = { accounts: null, items: null, itemsKey: null, calc: null, hist: null, sav: null, bud: null, cats: [],
             dirty: { mov: true, acc: true, calc: true, hist: true, sav: true, bud: true }, busy: false, again: false, error: null };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(id) { return '<svg class="icon icon--sm" aria-hidden="true" focusable="false"><use href="sprite.svg#' + id + '"/></svg>'; }
  function amount(n, tone) {
    var p = D.parts(n);
    return '<span class="amount amount--md' + (tone ? ' amount--' + tone : '') + '">' + (p.neg ? '−' : '') + p.int + '<span class="amount__decimals">,' + p.dec + '&nbsp;€</span></span>';
  }
  function period() { return window.DashPeriodUI ? window.DashPeriodUI.current() : DP.resolve(App.filters.get(SEC, 'periodo'), App.period(), A.today()); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  // Movimientos del periodo exacto (los cargados pueden abarcar los meses completos)
  function inPeriod(P) { return P.whole ? st.items : S.between(st.items, P.from, P.to); }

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
  function paint(P) {
    var k = D.cards(inPeriod(P), st.accounts, A.today(), st.calc), per = esc(P.label);
    var inNote = k.interest > 0 ? 'Incluye ' + esc(D.money(k.interest)) + ' de intereses cobrados' : per;
    var exNote = k.future ? plural(k.future, 'gasto previsto aún no cuenta', 'gastos previstos aún no cuentan') : per;
    var svNote = k.rate == null ? 'Ingresos − gastos · ' + per : k.rate.toLocaleString('es-ES', { maximumFractionDigits: 1 }) + '&nbsp;% de los ingresos';
    var wNote = plural(k.activeAccounts, 'cuenta activa', 'cuentas activas') + ' · saldo actual';
    root.removeAttribute('aria-busy');
    root.innerHTML =
      card(CARDS[0], amount(k.income, 'positive'), inNote) +
      card(CARDS[1], amount(k.expense, 'negative'), exNote) +
      card(CARDS[2], amount(k.saving, k.saving < 0 ? 'negative' : ''), svNote) +
      card(CARDS[3], amount(k.worth, k.worth < 0 ? 'negative' : ''), wNote);
  }

  /* El resto de bloques: todos reciben el mismo periodo P y lo ya cargado.
     err = { mov, acc }: si no se han podido cargar los movimientos o las cuentas, los bloques que dependen de ellos muestran el error
     (con «Reintentar») en lugar de quedarse cargando; los demás se pintan con normalidad. */
  function blocks(P, err) {
    var today = A.today(), noMov = !st.items && err && err.mov, noAcc = !st.accounts && err && err.acc;
    if (window.AccountsSummaryUI) { if (st.accounts) window.AccountsSummaryUI.update(st.accounts); else if (noAcc) window.AccountsSummaryUI.error(noAcc); }
    if (noMov && window.BudgetsSummaryUI) window.BudgetsSummaryUI.update({ error: noMov, P: P });
    if (noMov && window.RecentMovementsUI) window.RecentMovementsUI.update({ error: noMov, P: P });
    if (noAcc && window.WorthChartUI) window.WorthChartUI.update({ error: noAcc, P: P });
    if (window.SavingsSummaryUI && st.sav && st.calc) window.SavingsSummaryUI.update(Object.assign({ calc: st.calc, today: today, P: P }, st.sav));
    if (window.BudgetsSummaryUI && st.bud && st.items) window.BudgetsSummaryUI.update(Object.assign({ items: st.items, cats: st.cats, P: P, today: today }, st.bud));
    if (window.RecentMovementsUI && st.items) window.RecentMovementsUI.update({ items: D.recentInPeriod(st.items, P, window.RecentMovementsUI.LIMIT), calc: st.calc, today: today, P: P });
    if (window.WorthChartUI && st.accounts && st.hist) window.WorthChartUI.update({ accounts: st.accounts, rows: st.hist.rows, message: st.hist.message, error: st.hist.error, today: today, P: P,
      future: st.sav && st.sav.items ? D.futureByAccount(st.sav.items, today) : null });   // previstos por cuenta (de los movimientos ya cargados para ahorros)
  }

  /* Ahorros: todos los movimientos, objetivos, abonos de intereses y los datos de estimación de cada cuenta remunerada activa.
     { ok, items, goals, contributions, goalsMissing, paid, est: [{ account, data }], estimate } o { ok: false, message } */
  function loadSavings(accountsP) {
    var G = window.Goals, H = window.InterestHistory, E = window.InterestEstimate;   // se cargan después de este archivo
    if (!G || !H || !E || !window.RemunerationSummary) return Promise.resolve({ ok: false, message: 'Faltan módulos de ahorros o intereses.' });
    return Promise.all([M.load(null, null, { all: true }), G.list(), H.load(), accountsP]).then(function (r) {
      if (!r[0].ok) return r[0];
      if (!r[2].ok) return r[2];
      var rem = (r[3] || []).filter(function (a) { return !a.isArchived && a.kind === 'remunerada'; });
      return Promise.all(rem.map(function (a) { return E.loadData(a.id); })).then(function (ld) {
        return { ok: true, items: r[0].items, goals: r[1].ok ? r[1].data : [], contributions: r[1].ok ? r[1].contributions || [] : [], goalsMissing: !r[1].ok,
                 paid: r[2].data, estimate: E.estimate,
                 est: rem.map(function (a, i) { return { account: a, data: ld[i] && ld[i].ok !== false ? ld[i] : null }; }) };
      });
    }).catch(function (e) { return { ok: false, message: String((e && e.message) || e) }; });
  }
  // Presupuestos y umbrales de aviso (budgets.js y budget-alerts.js se cargan después de este archivo)
  function loadBudgets() {
    var B = window.Budgets, AL = window.BudgetAlerts;
    if (!B || !AL) return Promise.resolve({ ok: false, message: 'Faltan los módulos de presupuestos.' });
    return Promise.all([B.list(), AL.listSettings()]).then(function (r) {
      if (!r[0].ok) return r[0];
      return { ok: true, budgets: r[0].data, missing: !!r[0].missing, settings: r[1].ok ? r[1].data : [] };
    });
  }
  // Movimientos del periodo: el mes, o los meses completos que toca un año o un personalizado
  function loadPeriod(P) { return P.kind === 'mes' ? M.load(P.year, P.month) : M.load(null, null, { filters: { from: P.monthFrom, to: P.monthTo } }); }
  function failText(x) { return x.network ? ERR_NET : x.message || ''; }

  /* Carga solo lo que haya cambiado. Una sola carga a la vez: si llega otro aviso mientras tanto, se repite al terminar. */
  function load() {
    if (App.section() !== SEC) return;
    if (st.busy) { st.again = true; return; }
    var P = period(), d = st.dirty;
    if (P.key !== st.itemsKey) d.mov = true;
    if (!st.accounts) d.acc = true;                                                                     // tras un fallo, se vuelven a pedir
    if (!d.mov && !d.acc && !d.calc && !d.hist && !d.sav && !d.bud && !st.error) { paint(P); blocks(P); return; }
    if (!st.items || !st.accounts || st.itemsKey !== P.key || st.error) paintLoading();
    var accJob = d.acc ? A.list() : null;
    var jobs = [
      d.mov ? loadPeriod(P) : null,
      accJob,
      d.calc ? S.loadCalculatedIds() : null,
      d.hist && O ? O.loadHistory() : null,
      d.sav ? loadSavings(accJob ? accJob.then(function (x) { return x.ok ? x.data : st.accounts; }) : Promise.resolve(st.accounts)) : null,
      d.bud ? loadBudgets() : null
    ];
    if (d.sav && window.SavingsSummaryUI && !st.sav) window.SavingsSummaryUI.loading();
    if (d.bud && window.BudgetsSummaryUI && !st.bud) window.BudgetsSummaryUI.loading();
    if (d.hist && window.WorthChartUI && !st.hist) window.WorthChartUI.loading();
    if (d.acc && window.AccountsSummaryUI && !st.accounts) window.AccountsSummaryUI.loading();
    if (d.mov && window.RecentMovementsUI && !st.items) window.RecentMovementsUI.loading();
    d.mov = d.acc = d.calc = d.hist = d.sav = d.bud = false;
    st.busy = true;
    return Promise.all(jobs).then(function (r) {
      var failMov = r[0] && !r[0].ok ? r[0] : null, failAcc = r[1] && !r[1].ok ? r[1] : null, bad = failMov || failAcc;
      if (failMov) st.dirty.mov = true;
      if (failAcc) st.dirty.acc = true;
      if (r[0] && r[0].ok) { st.items = r[0].items; st.cats = r[0].categories || st.cats; st.itemsKey = P.key; }
      if (r[1] && r[1].ok) st.accounts = r[1].data;
      if (r[2]) st.calc = r[2].ids;
      if (r[3]) {
        if (r[3].ok) st.hist = { rows: r[3].rows };
        else if (r[3].pending) st.hist = { rows: null, message: r[3].message };                       // falta la vista: sin histórico, se explica
        else { st.hist = { rows: null, error: r[3].message }; st.dirty.hist = true; }                  // fallo de red: se puede reintentar
      }
      if (r[4]) { st.sav = r[4].ok ? r[4] : { error: failText(r[4]) }; if (!r[4].ok) st.dirty.sav = true; }
      if (r[5]) { st.bud = r[5].ok ? r[5] : { error: failText(r[5]) }; if (!r[5].ok) st.dirty.bud = true; }
      var now = period();
      if (now.key !== P.key) { st.again = true; return; }                                             // el periodo cambió mientras cargaba
      if (bad) { st.error = bad; paintError(failText(bad)); }
      else { st.error = null; paint(now); }
      blocks(now, bad ? { mov: failMov && 'No se han podido cargar los movimientos. ' + failText(failMov), acc: failAcc && 'No se han podido cargar las cuentas. ' + failText(failAcc) } : null);
    }).then(function () {
      st.busy = false;
      if (st.again) { st.again = false; load(); }
    });
  }

  function mark(parts) { parts.forEach(function (x) { st.dirty[x] = true; }); load(); }
  root.addEventListener('click', function (e) { if (e.target.closest('[data-kpi-retry]')) load(); });
  document.addEventListener('sectionchange', function (e) { if (e.detail.section === SEC) load(); });
  document.addEventListener('dashperiodchange', load);
  document.addEventListener('periodchange', load);                                                    // mes global: solo cambia algo si Inicio está en modo mes
  document.addEventListener('movementschange', function () { mark(['mov', 'acc', 'hist', 'sav']); });    // ingresos/gastos, saldos, histórico y ahorro
  document.addEventListener('interestschange', function () { mark(['mov', 'acc', 'calc', 'hist', 'sav']); });
  ['goalschange', 'estimateconditionschange', 'savingsretry'].forEach(function (n) { document.addEventListener(n, function () { mark(['sav']); }); });
  ['budgetschange', 'budgetalertsettingschange', 'budgetsretry'].forEach(function (n) { document.addEventListener(n, function () { mark(['bud']); }); });
  document.addEventListener('categorieschange', function () { mark(['mov', 'bud']); });                  // nombres de categoría
  document.addEventListener('recentretry', function () { mark(['mov']); });
  // Lo que del histórico depende de las cuentas: saldo y fecha iniciales y si está archivada (los movimientos ya avisan con «movementschange»)
  function rateSign(list) { return (list || []).map(function (a) { return [a.id, a.kind, a.isArchived, a.interestStart, a.conditions, JSON.stringify(a.rates || [])].join('|'); }).sort().join(';'); }
  function sign(list) { return (list || []).map(function (a) { return [a.id, a.openingBalance, a.openingDate, a.isArchived].join('|'); }).sort().join(';'); }
  document.addEventListener('accountschange', function (e) {
    var list = e.detail && e.detail.accounts;
    if (!list) { mark(['acc', 'hist']); return; }
    if (!st.accounts || sign(list) !== sign(st.accounts)) st.dirty.hist = true;
    if (!st.accounts || rateSign(list) !== rateSign(st.accounts)) st.dirty.sav = true;   // la estimación depende del tipo, el inicio y la remuneración
    st.accounts = list; st.dirty.acc = false; load();                                              // ya vienen cargadas: no se vuelven a pedir
  });
  document.addEventListener('worthretry', function () { mark(['hist']); });
  document.addEventListener('accountsretry', function () { mark(['acc']); });

  var go = window.Auth ? window.Auth.guard() : Promise.resolve({ ok: false });
  go.then(function (r) { if (r && r.ok) load(); });
})();
