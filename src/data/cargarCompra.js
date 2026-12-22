import { supabase } from '../supabaseClient';
import { buscarProductos as buscarPorRegla } from './busquedaProductos';
import { anotar } from './audit';
import { mensajeAmigable } from '../utils/errorMessages';

// Cargar compra desde el documento — la capa de datos.
//
// **Nada de esto escribe en el sistema de origen.** La pantalla arma la compra
// y la muestra, y `simularCarga` arma el formulario exacto que se mandaría y lo
// revisa — sólo leyendo del otro lado. `enviarCarga` manda la revisada; la
// función la tiene detrás de un interruptor (docs/planes-cerrados/PLAN-CARGAR-COMPRAS-EN-BODEGA-2026-10-29.md).
//
// La propuesta la calcula la edge function `leer-dte-json`, que es la única que
// puede leer el JSON y el PDF del bucket privado. Se la invoca con la sesión de
// quien mira la pantalla —la función comprueba el permiso del módulo— y no con
// el secreto de servicio, que es sólo para los barridos desde Postgres.

/** Los documentos recibidos que todavía no tienen compra registrada. */
export async function fetchDocumentosSinCargar(dias = 60) {
    // La versión json: la de filas se corta en 1000 sin avisar, y con seis
    // meses ya pasa (medido el 30-oct: ~1,015) — se perdían las más viejas.
    const { data, error } = await supabase.rpc('get_documentos_sin_cargar_json', { p_dias: dias });
    if (error) return { filas: [], error };
    return { filas: Array.isArray(data) ? data : [], error: null };
}

/**
 * Lo que pasó con cada documento al mandarlo a Bodega desde el portal:
 * `{ document_id: { estado, erp_compra_id, updated_at } }`, con el envío MÁS
 * RECIENTE de cada uno. Las revisiones (`simulada`) no cuentan: revisar no es
 * procesar. Sin fila, el documento está pendiente.
 *
 * Por tandas de 200 ids: `document_id` se repite (un reintento deja otra fila),
 * así que acotar la entrada no acota la salida — pero sin las revisiones son
 * pocas filas por documento, muy lejos del techo de 1000.
 */
export async function fetchEstadosDeCarga(documentIds = []) {
    const ids = [...new Set(documentIds.filter(Boolean))];
    const tandas = [];
    for (let i = 0; i < ids.length; i += 200) tandas.push(ids.slice(i, i + 200));
    const res = await Promise.all(tandas.map((t) => supabase.from('compra_carga')
        .select('document_id, estado, erp_compra_id, updated_at')
        .in('document_id', t).neq('estado', 'simulada')));
    const err = res.find((r) => r.error)?.error;
    if (err) return { estados: {}, error: err };
    const estados = {};
    for (const r of res.flatMap((x) => x.data ?? [])) {
        const prev = estados[r.document_id];
        if (!prev || r.updated_at > prev.updated_at) estados[r.document_id] = r;
    }
    return { estados, error: null };
}

/**
 * Pistas para la cola, por documento: la compra que PARECE ser la misma
 * cargada a mano con otro número (`compra`), y si el proveedor está
 * clasificado como gasto (`gasto`, el nombre de la categoría). Es una
 * sugerencia: nada sale de la cola hasta que alguien la confirma.
 */
export async function fetchPistasSinCargar(documentIds = []) {
    const ids = [...new Set(documentIds.filter(Boolean))];
    if (!ids.length) return { pistas: {}, error: null };
    const { data, error } = await supabase.rpc('get_pistas_documentos_sin_cargar', { p_ids: ids });
    if (error) return { pistas: {}, error };
    return { pistas: Object.fromEntries((/** @type {any[]} */ (data) ?? []).map(r => [r.document_id, r])), error: null };
}

/**
 * Saca un documento de la cola por decisión de una persona:
 *   'cargada_a_mano' (con la compra que es), 'no_va_a_bodega' (sólo éste), o
 *   'proveedor_no_va' (todo lo de ese proveedor, hoy y en adelante).
 */
export async function resolverDocumento(documentId, motivo, receiptId = null) {
    const { data, error } = await supabase.rpc('compra_resolver_documento', {
        p_document_id: documentId, p_motivo: motivo, p_receipt_id: receiptId,
    });
    return { data, error: error?.message ?? null };
}

/** Deshace «No va a Bodega»: la factura (o, con `proveedor`, todo lo de ese
 *  proveedor) vuelve a la cola. */
export async function devolverDocumento(documentId, proveedor = false) {
    const { data, error } = await supabase.rpc('compra_devolver_documento', {
        p_document_id: documentId, p_proveedor: !!proveedor,
    });
    return { ok: !!/** @type {any} */ (data)?.ok, error: error?.message ?? null };
}

/**
 * La compra armada de un documento: encabezado y renglones, cada uno diciendo
 * **de dónde salió** su producto (código de barras, diccionario o parecido) y
 * su lote y vencimiento (la descripción o el PDF).
 *
 * Medido sobre 36 facturas de 12 proveedores: 94.3% de los renglones con
 * producto propuesto, 93.5% con lote, 92.1% con vencimiento.
 */
