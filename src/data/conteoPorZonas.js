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
import { signPhotosDeep } from '../utils/storageFiles';
import { uuidV4 } from './distribucionSinSenal';
import { esFallaDeRed } from './inventarioInicial';

const CLAVE = 'conteo_por_zonas_cola';
const DESCARGA = 'conteo_por_zonas_descarga';
const ZONAS = 'conteo_por_zonas_zonas';
const ESPERA_MAXIMA = 4000;
// Al reenviar aguanta más, pero no para siempre: una petición colgada dejaba
// la cola tomada y nada más salía.
const ESPERA_AL_REENVIAR = 20000;
/** Avisa que la cola cambió. */
export const EVENTO_COLA_CONTEO = 'conteo-por-zonas:cola';
const SIN_SENAL = 'Sin señal. Revisa la conexión e intenta de nuevo.';

const CANTIDAD_IMPOSIBLE = 'Esa cantidad es demasiado grande. Revisa que no sea un código escaneado. Si de verdad hay más de 999, anótalo en partes.';
const ERRORES = {
    SIN_PERMISO: 'No tienes permiso para esto.',
    FUERA_DE_ALCANCE: 'Eso es de otra sucursal.',
    CONTEO_NO_ENCONTRADO: 'No se encontró el conteo.',
    CONTEO_CERRADO_NO_EDITABLE: 'El conteo ya se cerró. Avisa a quien lo dirige.',
    CONTADO_ANTES_DEL_CONTEO: 'La hora del equipo está mal: dice que contaste antes de abrir el conteo.',
    CANTIDAD_IMPOSIBLE,
    // Un código de 12 o 13 dígitos ni siquiera cabe en el número: la base lo dice con otro error.
    'out of range for type integer': CANTIDAD_IMPOSIBLE,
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
    CONTEO_NO_ESTA_EN_REVISION: 'Eso se hace con el conteo terminado y sin aprobar.',
    CONTEO_SIN_FINALIZAR: 'El reporte sale cuando el conteo está terminado.',
    RECUENTO_MISMO_CONTADOR: 'Lo contaste tú. El recuento lo hace otra persona.',
    MOTIVO_INVALIDO: 'Elige el motivo.',
    MOTIVO_NO_APLICA: 'Ese motivo no va con esa diferencia.',
    MOTIVO_PIDE_NOTA: 'Escribe una nota que explique la diferencia.',
    UBICACION_INVALIDA: 'Escribe la zona y el nombre de cada estante.',
    UBICACION_REPETIDA: 'Ya hay un estante con ese nombre en esa zona.',
    YA_NO_HACE_FALTA: 'Ese lote ya no hace falta revisarlo.',
    YA_SE_CONTESTO: 'Otra persona ya lo contestó.',
    PRECIO_INVALIDO: 'Revisa el precio.',
    FALTA_MOTIVO: 'Escribe el motivo.',
    FALTA_PRECIO_O_NOTA: 'Escribe el precio de la caja o una nota.',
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
/**
 * `{ conteo, zonas, puede_dirigir }`, o `{ error, deRed }`. Sin señal devuelve
 * las últimas que se vieron (`recordado: true`): se puede entrar a contar igual.
 */
export async function zonasDelConteo(conteoId) {
    const r = await llamar('conteo_zonas_ver', { p_conteo_id: conteoId });
    if (r.data) {
        try { almacen.guardar(ZONAS, JSON.stringify({ conteoId, datos: r.data })); } catch { /* sin espacio: sólo no se recuerdan */ }
        return signPhotosDeep(r.data);
    }
    if (r.reintentar) {
        try {
            const g = JSON.parse(almacen.leer(ZONAS) || 'null');
            if (g?.conteoId === conteoId) return { ...g.datos, recordado: true };
        } catch { /* dañado */ }
    }
    return { error: r.error ?? 'No se encontró el conteo.', deRed: r.deRed };
}
/** `zonas` es la lista COMPLETA: `[{ id?, nombre, orden }]`. Lo que falte se quita. */
export async function guardarZonasDelConteo(conteoId, zonas) {
    const r = await llamar('conteo_zonas_guardar', { p_conteo_id: conteoId, p_zonas: zonas });
    return r.error ? { error: r.error, deRed: r.deRed } : signPhotosDeep(r.data);
}
/** `{ estado }` o `{ error, deRed }`. También vuelve a abrir una zona terminada. */
export async function tomarZona(zonaId) {
    const r = await llamar('conteo_zona_tomar', { p_zona_id: zonaId });
    return r.error ? { error: r.error, deRed: r.deRed } : { estado: /** @type {any} */ (r.data)?.estado };
}
/** Primero sale lo que falte por enviar de la zona: si algo se queda, no se termina. */
export async function terminarZona(zonaId) {
    await enviarColaDelConteo();
    const faltan = leer().filter((x) => x.zona_id === zonaId);
    if (faltan.length) {
        return { error: faltan.some((x) => x.error) ? 'Hay productos que no se pudieron guardar en esta zona. Corrígelos o quítalos.'
            : `Faltan ${faltan.length} por enviar de esta zona. Espera a tener señal.`, deRed: !faltan.some((x) => x.error), faltan: faltan.length };
    }
    const r = await llamar('conteo_zona_terminar', { p_zona_id: zonaId });
    return r.error ? { error: r.error, deRed: r.deRed } : { estado: /** @type {any} */ (r.data)?.estado };
}
/** Lo contado en la zona, también lo de otros, lo más nuevo primero: `{ capturas, error }`. */
export async function capturasDelConteo(conteoId, zonaId = null, limite = 200) {
    const r = await llamar('conteo_anotaciones_ver', { p_conteo_id: conteoId, p_zona_id: zonaId, p_limite: limite });
    return { capturas: r.data ? await signPhotosDeep(r.data) : [], error: r.error, deRed: r.deRed };
}
export async function anularCaptura(id) {
    const r = await llamar('conteo_anular_anotacion', { p_id: id });
    return r.error ? { error: r.error, deRed: r.deRed } : { error: null };
}

// ── Revisar y aprobar ───────────────────────────────────────────────────────
const datosO = (r) => (r.error ? { error: r.error, deRed: r.deRed } : { datos: r.data, error: null });
/** Lo que falta para aprobar, quién contó, qué atender y los motivos: `{ datos, error }`. */
export async function revisionDelConteo(conteoId) {
    const r = await llamar('conteo_revision', { p_conteo_id: conteoId });
    return datosO(r.data ? { ...r, data: await signPhotosDeep(r.data) } : r);
}
/**
 * Recontar un lote; reemplaza su recuento anterior. `partes` lleva una por
 * precio: `[{ cantidad, precio?, precio_unidades?, vencidos?, ubicacion_id? }]`.
 */
export async function recontarProducto(itemId, partes, nota = null) {
    const ahora = new Date().toISOString();
    return datosO(await llamar('conteo_recontar', { p_item_id: itemId, p_partes: partes, p_nota: nota, p_contado_el: ahora, p_reloj: ahora }));
}
export async function ponerMotivo(conteoId, itemIds, motivo, nota = null) {
    return datosO(await llamar('conteo_poner_motivo', { p_conteo_id: conteoId, p_items: itemIds, p_motivo: motivo, p_nota: nota }));
}
/** Lo vencido que se encontró en la existencia normal, para apartarlo con el retiro. */
export async function vencidosPorApartar(conteoId) {
    return datosO(await llamar('conteo_vencidos_por_apartar', { p_conteo_id: conteoId }));
}
/** Todo el conteo para imprimir o exportar. Quien lo saca registra el egreso. */
export async function reporteDelConteo(conteoId) {
    return datosO(await llamar('conteo_reporte', { p_conteo_id: conteoId }));
}

// ── Conteo corto y estantes ─────────────────────────────────────────────────
/** Lo que conviene contar hoy, con su porqué. */
export async function conteoCortoSugerido(branchId, cuantos = 25) {
    return datosO(await llamar('conteo_corto_sugerir', { p_branch_id: branchId, p_cuantos: cuantos }));
}
export async function estantesDeLaSucursal(branchId) {
    return datosO(await llamar('ubicaciones_ver', { p_branch_id: branchId }));
}
/** `[{ id?, zona, nombre, orden, activa }]`. Un estante no se borra: se desactiva. */
export async function guardarEstantes(branchId, estantes) {
    return datosO(await llamar('ubicaciones_guardar', { p_branch_id: branchId, p_estantes: estantes }));
}

// ── Confirmar precios por lote ──────────────────────────────────────────────
/** `{ datos: { pendientes, en_revision, puede_resolver, hechos, total }, error }`. */
export async function preciosPorConfirmar(branchId) {
    const r = await llamar('precios_lote_lista', { p_branch_id: branchId });
    return datosO(r.data ? { ...r, data: await signPhotosDeep(r.data) } : r);
}
/** Un precio conocido confirma el lote (`CONFIRMADO`); otro precio o una nota va a revisión (`EN_REVISION`). */
export async function contestarPrecioDeLote(loteId, precio, nota = null) {
    return datosO(await llamar('precios_lote_contestar', { p_lote_id: loteId, p_precio: precio, p_nota: nota }));
}
/** Quien aprueba: con precio lo confirma; sin precio lo devuelve a la sucursal. */
export async function resolverPrecioDeLote(loteId, precio = null) {
    return datosO(await llamar('precios_lote_resolver', { p_lote_id: loteId, p_precio: precio }));
}
/** Quien aprueba: un precio ya confirmado vuelve a la sucursal y deja de valer en todas. `precio` es el que se está viendo. */
export async function devolverPrecioDeLote(loteId, precio, motivo) {
    return datosO(await llamar('precios_lote_devolver', { p_lote_id: loteId, p_precio: precio, p_motivo: motivo }));
}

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
        p_conteo_id: e.conteoId, p_clave: e.clave, p_cantidad: e.cantidad, p_contado_el: e.contado_el, p_reloj: new Date().toISOString(),
        p_item_id: e.item_id ?? null, p_producto: e.producto_id ?? null, p_presentacion: e.presentacion ?? null,
        p_lote: e.lote ?? null, p_vence: e.vence ?? null, p_vencidos: !!e.vencidos,
        p_zona_id: e.zona_id ?? null, p_ubicacion_id: e.ubicacion_id ?? null,
        p_precio: e.precio ?? null, p_precio_unidades: e.precio ? (e.precio_unidades ?? null) : null,
        // La corrección entra junto con lo nuevo, o no entra nada.
        p_reemplaza: (e.reemplaza ?? []).map(({ id, clave }) => ({ id: id ?? null, clave: clave ?? null })),
        // Si se sabía que otra persona ya lo contó y dijo que es otro estante.
        ...(typeof e.confirmado === 'boolean' ? { p_confirmado: e.confirmado } : {}),
    });
    if (r.reintentar) return { enEspera: true };
    if (r.error) {
        escribir(leer().map((x) => (x.clave === e.clave ? { ...x, error: r.error } : x)));
        return { error: r.error };
    }
    // Lo corregido que aún esperaba ya no sale.
    const fuera = new Set([e.clave, ...(e.reemplaza ?? []).map((x) => x.clave).filter(Boolean)]);
    escribir(leer().filter((x) => !fuera.has(x.clave)));
    return { id: /** @type {any} */ (r.data)?.id, total: /** @type {any} */ (r.data)?.total };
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
 * `{ id }` si entró; `{ enEspera: true }` si sale después; `{ error }` si la
 * base lo rechazó en el momento: no se queda en la cola, porque la pantalla
 * todavía lo tiene escrito y al corregirlo se contaría dos veces.
 *
 * `linea`: `{ item_id, producto_id, nombre, foto, presentacion, lote, vence,
 * vencidos, cantidad, precio, precio_unidades, zona_id, zona, contado_el,
 * reemplaza }`. `reemplaza` es la lista de lo que corrige: `[{ id }]` lo ya
 * enviado, `[{ clave }]` lo que espera.
 */
