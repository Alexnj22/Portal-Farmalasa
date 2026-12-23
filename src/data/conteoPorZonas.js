// El conteo por zonas (2026-12-22): zonas, descarga y la cola de lo contado.
//
// Se cuenta caminando y la señal va y viene. Cada captura se guarda PRIMERO en
// el equipo, con su clave y la hora en que se contó, y después se manda. La base
// contesta lo mismo si la clave ya entró, así que un reintento nunca suma dos
// veces. Sirve igual en la app y en el portal.
//
// Nada se borra solo: lo que la base rechaza se queda con su motivo hasta que
// la persona lo reintente o lo quite.
import * as almacen from '@plataforma/almacen';
import { emitir } from '@plataforma/eventos';
import { supabase } from '../supabaseClient';
import { filtrar } from '../utils/busqueda';
import { uuidV4 } from './distribucionSinSenal';
import { esFallaDeRed } from './inventarioInicial';

const CLAVE = 'conteo_por_zonas_cola';
const DESCARGA = 'conteo_por_zonas_descarga';
const ESPERA_MAXIMA = 4000;
// Al reenviar aguanta más, pero no para siempre: una petición colgada dejaba
// la cola tomada y nada más salía.
const ESPERA_AL_REENVIAR = 20000;
/** Avisa que la cola cambió. */
export const EVENTO_COLA_CONTEO = 'conteo-por-zonas:cola';
const SIN_SENAL = 'Sin señal. Revisa la conexión e intenta de nuevo.';

const ERRORES = {
    SIN_PERMISO: 'No tienes permiso para esto.',
    FUERA_DE_ALCANCE: 'Ese conteo es de otra sucursal.',
    CONTEO_NO_ENCONTRADO: 'No se encontró el conteo.',
    CONTEO_CERRADO_NO_EDITABLE: 'El conteo ya se cerró. Avisa a quien lo dirige.',
    CONTADO_ANTES_DEL_CONTEO: 'La hora del equipo está mal: dice que contaste antes de abrir el conteo.',
    CANTIDAD_INVALIDA: 'Escribe una cantidad de 0 o más.',
    PRECIO_SIN_EMPAQUE: 'Elige de qué presentación es el precio.',
    ZONA_CON_CAPTURAS: 'Esa zona ya tiene productos contados y no se puede quitar.',
    ZONA_REPETIDA: 'Hay dos zonas con el mismo nombre.',
    ZONA_INVALIDA: 'Escribe el nombre de cada zona.',
    ZONA_DE_OTRA_PERSONA: 'La termina quien la está contando o quien dirige el conteo.',
    ZONA_DE_OTRO_CONTEO: 'Esa zona ya no está en este conteo.',
    ZONA_NO_ENCONTRADA: 'Esa zona ya no está en este conteo.',
    UBICACION_DE_OTRA_SUCURSAL: 'Ese estante es de otra sucursal.',
    ITEM_NO_ENCONTRADO: 'Ese producto ya no está en el conteo.',
    ANOTACION_AJENA: 'Lo contó otra persona. Lo corrige quien aprueba.',
    ANOTACION_NO_ENCONTRADA: 'Eso ya no está.',
    PRODUCTO_NO_ENCONTRADO: 'Ese producto no existe o está inactivo.',
    PRESENTACION_REQUERIDA: 'Elige la presentación.',
    LOTE_GENERICO_NO_VALE: 'Este producto lleva lote: escribe el que trae la caja.',
    LOTE_REQUERIDO: 'Este producto lleva lote: escribe el que trae la caja.',
    VENCE_REQUERIDO: 'Este producto vence: escribe la fecha.',
    VENCE_FUERA_DE_RANGO: 'Revisa el vencimiento: la fecha no es posible.',
    CONTEO_SIN_AREA_DE_VENCIDOS: 'Este conteo no tiene área de vencidos.',
};
function mensaje(error) {
    if (!error) return null;
    if (esFallaDeRed(error)) return SIN_SENAL;
    const m = String(error.message ?? error);
    const k = Object.keys(ERRORES).find((c) => m.includes(c));
    if (!k) console.error('[conteo por zonas]', m);
    return k ? ERRORES[k] : 'No se pudo guardar. Intenta de nuevo.';
}
// Se reintenta lo que no es culpa de lo escrito: sin señal, la base ocupada o
// la sesión vencida. `P0001` es una regla del conteo: ésa no se reintenta sola.
const seReintenta = (e) => esFallaDeRed(e) || /^(08|40|53|55|57)/.test(String(e?.code ?? '')) || /^PGRST(0|30)/.test(String(e?.code ?? '')) || /JWT/i.test(String(e?.message ?? ''));

async function llamar(fn, args) {
    const { data, error } = await supabase.rpc(fn, args);
    return { data: data ?? null, error: mensaje(error), deRed: esFallaDeRed(error), reintentar: !!error && seReintenta(error) };
}

