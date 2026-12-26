/**
 * Contar por zonas (2026-12-22): lo que comparten la app y el portal sin saber
 * de pantallas. Los datos y la cola viven en `src/data/conteoPorZonas.js`.
 */

import { mesAnioTexto } from './fecha';
import { esLoteGenerico } from './unidadesInventario';

// «GENERICO» es como se guarda lo que no lleva lote: vale lo mismo que vacío.
const lotePlano = (l) => (esLoteGenerico(l) ? '' : String(l ?? '').trim().toUpperCase());
const mismoTexto = (a, b) => String(a ?? '').trim().toUpperCase() === String(b ?? '').trim().toUpperCase();

/** Lo que lleva lote y lo perecedero no se agrega sin fecha: la base lo rechaza siempre. */
export const pideFecha = (producto) => !!(producto?.regulado || producto?.perecedero);

/** Los lotes de un producto para elegir: los de esa presentación primero, sin repetir lote y fecha. */
export function lotesParaCapturar(producto, presentacion) {
    const vistos = new Set();
    return [...(producto?.lotes ?? [])]
        .sort((a, b) => Number(mismoTexto(b.presentacion, presentacion)) - Number(mismoTexto(a.presentacion, presentacion))
            || String(a.vence ?? '9999').localeCompare(String(b.vence ?? '9999')))
        .filter((l) => {
            const k = `${lotePlano(l.lote)}|${l.vence ?? ''}|${!!l.vencidos}`;
            if (vistos.has(k)) return false;
            vistos.add(k);
            return true;
        })
        // El renglón del conteo sólo vale para SU presentación.
        .map((l) => (mismoTexto(l.presentacion, presentacion) ? l : { ...l, item_id: null }))
        // Un renglón nuevo lleva lo que el producto exige; si a éste le falta, se escribe.
        .filter((l) => l.item_id || ((!producto?.regulado || lotePlano(l.lote)) && (!pideFecha(producto) || l.vence)));
}

/**
 * Cómo se pregunta: el lote, si el producto lo exige; si no, sólo la fecha,
 * porque el lote que se escriba no se guarda.
 */
export const preguntaDeLote = (producto) => (producto?.regulado
    ? { pregunta: '¿Qué lote trae la caja?', otro: 'Otro lote', falta: 'Elige el lote que trae la caja, o toca «Otro lote».' }
    : { pregunta: '¿Qué vencimiento trae la caja?', otro: 'Otra fecha', falta: 'Elige el vencimiento que trae la caja, o toca «Otra fecha».' });
export function rotuloDeOpcion(l, producto) {
    const lote = lotePlano(l.lote);
    const vence = l.vence ? mesAnioTexto(l.vence) : null;
    const conLote = !!lote || !!producto?.regulado;
    return {
        titulo: conLote ? lote || 'Sin lote' : vence ?? 'Sin fecha',
        detalle: [conLote ? (vence ? `Vence ${vence}` : 'Sin fecha') : null, l.vencidos ? 'En vencidos' : null].filter(Boolean).join(' · '),
    };
}
/** «Lote AB1», o null si no lleva. */
export const loteDeCaptura = (c) => (lotePlano(c.lote) ? `Lote ${lotePlano(c.lote)}` : null);

/** Lo mismo ya contado en esta zona: producto, presentación, lote, estante y precio. */
export function yaContado(capturas, linea) {
    return (capturas ?? []).filter((c) => Number(c.producto_id) === Number(linea.producto_id)
        && String(c.zona_id ?? '') === String(linea.zona_id ?? '')
        && mismoTexto(c.presentacion, linea.presentacion)
        && lotePlano(c.lote) === lotePlano(linea.lote)
        && String(c.vence ?? '').slice(0, 7) === String(linea.vence ?? '').slice(0, 7)
        && !!c.vencidos === !!linea.vencidos
        // En dos estantes distintos son dos montones; sin estante, puede ser el mismo.
        && (!c.ubicacion_id || !linea.ubicacion_id || Number(c.ubicacion_id) === Number(linea.ubicacion_id))
        && (Number(c.precio) || 0) === (Number(linea.precio) || 0));
}

