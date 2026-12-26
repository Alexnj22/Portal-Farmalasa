// Lo que se montó A MANO en el entorno de pruebas (2026-12-25).
//
// Una versión que todavía no va a producción se prueba en el branch: su SQL con
// `execute_sql` y sus edge functions con `functions deploy`. La pasada diaria no
// lo sabía, y lo borraba de dos formas:
//   · el 24-dic una migración de producción chocó con lo mismo ya montado, el
//     push falló y el branch se REHIZO desde cero: se perdió todo, datos incluidos;
//   · el 25-dic faltaba UNA migración: el push la aplicó y, de paso, volvió a
//     subir las funciones de producción encima de las que se estaban probando.
//
// Lo montado queda anotado con su contenido. La lista vive EN el branch
// (`montado_a_mano.piezas`) y no en el repo: el repo es público, y lo que se
// prueba todavía no puede salir. `montar.mjs` deja además una copia en esta
// máquina (`.git/montado-en-pruebas/`).
//
// La salida de la tarea también es pública: cada mensaje va en dos textos, el que
// puede leer cualquiera (número de pieza, versión y código del error) y el
// detalle, que sólo sale en esta máquina y en `montado_a_mano.avisos`.
//
// Aquí no se habla con Supabase: `sql`, `desplegar` y el resto se reciben. Las
// decisiones son funciones puras, y las prueba `tests/unit/montadoEnPruebas.test.js`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TABLA = 'montado_a_mano.piezas';
export const CREAR_LISTA = `
create schema if not exists montado_a_mano;
revoke all on schema montado_a_mano from public, anon, authenticated;
create table if not exists montado_a_mano.piezas (
    id bigint generated always as identity primary key,
    tipo text not null check (tipo in ('sql', 'siembra', 'funcion')),
    nombre text not null,
    huella text not null,
    contenido jsonb not null,
    instalada text,
    created_at timestamptz not null default now(),
    unique (tipo, nombre));
create table if not exists montado_a_mano.avisos (
    clave text primary key, motivo text not null, created_at timestamptz not null default now());
alter table montado_a_mano.piezas enable row level security;
alter table montado_a_mano.avisos enable row level security;
revoke all on all tables in schema montado_a_mano from public, anon, authenticated;`;

export const huellaDe = (texto) => crypto.createHash('md5').update(texto).digest('hex');
/** Un literal de SQL. El contenido trae comillas y `$$`: la etiqueta sale de su propia huella. */
export const literal = (texto) => {
    const et = `$m${huellaDe(texto)}$`;
    return `${et}${texto}${et}`;
};