// ── Zonas ───────────────────────────────────────────────────────────────────
export const verZonasDelConteo = (conteoId) => llamar('conteo_zonas_ver', { p_conteo_id: conteoId });
/** `zonas` es la lista COMPLETA: `[{ id?, nombre, orden }]`. Lo que falte se quita. */
export const guardarZonasDelConteo = (conteoId, zonas) => llamar('conteo_zonas_guardar', { p_conteo_id: conteoId, p_zonas: zonas });
/** También vuelve a abrir una zona terminada. */
export const tomarZonaDelConteo = (zonaId) => llamar('conteo_zona_tomar', { p_zona_id: zonaId });
/**
 * Terminar la zona. Primero sale lo que falte por enviar de ella: si algo se
 * queda, no se termina.
 */
export async function terminarZonaDelConteo(zonaId) {
    await enviarColaDelConteo();
    const faltan = leer().filter((x) => x.zonaId === zonaId).length;
    if (faltan) return { data: null, error: `Faltan ${faltan} por enviar de esta zona.`, deRed: false, reintentar: true, faltan };
    return llamar('conteo_zona_terminar', { p_zona_id: zonaId });
}
export const ultimoContado = (conteoId, zonaId = null, limite = 50) => llamar('conteo_anotaciones_ver', { p_conteo_id: conteoId, p_zona_id: zonaId, p_limite: limite });
export const anularContado = (anotacionId) => llamar('conteo_anular_anotacion', { p_id: anotacionId });

