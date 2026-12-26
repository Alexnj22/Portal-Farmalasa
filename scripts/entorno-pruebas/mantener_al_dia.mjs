#!/usr/bin/env node
// Mantiene el entorno de pruebas (branch `staging`) igual a producción.
//
//   SUPABASE_ACCESS_TOKEN=sbp_… node scripts/entorno-pruebas/mantener_al_dia.mjs            # sólo mira
//   SUPABASE_ACCESS_TOKEN=sbp_… node scripts/entorno-pruebas/mantener_al_dia.mjs --aplicar  # lo pone al día
//   SUPABASE_ACCESS_TOKEN=sbp_… node scripts/entorno-pruebas/mantener_al_dia.mjs --env      # reescribe .env.staging
//   … --vercel   # apunta las variables Preview de Vercel al branch actual y recompila dev
//   … --github-env   # en CI: exporta URL y clave anónima del branch actual a $GITHUB_ENV
//
// Lo corre todos los días `.github/workflows/entorno-pruebas.yml`.
//
// ── Por qué existe ────────────────────────────────────────────────────────────
// El branch no se actualiza solo. El 2026-08-24 tenía 130 migraciones de atraso;
// el 2026-09-23, un mes después de rehacerlo, 455 (546 contra 1,001). Nadie lo
// notaba hasta que una medición contra él hablaba de un portal que ya no existía.
//
// ── Qué hace, y por qué en este orden ─────────────────────────────────────────
//   1. Iguales → sólo corre las fechas a hoy y los permisos de la cuenta de pruebas.
//   2. Si le faltan migraciones → `push` (aplica las que faltan, conserva datos).
//   3. Si el push falla, o el branch tiene migraciones que producción no tiene
//      → REHACERLO: quitarle «permanente», borrarlo y crearlo de nuevo con el
//      mismo nombre. Sale con las 1,000+ migraciones y las semillas.
//
// Lo de (3) no es exageración, está medido el 2026-09-23:
//   · `reset` NO sirve: reconstruye con la historia PROPIA del branch (se quedó
//     en 546) y además deja vivos los objetos creados a mano.
//   · `push` falla con cualquier resto de un ensayo: probar DDL con `execute_sql`
//     —que es lo que manda CLAUDE.md— deja en el branch tablas y policies que la
//     migración real de producción después quiere crear. Pasó con
//     `security_config` («policy … already exists») y cortó el push en la 37.
// O sea que el branch se ensucia por usarlo bien, y la única limpieza completa
// es rehacerlo. Es un entorno de pruebas: rehacerlo es barato.
//
// Rehacerlo CAMBIA su dirección (`ref`). Por eso `--env` reescribe
// `.env.staging` desde la API: URL y clave anónima del branch nuevo, y las dos
// claves que no son de Supabase se copian del `.env`.
//
// ── Y avisarle a Vercel (2026-09-26) ─────────────────────────────────────────
// `dev.farmasalud.lat` —la rama `sesion/nucleo` en Vercel— compila con las
// variables *Preview* `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`. El
// 26-sep el push falló en la migración 12 de 47, el branch se rehizo, cambió
// de `ref`… y dev siguió apuntando al viejo, que ya no existía: el entorno de
// pruebas no cargaba y la corrida figuraba en VERDE. Desde entonces, al
// rehacerlo:
//   · con `VERCEL_TOKEN`, se actualizan esas dos variables y se recompila el
//     último despliegue de la rama de pruebas;
//   · sin él, la corrida termina en ROJO y dice qué falta. Un entorno roto que
//     da verde es peor que uno que avisa.

// ── Y las pruebas de CI (2026-09-28) ─────────────────────────────────────────
// `Playwright smoke` corría contra PRODUCCIÓN en cada push, con credenciales de
// un secreto que dejó de servir: ~90 logins fallidos al día en el registro de
// Auth —que ahí se leen igual que alguien probando contraseñas— y ninguna
// corrida verde desde el 22-sep. Hoy corre contra este branch, y la dirección
// NO va en un secreto por lo mismo que Vercel: cambia al rehacerlo. `--github-env`
// la averigua en cada corrida.

// ── Lo montado a mano (2026-12-25) ───────────────────────────────────────────
// Si el branch tiene una lista de cosas montadas a mano (`montado.mjs`), no se
// usa el push para las migraciones ni se rehace de una vez: se aplican una por
// una, se vuelven a montar sus funciones, y rehacer se avisa un día antes.
// Sin `--aplicar` dice qué haría con cada una y no escribe nada.

// ── Lo que NO hace ────────────────────────────────────────────────────────────
// Nunca escribe en producción: a producción sólo le LEE la lista de migraciones,
// y `sql()` se niega a correr escrituras contra ella.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reponerDistribucion } from './distribucion.mjs';
import { desplegarPieza } from './desplegar_pieza.mjs';
import { errorPropio, errorPublico, guardarDetalle, guardarLista, leerLista, ponerAlDiaConLoMontado, volverAMontar, yaEstaEnMain, yaInstaladas, yaSeAviso } from './montado.mjs';
import { conSuTexto, repararSinTexto } from './sin_texto.mjs';