// `manualId`: una factura en papel (`compra_documento_manual`) en vez de un DTE.
// Lectura adelantada: la lista pide la propuesta de una factura cuando el
// puntero pasa por encima (y de las primeras de la página), así al abrirla ya
// está. Se usa UNA vez y vence a los 2 minutos — lo que la persona confirma
// después cambia la propuesta, y una vieja mostraría emparejados viejos.
const adelantadas = new Map();
export function adelantarPropuesta(documentId) {
    if (!documentId) return;
    const ya = adelantadas.get(documentId);
    if (ya && Date.now() - ya.t < 120000) return;
    const promesa = leerPropuesta(documentId, null);
    promesa.catch(() => adelantadas.delete(documentId));
    adelantadas.set(documentId, { t: Date.now(), promesa });
}

/**
 * Cómo se parte un renglón (pack) de ese proveedor. `partes` vacío = entero.
 * Con `documentId` vale sólo para esa factura; sin él, se recuerda.
 * `descripcion` y `precio` son los de la factura: si cambian, se vuelve a preguntar.
 */
export async function guardarParticion({ emisorNit, llave, partes, documentId = null, descripcion = null, precio = null, contexto = {} }) {
    const { error } = await supabase.rpc('guardar_particion_renglon', {
        p_emisor_nit: emisorNit, p_llave: llave, p_partes: partes, p_document_id: documentId,
        p_descripcion: descripcion, p_precio: precio,
    });
    if (!error) anotar('COMPRA_RENGLON_PARTIDO', llave, { partes, solo_esta_factura: documentId != null, ...contexto });
    return { error: error?.message ?? null };
}

export async function fetchPropuesta(documentId, manualId = null) {
    const ya = !manualId && adelantadas.get(documentId);
    if (ya) {
        adelantadas.delete(documentId);
        if (Date.now() - ya.t < 120000) {
            const r = await ya.promesa;
            if (!r.error) return r;
        }
    }
    return leerPropuesta(documentId, manualId);
}

async function leerPropuesta(documentId, manualId) {
    const { data, error } = await supabase.functions.invoke('leer-dte-json', {
        body: manualId
            ? { manual_id: manualId, modo: 'propuesta', max_items: 300 }
            : { document_ids: [documentId], modo: 'propuesta', max_items: 300 },
    });
    if (error) return { propuesta: null, error: error.message ?? 'No se pudo leer la factura.' };
    const doc = data?.documentos?.[0];
    if (!doc) return { propuesta: null, error: 'La factura no trae nada.' };
    if (doc.error) return { propuesta: null, error: doc.error };
    return { propuesta: doc, error: null };
}

/**
 * Guardar que ese código de ese proveedor ES ese producto.
 *
 * Es la pieza que hace que el trabajo baje solo: está medido que **el 87% de
 * los renglones usan un código de proveedor que se repite**, así que cada
 * confirmación deja de preguntarse para siempre. El diccionario **no aprende de
 * lo que adivinó el parecido de nombre** — sólo de esto y del código de barras.
 */
//
// Anota su propia entrada en la bitácora (D3, 2026-09-28). `contexto` lleva lo
// legible que sólo la pantalla conoce (el nombre del proveedor y del producto).
//
// `factor`: cuántas unidades del producto trae cada unidad que factura el
// proveedor («CJA 10 U» → 10). Se aprende junto con el producto.
export async function confirmarProducto(emisorNit, codigoProveedor, productId, contexto = {}, factor = 1) {
    const { error } = await supabase.rpc('confirmar_alias_producto', {
        p_emisor_nit: emisorNit,
        p_codigo_prov: codigoProveedor,
        p_product_id: Number(productId),
        p_factor: Number(factor) > 0 ? Number(factor) : 1,
    });
    if (!error) {
        anotar('COMPRA_ALIAS_CONFIRMADO', productId, { codigo: codigoProveedor, factor, ...contexto });
    }
    return { error: error?.message ?? null };
}

/**
 * La lista completa de preguntas distintas, ordenada por cuánto destraba cada
 * una.
 *
 * Es lo que evita abrir factura por factura: la pregunta es
 * `(proveedor, su código)`, no `renglón`, y está medido que el 87% de los
 * renglones usan un código que se repite. Responder la primera de la lista
 * resuelve más renglones que responder cualquier otra.
 *
 * **El estado lo recorta la BASE, no el navegador**, y no es un detalle: son
 * 3,016 renglones distintos y la consulta trae 500. Ordenados con los
 * pendientes adelante —que son 3,003—, un apartado o un confirmado no entraba
 * nunca en esos 500. El filtro «Todos» mostraba una sola cosa y no había forma
 * de llegar a los otros dos estados desde la pantalla.
 *
 * `estado`: `pendientes` · `apartados` · `resueltos` · `todos`.
 */
export async function fetchProductosPorConfirmar(estado = 'pendientes', busca = '', limite = 500) {
    // La búsqueda la decide la BASE, antes del tope: filtrar en el navegador
    // las 500 que llegan dejaba afuera 2,936 de 3,436 confirmados (GRIIN FLEX,
    // ULTRA FLEX), y lo que no aparece no se puede corregir.
    const { data, error } = await supabase.rpc('get_productos_por_confirmar', {
        p_estado: estado, p_limite: limite, p_busca: busca?.trim() || null,
    });
    if (error) return { filas: [], error };
    return { filas: data ?? [], error: null };
}

