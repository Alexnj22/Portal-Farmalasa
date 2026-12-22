// Bloque 6.A — capa de datos, entidad "facturacion" (DTE/Hacienda:
// facturas NULA, pendientes de MH, saltos de correlativo, campos nulos,
// pagos no-efectivo). Extraído de FacturacionView.jsx: 23 llamadas
// supabase.from() (más 2 a supabase.storage.from('payment-proofs'),
// fuera de alcance — es acceso a bucket, no a tabla).
import { supabase } from '../supabaseClient';
import { fetchAllRows } from '../utils/supabaseUtils';
import { anotar, conBitacora } from './audit';
import { NO_ES_COF_NOCHE } from '../utils/cofNoche';
import { registrarEgreso } from './egreso';
import { descargarArchivo } from '@plataforma/descargas';
// Las listas de «ya resuelto» (anulaciones, pagos confirmados, observaciones)
// crecen para siempre y se usan para RESTAR de las colas: cortadas en 1000,
// lo resuelto después de la fila 1000 volvería a aparecer como pendiente, sin
// error. Se piden enteras (`completo`: una lista a medias es peor que ninguna)
// y se devuelven con la forma de siempre, `{ data, error }`, que es la que
// esperan el portal y la app.
const enteras = (consulta) => fetchAllRows(consulta, { completo: true })
    .then((data) => (data == null ? { data: null, error: new Error('No se pudo leer la lista completa.') } : { data, error: null }));


/**
 * Termina el trámite pendiente ante Hacienda: invalida las anuladas que no se
 * invalidaron, y manda las emitidas que se quedaron sin sello.
 *
 * El navegador no habla con el ERP ni con el MH — las credenciales viven en un
 * secreto y la cadena son cinco pasos encadenados. Todo eso pasa en la Edge
 * Function `regularizar-dte`, que es la misma que corre el barrido de las
 * 22:30; acá solo se elige el alcance.
 *
 *   alcance 'una'      + invoiceId → una factura puntual
 *   alcance 'sucursal' + branchId  → todo lo pendiente de esa sucursal
 *   alcance 'todas'                → todo
 *
 * Nunca lanza: devuelve `{ ok, resueltas, fallidas, detalle }` o
 * `{ ok:false, error }` para que la vista decida qué mostrar.
 *
 * @param {{ alcance?: 'una'|'sucursal'|'todas', invoiceId?: any, branchId?: any, bolsa?: string|null }} [op]
 * @param {object} [contexto]
 */
export async function regularizarDte({ alcance, invoiceId = null, branchId = null, bolsa = null } = {}, contexto = {}) {
    try {
        const { data, error } = await supabase.functions.invoke('regularizar-dte', {
            body: { alcance, invoice_id: invoiceId, branch_id: branchId, bolsa },
        });
        if (!error) {
            const res = data ?? { ok: false, error: 'El servidor no devolvió respuesta.' };
            // La corrida por lote la anota la propia edge function; la de UNA
            // factura, que es un botón de una persona, se anota acá.
            if (res.ok && alcance === 'una') {
                anotar('REGULARIZAR_UNA_MH', invoiceId, {
                    resueltas: res.resueltas, fichas_corregidas: res.fichas_corregidas, ...contexto,
                });
            }
            return res;
        }
        // El motivo real viaja en el cuerpo: sin leerlo, todo fallo se ve como
        // un "non-2xx status code" indistinguible.
        let detalle = '';
        try { detalle = (await error.context?.json())?.error ?? ''; } catch { /* sin cuerpo legible */ }
        return { ok: false, error: detalle || error.message };
    } catch (e) {
        return { ok: false, error: e?.message || String(e) };
    }
}

// ── El documento electrónico para el cliente que lo pide (2026-10-19) ───────
// Lo arma la edge function `dte-para-cliente`: si la venta no tiene sello la
// manda a Hacienda en ese momento —también el COF de después de las 6:00 p. m.,
// que por regla no se envía, porque el documento es del cliente— y devuelve el
// PDF y el JSON. `accion: 'descargar'` baja un ZIP; `'correo'` lo envía.
//
// Nunca lanza: devuelve `{ ok, se_envio }` o `{ ok:false, error }`.
let zipPromise = null;
function getZipLib() {
    if (!zipPromise) {
        zipPromise = import('client-zip')
            .catch(err => { zipPromise = null; throw err; });  // reintentar, no quedar roto
    }
    return zipPromise;
}

/** ¿Se puede mandar el documento a este correo? La misma regla en la web y en la app. */
export const correoDelClienteValido = (correo) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(correo ?? '').trim());