export async function anotarEnConteo(conteoId, linea) {
    // La hora se toma ANTES de esperar nada: es la hora en que se contó.
    const e = { ...linea, reemplaza: (linea.reemplaza ?? []).map(({ id, clave }) => ({ id, clave })), conteoId, clave: uuidV4(), contado_el: linea.contado_el || new Date().toISOString(), error: null, quien: null };
    const guardo = escribir([...leer(), e]);
    const quien = await quienSoy();
    if (quien) escribir(leer().map((x) => (x.clave === e.clave ? { ...x, quien } : x)));
    const r = await mandarConPlazo(e, guardo ? ESPERA_MAXIMA : ESPERA_AL_REENVIAR);
    if (r.enEspera && !guardo) return { error: 'No hay espacio en el equipo y no hay señal. No se guardó: anótalo de nuevo.' };
    if (r.enEspera) {
        // Mientras espera, lo que corrige no se ve ni sale: va dentro de ella.
        const viejas = new Set(e.reemplaza.map((x) => x.clave).filter(Boolean));
        if (viejas.size) escribir(leer().filter((x) => x.clave === e.clave || !viejas.has(x.clave)));
        return { enEspera: true };
    }
    if (r.error) { quitarDeLaColaDelConteo(e.clave); return { error: r.error }; }
    return { id: r.id };
}

