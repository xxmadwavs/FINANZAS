/* Tipos de movimiento (F5.1): window.Movements. Reglas y acceso a datos; no pinta nada.
   Tres tipos principales:
     · Ingreso        → movements.type = 'ingreso'. Aumenta el saldo de su cuenta.
     · Gasto          → movements.type = 'gasto'.   Reduce el saldo de su cuenta.
     · Transferencia  → fila de transfers (origen ≠ destino). Mueve dinero entre dos cuentas: NO es ingreso ni gasto.
   Transferencias (F5.5): formulario propio (transfers-ui.js). Una transferencia es UNA fila de transfers con origen, destino, importe, fecha y
     descripción opcional; la vista account_ledger la reparte en dos patas (−importe en el origen, +importe en el destino) que comparten source_id.
     Nunca se guarda como un gasto más un ingreso, y totals() la deja fuera de los ingresos y los gastos.
   Intereses bancarios: son un INGRESO con la categoría «Intereses bancarios» (categories.kind = 'ingreso').
     No es un cuarto tipo y no se escribe nunca type = 'interes'. Si la base de datos ya tiene filas antiguas con type = 'interes',
     se leen como ingresos con la marca de intereses.
   No crea tablas ni columnas: usa movements, transfers, categories y la vista account_ledger, que ya existen.
   user_id se envía con el de la sesión; la política RLS «solo el propietario» solo admite filas propias.
   Ninguna función de acceso a datos lanza: devuelve { ok, … } con el mensaje en español. */
