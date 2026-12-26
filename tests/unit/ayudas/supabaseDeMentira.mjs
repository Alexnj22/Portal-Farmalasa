// Una API de Supabase de mentira para correr `mantener_al_dia.mjs` entero (con `--import`).
// El guion llega en GUION: { faltan, lista, falla, fallaProd, sinBranch, status, aviso }.
const g = JSON.parse(process.env.GUION);
const PROD = 'sacecdkdmsdvgqnrsett';
const PRU = 'a'.repeat(20);
let rehecho = false, estado = 'FUNCTIONS_DEPLOYED';
globalThis.setTimeout = ((real) => (f, _ms, ...a) => real(f, 0, ...a))(globalThis.setTimeout);
const responde = (status, j) => ({ ok: status < 400, status, text: async () => (typeof j === 'string' ? j : JSON.stringify(j)) });
const base = '20260101000000';
globalThis.fetch = async (url, o = {}) => {
    const ruta = new URL(url).pathname, metodo = o.method ?? 'GET';
    if (/\/branches$/.test(ruta) && metodo === 'GET') return responde(200, g.sinBranch && !rehecho ? [] : [{ id: 'b', name: 'staging', project_ref: PRU, status: estado }]);
    if (metodo === 'POST' && /\/branches$/.test(ruta)) { rehecho = true; estado = g.status ?? estado; return responde(200, {}); }
    const m = ruta.match(/projects\/(\w+)\/database\/query/);
    if (!m) return responde(200, []);
    const q = JSON.parse(o.body).query, prod = m[1] === PROD;
    if (process.env.VER_SQL) console.error(`SQL ${prod ? 'prod' : 'pru'} ${rehecho ? 'nuevo' : 'viejo'} ${q.slice(0, 90).replace(/\s+/g, ' ')}`);
    if (g.falla && !prod && new RegExp(g.falla).test(q)) return responde(400, JSON.stringify({ message: `Failed to run sql query: ERROR:  42P07: relation "${q.slice(0, 80)}" already exists\nLINE 1: ${q.slice(0, 200)}` }));
    if (g.fallaProd && prod && new RegExp(g.fallaProd).test(q)) return responde(500, JSON.stringify({ message: 'ERROR:  57014: canceling statement due to statement timeout' }));
    if (/^select version from supabase_migrations/.test(q)) return responde(200, [{ version: base }, ...(prod || rehecho ? g.faltan.map(({ version }) => ({ version })) : [])]);
    if (/^select version, name/.test(q)) return responde(200, g.faltan);
    if (/to_regclass\('montado_a_mano/.test(q)) return responde(200, [{ hay: true }]);
    if (/^select id, tipo, nombre/.test(q)) return responde(200, g.lista);
    if (/select 1 as ya/.test(q)) return responde(200, g.aviso ? [{ ya: 1 }] : []);
    if (/dist_emisores.. is not null|dist_pedidos. as hay/.test(q)) return responde(200, [{ existe: true, hay: true }]);
    return responde(200, []);
};
