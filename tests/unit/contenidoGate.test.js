import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { duiCorrecto, duiInventado, leerDiff, revisarArchivo } from '../../scripts/contenido-gate.mjs';

// Los números se arman aquí: escritos, este archivo no pasaría el control.
const dui = (n) => {
    const ocho = String(n).padStart(8, '0');
    const suma = [...ocho].reduce((t, c, i) => t + Number(c) * (9 - i), 0);
    return `${ocho}-${(10 - (suma % 10)) % 10}`;
};
const mal = (n) => { const d = dui(n); return `${d.slice(0, 9)}${(Number(d[9]) + 1) % 10}`; };
const varios = (n, hacer) => Array.from({ length: n }, (_, i) => hacer(i));
const reglas = (ruta, lineas, mas = {}, declarado = false) => revisarArchivo({ ruta, lineas, ...mas }, declarado).map((m) => m.regla);
const NOMBRES = ['Ana', 'Rosa', 'Marta', 'Karla', 'Sofia', 'Elena'];
const nombre = (i) => `${NOMBRES[i % 6]} ${NOMBRES[Math.floor(i / 6) % 6]} ${['Lopez', 'Perez', 'Rivas'][i % 3]} ${['Mejia', 'Funes'][i % 2]}`;

describe('contenido-gate: qué frena', () => {
    it('dos documentos, con guion o sin él; uno solo pasa', () => {
        expect(reglas('src/a.js', [`const x = '${dui(4381927)}'`])).toEqual([]);
        expect(reglas('src/a.js', [dui(4381927), dui(5270163)])).toEqual(['dui']);
        expect(reglas('a.csv', [dui(4381927), dui(5270163)].map((d) => d.replace('-', '')))).toEqual(['dui']);
    });

    it('el mismo documento repetido es uno, y los que se notan inventados no cuentan', () => {
        expect(reglas('src/a.js', varios(9, () => dui(4381927)))).toEqual([]);
        expect(reglas('src/a.js', ['00000000-0', '01234567-8', '12345678-9', dui(1111111), dui(22020202)])).toEqual([]);
        expect(duiInventado('012345678')).toBe(true);
        expect(duiCorrecto(dui(4381927).replace('-', ''))).toBe(true);
    });

    it('una lista de documentos mal escritos también frena', () => {
        expect(reglas('a.json', varios(5, (i) => mal(4381927 + i * 7919)))).toEqual([]);
        expect(reglas('a.json', varios(6, (i) => mal(4381927 + i * 7919)))).toEqual(['formaDeDui']);
    });

    it('más de cinco fichas, en JSON, en INSERT y en CSV', () => {
        const json = (n) => varios(n, (i) => `{"id": ${i}, "phone": "7${100 + i}-0000"}`);
        expect(reglas('a.json', json(5))).toEqual([]);
        expect(reglas('a.json', json(6))).toEqual(['fichas']);
        const filas = varios(6, (i) => `(${i}, 'x (y), z', '7${100 + i}0000')`).join(',\n').split('\n');
        expect(reglas('a.sql', ['INSERT INTO t (id, nombre, phone) VALUES', ...filas])).toEqual(['fichas']);
        expect(reglas('a.sql', ['INSERT INTO t (id, nombre, codigo) VALUES', ...filas])).toEqual([]);
        expect(reglas('a.csv', varios(8, (i) => `${i},algo`), { encabezado: 'Colaborador,Respuesta' })).toEqual(['fichas']);
        expect(reglas('a.csv', varios(8, (i) => `${i},algo`), { encabezado: 'Producto,Precio' })).toEqual([]);
    });

    it('más de diez nombres completos; los de productos no son de nadie', () => {
        expect(reglas('a.txt', varios(10, nombre))).toEqual([]);
        expect(reglas('a.txt', varios(30, nombre))).toEqual(['nombres']);
        expect(reglas('a.txt', varios(30, (i) => nombre(i).toUpperCase()))).toEqual(['nombres']);
        expect(reglas('a.txt', varios(30, (i) => `Acetaminofen Forte Tabletas Caja ${i}`))).toEqual([]);
    });

    it('teléfonos y correos en cantidad, volcados y lo que no se puede leer', () => {
        expect(reglas('src/a.js', varios(21, (i) => `7${100 + i}-1234`))).toEqual(['telefonos']);
        expect(reglas('a.md', varios(25, (i) => `202612${String((i % 28) + 1).padStart(2, '0')}`))).toEqual([]);
        expect(reglas('a.md', varios(6, (i) => `alguien${i}@correo.sv`))).toEqual(['correos']);
        expect(reglas('a.md', varios(9, (i) => `icono${i}@2x.png y quien${i}@example.com`))).toEqual([]);
        expect(reglas('a.jsonl', varios(300, () => 'x'.repeat(1000)))).toEqual(['bytes']);
        expect(reglas('a.xlsx', [], { binario: true })).toEqual(['no-se-lee']);
        expect(reglas('a.png', [], { binario: true })).toEqual([]);
    });

    it('declararlo perdona el tamaño y lo ilegible, nunca un documento ni una ficha', () => {
        expect(reglas('a.xlsx', [], { binario: true }, true)).toEqual([]);
        expect(reglas('a.jsonl', varios(300, () => 'x'.repeat(1000)), {}, true)).toEqual([]);
        expect(reglas('a.jsonl', [dui(4381927), dui(5270163)], {}, true)).toEqual(['dui']);
        expect(reglas('a.json', varios(6, (i) => `"phone": "7${100 + i}-0000"`), {}, true)).toEqual(['fichas']);
    });

    it('la marca de datos inventados sólo vale en una prueba', () => {
        const dos = [dui(4381927), dui(5270163)];
        expect(reglas('tests/unit/a.test.js', dos)).toEqual(['dui']);
        expect(reglas('tests/unit/a.test.js', dos, { inventado: true })).toEqual([]);
        expect(reglas('src/a.js', dos, { inventado: true })).toEqual(['dui']);
    });

    it('editar una línea que ya los traía no es agregarlos', () => {
        const dos = [dui(4381927), dui(5270163)];
        expect(reglas('a.md', dos.map((d) => `x ${d}`), { quitadas: dos })).toEqual([]);
        expect(leerDiff('diff --git a/x y.md b/x y.md\n--- a/x y.md\n+++ b/x y.md\n@@ -1 +1 @@\n-vieja\n+++ nueva\n'))
            .toMatchObject([{ ruta: 'x y.md', lineas: ['++ nueva'], quitadas: ['vieja'], binario: false }]);
    });
});

