/* Avisos de presupuestos (F9.3): window.BudgetAlerts. Umbrales, detección, registro y contador del menú. No pinta la sección.
   · Umbrales: tres avisos con su % (de 1 a 99) y el aviso de «límite superado», cada uno activable. Se guardan en Supabase
     (budget_alert_settings): uno para el total, uno común a todas las categorías y, si se quiere, una excepción para una categoría.
     Sin nada guardado se usan 50 / 75 / 90 / superado, todos activos.
   · Detección: con el gasto real del mes (window.Budgets: sin transferencias entre cuentas, ingresos, intereses, pendientes ni futuros).
     Un aviso se alcanza cuando gastado ≥ límite × %; «superado» cuando gastado > límite.
   · Sin repeticiones: cada aviso se registra una vez por presupuesto, mes y umbral (budget_alert_log). Si el gasto baja y vuelve a subir,
     no se repite; en un mes nuevo se puede volver a activar. Solo se generan avisos del mes en curso.
   · Se comprueba al entrar y cada vez que cambian movimientos, presupuestos, categorías o umbrales. Si hay avisos nuevos: contador en el
     menú «Presupuestos» y un único mensaje breve que se cierra solo. No crea ni cambia movimientos, saldos ni presupuestos. */
(function (global) {
  'use strict';

  var DEFAULTS = { pct1: 50, pct2: 75, pct3: 90, on1: true, on2: true, on3: true, on_over: true };
  var TARGETS = { total: 'Presupuesto total', categorias: 'Todas las categorías', categoria: 'Categoría' };
  function cents(n) { return Math.round(Number(n) * 100); }

  /* Configuración que se aplica a un presupuesto: la excepción de su categoría, la común de categorías, la del total o la inicial.
     { levels: [{ pct, on }, ×3], over, source: 'propia' | 'comun' | 'total' | 'inicial', row } */
  function resolve(settings, b) {
    var rows = settings || [], row = null, source = 'inicial';
    if (b && b.scope === 'total') { row = rows.filter(function (s) { return s.target === 'total'; })[0] || null; if (row) source = 'total'; }
    else if (b) {
      row = rows.filter(function (s) { return s.target === 'categoria' && s.category_id === b.category_id; })[0] || null;
      if (row) source = 'propia';
      else { row = rows.filter(function (s) { return s.target === 'categorias'; })[0] || null; if (row) source = 'comun'; }
    }
    var v = row || DEFAULTS;
    return { levels: [{ pct: +v.pct1, on: !!v.on1 }, { pct: +v.pct2, on: !!v.on2 }, { pct: +v.pct3, on: !!v.on3 }], over: !!v.on_over, source: source, row: row };
  }

  /* Avisos alcanzados con un consumo u (de Budgets.usage): [{ kind: 'aviso', threshold }, …, { kind: 'superado', threshold: 100 }].
     Se compara en céntimos (gastado × 100 ≥ límite × %), sin redondeos. Sin límite válido: ninguno. */
  function reached(u, cfg) {
    var out = [];
    if (!u || !cfg) return out;
    var lim = cents(u.limit), sp = cents(u.spent);
    if (!(lim > 0)) return out;
    cfg.levels.forEach(function (l) { if (l.on && l.pct >= 1 && l.pct <= 99 && sp * 100 >= lim * l.pct) out.push({ kind: 'aviso', threshold: l.pct }); });
    if (cfg.over && sp > lim) out.push({ kind: 'superado', threshold: 100 });
    return out;
  }
  /* Indicador de la tarjeta: el aviso más alto alcanzado ahora (o null). */
  function level(u, cfg) { var r = reached(u, cfg); return r.length ? r[r.length - 1] : null; }
  function logKey(budgetId, month, kind, threshold) { return budgetId + '|' + String(month).slice(0, 7) + '|' + kind + '|' + threshold; }

  /* Avisos nuevos del mes k (los que se alcanzan ahora y no están registrados). Filas listas para guardar. */
  function evaluate(budgets, items, settings, log, k, todayIso) {
    var B = global.Budgets, s = B.spent(items, k, todayIso), seen = {}, out = [];
    (log || []).forEach(function (x) { seen[logKey(x.budget_id, x.month, x.kind, x.threshold)] = true; });
    (budgets || []).filter(function (b) { return B.covers(b, k); }).forEach(function (b) {
      var u = B.usage(b, s);
      reached(u, resolve(settings, b)).forEach(function (r) {
        if (seen[logKey(b.id, k, r.kind, r.threshold)]) return;
        out.push({ budget_id: b.id, month: B.firstDay(k), kind: r.kind, threshold: r.threshold, pct: u.pct, spent: u.spent, remaining: u.remaining });
      });
    });
    return out;
  }
  /* Lo más importante de un grupo de avisos nuevos, por presupuesto (el umbral más alto de cada uno), superados primero. */
  function headline(rows) {
    var by = {};
    (rows || []).forEach(function (r) { var c = by[r.budget_id]; if (!c || r.threshold > c.threshold) by[r.budget_id] = r; });
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.threshold - a.threshold; });
  }

  /* Formulario de umbrales. i: { pct1, pct2, pct3 (texto), on1, on2, on3, on_over } */
  function validate(i) {
    var errors = {}, v = { on1: !!i.on1, on2: !!i.on2, on3: !!i.on3, on_over: !!i.on_over };
    ['pct1', 'pct2', 'pct3'].forEach(function (k) {
      var t = String(i[k] == null ? '' : i[k]).trim().replace(/\s*%$/, '');
      if (!/^\d{1,2}$/.test(t) || +t < 1 || +t > 99) errors[k] = 'Un número entero del 1 al 99.'; else v[k] = +t;
    });
    if (!errors.pct1 && !errors.pct2 && v.pct2 <= v.pct1) errors.pct2 = 'Tiene que ser mayor que el primer aviso (' + v.pct1 + ' %).';
    if (!errors.pct2 && !errors.pct3 && v.pct3 <= v.pct2) errors.pct3 = 'Tiene que ser mayor que el segundo aviso (' + v.pct2 + ' %).';
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  var pure = { DEFAULTS: DEFAULTS, TARGETS: TARGETS, resolve: resolve, reached: reached, level: level, evaluate: evaluate, headline: headline, validate: validate, logKey: logKey };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.BudgetAlerts = pure; return; }

  /* ---------- Datos ---------- */
  var MSG = {
    red: 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    reglas: 'Los porcentajes tienen que ir del 1 al 99 y en orden creciente. No se ha guardado nada.',
    categoria: 'La categoría no existe o no es de gastos. No se ha guardado nada.',
    migracion: 'Falta ejecutar el SQL «F9.3-avisos-presupuestos» en Supabase. No se ha guardado nada.',
    generico: 'No se ha podido guardar. No se ha cambiado nada.'
  };
  function fail(e) {
    var m = String((e && e.message) || e || ''), code = (e && e.code) || '', net = false;
    try { net = !!(global.Supa && global.Supa.errorKind && global.Supa.errorKind(e) === 'conexion'); } catch (x) {}
    var message = net ? MSG.red : /ALERT_CATEGORY/.test(m) ? MSG.categoria : code === '23514' ? MSG.reglas : /PGRST20[45]|42P01|42703|permission denied/.test(m + ' ' + code) ? MSG.migracion : MSG.generico;
    return { ok: false, message: message, network: net, error: e };
  }
  function missingTable(e) { return /PGRST205|42P01|42703|PGRST204/.test(String(e && e.code)); }
  function db() { if (!global.Supa || !global.Supa.client) throw new Error('Supabase sin configurar'); return global.Supa.client; }
  var SET_COLS = 'id,target,category_id,pct1,pct2,pct3,on1,on2,on3,on_over,updated_at';
  var LOG_COLS = 'id,budget_id,month,kind,threshold,pct,spent,remaining,created_at,read_at';

  function listSettings() {
    return Promise.resolve().then(function () { return db().from('budget_alert_settings').select(SET_COLS); }).then(function (r) {
      if (r.error) return missingTable(r.error) ? { ok: true, data: [], missing: true } : fail(r.error);
      return { ok: true, data: r.data || [] };
    }).catch(fail);
  }
  /* Guarda los umbrales de un destino (crea o actualiza). */
  function saveSettings(target, categoryId, v, settings) {
    var row = (settings || []).filter(function (s) { return s.target === target && (s.category_id || null) === (categoryId || null); })[0];
    var vals = { pct1: v.pct1, pct2: v.pct2, pct3: v.pct3, on1: v.on1, on2: v.on2, on3: v.on3, on_over: v.on_over };
    return Promise.resolve().then(function () {
      return row ? db().from('budget_alert_settings').update(vals).eq('id', row.id).select(SET_COLS)
        : db().from('budget_alert_settings').insert(Object.assign({ target: target, category_id: categoryId || null }, vals)).select(SET_COLS);
    }).then(function (r) { return r.error ? fail(r.error) : { ok: true, row: (r.data || [])[0] }; }).catch(fail);
  }
  /* Quita la excepción de una categoría: vuelve a usar la común. */
  function removeOverride(id) {
    return Promise.resolve().then(function () { return db().from('budget_alert_settings').delete().eq('id', id).eq('target', 'categoria').select('id'); })
      .then(function (r) { return r.error ? fail(r.error) : { ok: true }; }).catch(fail);
  }
  /* Avisos registrados de un mes ('AAAA-MM'), los más recientes primero; sin mes: los no leídos. */
  function listLog(k) {
    return Promise.resolve().then(function () {
      var q = db().from('budget_alert_log').select(LOG_COLS);
      q = k ? q.eq('month', k + '-01') : q.is('read_at', null);
      return q.order('created_at', { ascending: false }).limit(500);
    }).then(function (r) {
      if (r.error) return missingTable(r.error) ? { ok: true, data: [], missing: true } : fail(r.error);
      return { ok: true, data: r.data || [] };
    }).catch(fail);
  }
  /* Registra avisos nuevos. Si otra pestaña ya los registró, no se duplican (devuelve solo los que se han guardado ahora). */
  function record(rows) {
    if (!rows.length) return Promise.resolve({ ok: true, data: [] });
    return Promise.resolve().then(function () {
      return db().from('budget_alert_log').upsert(rows, { onConflict: 'budget_id,month,kind,threshold', ignoreDuplicates: true }).select(LOG_COLS);
    }).then(function (r) { return r.error ? fail(r.error) : { ok: true, data: r.data || [] }; }).catch(fail);
  }
  function markRead() {
    return Promise.resolve().then(function () { return db().from('budget_alert_log').update({ read_at: new Date().toISOString() }).is('read_at', null).select('id'); })
      .then(function (r) { return r.error ? fail(r.error) : { ok: true, count: (r.data || []).length }; }).catch(fail);
  }

  /* ---------- Contador del menú ---------- */
  var unread = 0;
  function paintCount(n) {
    unread = n;
    var els = document.querySelectorAll('[data-nav="presupuestos"], #more-toggle');
    Array.prototype.forEach.call(els, function (a) {
      var c = a.querySelector('.nav__count');
      if (!n) { if (c) c.remove(); a.removeAttribute('data-alerts'); return; }
      if (!c) { c = document.createElement('span'); c.className = 'nav__count'; a.appendChild(c); }
      c.textContent = n > 99 ? '99+' : String(n);
      c.setAttribute('aria-label', n === 1 ? '1 aviso de presupuesto sin ver' : n + ' avisos de presupuesto sin ver');
      a.setAttribute('data-alerts', String(n));
    });
  }

  /* ---------- Comprobación ---------- */
  var running = null, again = false;
  function check(reason) {
    if (running) { again = true; return running; }
    running = run(reason).then(function (r) {
      running = null;
      if (again) { again = false; return check(reason); }
      return r;
    }, function () { running = null; return { ok: false }; });
    return running;
  }
  function run(reason) {
    var B = global.Budgets, M = global.Movements, A = global.Accounts;
    if (!B || !M || !A || !global.Supa || !global.Supa.client) return Promise.resolve({ ok: false });
    var today = A.today(), y = +today.slice(0, 4), m = +today.slice(5, 7) - 1, k = B.monthKey(y, m);
    return Promise.all([B.list(), listSettings(), listLog(k), M.load(y, m)]).then(function (r) {
      if (!r[0].ok || !r[1].ok || !r[2].ok || !r[3].ok || r[0].missing || r[2].missing) return { ok: false };
      var cats = r[3].categories || [], rows = evaluate(r[0].data, r[3].items, r[1].data, r[2].data, k, today);
      return record(rows).then(function (w) {
        if (!w.ok) return { ok: false };
        return listLog(null).then(function (u) {
          if (u.ok) paintCount(u.data.length);
          if (w.data.length) {
            toast(w.data, r[0].data, cats);
            document.dispatchEvent(new CustomEvent('budgetalertschange', { detail: { fresh: w.data, reason: reason } }));
          }
          return { ok: true, fresh: w.data };
        });
      });
    }).catch(function () { return { ok: false }; });
  }
  function fmt(n) { var p = Math.abs(n).toFixed(2).split('.'); return (n <= -0.005 ? '−' : '') + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + p[1] + ' €'; }
  function pctText(n) { return n == null ? '—' : Number(n).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' %'; }
  function nameOf(b, cats) {
    if (!b) return 'Presupuesto';
    if (b.scope === 'total') return 'Presupuesto total';
    var c = (cats || []).filter(function (x) { return x.id === b.category_id; })[0];
    return c ? c.name : 'Categoría';
  }
  /* Un único mensaje breve (se cierra solo) con lo más importante. */
  function toast(fresh, budgets, cats) {
    if (!global.UI || !global.UI.toast) return;
    var h = headline(fresh), top = h[0], b = budgets.filter(function (x) { return x.id === top.budget_id; })[0], over = top.kind === 'superado';
    var text = nameOf(b, cats) + ': ' + pctText(top.pct) + ' consumido, ' + (over ? 'exceso ' + fmt(-top.remaining) : 'quedan ' + fmt(top.remaining)) + '.' +
      (h.length > 1 ? ' Y ' + (h.length - 1) + (h.length === 2 ? ' aviso más' : ' avisos más') + ' en Presupuestos.' : '');
    global.UI.toast(over ? 'warning' : 'info', text, { title: over ? 'Presupuesto superado' : 'Aviso de presupuesto · ' + top.threshold + ' %', duration: 6000 });
  }

  function start() {
    var go = global.Auth ? global.Auth.guard() : Promise.resolve({ ok: false });
    go.then(function (r) { if (r.ok) check('inicio'); });
    ['movementschange', 'budgetschange', 'categorieschange', 'accountschange', 'budgetalertsettingschange'].forEach(function (ev) {
      document.addEventListener(ev, function () { check(ev); });
    });
  }

  global.BudgetAlerts = Object.assign({ listSettings: listSettings, saveSettings: saveSettings, removeOverride: removeOverride, listLog: listLog, record: record,
    markRead: function () { return markRead().then(function (r) { if (r.ok) paintCount(0); return r; }); }, check: check, unread: function () { return unread; }, MSG: MSG }, pure);
  if (typeof document !== 'undefined') start();
})(typeof window !== 'undefined' ? window : globalThis);