/** Lo de otras personas, como lo lee `repetidoAlGuardar`. */
export const comoContado = (capturas) => (capturas ?? []).filter((c) => c.contado_por?.id)
    .map((c) => ({ id: c.id ?? null, clave: c.clave ?? null, quien: c.contado_por.id, nombre: c.contado_por.nombre, cantidad: c.cantidad, cuando: c.contado_el }));

export const sumaDeCapturas = (capturas) => (capturas ?? []).reduce((s, c) => s + (Number(c.cantidad) || 0), 0);

/** «38 de 120» si se sabe cuánto toca; si no, «38 contados». */
export function avanceDeConteo(contados, esperados) {
    const n = Number(contados) || 0;
    const de = Number(esperados) || 0;
    if (de > 0) return { texto: `${n.toLocaleString('es-SV')} de ${de.toLocaleString('es-SV')}`, pct: Math.min(100, Math.round((n / de) * 100)) };
    return { texto: `${n.toLocaleString('es-SV')} ${n === 1 ? 'contado' : 'contados'}`, pct: null };
}

/**
 * Un código de barras no es una cantidad ni un precio: el lector escribe donde
 * esté el foco. El campo deja ver el número entero; cortarlo a seis dígitos lo
 * volvía una cantidad que sí se guardaba. Se frena aquí y no sólo en la base:
 * sin internet el rechazo llega cuando ya nadie está frente al estante.
 */
export const TOPE_POR_ANOTACION = 999;
export const CANTIDAD_IMPOSIBLE = 'Esa cantidad es demasiado grande. Revisa que no sea un código escaneado. Si de verdad hay más de 999, anótalo en partes.';
export const PRECIO_IMPOSIBLE = 'Ese precio es demasiado grande. Revisa que no sea un código escaneado.';
export const cantidadImposible = (t, tope = TOPE_POR_ANOTACION) => Number(t) > tope;
export const precioImposible = (t) => Number(String(t ?? '').replace(',', '.')) > 9999;

/**
 * Qué le falta a una captura para guardarla: `{ campo, texto }`, o null.
 * @param {any} f
 * @param {{ producto?: any, simple?: boolean }} [opciones]
 */
export function faltaEnCaptura(f, { producto, simple = false } = {}) {
    if (!f.presentacion) return { campo: 'presentacion', texto: 'Elige la presentación.' };
    if (!simple) {
        if (!f.elegido) return { campo: 'lote', texto: preguntaDeLote(producto).falta };
        if (f.elegido === 'otro' && producto?.regulado && !lotePlano(f.lote)) return { campo: 'lote', texto: 'Escribe el lote que trae la caja.' };
        if (f.elegido === 'otro' && f.vence && !f.venceIso) return { campo: 'vence', texto: 'Revisa el vencimiento: escríbelo como mes y año, 08/27.' };
        if (f.elegido === 'otro' && !f.venceIso && pideFecha(producto)) return { campo: 'vence', texto: 'Escribe el vencimiento que trae la caja.' };
    }
    if (!/^\d+$/.test(String(f.cantidad ?? '')) || Number(f.cantidad) <= 0) return { campo: 'cantidad', texto: 'Escribe cuántos hay.' };
    if (cantidadImposible(f.cantidad)) return { campo: 'cantidad', texto: CANTIDAD_IMPOSIBLE };
    if (precioImposible(f.precio)) return { campo: 'precio', texto: PRECIO_IMPOSIBLE };
    return null;
}

/** Nombres de zona limpios, sin vacíos ni repetidos; conserva el id de las que ya estaban. */
export function zonasParaGuardar(zonas) {
    const vistos = new Set();
    return (zonas ?? []).map((z) => ({ ...(z.id ? { id: z.id } : {}), nombre: String(z.nombre ?? '').replace(/\s+/g, ' ').trim() }))
        .filter((z) => {
            const k = z.nombre.toLowerCase();
            if (!k || vistos.has(k)) return false;
            vistos.add(k);
            return true;
        })
        .map((z, i) => ({ ...z, orden: i + 1 }));
}

