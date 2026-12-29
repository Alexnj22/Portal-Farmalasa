// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ES_DE_LA_3_0, motivoParaFrenar } from '../../scripts/freno-3-0.mjs';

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
    it('reconoce las ramas de la 3.0 por su nombre', () => {
        for (const r of ['sesion/portal-2-0', 'sesion/3-0-diseno', 'integrar/3-0-cobro-y-diseno', 'sesion/cobro-3-0', 'integrar/union-3-0']) expect(ES_DE_LA_3_0(r)).toBe(true);
        for (const r of ['main', 'sesion/ingreso-132', 'sesion/v13-0']) expect(ES_DE_LA_3_0(r)).toBe(false);
    });
});