/**
 * El correo guardado en la ficha del cliente de esa venta, para proponerlo en
 * el campo (2026-10-28). Lo lee `dte-para-cliente`: la ficha sólo la ve quien
 * tiene Clientes, y la sala no. `null` si no hay uno válido. Nunca lanza: si
 * no se puede leer, el campo queda vacío y se escribe a mano, como antes.
 */
export async function correoDeLaFichaDeLaVenta(invoiceId) {
    try {
        const { data, error } = await supabase.functions.invoke('dte-para-cliente', {
            body: { accion: 'correo_de_ficha', invoice_id: invoiceId },
        });
        if (error || !data?.ok) {
            console.warn('correoDeLaFichaDeLaVenta:', error?.message || data?.error);
            return null;
        }
        return correoDelClienteValido(data.correo) ? data.correo : null;
    } catch (e) {
        console.warn('correoDeLaFichaDeLaVenta:', e?.message || e);
        return null;
    }
}

/**
 * La mitad que no depende del dispositivo: pide el documento a
 * `dte-para-cliente` y devuelve `{ ok, se_envio, archivos }` (cada archivo
 * `{ nombre, tipo, base64 }`) o `{ ok:false, error }`. Nunca lanza. Quien la
 * llama decide cómo se entrega el archivo —el navegador lo descarga, el
 * teléfono lo pasa a la hoja de compartir— y anota con `anotarEntregaDeDte`.
 */
export async function pedirDteParaCliente({ accion, invoiceId, correo = null }) {
    try {
        const { data, error } = await supabase.functions.invoke('dte-para-cliente', {
            body: { accion, invoice_id: invoiceId, correo },
        });
        if (error) {
            let cuerpo = null;
            try { cuerpo = await error.context?.json(); } catch { /* sin cuerpo legible */ }
            // `MES_CERRADO`: venta sin sello de un mes ya declarado. No se manda;
            // la pantalla ofrece solventarla (`solventarVenta`).
            return { ok: false, error: cuerpo?.error || error.message, codigo: cuerpo?.codigo ?? null };
        }
        if (!data?.ok) return { ok: false, error: data?.error || 'El servidor no devolvió respuesta.', codigo: data?.codigo ?? null };
        return { ok: true, se_envio: !!data.se_envio, archivos: data.archivos || [] };
    } catch (e) {
        return { ok: false, error: e?.message || String(e) };
    }
}

/**
 * Solventar una venta de un mes ya declarado (2026-11-25): se repone con una
 * venta de hoy y el documento sale de la nueva. `accion`: 'revisar' (qué va a
 * pasar, sin escribir) o 'solventar' (un tramo; devuelve `sigue: true` mientras
 * falte). Ver `solventar-venta`. Nunca lanza: `{ ok:false, error }`.
 */
export async function solventarVenta({ accion, invoiceId }) {
    try {
        const { data, error } = await supabase.functions.invoke('solventar-venta', {
            body: { accion, invoice_id: invoiceId },
        });
        if (error) {
            let cuerpo = null;
            try { cuerpo = await error.context?.json(); } catch { /* sin cuerpo legible */ }
            return { ok: false, error: cuerpo?.error || error.message };
        }
        if (!data?.ok) return { ok: false, error: data?.error || 'El servidor no devolvió respuesta.' };
        return data;
    } catch (e) {
        return { ok: false, error: e?.message || String(e) };
    }
}

const ESPERA_SOLVENTAR_MS = 15_000;
const VUELTAS_SOLVENTAR = 12;

/**
 * Lleva la solventación hasta el final: llama tramo a tramo hasta que la
 * factura nueva está en el portal. `alAvanzar(estado)` para mostrar por dónde
 * va. Devuelve `{ ok, nueva_invoice_id }` o `{ ok:false, error }`.
 * @param {string|number} invoiceId
 * @param {(estado: any) => void} [alAvanzar]
 */
export async function solventarHastaElFinal(invoiceId, alAvanzar = () => {}) {
    for (let i = 0; i < VUELTAS_SOLVENTAR; i++) {
        const r = await solventarVenta({ accion: 'solventar', invoiceId });
        if (!r.ok) return r;
        alAvanzar(r.estado);
        if (r.listo && r.nueva_invoice_id) return { ok: true, nueva_invoice_id: r.nueva_invoice_id, total: r.total, pago: r.pago };
        await new Promise(res => setTimeout(res, ESPERA_SOLVENTAR_MS));
    }
    return { ok: false, error: 'La venta nueva está hecha, pero todavía no aparece en el portal. Intenta en unos minutos.' };
}

