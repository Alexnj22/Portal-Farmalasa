#!/usr/bin/env node
// errores-gate — ningún error de máquina llega a la pantalla (2026-12-21).
//
// Regla del usuario, al ver en Cargar compra «Could not query the database for
// the schema cache. Retrying.» durante el cuelgue de la base: «jamás deben
// salir errores en inglés de este tipo. todos los errores deben ser amigables».
//
// La categoría `error-crudo` de `gate:design` ya existía, pero su patrón de
// setters exigía algo entre `set` y `Error` (`set[A-Z]\w*Error`), así que el
// `setError(e.message)` a secas —el de Cargar compra— nunca le contó. Y sólo
// miraba `src/`: la app del personal no tenía nada. Este gate mira los dos
// lados con una regla más ancha: cualquier `.message`/`.details`/`.hint` de un
// error que termine en un canal visible sin pasar por `mensajeAmigable` /
// `mensajeSiHay` (src/utils/errorMessages.js).
//
// Bloqueante en cero. Un texto que sí es para una persona y viaja en
// `.message` (los frenos que escribe el propio portal) se marca `userFacing` y
// pasa por `mensajeAmigable` igual: el traductor lo deja pasar.
//
//   node scripts/errores-gate.mjs          → todo
//   node scripts/errores-gate.mjs --hook   → sólo los archivos preparados
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';

const RAICES = ['src/views', 'src/components', 'src/hooks', 'src/plataforma', 'apps/mobile/app', 'apps/mobile/componentes', 'apps/mobile/hooks'];
const EXT = /\.(jsx?|tsx?)$/;

// Lo que termina a la vista de una persona.
const SUMIDERO = /\b(showToast|fireBrowserNotif|setMensaje|set(?:[A-Z]\w*)?(?:Error|Err|Msg|Falla|Fallo)|setMotivo|setAviso|fallo|toast|Alert\.alert)\s*\(|\b(?:detalle|motivo|texto)\s*:|>\s*\{/;
// El texto de un error, pelado. `x.error.message` incluido (respuesta de supabase-js).
const CRUDO = /\b(?:e|e1|e2|x|ex|err|error|fallo|[a-z]\w*(?:Err|Error))(?:\??\.error)?\??\.(?:message|details|hint)\b/g;
// Usos que no muestran nada: comparar, buscar adentro, registrar.
const NO_MUESTRA = /\.(?:includes|startsWith|endsWith|match|test|split|replace)\(|===|!==|console\.|throw |new Error\(|registrar|reportar/;

function archivos(dir, out = []) {
    if (!existsSync(dir)) return out;
    for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) archivos(p, out);
        else if (EXT.test(n)) out.push(p);
    }
    return out;
}

const hook = process.argv.includes('--hook');
let lista = RAICES.flatMap((r) => archivos(r));
if (hook) {
    const preparados = new Set(execSync('git diff --cached --name-only --diff-filter=ACM', { encoding: 'utf8' }).split('\n').filter(Boolean));
    lista = lista.filter((f) => preparados.has(f));
}

const hallazgos = [];
for (const f of lista) {
    const lineas = readFileSync(f, 'utf8').split('\n');
    lineas.forEach((l, i) => {
        const t = l.trim();
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
        if (!SUMIDERO.test(l) || NO_MUESTRA.test(l)) return;
        CRUDO.lastIndex = 0;
        const m = CRUDO.exec(l);
        if (m) hallazgos.push(`${f}:${i + 1}  ${m[0]}  →  ${t.slice(0, 110)}`);
    });
}

if (hallazgos.length) {
    console.error(`\n  ✗ gate:errores — ${hallazgos.length} error(es) crudo(s) a la pantalla\n`);
    for (const h of hallazgos) console.error('    ' + h);
    console.error('\n  Pasarlo por mensajeAmigable(err, \'Frase propia.\') o, si «sin error» tiene que');
    console.error('  quedar vacío, mensajeSiHay(err) — de @nucleo/utils/errorMessages.\n');
    process.exit(1);
}
console.log(`  ✓ gate:errores — ${lista.length} archivo(s), ningún error crudo a la pantalla`);