const PROD = 'sacecdkdmsdvgqnrsett';
const NOMBRE = 'staging';
const API = 'https://api.supabase.com/v1';
const aplicar = process.argv.includes('--aplicar');
const soloEnv = process.argv.includes('--env');
const soloVercel = process.argv.includes('--vercel');   // apunta Vercel al branch actual, sin tocar nada más
const soloGithubEnv = process.argv.includes('--github-env');
const token = process.env.SUPABASE_ACCESS_TOKEN;
const aqui = path.dirname(fileURLToPath(import.meta.url));
const raiz = path.resolve(aqui, '..', '..');

if (!token) {
    console.error('Falta SUPABASE_ACCESS_TOKEN (token personal de Supabase, «sbp_…»).');
    process.exit(1);
}

async function api(metodo, ruta, cuerpo) {
    const r = await fetch(`${API}${ruta}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        signal: AbortSignal.timeout(180_000),
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`${metodo} ${ruta} → ${r.status}: ${texto.slice(0, 300)}`);
    return texto ? JSON.parse(texto) : null;
}

async function sql(ref, query, { escribe = false } = {}) {
    if (escribe && ref === PROD) throw errorPropio('Negado: este script no escribe en producción.');
    return api('POST', `/projects/${ref}/database/query`, { query });
}

const versiones = async (ref) =>
    (await sql(ref, 'select version from supabase_migrations.schema_migrations order by version'))
        .map((f) => f.version);

const buscarBranch = async () =>
    (await api('GET', `/projects/${PROD}/branches`)).find((x) => x.name === NOMBRE) || null;

async function esperar(nombre) {
    const hasta = Date.now() + 40 * 60_000;
    for (;;) {
        await new Promise((r) => setTimeout(r, 20_000));
        const b = await buscarBranch();
        const estado = b?.status;
        if (estado === 'FUNCTIONS_DEPLOYED' || estado === 'MIGRATIONS_PASSED') return b;
        if (estado === 'MIGRATIONS_FAILED' || estado === 'FUNCTIONS_FAILED') return b;
        if (Date.now() > hasta) throw errorPropio(`Pasaron 40 minutos y «${nombre}» sigue en ${estado}.`);
    }
}

/**
 * El branch sigue aplicando migraciones un rato DESPUÉS de reportar su estado
 * final. Medido el 2026-11-17: comparado al instante faltaban 2, y minutos
 * después estaba igual a producción. Esa falsa diferencia cortaba la corrida
 * antes de `herramientas()` — sin datos sembrados — y los crons que nacieron
 * con esas 2 últimas migraciones quedaron llamando a PRODUCCIÓN (4, uno cada
 * minuto), porque se apagaron antes de que existieran. Se espera hasta 10
 * minutos a que deje de cambiar.
 */
async function esperarMigraciones(ref) {
    const hasta = Date.now() + 10 * 60_000;
    let c = comparar(await versiones(PROD), await versiones(ref));
    while (!c.igual && c.huerfanas.length === 0 && Date.now() < hasta) {
        await new Promise((r) => setTimeout(r, 20_000));
        c = comparar(await versiones(PROD), await versiones(ref));
    }
    return c;
}

function comparar(prod, branch) {
    const enProd = new Set(prod);
    const huerfanas = branch.filter((v) => !enProd.has(v));
    return {
        huerfanas,
        faltan: prod.filter((v) => !branch.includes(v)).length,
        igual: huerfanas.length === 0 && prod.length === branch.length,
    };
}

/**
 * Los permisos de las tablas, iguales a los de producción.
 *
 * Medido el 2026-09-26 en un branch recién rehecho: **382 permisos de menos en
 * 144 tablas** para `anon`, `authenticated` y `service_role` —cortes de caja,
 * metas, bitácoras, promociones, puntos, las líneas de traslado de pedidos…—.
 * En producción esas tablas nacieron con los privilegios por defecto del
 * panel; el branch las arma por migraciones y no los hereda. El portal de
 * pruebas quedaba con esos módulos vacíos («permission denied for table»), y
 * se leía como un defecto del portal.
 *
 * Sólo AGREGA lo que producción tiene y el branch no; nunca quita. A
 * producción sólo le lee la lista.
 */
async function igualarPermisosDeTablas(ref) {
    // Del catálogo (`pg_class` + `aclexplode`), no de `information_schema`:
    // las vistas de information_schema chequean privilegios fila por fila y en
    // producción la de columnas daba «statement timeout» (2026-12-12: la
    // corrida programada y la manual salieron en rojo ahí). Misma respuesta,
    // medida fila por fila contra la vista vieja: sin vistas materializadas ni
    // MAINTAIN, que information_schema no muestra.
    const q = `select r.rolname as grantee, c.relname as table_name,
                      string_agg(distinct a.privilege_type, ', ' order by a.privilege_type) as privs
                 from pg_class c
                 cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                 join pg_roles r on r.oid = a.grantee
                where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'p', 'f')
                  and r.rolname in ('anon', 'authenticated', 'service_role')
                  and a.privilege_type <> 'MAINTAIN'
                group by 1, 2`;
    const [prod, br] = await Promise.all([sql(PROD, q), sql(ref, q)]);
    const tiene = new Map(br.map((r) => [`${r.grantee}|${r.table_name}`, new Set(r.privs.split(', '))]));
    const existe = new Set(br.map((r) => r.table_name));
    const grants = [];
    for (const r of prod) {
        const ya = tiene.get(`${r.grantee}|${r.table_name}`) ?? new Set();
        const faltan = r.privs.split(', ').filter((p) => !ya.has(p));
        // Una tabla que el branch no tiene (todavía) no se toca: la trae el push.
        if (faltan.length && (existe.has(r.table_name) || ya.size)) {
            grants.push(`GRANT ${faltan.join(', ')} ON public."${r.table_name}" TO ${r.grantee};`);
        }
    }
    if (grants.length) await sql(ref, grants.join('\n'), { escribe: true });
    console.log(`✓ Permisos de tablas: ${grants.length ? `${grants.length} igualados a producción` : 'ya iguales a producción'}.`);

    // Las SECUENCIAS (2026-12-22): al rehacerse, el branch nacía sin permiso en
    // 267 de 340 y la app de clientes contestaba 503 al entrar («permission
    // denied for sequence»). `relkind` va en un CASE: sin él, Postgres puede
    // preguntar por un índice antes de filtrar y la consulta falla.
    const qs = `select c.relname as s, r.rolname as rol from pg_class c
                 cross join (values ('anon'), ('authenticated'), ('service_role')) r(rolname)
                where c.relnamespace = 'public'::regnamespace
                  and case when c.relkind = 'S' then has_sequence_privilege(r.rolname, c.oid, 'usage') else false end`;
    const [sp, sb, hay] = await Promise.all([sql(PROD, qs), sql(ref, qs),
        sql(ref, "select relname as s from pg_class where relkind = 'S' and relnamespace = 'public'::regnamespace")]);
    const conPermiso = new Set(sb.map((r) => `${r.rol}|${r.s}`)), sec = new Set(hay.map((r) => r.s));
    const gs = sp.filter((r) => sec.has(r.s) && !conPermiso.has(`${r.rol}|${r.s}`))
        .map((r) => `GRANT USAGE, SELECT ON SEQUENCE public."${r.s}" TO ${r.rol};`);
    if (gs.length) await sql(ref, gs.join('\n'), { escribe: true });
    console.log(`✓ Permisos de secuencias: ${gs.length} copiados de producción.`);

    // Los permisos POR COLUMNA (2026-11-06). `employees` no tiene SELECT de
    // tabla para `authenticated` en producción: se lee por columnas, para que
    // el PIN y los datos sensibles no salgan. El paso de arriba sólo mira
    // permisos de tabla, así que el branch quedaba sin ninguno y Traslados
    // decía «permission denied for table employees».
    // `pg_attribute.attacl` + `aclexplode` (21 ms en producción) en lugar de
    // `information_schema.column_privileges`, que daba «statement timeout».
    // Sólo los permisos por columna que NO vienen de un permiso de tabla.
    const qc = `with t as (
                  select c.oid, c.relname, c.relacl, c.relowner from pg_class c
                   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p', 'f')),
                tab as (
                  select t.oid, a.grantee, a.privilege_type
                    from t cross join lateral aclexplode(coalesce(t.relacl, acldefault('r', t.relowner))) a),
                col as (
                  select t.relname, t.oid, at.attname, a.grantee, a.privilege_type
                    from t join pg_attribute at on at.attrelid = t.oid and at.attnum > 0
                                                and not at.attisdropped and at.attacl is not null
                    cross join lateral aclexplode(at.attacl) a)
                select r.rolname as grantee, col.relname as table_name, col.privilege_type,
                       string_agg(quote_ident(col.attname), ', ' order by col.attname) as cols
                  from col join pg_roles r on r.oid = col.grantee
                 where r.rolname in ('anon', 'authenticated')
                   and not exists (select 1 from tab where tab.oid = col.oid and tab.grantee = col.grantee
                                                       and tab.privilege_type = col.privilege_type)
                 group by 1, 2, 3`;
    const cols = (await sql(PROD, qc)).filter((r) => existe.has(r.table_name))
        .map((r) => `GRANT ${r.privilege_type} (${r.cols}) ON public."${r.table_name}" TO ${r.grantee};`);
    if (cols.length) await sql(ref, cols.join('\n'), { escribe: true });
    console.log(`✓ Permisos por columna: ${cols.length} sentencias copiadas de producción.`);
}

/* Apaga en el branch los crons que llaman a PRODUCCIÓN por HTTP.
 *
 * Va aparte, y además en el `catch`, por el 2026-11-05: la corrida de las
 * 12:11 aplicó las migraciones, se cayó por timeout ANTES de `herramientas()`
 * y dejó vivos los crons del branch apuntando a producción hasta que alguien
 * la volvió a correr al día siguiente. Durante 21 horas cada aviso a clientes,
 * cada regularizar-dte y cada leer-traslados salió dos veces; la copia del
 * branch rebotó con 401 sólo porque su secreto es otro. Apagarlos no puede
 * depender de que el resto de la corrida termine bien. */
let refTocado = null;
async function apagarCronsQueLlamanAProduccion(ref) {
    await sql(ref, `select cron.alter_job(jobid, active := false) from cron.job
                     where active and command ilike '%net.http_post%'
                       and command ilike '%${PROD}%'`, { escribe: true });
    await avisosAlPropioEntorno(ref);
}

/* Los avisos al teléfono del branch se quedan en el branch (2026-12-22).
 *
 * El apagado de arriba mira el texto del cron, y éstos no llevan la dirección
 * ahí: ~25 funciones y 4 disparadores terminan en `push_function_url()`, que
 * tiene escrita la de producción. Cada solicitud creada en pruebas y cada aviso
 * automático llamaba a producción, que lo rechazaba con 401.
 *
 * ⚠️ Esta función queda DISTINTA de producción A PROPÓSITO: no contarla como
 * diferencia al comparar las dos bases. En el branch no hay teléfonos
 * registrados ni claves de envío, así que no le suena a nadie; no cargarlas. */
async function avisosAlPropioEntorno(ref) {
    if (!/^[a-z]{20}$/.test(ref) || ref === PROD) throw errorPropio('avisos: el ref no es el del entorno de pruebas');
    await sql(ref, `create or replace function public.push_function_url() returns text
        language sql immutable set search_path to 'public', 'extensions'
        as $f$ select 'https://${ref}.supabase.co/functions/v1/send-push-notification'::text $f$`, { escribe: true });
}

async function herramientas(ref) {
    const leer = (f) => fs.readFileSync(path.join(aqui, f), 'utf8');
    // Los crons que llaman a PRODUCCIÓN por HTTP se apagan en cada corrida, no
    // sólo al crear el branch: la semilla `20260903185033` apaga los que existían
    // ese día, y cada migración posterior que programe uno nuevo lo trae
    // encendido. Medido el 2026-09-23: dos de aperturas de caja quedaban vivos
    // apuntando a producción. `sql()` se niega a escribir en producción.
    await apagarCronsQueLlamanAProduccion(ref);
    // Ventas, clientes y vendedores inventados. Sólo siembra con la base vacía
    // (o sea, después de rehacer el branch); va antes de correr las fechas para
    // que lo sembrado quede pegado a hoy igual que todo lo demás.
    await sql(ref, leer('sembrar_datos_de_prueba.sql'), { escribe: true });
    await sql(ref, leer('correr_fechas.sql'), { escribe: true });
    await sql(ref, 'select * from public.correr_fechas_del_branch_de_pruebas()', { escribe: true });
    await sql(ref, leer('recalcular_resumenes.sql'), { escribe: true });
    await sql(ref, leer('permisos_de_la_cuenta_de_pruebas.sql'), { escribe: true });
    // Un mes de Marketing con tres piezas: sin él `PiezaModal` no se puede
    // abrir en el barrido del teléfono. Sólo siembra si el mes en curso no
    // tiene piezas, así que cada mes nuevo trae su muestra.
    await sql(ref, leer('siembra_marketing.sql'), { escribe: true });
    // La bóveda nace vacía: sin la clave del kiosco el portal da 400 al entrar.
    await sql(ref, leer('secretos_de_pruebas.sql'), { escribe: true });
    await igualarPermisosDeTablas(ref);
    await asegurarOrigenes(ref);
    // La distribuidora ya está en producción (2026-10-01): el branch trae su
    // esquema solo. Faltan sus datos de muestra y sus tres funciones.
    await reponerDistribucion(sql, ref);
}

// Las edge functions contestan CORS sólo a los dominios de `PORTAL_ORIGIN`
// (más localhost). Un branch nuevo nace SIN ese secreto, así que desde
// dev.farmasalud.lat toda función respondía «no autorizado» al navegador —
// medido el 2026-09-29: la búsqueda en la SRS de Ventas perdidas decía «el
// registro no respondió» en dev y funcionaba en localhost. Se reescribe en
// cada corrida porque rehacer el branch lo borra sin avisar.
const ORIGENES_DE_PRUEBAS = 'https://dev.farmasalud.lat';
async function asegurarOrigenes(ref) {
    await api('POST', `/projects/${ref}/secrets`, [{ name: 'PORTAL_ORIGIN', value: ORIGENES_DE_PRUEBAS }]);
}

// Las funciones SÍ están desplegadas en el branch (cada push las sube), y lo
// único que impide que una escriba en la caja real o transmita a Hacienda es
// que el branch no tiene sus llaves. Freno barato hasta la guarda de la 3.1
// (revisión, 2026-12-17): si aparece una, la corrida sale en ROJO. Sólo se
// leen los NOMBRES; los valores no se piden ni se imprimen.
const SECRETOS_PROHIBIDOS = [
    /^ERP_[A-Z_]*CREDS$/,            // cuentas del sistema de la caja (cortes, facturación, clientes…)
    /^ERP_(INV_)?BRANCH_MAP$/,
    /MH_/,                           // Hacienda: MH_PORTAL_*, FARM_MH_*, DIST_MH_*
    /^DTE_RESPONSABLE_ANULACION$/,
];
async function sinLlavesDeProduccion(ref) {
    const lista = await api('GET', `/projects/${ref}/secrets`);
    const malos = (lista || []).map((x) => x.name).filter((n) => SECRETOS_PROHIBIDOS.some((r) => r.test(n)));
    if (malos.length) {
        console.error(`✗ El branch tiene llaves de producción: ${malos.join(', ')}. Hay que borrarlas: con ellas sus funciones escriben en la caja real o transmiten a Hacienda.`);
        process.exitCode = 1;
    } else {
        console.log('✓ Sin llaves de la caja ni de Hacienda.');
    }
}

// La salida de GitHub la puede leer cualquiera: ahí sale sólo el texto público.
// El detalle se ve en esta máquina, o después con `npm run pruebas:montar`.
const enGithub = Boolean(process.env.GITHUB_ACTIONS);
const detalles = [];
const conDetalle = (texto, detalle) => {
    if (detalle) detalles.push(`${texto} ${detalle}`);
    return detalle && !enGithub ? `${texto} [${detalle}]` : texto;
};
const errorVisible = (e) => (enGithub ? errorPublico(e) : e.message);

/** En rojo: sale en el resumen de GitHub y la corrida termina en error. No le avisa a nadie más. */
function avisarEnRojo(texto, detalle) {
    const t = conDetalle(texto, detalle);
    console.error(enGithub ? `::error title=Entorno de pruebas::${t.replace(/\r?\n/g, ' ')}` : `✗ ${t}`);
    process.exitCode = 1;
}

const io = {
    sql: (ref, q, o = {}) => {
        if (o.escribe && !aplicar) throw errorPropio('Negado: sin --aplicar no se escribe nada.');
        return sql(ref, q, o);
    },
    decir: (t, detalle) => console.log(conDetalle(t, detalle)),
    avisar: avisarEnRojo,
    enMain: (p) => yaEstaEnMain(raiz, p),
    desplegar: (ref, p) => desplegarPieza(ref, p),
    traerFunciones: async () => {
        const b = await buscarBranch();
        await api('POST', `/branches/${b.id}/push`);
        const listo = await esperar(NOMBRE);
        await apagarCronsQueLlamanAProduccion(listo.project_ref);
        if (/FAILED/.test(listo.status)) avisarEnRojo(`Las funciones de producción no llegaron al branch (${listo.status}).`);
    },
};

/** Las migraciones de producción que le faltan al branch, con su SQL y en orden. */
async function lasQueFaltan(prod, br) {
    const ya = new Set(br), faltan = prod.filter((v) => !ya.has(v));
    if (!faltan.length) return [];
    const filas = await sql(PROD, `select version, name, array_to_string(statements, E';\n') as sql
        from supabase_migrations.schema_migrations where version in (${faltan.map((v) => `'${v.replace(/\D/g, '')}'`).join(',')}) order by version`);
    return conSuTexto(raiz, filas.map((f) => ({ ...f, sql: f.sql ?? '' })));
}

/** Un paso que, si falla, sale en rojo pero no impide volver a montar lo que había. */
async function sinCortar(que, paso) {
    try { return await paso(); } catch (e) { avisarEnRojo(`${que} (${errorPublico(e)}).`, e.message); return null; }
}

/** Rehace el branch con lo montado: la lista se guarda antes de borrar y se vuelve a montar. */
async function rehacerConLoMontado(b, lista) {
    // Se lee antes de borrar: si falla, no se perdió nada.
    const enProduccion = await sql(PROD, `select name, array_to_string(statements, E';\n') as sql from supabase_migrations.schema_migrations
        where version >= '20261201000000'`);
    // Entre borrar y guardar, la lista sólo está en memoria: se guarda apenas
    // existe la base nueva, aunque haya nacido con error.
    const nuevo = await rehacer(b, async (ref) => {
        refTocado = ref;
        await guardarLista({ io, ref, lista });
    });
    await apagarCronsQueLlamanAProduccion(nuevo.project_ref);
    await sinCortar('No se pudo avisar a Vercel', () => avisarAVercel(nuevo.project_ref));
    const c = await sinCortar('No se pudo comprobar si llegaron todas las migraciones', () => esperarMigraciones(nuevo.project_ref));
    await apagarCronsQueLlamanAProduccion(nuevo.project_ref);
    if (c && !c.igual) avisarEnRojo(`Rehecho, pero sigue distinto: faltan ${c.faltan}, huérfanas ${c.huerfanas.length}.`);
    await repararSinTexto({ io, raiz, prodRef: PROD, ref: nuevo.project_ref });
    const de = { io, ref: nuevo.project_ref, lista, enProduccion };
    await volverAMontar({ ...de, tipos: ['sql'] });
    await herramientas(nuevo.project_ref);   // siembra: necesita el esquema de lo montado
    await volverAMontar({ ...de, tipos: ['siembra', 'funcion'] });
    await apagarCronsQueLlamanAProduccion(nuevo.project_ref);
    return nuevo;
}

async function conLoMontado(b, lista, prod, br, c) {
    console.log(`Hay ${lista.length} cosa(s) montada(s) a mano.`);
    let refFinal = b.project_ref, rehecho = false;
    refTocado = aplicar ? refFinal : null;
    const r = c.igual ? { rehacer: false }
        : await ponerAlDiaConLoMontado({ io, prodRef: PROD, ref: refFinal, faltan: await lasQueFaltan(prod, br), huerfanas: c.huerfanas, lista, aplicar });
    if (r.rehacer && await yaSeAviso({ io, ref: refFinal, motivo: r.motivo, publico: r.publico, aplicar })) {
        if (!aplicar) io.decir(`  haría: rehacer el branch (${r.publico}) y volver a montar la lista`, r.motivo);
        else { refFinal = (await rehacerConLoMontado(b, await leerLista(sql, refFinal))).project_ref; rehecho = true; }
    }
    if (aplicar && !rehecho) await herramientas(refFinal);
    const sobran = yaInstaladas(await leerLista(sql, refFinal), io.enMain);
    if (sobran.length) io.decir(`${enGithub ? '::warning title=Entorno de pruebas::' : '⚠ '}Ya está(n) en producción o en main, quítala(s) de la lista (npm run pruebas:montar -- quitar <número>): ${sobran.map((p) => p.id).join(', ')}.`, sobran.map((p) => p.nombre).join(', '));
    if (aplicar) await guardarDetalle({ io, ref: refFinal, detalle: detalles });
    await sinLlavesDeProduccion(refFinal);
    if (vercelPendiente) process.exitCode = 1;
}

async function rehacer(viejo, alNacer = null) {
    console.log('→ rehaciendo el branch desde cero…');
    if (viejo) {
        if (viejo.persistent) await api('PATCH', `/branches/${viejo.id}`, { persistent: false });
        await api('DELETE', `/branches/${viejo.id}`);
    }
    await api('POST', `/projects/${PROD}/branches`, { branch_name: NOMBRE, persistent: true });
    const b = await esperar(NOMBRE);
    if (alNacer) {
        try { await alNacer(b.project_ref); } catch (e) {
            const publico = `El branch nuevo terminó en ${b.status} y la lista de lo montado NO se guardó (${errorPublico(e)}). Móntala en la Mac con «npm run pruebas:montar -- desde-copia».`;
            throw errorPropio(publico, e.message);
        }
    }
    if (b.status !== 'FUNCTIONS_DEPLOYED' && b.status !== 'MIGRATIONS_PASSED') {
        throw errorPropio(`El branch nuevo terminó en ${b.status}.${alNacer ? ' La lista de lo montado quedó guardada, pero sin montar.' : ''}`);
    }
    console.log(`  nuevo ref: ${b.project_ref} — correr «--env» para actualizar .env.staging`);
    return b;
}

const VERCEL = 'https://api.vercel.com';
const RAMA_DE_PRUEBAS = process.env.VERCEL_RAMA_DE_PRUEBAS || 'sesion/nucleo';
let vercelPendiente = false;

async function vercel(metodo, ruta, cuerpo) {
    const sep = ruta.includes('?') ? '&' : '?';
    const r = await fetch(`${VERCEL}${ruta}${sep}teamId=${process.env.VERCEL_TEAM_ID}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${process.env.VERCEL_TOKEN}`, 'Content-Type': 'application/json' },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        signal: AbortSignal.timeout(60_000),
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`Vercel ${metodo} ${ruta} → ${r.status}: ${texto.slice(0, 300)}`);
    return texto ? JSON.parse(texto) : null;
}

/** Las variables *Preview* de Vercel apuntan al branch nuevo, y dev se recompila. */
async function avisarAVercel(ref) {
    const { VERCEL_TOKEN, VERCEL_PROJECT_ID, VERCEL_TEAM_ID } = process.env;
    if (!VERCEL_TOKEN || !VERCEL_PROJECT_ID || !VERCEL_TEAM_ID) {
        console.error(`✗ El branch cambió a ${ref} y Vercel NO se actualizó: faltan VERCEL_TOKEN, `
            + 'VERCEL_PROJECT_ID o VERCEL_TEAM_ID. dev.farmasalud.lat apunta al branch viejo hasta '
            + 'que se actualicen VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY (Preview) y se recompile.');
        vercelPendiente = true;
        return;
    }
    const claves = await api('GET', `/projects/${ref}/api-keys`);
    const anon = claves.find((k) => k.name === 'anon' && !k.disabled)?.api_key;
    if (!anon) throw errorPropio('El branch no devolvió la clave anónima.');
    const valores = { VITE_SUPABASE_URL: `https://${ref}.supabase.co`, VITE_SUPABASE_ANON_KEY: anon };
    const { envs } = await vercel('GET', `/v9/projects/${VERCEL_PROJECT_ID}/env`);
    for (const [clave, valor] of Object.entries(valores)) {
        const vars = envs.filter((e) => e.key === clave && e.target?.includes('preview') && !e.target?.includes('production'));
        if (!vars.length) throw errorPropio(`Vercel no tiene ${clave} en Preview.`);
        for (const e of vars) await vercel('PATCH', `/v9/projects/${VERCEL_PROJECT_ID}/env/${e.id}`, { value: valor });
    }
    console.log(`✓ Vercel: las variables Preview apuntan a ${ref}`);
    const { deployments } = await vercel('GET', `/v6/deployments?projectId=${VERCEL_PROJECT_ID}&target=preview&limit=50`);
    const ultimo = deployments.find((d) => d.meta?.githubCommitRef === RAMA_DE_PRUEBAS);
    if (!ultimo) { console.log(`  (no hay despliegues de ${RAMA_DE_PRUEBAS} que recompilar)`); return; }
    // Sin `target`: así es un despliegue de prueba (Preview). La API sólo
    // acepta 'production', 'staging' o un entorno propio como valor.
    const nuevo = await vercel('POST', '/v13/deployments', { name: ultimo.name, deploymentId: ultimo.uid });
    console.log(`✓ Vercel: recompilando ${RAMA_DE_PRUEBAS} (${nuevo.url})`);
}

async function exportarAGithub(b) {
    const destino = process.env.GITHUB_ENV;
    if (!destino) throw errorPropio('--github-env sólo corre en GitHub Actions (falta GITHUB_ENV).');
    // Un branch a medio rehacer contesta, pero sin esquema: la prueba fallaría
    // por eso y se leería como un defecto del portal.
    if (b.preview_project_status && b.preview_project_status !== 'ACTIVE_HEALTHY') {
        throw errorPropio(`El branch «${NOMBRE}» no está listo (${b.preview_project_status}).`);
    }
    const claves = await api('GET', `/projects/${b.project_ref}/api-keys`);
    const anon = claves.find((k) => k.name === 'anon' && !k.disabled)?.api_key;
    if (!anon) throw errorPropio('El branch no devolvió la clave anónima.');
    fs.appendFileSync(destino, [
        `VITE_SUPABASE_URL=https://${b.project_ref}.supabase.co`,
        `VITE_SUPABASE_ANON_KEY=${anon}`,
        '',
    ].join('\n'));
    console.log(`✓ CI apunta al branch de pruebas (${b.project_ref})`);
}

async function escribirEnv(ref) {
    const claves = await api('GET', `/projects/${ref}/api-keys`);
    const anon = claves.find((k) => k.name === 'anon' && !k.disabled)?.api_key;
    if (!anon) throw errorPropio('El branch no devolvió la clave anónima.');
    const env = fs.readFileSync(path.join(raiz, '.env'), 'utf8');
    const copiar = (k) => env.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1] ?? '';
    const archivo = path.join(raiz, '.env.staging');
    const cabecera = fs.existsSync(archivo)
        ? fs.readFileSync(archivo, 'utf8').split('\n').filter((l) => l.startsWith('#')).join('\n')
        : '# Entorno de PRUEBAS — branch \'staging\'. Lo reescribe mantener_al_dia.mjs --env.';
    fs.writeFileSync(archivo, [
        cabecera, '',
        `VITE_SUPABASE_URL=https://${ref}.supabase.co`,
        `VITE_SUPABASE_ANON_KEY=${anon}`,
        `VITE_VAPID_PUBLIC_KEY=${copiar('VITE_VAPID_PUBLIC_KEY')}`,
        `VITE_GOOGLE_MAPS_API_KEY=${copiar('VITE_GOOGLE_MAPS_API_KEY')}`,
        '',
    ].join('\n'));
    console.log(`✓ .env.staging apunta a ${ref}`);
}

