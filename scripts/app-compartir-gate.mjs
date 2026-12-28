#!/usr/bin/env node
// gate:app-compartir — en la app del personal, un ARCHIVO sale por
// `componentes/compartirArchivo.js` y por ningún otro camino.
//
// Por qué existe (2026-12-27): `Share.share({ url })` no manda el archivo en
// Android —lo ignora y contesta «compartido»—, así que salía el título suelto y
// quedaba anotada una salida que no ocurrió. Estaba escrito en diez sitios.
//
// Dos cosas caza:
//   A. `Share.share(…)` con `url`, o con algo que no es un objeto escrito ahí
//      mismo (no se puede ver qué lleva). Un texto o un enlace van en `message`.
//   B. `expo-sharing` importado fuera de la función única.
//
//   node scripts/app-compartir-gate.mjs          → informe; falla con hallazgos
//   node scripts/app-compartir-gate.mjs --hook   → igual, para el pre-commit
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const { parse } = createRequire(import.meta.url)('@babel/parser');
const UNICO = 'apps/mobile/componentes/compartirArchivo.js';

function* archivos(dir) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== 'node_modules') yield* archivos(p); } else if (/\.(js|jsx)$/.test(n)) yield p;
  }
}

function* nodos(n) {
  if (Array.isArray(n)) { for (const x of n) yield* nodos(x); return; }
  if (!n || typeof n.type !== 'string') return;
  yield n;
  for (const k of Object.keys(n)) if (!/^(loc|start|end|.*Comments)$/.test(k) && n[k] && typeof n[k] === 'object') yield* nodos(n[k]);
}

/** Los hallazgos de un archivo: `[{ linea, que }]`. */
export function revisar(texto) {
  const out = [];
  const anotar = (n, que) => out.push({ linea: n.loc.start.line, que });
  const ast = parse(texto, { sourceType: 'module', plugins: ['jsx'] });
  // `import { Share as X }`: se sigue el nombre con que quedó en el archivo.
  const nombres = new Set();
  for (const n of ast.program.body) {
    if (n.type === 'ImportDeclaration' && n.source.value === 'react-native') {
      n.specifiers.forEach((s) => { if (s.imported?.name === 'Share') nombres.add(s.local.name); });
    }
  }
  for (const n of nodos(ast.program)) {
    if (n.type === 'ImportDeclaration' && n.source.value === 'expo-sharing') anotar(n, 'expo-sharing importado aparte');
    if (n.type === 'CallExpression' && (n.callee.name === 'require' || n.callee.type === 'Import') && n.arguments[0]?.value === 'expo-sharing') anotar(n, 'expo-sharing importado aparte');
    if (n.type === 'ImportExpression' && n.source?.value === 'expo-sharing') anotar(n, 'expo-sharing importado aparte');
    const c = n.type === 'CallExpression' || n.type === 'OptionalCallExpression' ? n.callee : null;
    if (c?.property?.name !== 'share' || !nombres.has(c.object?.name)) continue;
    const a = n.arguments[0];
    if (a?.type !== 'ObjectExpression' || a.properties.some((p) => p.type !== 'ObjectProperty' || p.computed)) anotar(n, 'Share.share con algo que no se ve aquí');
    else if (a.properties.some((p) => (p.key.name ?? p.key.value) === 'url')) anotar(n, 'Share.share con `url`: en Android el archivo no sale');
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const hallazgos = [];
  let mirados = 0;
  for (const c of ['app', 'componentes']) {
    for (const f of archivos(join('apps/mobile', c))) {
      if (f === UNICO) continue;
      mirados += 1;
      revisar(readFileSync(f, 'utf8')).forEach((h) => hallazgos.push({ f, ...h }));
    }
  }
  if (!hallazgos.length) {
    console.log(`✓ gate:app-compartir — ${mirados} archivos: todo archivo sale por compartirArchivo.js.`);
    process.exit(0);
  }
  console.log(`✗ gate:app-compartir — ${hallazgos.length} hallazgo(s):`);
  for (const h of hallazgos) console.log(`  ${h.f}:${h.linea}  ${h.que}`);
  console.log(`\n  Un archivo: compartirContenido(nombre, contenido) o compartirArchivo(uri), de ${UNICO}. Un enlace o un texto: Share.share({ message }).`);
  process.exit(1);
}
