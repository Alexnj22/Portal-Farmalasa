// La 3.0 no se sube a `origin`, que es público. Antes lo decidía el número de
// versión, y la 2.1671 terminó siendo también de main (2026-12-28). Ahora:
//   1. por historia: ningún commit entre `origin/main` y el que se sube puede
//      estar en una rama de la 3.0 de `respaldo`;
//   2. por contenido, aunque la historia sea limpia (una copia aplastada): el
//      árbol no puede traer las marcas de la 3.0, ni archivos que en main no
//      existen y en la 3.0 sí.
// El día que la 3.0 entre a main hay que quitar este freno: sus marcas frenarían
// todo, también `npm run publicar`.
// Si no se puede leer alguno de los dos remotos, frena: no medir no es pasar.
//
// Sí pueden ir a main (`PUEDE_IR`) la página del inventario inicial y la pieza que
// revisa las facturas antes de volver a enviar una venta (2026-12-29).
// Lo que no ve: un cambio de la 3.0 copiado en un archivo que main ya tiene.
//   node scripts/freno-3-0.mjs [commit]
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const MARCAS = ['docs/PLAN-3.0.md', 'docs/DISENO-MOSTRADOR.md', 'docs/borradores-2.0', 'src/views/catalogoDiseno', 'src/components/timeclock/pantallas',
    'src/views/dashboard/mostrador', 'src/plataforma/estiloPortal.js'];
export const PUEDE_IR = /^(src\/views\/InventarioInicialView\.jsx$|src\/views\/inventarioInicial\/|src\/inventario-inicial\/|vite\.inventario\.config\.js$|supabase\/functions\/_shared\/reenvioSeguro\.ts$|tests\/unit\/reenvioSeguro\.test\.js$)/;
export const ES_DE_LA_3_0 = (rama) => rama === 'sesion/portal-2-0' || /(^|[/-])3-0($|[/-])/.test(rama);

// Entregas que nacieron para main y la 3.0 unió antes de que se publicaran
// (2026-12-29). Sólo dejan de contar en la regla 1: las marcas, los archivos y
// cualquier otro commit se miran igual. Sha completos, sin rangos, ramas ni
// autores. BORRAR la lista en cuanto estén en main: ahí ya no hace falta.
export const NACIDOS_EN_MAIN = Object.freeze([
    '1c2877cd35a89f5c3dd1a7ba2315bd58ad319dda',
    '84ee00aef14a1274dabe4bb73a7cba88471d8cbf',
    '15ea7b10e12fbf7e9e132be2f23100fe04732f3b',
    '78a86a3a0191de933b9c01dbd7e65ff7044285b6',
    '2ef51850915d7a49fee354a2ada754ba720ce94a',
    'f3a3fd754471098302689231c3dd370ccd197443',
]);

const gitEn = (cwd) => (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28, timeout: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
const ramasDe = (git, remoto) => git('ls-remote', '--heads', remoto).split('\n').filter(Boolean)
    .map((l) => l.split(/\s+/)).map(([sha, ref]) => ({ sha, rama: ref.replace('refs/heads/', '') }));

/** El motivo por el que `commit` no puede ir a `origin`, o `null` si puede. */
export function motivoParaFrenar(commit = 'HEAD', { cwd = process.cwd(), nacidosEnMain = NACIDOS_EN_MAIN } = {}) {
    const git = gitEn(cwd);
    let sha, marcas;
    try {
        sha = git('rev-parse', '--verify', `${commit}^{commit}`);
        marcas = git('ls-tree', '--full-tree', '--name-only', sha, '--', ...MARCAS).split('\n').filter(Boolean);
    } catch { return `no se pudo leer el commit «${commit}»`; }
    if (marcas.length) return `trae lo que sólo existe en la 3.0: ${marcas.join(', ')}`;

    let principal, ramas;
    try {
        principal = ramasDe(git, 'origin').find((r) => r.rama === 'main');
        ramas = ramasDe(git, 'respaldo').filter((r) => ES_DE_LA_3_0(r.rama));
    } catch { return 'no se pudieron leer las ramas de origin y respaldo'; }
    if (!principal) return 'no se encontró main en origin';
    const central = ramas.find((r) => r.rama === 'sesion/portal-2-0');
    if (!central) return 'no se encontró sesion/portal-2-0 en respaldo';
    try {
        // Con los números que dijo el remoto, no con las ramas guardadas aquí: pueden estar viejas.
        git('fetch', '-q', '--no-tags', '--no-write-fetch-head', 'origin', principal.sha);
        git('fetch', '-q', '--no-tags', '--no-write-fetch-head', 'respaldo', ...new Set(ramas.map((r) => r.sha)));
        const propios = git('rev-list', sha, `^${principal.sha}`).split('\n').filter(Boolean);
        const ajenos = new Set(git('rev-list', ...ramas.map((r) => r.sha), `^${principal.sha}`).split('\n').filter(Boolean));
        const comunes = propios.filter((c) => ajenos.has(c) && !nacidosEnMain.includes(c));
        if (comunes.length) return `${comunes.length} de sus ${propios.length} commits están en la 3.0 (${comunes[0].slice(0, 9)})`;
        // `--no-renames`: un archivo movido también cuenta como nuevo.
        const nuevosDesde = (base) => git('diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', base, sha).split('\0').filter(Boolean);
        // Nuevo también desde que la rama se separó: una rama atrasada conserva
        // archivos que main ya borró, y ésos no los trajo de la 3.0.
        let comun = null;
        try { comun = git('merge-base', principal.sha, sha); } catch { /* sin ancestro común: sólo contra main */ }
        const propiosDeLaRama = comun ? new Set(nuevosDesde(comun)) : null;
        const nuevos = nuevosDesde(principal.sha).filter((f) => !propiosDeLaRama || propiosDeLaRama.has(f));
        const suyos = new Set(git('ls-tree', '-r', '--full-tree', '--name-only', '-z', central.sha).split('\0'));
        const copiados = nuevos.filter((f) => suyos.has(f) && !PUEDE_IR.test(f));
        if (copiados.length) return `trae archivos (${copiados.length}) que están en la 3.0 y no en main (${copiados[0]})`;
    } catch { return 'no se pudo comparar con las ramas de la 3.0'; }
    return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const motivo = motivoParaFrenar(process.argv[2]);
    console.log(motivo ? `✗ No va a origin: ${motivo}.` : '✓ No es de la 3.0: puede ir a origin.');
    process.exit(motivo ? 1 : 0);
}
