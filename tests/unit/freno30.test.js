// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ES_DE_LA_3_0, motivoParaFrenar, NACIDOS_EN_MAIN } from '../../scripts/freno-3-0.mjs';

// Repositorios de verdad en una carpeta temporal: main en `origin`, la 3.0 en `respaldo`.
let base, cwd;
const c = {};
const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (archivo, texto = archivo) => {
    mkdirSync(dirname(join(cwd, archivo)), { recursive: true });
    writeFileSync(join(cwd, archivo), texto);
    git('add', archivo); git('commit', '-q', '-m', archivo);
    return git('rev-parse', 'HEAD');
};
const freno = (x) => motivoParaFrenar(x, { cwd });
const con = (remoto, url, f) => {
    const antes = git('remote', 'get-url', remoto);
    git('remote', 'set-url', remoto, url);
    try { return f(); } finally { git('remote', 'set-url', remoto, antes); }
};

beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'freno-3-0-')); cwd = join(base, 'local');
    for (const r of ['origin', 'respaldo', 'vacio']) execFileSync('git', ['init', '-q', '--bare', join(base, r)]);
    execFileSync('git', ['init', '-q', '-b', 'main', cwd]);
    git('config', 'user.email', 'prueba@prueba.test'); git('config', 'user.name', 'Prueba'); git('config', 'core.hooksPath', '/dev/null');
    git('remote', 'add', 'origin', join(base, 'origin')); git('remote', 'add', 'respaldo', join(base, 'respaldo'));
    commit('src/viejo.js'); commit('uno'); git('push', '-q', 'origin', 'main');
    git('checkout', '-q', '-b', 'tres'); c.sinMarca = commit('src/nuevo.js'); commit('src/views/InventarioInicialView.jsx');
    commit('supabase/functions/_shared/reenvioSeguro.ts'); commit('supabase/functions/_shared/otra.ts'); c.tres = commit('docs/PLAN-3.0.md');
    git('push', '-q', 'respaldo', 'tres:sesion/portal-2-0', 'tres:sesion/3-0-diseno');
    git('checkout', '-q', '-b', 'encima', c.sinMarca); c.encima = commit('src/otro.js');
    git('checkout', '-q', '-b', 'atrasada', 'main'); c.atrasada = commit('src/mio.js');
    git('checkout', '-q', 'main'); git('rm', '-q', 'src/viejo.js'); git('commit', '-q', '-m', 'sin viejo'); c.main = commit('dos'); git('push', '-q', 'origin', 'main');
    git('checkout', '-q', '-b', 'mia'); c.mia = commit('src/views/InventarioInicialView.jsx');
    git('checkout', '-q', '-b', 'aplastado'); c.aplastado = commit('src/nuevo.js', 'otro texto');
    git('checkout', '-q', '-b', 'copiado', c.mia); c.copiado = commit('docs/PLAN-3.0.md', 'copiado');
    git('checkout', '-q', '-b', 'reenvio', c.mia); c.reenvio = commit('supabase/functions/_shared/reenvioSeguro.ts'); c.otra = commit('supabase/functions/_shared/otra.ts');
}, 30_000);
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('la 3.0 no va a origin', () => {
    it('deja pasar main y lo que nace de main, también la página del inventario inicial', () => {
        expect(freno(c.main)).toBeNull();
        expect(freno(c.mia)).toBeNull();
    });
    it('frena por historia aunque el árbol no traiga ninguna marca', () => {
        expect(freno(c.sinMarca)).toMatch(/están en la 3\.0/);
        expect(freno(c.encima)).toMatch(/1 de sus 2 commits/);
    });
    it('frena por contenido aunque la historia sea limpia', () => {
        expect(freno(c.copiado)).toMatch(/docs\/PLAN-3\.0\.md/);
        expect(freno(c.tres)).toMatch(/sólo existe en la 3\.0/);
        expect(motivoParaFrenar(c.tres, { cwd: join(cwd, 'src') })).toMatch(/PLAN-3\.0/);   // desde una carpeta de adentro
        expect(freno(c.aplastado)).toMatch(/archivos \(1\) que están en la 3\.0 y no en main \(src\/nuevo\.js\)/);
    });
    it('basta una marca de la pantalla, sin los documentos', () => {
        for (const m of ['src/views/dashboard/mostrador/Uno.jsx', 'src/plataforma/estiloPortal.js', 'src/components/timeclock/pantallas/Uno.jsx']) {
            git('checkout', '-q', '-B', 'marca', c.mia);
            expect(freno(commit(m))).toMatch(/sólo existe en la 3\.0/);
        }
    });
    it('de las piezas del servidor sólo deja pasar la del reenvío', () => {
        expect(freno(c.reenvio)).toBeNull();
        expect(freno(c.otra)).toMatch(/archivos \(1\) .*\(supabase\/functions\/_shared\/otra\.ts\)/);
    });
    it('deja pasar una rama atrasada con un archivo que main ya borró y la 3.0 conserva', () => {
        expect(freno(c.atrasada)).toBeNull();
    });
    it('frena si no puede leer un remoto, o si no trae las ramas que espera', () => {
        for (const r of ['origin', 'respaldo']) expect(con(r, join(base, 'no-existe'), () => freno(c.mia))).toMatch(/no se pudieron leer/);
        expect(con('respaldo', join(base, 'vacio'), () => freno(c.mia))).toMatch(/portal-2-0/);
        expect(con('origin', join(base, 'vacio'), () => freno(c.mia))).toMatch(/no se encontró main/);
        expect(freno('no-existe')).toMatch(/no se pudo leer el commit/);
    });
    it('el pre-push frena un `git push origin` de la 3.0, y deja lo demás', () => {
        const empujar = (...a) => { try { git('-c', `core.hooksPath=${resolve('.githooks')}`, 'push', '-q', ...a); return true; } catch { return false; } };
        expect(empujar('origin', `${c.sinMarca}:refs/heads/otra`)).toBe(false);
        expect(empujar('origin', `${c.mia}:refs/heads/mia`, `${c.copiado}:refs/heads/copiado`)).toBe(false);
        expect(git('ls-remote', '--heads', 'origin').split('\n')).toHaveLength(1);
        expect(empujar('origin', `${c.mia}:refs/heads/mia`)).toBe(true);
        expect(empujar('origin', ':refs/heads/mia')).toBe(true);
    }, 30_000);
    it('una entrega de main que la 3.0 unió antes pasa sólo por su sha completo, y nada más con ella', () => {
        // Dos entregas nacidas de main, y la 3.0 las une y sigue.
        git('checkout', '-q', '-B', 'entrega', c.main); const e1 = commit('src/viejo2.js', '1'); const e2 = commit('dos', 'cambio');
        git('checkout', '-q', '-B', 'union', c.tres); git('merge', '-q', '-X', 'theirs', '--no-edit', e2); const union = git('rev-parse', 'HEAD');
        git('checkout', '-q', '-B', 'suya', e2); const deLa30 = commit('uno', 'de la 3.0');   // sin marca, encima de la entrega
        git('push', '-q', 'respaldo', 'union:refs/heads/integrar/union-3-0', 'suya:refs/heads/sesion/otra-3-0');
        const lista = [e1, e2];
        const f = (x, l = lista) => motivoParaFrenar(x, { cwd, nacidosEnMain: l });
        try {
            expect(freno(e2)).toMatch(/2 de sus 2 commits/);
            for (const e of lista) expect(f(e)).toBeNull();
            git('checkout', '-q', '-B', 'propio', e2); const propio = commit('src/propio.js');
            expect(f(propio)).toBeNull();
            // Encima, en la unión, o debajo: el de la 3.0 se sigue contando.
            expect(f(deLa30)).toMatch(/1 de sus 3 commits/);
            expect(f(union)).toMatch(/sólo existe en la 3\.0/);
            git('checkout', '-q', '-B', 'mezcla', e2); git('merge', '-q', '--no-edit', c.sinMarca);
            expect(f('mezcla')).toMatch(/1 de sus \d+ commits/);
            git('checkout', '-q', '-B', 'debajo', c.sinMarca); git('cherry-pick', e1);
            expect(f('debajo')).toMatch(/están en la 3\.0/);
            // Mismo contenido con otro sha, si la 3.0 lo tiene: no está en la lista.
            git('checkout', '-q', '-B', 'gemelo', c.main); git('cherry-pick', e1); git('commit', '-q', '--amend', '-m', 'otro nombre');
            git('push', '-q', 'respaldo', 'gemelo:refs/heads/sesion/gemelo-3-0');
            expect(git('rev-parse', 'gemelo^{tree}')).toBe(git('rev-parse', `${e1}^{tree}`));
            expect(f('gemelo')).toMatch(/1 de sus 1 commits/);
            // Ni abreviado, ni parecido.
            expect(f(e2, [e1.slice(0, 12), e2.slice(0, 12)])).toMatch(/2 de sus 2/);
            expect(f(e1, [`${e1.slice(0, 39)}${e1.endsWith('0') ? '1' : '0'}`])).toMatch(/1 de sus 1/);
            // Marcas y archivos encima se miran igual.
            git('checkout', '-q', '-B', 'conMarca', e2); expect(f(commit('docs/PLAN-3.0.md', 'x'))).toMatch(/sólo existe/);
            git('checkout', '-q', '-B', 'conArchivo', e2); expect(f(commit('src/nuevo.js', 'x'))).toMatch(/archivos \(1\)/);
        } finally {
            git('push', '-q', 'respaldo', ...['integrar/union-3-0', 'sesion/otra-3-0', 'sesion/gemelo-3-0'].map((r) => `:refs/heads/${r}`));
        }
    }, 60_000);
    it('la lista son seis sha completos y distintos', () => {
        expect(NACIDOS_EN_MAIN).toHaveLength(6);
        expect(new Set(NACIDOS_EN_MAIN).size).toBe(6);
        for (const s of NACIDOS_EN_MAIN) expect(s).toMatch(/^[0-9a-f]{40}$/);
    });
    it('reconoce las ramas de la 3.0 por su nombre', () => {
        for (const r of ['sesion/portal-2-0', 'sesion/3-0-diseno', 'integrar/3-0-cobro-y-diseno', 'sesion/cobro-3-0', 'integrar/union-3-0']) expect(ES_DE_LA_3_0(r)).toBe(true);
        for (const r of ['main', 'sesion/ingreso-132', 'sesion/v13-0']) expect(ES_DE_LA_3_0(r)).toBe(false);
    });
});
