#!/usr/bin/env node
/**
 * gate:contenido — revisa el contenido de los archivos nuevos.
 *
 * Revisa que lo nuevo sea código y no datos.
 *
 *   node scripts/contenido-gate.mjs --hook            lo preparado (pre-commit)
 *   node scripts/contenido-gate.mjs --subir <commit>  lo que origin no tiene (pre-push)
 *   node scripts/contenido-gate.mjs --rango <a> <b>   los commits de b que no están en a (GitHub)
 *
 * Mira SÓLO lo que se agrega: las líneas nuevas, menos lo que ya decían las que
 * reemplazan. Al subir va commit por commit, porque lo que uno agrega y el
 * siguiente quita queda igual en la historia.
 *
 * Nunca escribe el dato. En GitHub tampoco dice el archivo: esos registros los
 * lee cualquiera. Si no puede leer algo, frena.
 *
 * Qué NO ve: fotos, lo que hay dentro de un PDF declarado, ni una lista de
 * nombres cortos o poco corrientes. Eso sigue siendo de quien commitea.
 *
 * En una prueba, un DUI que se note inventado no cuenta: `00000000-0`,
 * `01234567-8` o los que repiten uno o dos dígitos. Si hacen falta otros, el
 * archivo de prueba lleva la marca `datos-inventados: <motivo>`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DECLARADOS = join(dirname(fileURLToPath(import.meta.url)), 'contenido-declarado.json');

export const TOPES = { dui: 1, formaDeDui: 5, nombres: 10, nit: 5, fichas: 5, correos: 5, telefonos: 20, bytes: 200 * 1024 };

const DE_DATOS = new Set(['.json', '.jsonl', '.ndjson', '.csv', '.tsv', '.sql', '.html', '.htm', '.xml', '.txt', '.md', '.yml', '.yaml', '.rtf']);
const VOLCADO = new Set(['.jsonl', '.ndjson', '.csv', '.tsv', '.dump']);
const DIBUJO = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.icns', '.svg', '.avif', '.heic', '.ttf', '.otf', '.woff', '.woff2', '.mp3', '.wav', '.m4a', '.caf', '.mp4', '.mov', '.webm']);
const ES_PRUEBA = /(^|\/)(tests?|__tests__|entorno-pruebas)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const MARCA = /datos-inventados:\s*\S{4,}/;
// Git toma por binario un texto con un byte nulo (o uno en UTF-16) y no lo muestra.
const DE_TEXTO = [...DE_DATOS, '.dump', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.sh', '.css', '.svg'];

// ── Las cuentas ─────────────────────────────────────────────────────────────

export function duiCorrecto(nueve) {
    let suma = 0;
    for (let i = 0; i < 8; i++) suma += Number(nueve[i]) * (9 - i);
    return (10 - (suma % 10)) % 10 === Number(nueve[8]);
}

/** Se nota que no es de nadie: uno o dos dígitos repetidos, o en escalera. */
export function duiInventado(nueve) {
    const ocho = nueve.slice(0, 8);
    return new Set(ocho).size <= 2 || '0123456789'.includes(ocho) || '9876543210'.includes(ocho);
}

function duisDe(lineas, esDeDatos) {
    const vistos = new Set();
    for (const l of lineas) {
        for (const m of l.matchAll(/(?<![\w.-])(\d{8})-(\d)(?![\w-])/g)) vistos.add(m[1] + m[2]);
        // Sin guion son nueve cifras cualquiera: sólo en un archivo de datos o
        // donde la línea dice que es un documento.
        if (esDeDatos || /dui|nit|documento/i.test(l)) {
            for (const m of l.matchAll(/(?<![\w.-])(0\d{8})(?![\w.-])/g)) vistos.add(m[1]);
        }
    }
    return new Set([...vistos].filter((d) => duiCorrecto(d) && !duiInventado(d)));
}

const NUMERO = String.raw`["']?\s*[:=>]\s*["']?\+?[\d(][\d\s()-]{3,}`;
const CAMPOS = [
    ...['dui', 'nit', 'nrc', 'phone', 'telefono2?', 'tel[eé]fono', 'celular', 'whatsapp', 'pasaporte', 'nup', 'isss']
        .map((c) => new RegExp(String.raw`(?<![a-z])${c}${NUMERO}`, 'gi')),
    /(?<![a-z])(?:apellidos?|last_name|first_name)["']?\s*:\s*["'][^"'${}]{2,}/gi,
];