/**
 * Traer los productos del sistema ahora, sin esperar la sincronización de cada
 * 10 minutos: así una ficha recién corregida (costo, presentación) ya cuenta en
 * la propuesta. El servidor no lo repite más de una vez por minuto. Nunca
 * lanza: si no se pudo, la carga sigue con lo que hay.
 */
export async function refrescarCatalogo() {
    const { data, error } = await supabase.functions.invoke('leer-dte-json', { body: { modo: 'refrescar_catalogo' } });
    if (error) return { refrescado: false, error: error.message ?? 'No se pudo actualizar.' };
    return { refrescado: !!data?.refrescado, cambios: Number(data?.cambios ?? 0), error: data?.error ?? null };
}

/**
 * Cuántas unidades trae cada una del proveedor, contra el producto que Bodega
 * eligió a mano. Misma regla que la propuesta (documento → precio), corrida en
 * el servidor porque el costo del catálogo no se lee desde el navegador.
 * Devuelve `{ factor: null }` si no se pudo: quien llama decide el respaldo.
 */
export async function factorParaProducto({ productId, costoNeto, descripcion, cantidad, emisor }) {
    const { data, error } = await supabase.functions.invoke('leer-dte-json', {
        body: { modo: 'factor', product_id: productId, costo_neto: costoNeto ?? null, descripcion: descripcion ?? '', cantidad: cantidad ?? null, emisor: emisor ?? '' },
    });
    if (error || !data?.factor) return { factor: null, origen: null, presentaciones: null, saldo: null, costoUnidadAntes: null, error: error?.message ?? 'sin respuesta' };
    return { factor: Number(data.factor), origen: data.origen ?? null, presentaciones: data.presentaciones ?? null, saldo: data.saldo_sugerido ?? null, numeros: data.numeros_distintos ?? [], costoUnidadAntes: Number(data.costo_unidad_antes) > 0 ? Number(data.costo_unidad_antes) : null, regulado: data.regulado !== false, error: null };
}

/**
 * Leer una tanda de documentos para armar esa lista.
 *
 * Corre por tandas y devuelve cuánto queda porque son 615 documentos y una
 * Edge Function vive 150 segundos. **Un documento leído no se vuelve a leer**
 * —la cuenta de renglones se acumula, y leerlo dos veces la inflaría—, así que
 * llamar de más no rompe nada: simplemente no hace nada.
 */
export async function barrerDocumentos({ dias = 90, tanda = 40 } = {}) {
    const { data, error } = await supabase.functions.invoke('leer-dte-json', {
        body: { modo: 'barrido', dias, tanda },
    });
    if (error) return { resultado: null, error: error.message ?? 'No se pudieron leer las facturas.' };
    return { resultado: data, error: null };
}

/**
 * Apartar un renglón que no es un producto nuestro (un flete, un servicio).
 *
 * Sin esto la lista no se termina nunca: siempre quedarían abajo las mismas
 * diez líneas que nadie va a emparejar con nada.
 *
 * **Es un clic: no pide motivo.** Preguntarle «¿por qué?» a cada flete costaba
 * una segunda decisión sobre justo los renglones que uno quiere sacarse de
 * encima rápido. Lo que se pierde no es la trazabilidad —la base guarda quién y
 * cuándo, y el portal lo anota en la bitácora—: se pierde una excusa escrita que
 * nadie iba a leer. Y como se ven con el filtro «No son productos», un error se
 * revisa mirando la lista, no leyendo motivos.
 */
//
// Apartar y devolver anotan su entrada en la bitácora desde acá (D3).
export async function apartarRenglon(id, deshacer = false, contexto = {}) {
    const { error } = await supabase.rpc('ignorar_renglon_pendiente', {
        p_id: id, p_motivo: null, p_deshacer: deshacer,
    });
    if (!error) {
        anotar(deshacer ? 'COMPRA_RENGLON_DEVUELTO' : 'COMPRA_RENGLON_APARTADO', id, contexto);
    }
    return { error: error?.message ?? null };
}

/** Buscar un producto para corregir a mano lo que el matcher no acertó. */
export async function buscarProductos(texto, limite = 12) {
    const q = String(texto ?? '').trim();
    if (q.length < 3) return { filas: [], error: null };
    const { data, error, aproximado } = await buscarPorRegla(q, {
        select: 'id, nombre, codigo_barras', limite, armar: null,
    });
    if (error) return { filas: [], error };
    return { filas: data ?? [], error: null, aproximado };
}

/** El último costo por unidad de cada producto: `{ id: costo }`. Vacío sin permiso de costos. */
export async function fetchCostosPorUnidad(ids) {
    const { data, error } = await supabase.rpc('get_precios_con_costo', { p_product_ids: ids, p_solo_activos: true });
    const filas = /** @type {any[]} */ (data ?? []).filter(p => Number(p.factor) === 1 && Number(p.costo) > 0);
    return { costos: Object.fromEntries(filas.map(p => [p.product_id, Number(p.costo)])), error };
}

/**
 * Armar la compra como la recibiría el otro sistema y revisarla, SIN mandarla.
 *
 * `renglones` lleva sólo las decisiones —`{ [índice]: { product_id, factor,
 * lote, vence } }`—: cantidades, costos y totales la función los vuelve a leer
 * del documento. Devuelve `{ sobre, revision }`; `revision.problemas` vacío
 * significa que se podría mandar.
 */
