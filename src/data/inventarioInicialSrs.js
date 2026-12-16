// Buscar en la SRS desde el inventario inicial (2026-12-16): para saber si un
// producto que no está en el catálogo tiene registro.
//
// El registro es de otra institución y ya bloqueó a la empresa por consultas
// automáticas (2026-11-18), así que aquí se cuida: lo ya buscado se recuerda,
// son dos consultas como mucho por búsqueda, y con la primera respuesta de
// rechazo deja de buscar solo hasta que se vuelva a abrir el portal o la app.
// `srs-proxy` contesta 502 para cualquier error, así que un bloqueo no se
// distingue de otro tropiezo: por eso no se espera a un segundo.
import { buscarEnSrs } from './srs';
import { resultadoDeSrs } from '../utils/srs';

const POR_PAGINA = 8;
const recordado = new Map();
let detenida = false;

const llave = (t) => String(t ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** ¿Todavía puede buscar sin que se lo pidan? */
export const srsBuscaSola = () => !detenida;

/** Lo que ya se buscó con ese texto, o null. */
export const srsRecordado = (texto) => recordado.get(llave(texto)) ?? null;

/** El nombre sin su concentración («exforge 20/100/5» → «exforge»); '' si no hay qué quitar. */
export function nombreSinConcentracion(texto) {
    const palabras = llave(texto).split(' ');
    const i = palabras.findIndex((p) => /\d/.test(p));
    const solo = i > 0 ? palabras.slice(0, i).join(' ') : '';
    return solo.length >= 4 ? solo : '';
}

/**
 * `{ resultados, usado, error }`: `usado` es el texto con el que salieron (el
 * nombre solo, si completo no trajo nada). `vigente()` falso = la persona
 * siguió escribiendo: no se hace la segunda consulta.
 */
export async function buscarEnSrsParaInventario(texto, vigente = () => true) {
    const q = llave(texto);
    const ya = recordado.get(q);
    if (ya) return ya;
    const pedir = async (t) => ((await buscarEnSrs(t, { porPagina: POR_PAGINA })).data ?? []).map(resultadoDeSrs);
    try {
        let usado = q, resultados = await pedir(q);
        const solo = nombreSinConcentracion(q);
        if (!resultados.length && solo) {
            if (!vigente()) return { resultados: [], usado, error: null, aMedias: true };
            usado = solo;
            resultados = recordado.get(solo)?.resultados ?? await pedir(solo);
        }
        const r = { resultados, usado, error: null, en: new Date().toISOString() };
        recordado.set(q, r);
        if (usado !== q) recordado.set(usado, r);
        return r;
    } catch (e) {
        // «SRS 502» lo contestó el servidor; sin señal no hay número y no cuenta.
        if (/^SRS \d/.test(String(e?.message ?? ''))) detenida = true;
        return { resultados: [], usado: q, error: 'La SRS no responde ahora. Puedes seguir contando.' };
    }
}

/** Si ese texto se buscó y no salió nada: lo que se guarda con el conteo. Un fallo no es «no aparece». */
export function srsNoAparece(texto) {
    const r = srsRecordado(texto);
    return r && !r.resultados.length ? { resultado: 'no_aparece', registro: null, consultado_at: r.en } : null;
}

/** Sólo para las pruebas. */
export function olvidarSrs() { recordado.clear(); detenida = false; }
