import { mensajeAmigable } from '../utils/errorMessages';
import { repartirPos } from '../utils/posDeTarjeta';
import { supabase } from '../supabaseClient';
import { aBase64Reducido } from '@plataforma/fotoParaLeer';
import { firmarRutas } from './chatClientes';

// ═══════════════════════════════════════════════════════════════════════════
// La vista Preventa (2026-11-16). La base cotiza y decide; la función
// `preventa-caja` lleva la venta a la caja, la corrige y la anula.
// ═══════════════════════════════════════════════════════════════════════════

/** Precio por cliente, existencia y errores de cada producto. Lanza si la base falla. */
export async function cotizarPreventa(branchId, customerId, lineas) {
    const { data, error } = await supabase.rpc('preventa_cotizar', {
        p_branch: Number(branchId), p_customer: customerId ? Number(customerId) : null, p_lineas: lineas,
    });
    if (error) throw error;
    return data;
}

/** Datos, tipo, nivel, puntos y última compra del cliente. Lanza si la base falla. */
export async function fetchClienteDePreventa(branchId, customerId) {
    const { data: crudo, error } = await supabase.rpc('preventa_cliente', { p_branch: Number(branchId), p_customer: Number(customerId) });
    if (error) throw error;
    const data = /** @type {{ foto_ruta?: string | null } & Record<string, any> | null} */ (crudo);
    if (!data?.foto_ruta) return data ? { ...data, foto: null } : data;
    // La foto que subió desde la app. Si no se puede firmar, va sin foto.
    const firmadas = await firmarRutas([data.foto_ruta]);
    return { ...data, foto: firmadas.get(data.foto_ruta) ?? null };
}

/**
 * La foto de cada producto, `Map<id, url>`. Para los que entran sin pasar por
 * el buscador (corregir, repetir, un borrador viejo). `id` es único y son ≤30.
 * Si falla, sin fotos: no detiene la venta.
 */
export async function fotosDeProductos(ids) {
    const unicos = [...new Set((ids ?? []).map(Number).filter(Boolean))];
    if (!unicos.length) return new Map();
    const { data, error } = await supabase.from('products').select('id, foto_url').in('id', unicos);
    if (error) { console.error('preventas.js: fotos de productos', error); return new Map(); }
    return new Map((data ?? []).filter((p) => p.foto_url).map((p) => [Number(p.id), p.foto_url]));
}

/** Las preventas de la sucursal, de hoy hacia atrás `dias` días. Lanza si la base falla. */
export async function fetchPreventasDeSala(branchId, dias = 1) {
    const { data, error } = await supabase.rpc('preventas_de_sala', { p_branch: Number(branchId), p_dias: dias });
    if (error) throw error;
    return Array.isArray(data) ? data : [];
}

/* Una respuesta que no llegó no es un «no» (2026-12-21): con la red cortada o
 * un 502/504, la caja pudo haber guardado la venta. Se marca `sinSaber` para
 * que la pantalla no diga «No se cobró». El cobro es seguro de repetir: la
 * función lo lleva por preventa y no lo manda dos veces. */
const sinSaberSiLlego = (error) => error?.name === 'FunctionsFetchError'
    || error?.name === 'FunctionsRelayError'
    || error?.name === 'TypeError'
    || [502, 504].includes(error?.context?.status);

// El número de un toque de «Cobrar». La app no siempre trae `randomUUID`.
const nuevoIntento = () => globalThis.crypto?.randomUUID?.()
    ?? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