export async function simularCarga({ documentId, manualId = null, uso, renglones, diasCredito, particionFirma = '', sinNotaDescuento = false, notaProducto = null, bonificacionFaltante = null }) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', {
        body: { document_id: documentId, manual_id: manualId, uso, renglones, dias_credito: diasCredito, particion_firma: particionFirma, sin_nota_descuento: sinNotaDescuento === true, nota_producto: notaProducto ?? null, bonificacion_faltante: bonificacionFaltante ?? null },
    });
    if (error) {
        let msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
        return { resultado: null, error: msg ?? 'No se pudo armar la compra.' };
    }
    if (data?.error) return { resultado: null, error: data.error };
    anotar('COMPRA_SIMULADA', documentId ?? `papel-${manualId}`, { uso, carga: data?.carga_id, listo: data?.revision?.listo });
    return { resultado: data, error: null };
}

/**
 * Manda la compra a Bodega: la MISMA que se revisó (`cargaId`). La función
 * vuelve a armarla y se niega si algo cambió. Respuesta:
 * `enviada: true` (con `verificada` y `erp_compra_id`), `false` (no entró, se
 * puede corregir y volver a mandar) o `null` (no se sabe: NO mandar de nuevo).
 */
export async function enviarCarga({ documentId, manualId = null, cargaId, uso, renglones, diasCredito, particionFirma = '', sinNotaDescuento = false, notaProducto = null, bonificacionFaltante = null }) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', {
        body: { document_id: documentId, manual_id: manualId, carga_id: cargaId, enviar: true, uso, renglones, dias_credito: diasCredito, particion_firma: particionFirma, sin_nota_descuento: sinNotaDescuento === true, nota_producto: notaProducto ?? null, bonificacion_faltante: bonificacionFaltante ?? null },
    });
    if (error) {
        let msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
        return { resultado: { enviada: null }, error: msg ?? 'No se supo si entró.' };
    }
    anotar('COMPRA_ENVIADA_A_BODEGA', documentId ?? `papel-${manualId}`, {
        carga: cargaId, enviada: data?.enviada, verificada: data?.verificada, compra: data?.erp_compra_id, error: data?.error,
    });
    return { resultado: data, error: data?.error ?? null };
}

/**
 * Producto nuevo copiando a uno parecido — SIMULACRO: arma el alta como la
 * mandaría el sistema y la revisa (que no exista ya, que el precio cubra el
 * costo, que el modelo sirva). No crea nada.
 */
async function invocarProducto(body) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion: 'producto_nuevo', ...body } });
    if (error) {
        let msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
        return { resultado: null, error: msg ?? 'No se pudo revisar el producto.' };
    }
    if (data?.error) return { resultado: null, error: data.error };
    return { resultado: data, error: null };
}

/**
 * Revisa el alta de un producto nuevo sin crearlo. Devuelve lo sugerido
 * (proveedor de la factura, datos del parecido, precio con su margen) y, con
 * `catalogos`, las listas del formulario del sistema.
 */
export async function simularProductoNuevo(datos) {
    return invocarProducto({ ...datos, document_id: datos.documentId, manual_id: datos.manualId, modelo_id: datos.modeloId });
}

/** Lo da de alta de verdad, con lo MISMO que se revisó. */
export async function crearProductoNuevo(datos) {
    const r = await invocarProducto({ ...datos, document_id: datos.documentId, manual_id: datos.manualId, modelo_id: datos.modeloId, crear: true });
    anotar('PRODUCTO_NUEVO_CREADO', r.resultado?.producto?.id ?? datos.modeloId, {
        nombre: datos.nombre, ok: !r.error, verificado: r.resultado?.verificado ?? null, error: r.error,
    });
    return r;
}

/** Lo que vino por error, con las notas de crédito que le pueden corresponder. */
export async function fetchErroneos() {
    const { data, error } = await supabase.rpc('get_compra_erroneos');
    return { filas: Array.isArray(data) ? data : [], error: error?.message ?? null };
}

/** Adjunta (o quita, con `null`) la nota de crédito de un renglón erróneo. */
export async function adjuntarNotaDeCredito(id, notaId) {
    const { error } = await supabase.rpc('compra_erroneo_adjuntar_nota', { p_id: Number(id), p_nota: notaId ? Number(notaId) : null });
    if (!error) anotar(notaId ? 'COMPRA_ERRONEO_NOTA_ADJUNTA' : 'COMPRA_ERRONEO_NOTA_QUITADA', id, { nota: notaId });
    return { error: error?.message ?? null };
}

/**
 * Adjunta una nota de crédito en PAPEL: `{ numero, serie, fecha, subtotal, iva, total }`.
 * Si esa nota (proveedor + número) ya se escribió para otro producto, se reutiliza.
 */
export async function adjuntarNotaEnPapel(id, nota) {
    const { data, error } = await supabase.rpc('compra_erroneo_adjuntar_nota_papel', { p_id: Number(id), p_nota: nota });
    anotar('COMPRA_ERRONEO_NOTA_PAPEL', id, { numero: nota?.numero, total: nota?.total, nota: data ?? null, error: error?.message ?? null });
    return { error: error?.message ?? null };
}