/** Por dónde va una solventación, dicho para quien la mira. */
export const PASO_DE_SOLVENTACION = {
    nueva: 'Cargando los productos…',
    cargada: 'Haciendo la venta nueva…',
    en_caja: 'Cobrando la venta nueva…',
    guardada: 'Cerrando la venta nueva…',
    finalizada: 'Haciendo el vale…',
    vale: 'Enviando al MH…',
    con_sello: 'Esperando la factura nueva…',
    lista: 'Listo.',
};

/** La bitácora de una entrega al cliente (correo o descarga). */
export function anotarEntregaDeDte(accion, invoiceId, seEnvio) {
    anotar(accion === 'correo' ? 'DTE_CLIENTE_CORREO' : 'DTE_CLIENTE_DESCARGA', invoiceId, { se_envio: !!seEnvio });
}

/** El texto que se le muestra a quien lo pidió, el mismo en la web y en la app. */
export function avisoDeEntregaDeDte({ accion, correo, seEnvio, programado = false }) {
    // De noche el documento espera la hora hábil del MH (2026-12-10): el correo
    // queda anotado y sale a las 7:00 a. m.
    if (programado) return `Listo. Le llega a ${String(correo ?? '').trim()} mañana después de las 7:00 a. m.`;
    const envio = seEnvio ? ' Se envió al MH en este momento.' : '';
    return accion === 'correo' ? `Enviado a ${String(correo ?? '').trim()}.${envio}` : `Documento descargado.${envio}`;
}

export async function entregarDteAlCliente({ accion, invoiceId, correo = null }) {
    const r = await pedirDteParaCliente({ accion, invoiceId, correo });
    if (!r.ok) return r;
    try {
        if (accion === 'descargar') {
            const { downloadZip } = await getZipLib();
            const entradas = r.archivos.map(a => ({
                name: a.nombre,
                input: new Blob([Uint8Array.from(atob(a.base64), c => c.charCodeAt(0))], { type: a.tipo }),
            }));
            const blob = await downloadZip(entradas).blob();
            const base = (r.archivos[0]?.nombre || 'documento').replace(/\.[^.]+$/, '');
            descargarArchivo(blob, `${base}.zip`);
            registrarEgreso('dte_venta', { formato: 'zip', filas: entradas.length, detalle: { invoice_id: invoiceId, para: 'cliente' } });
        }
        anotarEntregaDeDte(accion, invoiceId, r.se_envio);
        return { ok: true, se_envio: r.se_envio, programado: Boolean(r.programado) };
    } catch (e) {
        return { ok: false, error: e?.message || String(e) };
    }
}

// ── Facturas NULA / con estado nulo ──────────────────────────────────────────
// sales_invoices está en la lista de CLAUDE.md de tablas que requieren
// paginación — el backlog de NULA/nulo puede superar 1000 filas.

// Los clientes a los que su COF de la noche SÍ se les manda a Hacienda
// (Mapfre y la Diócesis, 2026-10-19). Devuelve un Set de `customer_id`, o
// `null` si la lectura falla — y `cofNoSeEnviaMh` con `null` contesta «se
// envía», así que una falla deja la pantalla como antes de la regla.
export async function fetchClientesQueSiempreSeEnvian() {
    const { data, error } = await supabase.from('dte_clientes_siempre_se_envian').select('customer_id');
    if (error) { console.error('fetchClientesQueSiempreSeEnvian:', error.message); return null; }
    return new Set((data || []).map(c => Number(c.customer_id)));
}

export function fetchNulaInvoices(filterBranch) {
    return fetchAllRows(() => {
        let q = supabase
            .from('sales_invoices')
            .select('id, branch_id, tipo_documento, correlativo, erp_invoice_id, cliente, fecha, hora, total, estado, codigo_generacion, recibido_mh')
            // Un COF de la noche anulado sin sello no está pendiente de nada:
            // Hacienda nunca lo tuvo y no hay qué invalidar (2026-10-19). Si la
            // caja lo transmitió igual —tiene sello— sí se invalida, y sigue acá.
            .or(`and(or(estado.eq.NULA,estado.is.null,estado.eq.undefined),or(${NO_ES_COF_NOCHE},recibido_mh.like.${'_'.repeat(40)}))`)
            .order('tipo_documento', { ascending: false })
            .order('fecha', { ascending: true })
            .order('hora', { ascending: true });
        if (filterBranch) q = q.eq('branch_id', Number(filterBranch));
        return q;
    });
}