// El motivo real viaja en el CUERPO de la respuesta de la función.
async function invocar(body) {
    try {
        const { data, error } = await supabase.functions.invoke('preventa-caja', { body });
        if (error) {
            let detalle = '';
            let cuerpo = null;
            try { cuerpo = await error.context?.json(); detalle = cuerpo?.error ?? ''; } catch { /* sin cuerpo legible */ }
            // Sin respuesta de la función: la pantalla lo dice con su texto; aquí queda anotado.
            if (!detalle && sinSaberSiLlego(error)) mensajeAmigable(error);
            return {
                ok: false, error: detalle || error.message || 'No se pudo.',
                ...(cuerpo?.no_en_caja ? { no_en_caja: true } : {}),
                // El total de la caja no es el que se vio: viene con el suyo.
                // La caja tiene otra versión de la venta: dice qué cambia.
                ...(cuerpo?.caja_distinta ? { caja_distinta: String(cuerpo.caja_distinta) } : {}),
                ...(cuerpo?.total_cambio ? { total_cambio: true, totales: cuerpo.totales } : {}),
                // En qué quedó la venta, dicho por el servidor (2026-12-24). Con él ya no se adivina.
                ...(cuerpo?.codigo ? { codigo: String(cuerpo.codigo) } : {}),
                ...(cuerpo?.preventa_id ? { preventa_id: Number(cuerpo.preventa_id) } : {}),
                ...(cuerpo?.varias ? { varias: true } : {}),
                ...(cuerpo?.se_puede_repetir ? { se_puede_repetir: true } : {}),
                ...(cuerpo?.guardada_con ? { guardada_con: cuerpo.guardada_con } : {}),
                ...((cuerpo?.codigo ? cuerpo.codigo === 'NO_SE_SABE' : sinSaberSiLlego(error)) ? { sinSaber: true } : {}),
            };
        }
        return data ?? { ok: false, error: 'No se pudo.' };
    } catch (err) {
        return { ok: false, error: err?.message ?? 'No se pudo.', ...(sinSaberSiLlego(err) ? { sinSaber: true } : {}) };
    }
}

/**
 * Mandar la venta a caja, o corregir la que ya está (`preventaId`).
 * Devuelve `{ ok, referencia, codigo, corregida, avisos }` o `{ ok: false, error }`. Nunca lanza.
 * Con `sinSaber` pudo haber llegado: se repite con la misma `clave`.
 */
export const enviarPreventaDirecta = ({ branchId, customerId, documento, pago = 'contado', puntos = 0, nota, lineas, preventaId = null, motivoPrecio = null, totalEsperado = null, aseguradoId = null, copagoPct = null, medicoId = null, beneficiarioId = null, alCobrar = false, clave = null, clavesAntes = null, repiteDe = null, noEstaEnCaja = false }) =>
    invocar({
        accion: 'directa', branch_id: Number(branchId), customer_id: customerId ? Number(customerId) : null,
        documento, pago, puntos, nota, lineas, ...(preventaId ? { preventa_id: Number(preventaId) } : {}),
        // Corregida por quien la cobra: la venta sigue siendo de quien la hizo.
        ...(preventaId && alCobrar ? { al_cobrar: true } : {}),
        // La misma clave no deja dos preventas (ver `utils/claveDeEnvio`).
        ...(clave ? { clave_envio: clave } : {}),
        // Las que quedaron sin saberse y se cambiaron después.
        ...(clavesAntes?.length ? { claves_antes: clavesAntes } : {}),
        // La que quedó sin confirmar: el servidor la busca antes de mandar otra.
        ...(repiteDe ? { repite_de: Number(repiteDe) } : {}),
        // La persona la buscó en caja y dijo que no está.
        ...(repiteDe && noEstaEnCaja ? { no_esta_en_caja: true } : {}),
        ...(motivoPrecio ? { motivo_precio: motivoPrecio } : {}),
        // El asegurado de un convenio con copago (Mapfre): con él, la base calcula el copago.
        ...(Number(aseguradoId) > 0 ? { asegurado_id: Number(aseguradoId) } : {}),
        // El % del copago de esa venta (20, 15 o 0), de la vista previa de Mapfre. Sin él, el de la ficha.
        ...(Number(aseguradoId) > 0 && copagoPct != null && Number.isFinite(Number(copagoPct)) ? { copago_pct: Number(copagoPct) } : {}),
        // El médico que recetó (del registro): lo exige la base para antibióticos y lo del libro.
        ...(Number(medicoId) > 0 ? { medico_id: Number(medicoId) } : {}),
        // El beneficiario de la receta en un convenio (Diócesis); va con el asegurado.
        ...(Number(aseguradoId) > 0 && Number(beneficiarioId) > 0 ? { beneficiario_id: Number(beneficiarioId) } : {}),
        ...(totalEsperado != null && Number.isFinite(Number(totalEsperado)) ? { total_esperado: Math.round(Number(totalEsperado) * 100) / 100 } : {}),
    });

/** Borrar la preventa de la caja y marcarla anulada. Nunca lanza. */
/** `borradaEnCaja`: quien anula confirma que ya no está en caja (la borraron allá). */
export const anularPreventa = (preventaId, borradaEnCaja = false) =>
    invocar({ accion: 'anular', preventa_id: Number(preventaId), ...(borradaEnCaja ? { borrada_en_caja: true } : {}) });

/**
 * Los lotes de cada producto en la sucursal, `Map<id, [{lote, vence, unidades}]>`,
 * en el orden en que caja los usa. Lanza si la base falla.
 */