/**
 * Le da salida a un producto erróneo: registra su nota de crédito en el libro
 * de compras y lo descarga de Bodega de vencidos.
 */
export async function darSalidaErroneo(id) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion: 'erroneo_salida', id } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('COMPRA_ERRONEO_SALIDA', id, { ok: !msg, comprobado: data?.comprobado ?? null, error: msg });
    return { resultado: msg ? null : data, error: msg };
}

/* ── Notas de crédito automáticas (2026-12-10) ──────────────────────────────
 * Al entrar una nota de crédito, el portal liga sola lo que cuadra exacto y le
 * da salida; lo demás queda aquí para que una persona diga de cuál producto
 * sale, confirme la salida desde vencidos o lo marque faltante. */

/** Las notas ya procesadas, con lo resuelto y lo pendiente. */
export async function fetchNotasAutomaticas() {
    const { data, error } = await supabase.rpc('get_compra_notas_auto');
    return { notas: Array.isArray(data) ? data : [], error: error?.message ?? null };
}

/** Notas que todavía no pasaron por el proceso y tienen con qué cruzarse. */
/**
 * Lo que Bodega le entregó al proveedor y todavía espera su nota de crédito
 * («Entregar al proveedor» en ajustes de inventario, 2026-12-11).
 */
export async function fetchEntregasPendientes() {
    const { data, error } = await supabase.rpc('get_compra_entregas_pendientes');
    return { entregas: Array.isArray(data) ? data : [], error: error?.message ?? null };
}

export async function fetchNotasSinProcesar() {
    const { data, error } = await supabase.rpc('get_compra_notas_sin_procesar');
    return { notas: Array.isArray(data) ? data : [], error: error?.message ?? null };
}

async function invocarNota(accion, id, extra = {}) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion, id: Number(id), ...extra } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    return { resultado: msg ? null : data, error: msg };
}

/** Lo que haría con la nota, sin escribir nada. */
export const simularNotaDeCredito = (id) => invocarNota('nota_simular', id);

/** Procesa la nota: liga lo exacto, aplica lo que se eligió en la revisión, da salida y avisa. */
export async function procesarNotaDeCredito(id, decisiones = null) {
    const r = await invocarNota('nota_procesar', id, decisiones ? { decisiones } : {});
    anotar('COMPRA_NOTA_PROCESAR', id, { ok: !r.error, error: r.error, pendiente: r.resultado?.pendiente ?? null, decisiones });
    return r;
}

/**
 * Resuelve un producto pendiente de una nota: `accion` es 'erroneo' (con el id
 * del producto erróneo), 'vencidos' (sale de vencidos aunque no estaba marcado
 * como erróneo) o 'faltante' (no hay nada que sacar). Devuelve el id del
 * producto erróneo ligado, al que después se le da salida como siempre.
 */
export async function resolverProductoDeNota(documentId, item, accion, erroneoId = null) {
    const { data, error } = await supabase.rpc('compra_nota_resolver', {
        p_doc: Number(documentId), p_item: Number(item), p_accion: accion, p_erroneo: erroneoId ? Number(erroneoId) : null,
    });
    return { erroneoId: data ?? null, error: error ? (error.message === 'FORBIDDEN' ? 'No tienes permiso para resolver la nota.' : error.message) : null };
}

/**
 * «No era error»: el renglón marcado como error del proveedor era el producto
 * correcto. Sus unidades vuelven de Bodega de vencidos al estante y sale de la
 * lista de erróneos. La compra no se toca.
 */
export async function deshacerErroneo(id) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion: 'erroneo_deshacer', id } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('COMPRA_ERRONEO_DESHECHO', id, { ok: !msg, traslado: data?.traslado ?? null, error: msg });
    return { resultado: msg ? null : data, error: msg };
}

/**
 * Lo que Bodega repartió a las salas al cargar una compra (`compra_reparto`):
 * lo que está en camino y lo recibido en los últimos 30 días. El RLS recorta
 * a la sala propia.
 */
export async function fetchRepartosDeCompra() {
    const { data, error } = await supabase.rpc('get_compra_repartos');
    return { filas: Array.isArray(data) ? data : [], error: error?.message ?? null };
}

/**
 * La sala recibe un envío de Bodega. `vences` = `{ renglon: 'YYYY-MM' }` para
 * los productos cuya factura no traía vencimiento.
 */
export async function recibirRepartoDeCompra(id, vences) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion: 'reparto_recibir', id, vences } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('COMPRA_REPARTO_RECIBIDO', id, { ok: !msg, comprobado: data?.comprobado ?? null, error: msg });
    return { resultado: msg ? null : data, error: msg };
}

/** Una acción de la carga que sólo LEE el sistema para comprobar algo. */
async function comprobar(accion, id, auditoria) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion, id } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar(auditoria, id, { ok: !msg, estado: data?.estado ?? null, error: msg });
    return { resultado: msg ? null : data, error: msg };
}

/** Un envío a la sala que quedó sin saber si entró: se le pregunta al sistema. */
export const comprobarRepartoDeCompra = (id) => comprobar('reparto_comprobar', id, 'COMPRA_REPARTO_COMPROBADO');
/**
 * Vuelve a mandar a la sala un envío que no salió de Bodega. Es una escritura
 * en el sistema: la función sólo lo acepta si el envío seguro no salió.
 */