/** ¿Trae una clave escrita? La lista se guarda y se copia: ahí no puede ir ninguna. */
export const pareceClave = (texto) => /\beyJ[\w-]{15,}\.eyJ[\w-]{15,}\.|\bsb(?:p|_secret|_publishable)_\w{20,}|\bsk-[\w-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY/.test(texto);

/**
 * Un error, sin lo que pueda traer del SQL o del código montado: de la base, el
 * código; de una llamada, la ruta y el estado. De uno que no conoce no sale nada de
 * su texto: el que quiera decir algo lleva su propio `publico` (`errorPropio`).
 */
export const errorPropio = (publico, detalle = '') => Object.assign(new Error(detalle ? `${publico}: ${detalle}` : publico), { publico });
export function errorPublico(e) {
    if (e?.publico) return e.publico;
    const m = String(e?.message ?? '');
    const llamada = m.match(/^(?:Vercel )?[A-Z]+ \S+ → \d+/)?.[0];
    const codigo = m.match(/\bERROR:\s+([0-9A-Z]{5}):/)?.[1];
    if (llamada || codigo) return [llamada, codigo && `error ${codigo}`].filter(Boolean).join(', ');
    const cual = e?.code ?? (e?.name === 'Error' ? null : e?.name);
    return cual ? `error ${cual}` : 'error sin código';
}
const numeros = (piezas) => (piezas.length === 1 ? `la pieza ${piezas[0].id}` : `las piezas ${piezas.map((p) => p.id).join(', ')}`);

/** El mismo SQL, sin renglones de comentario ni espacios: la migración archivada suele traer otro encabezado. */
export const normalizar = (sql) => String(sql ?? '').split('\n').filter((l) => !/^\s*--/.test(l)).join(' ')
    .replace(/\s+/g, ' ').replace(/[\s;]+$/, '').trim();

/** Las funciones y tablas que toca un SQL. No ve lo que arma un `EXECUTE`. */
export function objetosDe(sql) {
    const s = String(sql ?? '').split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
    const de = (re, tipo) => [...s.matchAll(re)].map((m) => `${tipo}:${m[1].toLowerCase()}`);
    return [...new Set([
        ...de(/\b(?:create(?:\s+or\s+replace)?|drop)\s+function\s+(?:if\s+exists\s+)?(?:"?public"?\.)?"?([a-z_][\w]*)"?/gi, 'f'),
        ...de(/\b(?:create|alter|drop)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?(?:"?public"?\.)?"?([a-z_][\w]*)"?/gi, 't'),
        ...de(/\b(?:create|alter|drop)\s+policy\s+[\s\S]{1,200}?\bon\s+(?:"?public"?\.)?"?([a-z_][\w]*)"?/gi, 't'),
    ])].sort();
}

/** Cómo está cada objeto en una base. Se corre igual en las dos y se comparan las respuestas. */
export function consultaDeObjetos(objetos) {
    const de = (t) => objetos.filter((o) => o.startsWith(`${t}:`)).map((o) => `'${o.slice(2).replace(/'/g, "''")}'`).join(',') || "''";
    return `select 'f:' || p.proname as objeto,
                   md5(string_agg(pg_get_functiondef(p.oid), '|' order by pg_get_function_identity_arguments(p.oid))) as huella
              from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind <> 'a' and p.proname in (${de('f')}) group by p.proname
            union all
            select 't:' || c.relname,
                   md5((select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull || ' '
                                          || coalesce(pg_get_expr(d.adbin, d.adrelid), ''), '|' order by a.attname)
                          from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
                         where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)
                    || coalesce((select string_agg(o.conname || ' ' || pg_get_constraintdef(o.oid), '|' order by o.conname)
                                   from pg_constraint o where o.conrelid = c.oid and o.contype <> 'n'), '')
                    || coalesce((select string_agg(pl.polname || ' ' || pl.polcmd::text || ' ' || coalesce(pg_get_expr(pl.polqual, pl.polrelid), '')
                                          || ' ' || coalesce(pg_get_expr(pl.polwithcheck, pl.polrelid), ''), '|' order by pl.polname)
                                   from pg_policy pl where pl.polrelid = c.oid), '') || c.relrowsecurity)
              from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relname in (${de('t')})`;
}

const enMapa = (filas) => new Map((filas ?? []).map((f) => [f.objeto, f.huella]));

/**
 * Qué hacer con cada migración que le falta al branch, en orden:
 *   · `anotar`    ya estaba montada y quedó igual que en producción;
 *   · `aplicar`   no tiene que ver con lo montado;
 *   · `parar`     está montada distinta, o toca lo mismo que algo montado.
 * Al primer `parar` no se decide más: lo que sigue puede depender de ésa.
 */
export function decidir({ faltan, lista, enProduccion, enPruebas }) {
    const prod = enMapa(enProduccion), pru = enMapa(enPruebas);
    const montadas = lista.filter((p) => p.tipo === 'sql' && !p.instalada)
        .map((p) => ({ ...p, texto: normalizar(p.contenido.sql), objetos: objetosDe(p.contenido.sql) }));
    const porInstalar = [...montadas];
    const plan = [];
    for (const [i, m] of faltan.entries()) {
        const texto = normalizar(m.sql), suyos = objetosDe(m.sql);
        const k = porInstalar.findIndex((p) => p.nombre === m.name || (texto && p.texto === texto));
        if (k < 0) {
            const choca = porInstalar.filter((p) => p.objetos.some((o) => suyos.includes(o)));
            if (choca.length) {
                plan.push({ accion: 'parar', ...m, piezas: choca.map((p) => p.nombre), publico: `toca lo mismo que ${numeros(choca)}`,
                    motivo: `toca lo mismo que «${choca.map((p) => p.nombre).join('», «')}» (${suyos.filter((o) => choca.some((p) => p.objetos.includes(o))).map((o) => o.slice(2)).join(', ')})` });
                break;
            }
            plan.push({ accion: 'aplicar', ...m });
            continue;
        }
        const [p] = porInstalar.splice(k, 1);
        if (p.texto !== texto) {
            plan.push({ accion: 'parar', ...m, piezas: [p.nombre], publico: `no es el mismo SQL que ${numeros([p])}`, motivo: 'lo que se instaló en producción no es el mismo SQL que se montó en pruebas' });
            break;
        }
        // Lo que otra pieza montada, o una migración posterior, cambia después no se compara.
        const despues = new Set([...montadas.slice(montadas.findIndex((x) => x.nombre === p.nombre) + 1).filter((x) => porInstalar.includes(x)).flatMap((x) => x.objetos),
            ...faltan.slice(i + 1).flatMap((x) => objetosDe(x.sql))]);
        const distintos = p.objetos.filter((o) => !despues.has(o) && prod.get(o) !== pru.get(o));
        if (distintos.length) {
            plan.push({ accion: 'parar', ...m, piezas: [p.nombre], publico: `en pruebas quedó distinto lo de ${numeros([p])}`, motivo: `en pruebas quedó distinto: ${distintos.map((o) => o.slice(2)).join(', ')}` });
            break;
        }
        plan.push({ accion: 'anotar', ...m, piezas: [p.nombre] });
    }
    return plan;
}

// ── Las edge functions ──────────────────────────────────────────────────────

/** `index.ts` y todo lo que importa con ruta relativa: { 'supabase/functions/x/index.ts': texto }. */
export function archivosDeFuncion(raiz, slug) {
    const base = 'supabase/functions', salida = {}, cola = [`${base}/${slug}/index.ts`];
    for (const extra of ['deno.json', 'import_map.json']) if (fs.existsSync(path.join(raiz, base, slug, extra))) cola.push(`${base}/${slug}/${extra}`);
    while (cola.length) {
        const rel = cola.pop();
        if (rel in salida) continue;
        const abs = path.join(raiz, rel);
        if (!fs.existsSync(abs)) { if (rel.endsWith('/index.ts')) return null; throw new Error(`Falta ${rel}, que importa «${slug}».`); }
        const texto = fs.readFileSync(abs, 'utf8');
        salida[rel] = texto;
        if (!/\.(ts|js|mjs)$/.test(rel)) continue;
        for (const m of texto.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) cola.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
    }
    return salida;
}

export const huellaDeArchivos = (a) => huellaDe(Object.keys(a).sort().map((k) => `${k}\n${a[k]}`).join('\n'));

/** ¿Esa función ya está igual en este árbol (main)? */
export function yaEstaEnMain(raiz, pieza) {
    let deMain = null;
    try { deMain = archivosDeFuncion(raiz, pieza.nombre); } catch { return false; }
    return Boolean(deMain) && huellaDeArchivos(deMain) === huellaDeArchivos(pieza.contenido.archivos);
}

// ── La lista ────────────────────────────────────────────────────────────────

export const anotarPieza = ({ id = null, tipo, nombre, contenido, instalada = null }) => {
    const texto = tipo === 'funcion' ? huellaDeArchivos(contenido.archivos) : huellaDe(contenido.sql);
    const q = (v) => (v == null ? 'null' : literal(String(v)));
    return `insert into ${TABLA} (${id ? 'id, ' : ''}tipo, nombre, huella, contenido, instalada)${id ? ' overriding system value' : ''}
        values (${id ? `${Number(id)}, ` : ''}${q(tipo)}, ${q(nombre)}, ${q(texto)}, ${q(JSON.stringify(contenido))}::jsonb, ${q(instalada)})
        on conflict (tipo, nombre) do update set huella = excluded.huella, contenido = excluded.contenido, instalada = excluded.instalada;`;
};

/** Lo montado, en su orden. Sin la tabla no hay nada montado; cualquier otro fallo SE LANZA. */
export async function leerLista(sql, ref) {
    const [hay] = await sql(ref, `select to_regclass('${TABLA}') is not null as hay`);
    if (!hay?.hay) return [];
    return (await sql(ref, `select id, tipo, nombre, huella, contenido, instalada from ${TABLA} order by id`)) ?? [];
}

// ── La pasada diaria ────────────────────────────────────────────────────────

/**
 * Pone al día un branch que tiene cosas montadas, sin borrarlas. Devuelve
 * `{ rehacer, motivo, publico }` si no hay otra salida; nunca lo rehace por su cuenta.
 * `io`: sql, avisar (rojo) y decir —`(publico, detalle)`—, traerFunciones (el push), desplegar.
 */
export async function ponerAlDiaConLoMontado({ io, prodRef, ref, faltan, huerfanas, lista, aplicar }) {
    if (huerfanas.length) {
        const motivo = `el branch tiene ${huerfanas.length} migración(es) que producción no tiene`;
        return { rehacer: true, motivo, publico: motivo };
    }
    const objetos = [...new Set(lista.filter((p) => p.tipo === 'sql').flatMap((p) => objetosDe(p.contenido.sql)))];
    const q = consultaDeObjetos(objetos);
    const [enProduccion, enPruebas] = objetos.length ? await Promise.all([io.sql(prodRef, q), io.sql(ref, q)]) : [[], []];
    const plan = decidir({ faltan, lista, enProduccion, enPruebas });
    let hechas = 0;
    for (const p of plan) {
        const quien = `${p.version}_${p.name}`;
        if (p.accion === 'parar') {
            io.avisar(`La migración ${p.version} no se puso en pruebas: ${p.publico}. No se rehace nada. Vuelve a montar la pieza, o quítala de la lista.`, `${quien}: ${p.motivo}`);
            return { rehacer: false, parado: true };
        }
        if (!aplicar) { io.decir(`  haría: ${p.accion} ${p.version}`, quien); continue; }
        const anotar = `insert into supabase_migrations.schema_migrations (version, name, statements)
            values (${literal(p.version)}, ${literal(p.name ?? '')}, array[${literal(p.sql)}]) on conflict (version) do nothing;`;
        if (p.accion === 'anotar') {
            await io.sql(ref, `${anotar}\nupdate ${TABLA} set instalada = ${literal(p.version)} where tipo = 'sql' and nombre in (${p.piezas.map(literal).join(', ')});`, { escribe: true });
            io.decir(`✓ ${p.version} ya estaba montada igual: queda anotada.`, quien);
        } else {
            // En una sola llamada: aplicada sin anotar, mañana chocaría con ella misma.
            try { await io.sql(ref, `${p.sql}\n;\n${anotar}`, { escribe: true }); } catch (e) {
                return { rehacer: true, publico: `la migración ${p.version} no se pudo aplicar (${errorPublico(e)})`, motivo: `«${quien}» no se pudo aplicar: ${e.message}` };
            }
            io.decir(`✓ ${p.version} aplicada.`, quien);
        }
        hechas++;
    }
    if (hechas) {
        // El push trae las funciones de producción: después van las montadas.
        await io.traerFunciones();
        await montarFunciones({ io, ref, lista });
    }
    return { rehacer: false };
}

export async function montarFunciones({ io, ref, lista }) {
    for (const p of lista.filter((x) => x.tipo === 'funcion')) {
        if (io.enMain(p)) continue;
        try { await io.desplegar(ref, p); io.decir(`✓ Función montada otra vez: pieza ${p.id}.`, p.nombre); } catch (e) {
            io.avisar(`No se volvió a montar la función de la pieza ${p.id} (${errorPublico(e)}).`, `${p.nombre}: ${e.message}`);
        }
    }
}

/** ¿Ese SQL ya llegó por una migración, aunque lleve otro nombre? */
export const yaLlego = (p, migraciones) => p.tipo === 'sql' && migraciones.some((m) => m.name === p.nombre || normalizar(m.sql) === normalizar(p.contenido.sql));

/** Lo de la copia local que falta montar, en orden: SQL, datos de muestra y funciones. */
export function faltanDeLaCopia({ copia, lista, migraciones }) {
    const orden = { sql: 0, siembra: 1, funcion: 2 };
    const ya = new Set(lista.map((p) => `${p.tipo} ${p.nombre}`));
    return copia.filter((p) => !p.instalada && !ya.has(`${p.tipo} ${p.nombre}`) && !yaLlego(p, migraciones))
        .sort((a, b) => orden[a.tipo] - orden[b.tipo] || a.id - b.id);
}

/** Después de rehacer: primero se guarda la lista en el branch nuevo, y luego se monta. */
export async function volverAMontar({ io, ref, lista, enProduccion, tipos }) {
    let sigue = true;
    for (const p of lista.filter((x) => tipos.includes(x.tipo) && x.tipo !== 'funcion')) {
        if (p.tipo === 'sql' && (p.instalada || yaLlego(p, enProduccion))) continue;
        if (!sigue) { io.avisar(`Sin montar: la pieza ${p.id} (va después de una que falló).`, p.nombre); continue; }
        try { await io.sql(ref, p.contenido.sql, { escribe: true }); io.decir(`✓ Montado otra vez: pieza ${p.id}.`, p.nombre); } catch (e) {
            io.avisar(`No se volvió a montar la pieza ${p.id} (${errorPublico(e)}).`, `${p.nombre}: ${e.message}`);
            if (p.tipo === 'sql') sigue = false;
        }
    }
    if (tipos.includes('funcion')) await montarFunciones({ io, ref, lista });
}

export async function guardarLista({ io, ref, lista }) {
    await io.sql(ref, CREAR_LISTA, { escribe: true });
    // Con su mismo número: es lo único que dice la salida de la tarea.
    for (const p of lista) await io.sql(ref, anotarPieza(p), { escribe: true });
    await io.sql(ref, `select setval(pg_get_serial_sequence('${TABLA}', 'id'), greatest((select max(id) from ${TABLA}), 1))`, { escribe: true });
}

/** El detalle de la última pasada. No va a la salida de la tarea; se lee con `npm run pruebas:montar`. */
export async function guardarDetalle({ io, ref, detalle }) {
    if (!detalle.length) return;
    await io.sql(ref, `insert into montado_a_mano.avisos (clave, motivo) values ('detalle', ${literal(detalle.join('\n'))})
        on conflict (clave) do update set motivo = excluded.motivo, created_at = now()`, { escribe: true });
}

/** Lo que ya llegó a main y sobra en la lista. */
export const yaInstaladas = (lista, enMain) => lista.filter((p) => (p.tipo === 'sql' && p.instalada) || (p.tipo === 'funcion' && enMain(p)));

/**
 * Rehacer borra lo que la gente está usando para probar. La primera pasada que
 * lo necesita sólo avisa; la del día siguiente lo hace si sigue haciendo falta.
 */
export async function yaSeAviso({ io, ref, motivo, publico, aplicar }) {
    const [antes] = await io.sql(ref, `select 1 as ya from montado_a_mano.avisos where clave = 'rehacer' and created_at between now() - interval '36 hours' and now() - interval '12 hours'`);
    if (antes) return true;
    if (aplicar) {
        await io.sql(ref, `insert into montado_a_mano.avisos (clave, motivo) values ('rehacer', ${literal(motivo)}) on conflict (clave) do update
            set motivo = excluded.motivo, created_at = case when avisos.created_at < now() - interval '36 hours' then now() else avisos.created_at end`, { escribe: true });
    }
    io.avisar(`Hay que rehacer el branch de pruebas: ${publico}. Se rehace en la pasada de MAÑANA si sigue igual: se pierden los datos de prueba, y lo de la lista se vuelve a montar solo.`, motivo);
    return false;
}