// ── El sello de recepción de Hacienda son exactamente 40 caracteres ─────────
//
// `IS NOT NULL` **no** significa "tiene sello". Ese fue el bug: 24 facturas
// llegaron con `recibido_mh = 'undefined'` (la cadena, no el valor — el `??` del
// sync no la filtra) y como no eran NULL cayeron del lado "confirmada por
// Hacienda". No es que el módulo no las detectara: las reportaba como buenas.
// Lo destapó la diferencia contra el libro IVA del ERP (2026-07-31).
//
// PostgREST no expone `length()`, pero `like` con 40 `_` es equivalente: `_`
// matchea exactamente un carácter. Verificado contra prod — `like repeat('_',40)`
// y `length(...) = 40` devuelven la misma cuenta.
const SELLO_MH_LARGO = 40;
const SELLO_MH_LIKE = '_'.repeat(SELLO_MH_LARGO);

/**
 * ¿Esta venta tiene sello VÁLIDO de Hacienda?
 *
 * El mismo criterio que el filtro de arriba, para el lado del navegador — una
 * sola definición, que es justo lo que faltó cuando el bug del sello vivía en
 * tres sitios a la vez y los tres tenían que fallar juntos para que una factura
 * figurara un año como confirmada.
 */
export const tieneSelloMh = (recibidoMh) => String(recibidoMh ?? '').length === SELLO_MH_LARGO;

// ── Pendientes de confirmación Hacienda (SIN sello, esperando) ──────────────
//
// `recibido_mh IS NULL` a secas, y no "sin sello válido": un sello presente
// pero corrupto (`'undefined'`, largo != 40) NO es una espera. Esa factura no
// va a cambiar sola por más que pase el plazo — hay que corregirla en el ERP—,
// así que su lugar es Observaciones (`SELLO_INVALIDO`) y no esta cola.
//
// Medido el 2026-07-31 antes del cambio: de 185 pendientes, 23 eran sellos
// corruptos que además ya figuraban en Observaciones. La misma factura pedía
// solventarse dos veces, en dos tablas de resoluciones distintas.
//
// La frontera entre las dos pestañas es la CAUSA: NO TIENE SELLO VÁLIDO → acá;
// el dato está mal escrito PERO el sello está → Observaciones.
//
// Dicho más al fondo —y así es como se aplicó el 2026-08-09—: la frontera es
// **¿se resuelve solo o hay que tocarlo?**. Por eso una factura sin sello que
// Hacienda ya rechazó, que el circuito corrigió, reenvió, y que volvió a
// rebotar, aparece en las DOS: acá porque le falta el sello y el plazo corre,
// y en Observaciones (`RECHAZADA_POR_HACIENDA`) porque no va a entrar sola y
// alguien tiene que mirarla. Un rechazo que todavía no agotó el reintento
// automático se queda sólo acá: está en curso.
//
// Decía «falta el sello» y filtraba `IS NULL`, que no es lo mismo: una factura
// con `recibido_mh = 'undefined'` no aparecía en ninguna de las dos colas que
// se atienden solas. El barrido usaba el mismo `IS NULL`, así que la daba por
// enviada y no la reintentaba nunca — medido, una del 16-may-2025 llevaba un
// año figurando como confirmada por Hacienda sin estarlo.
//
// Regla del usuario, textual: lo único que NO se manda a Hacienda es lo que ya
// tiene sello y su observación es de otra cosa. Así que acá cae todo lo que no
// tenga un sello de 40 caracteres, y las dos colas —ésta y el barrido nocturno—
// usan la misma definición. Que no coincidan es cómo se pierde una factura.
//
// ── Por qué es un RPC y no un select (2026-08-16) ───────────────────────────
// La cola pasó a pintarse como tarjetas y una tarjeta dice de QUÉ CLIENTE es el
// documento: contribuyente o consumidor cambia lo que se puede hacer con él.
//
// Esa categoría vive en `customers`, y embeberla en el select del navegador
// —`customers(categoria)`— fallaría en silencio: la policy de esa tabla exige
// `clientes.can_view` **o** `cotizaciones.can_view`, y quien trabaja Facturación
// puede no tener ninguna de las dos. PostgREST no da error en ese caso, devuelve
// el embed en `null`: «sin categoría» se vería idéntico a «no tengo permiso».
//
// `get_pending_mh_invoices` es DEFINER con su propia compuerta
// (`facturacion.can_view`): o contesta con el dato, o lanza. De paso devuelve
// `json` (Patrón C de CLAUDE.md), así que el tope de 1000 filas de PostgREST
// deja de aplicar y desaparece el bucle de `.range()`.
export async function fetchPendingMhInvoices(filterBranch) {
    const { data, error } = await supabase.rpc('get_pending_mh_invoices', {
        p_branch_id: filterBranch ? Number(filterBranch) : null,
    });
    // Lanza a propósito: una cola vacía por falta de permiso se vería igual que
    // una cola vacía porque no hay pendientes, y ésa es justo la confusión que
    // dejó una factura un año figurando como confirmada.
    if (error) throw new Error(error.message);
    return data ?? [];
}