export async function reintentarRepartoDeCompra(id, antes) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion: 'reparto_reintentar', id } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('COMPRA_REPARTO_REINTENTADO', id, {
        ok: !msg && data?.ok === true, estado: data?.estado ?? null, motivo_anterior: antes ?? null, nota: data?.nota ?? null, error: msg,
    });
    return { resultado: msg ? null : data, error: msg };
}

/** Un erróneo cuya salida se cortó: ¿bajó vencidos? */
export const comprobarSalidaErroneo = (id) => comprobar('erroneo_comprobar', id, 'COMPRA_ERRONEO_COMPROBADO');
/** Un erróneo que se recibió a mano en vencidos: ¿ya entró su traslado? */
export const erroneoYaEnVencidos = (id) => comprobar('erroneo_ya_en_vencidos', id, 'COMPRA_ERRONEO_EN_VENCIDOS');

/* ── Pedir fechas de vencimiento a una sala (2026-10-30) ─────────────────────
 * Facturas que no traen vencimiento (Sarita): la mercadería está en la sala,
 * así que Bodega le pide las fechas y la sala contesta desde Traslados. */

/** Los pedidos vivos y los de los últimos 30 días (el RLS recorta a la sala). */
export async function fetchPedidosDeVence() {
    const { data, error } = await supabase.rpc('get_compra_pedidos_vence');
    return { pedidos: Array.isArray(data) ? data : [], error: error?.message ?? null };
}

/** `renglones` = `[{ renglon, descripcion, cantidad }]`. */
export async function pedirVencesASala(documentId, branchId, renglones) {
    const { data, error } = await supabase.rpc('compra_pedir_vence', {
        p_document_id: documentId, p_branch_id: Number(branchId), p_renglones: renglones,
    });
    anotar('COMPRA_VENCE_PEDIDO', documentId, { sala: Number(branchId), renglones: renglones.length, error: error?.message ?? null });
    return { id: data ?? null, error: error?.message ?? null };
}

export async function cancelarPedidoDeVence(id) {
    const { error } = await supabase.rpc('compra_cancelar_pedido_vence', { p_id: id });
    anotar('COMPRA_VENCE_PEDIDO_CANCELADO', id, { error: error?.message ?? null });
    return { error: error?.message ?? null };
}

/** `respuestas` = `{ renglon: 'YYYY-MM' }`. */
export async function responderPedidoDeVence(id, respuestas) {
    const { error } = await supabase.rpc('compra_responder_vence', { p_id: id, p_respuestas: respuestas });
    anotar('COMPRA_VENCE_RESPONDIDO', id, { renglones: Object.keys(respuestas ?? {}).length, error: error?.message ?? null });
    return { error: error?.message ?? null };
}

/* ── Facturas en papel (2026-10-30) ───────────────────────────────────────────
 * Proveedores que no mandan DTE (La Constancia): se escriben a mano y siguen el
 * mismo camino de la carga. Se guardan por la Edge Function, que pregunta al
 * sistema si el número ya está registrado para ese proveedor. */

async function invocarPapel(body, fallo) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body });
    if (error) {
        let msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
        return { data: null, error: mensajeAmigable(msg, fallo) };
    }
    // El motivo lo pintan las dos pantallas tal cual (portal y app): si viene
    // en inglés o como código, pasa por el traductor.
    return { data, error: data?.error ? mensajeAmigable(data.error, fallo) : null };
}

/**
 * Trae del Ministerio de Hacienda una compra que llegó sólo en PDF, por su
 * código de generación (`traer-compra-de-hacienda`). Si viene el PDF, se guarda
 * junto al documento. Devuelve `{ estado, ... }`: `traida`, `ya_estaba`,
 * `no_esta`, `anulado` u `otro_receptor`; o `{ error }`.
 */
export async function traerCompraDeHacienda({ codigo, pdfBase64 = null, archivo = null }) {
    const { data, error } = await supabase.functions.invoke('traer-compra-de-hacienda', {
        body: { codigo, pdf: pdfBase64 },
    });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('COMPRA_TRAIDA_DE_HACIENDA', data?.document_id ?? null, {
        codigo, archivo, estado: data?.estado ?? null, estado_mh: data?.estado_mh ?? null, error: msg,
    });
    if (msg) return { error: msg };
    return data ?? { error: 'Sin respuesta.' };
}

export async function fetchProveedoresParaPapel() {
    const { data, error } = await invocarPapel({ accion: 'manual_proveedores' }, 'No se pudo leer la lista de proveedores.');
    return { proveedores: data?.proveedores ?? [], error };
}

/** Las que están escritas y todavía no se cargaron. */
export async function fetchFacturasEnPapel() {
    const { data, error } = await supabase.from('compra_documento_manual')
        .select('id, proveedor_nit, proveedor_nombre, tipo_doc, numero, serie, fecha_emision, total, renglones, created_at')
        .eq('estado', 'borrador').order('created_at', { ascending: false }).limit(100);
    return { facturas: data ?? [], error: error?.message ?? null };
}

