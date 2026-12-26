#!/usr/bin/env node
// Monta algo A MANO en el entorno de pruebas y lo deja en la lista, para que la
// pasada diaria no lo borre (`montado.mjs` explica por qué).
//
//   npm run pruebas:montar                                   # qué hay montado
//   npm run pruebas:montar -- sql ruta.sql [--nombre x]      # corre el SQL y lo anota
//   npm run pruebas:montar -- siembra ruta.sql               # datos de muestra: van al final
//   npm run pruebas:montar -- funcion operar-caja [--sin-jwt] # despliega la de ESTE árbol y la anota
//   npm run pruebas:montar -- quitar <nombre o número>       # la saca de la lista; no deshace nada
//   npm run pruebas:montar -- desde-copia                    # monta lo que falte, de la copia de esta máquina
//   npm run pruebas:montar -- copiar                         # rehace esa copia desde la lista
//   … --arbol ../otro   # la función sale de otro árbol de trabajo
//   … --ya-montado   # sólo la anota: ya está puesta en el branch
//
// El nombre de un SQL es el que va a llevar su migración: con él se reconoce el
// día que llega a producción. Va contra el branch de `.env.staging` y se niega si
// es producción. Ni claves ni datos de clientes de verdad: la lista se copia y se
// vuelve a correr sola. `--sin-jwt`: las que llama un cron (ver CLAUDE.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { desplegarPieza } from './desplegar_pieza.mjs';
import { anotarPieza, archivosDeFuncion, CREAR_LISTA, faltanDeLaCopia, pareceClave, leerLista, literal, TABLA } from './montado.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROD = 'sacecdkdmsdvgqnrsett';
const args = process.argv.slice(2);
const con = (f) => args.includes(f);
const valor = (f) => (con(f) ? args[args.indexOf(f) + 1] : null);
const [que, cual] = args;
const salir = (t) => { console.error(`✗ ${t}`); process.exit(1); };