export const ZONAS_COMUNES = ['Vitrina', 'Estantes', 'Refrigerador', 'Bodega', 'Vencidos'];

/** «0827» → «08/27» mientras se escribe. */
export const conBarra = (t) => {
    const d = String(t ?? '').replace(/\D/g, '').slice(0, 6);
    return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
};
export const claveDeLote = (l) => `${l.lote ?? ''}|${l.vence ?? ''}|${!!l.vencidos}`;

const factorDe = (producto, presentacion) => Number((producto?.presentaciones ?? []).find((p) => p.nombre === presentacion)?.factor) || 1;

/** Los precios impresos ya confirmados de ese lote, aquí o en otra sucursal, para esa presentación. */
export function preciosDelLote(producto, lote, presentacion) {
    const l = lotePlano(lote);
    if (!l) return [];
    const factor = factorDe(producto, presentacion);
    return [...new Set((producto?.precios ?? []).filter((p) => lotePlano(p.lote) === l && Number(p.unidades) === factor && Number(p.precio) > 0).map((p) => Number(p.precio)))];
}

/**
 * Pone el precio conocido cuando es uno solo. `precioPuesto` recuerda que no lo
 * escribió la persona: sólo ése se cambia al elegir otro lote.
 */
export function conPrecioDelLote(f, producto, lote) {
    const escrito = f.precio && f.precio !== f.precioPuesto;
    if (escrito) return f;
    const conocidos = preciosDelLote(producto, lote, f.presentacion);
    const puesto = conocidos.length === 1 ? conocidos[0].toFixed(2) : '';
    return { ...f, precio: puesto, precioPuesto: puesto };
}

/** Lo que se manda a guardar, con lo que está escrito en la hoja. */
export function armarCaptura(f, { producto, zona, elegido = null, simple = false, venceIso = null, vencido = false, corregir = null, estante = null }) {
    const precio = Number(String(f.precio ?? '').replace(',', '.')) || null;
    const factor = factorDe(producto, f.presentacion);
    return {
        item_id: elegido?.item_id ?? null, producto_id: producto.id, nombre: producto.nombre, foto: producto.foto ?? null,
        presentacion: f.presentacion, lote: simple ? null : (elegido ? elegido.lote : lotePlano(f.lote)) || null,
        vence: simple ? null : (elegido ? elegido.vence : venceIso) ?? null, vencidos: !!elegido?.vencidos || !!vencido,
        cantidad: Number(f.cantidad), precio, precio_unidades: precio ? factor : null,
        zona_id: zona.id, zona: zona.nombre,
        // Corregir la cantidad no mueve el producto de estante.
        ubicacion_id: (corregir ? corregir.ubicacion_id : estante?.id) ?? null, contado_el: new Date().toISOString(), reemplaza: corregir ? [corregir] : [],
    };
}
/** Los datos con que abre la hoja: vacíos, o los de la captura que se corrige. */
const loteDeLaCaptura = (producto, c) => {
    const l = lotesParaCapturar(producto, c.presentacion).find((x) => lotePlano(x.lote) === lotePlano(c.lote)
        && String(x.vence ?? '').slice(0, 7) === String(c.vence ?? '').slice(0, 7) && !!x.vencidos === !!c.vencidos);
    return l ? claveDeLote(l) : 'otro';
};
export const capturaInicial = (producto, corregir, venceTexto = '') => ({
    presentacion: corregir?.presentacion ?? producto?.presentaciones?.[0]?.nombre ?? '',
    elegido: corregir ? loteDeLaCaptura(producto, corregir) : null, lote: corregir?.lote ?? '', vence: venceTexto,
    cantidad: corregir ? String(corregir.cantidad) : '', precio: Number(corregir?.precio) > 0 ? String(corregir.precio) : '',
});