export async function guardarFacturaEnPapel(manual) {
    const { data, error } = await invocarPapel({ accion: 'manual_guardar', manual }, 'No se pudo guardar la factura.');
    anotar(manual?.id ? 'COMPRA_PAPEL_CORREGIDA' : 'COMPRA_PAPEL_ESCRITA', data?.manual_id ?? manual?.id ?? null, {
        proveedor: manual?.proveedor_nit, numero: manual?.numero, total: manual?.total, error,
    });
    return { manualId: data?.manual_id ?? null, error };
}

export async function descartarFacturaEnPapel(id) {
    const { error } = await invocarPapel({ accion: 'manual_descartar', id }, 'No se pudo descartar.');
    anotar('COMPRA_PAPEL_DESCARTADA', id, { error });
    return { error };
}

/**
 * El registro de compras: una fila por renglón de cada compra que el portal
 * cargó y el sistema confirmó. Lo escribe la base al confirmarse la carga y no
 * se edita. Cada fila trae `en_sistema` — `cuadra` / `difiere` / `sin_copia` —
 * contra la copia de la compra que llega del sistema.
 */
export async function fetchRegistroDeCompras(desde, hasta) {
    const { data, error } = await supabase.rpc('get_compra_registro_json', { p_desde: desde, p_hasta: hasta });
    if (error) return { filas: [], error: error.message };
    return { filas: Array.isArray(data) ? data : [], error: null };
}

/**
 * El interruptor de Cargar compra: `{ pausada, motivo, desde, por, por_nombre,
 * puede_cambiar }`. Mientras está pausado el servidor rechaza toda escritura
 * al sistema (registrar la compra, crear producto, envíos a salas, recibirlos,
 * dar salida a erróneos); las lecturas siguen.
 */
export async function fetchPausaDeCompras() {
    const { data, error } = await supabase.rpc('compra_pausa_estado');
    return { estado: data ?? null, error: error?.message ?? null };
}

export async function cambiarPausaDeCompras(pausar, motivo = null) {
    const { data, error } = await supabase.rpc('compra_pausar', { p_pausar: !!pausar, p_motivo: motivo });
    if (!error) anotar(pausar ? 'COMPRA_ESCRITURAS_PAUSADAS' : 'COMPRA_ESCRITURAS_REANUDADAS', 'compra_pausa', { motivo });
    return { estado: data ?? null, error: error ? (error.message === 'FORBIDDEN' ? 'Sólo Gerencia General y Administración pueden cambiarlo.' : error.message) : null };
}

/** Lo que el proveedor quedó debiendo («Llegaron menos»): abiertos y cerrados de 60 días. */
export async function fetchPorLlegar() {
    const { data, error } = await supabase.rpc('get_compra_por_llegar_json');
    if (error) return { filas: [], error: error.message };
    return { filas: Array.isArray(data) ? data : [], error: null };
}

/** `estado`: 'llego' · 'reclamar' · 'por_llegar' (deshacer). La nota de crédito va por `adjuntarNotaAFaltante`. */
export async function marcarPorLlegar(id, estado, nota = null) {
    const { error } = await supabase.rpc('compra_por_llegar_marcar', { p_id: id, p_estado: estado, p_nota: nota });
    if (!error) anotar('COMPRA_POR_LLEGAR_' + estado.toUpperCase(), String(id), { nota });
    return { error: error ? (error.message === 'FORBIDDEN' ? 'No tienes permiso.' : error.message) : null };
}

/**
 * Llegó lo que estaba por llegar, todo o una parte. `recibidos`: [{unidades, vence}].
 * Cambia el vencimiento en Bodega; `aviso` dice si no se pudo.
 */
export async function recibirPorLlegar(id, recibidos) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion: 'por_llegar_recibir', id, recibidos } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('COMPRA_POR_LLEGAR_RECIBIDO', String(id), { recibidos, quedan: data?.quedan ?? null, error: msg });
    return { error: msg ?? data?.aviso ?? null };
}

/* ── Faltante con nota de crédito (2026-11-04) ───────────────────────────────
 * La nota se adjunta como en los erróneos; «Dar salida» la registra en el libro
 * de compras y descarga lo que faltó del estante de Bodega. */

/** Adjunta (o quita, con `null`) la nota de crédito electrónica de un faltante. */
export async function adjuntarNotaAFaltante(id, notaId) {
    const { error } = await supabase.rpc('compra_por_llegar_adjuntar_nota', { p_id: Number(id), p_nota: notaId ? Number(notaId) : null });
    if (!error) anotar(notaId ? 'COMPRA_FALTANTE_NOTA_ADJUNTA' : 'COMPRA_FALTANTE_NOTA_QUITADA', String(id), { nota: notaId });
    return { error: error ? (error.message === 'FORBIDDEN' ? 'No tienes permiso.' : error.message) : null };
}

/** La nota de un faltante vino en papel: `{ numero, serie, fecha, subtotal, iva, total }`. */
export async function adjuntarNotaEnPapelAFaltante(id, nota) {
    const { data, error } = await supabase.rpc('compra_por_llegar_adjuntar_nota_papel', { p_id: Number(id), p_nota: nota });
    anotar('COMPRA_FALTANTE_NOTA_PAPEL', String(id), { numero: nota?.numero, total: nota?.total, nota: data ?? null, error: error?.message ?? null });
    return { error: error ? (error.message === 'FORBIDDEN' ? 'No tienes permiso.' : error.message) : null };
}