// ── La cola ─────────────────────────────────────────────────────────────────
function leer() {
    try { const l = JSON.parse(almacen.leer(CLAVE) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
}
/** false si el equipo no pudo guardar: entonces no se puede prometer que espera. */
function escribir(lista) {
    let guardo = true;
    try { almacen.guardar(CLAVE, JSON.stringify(lista)); } catch (e) { guardo = false; console.error('[conteo por zonas] no se pudo guardar la cola', e); }
    try { emitir(EVENTO_COLA_CONTEO); } catch { /* sin quien escuche */ }
    return guardo;
}
// Se sale de la sesión guardada en el equipo: funciona sin señal.
async function quienSoy() {
    try {
        const { data, error } = await supabase.auth.getSession();
        if (error) console.error('[conteo por zonas] sesión', error.message);
        return data?.session?.user?.id ?? null;
    } catch { return null; }
}

/** Lo que espera salir de este conteo (lo más nuevo primero), con su `error` si la base lo rechazó. */
export const colaDelConteo = (conteoId) => leer().filter((x) => x.conteoId === conteoId).reverse();
/** Lo que falta por enviar de todos los conteos. */
export const faltanPorEnviar = () => leer().length;
/** Quitar una captura rechazada. Sólo cuando la persona lo pide. */
export const quitarDeLaColaDelConteo = (clave) => escribir(leer().filter((x) => x.clave !== clave));

async function mandar(e) {
    const r = await llamar('conteo_anotar', {
        p_conteo_id: e.conteoId, p_clave: e.clave, p_cantidad: e.cantidad, p_contado_el: e.contadoEl,
        p_item_id: e.itemId ?? null, p_producto: e.productoId ?? null, p_presentacion: e.presentacion ?? null,
        p_lote: e.lote ?? null, p_vence: e.vence ?? null, p_vencidos: !!e.vencidos,
        p_zona_id: e.zonaId ?? null, p_ubicacion_id: e.ubicacionId ?? null,
        p_precio: e.precio ?? null, p_precio_unidades: e.precio ? (e.precioUnidades ?? null) : null,
    });
    if (r.reintentar) return { enEspera: true };
    let error = r.error;
    // Al corregir se anula lo de antes. Si se corta aquí se reintenta todo: la
    // clave evita contarlo dos veces.
    if (!error && e.reemplaza) {
        const a = await anularContado(e.reemplaza);
        if (a.reintentar) return { enEspera: true };
        if (a.error) error = `Quedó también lo de antes: ${a.error}`;
    }
    if (error) {
        escribir(leer().map((x) => (x.clave === e.clave ? { ...x, error } : x)));
        return { error };
    }
    escribir(leer().filter((x) => x.clave !== e.clave));
    return { id: /** @type {any} */ (r.data)?.id, itemId: /** @type {any} */ (r.data)?.item_id, total: /** @type {any} */ (r.data)?.total };
}
async function mandarConPlazo(e, plazo) {
    let reloj;
    const r = await Promise.race([
        mandar(e).catch((err) => { console.error('[conteo por zonas]', err); return { enEspera: true }; }),
        new Promise((ok) => { reloj = setTimeout(() => ok({ enEspera: true }), plazo); }),
    ]);
    clearTimeout(reloj);
    return r;
}

/**
 * Anotar lo contado. Se guarda en el equipo y se intenta mandar.
 * `{ id, itemId, total }` si entró; `{ enEspera: true }` si sale después;
 * `{ error }` si la base lo rechazó (se queda en la cola con ese texto).
 * `linea`: `cantidad` (en la presentación contada), `itemId` o `productoId` +
 * `presentacion`, `lote`, `vence`, `vencidos`, `zonaId`, `ubicacionId`,
 * `precio` + `precioUnidades`, `reemplaza` (la anotación que corrige), y
 * `nombre` y lo que haga falta para mostrarla mientras espera.
 */
export async function anotarEnConteo(conteoId, linea) {
    // La hora se toma ANTES de esperar nada: es la hora en que se contó.
    const e = { ...linea, conteoId, clave: linea.clave || uuidV4(), contadoEl: linea.contadoEl || new Date().toISOString(), error: null, quien: null };
    const guardo = escribir([...leer().filter((x) => x.clave !== e.clave), e]);
    const quien = await quienSoy();
    if (quien) escribir(leer().map((x) => (x.clave === e.clave ? { ...x, quien } : x)));
    const r = await mandarConPlazo(e, guardo ? ESPERA_MAXIMA : ESPERA_AL_REENVIAR);
    if (r.enEspera && !guardo) return { error: 'No hay espacio en el equipo y no hay señal. No se guardó: anótalo de nuevo.' };
    return { enEspera: false, id: null, error: null, ...r, clave: e.clave };
}

let enviando = null;
/** Manda lo que quedó. `{ enviadas, enEspera, errores, deOtraPersona }`. */
export function enviarColaDelConteo() {
    if (enviando) return enviando;
    enviando = (async () => {
        const out = { enviadas: 0, enEspera: false, errores: 0, deOtraPersona: 0 };
        const yo = await quienSoy();
        for (const e of leer().filter((x) => !x.error)) {
            // En un equipo compartido, lo de otra persona sale cuando ella entre:
            // si no, quedaría a nombre de quien no lo contó.
            if (!yo || (e.quien && e.quien !== yo)) { out.deOtraPersona += 1; continue; }
            const r = await mandarConPlazo(e, ESPERA_AL_REENVIAR);
            if (r.enEspera) { out.enEspera = true; break; }
            if (r.error) out.errores += 1; else out.enviadas += 1;
        }
        return out;
    })().finally(() => { enviando = null; });
    return enviando;
}
/** Volver a intentar una captura rechazada, con la misma clave. */
export function reintentarDelConteo(clave) {
    escribir(leer().map((x) => (x.clave === clave ? { ...x, error: null } : x)));
    return enviarColaDelConteo();
}

// ── Contar sin señal: lo descargado ─────────────────────────────────────────
let bajado = null;   // { conteoId, version, modo, ubicaciones, productos }
/** Baja el conteo. Sin señal usa lo último bajado (`recordado: true`). `{ data, error, recordado }`. */
export async function bajarConteo(conteoId) {
    const r = await llamar('conteo_descarga', { p_conteo_id: conteoId });
    if (r.data) {
        bajado = { .../** @type {any} */ (r.data), conteoId };
        // Uno a la vez: son 2 MB. Si no cabe, queda en memoria mientras no se cierre.
        try { almacen.guardar(DESCARGA, JSON.stringify(bajado)); } catch { try { almacen.borrar(DESCARGA); } catch { /* sin almacén */ } }
        return { data: bajado, error: null, recordado: false };
    }
    const antes = conteoBajado(conteoId);
    if (r.reintentar && antes) return { data: antes, error: null, recordado: true };
    return { data: null, error: r.error, recordado: false };
}
/** Lo que ya está en el equipo, sin pedir nada. */
export function conteoBajado(conteoId) {
    if (bajado?.conteoId === conteoId) return bajado;
    try {
        const g = JSON.parse(almacen.leer(DESCARGA) || 'null');
        if (g?.conteoId === conteoId) { bajado = g; return g; }
    } catch { /* dañado o sin almacén: se vuelve a bajar */ }
    return null;
}
// Un lector lee el mismo código con o sin el cero de adelante (UPC y EAN).
const sinCeros = (c) => String(c ?? '').trim().replace(/^0+/, '');
/** Por código exacto o, si no es un código, por nombre. `{ productos, porCodigo, aproximado }`. */
export function buscarEnConteo(conteoId, textoOCodigo, limite = 30) {
    const q = String(textoOCodigo ?? '').trim();
    const productos = conteoBajado(conteoId)?.productos ?? [];
    if (!q) return { productos: [], porCodigo: false, aproximado: false };
    const c = sinCeros(q);
    const exactos = c.length >= 4 ? productos.filter((p) => p.codigos.some((x) => sinCeros(x) === c)) : [];
    if (exactos.length) return { productos: exactos, porCodigo: true, aproximado: false };
    const { resultados, aproximado } = filtrar(q, productos, (p) => [p.nombre, p.laboratorio]);
    return { productos: resultados.slice(0, limite), porCodigo: false, aproximado };
}