// `recibido_mh` es **text**: guarda el sello de recepción de Hacienda (40
// caracteres), no un booleano. Este filtro pasó por dos versiones malas antes de
// la buena, y las dos fallaban en silencio:
//
//   1. `.eq('recibido_mh', true)`     → `text = 'true'`: cero filas SIEMPRE
//                                       (en julio: 0 de 21,666).
//   2. `.not('recibido_mh','is',null)` → demasiadas: 'undefined' y '' entraban
//                                       como confirmadas.
//
// La buena exige la forma del dato, no su ausencia de NULL. Ver CLAUDE.md,
// "el tipo de la columna manda, no el nombre".
// ── El historial se PAGINA de verdad, y el número sale del servidor ─────────
//
// Esta consulta no tenía tope, así que PostgREST le ponía el suyo: 1000. El
// encabezado decía «1000 solventados este mes» y ese número no significaba nada
// — medido el 2026-08-16, las confirmadas del mes eran **10,770**. El cap exacto
// es la peor forma de truncar porque parece un dato (CLAUDE.md: `.limit(1000)`
// está prohibido).
//
// Traerlas todas tampoco: son las ventas del mes de seis sucursales, y el
// historial es una lista que se lee, no un conjunto que se procesa. Así que el
// tope es explícito y CHICO, y el conteo real viaja aparte —
// `countConfirmedMhInvoices`— para que la pantalla diga cuántas hay y cuántas
// muestra. Un tope que no se anuncia se lee como «ya está todo».
export const TOPE_HISTORIAL_MH = 200;

export function fetchConfirmedMhInvoices(filterBranch, fini, ffin, limite = TOPE_HISTORIAL_MH) {
    let q = supabase
        .from('sales_invoices')
        .select('id, branch_id, tipo_documento, correlativo, erp_invoice_id, cliente, fecha, total')
        .like('recibido_mh', SELLO_MH_LIKE)
        .gte('fecha', fini).lte('fecha', ffin)
        .order('fecha', { ascending: false })
        .limit(limite);
    if (filterBranch) q = q.eq('branch_id', Number(filterBranch));
    return q;
}

/** Cuántas confirmó Hacienda de verdad en el período. `head` no trae filas. */
export function countConfirmedMhInvoices(filterBranch, fini, ffin) {
    let q = supabase
        .from('sales_invoices')
        .select('id', { count: 'exact', head: true })
        .like('recibido_mh', SELLO_MH_LIKE)
        .gte('fecha', fini).lte('fecha', ffin);
    if (filterBranch) q = q.eq('branch_id', Number(filterBranch));
    return q;
}

// ── Observaciones: cualquier anomalía, no solo el sello ─────────────────────
//
// Contraparte del RPC `get_invoice_observations` (migración 20260731172746).
// La gracia es que el catálogo de anomalías vive en UN solo lugar y del lado del
// servidor: agregar una clase nueva no requiere tocar el frontend, y los
// catch-alls (ESTADO_DESCONOCIDO, TIPO_DOC_DESCONOCIDO) hacen que un valor que
// el sync todavía no escribe aparezca solo el día que aparezca.
//
// Devuelve `observaciones` como array — una factura puede tener varias — y
// `motivos_mh`, que es lo que contestó Hacienda palabra por palabra cuando la
// observación es `RECHAZADA_POR_HACIENDA`. El código dice que hay un problema;
// el texto dice cuál, y sin él la fila no se puede corregir.
export function fetchInvoiceObservations(desde, hasta, filterBranch) {
    return supabase.rpc('get_invoice_observations', {
        p_desde: desde,
        p_hasta: hasta,
        p_branch_id: filterBranch ? Number(filterBranch) : null,
    });
}

// Tabla propia y no `sales_invoice_resolutions`: ver el comentario de la
// migración 20260731193337. Resumen — esa tabla es la cola del MH, y una
// factura observada suele estar además pendiente de sello; compartirla haría
// que "ya revisé la suma" la sacara de la cola con fecha límite de Hacienda.
export function fetchObservationResolutions(columns) {
    return enteras(() => supabase.from('sales_observation_resolutions')
        .select(columns).order('resolved_at', { ascending: false }).order('id'));
}

