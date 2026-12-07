/* Pruebas del periodo del Dashboard. Sin dependencias:  node --test tests/dash-period.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'supabase');
const win = {}; win.window = win; vm.createContext(win);
vm.runInContext(readFileSync(join(root, 'dash-period.js'), 'utf8'), win, { filename: 'dash-period.js' });
const P = win.DashPeriod, TODAY = '2026-12-07', DEC = { year: 2026, month: 11 };
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));

test('mes (el global de la app): por días, frente al mes anterior', () => {
  const r = P.resolve(null, DEC, TODAY);
  assert.deepEqual(pick(r, ['kind', 'from', 'to', 'label', 'group', 'days', 'preset', 'until', 'current', 'whole']),
    { kind: 'mes', from: '2026-12-01', to: '2026-12-31', label: 'Diciembre 2026', group: 'dia', days: 31, preset: 'mes-actual', until: TODAY, current: true, whole: true });
  assert.deepEqual({ ...r.prev }, { from: '2026-11-01', to: '2026-11-30', label: 'Noviembre 2026' });
  assert.equal(P.resolve(null, { year: 2026, month: 0 }, TODAY).prev.label, 'Diciembre 2025');
  assert.equal(P.resolve(null, { year: 2026, month: 10 }, TODAY).preset, 'mes-anterior');
});
test('año: por meses, frente al año anterior', () => {
  const r = P.resolve('anio:2026', DEC, TODAY);
  assert.deepEqual(pick(r, ['kind', 'from', 'to', 'label', 'group', 'preset']), { kind: 'anio', from: '2026-01-01', to: '2026-12-31', label: 'Año 2026', group: 'mes', preset: 'anio-actual' });
  assert.equal(r.months.length, 12); assert.equal(r.prev.label, 'Año 2025');
  assert.equal(P.resolve('anio:2025', DEC, TODAY).preset, 'anio-anterior');
});
test('personalizado: agrupación según duración; periodo anterior de la misma duración', () => {
  const r = P.resolve('rango:2026-10-15:2026-11-14', DEC, TODAY);
  assert.deepEqual(pick(r, ['kind', 'days', 'group', 'label', 'whole', 'monthFrom', 'monthTo', 'preset']),
    { kind: 'rango', days: 31, group: 'dia', label: '15 oct – 14 nov 2026', whole: false, monthFrom: '2026-10-01', monthTo: '2026-11-30', preset: null });
  assert.deepEqual([...r.months], ['2026-10', '2026-11']);
  assert.deepEqual({ ...r.prev }, { from: '2026-09-14', to: '2026-10-14', label: '14 sept – 14 oct 2026' });
  const long = P.resolve('rango:2025-11-01:2026-02-28', DEC, TODAY);
  assert.equal(long.group, 'mes'); assert.equal(long.label, '1 nov 2025 – 28 feb 2026');
  assert.equal(P.resolve('rango:2026-01-01:2026-03-03', DEC, TODAY).group, 'dia', '62 días: por días');
  assert.equal(P.resolve('rango:2026-01-01:2026-03-04', DEC, TODAY).group, 'mes', '63 días: por meses');
});
test('estado guardado no válido → vuelve al mes', () => {
  for (const s of ['rango:2026-12-10:2026-12-01', 'rango:2026-02-30:2026-03-01', 'anio:abc', 'otra cosa']) assert.equal(P.resolve(s, DEC, TODAY).kind, 'mes', s);
});
test('flechas: mes a mes, año a año y tramo de la misma duración', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(P.shift(P.resolve(null, { year: 2026, month: 0 }, TODAY), -1))), { state: null, app: { year: 2025, month: 11 } });
  assert.deepEqual(JSON.parse(JSON.stringify(P.shift(P.resolve(null, DEC, TODAY), 1))), { state: null, app: { year: 2027, month: 0 } });
  assert.equal(P.shift(P.resolve('anio:2026', DEC, TODAY), -1).state, 'anio:2025');
  assert.equal(P.shift(P.resolve('rango:2026-10-15:2026-11-14', DEC, TODAY), 1).state, 'rango:2026-11-15:2026-12-15');
});
test('atajos', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(P.presets('2026-01-10').map(p => [p.id, p.state, p.app || null]))),
    [['mes-actual', null, { year: 2026, month: 0 }], ['mes-anterior', null, { year: 2025, month: 11 }], ['anio-actual', 'anio:2026', null], ['anio-anterior', 'anio:2025', null]]);
});
test('validación de fechas personalizadas', () => {
  assert.equal(P.validate('2026-10-01', '2026-10-31').ok, true);
  assert.equal(P.validate('2026-10-01', '2026-10-01').ok, true, 'un solo día');
  assert.equal(P.validate('2026-10-31', '2026-10-01').errors.to, 'La fecha de fin no puede ser anterior a la de inicio.');
  assert.equal(P.validate('2026-02-30', '2026-03-01').errors.from, 'Fecha no válida.');
  assert.equal(P.validate('', '2026-03-01').errors.from, 'Indica la fecha de inicio.');
  assert.equal(P.validate('2026-03-01', '').errors.to, 'Indica la fecha de fin.');
  assert.equal(P.validate('1800-01-01', '2026-03-01').errors.from, 'Fecha no válida.');
  assert.match(P.validate('2000-01-01', '2026-03-01').errors.to, /10 años/);
});