export async function lotesDePreventa(branchId, ids) {
    const unicos = [...new Set((ids ?? []).map(Number).filter(Boolean))];
    if (!unicos.length) return new Map();
    const { data, error } = await supabase.rpc('preventa_lotes', { p_branch: Number(branchId), p_ids: unicos });
    if (error) throw error;
    const filas = /** @type {Array<{ producto_id: number, lotes?: any[] }>} */ (data ?? []);
    // Un lote bloqueado (retiro o vencido) no se ofrece: la caja tampoco lo usa.
    return new Map(filas.map((p) => [Number(p.producto_id), (p.lotes ?? []).filter((l) => !l.bloqueado)]));
}

/**
 * Revisar el cobro de una preventa en la caja SIN cobrar (kiosco de caja).
 * Devuelve `{ ok, motivo, totales, cabecera, renglones }` o `{ ok: false, error }`. Nunca lanza.
 */
export const ensayarCobro = (preventaId, efectivo) =>
    invocar({ accion: 'cobrar', ensayo: true, preventa_id: Number(preventaId), efectivo: Number(efectivo) || 0 });

/**
 * Cobrar una preventa desde el kiosco de caja, DE VERDAD (etapa 2, 2026-11-18):
 * la caja la guarda y la finaliza, y después va a Hacienda. Sólo si la
 * sucursal tiene el cobro encendido. Devuelve `{ ok, total, efectivo, vuelto,
 * numero, documento, cliente, mh }` o `{ ok: false, error }`. Nunca lanza.
 * `visto` y `totalVisto`: lo que muestra la pantalla; si no es lo guardado, no cobra.
 * `copago`: lo que pagó el asegurado de Mapfre (`{ asegurado_id, monto, foto_url,
 * ...datosDeFormaDePago }`); lo anota el servidor. `conLaGuardada`: terminar con la
 * forma de pago con que ya quedó guardada.
 * Un «no» trae siempre `codigo` (sólo `NO_SE_COBRO` asegura que no se cobró) y todo
 * trae `intento`, que es lo que pide `estadoDelCobro`.
 */
export const cobrarPreventa = async (preventaId, efectivo, pago = 'contado', detalle = {}, { visto = null, totalVisto = null, copago = null, conLaGuardada = false } = {}) => {
    const intento = nuevoIntento();
    const r = await invocar({
        accion: 'cobrar', preventa_id: Number(preventaId), efectivo: Number(efectivo) || 0, pago, detalle,
        ...(visto ? { visto } : {}), ...(totalVisto != null ? { total_visto: totalVisto } : {}),
        ...(copago ? { copago } : {}), ...(conLaGuardada ? { con_la_guardada: true } : {}), intento,
    });
    if (r.ok) return { ...r, intento };
    return { ...r, intento, codigo: r.codigo ?? 'NO_SE_SABE' };
};

/**
 * ¿Se cobró? Lee la base: no entra a la caja ni vuelve a cobrar. `{ ok, estado }`:
 * `cobrada` (con lo mismo que un cobro bueno), `sin_cobro`, `guardada` (con
 * `guardada_con`), `en_curso` o `no_se_sabe`. Con el `intento` de `cobrarPreventa`,
 * `sin_cobro` es definitivo: si ese toque no llegó, queda anulado. Nunca lanza.
 */
export const estadoDelCobro = (preventaId, { intento = null } = {}) =>
    invocar({ accion: 'estado_cobro', preventa_id: Number(preventaId), ...(intento ? { intento } : {}) });

/** El ticket de una venta, el mismo que da la caja. `{ ok, ticket, pago, venta }` o `{ ok: false, error }`. */
export const reimprimirVenta = (invoiceId) => invocar({ accion: 'reimprimir', invoice_id: Number(invoiceId) });

/**
 * ¿Le falta marcar su entrada a quien va a vender? `{ mensaje, frena }` o `null`.
 * Si no se puede leer es `null`: un recordatorio no frena una venta.
 */
export async function fetchRecordatorioDeEntrada() {
    try {
        const { data, error } = await /** @type {any} */ (supabase).rpc('mi_recordatorio_de_entrada');
        if (error) { console.error('recordatorio de entrada:', error); return null; }
        return data?.mensaje ? { mensaje: String(data.mensaje), frena: data.frena === true } : null;
    } catch (e) {
        console.error('recordatorio de entrada:', e);
        return null;
    }
}

