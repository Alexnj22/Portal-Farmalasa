// La suite completa en GitHub: `npm run suite:github` (origin) o
// `npm run suite:github -- respaldo`. Sube el commit actual a una rama
// `suite/…`, espera, dice qué falló y borra la rama. La 3.0 sólo va a
// `respaldo`: `origin` es público.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { motivoParaFrenar } from './freno-3-0.mjs';

const correr = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).trim();
const git = (...a) => correr('git', a);
const esperar = (s) => new Promise((r) => { setTimeout(r, s * 1000); });

const remoto = process.argv[2] ?? 'origin';
const sha = git('rev-parse', 'HEAD');
const version = git('show', `${sha}:src/version.js`).match(/APP_VERSION = '([\d.]+)'/)?.[1] ?? '';
// Lo que no sea exactamente `respaldo` se mira como si fuera público.
const motivo = remoto === 'respaldo' ? null : motivoParaFrenar(sha);
if (motivo) { console.error(`✗ No se sube a ${remoto}: ${motivo}. Si es de la 3.0, usa: npm run suite:github -- respaldo`); process.exit(1); }
// El push de abajo se salta el gancho, así que el contenido se revisa aquí.
if (remoto !== 'respaldo') {
    try { execFileSync('node', [fileURLToPath(new URL('./contenido-gate.mjs', import.meta.url)), '--subir', sha], { stdio: 'inherit' }); } catch { process.exit(1); }
}
if (git('status', '--porcelain', '--untracked-files=no')) console.log('⚠ Hay cambios sin commitear: se prueba el commit, no la carpeta.');

const repo = git('remote', 'get-url', remoto).replace(/^.*github\.com[:/]/, '').replace(/\.git$/, '');
// Con Actions apagado la rama sube, no corre nada y se esperaba 40 minutos.
let encendido = null;
try { encendido = JSON.parse(correr('gh', ['api', `repos/${repo}/actions/permissions`])).enabled; } catch { console.log('⚠ No se pudo ver si GitHub Actions está encendido; sigo.'); }
if (encendido === false) { console.error(`✗ GitHub Actions está apagado en «${remoto}»: NO se midió. Encenderlo lo decide el usuario; mientras, la suite va en la Mac con --maxWorkers=3.`); process.exit(1); }
const rama = `suite/${sha.slice(0, 9)}`;
const inicio = Date.now();
git('push', '--no-verify', '-q', '-f', remoto, `${sha}:refs/heads/${rama}`);
console.log(`Corriendo en GitHub: ${sha.slice(0, 9)} (v${version}).`);

let bien = false;
try {
    let run = null;
    for (let i = 0; i < 160; i += 1) {
        await esperar(i < 4 ? 5 : 15);
        try {
            run = JSON.parse(correr('gh', ['run', 'list', '-R', repo, '-w', 'suite.yml', '-b', rama, '-L', '5', '--json', 'databaseId,headSha,status,conclusion,url'])).find((r) => r.headSha === sha) ?? null;
        } catch { continue; } // un tropiezo de la red no es una suite roja
        if (run?.status === 'completed') break;
    }
    if (run?.status !== 'completed') console.error('✗ GitHub no terminó en 40 minutos: NO se midió.');
    else {
        const { jobs } = JSON.parse(correr('gh', ['run', 'view', String(run.databaseId), '-R', repo, '--json', 'jobs']));
        for (const j of jobs) console.log(`${j.conclusion === 'success' ? '✓' : '✗'} ${j.name}`);
        const log = correr('gh', ['run', 'view', String(run.databaseId), '-R', repo, '--log']).split('\n').map((l) => l.split('\t').pop().replace(/^\S+Z /, '').replace(/(?:\u001b|\^\[)\[[\d;]*m/g, ''));
        // `gh` escribe el escape de los colores como «^[», no como el carácter.
        const pasan = log.map((l) => l.match(/^\s*Tests\s.*?(\d+) passed/)).filter(Boolean);
        console.log(`Pasan ${pasan.reduce((n, m) => n + Number(m[1]), 0)} pruebas en ${pasan.length} de 4 partes.`);
        const saltadas = log.map((l) => l.match(/^\s*Tests\s.*?(\d+) skipped/)).filter(Boolean).reduce((n, m) => n + Number(m[1]), 0);
        if (saltadas) console.log(`Saltadas: ${saltadas}.`);
        for (const l of new Set(log.filter((x) => /^\s*FAIL\s/.test(x)))) console.log(l.trim());
        bien = run.conclusion === 'success' && pasan.length === 4;
        console.log(`${bien ? '✓ Suite en verde' : `✗ Suite en rojo: ${run.url}`} · ${Math.round((Date.now() - inicio) / 1000)} s`);
    }
} finally {
    try { git('push', '--no-verify', '-q', remoto, `:refs/heads/${rama}`); } catch { console.log(`La rama ${rama} quedó en ${remoto}.`); }
}
process.exit(bien ? 0 : 1);
