/* Categorías (F8.1): window.Categories. Grupos, aspecto (icono y color) y alta de las categorías iniciales. No pinta pantallas.
   · Dos grupos independientes: 'gasto' y 'ingreso' (columna kind de public.categories). Las transferencias no tienen categoría.
   · Categorías iniciales: las crea la función ensure_default_categories (SQL «F8.1-categorias») para el usuario de la sesión, solo las que falten
     y sin duplicar (compara nombres sin mayúsculas ni tildes). Se llama una vez por sesión, antes de cargar categorías.
   · Icono y color: guardados en Supabase (icon, color). Las categorías propias sin icono usan uno genérico según su grupo.
   · No cambia movimientos ni categorías existentes. */
(function (global) {
  'use strict';

  var KINDS = { gasto: 'Gastos', ingreso: 'Ingresos' };
  var COLORS = ['gold', 'rose', 'cream', 'green', 'red', 'gray'];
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

  var pure = { KINDS: KINDS, COLORS: COLORS, styleOf: styleOf, group: group, duplicates: duplicates, fits: fits };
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

  global.Categories = Object.assign({ ensure: ensure }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