/** ¿La sucursal tiene encendido el cobro desde el kiosco? `null` si no se pudo leer. */
export async function cobroEncendido(branchId) {
    if (!branchId) return false;
    const { data, error } = await supabase.from('cobro_kiosco_sucursales')
        .select('encendido').eq('branch_id', Number(branchId)).maybeSingle();
    if (error) { console.error('preventas: cobroEncendido failed:', error.message); return null; }
    return data?.encendido === true;
}

/**
 * Lee la foto del voucher de una venta con tarjeta (`leer-pago-de-credito`, forma
 * «venta»). No guarda nada. `{ veredicto, leido, pos, firmado, firma }` o `{ error }`; nunca lanza.
 */
export async function leerVoucherDeVenta(archivo, branchId) {
    try {
        const { data, error } = await supabase.functions.invoke('leer-pago-de-credito', {
            body: { imagenBase64: await aBase64Reducido(archivo), mimeType: 'image/jpeg', forma: 'venta', branch_id: Number(branchId) },
        });
        if (error || !data || data.error) return { error: error ?? new Error(data?.error ?? 'NO_SE_PUDO_LEER') };
        return data;
    } catch (error) {
        return { error };
    }
}

/** Los POS de TARJETA (`caja_terminales_pos`): ver `repartirPos`. */
export async function terminalesDeSala(branchId) {
    const { data, error } = await supabase.from('caja_terminales_pos')
        .select('terminal, entidad, branch_id, uso').order('branch_id').order('entidad').limit(200);
    if (error) throw error;
    return repartirPos(data ?? [], branchId);
}

/**
 * Leer la orden de Mapfre con la cámara (`leer-detalle-mapfre`): gestión,
 * paciente y medicamentos. Nada se guarda. `{ ok, leido }` o `{ ok: false, error }`; nunca lanza.
 */
export async function leerOrdenMapfre(imagenes) {
    try {
        const { data, error } = await supabase.functions.invoke('leer-detalle-mapfre', { body: { imagenes } });
        if (error) {
            let detalle = '';
            try { detalle = (await error.context?.json())?.error ?? ''; } catch { /* sin cuerpo legible */ }
            return { ok: false, error: detalle || error.message || 'No se pudo leer.' };
        }
        return { ok: true, leido: data?.leido ?? {} };
    } catch (err) {
        return { ok: false, error: err?.message ?? 'No se pudo leer.' };
    }
}


/**
 * Las alternativas del mismo principio activo con existencia en la sucursal
 * (ola de la venta, 10). Cada una: `{ id, nombre, foto, principio_activo,
 * bajo_receta, es_antibiotico, sugerido, existencia, precio, presentacion, factor }`.
 * Devuelve `{ alternativas, error }`. Nunca lanza.
 */
export async function alternativasDelProducto(branchId, productoId) {
    const { data, error } = await supabase.rpc('preventa_alternativas', {
        p_branch: Number(branchId), p_product: Number(productoId),
    });
    if (error) return { alternativas: [], error: error.message };
    return { alternativas: Array.isArray(data) ? data : [], error: null };
}

/**
 * Venta cruzada para lo que lleva la venta (ola de la venta, 11). Devuelve
 * `{ juntos, categoria, promociones, error }`. Nunca lanza.
 *  - `juntos`: lo que se compra junto en ventas reales (`veces` = facturas).
 *  - `categoria`: lo que más vende la sucursal en la misma categoría (`vendido`).
 *    Cada sugerencia: `{ id, nombre, foto, categoria, bajo_receta, existencia, precio }`,
 *    sólo con existencia en la sucursal y que no va ya en la venta.
 *  - `promociones`: `{ product_id, promocion, tipo ('combo'|'precio_2x1'|'regalo'|'promocion'),
 *    precio, por_unidad, requiere_product_id, requiere, inicio, fin, en_la_venta }`.
 */
export async function ventaCruzada(branchId, productoIds) {
    const ids = [...new Set((productoIds || []).map(Number).filter((n) => n > 0))];
    if (!ids.length) return { juntos: [], categoria: [], promociones: [], error: null };
    const { data, error } = /** @type {{ data: { juntos?: object[], categoria?: object[], promociones?: object[] } | null, error: any }} */ (
        await supabase.rpc('preventa_venta_cruzada', {
        p_branch: Number(branchId), p_productos: ids,
    }));
    if (error) return { juntos: [], categoria: [], promociones: [], error: error.message };
    return {
        juntos: data?.juntos ?? [], categoria: data?.categoria ?? [], promociones: data?.promociones ?? [], error: null,
    };
}