const envArchivo = path.join(raiz, '.env.staging');
if (!fs.existsSync(envArchivo)) salir('Falta .env.staging (npm run pruebas:env).');
const ref = fs.readFileSync(envArchivo, 'utf8').match(/^VITE_SUPABASE_URL=https:\/\/([a-z]{20})\.supabase\.co/m)?.[1];
if (!ref || ref === PROD) salir('.env.staging no apunta al entorno de pruebas.');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'montar-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const cli = (a) => spawnSync('supabase', a, { cwd: tmp, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const enlazar = () => {
    fs.mkdirSync(path.join(tmp, 'supabase'), { recursive: true });
    const r = cli(['link', '--project-ref', ref]);
    if (r.status !== 0) salir(`No se pudo enlazar el branch: ${(r.stderr || r.stdout).slice(-300)}`);
};
const pausa = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
async function sql(_ref, query) {
    const f = path.join(tmp, 'q.sql');
    fs.writeFileSync(f, query);
    for (let n = 0; ; n++) {
        const r = cli(['db', 'query', '--linked', '--agent', 'no', '-o', 'json', '-f', f]);
        if (r.status === 0) {
            const i = r.stdout.indexOf('['), j = r.stdout.lastIndexOf(']');
            return i < 0 ? [] : JSON.parse(r.stdout.slice(i, j + 1));
        }
        const e = r.stderr + r.stdout;
        // Dos entradas muy seguidas del CLI se pisan la clave temporal: no llegó a correr nada.
        if (n < 5 && /SASL|temp role/.test(e)) { pausa(4000); continue; }
        throw new Error(e.match(/ERROR:[^\n"]*/)?.[0] ?? e.slice(-300));
    }
}

/** Copia en esta máquina, fuera del repo público: si el branch se borra, de aquí se vuelve a montar. */
function carpetaDeCopias() {
    const git = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: raiz, encoding: 'utf8' }).stdout.trim();
    const dir = path.join(path.resolve(raiz, git), 'montado-en-pruebas');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}
const copiaDe = (p) => path.join(carpetaDeCopias(), `${p.tipo}-${p.nombre}.json`);
const copiaLocal = (p) => fs.writeFileSync(copiaDe(p), JSON.stringify(p, null, 1));

/** Monta y anota en una sola llamada: no queda montada sin estar en la lista. */
async function montar(pieza, { yaPuesta = false } = {}) {
    if (pieza.tipo === 'funcion') {
        if (!yaPuesta) desplegarPieza(ref, pieza);
        await sql(ref, anotarPieza(pieza));
    } else await sql(ref, `${yaPuesta ? '' : `${pieza.contenido.sql}\n;\n`}${anotarPieza(pieza)}`);
}

try {
    enlazar();
    if (!que || que === 'lista') {
        const lista = await leerLista(sql, ref);
        console.log(lista.length ? lista.map((p) => `${String(p.id).padStart(4)}  ${p.tipo.padEnd(8)} ${p.nombre}  ${p.huella}${p.instalada ? `  ya en producción (${p.instalada})` : ''}`).join('\n') : 'No hay nada montado a mano.');
        const [d] = lista.length ? await sql(ref, "select motivo, created_at from montado_a_mano.avisos where clave = 'detalle'") : [];
        if (d) console.log(`\nÚltima pasada con detalle (${d.created_at}):\n${d.motivo}`);
    } else if (que === 'copiar') {
        const lista = await leerLista(sql, ref);
        lista.forEach(copiaLocal);
        console.log(`✓ ${lista.length} pieza(s) copiadas a ${carpetaDeCopias()}.`);
    } else if (que === 'desde-copia') {
        await sql(ref, CREAR_LISTA);
        const copia = fs.readdirSync(carpetaDeCopias()).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(carpetaDeCopias(), f), 'utf8')));
        const migraciones = await sql(ref, `select name, array_to_string(statements, E';\n') as sql from supabase_migrations.schema_migrations where version >= '20261201000000'`);
        const faltan = faltanDeLaCopia({ copia, lista: await leerLista(sql, ref), migraciones });
        // Para en la primera que falla; al repetirlo, sigue desde ahí.
        for (const { id: _id, ...p } of faltan) {
            try { await montar(p); } catch (e) { throw new Error(`«${p.nombre}» no se montó: ${e.message}`); }
            console.log(`✓ ${p.tipo} «${p.nombre}» montada.`);
        }
        (await leerLista(sql, ref)).forEach(copiaLocal);
        console.log(faltan.length ? `✓ ${faltan.length} pieza(s) montadas desde la copia.` : 'No falta nada de la copia.');
    } else if (que === 'quitar') {
        if (!cual) salir('¿Cuál?');
        const q = await sql(ref, `delete from ${TABLA} where ${/^\d+$/.test(cual) ? `id = ${cual}` : `nombre = ${literal(cual)}`} returning tipo, nombre`);
        if (!q.length) salir(`«${cual}» no está en la lista.`);
        for (const p of q) fs.rmSync(copiaDe(p), { force: true });
        console.log(`✓ «${q[0].nombre}» fuera de la lista. Lo montado sigue puesto en el branch.`);
    } else if (['sql', 'siembra', 'funcion'].includes(que)) {
        if (!cual) salir(que === 'funcion' ? '¿Qué función?' : '¿Qué archivo?');
        const pieza = { tipo: que, nombre: valor('--nombre') ?? path.basename(cual, '.sql') };
        if (que === 'funcion') {
            const archivos = archivosDeFuncion(path.resolve(valor('--arbol') ?? raiz), cual);
            if (!archivos) salir(`No existe supabase/functions/${cual}.`);
            pieza.contenido = { archivos, verify_jwt: !con('--sin-jwt') };
        } else pieza.contenido = { sql: fs.readFileSync(cual, 'utf8') };
        if (pareceClave(JSON.stringify(pieza.contenido))) salir('Trae algo que parece una clave. No se monta ni se anota.');
        await sql(ref, CREAR_LISTA);
        await montar(pieza, { yaPuesta: con('--ya-montado') });
        copiaLocal((await leerLista(sql, ref)).find((p) => p.tipo === pieza.tipo && p.nombre === pieza.nombre));
        console.log(`✓ ${que} «${pieza.nombre}» ${con('--ya-montado') ? 'anotada' : 'montada y anotada'} en ${ref}.`);
    } else salir(`No conozco «${que}».`);
} catch (e) { salir(e.message); }
