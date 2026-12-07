#!/usr/bin/env node
/* Compila la web pública en dist/ y genera dist/config.js con la configuración de Supabase.
   Uso:  node scripts/build.mjs [--strict] [--out=carpeta]
   Lee SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY del entorno o de un archivo .env (el entorno tiene prioridad).
   Rechaza siempre una clave secreta o service_role. Sin dependencias. */
import { readFileSync, existsSync, rmSync, mkdirSync, cpSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const out = join(root, (args.find(a => a.startsWith('--out=')) || '--out=dist').slice(6));

// Solo esto se publica (nada de informes, scripts, pruebas ni .env)
const PUBLIC = ['index.html', 'guia.html', 'acceso.html', 'error.html', 'styles.css', 'states.js', 'sprite.svg', 'logo.svg',
  'manifest.webmanifest', 'sw.js', 'sw-registro.js', 'fonts', 'icons', 'supabase', 'LICENSE-Lucide.txt', 'LICENSE-Supabase.txt'];

function readEnvFile() {
  const p = join(root, '.env'), env = {};
  if (!existsSync(p)) return env;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}
const fromFile = readEnvFile();
const get = k => (process.env[k] ?? fromFile[k] ?? '').trim();

const url = get('SUPABASE_URL').replace(/\/+$/, '');
const key = get('SUPABASE_PUBLISHABLE_KEY') || get('SUPABASE_ANON_KEY');   // SUPABASE_ANON_KEY: nombre antiguo, solo como alternativa

function jwtRole(k) {
  try { return JSON.parse(Buffer.from(k.split('.')[1], 'base64url').toString('utf8')).role ?? null; } catch { return null; }
}
function keyKind(k) {
  if (/^sb_secret_/.test(k)) return 'secreta';
  if (/^sb_publishable_/.test(k)) return 'publica';
  const r = jwtRole(k);
  return r === 'service_role' ? 'secreta' : r === 'anon' ? 'publica' : 'desconocida';
}
const mask = k => (k.length > 14 ? k.slice(0, 14) + '…' : '…');
const fail = msg => { console.error('ERROR: ' + msg); process.exit(1); };
const warn = msg => console.warn((process.env.GITHUB_ACTIONS ? '::warning::' : 'AVISO: ') + msg);

let config = { url: '', key: '' };
if (!url && !key) {
  if (strict) fail('Faltan SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY.');
  warn('Faltan SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY: la web se publica sin conexión a Supabase.');
} else {
  if (!url || !key) fail('Hay que definir SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY a la vez.');
  let u; try { u = new URL(url); } catch { fail('SUPABASE_URL no es una URL válida.'); }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) fail('SUPABASE_URL debe empezar por https://.');
  const kind = keyKind(key);
  if (kind === 'secreta') fail('La clave es SECRETA (service_role / sb_secret_). No se publica. Usa la clave pública (publishable o anon).');
  if (kind === 'desconocida') fail('No reconozco la clave. Debe ser la «publishable» (sb_publishable_…) o la «anon» (JWT con role anon).');
  config = { url, key };
}

// Service Worker: su VERSION debe ser la misma que el ?v= de index.html, y todo lo que precarga debe existir
{
  const sw = createRequire(import.meta.url)(join(root, 'sw.js'));
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const used = [...html.matchAll(/(?:src|href)="([^"?#]+)\?v=([^"]+)"/g)];
  const otras = [...new Set(used.map(m => m[2]).filter(v => v !== sw.VERSION))];
  if (otras.length) fail(`sw.js tiene VERSION ${sw.VERSION} pero index.html usa ?v=${otras.join(', ')}. Cambia las dos a la vez.`);
  const pre = new Set(sw.VERSIONED.map(f => f.split('?')[0]));
  const sinPrecarga = [...new Set(used.map(m => m[1]))].filter(f => f !== 'config.js' && !pre.has(f));   // config.js se pide siempre a la red (está en SHELL)
  if (sinPrecarga.length) fail('Faltan en la precarga de sw.js (VERSIONED): ' + sinPrecarga.join(', '));
  const faltan = sw.SHELL.concat([...pre]).filter(f => f !== './' && f !== 'config.js' && !existsSync(join(root, f)));
  if (faltan.length) fail('sw.js precarga archivos que no existen: ' + faltan.join(', '));
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of PUBLIC) cpSync(join(root, f), join(out, f), { recursive: true });
writeFileSync(join(out, 'config.js'),
  '/* Generado por scripts/build.mjs. Solo contiene la URL y la clave PÚBLICA de Supabase. No editar. */\n' +
  'window.FINANZAS_CONFIG = Object.freeze(' + JSON.stringify(config) + ');\n');
writeFileSync(join(out, '.nojekyll'), '');

console.log(`Compilado en ${out}`);
console.log(config.url ? `Supabase: ${config.url} · clave pública ${mask(config.key)}` : 'Supabase: sin configurar');
