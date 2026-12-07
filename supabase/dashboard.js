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

  function lib(name) { return global[name] || (typeof require === 'function' ? require('./' + { Savings: 'savings', AccountsOverview: 'overview' }[name] + '.js') : null); }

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

  var api = { cards: cards, parts: parts, money: money };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Dashboard = api;
})(typeof window !== 'undefined' ? window : globalThis);