(async () => {
    let b = await buscarBranch();

    if (soloVercel) {
        if (!b) throw errorPropio(`No existe el branch «${NOMBRE}».`);
        await avisarAVercel(b.project_ref);
        if (vercelPendiente) process.exitCode = 1;
        return;
    }

    if (soloGithubEnv) {
        if (!b) throw errorPropio(`No existe el branch «${NOMBRE}».`);
        await exportarAGithub(b);
        return;
    }

    if (soloEnv) {
        if (!b) throw errorPropio(`No existe el branch «${NOMBRE}».`);
        await escribirEnv(b.project_ref);
        return;
    }

    if (!b) {
        console.log(`No existe el branch «${NOMBRE}».`);
        if (!aplicar) process.exit(2);
        avisarEnRojo('El branch de pruebas no existía: se creó de nuevo. Si había cosas montadas a mano, vuelve a montarlas en la Mac con «npm run pruebas:montar -- desde-copia».');
        b = await rehacer(null);
        refTocado = b.project_ref;
        await apagarCronsQueLlamanAProduccion(b.project_ref);
        await sinCortar('No se pudo comprobar si llegaron todas las migraciones', () => esperarMigraciones(b.project_ref));
        // Otra vez: las últimas migraciones pueden haber programado crons nuevos.
        await apagarCronsQueLlamanAProduccion(b.project_ref);
        await repararSinTexto({ io, raiz, prodRef: PROD, ref: b.project_ref });
        await herramientas(b.project_ref);
        await avisarAVercel(b.project_ref);
        await sinLlavesDeProduccion(b.project_ref);
        if (vercelPendiente) process.exitCode = 1;
        return;
    }

    const [prod, br] = await Promise.all([versiones(PROD), versiones(b.project_ref)]);
    let c = comparar(prod, br);
    console.log(`producción: ${prod.length} migraciones (última ${prod.at(-1)})`);
    console.log(`pruebas:    ${br.length} migraciones (última ${br.at(-1)}) · ref ${b.project_ref}`);

    if (!c.igual) console.log(`Le faltan ${c.faltan}; tiene ${c.huerfanas.length} que producción no tiene.`);
    // Si la lista no se puede leer, esto LANZA: rehacer sin saber qué hay montado lo borraría.
    const lista = await leerLista(sql, b.project_ref);
    if (lista.length) { await conLoMontado(b, lista, prod, br, c); return; }

    if (!c.igual) {
        if (!aplicar) {
            console.log('(sólo mirando — con --aplicar lo pone al día)');
            process.exit(2);
        }
        const faltan = c.huerfanas.length ? [] : await lasQueFaltan(prod, br);
        let rehecho = false;
        if (faltan.some((m) => m.delArchivo)) {
            // El push las daría por hechas sin correr nada: se aplican una por una.
            refTocado = b.project_ref;
            await ponerAlDiaConLoMontado({ io, prodRef: PROD, ref: b.project_ref, faltan, huerfanas: [], lista: [], aplicar });
            c = comparar(await versiones(PROD), await versiones(b.project_ref));
        } else if (c.huerfanas.length === 0) {
            console.log('→ push…');
            refTocado = b.project_ref;
            await api('POST', `/branches/${b.id}/push`);
            b = await esperar(NOMBRE);
            await apagarCronsQueLlamanAProduccion(b.project_ref);
            c = comparar(await versiones(PROD), await versiones(b.project_ref));
            console.log(`  push terminó en ${b.status}; faltan ${c.faltan}`);
        }
        if (!c.igual) {
            b = await rehacer(b);
            rehecho = true;
            refTocado = b.project_ref;
            await apagarCronsQueLlamanAProduccion(b.project_ref);
            await avisarAVercel(b.project_ref);
        }

        c = await esperarMigraciones(b.project_ref);
        // Otra vez: las últimas migraciones pueden haber programado crons nuevos.
        await apagarCronsQueLlamanAProduccion(b.project_ref);
        if (!c.igual) {
            console.error(`✗ Sigue distinto: faltan ${c.faltan}, huérfanas ${c.huerfanas.length}.`);
            process.exit(1);
        }
        if (rehecho) await repararSinTexto({ io, raiz, prodRef: PROD, ref: b.project_ref });
    } else {
        console.log('✓ Igual a producción.');
    }

    if (aplicar) {
        await herramientas(b.project_ref);
        console.log('✓ Fechas a hoy y permisos de la cuenta de pruebas al día.');
    }
    await sinLlavesDeProduccion(b.project_ref);
    if (vercelPendiente) process.exitCode = 1;
})().catch(async (e) => {
    console.error(`✗ ${errorVisible(e)}`);
    if (refTocado) {
        // Con la salida recortada, el error entero queda en la base. Sin lista no hay dónde, y da igual.
        try { await guardarDetalle({ io, ref: refTocado, detalle: [...detalles, e.message] }); } catch { /* ya salió en rojo */ }
        try {
            await apagarCronsQueLlamanAProduccion(refTocado);
            console.error(`  (los crons del branch que llaman a producción quedaron apagados igual)`);
        } catch (e2) {
            console.error(`✗ y NO se pudieron apagar los crons que llaman a producción: ${errorVisible(e2)}`);
        }
    }
    process.exit(1);
});