// Las funciones que resuelven algo fiscal ANOTAN su propia entrada en la
// bitácora (D3, 2026-09-28): cualquier cliente que las llame la deja, sin que la
// pantalla tenga que acordarse. `contexto` son los datos legibles de la entrada
// (el correlativo, el comentario); la acción la fija la función.
export function insertObservationResolution(payload, contexto = {}) {
    return conBitacora(supabase.from('sales_observation_resolutions').insert(payload),
        'SOLVENTAR_OBSERVACION', payload.invoice_id, { comment: payload.comment ?? null, ...contexto });
}

// Acá vivía `updateInvoiceReceivedMh`, que hacía `update({ recibido_mh: true })`
// al solventar un pendiente de MH: escribía la cadena 'true' ENCIMA del sello
// fiscal. Nunca corrompió nada porque `sales_invoices` no tiene policy de UPDATE
// y el RLS lo frenaba, pero era una bomba de tiempo.
//
// No se reemplaza por nada: el sello lo pone Hacienda vía sync, no el portal.
// Una resolución manual se registra en `sales_invoice_resolutions` y la factura
// queda con `recibido_mh` NULL — que es justo lo que el camino de lectura de
// FacturacionView ya esperaba ("manually resolved ... recibido_mh still null").

// ── Genérico: lookup de facturas por lote de IDs (columnas varían por caller) ─

export function fetchInvoicesByIds(ids, columns) {
    return supabase.from('sales_invoices').select(columns).in('id', ids);
}

// ── Resoluciones de anulación (sales_invoice_resolutions) ──────────────────

export function fetchInvoiceResolutionIds() {
    return enteras(() => supabase.from('sales_invoice_resolutions').select('invoice_id').order('id'));
}

// ── Solventado internamente: lo que NO se tramita ante Hacienda ─────────────
//
// Un crédito fiscal emitido a un cliente que no es contribuyente lo rechaza
// Hacienda SIEMPRE —lo que está mal es el tipo de documento, no un dato de la
// ficha— y nunca llega a tener sello. Sin sello no hay documento tributario que
// invalidar: se anula sólo en el sistema y la venta se vuelve a facturar como
// Consumidor Final. Esa decisión queda escrita en `dte_excluidas_del_barrido`.
//
// Se lee para PINTAR el estado, no para deducirlo: el rótulo sale de la tabla
// que la registra y no de leerle el prefijo al comentario de la resolución. Un
// texto que empieza con «Solventado internamente» es un rótulo, no la clave —
// el día que alguien lo escriba distinto, el badge desaparece sin fallar nada.
//
// Sin `.limit()`: son las decisiones explícitas de años (2 hoy, 8 al nacer la
// tabla). Si alguna vez llegara a rozar las mil filas, el problema sería otro.
export function fetchExcluidasDelBarrido() {
    return supabase.from('dte_excluidas_del_barrido')
        .select('invoice_id, motivo, excluida_por, created_at');
}

// ── WidgetAnnulmentRequest.jsx (2 de sus 7 sitios; los otros 4 son inserts
// idénticos que reutilizan insertApprovalRequestSilent de data/requests.js,
// y 1 es búsqueda de clientes en data/customers.js) ─────────────────────────

export function fetchInvoiceItemsForInvoice(invoiceId) {
    return supabase.from('sales_invoice_items')
        .select('descripcion, presentacion, cantidad, precio_unitario, total_linea')
        .eq('invoice_id', invoiceId)
        .order('total_linea', { ascending: false });
}

// ── Facturas de la sucursal para el widget de solicitudes ───────────────────
//
// Acá vivía `fetchBranchInvoicesForMonth`, que cerraba con `.limit(500)` y
// filtraba en el navegador. Las sucursales facturan 3,700-5,300 documentos al
// mes (medido el 2026-08-05), así que el widget veía el 12% del mes y el resto
// era invisible: buscar una factura del día 2 devolvía "Sin resultados" aunque
// existiera, y el encabezado anunciaba "500 facturas" como si fuera el total.
//
// No alcanzaba con cambiar el 500 por `fetchAllRows`: un mes de una sucursal
// son 317 kB y cinco viajes SECUENCIALES (el bucle de `fetchAllRows` espera
// cada página), y esto es un widget del tablero. El patrón correcto ya estaba
// en este mismo widget para clientes —`searchCustomersByTokens` sobre 23K
// fichas— y es el que se aplica: el servidor filtra, el navegador solo pinta.
//
// Tres funciones porque son tres preguntas distintas: qué mostrar por defecto,
// cuántas hay en total, y qué coincide con lo que se escribió.