(function (global) {
  'use strict';

  var INTEREST_CATEGORY = 'Intereses bancarios';
  var INTEREST_OPTION = '__intereses__';          // valor del selector cuando la categoría aún no existe: se crea al guardar
  var PAGE = 1000, MAX_PAGES = 30;
  var LEDGER_COLS = 'account_id,occurred_on,kind,signed_amount,status,category_id,source,source_id,description';
  var DESC_MAX = 200, NOTES_MAX = 1000;

  var TYPES = Object.freeze({
    ingreso:       Object.freeze({ label: 'Ingreso',       plural: 'Ingresos',       sign: 1 }),
    gasto:         Object.freeze({ label: 'Gasto',         plural: 'Gastos',         sign: -1 }),
    transferencia: Object.freeze({ label: 'Transferencia', plural: 'Transferencias', sign: 0 })
  });
  var ORDER = Object.freeze(['ingreso', 'gasto', 'transferencia']);
  var FORM_TYPES = Object.freeze(['ingreso', 'gasto']);   // «Nuevo movimiento»: la transferencia tiene su propio formulario

  var MSG = {
    sinConfigurar: 'La conexión con Supabase no está configurada.',
    red:           'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    generico:      'No se ha podido completar la acción. Inténtalo de nuevo.',
    permiso:       'No tienes permiso para hacer esto. Vuelve a iniciar sesión.',
    sesion:        'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    faltaDato:     'La base de datos exige un dato que falta (por ejemplo, la categoría). No se ha guardado nada.',
    noExiste:      'La cuenta o la categoría elegida ya no existe. Recarga la página e inténtalo de nuevo.',
    reglas:        'Los datos no cumplen las reglas de la base de datos (importe mayor que 0, cuentas distintas…). No se ha guardado nada.',
    tabla:         'Falta una tabla o vista en Supabase (movements, transfers, categories o account_ledger).',
    descripcion:   'La base de datos exige descripción en las transferencias. Ejecuta el SQL «F5.5-transferencias» en Supabase. No se ha guardado nada.',
    notas:         'Falta una actualización de la base de datos (columna notes en movements). Ejecuta el SQL «F5.2-notas-ingresos» en Supabase. No se ha guardado nada.',
    carga:         'No se han podido cargar los movimientos.',
    sinConexionTransfer: 'Sin conexión no se pueden registrar transferencias. Inténtalo cuando vuelva la conexión.',
    sinConexionCambio:   'Sin conexión no se pueden modificar ni eliminar movimientos guardados. Inténtalo cuando vuelva la conexión.',
    noEncontrado:  'No se ha podido modificar: el movimiento ya no existe o no tienes permiso. Recarga la página e inténtalo de nuevo.',
    intereses:     'Este ingreso es un abono de intereses. El importe, la cuenta, la fecha, el estado y la categoría se corrigen desde la ficha de la cuenta (Intereses abonados → Editar), para que el abono y el ingreso no se separen. No se ha guardado nada.',
    categoriaTipo: 'Esa categoría es del otro grupo: un ingreso solo puede llevar una categoría de ingresos y un gasto, una de gastos. No se ha guardado nada.',
    categoriaNo:   'La categoría elegida ya no existe. Recarga la página e inténtalo de nuevo. No se ha guardado nada.',
    noEliminado:   'No se ha podido eliminar: el movimiento ya no existe o la base de datos no permite borrarlo (falta la política DELETE en Supabase). No se ha borrado nada.'
  };

  /* ---------- Lógica pura (se puede probar sin navegador) ---------- */
  function round2(n) { return Math.round(n * 100) / 100; }
  function fold(s) { return String(s == null ? '' : s).trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  function isInterestName(name) { return fold(name) === fold(INTEREST_CATEGORY); }

  /* Tipo de un apunte de account_ledger. La dirección de una transferencia sale del signo del importe.
     Devuelve { type, direction ('in'|'out'|null), interest, pending }. */
  function classify(row, catName) {
    var k = String(row.kind || '').toLowerCase(), amt = Number(row.signed_amount) || 0, type, direction = null;
    if (/^transf/.test(k)) { type = 'transferencia'; direction = amt < 0 ? 'out' : 'in'; }
    else if (k === 'gasto') type = 'gasto';
    else if (k === 'ingreso' || k === 'interes') type = 'ingreso';
    else type = amt < 0 ? 'gasto' : 'ingreso';
    return {
      type: type, direction: direction,
      interest: type === 'ingreso' && (k === 'interes' || isInterestName(catName)),
      pending: /pend/i.test(String(row.status || ''))
    };
  }

  /* Efecto sobre el saldo de UNA cuenta. amount es siempre positivo (la tabla exige amount > 0).
     En una transferencia cada cuenta recibe su pata: 'out' resta en el origen, 'in' suma en el destino. */
  function signedAmount(type, amount, direction) {
    var a = Math.abs(Number(amount));
    if (type === 'ingreso') return a;
    if (type === 'gasto') return -a;
    if (type === 'transferencia') return direction === 'out' ? -a : a;
    return null;
  }

  /* Valida el formulario. i: { type, amount, date, description, accountId, fromId, toId, categoryId, notes, requestId }.
     notes se usa en ingresos y gastos, no en transferencias (notas opcionales). requestId = token del envío para no guardarlo dos veces (todos los tipos).
     Transferencia: descripción opcional; solo admite cuentas de accountIds (las activas), distintas entre sí, y no admite fecha futura.
     accountIds: ids de las cuentas activas. Devuelve { ok, errors, values }. */
  function validate(i, accountIds) {
    var A = global.Accounts, errors = {}, v = {}, ids = accountIds || [];
    v.type = TYPES[i.type] ? i.type : null;
    if (!v.type) errors.type = 'Elige el tipo de movimiento.';

    var a = A.parseAmount(i.amount);
    if (a.error === 'empty') errors.amount = 'Introduce el importe.';
    else if (a.error === 'format') errors.amount = 'Introduce un importe válido, por ejemplo 64,20.';
    else if (a.error === 'range') errors.amount = 'El importe es demasiado grande.';
    else if (a.value <= 0) errors.amount = 'El importe debe ser mayor que 0. El tipo (ingreso o gasto) ya indica el sentido.';
    else v.amount = a.value;

    var d = A.parseDate(i.date, v.type === 'gasto');   // solo los gastos pueden tener fecha futura (gastos previstos)
    if (d.error === 'future') errors.date = 'La fecha no puede ser futura.';
    else if (d.error) errors.date = 'Introduce una fecha válida.';
    else v.date = d.value;

    var desc = String(i.description || '').trim();
    if (!desc && v.type === 'transferencia') v.description = null;   // en una transferencia la descripción es opcional
    else if (!desc) errors.description = 'Introduce una descripción.';
    else if (desc.length > DESC_MAX) errors.description = 'Máximo ' + DESC_MAX + ' caracteres.';
    else v.description = desc;

    if (v.type === 'transferencia') {
      if (ids.indexOf(i.fromId) < 0) errors.fromId = 'Elige la cuenta de origen.';
      if (ids.indexOf(i.toId) < 0) errors.toId = 'Elige la cuenta de destino.';
      if (!errors.fromId && !errors.toId && i.fromId === i.toId) errors.toId = 'El origen y el destino deben ser cuentas distintas.';
      v.fromId = i.fromId; v.toId = i.toId;
      v.requestId = i.requestId || null;
    } else if (v.type) {
      if (ids.indexOf(i.accountId) < 0) errors.accountId = 'Elige la cuenta.';
      v.accountId = i.accountId;
      v.categoryId = i.categoryId || null;   // opcional; INTEREST_OPTION se resuelve al guardar
      var notes = String(i.notes || '').trim();   // ingresos y gastos
      if (notes.length > NOTES_MAX) errors.notes = 'Máximo ' + NOTES_MAX + ' caracteres.';
      else v.notes = notes || null;
      v.requestId = i.requestId || null;
    }
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  /* Fila que se inserta y en qué tabla. categoryId ya debe ser un id real (o null). */
  function buildInsert(v, userId) {
    if (v.type === 'transferencia') {
      return { table: 'transfers', row: { user_id: userId, from_account_id: v.fromId, to_account_id: v.toId, amount: v.amount, occurred_on: v.date, description: v.description || null } };
    }
    var row = { user_id: userId, account_id: v.accountId, occurred_on: v.date, type: v.type, amount: v.amount, status: 'confirmado', category_id: v.categoryId || null, description: v.description };
    if (v.id) row.id = v.id;   // id creado en el dispositivo (UUID): si el mismo envío llega dos veces, la clave primaria impide otra fila
    if (v.notes) row.notes = v.notes;   // solo si se rellena: sin notas no hace falta la columna
    return { table: 'movements', row: row };
  }

  /* Cambios al modificar (v viene de validate / validateTransfer). El tipo, el estado y el propietario NO se tocan: un gasto sigue siendo gasto
     y una transferencia sigue siendo una sola fila. opts.clearNotes: la columna notes existe, así que se puede vaciar. */
  function buildUpdate(v, opts) {
    if (v.type === 'transferencia') {
      return { table: 'transfers', row: { from_account_id: v.fromId, to_account_id: v.toId, amount: v.amount, occurred_on: v.date, description: v.description || null } };
    }
    var row = { account_id: v.accountId, occurred_on: v.date, amount: v.amount, category_id: v.categoryId || null, description: v.description };
    if (v.notes || (opts && opts.clearNotes)) row.notes = v.notes || null;
    return { table: 'movements', row: row };
  }

  // Quita apuntes repetidos de verdad (misma cuenta, origen, tipo, importe y día).
  function dedupe(rows) {
    var seen = {};
    return rows.filter(function (r) {
      if (!r.source_id) return true;
      var key = [r.account_id, r.source, r.source_id, r.kind, r.signed_amount, r.occurred_on].join('|');
      if (seen[key]) return false;
      seen[key] = true; return true;
    });
  }

  /* Convierte los apuntes del libro (una pata por cuenta) en movimientos para mostrar: una fila por movimiento y UNA por transferencia.
     cats: [{id,name}], accounts: [{id,name}]. */
  function build(rows, cats, accounts) {
    var cat = {}, acc = {}, items = [], transfers = {};
    (cats || []).forEach(function (c) { cat[c.id] = c.name; });
    (accounts || []).forEach(function (a) { acc[a.id] = a.name; });
    dedupe(rows || []).forEach(function (r, n) {
      var catName = r.category_id ? cat[r.category_id] || null : null, c = classify(r, catName), amount = Math.abs(Number(r.signed_amount) || 0);
      if (c.type === 'transferencia') {
        var key = r.source_id || ('x' + n), t = transfers[key];
        if (!t) {
          t = transfers[key] = { key: 'transfer:' + key, id: r.source_id || null, fromId: null, toId: null, type: 'transferencia', direction: null, interest: false, pending: c.pending, date: r.occurred_on,
            description: r.description || '', category: null, amount: round2(amount), fromName: null, toName: null, accountName: null };
          items.push(t);
        }
        if (c.direction === 'out') { t.fromId = r.account_id; t.fromName = acc[r.account_id] || 'Cuenta desconocida'; }
        else { t.toId = r.account_id; t.toName = acc[r.account_id] || 'Cuenta desconocida'; }
        return;
      }
      items.push({ key: 'movement:' + (r.source_id || ('x' + n)), id: r.source_id || null, accountId: r.account_id, type: c.type, direction: null, interest: c.interest, pending: c.pending, date: r.occurred_on,
        description: r.description || '', category: catName, categoryId: r.category_id || null, amount: round2(amount), signed: round2(signedAmount(c.type, amount)), accountName: acc[r.account_id] || 'Cuenta desconocida' });
    });
    return items.map(function (x, i) { x.i = i; return x; }).sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : a.i - b.i; });
  }

  // Gasto previsto = gasto con fecha posterior a hoy. Total y número de los previstos de una lista (solo lo que el usuario ha registrado).
  function isPlanned(item, todayIso) { return item.type === 'gasto' && item.date > todayIso; }
  function plannedTotal(items, todayIso) {
    var list = (items || []).filter(function (x) { return isPlanned(x, todayIso); });
    return { count: list.length, total: round2(list.reduce(function (s, x) { return s + x.amount; }, 0)) };
  }

  /* Totales de una lista de movimientos (resultado de build). REGLA: las transferencias no son ingresos ni gastos, así que no entran
     en ingresos, gastos ni balance; solo se cuentan aparte (transferred) para poder mostrarlas. Los pendientes no suman en nada. */
  function totals(items) {
    var t = { income: 0, expense: 0, net: 0, transferred: 0, transfers: 0, pending: 0 };
    (items || []).forEach(function (x) {
      if (x.pending) { t.pending++; return; }
      if (x.type === 'transferencia') { t.transferred += x.amount; t.transfers++; return; }
      if (x.type === 'ingreso') t.income += x.amount; else if (x.type === 'gasto') t.expense += x.amount;
    });
    t.income = round2(t.income); t.expense = round2(t.expense); t.transferred = round2(t.transferred); t.net = round2(t.income - t.expense);
    return t;
  }

  function matches(item, filter) { return !filter || filter === 'all' || item.type === filter; }

  // Opciones del selector de categoría para un tipo. Para ingresos siempre aparece «Intereses bancarios» (si aún no existe se crea al guardar).
  function categoryOptions(cats, type) {
    var list = (cats || []).filter(function (c) { return c.kind === type; });
    if (type === 'ingreso' && !list.some(function (c) { return isInterestName(c.name); })) list = list.concat([{ id: INTEREST_OPTION, name: INTEREST_CATEGORY, kind: 'ingreso' }]);
    return list.sort(function (a, b) { return fold(a.name) < fold(b.name) ? -1 : 1; });
  }

  // Rango del mes (AAAA-MM-DD) para un periodo { year, month (0-11) }
  function monthRange(year, month) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    var last = new Date(year, month + 1, 0).getDate();
    return { from: year + '-' + p(month + 1) + '-01', to: year + '-' + p(month + 1) + '-' + p(last) };
  }

  // Formulario de transferencia: i = { fromId, toId, amount, date, description, requestId }; activeIds = ids de las cuentas activas.
  function validateTransfer(i, activeIds) { return validate(Object.assign({}, i, { type: 'transferencia' }), activeIds); }


  /* ---------- Filtros del historial (lógica pura) ---------- */
  /* raw = lo que guarda App.filters: { desde, hasta, tipo, cuenta, categoria, min, max, texto } (textos tal y como se escriben).
     Devuelve { values, errors }: values = { from, to, type, accountId, categoryId, min, max, text } con solo lo válido
     (un campo con error no se aplica) y errors = { from, to, min, max } con el mensaje en español. */
  function parseFilters(raw) {
    var A = global.Accounts, r = raw || {}, errors = {}, v = { from: null, to: null, type: TYPES[r.tipo] ? r.tipo : null, accountId: r.cuenta || null, categoryId: r.categoria || null, min: null, max: null, text: String(r.texto || '').trim() };
    function date(txt, key) {
      if (!txt) return;
      var d = A.parseDate(txt, true);   // también fechas futuras: hay gastos previstos
      if (d.error) errors[key] = 'Introduce una fecha válida.'; else v[key] = d.value;
    }
    function amount(txt, key) {
      if (txt == null || String(txt).trim() === '') return;
      var a = A.parseAmount(txt);
      if (a.error === 'range') errors[key] = 'El importe es demasiado grande.';
      else if (a.error) errors[key] = 'Introduce un importe válido, por ejemplo 64,20.';
      else if (a.value < 0) errors[key] = 'El importe no puede ser negativo.';
      else v[key] = a.value;
    }
    date(r.desde, 'from'); date(r.hasta, 'to');
    if (v.from && v.to && v.from > v.to) { errors.to = 'La fecha final no puede ser anterior a la inicial.'; v.to = null; }
    amount(r.min, 'min'); amount(r.max, 'max');
    if (v.min != null && v.max != null && v.min > v.max) { errors.max = 'El máximo no puede ser menor que el mínimo.'; v.max = null; }
    return { values: v, errors: errors };
  }

  /* Quita de los filtros lo que ya no cuadra con las cuentas y categorías del usuario: una cuenta o categoría que no existe (o no es suya),
     y una categoría que no corresponde al tipo elegido (las transferencias no tienen categoría). */
  function reconcileFilters(f, accounts, cats) {
    var v = Object.assign({}, f);
    if (v.accountId && !(accounts || []).some(function (a) { return a.id === v.accountId; })) v.accountId = null;
    if (v.categoryId) {
      var c = (cats || []).filter(function (x) { return x.id === v.categoryId; })[0];
      if (!c || v.type === 'transferencia' || (v.type && c.kind !== v.type)) v.categoryId = null;
    }
    return v;
  }

  // Categorías que se pueden elegir como filtro según el tipo: solo las de ese tipo; ninguna para las transferencias; con «Todos», las de ingresos y las de gastos.
  function filterCategories(cats, type) {
    if (type === 'transferencia') return [];
    return (cats || []).filter(function (c) { return (c.kind === 'ingreso' || c.kind === 'gasto') && (!type || c.kind === type); })
      .sort(function (a, b) { return fold(a.name) < fold(b.name) ? -1 : fold(a.name) > fold(b.name) ? 1 : 0; });
  }

  /* Aplica los filtros que Supabase puede resolver (fechas, cuenta, categoría, tipo e importe) a una consulta de account_ledger.
     Siempre limita a las cuentas del usuario (ownIds). El importe se compara en valor absoluto: gastos y patas de transferencia son negativos. */
  function applyFilters(q, f, ownIds) {
    if (f.from) q = q.gte('occurred_on', f.from);
    if (f.to) q = q.lte('occurred_on', f.to);
    q = f.accountId ? q.eq('account_id', f.accountId) : q.in('account_id', ownIds);
    if (f.categoryId) q = q.eq('category_id', f.categoryId);
    if (f.type === 'ingreso') q = q.in('kind', ['ingreso', 'interes']);
    else if (f.type === 'gasto') q = q.eq('kind', 'gasto');
    else if (f.type === 'transferencia') q = q.ilike('kind', 'transf%');
    var lo = f.min, hi = f.max;
    if (lo != null && hi != null) q = q.or('and(signed_amount.gte.' + lo + ',signed_amount.lte.' + hi + '),and(signed_amount.lte.' + (-lo) + ',signed_amount.gte.' + (-hi) + ')');
    else if (lo != null) q = q.or('signed_amount.gte.' + lo + ',signed_amount.lte.' + (-lo));
    else if (hi != null) q = q.gte('signed_amount', -hi).lte('signed_amount', hi);
    return q;
  }

  /* Búsqueda de texto sobre los movimientos ya cargados (sin distinguir mayúsculas ni tildes). Todas las palabras deben aparecer en alguno de estos datos:
     descripción, categoría, cuenta (en una transferencia, origen y destino), importe (64,20 · 64.20 · 1.250,40) y fecha (AAAA-MM-DD · DD/MM/AAAA). */
  function haystack(x) {
    var p = String(x.date || '').split('-'), plain = (Math.abs(x.amount) || 0).toFixed(2), es = plain.replace('.', ',');
    return fold([x.description, x.category, x.accountName, x.fromName, x.toName, plain, es, es.replace(/\B(?=(\d{3})+(?!\d))/g, '.'), x.date, p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : ''].join(' '));
  }
  function search(items, text) {
    var terms = fold(text).split(/\s+/).filter(Boolean);
    if (!terms.length) return items;
    return (items || []).filter(function (x) { var h = haystack(x); return terms.every(function (t) { return h.indexOf(t) >= 0; }); });
  }

  var pure = { TYPES: TYPES, ORDER: ORDER, FORM_TYPES: FORM_TYPES, validateTransfer: validateTransfer, totals: totals, buildUpdate: buildUpdate, INTEREST_CATEGORY: INTEREST_CATEGORY, INTEREST_OPTION: INTEREST_OPTION, classify: classify, signedAmount: signedAmount,
    validate: validate, buildInsert: buildInsert, dedupe: dedupe, build: build, isPlanned: isPlanned, plannedTotal: plannedTotal, matches: matches, categoryOptions: categoryOptions, monthRange: monthRange, isInterestName: isInterestName,
    parseFilters: parseFilters, reconcileFilters: reconcileFilters, filterCategories: filterCategories, applyFilters: applyFilters, search: search };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.Movements = pure; return; }

  /* ---------- Errores y acceso a datos ---------- */
  function fail(err) {
    var code = (err && err.code) || '', m = String((err && err.message) || err || ''), Supa = global.Supa, network = false, message;
    try { network = !!(Supa && Supa.errorKind && Supa.errorKind(err) === 'conexion'); } catch (e) {}
    if (code === 'SUPA_NO_CONFIG') message = MSG.sinConfigurar;
    else if (/INTEREST_LINKED_MOVEMENT/.test(m)) message = MSG.intereses;
    else if (/CATEGORY_KIND_MISMATCH/.test(m)) message = MSG.categoriaTipo;
    else if (/CATEGORY_NOT_FOUND/.test(m)) message = MSG.categoriaNo;
    else if (network) message = MSG.red;
    else if ((code === 'PGRST204' || code === '42703') && /notes/i.test(m)) message = MSG.notas;
    else if (code === '23502') message = /description/i.test(m) ? MSG.descripcion : MSG.faltaDato;
    else if (code === '23503') message = MSG.noExiste;
    else if (code === '23514') message = MSG.reglas;
    else if (code === '42501' || /row-level security/i.test(m)) message = MSG.permiso;
    else if (code === 'PGRST301' || /jwt/i.test(m)) message = MSG.sesion;
    else if (code === 'PGRST205' || code === '42P01') message = MSG.tabla;
    else message = MSG.generico;
    return { ok: false, message: message, code: code, network: network, error: err };
  }
  function run(fn) { return Promise.resolve().then(fn).catch(fail); }
  function db() {
    if (!global.Supa || !global.Supa.client) { var e = new Error(MSG.sinConfigurar); e.code = 'SUPA_NO_CONFIG'; throw e; }
    return global.Supa.client;
  }
  function pages(build) {
    var rows = [];
    function go(n) { return build().range(n * PAGE, n * PAGE + PAGE - 1).then(function (r) { if (r.error) throw r.error; rows = rows.concat(r.data || []); if ((r.data || []).length === PAGE && n + 1 < MAX_PAGES) return go(n + 1); }); }
    return go(0).then(function () { return rows; });
  }

  /* Otra pata de cada transferencia que aparece con una sola pata (al filtrar por cuenta solo llega la de esa cuenta): hace falta para mostrar origen y destino. */
  function otherLegs(c, rows, ownIds) {
    var legs = {}, ids = [];
    rows.forEach(function (r) { if (r.source_id && /^transf/i.test(String(r.kind || ''))) legs[r.source_id] = (legs[r.source_id] || 0) + 1; });
    Object.keys(legs).forEach(function (id) { if (legs[id] < 2) ids.push(id); });
    var parts = [];
    for (var i = 0; i < ids.length; i += 50) parts.push(ids.slice(i, i + 50));
    return Promise.all(parts.map(function (part) {
      return c.from('account_ledger').select(LEDGER_COLS).in('source_id', part).in('account_id', ownIds).then(function (r) { if (r.error) throw r.error; return r.data || []; });
    })).then(function (lists) { return [].concat.apply([], lists); });
  }

  /* Historial con filtros (f viene de parseFilters + el periodo ya resuelto en from / to). Primero las cuentas y categorías del usuario (RLS) y luego
     el libro, limitado a esas cuentas. Devuelve además `filters`: los filtros que de verdad se han aplicado (sin cuentas ni categorías que ya no existen). */
  function loadFiltered(f) {
    var c = db();
    return ensureCategories().then(function () { return Promise.all([
      c.from('categories').select('*').order('name', { ascending: true }),
      c.from('accounts').select('id,name,bank,is_archived').order('created_at', { ascending: true })
    ]).then(function (res) {
      if (res[0].error) throw res[0].error;
      if (res[1].error) throw res[1].error;
      var cats = res[0].data || [], accounts = (res[1].data || []).map(function (a) { return { id: a.id, name: a.name, bank: a.bank, isArchived: !!a.is_archived }; });
      var ids = accounts.map(function (a) { return a.id; }), clean = reconcileFilters(f, accounts, cats);
      if (!ids.length) return { ok: true, items: [], accounts: accounts, categories: cats, filters: clean };
      return pages(function () {
        return applyFilters(c.from('account_ledger').select(LEDGER_COLS), clean, ids).order('occurred_on', { ascending: false }).order('source_id', { ascending: true });
      }).then(function (rows) {
        return clean.accountId ? otherLegs(c, rows, ids).then(function (more) { return rows.concat(more); }) : rows;
      }).then(function (rows) { return { ok: true, items: build(rows, cats, accounts), accounts: accounts, categories: cats, filters: clean }; });
    }); });
  }
  // F8.1 · Categorías iniciales del usuario (solo las que falten). Si falla o falta el SQL, se sigue con las que haya.
  function ensureCategories() { return global.Categories && global.Categories.ensure ? global.Categories.ensure() : Promise.resolve(); }

  /* Movimientos de un mes (o, con opts.all, de TODO el historial del usuario) + cuentas y categorías para el formulario.
     Siempre del más reciente al más antiguo. { ok, items, accounts, categories }
     Con opts.filters ({ from, to, type, accountId, categoryId, min, max }) se consulta con esos filtros y se añade `filters` (los aplicados). */
  function load(year, month, opts) {
    return run(function () {
      if (opts && opts.filters) return loadFiltered(opts.filters);
      var c = db(), all = !!(opts && opts.all), r = all ? null : monthRange(year, month);
      return ensureCategories().then(function () { return Promise.all([
        pages(function () {
          var q = c.from('account_ledger').select(LEDGER_COLS);
          if (r) q = q.gte('occurred_on', r.from).lte('occurred_on', r.to);
          return q.order('occurred_on', { ascending: false }).order('source_id', { ascending: true });
        }),
        c.from('categories').select('*').order('name', { ascending: true }),
        c.from('accounts').select('id,name,bank,is_archived').order('created_at', { ascending: true })
      ]).then(function (res) {
        if (res[1].error) throw res[1].error;
        if (res[2].error) throw res[2].error;
        var cats = res[1].data || [], accounts = (res[2].data || []).map(function (a) { return { id: a.id, name: a.name, bank: a.bank, isArchived: !!a.is_archived }; });
        return { ok: true, items: build(res[0], cats, accounts), accounts: accounts, categories: cats };
      }); });
    });
  }

  // «Intereses bancarios» del usuario: la busca (sin distinguir mayúsculas ni tildes) y, solo si no existe, la crea como categoría de ingresos.
  function ensureInterestCategory(userId) {
    var c = db();
    return c.from('categories').select('id,name').eq('kind', 'ingreso').then(function (r) {
      if (r.error) throw r.error;
      var found = (r.data || []).filter(function (x) { return isInterestName(x.name); })[0];
      if (found) return found.id;
      return c.from('categories').insert({ user_id: userId, name: INTEREST_CATEGORY, kind: 'ingreso' }).select('id').single().then(function (n) {
        if (n.error) throw n.error;
        return n.data.id;
      });
    });
  }

  /* Guarda un movimiento o una transferencia (values viene de validate). Es una sola fila, así que es atómico:
     una transferencia es una fila de transfers, no dos movimientos sueltos. */
  function send(values) {
    return run(function () {
      var Auth = global.Auth;
      if (!Auth) { var e = new Error(MSG.sesion); e.code = 'PGRST301'; throw e; }
      return Auth.getSession().then(function (s) {
        if (!s.ok || !s.user) { var er = new Error(MSG.sesion); er.code = 'PGRST301'; throw er; }
        var uid = s.user.id, v = Object.assign({}, values);
        var cat = v.type !== 'transferencia' && v.categoryId === INTEREST_OPTION ? ensureInterestCategory(uid) : Promise.resolve(v.categoryId || null);
        return cat.then(function (categoryId) {
          v.categoryId = categoryId;
          var ins = buildInsert(v, uid);
          return db().from(ins.table).insert(ins.row).select('id').single().then(function (r) {
            if (r.error) throw r.error;
            return { ok: true, id: r.data.id, table: ins.table };
          });
        });
      });
    });
  }

  /* Envío con token (values.requestId, ingresos, gastos y transferencias): mientras un envío está en curso, o ya se guardó bien, repetir el mismo token
     devuelve ese mismo resultado y NO inserta otra fila (doble clic, doble Intro, reenvío del formulario). Si falló, el token se libera y se puede reintentar.
     Sin conexión (modo sin conexión, supabase/cola.js): un ingreso o un gasto nuevo lleva SIEMPRE un id UUID creado aquí. Si el envío falla por red,
     se guarda en la cola de este dispositivo con ese MISMO id y se enviará al volver la conexión: si el primer envío sí llegó a Supabase,
     el reenvío choca con la clave primaria y se comprueba en vez de duplicar. Las transferencias y los cambios necesitan conexión. */
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  function newId() {
    if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID();
    var b = new Uint8Array(16);
    if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(b); else for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function sendOrQueue(values) {
    var v = Object.assign({}, values), movement = v.type === 'ingreso' || v.type === 'gasto';
    if (movement && !v.id) v.id = UUID.test(String(v.requestId || '')) ? v.requestId : newId();
    if (!movement && global.navigator && global.navigator.onLine === false) return Promise.resolve({ ok: false, network: true, message: MSG.sinConexionTransfer });
    return send(v).then(function (r) {
      if (!r.ok && r.network && !movement) return Object.assign({}, r, { message: MSG.sinConexionTransfer });
      if (r.ok || !r.network || !movement || !global.SyncQueue || !global.SyncQueue.available) return r;
      return global.SyncQueue.enqueue(v).then(function (q) { return q.ok ? { ok: true, queued: true, id: v.id } : r; }, function () { return r; });
    });
  }
  var sent = {};
  function create(values) {
    var k = values && values.requestId;
    if (!k) return sendOrQueue(values);
    if (sent[k]) return sent[k];
    var p = sent[k] = sendOrQueue(values);
    p.then(function (r) { if (!r.ok) delete sent[k]; });
    return p;
  }
  /* Para la cola (supabase/cola.js): inserta un movimiento ya validado con su id y el usuario indicado (el de la sesión), sin volver a encolar.
     Devuelve lo mismo que send(): { ok, id } o { ok:false, message, code, network, error }. */
  function sendQueued(values, userId) {
    return run(function () {
      var v = Object.assign({}, values);
      var cat = v.categoryId === INTEREST_OPTION ? ensureInterestCategory(userId) : Promise.resolve(v.categoryId || null);
      return cat.then(function (categoryId) {
        v.categoryId = categoryId;
        var ins = buildInsert(v, userId);
        return db().from('movements').insert(ins.row).select('id').single().then(function (r) {
          if (r.error) throw r.error;
          return { ok: true, id: r.data.id };
        });
      });
    });
  }

  /* Una fila para editarla. kind: 'movimiento' (ingreso o gasto) | 'transferencia'. Se lee de movements / transfers (no del libro), que tienen todos los campos.
     { ok, row } con row = { id, type, accountId, amount, date, categoryId, description, notes, status, hasNotes } o { id, fromId, toId, amount, date, description }. */
  function loadOne(kind, id) {
    return run(function () {
      var c = db(), tr = kind === 'transferencia', table = tr ? 'transfers' : 'movements';
      var base = tr ? 'id,from_account_id,to_account_id,amount,occurred_on,description' : 'id,account_id,type,amount,occurred_on,category_id,description,status';
      function get(cols) { return c.from(table).select(cols).eq('id', id).limit(1); }
      return get(tr ? base : base + ',notes').then(function (r) {
        if (r.error && !tr && (r.error.code === '42703' || r.error.code === 'PGRST204' || /notes/i.test(r.error.message || ''))) return get(base);   // sin columna notes
        return r;
      }).then(function (r) {
        if (r.error) throw r.error;
        var x = (r.data || [])[0];
        if (!x) return { ok: false, message: MSG.noEncontrado };
        if (tr) return { ok: true, row: { id: x.id, fromId: x.from_account_id, toId: x.to_account_id, amount: Number(x.amount), date: x.occurred_on, description: x.description || '' } };
        return { ok: true, row: { id: x.id, type: x.type === 'gasto' ? 'gasto' : 'ingreso', accountId: x.account_id, amount: Number(x.amount), date: x.occurred_on,
          categoryId: x.category_id || null, description: x.description || '', notes: x.notes || '', status: x.status, hasNotes: 'notes' in x } };
      });
    });
  }

  /* Guarda los cambios de un ingreso, un gasto o una transferencia (values viene de validate / validateTransfer). Es un UPDATE de una sola fila:
     los saldos se recalculan solos con la vista account_balances. Solo toca filas del usuario de la sesión (user_id, además de RLS). Si no cambia ninguna fila (ya no existe o no es suya) se avisa. */
  function update(kind, id, values, opts) {
    return run(function () {
      var Auth = global.Auth;
      if (!Auth) { var e = new Error(MSG.sesion); e.code = 'PGRST301'; throw e; }
      return Auth.getSession().then(function (s) {
        if (!s.ok || !s.user) { var er = new Error(MSG.sesion); er.code = 'PGRST301'; throw er; }
        var v = Object.assign({}, values), tr = kind === 'transferencia';
        var cat = !tr && v.categoryId === INTEREST_OPTION ? ensureInterestCategory(s.user.id) : Promise.resolve(v.categoryId || null);
        return cat.then(function (categoryId) {
          v.categoryId = categoryId;
          var up = buildUpdate(tr ? Object.assign(v, { type: 'transferencia' }) : v, opts);
          return db().from(up.table).update(up.row).eq('id', id).eq('user_id', s.user.id).select('id').then(function (r) {
            if (r.error) throw r.error;
            return (r.data || []).length ? { ok: true, id: id, table: up.table } : { ok: false, message: MSG.noEncontrado };
          });
        });
      });
    });
  }

  /* Elimina un ingreso, un gasto o una transferencia (una sola fila de movements o de transfers). Los saldos se recalculan solos con la vista
     account_balances y una transferencia desaparece de sus dos cuentas a la vez. Solo borra filas del usuario de la sesión (user_id, además de RLS). Si no se borra ninguna (ya no existe o no es suya) se avisa. */
  function remove(kind, id) {
    return run(function () {
      var Auth = global.Auth;
      if (!Auth) { var e = new Error(MSG.sesion); e.code = 'PGRST301'; throw e; }
      if (!id) return { ok: false, message: MSG.noEliminado };
      return Auth.getSession().then(function (s) {
        if (!s.ok || !s.user) { var er = new Error(MSG.sesion); er.code = 'PGRST301'; throw er; }
        var table = kind === 'transferencia' ? 'transfers' : 'movements';
        return db().from(table).delete().eq('id', id).eq('user_id', s.user.id).select('id').then(function (r) {
          if (r.error) throw r.error;
          return (r.data || []).length ? { ok: true, id: id, table: table } : { ok: false, message: MSG.noEliminado };
        });
      });
    });
  }

  // Sin conexión, modificar o eliminar lo ya guardado no se encola: se explica que hace falta conexión
  function needsConnection(p) { return p.then(function (r) { return !r.ok && r.network ? Object.assign({}, r, { message: MSG.sinConexionCambio }) : r; }); }
  function updateOnline() { return needsConnection(update.apply(null, arguments)); }
  function removeOnline() { return needsConnection(remove.apply(null, arguments)); }
  global.Movements = Object.assign({ messages: MSG, load: load, create: create, createTransfer: create, loadOne: loadOne, update: updateOnline, remove: removeOnline, sendQueued: sendQueued, INTEREST_OPTION: INTEREST_OPTION }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