/** Lo que un `INSERT … VALUES` pone en columnas de persona: cuántas filas lo traen. */
function filasDeInsert(texto) {
    let mas = 0;
    for (const m of texto.matchAll(/insert\s+into\s+[\w."]+\s*\(([^)]*)\)\s*values\s*/gi)) {
        const cuales = m[1].split(',').map((c, i) => (/^\W*(dui|nit|nrc|phone|telefono2?|celular|whatsapp|email|correo|apellidos?)\W*$/i.test(c) ? i : -1)).filter((i) => i >= 0);
        if (!cuales.length) continue;
        let fila = null; let celda = ''; let comilla = false; let hondo = 0; let filas = 0;
        for (let i = m.index + m[0].length; i < texto.length; i++) {
            const x = texto[i];
            if (x === "'") { if (comilla && texto[i + 1] === "'") i++; else comilla = !comilla; continue; }
            if (comilla) { celda += x; continue; }
            if (x === '(' && ++hondo === 1) { fila = []; celda = ''; continue; }
            if (x === ')' && --hondo === 0) {
                fila.push(celda);
                if (cuales.some((k) => { const v = (fila[k] ?? '').trim(); return v.length > 1 && !/^null\b/i.test(v); })) filas++;
                continue;
            }
            if (x === ',' && hondo === 1) { fila.push(celda); celda = ''; continue; }
            if (hondo) celda += x;
            else if (x === ';' || !/[\s,]/.test(x)) break;
        }
        mas = Math.max(mas, filas);
    }
    return mas;
}

/** Cuántas fichas: el campo de persona que más se repite lleno. */
function fichasDe(lineas) {
    const texto = lineas.join('\n');
    return Math.max(filasDeInsert(texto), ...CAMPOS.map((re) => [...texto.matchAll(re)].length));
}

const COLUMNA_DE_PERSONA = /nombre completo|nombres?\b.*apellido|apellido|emplead|colaborador|cliente|paciente|\bdui\b|\bnit\b|tel[eé]fono|celular|correo|e-?mail|\bphone/i;

function telefonosDe(lineas, esDeDatos) {
    const vistos = new Set();
    for (const l of lineas) {
        for (const m of l.matchAll(/(?<![\w.-])([267]\d{3})[- ](\d{4})(?![\w-])/g)) vistos.add(m[1] + m[2]);
        if (!esDeDatos && !/tel|phone|celular|whatsapp/i.test(l)) continue;
        for (const m of l.matchAll(/(?<![\w.-])(?:\+?503)?([267]\d{7})(?![\w.-])/g)) {
            if (!/^20[0-4]\d(0[1-9]|1[0-2])([0-2]\d|3[01])$/.test(m[1])) vistos.add(m[1]); // una fecha
        }
    }
    return vistos;
}

function correosDe(lineas) {
    const vistos = new Set();
    for (const l of lineas) {
        for (const m of l.matchAll(/[\w.+-]{2,}@(?!\dx\.)([\w-]+\.[a-z][\w.]+)/gi)) {
            if (!/(^|\.)(example|ejemplo|test|prueba|pruebas|invalid|anthropic|github|farmasalud)\b/i.test(m[1])) vistos.add(m[0].toLowerCase());
        }
    }
    return vistos;
}

/** Con forma de DUI aunque no pase el dígito: en una lista, los mal escritos también son de alguien. */
function formasDeDui(lineas) {
    const vistos = new Set();
    for (const l of lineas) for (const m of l.matchAll(/(?<![\w.-])(\d{8})-\d(?![\w-])/g)) if (!duiInventado(m[1])) vistos.add(m[0]);
    return vistos;
}

// Nombres y apellidos corrientes: sólo sirven para reconocer que un texto es el
// nombre de una persona, y no el de un producto o una calle.
const CORRIENTES = new Set(('maria jose ana juan carlos luis rosa marta jorge francisco miguel manuel pedro antonio roberto mario oscar rafael ricardo '
    + 'julio cesar victor hugo daniel david fernando alberto alejandro eduardo sandra patricia claudia karla gloria blanca silvia carmen margarita '
    + 'elizabeth yesenia veronica marina isabel teresa mercedes elena beatriz lorena gabriela alejandra andrea sofia kevin josue wilfredo ernesto '
    + 'martinez hernandez lopez garcia rodriguez gonzalez perez sanchez ramirez flores rivera gomez diaz vasquez cruz reyes morales ramos aguilar '
    + 'mendoza chavez portillo alvarado guevara castro romero mejia orellana escobar menjivar guardado ayala rivas torres molina campos castillo '
    + 'alfaro serrano melgar ventura argueta amaya benitez bonilla calderon funes guerra henriquez landaverde machado melendez monge navarro '
    + 'pineda quintanilla recinos salazar santos sorto trejo urrutia velasquez villalta zelaya zepeda').split(' '));
const llano = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Nombres completos: tres palabras seguidas o más con mayúscula, y dos de ellas corrientes. */
function nombresDe(lineas) {
    const vistos = new Set();
    for (const l of lineas) {
        for (const m of l.matchAll(/(?<!\p{L})\p{Lu}\p{L}+(?:[ ,]+(?:de |del |la |los |DE |DEL |LA |LOS )*\p{Lu}\p{L}+){2,6}/gu)) {
            const n = llano(m[0]).split(/[ ,]+/);
            if (n.filter((x) => CORRIENTES.has(x)).length >= 2) vistos.add(n.join(' '));
        }
    }
    return vistos;
}

function nitsDe(lineas) {
    const vistos = new Set();
    for (const l of lineas) for (const m of l.matchAll(/(?<![\w-])\d{4}-\d{6}-\d{3}-\d(?![\w-])/g)) vistos.add(m[0]);
    return vistos;
}

/**
 * Lo que un archivo agrega → los motivos para frenar.
 * `f`: { ruta, lineas, quitadas, binario, encabezado, inventado }. `declarado`
 * perdona el tamaño, lo que no se puede leer, los nombres (los que firman una
 * ley), los teléfonos y los correos. Nunca un DUI ni una ficha.
 */
export function revisarArchivo(f, declarado = false) {
    const ext = extname(f.ruta).toLowerCase();
    const motivos = [];
    if (f.binario) {
        if (!DIBUJO.has(ext) && !declarado) motivos.push({ regla: 'no-se-lee', cuantos: 1 });
        return motivos;
    }
    const { lineas, quitadas = [] } = f;
    const prueba = ES_PRUEBA.test(f.ruta);
    if (prueba && f.inventado) return motivos;
    const datos = DE_DATOS.has(ext);
    const pasa = (regla, cuantos) => { if (cuantos > TOPES[regla]) motivos.push({ regla, cuantos }); };

    const nuevos = (buscar) => {
        const antes = buscar(quitadas, datos);
        return [...buscar(lineas, datos)].filter((x) => !antes.has(x)).length;
    };

    pasa('dui', nuevos(duisDe));
    pasa('formaDeDui', nuevos(formasDeDui));
    if (!prueba) pasa('nit', nuevos(nitsDe));
    if (datos) pasa('fichas', fichasDe(lineas) - fichasDe(quitadas));
    if ((ext === '.csv' || ext === '.tsv') && COLUMNA_DE_PERSONA.test(f.encabezado || '')) {
        pasa('fichas', lineas.filter((l) => l.trim()).length - quitadas.filter((l) => l.trim()).length - 1);
    }
    if (!declarado) {
        pasa('nombres', nuevos(nombresDe));
        if (!prueba && ext !== '.svg') {
            pasa('telefonos', nuevos(telefonosDe));
            pasa('correos', nuevos(correosDe));
        }
        if (VOLCADO.has(ext) || lineas.some((l) => /^COPY .+ FROM stdin/i.test(l))) {
            pasa('bytes', lineas.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0));
        }
    }
    return motivos;
}

/** El texto de `git diff -U0` o `git log -p` → [{ commit, ruta, lineas, quitadas, binario }]. */
export function leerDiff(texto) {
    const archivos = [];
    let actual = null;
    let enCuerpo = false;
    let commit = null;
    for (const cruda of texto.split('\n')) {
        if (cruda.startsWith('\0commit ')) { commit = cruda.slice(8); actual = null; continue; }
        const l = cruda.replace(/\0/g, '');
        if (l.startsWith('diff --git ')) {
            // La ruta del encabezado sirve para lo binario, que no trae `+++`.
            const mitad = /^diff --git a\/(.+) b\/(.+)$/.exec(l);
            actual = { ruta: mitad ? mitad[2] : l.slice(11), lineas: [], quitadas: [], binario: false, commit };
            archivos.push(actual);
            enCuerpo = false;
        } else if (!actual) continue;
        else if (l.startsWith('@@')) enCuerpo = true;
        else if (!enCuerpo && l.startsWith('+++ b/')) actual.ruta = l.slice(6).replace(/\t$/, '');
        else if (!enCuerpo && l.startsWith('deleted file')) actual.borrado = true;
        else if (!enCuerpo && l.startsWith('Binary files ')) actual.binario = !actual.borrado;
        else if (enCuerpo && l.startsWith('+')) actual.lineas.push(l.slice(1));
        else if (enCuerpo && l.startsWith('-')) actual.quitadas.push(l.slice(1));
    }
    return archivos.filter((a) => a.binario || a.lineas.length);
}

// ── Git ─────────────────────────────────────────────────────────────────────

let atributos;
const git = (...a) => execFileSync('git', ['-c', 'core.quotepath=off', '-c', `core.attributesFile=${atributos}`, ...a],
    { encoding: 'utf8', maxBuffer: 2 ** 30, stdio: ['ignore', 'pipe', 'pipe'] });
const FORMA = ['-U0', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

/** Lo que hay que ir a leer al archivo: el encabezado de un CSV y la marca de una prueba. */
function conSuArchivo(archivos, donde) {
    for (const a of archivos) {
        const csv = /\.[ct]sv$/i.test(a.ruta);
        const prueba = ES_PRUEBA.test(a.ruta);
        if (a.binario || !(csv || prueba)) continue;
        const texto = git('show', `${donde ?? a.commit}:${a.ruta}`).replace(/\0/g, '');
        if (csv) a.encabezado = texto.split('\n', 1)[0];
        if (prueba) a.inventado = MARCA.test(texto);
    }
    return archivos;
}

/** El `git hash-object` del archivo tal como queda: declarar vale para ese contenido, no para la ruta. */
const contenidoDe = (a, [modo]) => git('rev-parse', `${modo === '--hook' ? '' : a.commit}:${a.ruta}`).trim();

function loQueSeAgrega([modo, uno, dos]) {
    if (modo === '--hook') return conSuArchivo(leerDiff(git('diff', '--cached', ...FORMA)), '');
    let cuales;
    if (modo === '--subir' && uno) cuales = [uno, '--not', '--remotes=origin'];
    else if (modo === '--rango' && uno && dos) cuales = [dos, '--not', uno];
    else throw new Error('Falta decir qué mirar: --hook, --subir <commit> o --rango <a> <b>');
    // En una unión se mira sólo lo que se escribió al resolverla: lo demás ya
    // está en los commits que une.
    return conSuArchivo(leerDiff(git('log', '-p', '--root', '--format=%x00commit %H', '--diff-merges=remerge', ...FORMA, ...cuales, '--')));
}

const DICE = {
    dui: (n) => `${n} números de documento`,
    formaDeDui: (n) => `${n} números con forma de documento`,
    nombres: (n) => `${n} nombres de personas`,
    nit: (n) => `${n} NIT`,
    fichas: (n) => `${n} fichas de personas`,
    telefonos: (n) => `${n} teléfonos`,
    correos: (n) => `${n} correos`,
    bytes: (n) => `un volcado de ${Math.round(n / 1024)} KB`,
    'no-se-lee': () => 'un archivo que no se puede leer desde aquí',
};

function correr(args) {
    atributos = join(mkdtempSync(join(tmpdir(), 'contenido-')), 'atributos');
    writeFileSync(atributos, DE_TEXTO.map((x) => `*${x} diff\n`).join(''));
    const declarados = existsSync(DECLARADOS) ? JSON.parse(readFileSync(DECLARADOS, 'utf8')) : {};
    const archivos = loQueSeAgrega(args);
    if (!archivos.length) {
        console.log('· contenido: no había nada que revisar.');
        return 0;
    }
    const hallazgos = archivos.flatMap((f) => {
        const d = declarados[f.ruta];
        const m = revisarArchivo(f, Boolean(d?.motivo?.trim() && d.contenido === contenidoDe(f, args)));
        return m.length ? [{ ruta: f.ruta, m }] : [];
    });
    if (!hallazgos.length) {
        console.log('✓ contenido: en orden.');
        return 0;
    }
    if (process.env.GITHUB_ACTIONS) {
        console.error(`✗ Revisa el contenido de los archivos nuevos (${hallazgos.length}). En tu computadora: npm run gate:contenido`);
        return 1;
    }
    console.error('\n✗ Revisa el contenido de los archivos nuevos:\n');
    for (const h of hallazgos.slice(0, 30)) console.error(`    ${h.ruta}: ${h.m.map((x) => DICE[x.regla](x.cuantos)).join(', ')}`);
    if (hallazgos.length > 30) console.error(`    … y ${hallazgos.length - 30} más`);
    console.error(`
  Sácalo del commit y guárdalo fuera del repositorio.
  Si es una prueba, usa un DUI que se note inventado (00000000-0, 01234567-8),
  o ponle la marca «datos-inventados: <motivo>».
  Si no tiene datos de nadie (un manual, un catálogo), decláralo en
  scripts/contenido-declarado.json: { "<ruta>": { "motivo": "…", "contenido":
  "<git hash-object del archivo>" } }. El motivo es público: no digas qué trae.
  Un DUI o una ficha no se declaran.
`);
    return 1;
}

// `realpathSync`: por una ruta con un enlace simbólico no se reconocía y salía
// en verde sin haber mirado nada.
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
    try {
        process.exitCode = correr(process.argv.length > 2 ? process.argv.slice(2) : ['--subir', 'HEAD']);
    } catch (e) {
        // El motivo puede traer una ruta: en GitHub no se escribe.
        console.error('✗ contenido: no se pudo revisar, así que no pasa.', process.env.GITHUB_ACTIONS ? '' : e.message);
        process.exitCode = 1;
    } finally {
        if (atributos) rmSync(dirname(atributos), { recursive: true, force: true });
    }
}
