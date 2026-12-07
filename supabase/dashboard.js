/* Tarjetas principales del Dashboard (Inicio): window.Dashboard. Solo cálculo; no pinta nada ni accede a la red.
   Reutiliza las reglas ya establecidas, sin repetirlas:
   · Ingresos, gastos y ahorro del periodo → Savings.total (F7.1) sobre los movimientos del mes (Movements.load, libro account_ledger):
       – transferencias fuera (no son ingreso ni gasto); pendientes fuera; gastos con fecha futura (previstos) fuera;
       – intereses cobrados («Intereses bancarios» de un abono real o registrado a mano) DENTRO como ingreso;
       – abonos de intereses «calculados» por la web sin confirmar con el extracto: fuera; los intereses estimados nunca son movimientos.
   · Patrimonio total → AccountsOverview.summarize (F4.3): suma de los saldos ACTUALES (vista account_balances) de las cuentas activas.
       Los objetivos de ahorro son dinero reservado DENTRO de esas cuentas (F7.2): no se vuelven a sumar.
   · El patrimonio no depende del periodo: es el de hoy. */
(function (global) {
  'use strict';

  function lib(name) {
    return global[name] || (typeof require === 'function' ? require('./' + { Savings: 'savings', AccountsOverview: 'overview', Goals: 'goals', RemunerationSummary: 'remuneration-summary', Budgets: 'budgets', BudgetAlerts: 'budget-alerts' }[name] + '.js') : null);
  }

  /* items: movimientos del periodo (Movements.build); accounts: Accounts.list().data; todayIso: AAAA-MM-DD; calcIds: { movementId: true }. */
  function cards(items, accounts, todayIso, calcIds) {
    var per = lib('Savings').total(items || [], todayIso, calcIds || {});
    var sum = lib('AccountsOverview').summarize(accounts || []);
    return {
      income: per.income, expense: per.expense, saving: per.saving, interest: per.interest, rate: per.rate,
      count: per.count, transfers: per.transfers, transferred: per.transferred, pending: per.pending, future: per.future,
      calculated: per.calculated, calculatedAmount: per.calculatedAmount,
      worth: sum.total, activeAccounts: sum.active.length
    };
  }

  /* Formato monetario español: 1.234,56 € (punto de miles, coma decimal, espacio duro, signo menos tipográfico). */
  var NBSP = ' ';
  function parts(n) {
    var v = Math.round(Number(n) * 100) / 100, p = Math.abs(v).toFixed(2).split('.');
    return { neg: v < 0, int: p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.'), dec: p[1] };
  }
  function money(n) { var p = parts(n); return (p.neg ? '−' : '') + p.int + ',' + p.dec + NBSP + '€'; }

  /* Resumen de cuentas: solo las ACTIVAS (las archivadas no forman parte del patrimonio actual).
     Orden: primero las iniciales (Santander, Revolut, Trade Republic, según Accounts.initial) y después las demás por creación.
     Porcentaje = saldo ÷ patrimonio total (suma de los saldos activos, cada cuenta una vez, en céntimos). Si el patrimonio es 0 o negativo
     no hay porcentaje (null): no se divide. Un saldo negativo da un porcentaje negativo (resta del patrimonio). */
  function accountsSummary(accounts, initial) {
    var order = (initial || []).map(function (d) { return String(d.bank).trim().toLowerCase(); });
    var active = (accounts || []).filter(function (a) { return !a.isArchived; })
      .map(function (a, i) { var k = order.indexOf(String(a.bank || '').trim().toLowerCase()); return { a: a, k: k < 0 ? 99 : k, i: i }; })
      .sort(function (x, y) { return x.k - y.k || x.i - y.i; }).map(function (x) { return x.a; });
    var totalC = active.reduce(function (s, a) { return s + Math.round(Number(a.balance) * 100); }, 0);
    return {
      total: totalC / 100, count: active.length, archived: (accounts || []).length - active.length, hasShare: totalC > 0,
      rows: active.map(function (a) {
        var c = Math.round(Number(a.balance) * 100);
        return { id: a.id, name: a.name, bank: a.bank, kind: a.kind || null, balance: c / 100, share: totalC > 0 ? c / totalC * 100 : null };
      })
    };
  }

  /* Últimos movimientos: cómo se presenta cada uno (items de Movements.build).
     · Transferencia: una sola fila, con origen → destino, importe sin signo y tono neutro: no es ingreso ni gasto.
     · Intereses cobrados (ingreso con «Intereses bancarios»): «Ingreso por intereses», no un ingreso más.
     · calcIds: abonos de intereses calculados por la web sin confirmar con el extracto (se marcan como «Calculado»). */
  var KINDS = {
    ingreso:       { label: 'Ingreso',               sign: '+', tone: 'positive' },
    interes:       { label: 'Ingreso por intereses', sign: '+', tone: 'positive' },
    gasto:         { label: 'Gasto',                 sign: '−', tone: 'negative' },
    transferencia: { label: 'Transferencia',         sign: '',  tone: 'neutral' }
  };
  /* Últimos movimientos del periodo: los de items (Movements.build, ya del más reciente al más antiguo) con fecha dentro del periodo y ≤ hoy. */
  function recentInPeriod(items, P, limit) {
    return (items || []).filter(function (x) { return x.date >= P.from && x.date <= P.until; }).slice(0, limit);
  }
  /* Movimientos confirmados con fecha futura (gastos previstos, etc.) por cuenta: { accountId: € con signo }. El saldo actual
     (account_balances) ya los incluye; el histórico de saldos puede no llegar a ellos. items: Movements.build de todo el historial. */
  function futureByAccount(items, todayIso) {
    var c = {};
    function add(id, v) { if (id) c[id] = (c[id] || 0) + Math.round(v * 100); }
    (items || []).forEach(function (x) {
      if (x.pending || !(x.date > todayIso)) return;
      if (x.type === 'transferencia') { add(x.fromId, -x.amount); add(x.toId, x.amount); }
      else add(x.accountId, x.signed);
    });
    var out = {}; Object.keys(c).forEach(function (k) { if (c[k]) out[k] = c[k] / 100; });
    return out;
  }
  function recentKind(x) { return x.type === 'transferencia' ? 'transferencia' : x.type === 'gasto' ? 'gasto' : x.interest ? 'interes' : 'ingreso'; }
  function recentRow(x, calcIds) {
    var k = recentKind(x), m = KINDS[k];
    return {
      key: x.key, id: x.id, kind: k, label: m.label, tone: x.pending ? 'pending' : m.tone, date: x.date,
      title: x.description || (k === 'transferencia' ? 'Transferencia' : x.category || m.label),
      category: k === 'transferencia' ? null : x.category || null,
      account: k === 'transferencia' ? null : x.accountName, from: k === 'transferencia' ? x.fromName || '—' : null, to: k === 'transferencia' ? x.toName || '—' : null,
      amount: m.sign + money(x.amount), pending: !!x.pending, calculated: k === 'interes' && !!(x.id && calcIds && calcIds[x.id])
    };
  }

  /* Resumen de ahorros (Inicio). Solo combina cálculos de F7 y F6:
     · Ahorro acumulado = Savings.total de TODOS los movimientos (ingresos − gastos desde el primero; sin transferencias, pendientes, futuros
       ni abonos de intereses calculados). Es lo que has ahorrado, no dinero aparte: ya está dentro de los saldos de tus cuentas.
     · Objetivos: solo los ACTIVOS (status 'activo', alcanzados incluidos), con Goals.progress (conseguido = inicial + aportaciones − retiradas,
       nunca el saldo de las cuentas). «Asignado» = lo conseguido en ellos: es dinero reservado DENTRO de tus cuentas, no se suma a nada.
     · Intereses del PERIODO (o.P de DashPeriod), hasta hoy como mucho:
         – cobrados = intereses que han entrado como ingreso en el periodo (Savings.total(...).interest: abonos del banco y los registrados
           a mano con «Intereses bancarios»; sin los «calculados» sin confirmar). Es la misma cifra que la tarjeta de Ingresos.
           Desglose: los abonos del banco (RemunerationSummary.sum, con bruto) y lo registrado a mano sin detalle de abono;
         – generados = estimación del motor (InterestEstimate.estimate con RemunerationSummary.inputFor) del inicio del periodo a su fin o a hoy.
           No es dinero recibido y nunca se suma a lo cobrado.
     · El ahorro acumulado y los objetivos NO dependen del periodo.
     o = { items, calcIds, goals, contributions, paid, est: [{ account, data }], estimate (InterestEstimate.estimate), P, today } */
  function savingsSummary(o) {
    var today = o.today, S = lib('Savings'), G = lib('Goals'), R = lib('RemunerationSummary');
    var t = S.total(o.items || [], today, o.calcIds || {});
    var active = (o.goals || []).filter(function (g) { return g.status === 'activo'; });
    var goals = active.map(function (g) {
      var pr = G.progress(g, o.contributions || [], today);
      return { id: g.id, name: g.name, target: pr.target, achieved: pr.achieved, remaining: pr.remaining, excess: pr.excess, percent: pr.percent, bar: pr.bar, reached: pr.reached, targetDate: g.targetDate || null };
    });
    var assignedC = goals.reduce(function (sum, g) { return sum + Math.round(g.achieved * 100); }, 0);
    var P = o.P, until = P.until, paid = P.started ? (o.paid || []).filter(function (x) { return x.origin === R.ORIGIN_PAID && x.paidOn >= P.from && x.paidOn <= until; }) : [];
    var y = R.sum(paid), got = P.started ? S.total(S.between(o.items || [], P.from, until), today, o.calcIds || {}).interest : 0;
    var estC = 0, usable = 0, partial = false, failed = [];
    if (P.started) (o.est || []).forEach(function (e) {
      var r = e.data && o.estimate ? o.estimate(R.inputFor(e.account, e.data, P.from, until, today)) : null;
      if (!r || !r.ok || r.status === 'sin_datos') { failed.push(e.account.name); return; }
      usable++; estC += Math.round(r.gross * 100);
      if (r.status === 'parcial' || r.daysMissing > 0) partial = true;
    });
    return {
      accumulated: t.saving, firstMonth: S.firstMonth(o.items || [], today, o.calcIds || {}),
      goals: goals, assigned: assignedC / 100,
      paused: (o.goals || []).filter(function (g) { return g.status === 'pausado'; }).length,
      interest: { label: P.label, from: P.from, until: until, started: P.started, net: got, bankNet: y.net, manual: Math.max(0, Math.round((got - y.net) * 100) / 100),
        gross: y.gross, withholding: y.withholding, count: y.count,
        estimated: usable ? estC / 100 : null, estimatedPartial: partial, estimatedMissing: failed, remunerated: (o.est || []).length }
    };
  }

  /* Resumen de presupuestos (Inicio) para los meses del periodo (o.months: ['AAAA-MM', …]; un mes suelto con o.k). Reutiliza F9:
     · Gasto: Budgets.spent de cada mes (solo gastos reales: confirmados y con fecha ≤ hoy; sin transferencias, ingresos ni intereses).
     · Periodo de varios meses (año o personalizado): límite ACUMULADO = importe × meses del periodo en que el presupuesto se aplica
       (Budgets.covers), frente al gasto de esos mismos meses completos. Un presupuesto que no se aplica en ningún mes del periodo no sale.
     · Estado según los avisos configurados (BudgetAlerts.resolve + level, con la excepción de cada categoría), sobre lo acumulado:
         'excedido' (gastado > límite) · 'proximo' (se ha alcanzado algún aviso activo) · 'normal' · 'sin-limite'.
       No genera avisos: eso lo hace BudgetAlerts una sola vez por presupuesto, mes y umbral.
     · Principales: las categorías más comprometidas primero (excedidas, próximas y después por % consumido). */
  var RANK = { excedido: 0, proximo: 1, normal: 2, 'sin-limite': 3 };
  function budgetsSummary(o) {
    var B = lib('Budgets'), AL = lib('BudgetAlerts'), months = o.months || [o.k], names = {}, per = {}, sk = { pendiente: 0, futuro: 0 };
    (o.cats || []).forEach(function (c) { names[c.id] = c.name; });
    months.forEach(function (k) { var s = per[k] = B.spent(o.items || [], k, o.today); sk.pendiente += s.skipped.pendiente; sk.futuro += s.skipped.futuro; });
    /* Un destino (el total o una categoría) puede tener varios presupuestos en el periodo (uno cerrado y otro nuevo): se suman
       sus límites acumulados y su gasto en los meses que cubre cada uno, en una sola fila, con los avisos de ese destino. */
    var groups = {};
    (o.budgets || []).forEach(function (b) {
      if (b.scope !== 'total' && b.scope !== 'categoria') return;
      var ms = months.filter(function (k) { return B.covers(b, k); });
      if (!ms.length) return;
      var key = b.scope === 'total' ? 'total' : 'c:' + b.category_id, g = groups[key] = groups[key] || { b: b, limitC: 0, spentC: 0, months: 0, parts: 0 };
      g.parts++; g.months += ms.length; g.limitC += Math.round(Number(b.amount) * 100) * ms.length;
      ms.forEach(function (k) { g.spentC += Math.round((b.scope === 'total' ? per[k].total : per[k].byCat[b.category_id] || 0) * 100); });
    });
    function row(g) {
      var b = g.b, agg = { scope: b.scope, category_id: b.category_id, amount: g.limitC / 100 }, s = { total: g.spentC / 100, byCat: {} };
      s.byCat[b.category_id] = g.spentC / 100;
      var u = B.usage(agg, s), cfg = AL.resolve(o.settings || [], b), lv = AL.level(u, cfg);
      var state = u.state === 'sin-limite' ? 'sin-limite' : u.over ? 'excedido' : lv && lv.kind === 'aviso' ? 'proximo' : 'normal';
      return { id: b.id, scope: b.scope, categoryId: b.category_id || null, name: b.scope === 'total' ? 'Todos los gastos' : names[b.category_id] || 'Categoría', label: b.name || null,
        limit: u.limit, monthly: g.parts === 1 ? Number(b.amount) : null, months: g.months, of: months.length,
        spent: u.spent, remaining: u.remaining, excess: u.excess, pct: u.pct, bar: u.bar, state: state,
        threshold: state === 'proximo' ? lv.threshold : null, overAlertOff: u.over && !cfg.over };
    }
    var total = groups.total ? row(groups.total) : null;
    var cats = Object.keys(groups).filter(function (k) { return k !== 'total'; }).map(function (k) { return row(groups[k]); })
      .sort(function (a, b) { return RANK[a.state] - RANK[b.state] || (b.pct || 0) - (a.pct || 0); });
    var all = (total ? [total] : []).concat(cats), count = { excedido: 0, proximo: 0, normal: 0, 'sin-limite': 0 };
    all.forEach(function (r) { count[r.state]++; });
    return { months: months, k: months[months.length - 1], total: total, cats: cats, count: count, any: (o.budgets || []).length > 0, inMonth: all.length,
      skipped: sk, current: months.indexOf(String(o.today).slice(0, 7)) >= 0 };
  }

  var api = { cards: cards, accountsSummary: accountsSummary, recentKind: recentKind, recentRow: recentRow, recentInPeriod: recentInPeriod, futureByAccount: futureByAccount, savingsSummary: savingsSummary, budgetsSummary: budgetsSummary, parts: parts, money: money };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Dashboard = api;
})(typeof window !== 'undefined' ? window : globalThis);
