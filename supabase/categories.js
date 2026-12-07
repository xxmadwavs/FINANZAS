/* Categorías (F8.1): window.Categories. Grupos, aspecto (icono y color) y alta de las categorías iniciales. No pinta pantallas.
   · Dos grupos independientes: 'gasto' y 'ingreso' (columna kind de public.categories). Las transferencias no tienen categoría.
   · Categorías iniciales: las crea la función ensure_default_categories (SQL «F8.1-categorias») para el usuario de la sesión, solo las que falten
     y sin duplicar (compara nombres sin mayúsculas ni tildes). Se llama una vez por sesión, antes de cargar categorías.
   · Icono y color: guardados en Supabase (icon, color). Las categorías propias sin icono usan uno genérico según su grupo.
   · No cambia movimientos ni categorías existentes.
   · F8.2 · Gestión: crear, editar (nombre, icono, color), archivar, restaurar y eliminar (solo sin movimientos). El grupo no se cambia.
     Las archivadas no se ofrecen para movimientos nuevos; el historial las sigue mostrando. «Intereses bancarios» no se renombra, archiva ni
     elimina (la usan los intereses cobrados de F6). La base de datos (SQL «F8.2-gestion-categorias») vuelve a comprobar todas las reglas. */
(function (global) {
  'use strict';

  var KINDS = { gasto: 'Gastos', ingreso: 'Ingresos' };
  var COLORS = ['gold', 'rose', 'cream', 'green', 'red', 'gray'];
  var COLOR_LABEL = { gold: 'Dorado', rose: 'Rosa', cream: 'Crema', green: 'Verde', red: 'Rojo', gray: 'Gris' };
  var NAME_MAX = 60;
  // Iconos que se pueden elegir (símbolos cat-* de sprite.svg), con su nombre para lectores de pantalla
  var ICONS = [
    ['cat-food', 'Comida'], ['cat-restaurant', 'Restaurante'], ['cat-coffee', 'Café'], ['cat-home', 'Casa'], ['cat-utilities', 'Luz y suministros'],
    ['cat-internet', 'Internet'], ['cat-phone', 'Teléfono'], ['cat-transport', 'Coche'], ['cat-bus', 'Transporte público'], ['cat-fuel', 'Combustible'],
    ['cat-travel', 'Viajes'], ['cat-health', 'Salud'], ['cat-pharmacy', 'Farmacia'], ['cat-sport', 'Deporte'], ['cat-beauty', 'Cuidado personal'],
    ['cat-leisure', 'Ocio'], ['cat-film', 'Cine y series'], ['cat-music', 'Música'], ['cat-book', 'Libros'], ['cat-education', 'Formación'],
    ['cat-shopping', 'Compras'], ['cat-clothes', 'Ropa'], ['cat-gift', 'Regalos'], ['cat-pet', 'Mascotas'], ['cat-baby', 'Infancia'],
    ['cat-subscription', 'Suscripciones'], ['cat-repair', 'Reparaciones'], ['cat-taxes', 'Impuestos'], ['cat-donation', 'Donaciones'], ['cat-receipt', 'Recibos'],
    ['cat-work', 'Trabajo'], ['cat-cash', 'Efectivo'], ['cat-coins', 'Monedas'], ['cat-interest', 'Intereses'], ['cat-invest', 'Inversiones'],
    ['cat-savings', 'Ahorro'], ['cat-refund', 'Devoluciones'], ['cat-income-other', 'Otros ingresos'], ['cat-other', 'Otros'], ['cat-tag', 'Etiqueta']];
  var ICON_IDS = ICONS.map(function (x) { return x[0]; });
  var FALLBACK = { gasto: { icon: 'cat-tag', color: 'gray' }, ingreso: { icon: 'cat-tag', color: 'green' } };
  var ICON_RE = /^(cat|i)-[a-z0-9-]+$/;

  function fold(s) { return String(s == null ? '' : s).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }

  /* Icono y color de una categoría (con los de reserva si no tiene o si el valor no es válido) */
  function styleOf(c) {
    var f = FALLBACK[c && c.kind] || FALLBACK.gasto;
    return { icon: c && ICON_RE.test(String(c.icon || '')) ? c.icon : f.icon, color: c && COLORS.indexOf(c.color) >= 0 ? c.color : f.color };
  }
  /* { gasto: [...], ingreso: [...] } ordenadas por nombre; lo que no sea de un grupo válido va aparte (other) */
  function group(cats) {
    var out = { gasto: [], ingreso: [], other: [] };
    (cats || []).forEach(function (c) { (out[c.kind] || out.other).push(c); });
    ['gasto', 'ingreso', 'other'].forEach(function (k) { out[k].sort(function (a, b) { return fold(a.name) < fold(b.name) ? -1 : fold(a.name) > fold(b.name) ? 1 : 0; }); });
    return out;
  }
  /* Nombres repetidos dentro de un grupo (sin mayúsculas ni tildes): para avisar de duplicados antiguos */
  function duplicates(cats) {
    var seen = {}, out = [];
    (cats || []).forEach(function (c) { var k = c.kind + '|' + fold(c.name); if (seen[k]) { if (seen[k].n === 1) out.push(seen[k].name); seen[k].n++; } else seen[k] = { n: 1, name: c.name }; });
    return out;
  }
  /* ¿Se puede usar esta categoría en un movimiento de este tipo? (los ingresos, también los antiguos 'interes', usan categorías de ingresos) */
  function fits(c, movementType) { return !!c && c.kind === (movementType === 'gasto' ? 'gasto' : 'ingreso'); }

  /* ¿Es «Intereses bancarios» (ingresos)? No se renombra, archiva ni elimina. */
  function isProtected(c) { return !!c && c.kind === 'ingreso' && fold(c.name).replace(/\s+/g, ' ') === 'intereses bancarios'; }
  /* Categorías que se ofrecen en los formularios de movimientos nuevos: las del grupo y no archivadas */
  function active(cats) { return (cats || []).filter(function (c) { return !c.is_archived; }); }

  /* Formulario de categoría. i: { name, kind, icon, color }; cats: las del usuario; editing: la que se edita (o null). */
  function validate(i, cats, editing) {
    var errors = {}, v = {}, name = String(i.name || '').trim().replace(/\s+/g, ' ');
    v.kind = editing ? editing.kind : i.kind;
    if (!KINDS[v.kind]) errors.kind = 'Elige si es de ingresos o de gastos.';
    if (!name) errors.name = 'Escribe un nombre.';
    else if (name.length > NAME_MAX) errors.name = 'Máximo ' + NAME_MAX + ' caracteres.';
    else if (editing && isProtected(editing) && fold(name) !== fold(editing.name)) errors.name = '«Intereses bancarios» no se puede renombrar: la usan los intereses cobrados.';
    else {
      var dup = (cats || []).filter(function (c) { return c.kind === v.kind && (!editing || c.id !== editing.id) && fold(c.name).replace(/\s+/g, ' ') === fold(name); })[0];
      if (dup) errors.name = 'Ya tienes una categoría de ' + (v.kind === 'gasto' ? 'gastos' : 'ingresos') + ' llamada «' + dup.name + '»' + (dup.is_archived ? ' (archivada: puedes restaurarla).' : '.');
      else v.name = name;
    }
    if (ICON_IDS.indexOf(i.icon) < 0) errors.icon = 'Elige un icono.'; else v.icon = i.icon;
    if (COLORS.indexOf(i.color) < 0) errors.color = 'Elige un color.'; else v.color = i.color;
    return { ok: !Object.keys(errors).length, errors: errors, values: v };
  }

  var pure = { KINDS: KINDS, COLORS: COLORS, COLOR_LABEL: COLOR_LABEL, ICONS: ICONS, NAME_MAX: NAME_MAX, styleOf: styleOf, group: group, duplicates: duplicates, fits: fits,
    isProtected: isProtected, active: active, validate: validate };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (!global.window && typeof document === 'undefined') { global.Categories = pure; return; }

  /* Crea las categorías iniciales que falten (una vez por sesión). Nunca lanza: si falta el SQL F8.1, sigue sin ellas. { ok, created, missing } */
  var ensured = null;
  function ensure() {
    if (ensured) return ensured;
    ensured = Promise.resolve().then(function () {
      if (!global.Supa || !global.Supa.client) return { ok: false, created: 0 };
      return global.Supa.client.rpc('ensure_default_categories').then(function (r) {
        if (r.error) {
          var missing = r.error.code === 'PGRST202' || r.error.code === '42883';
          if (!missing) ensured = null;   // error pasajero (red, sesión): se reintenta la próxima vez
          return { ok: false, created: 0, missing: missing };
        }
        return { ok: true, created: Number(r.data) || 0 };
      });
    }).catch(function () { ensured = null; return { ok: false, created: 0 }; });
    return ensured;
  }

  /* ---------- F8.2 · Datos ---------- */
  var MSG = {
    red: 'No se ha podido conectar. Comprueba tu conexión e inténtalo de nuevo.',
    duplicada: 'Ya tienes una categoría con ese nombre en este grupo (puede estar archivada). No se ha guardado nada.',
    enUso: 'Esta categoría tiene movimientos: no se puede eliminar. Archívala para dejar de usarla sin perder el historial.',
    protegida: '«Intereses bancarios» la usan los intereses cobrados: solo se puede cambiar su icono y su color.',
    grupo: 'Una categoría no puede cambiar de grupo (ingresos o gastos).',
    noExiste: 'La categoría ya no existe. Recarga la página.',
    migracion: 'Falta ejecutar el SQL «F8.2-gestion-categorias» en Supabase. No se ha guardado nada.',
    reglas: 'Los datos no cumplen las reglas (nombre, icono o color). No se ha guardado nada.',
    generico: 'No se ha podido guardar. No se ha cambiado nada.'
  };
  function fail(e) {
    var m = String((e && e.message) || e || ''), code = (e && e.code) || '', net = false;
    try { net = !!(global.Supa && global.Supa.errorKind && global.Supa.errorKind(e) === 'conexion'); } catch (x) {}
    var message = net ? MSG.red : /CATEGORY_DUPLICATE/.test(m) ? MSG.duplicada : /CATEGORY_IN_USE/.test(m) ? MSG.enUso : /CATEGORY_PROTECTED/.test(m) ? MSG.protegida
      : /CATEGORY_KIND_LOCKED/.test(m) ? MSG.grupo : /permission denied|is_archived|PGRST204|42703/.test(m + code) ? MSG.migracion : code === '23514' ? MSG.reglas : MSG.generico;
    return { ok: false, message: message, network: net, error: e };
  }
  function db() { if (!global.Supa || !global.Supa.client) throw new Error('Supabase sin configurar'); return global.Supa.client; }
  function one(q) { return Promise.resolve().then(q).then(function (r) { if (r.error) return fail(r.error); return (r.data || []).length ? { ok: true, row: r.data[0] } : { ok: false, message: MSG.noExiste }; }).catch(fail); }

  function list() {
    return Promise.resolve().then(function () { return db().from('categories').select('*').order('name', { ascending: true }); })
      .then(function (r) { return r.error ? fail(r.error) : { ok: true, data: r.data || [] }; }).catch(fail);
  }
  /* Cuántos movimientos usa cada categoría: { id: n } */
  function usage() {
    var out = {}, c;
    function page(n) {
      return c.from('movements').select('category_id').not('category_id', 'is', null).range(n * 1000, n * 1000 + 999).then(function (r) {
        if (r.error) throw r.error;
        (r.data || []).forEach(function (x) { out[x.category_id] = (out[x.category_id] || 0) + 1; });
        if ((r.data || []).length === 1000 && n < 29) return page(n + 1);
      });
    }
    return Promise.resolve().then(function () { c = db(); return page(0); }).then(function () { return { ok: true, data: out }; }).catch(fail);
  }
  function create(v) { return one(function () { return db().from('categories').insert({ name: v.name, kind: v.kind, icon: v.icon, color: v.color }).select('*'); }); }
  function update(id, v) { return one(function () { return db().from('categories').update({ name: v.name, icon: v.icon, color: v.color }).eq('id', id).select('*'); }); }
  function setArchived(id, archived) { return one(function () { return db().from('categories').update({ is_archived: !!archived }).eq('id', id).select('*'); }); }
  function remove(id) { return one(function () { return db().from('categories').delete().eq('id', id).select('id'); }); }

  global.Categories = Object.assign({ ensure: ensure, list: list, usage: usage, create: create, update: update, setArchived: setArchived, remove: remove, MSG: MSG }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