// `estado` viaja para que el widget no ofrezca modificar una factura anulada:
// una NULA ya no es un documento vivo. La regla la impone la BD (trigger
// `validar_solicitud_facturacion`), esto es para que se vea antes de intentarlo.
const INVOICE_COLS =
    'id, erp_invoice_id, correlativo, fecha, total, tipo_documento, cliente, tipo_pago, branch_id, cod_vendedor, estado';

// Tamaño de la lista por defecto y tope de resultados de búsqueda. NO es un cap
// disimulado como el `.limit(500)` anterior: el conteo real del ámbito viaja
// aparte (`countBranchInvoices`) y la vista dice "últimas N de M", así que el
// número en pantalla nunca miente sobre lo que hay detrás.
export const WIDGET_INVOICE_PAGE = 150;

// El ámbito es el mes, salvo que haya filtro de día — que también se resuelve
// en el servidor. Antes el filtro de fecha se aplicaba en el navegador SOBRE la
// lista ya truncada, o sea que elegir un día viejo del mes no mostraba nada.
function aplicarAmbito(q, { from, to, fecha }) {
    return fecha ? q.eq('fecha', fecha) : q.gte('fecha', from).lte('fecha', to);
}

function enSucursal(branchId) {
    return supabase.from('sales_invoices')
        .select(INVOICE_COLS)
        .eq('branch_id', Number(branchId));
}

function masRecientesPrimero(q, limit) {
    return q.order('fecha', { ascending: false })
        .order('correlativo', { ascending: false })
        .limit(limit);
}

/** Las últimas `limit` facturas del ámbito. Lo que se ve al abrir el widget. */
export function fetchBranchInvoicesRecent(branchId, ambito, limit = WIDGET_INVOICE_PAGE) {
    return masRecientesPrimero(aplicarAmbito(enSucursal(branchId), ambito), limit);
}

/** Cuántas facturas hay realmente en el ámbito. `head: true` no trae filas. */
export function countBranchInvoices(branchId, ambito) {
    return aplicarAmbito(
        supabase.from('sales_invoices')
            .select('id', { count: 'exact', head: true })
            .eq('branch_id', Number(branchId)),
        ambito,
    );
}

/**
 * Búsqueda server-side sobre TODO el ámbito, con la regla del portal
 * (`buscar_facturas_sala_ids`: cliente, correlativo, total y código de
 * vendedor, sin tildes de los dos lados). docs/planes-cerrados/PLAN-BUSQUEDA-UNIFICADA-2026-09-25.md.
 *
 * Antes era un `.or()` de `ilike` por palabra con el texto sin tildes contra la
 * columna con tildes: «jose» no encontraba «JOSÉ».
 *
 * `codigos` existe porque `sales_invoices` guarda el CÓDIGO del vendedor, no su
 * nombre, y `employees.code` no se lee desde la base con la sesión del usuario.
 * El nombre se resuelve contra los empleados que el store ya tiene cargados y
 * al servidor viajan códigos. Devuelve `{ data, error, aproximado }`.
 */
export async function searchBranchInvoices(branchId, ambito, texto, codigos = [], limit = WIDGET_INVOICE_PAGE) {
    const desde = ambito.fecha ?? ambito.from;
    const hasta = ambito.fecha ?? ambito.to;
    const { data: r, error } = /** @type {{ data: { ids?: number[], aproximado?: boolean } | null, error: any }} */ (
        await supabase.rpc('buscar_facturas_sala_ids', {
        p_branch_id: Number(branchId), p_desde: desde, p_hasta: hasta,
        p_q: texto, p_codigos: codigos.length ? codigos : null, p_limite: limit,
    }));
    if (error) return { data: null, error, aproximado: false };
    const ids = r?.ids ?? [];
    if (!ids.length) return { data: [], error: null, aproximado: false };
    const res = await masRecientesPrimero(enSucursal(branchId).in('id', ids), limit);
    return { ...res, aproximado: !!r?.aproximado };
}

export function fetchInvoiceResolutionsHistorial(columns) {
    return enteras(() => supabase.from('sales_invoice_resolutions').select(columns).order('resolved_at', { ascending: false }).order('id'));
}

/**
 * `accion` dice QUÉ se solventó —la misma tabla guarda anulaciones y pendientes
 * de Hacienda—: 'SOLVENTAR_ANULACION' o 'SOLVENTAR_PENDIENTE_MH'.
 */
