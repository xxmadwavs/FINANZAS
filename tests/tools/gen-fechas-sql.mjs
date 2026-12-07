/* Genera tests/sql/98-fechas-recurrencias-sql.sql: casos de las 7 frecuencias calculados con supabase/recurrences.js (navegador)
   para comprobar que las funciones de Supabase (F10.2) dan EXACTAMENTE las mismas fechas.  Uso: node tests/tools/gen-fechas-sql.mjs */
import vm from 'node:vm';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const here = fileURLToPath(new URL('.', import.meta.url)), root = join(here, '..', '..');
const win = {}; win.window = win; vm.createContext(win);
for (const f of ['accounts.js', 'recurrences.js']) vm.runInContext(readFileSync(join(root, 'supabase', f), 'utf8'), win);
const R = win.Recurrences;
const starts = ['2024-01-31', '2024-02-29', '2023-12-31', '2026-01-28', '2026-01-29', '2026-01-30', '2026-01-31', '2026-03-31', '2026-05-31', '2026-08-31', '2026-02-28', '2026-06-15', '2026-12-31', '2027-11-30', '2028-02-29'];
const froms = ['2020-01-01', '2026-02-01', '2026-12-07', '2027-02-27', '2028-02-28', '2031-03-01'];
const ends = [null, '2026-06-30', '2028-03-01'];
const cases = [];
for (const s of starts) for (const f of R.FREQ.map(x => x.id)) for (const from of froms) for (const e of ends) {
  if (e && e < s) continue;
  cases.push([s, e, f, from, Array.from(R.upcoming({ start_date: s, end_date: e, frequency: f }, from > s ? from : s, 6))]);
}
const vals = cases.map(([s, e, f, from, d]) => `('${s}', ${e ? `'${e}'` : 'null'}, '${f}', '${from}', '${d.join(',')}')`).join(',\n');
writeFileSync(join(root, 'tests', 'sql', '98-fechas-recurrencias-sql.sql'), `-- Generado por tests/tools/gen-fechas-sql.mjs: ${cases.length} casos (7 frecuencias, días 28–31, febreros bisiestos, con y sin fin).
-- Las fechas esperadas las calcula el navegador (supabase/recurrences.js); este archivo comprueba que Supabase (F10.2) da las mismas.
-- Uso (Postgres LOCAL, NUNCA Supabase; aunque solo lee): base 00 + F8.1 + F8.2 + F10.1 + F10.2, y después este archivo.
\\set ON_ERROR_STOP 1
do $$ begin if exists (select 1 from pg_roles where rolname in ('supabase_admin', 'service_role')) then raise exception 'NO EJECUTAR EN SUPABASE: solo para un Postgres local de pruebas.'; end if; end $$;
create temp table casos (inicio date, fin date, frecuencia text, desde date, esperado text);
insert into casos values
${vals};
select count(*) as casos,
       count(*) filter (where coalesce((select string_agg(d::text, ',' order by d) from recurrence_dates(inicio, fin, frecuencia, desde, 6) d), '') = esperado) as iguales,
       count(*) filter (where coalesce((select string_agg(d::text, ',' order by d) from recurrence_dates(inicio, fin, frecuencia, desde, 6) d), '') <> esperado) as distintos
  from casos;
select inicio, fin, frecuencia, desde, esperado, (select string_agg(d::text, ',' order by d) from recurrence_dates(inicio, fin, frecuencia, desde, 6) d) as supabase
  from casos where coalesce((select string_agg(d::text, ',' order by d) from recurrence_dates(inicio, fin, frecuencia, desde, 6) d), '') <> esperado limit 10;
`);
console.log('casos:', cases.length);