/** Registra la nota en el libro y descarga lo que faltó de Bodega. */
export async function darSalidaFaltante(id) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', { body: { accion: 'faltante_salida', id } });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('COMPRA_FALTANTE_SALIDA', String(id), { ok: !msg, comprobado: data?.comprobado ?? null, error: msg });
    return { resultado: msg ? null : data, error: msg };
}

/** Un faltante cuya salida se cortó: ¿bajó Bodega? */
export const comprobarSalidaFaltante = (id) => comprobar('faltante_comprobar', id, 'COMPRA_FALTANTE_COMPROBADO');

/* ── Del estante de Bodega a su área de vencidos (2026-11-06) ────────────────
 * Bodega lo hace directo, sin aprobación. Por daño hace falta foto. La función
 * manda un traslado, lo recibe en vencidos y lo comprueba; la fila queda en
 * `bodega_a_vencidos` con quién, cuándo, el motivo y las fotos. */

/** Los motivos, en el orden en que se ofrecen. El valor es el de la tabla. */
export const MOTIVOS_A_VENCIDOS = [
    { value: 'proximo_a_vencer', label: 'Próximo a vencer' },
    { value: 'vencido',          label: 'Ya vencido' },
    { value: 'danado',           label: 'Dañado', foto: true },
    { value: 'devolucion',       label: 'Para devolver al proveedor' },
    { value: 'retiro',           label: 'Retiro del mercado' },
    { value: 'lote_no_coincide', label: 'El lote no coincide' },
    { value: 'otro',             label: 'Otro', detalle: true },
];

/** Los motivos para que algo vuelva de vencidos al estante y se venda. */
export const MOTIVOS_AL_ESTANTE = [
    { value: 'error',       label: 'Se mandó por error' },
    { value: 'buen_estado', label: 'Revisado: está en buen estado' },
    { value: 'otro',        label: 'Otro', detalle: true },
];

/**
 * Pasa los renglones a vencidos o, con `sentido: 'al_estante'`, de vencidos al
 * estante. `renglones` = `[{ erp_product_id, descripcion, presentacion, factor, cantidad, lote, vence }]`.
 */
export async function pasarAVencidosEnBodega({ renglones, motivo, detalle, fotos, sentido = 'a_vencidos' }) {
    const { data, error } = await supabase.functions.invoke('cargar-compra-erp', {
        body: { accion: 'estante_a_vencidos', renglones, motivo, detalle, fotos, sentido },
    });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar(sentido === 'al_estante' ? 'BODEGA_VENCIDOS_AL_ESTANTE' : 'BODEGA_A_VENCIDOS', data?.traslado ?? null, {
        ok: !msg, motivo, renglones: renglones.length, fotos: fotos?.length ?? 0, error: msg,
    });
    return { resultado: msg ? null : data, error: msg };
}


/* ── Regalías por proveedor (2026-11-25) ───────────────────────────────────
 * Vijosa manda las unidades de regalo (26+4, 100+20…) en una nota de crédito
 * aparte. Con el nivel anotado por producto, la carga reparte esa nota en el
 * costo de cada uno. `compra`/`regalo` en null quita el nivel. */
export async function guardarRegalia({ nit, codigo, compra, regalo, descripcion = null }) {
    const { error } = await supabase.rpc('compra_guardar_regalia', {
        p_nit: nit, p_codigo: codigo, p_compra: compra, p_regalo: regalo, p_descripcion: descripcion,
    });
    if (error) return { ok: false, error: error.message };
    anotar('COMPRA_REGALIA_GUARDADA', codigo, { proveedor: nit, compra, regalo });
    return { ok: true, error: null };
}

/** Los proveedores para la pestaña «Regalías»: con productos emparejados o regalías. */
export async function fetchProveedoresParaRegalias() {
    const { data, error } = await supabase.rpc('compra_proveedores_para_regalias');
    if (error) return { proveedores: [], error: error.message };
    return { proveedores: data ?? [], error: null };
}

/** Los productos de un proveedor con su regalía, y el historial de cambios. */
export async function fetchRegaliasDeProveedor(nit) {
    const { data, error } = /** @type {{ data: { productos?: object[], historial?: object[] } | null, error: any }} */ (
        await supabase.rpc('compra_regalias_de_proveedor', { p_nit: nit }));
    if (error) return { productos: [], historial: [], error: error.message };
    return { productos: data?.productos ?? [], historial: data?.historial ?? [], error: null };
}

/**
 * Lotes con existencia de unos productos, por producto (2026-12-08). Para el
 * aviso de viñetas que conviven al cargar. Nunca lanza: sin datos, sin aviso.
 */
export async function fetchLotesEnExistencia(productIds) {
    const ids = [...new Set((productIds ?? []).map(Number).filter(n => n > 0))];
    if (!ids.length) return { porProducto: {}, error: null };
    const { data, error } = /** @type {{ data: { product_id: number }[] | null, error: any }} */ (
        await supabase.rpc('lotes_en_existencia_json', { p_product_ids: ids }));
    if (error) return { porProducto: {}, error: error.message };
    const porProducto = {};
    for (const l of data ?? []) (porProducto[l.product_id] ??= []).push(l);
    return { porProducto, error: null };
}