export function insertInvoiceResolution(payload, selectCols, { accion = 'SOLVENTAR_ANULACION', ...contexto } = {}) {
    const q = supabase.from('sales_invoice_resolutions').insert(payload);
    return conBitacora(selectCols ? q.select(selectCols) : q,
        accion, payload.invoice_id, { comment: payload.comment ?? null, ...contexto });
}

// ── Campos nulos (sales_invoice_nulls) ──────────────────────────────────────

// Paginado: la vista tiene más de 1000 filas (4,272 el 2026-11-19) y sin
// paginar PostgREST cortaba en silencio — tres de cada cuatro facturas con
// campos nulos salían sin la marca en Pendiente MH. Devuelve `{ data, error }`
// como antes para no cambiar a quien llama.
export async function fetchInvoiceNullIds() {
    const data = await fetchAllRows(() => supabase.from('sales_invoice_nulls').select('id').order('id'));
    return data ? { data, error: null } : { data: null, error: new Error('No se pudieron leer los campos nulos.') };
}

export function fetchSalesInvoiceNulls(filterBranch) {
    let q = supabase.from('sales_invoice_nulls').select('*');
    if (filterBranch) q = q.eq('branch_id', Number(filterBranch));
    return q;
}

export function insertNullResolution(payload, contexto = {}) {
    return conBitacora(supabase.from('sales_null_resolutions').insert(payload),
        'SOLVENTAR_CAMPO_NULO', payload.null_id, { comment: payload.comment ?? null, ...contexto });
}

export function fetchNullResolutionIds() {
    return supabase.from('sales_null_resolutions').select('null_id');
}

// ── Saltos de correlativo (sales_invoice_gaps) ──────────────────────────────

export function fetchSalesInvoiceGaps(filterBranch) {
    let q = supabase.from('sales_invoice_gaps').select('*');
    if (filterBranch) q = q.eq('branch_id', Number(filterBranch));
    return q;
}

export function fetchGapResolutions() {
    return supabase.from('sales_gap_resolutions').select('*').order('resolved_at', { ascending: false });
}

export function insertGapResolution(payload, contexto = {}) {
    return conBitacora(supabase.from('sales_gap_resolutions').insert(payload).select('*'),
        'SOLVENTAR_SALTO_CORRELATIVO', payload.branch_id, {
            tipo_documento: payload.tipo_documento, gap_from: payload.gap_from, gap_to: payload.gap_to,
            comment: payload.comment ?? null, ...contexto,
        });
}

// ── Pagos no-efectivo (sales_payment_confirmations) ─────────────────────────
// fetchAllRows nuevo acá: la query original no paginaba pese a filtrar
// sales_invoices (tabla flagged en CLAUDE.md) — un mes con mucho volumen
// de tarjeta/transferencia podía truncarse en silencio sobre 1000 filas.

// `id` desempata el orden: `(tipo_pago, fecha)` se repite cientos de veces y
// septiembre pasó de 1000 (dos páginas), así que el corte podía repetir una
// factura y saltarse otra. Y `completo`: una página que falla devuelve `null`
// —quien llama avisa— en vez de una cola a medias que parece entera.
export function fetchNonCashInvoices(filterBranch, fini, ffin, nonCashTypes) {
    return fetchAllRows(() => {
        let q = supabase
            .from('sales_invoices')
            .select('id, branch_id, tipo_documento, correlativo, erp_invoice_id, cliente, fecha, hora, total, tipo_pago')
            .in('tipo_pago', nonCashTypes)
            .gte('fecha', fini).lte('fecha', ffin)
            .order('tipo_pago', { ascending: true })
            .order('fecha', { ascending: false })
            .order('id', { ascending: true });
        if (filterBranch) q = q.eq('branch_id', Number(filterBranch));
        return q;
    }, { completo: true });
}

export function fetchPaymentConfirmationIds() {
    return enteras(() => supabase.from('sales_payment_confirmations').select('invoice_id').order('id'));
}

export function fetchPaymentConfirmationsHistorial() {
    return enteras(() => supabase.from('sales_payment_confirmations')
        .select('id, invoice_id, confirmed_by, confirmed_by_photo, confirmed_at, notes, proof_url, tipo_pago, branch_id')
        .order('confirmed_at', { ascending: false }).order('id'));
}

export function insertPaymentConfirmation(payload, contexto = {}) {
    return conBitacora(supabase.from('sales_payment_confirmations').insert(payload).select('*'),
        'CONFIRMAR_PAGO_NO_EFECTIVO', payload.invoice_id, {
            tipo_pago: payload.tipo_pago, branch_id: payload.branch_id, has_proof: !!payload.proof_url, ...contexto,
        });
}
