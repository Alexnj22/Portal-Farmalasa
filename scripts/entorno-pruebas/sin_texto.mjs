// Las migraciones que producción tiene anotadas sin su SQL.
//
// El branch se arma con el texto que guarda el registro de producción
// (`schema_migrations.statements`). Nueve migraciones del 2026-08-13 lo tienen
// vacío: el branch las daba por hechas y le faltaban una columna y tres
// funciones (2026-12-25). Su archivo sí está en el repositorio, y es el que vale.
// En el registro de producción no se escribe.
import fs from 'node:fs';
import path from 'node:path';
import { consultaDeObjetos, errorPropio, errorPublico, objetosDe } from './montado.mjs';

/** Se saltan solas en el branch, donde no están los secretos (`cron_secreto_por_circuito`). */
export const SE_SALTAN_EN_PRUEBAS = ['f:puntos_encender'];

/**
 * ¿Ese SQL no hace nada? Se mira lo que DICE, no lo que mide: una migración
 * corta de verdad cambia algo, y ésta sólo tiene comentarios, `SET` o `SELECT 1`.
 */
export const sinEfecto = (sql) => String(sql ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ')
    .split(';').map((s) => s.trim()).filter(Boolean)
    .every((s) => /^(set\s+(local\s+|session\s+)?[\w.]+\s*(=|to)\s*('[^']*'|[\w, ]+)|select\s+1)$/i.test(s));

/** El SQL del archivo de esa versión, o null si no hay archivo. */
export function archivoDe(raiz, version) {
    const dir = path.join(raiz, 'supabase/migrations');
    const f = fs.existsSync(dir) && fs.readdirSync(dir).find((n) => n.startsWith(`${version}_`) && n.endsWith('.sql'));
    return f ? fs.readFileSync(path.join(dir, f), 'utf8') : null;
}

const faltaElArchivo = (m) => errorPropio(`La migración ${m.version} está en producción sin su SQL y tampoco tiene archivo en el repositorio. No se puede poner en pruebas`, m.name);

/** Las que faltan, con el SQL del archivo donde el registro no lo trae. Sin archivo, LANZA. */
export function conSuTexto(raiz, faltan) {
    return faltan.map((m) => {
        if (!sinEfecto(m.sql)) return m;
        const texto = archivoDe(raiz, m.version);
        if (texto == null) throw faltaElArchivo(m);
        return sinEfecto(texto) ? m : { ...m, sql: texto, delArchivo: true };
    });
}

// Un filtro ancho para no bajar el registro entero; quien decide es `sinEfecto`.
export const CONSULTA_SIN_TEXTO = `select version as v, name, array_to_string(statements, E';\\n') as sql
    from supabase_migrations.schema_migrations
   where length(regexp_replace(coalesce(array_to_string(statements, ';'), ''), '--[^\\n]*|/\\*.*?\\*/|\\s', '', 'g')) < 300
   order by version`;

const ROLES = ['anon', 'authenticated', 'service_role'];
/** La función y quién la puede llamar. */
const comoEnProduccion = ({ d, firma, quien }) => [d, `REVOKE ALL ON FUNCTION ${firma} FROM PUBLIC, ${ROLES.join(', ')}`,
    quien && `GRANT EXECUTE ON FUNCTION ${firma} TO ${quien}`];

const enMapa = (filas) => new Map((filas ?? []).map((f) => [f.objeto, f.huella]));

/**
 * En un branch recién creado, deja como en producción lo que tocan esas
 * migraciones. Sólo si quedó distinto. Las funciones se copian VIVAS de
 * producción, con sus permisos: el archivo es viejo y otra migración pudo
 * cambiarlas después. El archivo corre sólo si lo distinto está en una tabla.
 * Al final vuelve a comparar. Nunca lanza: después va lo montado, y si esto
 * cortara la corrida la base quedaría sin nada de eso y diciendo que lo tiene.
 */
export async function repararSinTexto(o) {
    try { return await reparar(o); } catch (e) {
        o.io.avisar(`No se pudo comprobar lo que producción tiene sin su SQL (${errorPublico(e)}).`, e.message);
        return { vacias: null, repuestas: [] };
    }
}

async function reparar({ io, raiz, prodRef, ref }) {
    const vacias = (await io.sql(prodRef, CONSULTA_SIN_TEXTO)).map((m) => ({ version: m.v, name: m.name, sql: m.sql ?? '' })).filter((m) => sinEfecto(m.sql));
    const conArchivo = [];
    for (const m of vacias) {
        try { conArchivo.push(...conSuTexto(raiz, [m]).filter((x) => x.delArchivo)); } catch (e) { io.avisar(errorPublico(e), m.name); }
    }
    const grupos = [...conArchivo.map((m) => ({ quien: m.version, sql: m.sql, objetos: objetosDe(m.sql) })),
        { quien: 'las que se saltan en pruebas', sql: '', objetos: SE_SALTAN_EN_PRUEBAS }];
    const q = consultaDeObjetos([...new Set(grupos.flatMap((g) => g.objetos))]);
    const prod = enMapa(await io.sql(prodRef, q));
    const distintos = async () => { const pru = enMapa(await io.sql(ref, q)); return (g) => g.objetos.filter((o) => prod.get(o) !== pru.get(o)); };

    let cuales = await distintos();
    const malos = grupos.filter((g) => cuales(g).length);
    for (const g of malos) {
        const fs_ = g.objetos.filter((o) => o.startsWith('f:') && prod.has(o)).map((o) => `'${o.slice(2)}'`);
        const vivas = fs_.length ? await io.sql(prodRef, `select pg_get_functiondef(p.oid) as d, p.oid::regprocedure::text as firma,
                   (select string_agg(distinct coalesce(r.rolname, 'PUBLIC'), ', ')
                      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a left join pg_roles r on r.oid = a.grantee
                     where a.grantee = 0 or r.rolname in (${ROLES.map((x) => `'${x}'`).join(', ')})) as quien
              from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind <> 'a' and p.proname in (${fs_.join(', ')})`) : [];
        const enTablas = cuales(g).some((o) => o.startsWith('t:'));
        try { await io.sql(ref, [enTablas && g.sql, ...vivas.flatMap(comoEnProduccion)].filter(Boolean).join('\n;\n'), { escribe: true }); } catch (e) {
            io.avisar(`No se pudo reponer lo de ${g.quien} (${errorPublico(e)}).`, e.message);
        }
    }
    if (malos.length) cuales = await distintos();
    for (const g of malos) {
        const quedan = cuales(g);
        if (quedan.length) io.avisar(`Lo de ${g.quien} sigue distinto de producción.`, quedan.map((o) => o.slice(2)).join(', '));
        else io.decir(`✓ Repuesto lo de ${g.quien}: su SQL no viene en el registro de producción.`);
    }
    return { vacias: vacias.length, repuestas: malos.map((g) => g.quien) };
}