describe('contenido-gate: contra un repositorio de verdad', () => {
    const ORIGINAL = resolve(__dirname, '../../scripts/contenido-gate.mjs');
    const enRepo = (hacer) => {
        const raiz = mkdtempSync(join(tmpdir(), 'contenido-prueba-'));
        const dir = join(raiz, 'repo');
        mkdirSync(dir);
        // Una copia fuera del repositorio de prueba: así lleva su propia lista de declarados.
        const GATE = join(raiz, 'contenido-gate.mjs');
        copyFileSync(ORIGINAL, GATE);
        const declarar = (lista) => writeFileSync(join(raiz, 'contenido-declarado.json'), JSON.stringify(lista));
        const env = { ...process.env, GITHUB_ACTIONS: '', GIT_CONFIG_GLOBAL: '/dev/null' };
        for (const k of Object.keys(env)) if (/^GIT_(DIR|INDEX_FILE|WORK_TREE|PREFIX)$/.test(k)) delete env[k];
        const git = (...a) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, env, encoding: 'utf8' }).trim();
        const poner = (ruta, texto) => { writeFileSync(join(dir, ruta), texto); git('add', '--', ruta); };
        const guardar = () => { git('commit', '-qm', 'x', '--no-verify'); return git('rev-parse', 'HEAD'); };
        const gate = (args, mas = {}) => { const r = spawnSync('node', [GATE, ...args], { cwd: dir, env: { ...env, ...mas }, encoding: 'utf8' }); return { sale: r.status, dice: r.stdout + r.stderr }; };
        try { git('init', '-q'); return hacer({ git, poner, guardar, gate, declarar }); } finally { rmSync(raiz, { recursive: true, force: true }); }
    };
    const LISTA = `${varios(8, (i) => `{"dui": "${dui(4381927 + i * 7919)}"}`).join('\n')}\n`;

    it('lo preparado frena; en GitHub no dice ni el archivo ni el dato', () => enRepo(({ poner, gate }) => {
        poner('limpio.md', 'hola\n');
        expect(gate(['--hook']).sale).toBe(0);
        poner('lista secreta.json', LISTA);
        const mac = gate(['--hook']);
        expect(mac.sale).toBe(1);
        expect(mac.dice).toContain('lista secreta.json');
        const nube = gate(['--hook'], { GITHUB_ACTIONS: 'true' });
        expect(nube.sale).toBe(1);
        expect(nube.dice).not.toContain('secreta');
        for (const r of [mac, nube]) expect(r.dice).not.toMatch(/\d{8}-\d(?<!00000000-0|01234567-8)/);
    }));

    it('lo que un commit agrega y el siguiente quita, frena igual', () => enRepo(({ git, poner, guardar, gate }) => {
        poner('a.md', 'hola\n');
        const antes = guardar();
        poner('b.json', LISTA);
        guardar();
        git('rm', '-q', 'b.json');
        const fin = guardar();
        expect(gate(['--rango', antes, fin]).sale).toBe(1);
        expect(gate(['--rango', `${fin}~1`, fin]).sale).toBe(0);
    }));

    it('un texto con bytes nulos se lee; uno en UTF-16 también', () => enRepo(({ poner, gate }) => {
        poner('impresora.js', 'const cero = "\0";\n');
        expect(gate(['--hook']).sale).toBe(0);
        poner('hoja.csv', Buffer.from(LISTA, 'utf16le'));
        expect(gate(['--hook']).sale).toBe(1);
    }));

    it('una lista que entra al resolver una unión también frena', () => enRepo(({ git, poner, guardar, gate }) => {
        poner('a.json', 'base\n');
        guardar();
        const rama = git('branch', '--show-current');
        git('checkout', '-qb', 'otra');
        poner('a.json', 'otra\n');
        guardar();
        git('checkout', '-q', rama);
        poner('a.json', 'ésta\n');
        const antes = guardar();
        expect(() => git('merge', '-q', 'otra')).toThrow();
        poner('a.json', LISTA);
        const union = guardar();
        expect(git('rev-list', '--parents', '-1', union).split(' ')).toHaveLength(3);
        expect(gate(['--rango', antes, union]).sale).toBe(1);
        expect(gate(['--rango', `${union}^2`, antes]).sale).toBe(0);
    }));

    it('declarar vale para ese contenido: si el archivo cambia, frena otra vez', () => enRepo(({ git, poner, gate, declarar }) => {
        poner('manual.pdf', Buffer.from([37, 0, 1]));
        expect(gate(['--hook']).sale).toBe(1);
        declarar({ 'manual.pdf': { motivo: 'Manual', contenido: git('hash-object', 'manual.pdf') } });
        expect(gate(['--hook']).sale).toBe(0);
        poner('manual.pdf', Buffer.from([37, 0, 2]));
        expect(gate(['--hook']).sale).toBe(1);
    }));

    it('sin nada nuevo lo dice, y no dice que está en orden', () => enRepo(({ poner, guardar, gate }) => {
        poner('a.md', 'hola\n');
        const c = guardar();
        const r = gate(['--rango', c, c]);
        expect(r.sale).toBe(0);
        expect(r.dice).toContain('no había nada que revisar');
        expect(r.dice).not.toContain('en orden');
    }));

    it('si no puede mirar, no pasa', () => enRepo(({ poner, guardar, gate }) => {
        poner('a.md', 'hola\n');
        guardar();
        expect(gate(['--rango', 'no-existe', 'HEAD']).sale).toBe(1);
        expect(gate(['--otra-cosa']).sale).toBe(1);
    }));
});
