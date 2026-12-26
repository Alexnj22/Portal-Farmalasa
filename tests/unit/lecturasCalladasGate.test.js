// Las dos búsquedas de gate:data que cazan una lectura fallida que se ve como «no hay nada».
import { describe, expect, it } from 'vitest';
import { erroresPerdidos, lecturasCalladas } from '../../scripts/lecturas-calladas.mjs';

const datos = (t) => lecturasCalladas('src/data/x.js', t).length;
const pantalla = (t, ruta = 'src/views/X.jsx') => erroresPerdidos(ruta, `import { fetchX } from '@nucleo/data/x';\n${t}`).length;

describe('lectura-callada', () => {
    it.each([
        ['if con lista vacía', `export async function fetchX() { const { data, error } = await supabase.from('t').select('a'); if (error) { console.error(error); return []; } return data; }`],
        ['objeto de vacíos', `export async function fetchX() { const { data, error } = await supabase.rpc('x'); if (error) return { filas: [], total: 0 }; return data; }`],
        ['catch con mapa', `export async function fetchX() { try { return await supabase.rpc('x'); } catch { return new Map(); } }`],
        ['borra el error del store', `export async function fetchX() { const { data, error } = await supabase.rpc('x'); if (error) { set({ xError: null }); return []; } return data; }`],
        ['no mira el error', `export const fetchX = async () => { const { data } = await supabase.from('t').select('a'); return data; };`],
    ])('caza: %s', (_, t) => expect(datos(t)).toBe(1));
    it.each([
        ['entrega el error', `export async function fetchX() { const { data, error } = await supabase.rpc('x'); if (error) return { filas: [], error }; return { filas: data, error: null }; }`],
        ['null es una señal', `export async function fetchX() { const { data, error } = await supabase.rpc('x'); if (error) return null; return data; }`],
        ['lanza', `export async function fetchX() { const { data, error } = await supabase.rpc('x'); if (error) throw error; return data; }`],
        ['lo guarda en el store', `export async function fetchX() { const { data, error } = await supabase.rpc('x'); if (error) { set({ xs: [], xError: error }); return []; } return data; }`],
        ['lo guarda desde un catch', `export async function fetchX() { try { return await supabase.rpc('x'); } catch (err) { set({ xs: [], xError: err }); return []; } }`],
        ['escribe', `export async function getX() { const { error } = await supabase.from('t').insert({}); if (error) return []; return [1]; }`],
    ])('deja pasar: %s', (_, t) => expect(datos(t)).toBe(0));
});

describe('error-perdido', () => {
    it.each([
        ['sólo data', `async function f() { const { data } = await fetchX(); }`],
        ['null vuelto lista', `async function f() { const l = (await fetchX()) || []; }`],
        ['then con lista', `fetchX().then((d) => set(d || []));`],
        ['then con sólo data', `fetchX().then(({ data }) => set(data));`],
    ])('caza: %s', (_, t) => { expect(pantalla(t)).toBe(1); expect(pantalla(t, 'apps/mobile/app/x.js')).toBe(1); });
    it.each([
        ['mira el error', `async function f() { const { data, error } = await fetchX(); }`],
        ['distingue el null', `fetchX().then((d) => { if (d === null) falla(); set(d || []); });`],
        ['no es de src/data', `const fetchY = 1; async function f() { const { data } = await fetchY(); }`],
    ])('deja pasar: %s', (_, t) => expect(pantalla(t)).toBe(0));
});