let enviando = null;
/** Manda lo que quedó. `{ enviadas, sinSenal, errores, deOtraPersona }`. */
export function enviarColaDelConteo() {
    if (enviando) return enviando;
    enviando = (async () => {
        const out = { enviadas: 0, sinSenal: false, errores: 0, deOtraPersona: 0 };
        const yo = await quienSoy();
        for (const e of leer().filter((x) => !x.error)) {
            // En un equipo compartido, lo de otra persona sale cuando ella entre:
            // si no, quedaría a nombre de quien no lo contó.
            if (!yo || (e.quien && e.quien !== yo)) { out.deOtraPersona += 1; continue; }
            const r = await mandarConPlazo(e, ESPERA_AL_REENVIAR);
            if (r.enEspera) { out.sinSenal = true; break; }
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
/** Baja el conteo: `{ simple, error }`. Si ya se había bajado, sin señal sirve ése y no hay error. */
export async function bajarConteo(conteoId) {
    const r = await llamar('conteo_descarga', { p_conteo_id: conteoId });
    if (r.data) {
        bajado = { .../** @type {any} */ (r.data), conteoId };
        // Uno a la vez: son 2 MB. Si no cabe, queda en memoria mientras no se cierre.
        try { almacen.guardar(DESCARGA, JSON.stringify(bajado)); } catch { try { almacen.borrar(DESCARGA); } catch { /* sin almacén */ } }
        return { simple: bajado.modo === 'SIMPLE', error: null };
    }
    const antes = conteoBajado(conteoId);
    if (r.reintentar && antes) return { simple: antes.modo === 'SIMPLE', error: null, recordado: true };
    return { simple: false, error: r.error };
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
/** `{ porCodigo, porNombre, porId }`: por código exacto, por nombre o un producto por su id. */
export function buscarEnConteo(conteoId, texto, productoId = null, limite = 30) {
    const productos = conteoBajado(conteoId)?.productos ?? [];
    const porId = productoId == null ? null : productos.find((p) => Number(p.id) === Number(productoId)) ?? null;
    const q = String(texto ?? '').trim();
    if (!q) return { porCodigo: [], porNombre: [], porId };
    const c = sinCeros(q);
    const porCodigo = c.length >= 4 ? productos.filter((p) => p.codigos.some((x) => sinCeros(x) === c)) : [];
    const { resultados } = porCodigo.length ? { resultados: [] } : filtrar(q, productos, (p) => [p.nombre, p.laboratorio]);
    return { porCodigo, porNombre: resultados.slice(0, limite), porId };
}
