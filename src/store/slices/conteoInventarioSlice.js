import { supabase } from '../../supabaseClient';
import {
    fetchConteosInventario as fetchConteosInventarioData, fetchConteoDetalle as fetchConteoDetalleData,
    fetchReglaDeLoteDelProducto,
} from '../../data/conteoInventario';
import { esLoteGenerico, planDeLotesReales, reglaDeLoteYVence, textoDeDiferencias, textoDeMontos } from '../../utils/conteoDeInventario';
import { guardarConSumaPendiente } from '../../utils/conteoEnVivo';
import { signPhotosDeep } from '../../utils/storageFiles';
import { formatMoney } from '../../utils/formatNumber';
import { ordenarSucursales } from '../../constants/erp';

// Las RPCs del módulo levantan códigos, no frases. Sin esta traducción el
// usuario veía el identificador crudo de Postgres en el toast.
const CANTIDAD_IMPOSIBLE = 'Esa cantidad es demasiado grande. Revisa que no sea un código escaneado. Si de verdad hay más de 999, avisa a quien dirige el conteo.';
const ERRORES = {
    // Los que EMPIEZAN por un código más corto van ANTES que él: el traductor
    // busca por substring, así que con `SIN_PERMISO` primero un
    // `SIN_PERMISO_RECUENTO` salía como el genérico "no tenés permiso" y se
    // perdía el motivo (que el recuento lo firma un supervisor).
    SIN_PERMISO_RECUENTO: 'El recuento lo hace un supervisor: hace falta permiso de aprobación en este módulo.',
    SIN_PERMISO: 'No tienes permiso para esta acción.',
    // Dos códigos y no uno: el motivo del rechazo es distinto y es lo único
    // que le dice a quien lo intenta si vale la pena pedir el permiso.
    ELIMINAR_REQUIERE_PERMISO_FINALIZADO: 'Este conteo ya está finalizado: es evidencia firmada. Borrarlo necesita el permiso de eliminar conteos.',
    ELIMINAR_REQUIERE_PERMISO_INICIADO: 'Este conteo ya tiene productos contados. Para borrarlo necesitas el permiso de eliminar conteos.',
    FUERA_DE_ALCANCE: 'Ese conteo pertenece a otra sucursal.',
    ALCANCE_INVALIDO: 'El alcance del conteo no es válido.',
    SUCURSAL_SIN_MAPEO_ERP: 'Esta sucursal no tiene inventario asociado: no se le puede tomar un conteo.',
    CONTEO_ABIERTO_EN_SUCURSAL: 'Ya hay un conteo abierto en esta sucursal. Finalízalo antes de empezar otro.',
    MUESTRA_CICLICA_VACIA: 'No hay productos con existencia para sortear la muestra de esta sucursal.',
    MODO_INVALIDO: 'El detalle del conteo no es válido.',
    FUENTE_SISTEMA_INVALIDA: 'El tipo de conteo no es válido.',
    CONTEO_CERRADO_NO_EDITABLE: 'El conteo ya está cerrado y no admite cambios.',
    // Los tres CONTEO_NO_ENCONTRADO_* van ANTES del genérico: el traductor
    // busca por substring, así que con el corto primero un "ya finalizado"
    // salía como "no se encontró el conteo" — el mensaje equivocado.
    CONTEO_NO_ENCONTRADO_O_YA_FINALIZADO: 'El conteo ya fue finalizado.',
    CONTEO_NO_ENCONTRADO_O_NO_FINALIZADO: 'El conteo no está finalizado todavía.',
    CONTEO_NO_ENCONTRADO: 'No se encontró el conteo.',
    APROBADOR_ES_QUIEN_FINALIZO: 'No puedes aprobar un conteo que finalizaste tú mismo: debe firmarlo otra persona.',
    CANTIDAD_IMPOSIBLE,
    // Un código de 12 o 13 dígitos ni siquiera cabe en el número: la base lo dice con otro error.
    'out of range for type integer': CANTIDAD_IMPOSIBLE,
    ITEM_NO_ENCONTRADO: 'No se encontró el producto.',
    ESTADO_INVALIDO: 'Estado de producto inválido.',
    PRESENTACION_Y_LOTE_REQUERIDOS: 'Elige presentación y lote antes de agregar.',
    PRESENTACION_REQUERIDA: 'Elige la presentación antes de agregar.',
    PRODUCTO_NO_ENCONTRADO: 'Ese producto no existe o está inactivo.',
    LINEA_YA_EXISTE: 'Ese producto ya está en el conteo con esa presentación y lote.',
    CONTEO_SIN_AREA_DE_VENCIDOS: 'Este conteo no tiene área de vencidos.',
    // Un conteo sencillo no tiene lote, así que el motivo del rechazo es otro y
    // el código también — ninguno de los dos es prefijo del otro, que es lo que
    // el traductor por substring necesita para no confundirlos.
    PRODUCTO_YA_EN_CONTEO: 'Ese producto ya está en el conteo con esa presentación.',
    CONTEO_SIMPLE_SIN_LOTE: 'Este conteo no lleva lotes: no hay etiqueta que corregir.',
    CONTEO_NO_APROBADO: 'El ajuste solo se registra después de que el conteo esté aprobado.',
    AJUSTE_YA_APLICADO: 'Este ajuste ya figura como aplicado.',
    CONTEO_NO_ESTA_EN_REVISION: 'El recuento solo se hace entre finalizar y aprobar el conteo.',
    PRODUCTO_SIN_CONTAR: 'Cuenta al menos un lote antes de cerrar el producto.',
    PRODUCTO_SIN_RECONTAR: 'Recuenta al menos un lote antes de cerrar el producto.',
    LOTE_ENTRO_DESPUES_SIN_RECONTAR: 'Hay lotes que entraron al sistema después del conteo. Recuéntalos antes de aprobar (están en «Revisar antes de aprobar»).',
    RECUENTO_MISMO_CONTADOR: 'No puedes recontar un producto que contaste tú. El recuento lo hace otra persona.',
    CANTIDAD_INVALIDA: 'La cantidad del recuento debe ser un número entero de 0 o más.',
    CAJA_REQUIERE_LOTE_EN_VIVO: 'Un conteo que ajusta el inventario se hace por lote y en vivo.',
    // Conteo que ajusta el inventario + lote y vencimiento según el producto
    // (2026-11-06). Ninguno es prefijo de otro.
    CONTEO_POR_APLICAR_EN_SUCURSAL: 'En esta sucursal hay otro conteo que ajusta el inventario sin aprobar o todavía aplicándose. Espera a que termine: los dos medirían contra la misma existencia y la diferencia entraría dos veces.',
    AJUSTE_NO_CORRIGE_LOTE_DEL_SISTEMA: 'En un conteo que ajusta el inventario, el lote del sistema no se corrige: toca «Agregar», anota el lote real con su vencimiento y cuenta 0 en el lote del sistema.',
    AJUSTE_CON_PRODUCTOS_POR_RESOLVER: 'Hay productos que no se podrían ajustar así como están. Resuélvelos antes de finalizar.',
    LOTE_GENERICO_NO_VALE: 'Este producto lleva lote: escribe el número impreso en la caja, no «sin lote».',
    LOTE_REQUERIDO: 'Este producto lleva lote: elige o escribe el lote.',
    VENCE_REQUERIDO: 'Este producto necesita la fecha de vencimiento.',
    VENCE_FUERA_DE_RANGO: 'Esa fecha de vencimiento no parece correcta. Revísala.',
    // Conteo por zonas (2026-12-22).
    YA_LO_CONTO_OTRA_PERSONA: 'Otra persona contó este producto mientras lo tenías abierto. Vuelve a abrirlo y revisa lo contado.',
    CONTADO_POR_ZONAS: 'Este producto se contó por zonas. Corrígelo en la zona o con un recuento.',
    ZONAS_SIN_TERMINAR: 'Hay zonas sin terminar. Termínalas antes de cerrar el conteo.',
    FALTAN_LECTURAS: 'Todavía se están leyendo las ventas de los minutos del conteo. Intenta de nuevo en unos minutos.',
    RECUENTO_A_MEDIAS: 'Recontaste un lote y faltan otros del mismo producto. Recuéntalos o cierra el producto.',
    CONTEO_NO_VA_A_LA_CAJA: 'Este conteo no corrige la caja o todavía no está aprobado.',
    NO_COINCIDE: 'El primer producto sigue distinto en la caja.',
    SIN_LECTURA: 'No se pudo leer el producto en la caja. Intenta en un minuto.',
    PRIMERO_CON_PROBLEMA: 'El primer producto tuvo un problema. Revísalo en la lista.',
    NO_TOCA: 'La carga ya siguió o todavía no termina el primer producto.',
    SUCURSAL_CON_PRODUCTO_EN_CAJA: 'Esta sucursal ya tiene producto en la caja. Avisa a Soporte.',
    NO_SE_PUDO_LEER_LA_CAJA: 'No se pudo leer la existencia en la caja. No se cargó nada. Intenta otra vez.',
    SUCURSAL_SIN_PREPARAR: 'No se encontró la ubicación de la sucursal en la caja. Avisa a Soporte.',
    FALTA_EL_PRIMER_PRODUCTO: 'Primero carga un solo producto, revísalo en la caja y confírmalo.',
    YA_HAY_UN_PRIMER_PRODUCTO: 'Ya se autorizó el primer producto. Revísalo en la caja y confírmalo.',
    CAMBIO_EL_PRIMER_PRODUCTO: 'El primer producto cambió. Revísalo y autoriza de nuevo.',
    NO_HAY_QUE_CONFIRMAR: 'Ese producto ya se confirmó o todavía no termina de cargarse.',
    NADA_POR_APLICAR: 'No queda nada por aplicar en la caja.',
    TOTAL_CAMBIO: 'Los totales cambiaron. Revísalos y confirma de nuevo.',
    DEMASIADOS_CON_LA_SUCURSAL_ABIERTA: 'Son demasiados productos para aplicarlos con la sucursal abierta. Se aplican al cerrar.',
    HAY_UN_CONTEO_MAS_NUEVO: 'Otro conteo más nuevo ya midió alguno de estos productos. Ciérralo sin aplicar y sigue con el resto.',
    REVISA_ANTES_DE_REINTENTAR: 'Puede haberse aplicado una parte. Revisa los movimientos del producto y confírmalo antes de reintentar.',
    YA_SE_REVIRTIO: 'Este producto ya se revirtió. No se puede reintentar.',
    SE_ESTA_APLICANDO: 'Todavía se está aplicando en la caja. Intenta cuando termine.',
    MOTIVO_MUY_CORTO: 'Escribe el motivo, con 5 letras o más.',
    NADA_POR_REVERTIR: 'No hay nada que se pueda revertir.',
    POR_RECONTAR: 'Hay productos que se movieron mientras se contaban. Recuéntalos antes de aprobar.',
    FALTA_MOTIVO: 'Hay diferencias sin motivo. Elige el motivo de cada una antes de aprobar.',
    APROBADOR_CONTO: 'Contaste en este conteo: lo aprueba otra persona.',
    NO_SE_PUEDE_REINTENTAR: 'Ese producto ya no tiene nada pendiente que reintentar.',
};

/** Lo que un inventario inicial hace leyendo antes la caja en vivo. */
async function leyendoLaCaja(body) {
    const { data, error } = await supabase.functions.invoke('autorizar-conteo-inicial', { body });
    if (!error) return data;
    // El motivo viaja en el cuerpo.
    const cuerpo = await error.context?.json?.().catch(() => null);
    throw traducirError(cuerpo?.error ? new Error(cuerpo.error) : error);
}

function traducirError(err) {
    if (!err) return err;
    for (const [code, msg] of Object.entries(ERRORES)) {
        if (err.message?.includes(code)) {
            // El código viaja con el error: la pantalla decide qué mostrar por
            // él (la lista de productos por resolver), no por el texto.
            const e = /** @type {Error & { codigo?: string, detalle?: any }} */ (new Error(msg));
            e.codigo = code;
            try { e.detalle = JSON.parse(err.details); } catch { /* sin detalle */ }
            return e;
        }
    }
    return err;
}

// Sumas a lo de otra persona cuya respuesta no llegó (`guardarConSumaPendiente`).
const sumasSinRespuesta = new Map();
const mandarConteoItem = async (itemId, { fisicoCantidad, nota, estadoItem, compara = false, sumarA = null }) => {
    const { data, error } = await supabase.rpc('guardar_conteo_item', {
        p_item_id: itemId,
        p_fisico_cantidad: fisicoCantidad,
        p_nota: nota ?? null,
        p_estado_item: estadoItem,
        ...(compara ? { p_compara: true } : {}), ...(sumarA ? { p_sumar_a: sumarA } : {}),
    });
    if (error) throw traducirError(error);
    return data;
};

export const createConteoInventarioSlice = (set, get) => ({
    conteosInventario: [],
    conteosInventarioLoading: false,
    // El fallo se guarda: tragado, la lista vacía se leía «Sin conteos» y
    // ofrecía crear uno cuando en realidad no se pudo leer.
    conteosInventarioError: null,

    fetchConteosInventario: async () => {
        set({ conteosInventarioLoading: true });
        try {
            const { data, error } = await fetchConteosInventarioData();
            if (error) throw error;
            set({ conteosInventario: data || [], conteosInventarioError: null });
            return data || [];
        } catch (err) {
            console.error('Error obteniendo conteos de inventario:', err);
            set({ conteosInventarioError: traducirError(err) });
            return [];
        } finally {
            set({ conteosInventarioLoading: false });
        }
    },

    // Tres ejes independientes, y por eso tres parámetros y no un tipo con siete
    // valores: `scopeType` es QUÉ se cuenta, `modo` con cuánto detalle
    // ('LOTE' lote por lote, 'SIMPLE' un renglón por producto y presentación), y
    // `fuenteSistema` contra qué se compara ('HOJA' contra el snapshot impreso,
    // 'VIVO' contra la existencia del momento). Cada default es explícito para
    // que un llamador que no los piense obtenga algo definido.
    // `aplicaEnCaja` (2026-11-05): al aprobarlo, las diferencias quedan por
    // autorizar para la caja, lote por lote (`autorizarConteoCaja`). Exige por lote y en vivo.
    crearConteoInventario: async ({ branchId, scopeType, scopeFilter, erpProductIds, modo = 'LOTE', fuenteSistema = 'HOJA', aplicaEnCaja = false }) => {
        const { data, error } = await supabase.rpc('crear_conteo_inventario', {
            p_branch_id: branchId,
            p_scope_type: scopeType,
            p_scope_filter: scopeFilter || null,
            p_erp_product_ids: erpProductIds || null,
            p_modo: modo,
            p_fuente_sistema: fuenteSistema,
            p_aplica_en_caja: aplicaEnCaja,
        });
        if (error) throw traducirError(error);

        await get().appendAuditLog('CONTEO_CREADO', data, {
            timeline_title: 'Conteo de inventario iniciado',
            dimension: 'OPERATIVE',
            branch_id: branchId,
            new_value: `Alcance: ${scopeType} · ${modo === 'SIMPLE' ? 'Sencillo (solo cantidades)' : 'Por lote y vencimiento'} · ${fuenteSistema === 'VIVO' ? 'En vivo' : 'Según la hoja'}${aplicaEnCaja ? ' · Ajusta el inventario al aprobar' : ''}`,
        });

        await get().fetchConteosInventario();
        return data;
    },

    // Borrar un conteo se lleva sus renglones y el historial de cada uno: no hay
    // de dónde recuperarlo. Lo que queda es esta entrada de bitácora, y por eso
    // guarda el recuento de lo que se fue — sin él, "se borró un conteo" no dice
    // si eran cuatro renglones o cuatro mil.
    eliminarConteoInventario: async (conteoId) => {
        const { data: crudo, error } = await supabase.rpc('eliminar_conteo_inventario', { p_conteo_id: conteoId });
        if (error) throw traducirError(error);
        const data = /** @type {{ branch_id?: number, total_items?: number, total_contados?: number, status?: string,
            total_diferencias?: number, uso_permiso_especial?: boolean } | null} */ (crudo);

        await get().appendAuditLog('CONTEO_ELIMINADO', conteoId, {
            timeline_title: 'Conteo de inventario eliminado',
            dimension: 'OPERATIVE',
            // Explícita: `inferSeverity` sube a CRITICAL por la palabra
            // "ELIMINAR", y esta acción se llama "ELIMINADO" — la R de más la
            // dejaba en INFO, o sea el borrado de una auditoría firmada
            // registrado con la misma importancia que abrir una pantalla.
            severity: 'CRITICAL',
            branch_id: data?.branch_id,
            old_value: [
                `${data?.total_items ?? 0} producto(s)`,
                `${data?.total_contados ?? 0} contado(s)`,
                `estado ${data?.status || '—'}`,
                `${data?.total_diferencias ?? 0} diferencia(s)`,
                // Borrar un conteo vacío y borrar uno firmado se ven iguales en
                // la bitácora si no se dice cuál de los dos permisos lo permitió.
                ...(data?.uso_permiso_especial ? ['con permiso de eliminar conteos'] : []),
            ].join(' · '),
        });

        await get().fetchConteosInventario();
        return data;
    },

    // Qué va a caer en la muestra del mes y cómo está la cobertura. Sin esto se
    // arma un conteo a ciegas sobre productos que uno no eligió a mano.
    previewMuestraCiclica: async (branchId, tamano) => {
        const { data, error } = await supabase.rpc('preview_muestra_ciclica', {
            p_branch_id: branchId, p_tamano: tamano,
        });
        if (error) throw traducirError(error);
        return data;
    },

    fetchConteoDetalle: async (conteoId) => {
        const { data, error } = await fetchConteoDetalleData(conteoId);
        if (error) throw error;
        return data;
    },

    // Paginación por PRODUCTO (no por fila) — así un producto con muchos
    // lotes nunca se parte entre dos páginas y el total agregado por
    // producto (sistema/físico/diferencia) siempre es exacto.
    //
    // Laboratorio y orden van al SERVIDOR por la misma razón que la paginación:
    // ordenar o filtrar las 25 filas que ya llegaron da un resultado que parece
    // correcto sobre un conteo de 2,500 renglones y no lo es. El servidor
    // además ignora el orden por sistema/diferencia en un conteo ciego — la
    // lista ordenada por el número tapado lo revela igual.
    //
    // `area` parte la lista en dos estantes: 'NORMAL' es la bodega, 'VENCIDOS'
    // el área donde el sistema aparta lo vencido. NULL las junta, que era el
    // comportamiento viejo — y era un error: un producto que está en las dos
    // (42 de 83 en el conteo abierto) salía en UNA fila con los totales de
    // ambas sumados.
    // (Lo de arriba describe la lista del conteo. La pedía `fetchConteoProductsPage`,
    // retirada el 2026-11-17 sin nadie que la llamara: hoy la trae `fetchConteoPagina`.)

    // La página, su total y sus lotes en UN viaje (`get_conteo_pagina`,
    // 2026-11-16): los mismos números que la página vieja (`get_conteo_products_page`) +
    // `fetchConteoItemsForProducts`, sin repetir el cálculo del total ni
    // esperar un segundo viaje por los lotes. `lotes` viene agrupado por
    // producto, con una lista (aunque vacía) por cada producto de la página.
    fetchConteoPagina: async (conteoId, {
        page = 1, pageSize = 20, search = '', filtro = 'TODOS',
        laboratorioId = null, orderBy = null, orderDir = 'asc', area = null,
        lotesConBusqueda = false,
    } = {}) => {
        const { data, error } = await supabase.rpc('get_conteo_pagina', {
            p_conteo_id: conteoId, p_search: search || null, p_filtro: filtro,
            p_limit: pageSize, p_offset: (page - 1) * pageSize,
            p_laboratorio_id: laboratorioId, p_order_by: orderBy, p_order_dir: orderDir,
            p_area: area,
            // La web filtra también los lotes por la búsqueda; la app no.
            p_lotes_con_busqueda: lotesConBusqueda,
        });
        if (error) throw traducirError(error);
        const pagina = /** @type {{ filas?: any[], lotes?: any[], total?: number, aproximado?: boolean } | null} */ (data);
        const rows = pagina?.filas || [];
        const lotes = Object.fromEntries(rows.map((r) => [r.erp_product_id, []]));
        // Las fotos de quién contó vienen crudas: se firman como en
        // `fetchConteoItemsForProducts`.
        for (const it of await signPhotosDeep(pagina?.lotes || [])) (lotes[it.erp_product_id] ||= []).push(it);
        return { rows, total: pagina?.total || 0, aproximado: !!pagina?.aproximado, lotes };
    },

    // Solo los laboratorios que están EN ESTE conteo. El catálogo completo son
    // 1,100+: ofrecerlos todos deja elegir uno que no está en el estante y
    // vaciar la tabla sin explicación.
    fetchConteoLaboratorios: async (conteoId) => {
        const { data, error } = await supabase.rpc('get_conteo_laboratorios', { p_conteo_id: conteoId });
        if (error) throw error;
        return data || [];
    },

    // Totales de TODO el conteo, en vivo. Los de `conteos_inventario` los
    // escribe recalcular_totales_conteo, que solo corre al finalizar: mientras
    // el conteo está abierto valen 0, que es justo cuando sirve saber cuánto
    // falta. Los agregados de la página son de la página (25 de
    // 1,457 productos), así que tampoco servían.
    fetchConteoResumen: async (conteoId) => {
        const { data, error } = await supabase.rpc('get_conteo_resumen', { p_conteo_id: conteoId });
        if (error) throw error;
        return data || null;
    },

    // Lo que llegó a la sala DESPUÉS de crear el conteo.
    //
    // El snapshot de `crear_conteo_inventario` se toma una vez, así que un
    // conteo abierto ayer no tiene renglón para un producto que entró hoy: no
    // se puede contar y no sale en ningún faltante ni sobrante. Con
    // `fuente_sistema = 'VIVO'` eso contradice lo que la pantalla promete —el
    // número del sistema de los renglones que YA están sí se relee al capturar.
    //
    // Nunca lanza: es una puesta al día de fondo, y un aviso de error sobre la
    // cara de alguien que está contando no le dice qué hacer. Si falla, el
    // conteo sigue exactamente como estaba y queda en consola.
    sincronizarConteoEnVivo: async (conteoId) => {
        const { data, error } = await supabase.rpc('sincronizar_conteo_en_vivo', { p_conteo_id: conteoId });
        if (error) {
            console.error('[conteo] no se pudo traer lo que llegó después:', error);
            return { agregados: 0, productos: [] };
        }
        return data || { agregados: 0, productos: [] };
    },

    // Líneas (lote/presentación) de UN producto dentro del conteo — se piden
    // solo al expandir su fila de grupo. Un producto real nunca tiene miles
    // de lotes, pero se acota igual por seguridad.
    fetchConteoProductItems: async (conteoId, erpProductId) => {
        const { data, error } = await supabase.rpc('get_conteo_items_search', {
            p_conteo_id: conteoId, p_search: null, p_filtro: 'TODOS', p_limit: 500, p_offset: 0, p_erp_product_id: erpProductId,
        });
        if (error) throw error;
        // La RPC devuelve `photo_url` cruda (formato-public) porque en BD nunca
        // se guarda una URL firmada — expira. La foto de quien contó se firma acá.
        return await signPhotosDeep(data || []);
    },

    // Las líneas de TODOS los productos de la página, en un solo viaje. Al no
    // contraer nada (contar exige teclear seguido, no abrir acordeones) hacía
    // falta esto: antes era una llamada por producto, disparada por un click.
    //
    // **Se pide por tandas de 25 productos, y eso NO es cosmético.**
    // `get_conteo_items_search` es `RETURNS TABLE`, o sea que PostgREST le
    // recorta la respuesta a 1000 filas sin error ni aviso — el `p_limit: 2000`
    // que tenía antes era un número inalcanzable. Mientras la página fue de 25
    // productos fijos nunca se llegó al techo; desde que el selector de filas
    // funciona se pueden pedir 100, y un producto puede traer hasta 28 líneas
    // (medido en `inventory`: máximo 28, p99.9 = 12). O sea 100 × 12 = 1,200
    // renglones para una página: se habrían perdido en silencio, que es el modo
    // de falla exacto de la regla del `.in()` sobre una columna que se repite.
    // Con tandas de 25, el peor caso real son 700 filas por llamada.
    fetchConteoItemsForProducts: async (conteoId, erpProductIds, { search = '', filtro = 'TODOS', area = null } = {}) => {
        if (!erpProductIds?.length) return [];
        const TANDA = 25;
        const tandas = [];
        for (let i = 0; i < erpProductIds.length; i += TANDA) {
            tandas.push(erpProductIds.slice(i, i + TANDA));
        }
        const respuestas = await Promise.all(tandas.map((ids) => supabase.rpc('get_conteo_items_search', {
            p_conteo_id: conteoId,
            p_search: search || null,
            p_filtro: filtro,
            // Debajo del techo de 1000 de PostgREST a propósito: si alguna vez se
            // toca, que corte un límite que existe y no uno invisible.
            p_limit: 900,
            p_offset: 0,
            p_erp_product_id: null,
            p_erp_product_ids: ids,
            // El área tiene que viajar también acá: los 42 productos que están
            // en los dos estantes traerían sus DOS juegos de renglones a las
            // dos secciones, y cada una mostraría los del otro lado.
            p_area: area,
        })));
        const filas = [];
        for (const { data, error } of respuestas) {
            if (error) throw error;
            if (data) filas.push(...data);
        }
        return await signPhotosDeep(filas);
    },

    // Cuántos renglones siguen sin cantidad física. Se pide antes de finalizar:
    // el usuario tiene que decidir qué son esos pendientes, no descubrirlos
    // después en el reporte (C4). Separados (2026-11-28): los lotes vacíos de
    // un producto que sí se contó no son pendientes, al finalizar quedan en 0.
    // «Cerrar producto» (2026-11-28): sus lotes vacíos quedan en 0 ya, con la
    // existencia de este momento. La pantalla relee el producto después.
    cerrarProductoConteo: async (conteoId, erpProductId, isVencidos = false) => {
        const { data, error } = await supabase.rpc('cerrar_producto_conteo', {
            p_conteo_id: conteoId, p_erp_product_id: erpProductId, p_is_vencidos: !!isVencidos,
        });
        if (error) throw traducirError(error);
        return data;
    },

    // Recuento (2026-11-28): lotes que entraron después del conteo a productos
    // recontados, y reabrir un producto recontado.
    conteoRecuentoLotesNuevos: async (conteoId, erpProductId = null) => {
        const { data, error } = await supabase.rpc('conteo_recuento_lotes_nuevos', {
            p_conteo_id: conteoId, p_erp_product_id: erpProductId,
        });
        if (error) throw traducirError(error);
        return data;
    },
    cerrarProductoRecuento: async (conteoId, erpProductId, isVencidos = false) => {
        const { data, error } = await supabase.rpc('cerrar_producto_recuento', {
            p_conteo_id: conteoId, p_erp_product_id: erpProductId, p_is_vencidos: !!isVencidos,
        });
        if (error) throw traducirError(error);
        return data;
    },
    reabrirProductoRecuento: async (conteoId, erpProductId, isVencidos = false) => {
        const { data, error } = await supabase.rpc('reabrir_producto_recuento', {
            p_conteo_id: conteoId, p_erp_product_id: erpProductId, p_is_vencidos: !!isVencidos,
        });
        if (error) throw traducirError(error);
        return data;
    },

    fetchConteoPendientesAlFinalizar: async (conteoId) => {
        const { data, error } = /** @type {{ data: { sin_contar?: number, vacios_de_contados?: number } | null, error: any }} */ (
        await supabase.rpc('get_conteo_pendientes_al_finalizar', { p_conteo_id: conteoId }));
        if (error) throw error;
        return {
            sinContar: Number(data?.sin_contar) || 0,
            vaciosDeContados: Number(data?.vacios_de_contados) || 0,
        };
    },

    // Corrige la etiqueta de lote/vencimiento de una línea ya creada (ej. el
    // físico encontrado trae un lote distinto al que copió el snapshot) —
    // nunca toca la tabla inventory real, ni cambia contra qué fila del ERP se
    // compara (eso lo fija source_sync_key), solo la etiqueta del renglón.
    editarLoteConteoItem: async (itemId, { lote, fechaVencimiento }) => {
        const { data, error } = /** @type {{ data: { lote?: string, fecha_vencimiento?: string } | null, error: any }} */ (
        await supabase.rpc('editar_lote_conteo_item', {
            p_item_id: itemId, p_lote: lote, p_fecha_vencimiento: fechaVencimiento || null,
        }));
        if (error) throw traducirError(error);

        await get().appendAuditLog('CONTEO_LOTE_CORREGIDO', itemId, {
            timeline_title: 'Etiqueta de lote corregida en un conteo',
            dimension: 'OPERATIVE',
            new_value: `Lote: ${data.lote || '—'} · Vence: ${data.fecha_vencimiento || '—'}`,
        });

        return data;
    },

    // Los lotes reales que el inventario ya conoce de un producto (todas las
    // sucursales), con su vencimiento: las sugerencias de «Corregir lote»
    // (2026-11-16, Bodega: escribir el lote y la fecha cada vez era lento).
    // Sin «GENERICO» ni vacíos. Un producto tiene a lo sumo decenas de filas.
    fetchLotesConocidosDelProducto: async (erpProductId) => {
        const { data, error } = await supabase.from('inventory')
            .select('lote, fecha_vencimiento')
            .eq('erp_product_id', erpProductId)
            .not('lote', 'is', null)
            .limit(500);
        if (error) throw traducirError(error);
        const vistos = new Map();
        for (const f of data || []) {
            const lote = String(f.lote ?? '').trim().toUpperCase();
            if (!lote || /^GEN[EÉ]RICO$/.test(lote)) continue;
            const clave = `${lote}|${f.fecha_vencimiento ?? ''}`;
            if (!vistos.has(clave)) vistos.set(clave, { lote, fecha_vencimiento: f.fecha_vencimiento ?? null });
        }
        return [...vistos.values()].sort((a, b) => String(a.fecha_vencimiento ?? '9').localeCompare(String(b.fecha_vencimiento ?? '9')));
    },

    // El "sistema" lo fija EL SERVIDOR y el cliente nunca lo envía ni lo
    // decide. Cuál es depende de `fuente_sistema` del conteo: con 'VIVO' se
    // relee la existencia en ese instante (para contar con la sucursal abierta
    // y vendiendo); con 'HOJA' es la que salió impresa, para que el papel y la
    // diferencia hablen del mismo número.
    //
    // No lleva appendAuditLog a propósito: cada renglón guardado ya escribe en
    // conteo_inventario_item_history, que es su bitácora dedicada e
    // inmodificable (quién, cuándo, sistema, físico, nota, incluidas las
    // ediciones). Un conteo total son ~4,800 renglones: duplicarlos en
    // audit_logs no agregaría trazabilidad, solo volumen.
    // `compara`: si otra persona ya lo contó, no lo pisa y lo dice (`codigo`
    // YA_LO_CONTO_OTRA_PERSONA con `detalle`). `sumarA`: suma a lo de esa hora.
    guardarConteoItem: async (itemId, payload) => {
        // Con quién la hizo: si otra persona entra en el mismo equipo, no la hereda.
        const quien = await supabase.auth.getSession().then((r) => r.data?.session?.user?.id ?? '', () => '');
        return guardarConSumaPendiente(sumasSinRespuesta, `${quien}|${itemId}`, payload, (_, p) => mandarConteoItem(itemId, p));
    },

    // Recuento de supervisor, entre finalizar y aprobar. La RPC exige
    // can_approve y rechaza que lo haga quien contó esa misma línea. No lleva
    // appendAuditLog por la misma razón que guardarConteoItem: la bitácora del
    // renglón es conteo_inventario_item_history, y ahí queda con nombre y hora.
    recontarConteoItem: async (itemId, { fisicoCantidad, nota }) => {
        const { data, error } = await supabase.rpc('recontar_conteo_item', {
            p_item_id: itemId,
            p_fisico_cantidad: fisicoCantidad,
            p_nota: nota ?? null,
        });
        if (error) throw traducirError(error);
        return data;
    },

    fetchConteoItemHistory: async (itemId) => {
        const { data, error } = await supabase.rpc('get_conteo_item_history', { p_item_id: itemId });
        if (error) throw error;
        return await signPhotosDeep(data || []);
    },

    // `isVencidos`: el renglón nace en el área de vencidos (2026-11-24). Sin
    // eso, «Lote y vence» desde esa área sacaba unidades al estante bueno.
    agregarProductoManualConteo: async (conteoId, { erpProductId, presentacion, lote, fechaVencimiento, isVencidos = false }) => {
        const { data, error } = await supabase.rpc('agregar_item_conteo', {
            p_conteo_id: conteoId,
            p_erp_product_id: erpProductId,
            p_presentacion: presentacion,
            p_lote: lote,
            p_fecha_vencimiento: fechaVencimiento || null,
            p_is_vencidos: !!isVencidos,
        });
        if (error) throw traducirError(error);

        await get().appendAuditLog('CONTEO_ITEM_AGREGADO', conteoId, {
            timeline_title: 'Producto agregado a un conteo',
            dimension: 'OPERATIVE',
            new_value: `Producto ${erpProductId} · ${presentacion} · lote ${lote}${isVencidos ? ' · área de vencidos' : ''}`,
        });

        return data;
    },

    // «Lote y vence» de un renglón del sistema en un conteo que ajusta (ver
    // `planDeLotesReales`): primero los lotes —a renglones que ya existen o
    // nuevos—, y al final el renglón original con lo que le tocó. Así, si algo
    // falla a mitad, el original sigue con su número de antes y no hay
    // unidades que desaparezcan; el error dice qué quedó hecho.
    //
    // `recuento`: con el conteo finalizado, desde el modo recuento (2026-11-27).
    // Cada cantidad entra como recuento, con su autor y su hora en la bitácora.
    anotarLotesRealesConteo: async (conteoId, item, plan, { recuento = false, hermanos = [], yo = null } = {}) => {
        // Lo que otra persona guardó con esta ventana abierta no se pisa: se avisa
        // antes de escribir nada, y al abrirla de nuevo ya sale lo suyo.
        if (!recuento && yo) {
            const vistos = new Map([item, ...hermanos].map((x) => [x.id, x.contado_at ?? null]));
            const ids = [...plan.aHermanos.map((h) => h.id), ...(plan.original != null ? [item.id] : [])].filter(Boolean);
            const { data: ahora, error } = await supabase.from('conteo_inventario_items').select('id, contado_por, contado_at').in('id', ids);
            if (error) throw error;
            if ((ahora ?? []).some((x) => x.contado_at && x.contado_por !== yo && x.contado_at !== vistos.get(x.id))) {
                throw traducirError({ message: 'YA_LO_CONTO_OTRA_PERSONA' });
            }
        }
        const guardar = recuento
            ? (id, { fisicoCantidad, nota }) => get().recontarConteoItem(id, { fisicoCantidad, nota })
            : get().guardarConteoItem;
        let hechos = 0;
        try {
            for (const h of plan.aHermanos) {
                await guardar(h.id, { fisicoCantidad: h.cantidad, nota: null, estadoItem: 'CONTADO' });
                hechos += 1;
            }
            for (const n of plan.nuevos) {
                const alta = await get().agregarProductoManualConteo(conteoId, {
                    erpProductId: item.erp_product_id,
                    presentacion: plan.presentacion || item.presentacion,
                    lote: n.lote,
                    fechaVencimiento: n.vence,
                    // El lote real va al MISMO estante que el renglón.
                    isVencidos: !!item.is_vencidos,
                });
                await guardar(alta.id, { fisicoCantidad: n.cantidad, nota: null, estadoItem: 'CONTADO' });
                hechos += 1;
            }
            // El original queda CONTADO (en 0 si nada), no «No ubicado»: no se
            // perdió nada, se supo su lote. `null` = no se toca.
            if (plan.original != null) {
                await guardar(item.id, { fisicoCantidad: plan.original, nota: item.nota ?? null, estadoItem: 'CONTADO' });
            }
        } catch (err) {
            if (!hechos) throw err;
            const e = new Error(`Se guardaron ${hechos} lote(s), pero no todo: ${err?.message || 'error'}. Revisa los lotes de este producto.`);
            e.cause = err;
            throw e;
        }
    },

    // Un lote anotado EN el renglón (2026-11-06, tras la prueba de Salud 4:
    // «al ingresar un lote se actualiza y se pierde tiempo»). Se relee el
    // producto —sus renglones de ahora, no los de la pantalla— y se arma el
    // plan con `planDeLotesReales`:
    // - en un renglón «sin lote», éste queda con lo que no se anotó todavía:
    //   su sistema menos lo ya anotado en lotes de este producto (nunca < 0);
    //   se puede corregir a mano después;
    // - en un renglón con lote, «+ Lote» agrega OTRO lote y el renglón no se
    //   toca, salvo que lo anotado sea su mismo lote (entonces es su cantidad).
    // Devuelve los renglones del producto ya releídos, para pintar sólo ése.
    anotarLoteEnLineaConteo: async (conteoId, item, linea) => {
        const { data: prod, error: errRegla } = await fetchReglaDeLoteDelProducto(item.erp_product_id);
        if (errRegla) throw errRegla;
        const regla = reglaDeLoteYVence(prod || { regulado: true, perecedero: true });
        const pres = (r) => String(r?.presentacion ?? '').trim().toUpperCase();
        const filas = await get().fetchConteoProductItems(conteoId, item.erp_product_id);
        const delRenglon = filas.find((r) => r.id === item.id) || item;
        // La presentación la elige quien cuenta (Salud 4: «¿y dónde se
        // selecciona la presentación?»). Si es otra que la del renglón, el lote
        // va a ESA presentación, y lo que baja es su «Sin lote» —si existe—;
        // si no hay, el lote sólo se agrega.
        const destino = linea.presentacion ? pres(linea) : pres(delRenglon);
        // Todo se busca en el estante del renglón: bodega o área de vencidos.
        const area = !!delRenglon.is_vencidos;
        const mismaArea = (r) => !!r.is_vencidos === area;
        let actual = delRenglon;
        if (destino !== pres(delRenglon)) {
            actual = filas.find((r) => pres(r) === destino && esLoteGenerico(r.lote) && mismaArea(r) && !r.es_agregado_manual)
                || { erp_product_id: item.erp_product_id, presentacion: linea.presentacion, lote: '\u0000ninguno', fecha_vencimiento: null, is_vencidos: area, soloAgrega: true };
        }
        const hermanos = filas.filter((r) => pres(r) === destino && mismaArea(r));
        const plan = planDeLotesReales({ item: actual, lotes: [linea], sinLote: 0, hermanos, regla });
        if (plan.error) throw new Error(plan.error);
        plan.presentacion = actual.presentacion;
        if (actual.soloAgrega) {
            plan.original = null;
        } else if (esLoteGenerico(actual.lote)) {
            const destino = new Set(plan.aHermanos.map((h) => h.id));
            const yaAnotado = hermanos
                .filter((h) => h.es_agregado_manual && !destino.has(h.id))
                .reduce((t, h) => t + (Number(h.fisico_cantidad) || 0), 0);
            const nuevo = [...plan.aHermanos, ...plan.nuevos].reduce((t, l) => t + l.cantidad, 0);
            plan.original = Math.max(0, (Number(actual.sistema_cantidad) || 0) - yaAnotado - nuevo);
        } else if (plan.nuevos.length || plan.aHermanos.length) {
            plan.original = null;
        }
        await get().anotarLotesRealesConteo(conteoId, actual, plan);
        return get().fetchConteoProductItems(conteoId, item.erp_product_id);
    },

    finalizarConteoInventario: async (conteoId, pendientesComoCero = false) => {
        const { data, error } = /** @type {{ data: { total_pendientes?: number, valor_faltante?: number, valor_sobrante?: number } | null, error: any }} */ (
        await supabase.rpc('finalizar_conteo_inventario', {
            p_conteo_id: conteoId,
            p_pendientes_como_cero: pendientesComoCero,
        }));
        if (error) throw traducirError(error);

        const detalle = await get().fetchConteoDetalle(conteoId);
        const montos = textoDeMontos(detalle?.valor_faltante != null ? detalle : data, formatMoney);
        const trato = data.total_pendientes > 0
            ? ` · ${data.total_pendientes} pendiente(s) ${pendientesComoCero ? 'cerrados como no ubicados' : 'excluidos del cálculo'}`
            : '';
        await get().appendAuditLog('CONTEO_FINALIZADO', conteoId, {
            timeline_title: 'Conteo de inventario finalizado',
            dimension: 'OPERATIVE',
            branch_id: detalle?.branch_id,
            // Los montos vienen null sin «Ver el valorizado»: la base no los
            // entrega, y la bitácora no los inventa en $0.00.
            // Por producto (2026-11-07): lo que sólo cambió de lote no es una
            // diferencia. `detalle` ya trae lo sellado; si no llegó, lo de la RPC.
            new_value: `${textoDeDiferencias(detalle ?? data)}${montos ? ` — ${montos}` : ''}${trato}`,
        });

        return data;
    },

    aprobarConteoInventario: async (conteoId, nota) => {
        const { data, error } = await supabase.rpc('aprobar_conteo_inventario', { p_conteo_id: conteoId, p_nota: nota || null });
        if (error) throw traducirError(error);

        const detalle = await get().fetchConteoDetalle(conteoId);
        await get().appendAuditLog('CONTEO_APROBADO', conteoId, {
            timeline_title: 'Conteo de inventario aprobado',
            dimension: 'OPERATIVE',
            branch_id: detalle?.branch_id,
            new_value: nota || 'Sin nota',
        });

        return data;
    },

    // El portal no escribe stock: esto NO ajusta nada, deja constancia de que
    // alguien ya tecleó el ajuste en el ERP. Sin este registro, un conteo
    // aprobado y uno ya reflejado en el ERP se ven idénticos.
    // Lo que se aplicó en la caja de un conteo que la corrige, producto por producto.
    fetchConteoCaja: async (conteoId) => {
        const { data, error } = await supabase.rpc('get_conteo_caja', { p_conteo_id: conteoId });
        if (error) throw traducirError(error);
        return data;
    },

    // Aprobar no escribe en la caja (2026-12-22): cada conteo se autoriza con
    // sus totales a la vista. La base lo exige y deja el registro.
    fetchConteoCajaResumen: async (conteoId) => {
        const { data, error } = await supabase.rpc('conteo_caja_resumen', { p_conteo_id: conteoId });
        if (error) throw traducirError(error);
        return data;
    },
    autorizarConteoCaja: async (conteoId, { productos, entran, salen }, aunqueAbierta = false) => {
        const { data, error } = await supabase.rpc('conteo_caja_autorizar', {
            p_conteo_id: conteoId, p_productos: productos, p_entran: entran, p_salen: salen, p_aunque_abierta: aunqueAbierta,
        });
        // Un inventario inicial se autoriza por la función que antes lee la caja
        // y comprueba la existencia; la base no lo deja pasar por aquí.
        if (error?.message?.includes('FALTA_REVISAR_LA_CAJA')) {
            return leyendoLaCaja({ conteo_id: conteoId, productos, entran, salen, aunque_abierta: aunqueAbierta });
        }
        if (error) throw traducirError(error);
        return data;
    },
    // Un inventario inicial carga primero UN producto; el resto espera a que
    // alguien confirme que lo vio bien en la caja.
    autorizarPrimeroDelInicial: (conteoId, movimientoId) => leyendoLaCaja({ conteo_id: conteoId, primero: movimientoId }),
    confirmarPrimeroDelInicial: async (conteoId, movimientoId) => {
        const { data, error } = await supabase.rpc('conteo_caja_confirmar_primero', { p_conteo_id: conteoId, p_movimiento_id: movimientoId });
        if (error) throw traducirError(error);
        return data;
    },
    // El primero quedó detenido: se vuelve a leer en la caja y, si quedó igual,
    // la base autoriza el resto.
    seguirInicialConCaja: async (conteoId) => {
        const r = await leyendoLaCaja({ conteo_id: conteoId, seguir: true });
        // La base anota a quien aprobó; aquí queda quién lo pidió.
        await get().appendAuditLog('CONTEO_CAJA_COMPARAR_OTRA_VEZ', conteoId, {
            timeline_title: 'Comparó otra vez el primer producto con la caja',
            dimension: 'OPERATIVE',
            new_value: r?.ok ? 'Quedó igual. La carga sigue con los demás.' : 'La carga sigue detenida.',
        });
        if (!r?.ok) throw traducirError(new Error(r?.motivo ?? 'NO_TOCA'));
        return r;
    },
    // Lee la caja y anota qué no coincide con lo contado. No corrige nada.
    compararInicialConCaja: (conteoId) => leyendoLaCaja({ conteo_id: conteoId, comparar: true }),
    // Sin `productos`: sólo lo que falta. Con lista: también los que fallaron o
    // quedaron por revisar.
    descartarConteoCaja: async (conteoId, motivo, productos = null) => {
        const { data, error } = await supabase.rpc('conteo_caja_descartar', {
            p_conteo_id: conteoId, p_motivo: motivo, ...(productos ? { p_productos: productos } : null),
        });
        if (error) throw traducirError(error);
        return data;
    },
    // Sin `motivo` sólo muestra qué se puede revertir y qué no.
    revertirConteoCaja: async (conteoId, { motivo = null, productos = null, aunqueAbierta = false } = {}) => {
        const { data, error } = await supabase.rpc('conteo_caja_revertir', {
            p_conteo_id: conteoId, p_motivo: motivo, p_productos: productos, p_solo_ver: motivo == null, p_aunque_abierta: aunqueAbierta,
        });
        if (error) throw traducirError(error);
        return data;
    },

    // Qué se va a aplicar y qué lo impide (2026-11-06). Antes de finalizar trae
    // sólo los problemas; ya finalizado, el plan completo.
    fetchConteoCajaPlan: async (conteoId) => {
        const { data, error } = await supabase.rpc('get_conteo_caja_plan', { p_conteo_id: conteoId });
        if (error) throw traducirError(error);
        return data;
    },

    // Regulados que siguen con existencia «sin lote», por sucursal, y dentro
    // de un conteo cuántos de ésos ya se contaron (2026-11-06).
    fetchReguladosSinLote: async ({ branchId = null, conteoId = null } = {}) => {
        const { data, error } = await supabase.rpc('get_regulados_sin_lote', { p_branch_id: branchId, p_conteo_id: conteoId });
        if (error) throw traducirError(error);
        return data?.sucursales ? { ...data, sucursales: ordenarSucursales(data.sucursales, (s) => s.branch_id) } : data;
    },

    // `revisado`: la persona confirmó que miró los movimientos del producto.
    reintentarConteoCaja: async (movimientoId, revisado = false) => {
        const { data, error } = await supabase.rpc('conteo_caja_reintentar', {
            p_movimiento_id: movimientoId, ...(revisado ? { p_revisado: true } : null),
        });
        if (error) throw traducirError(error);
        await get().appendAuditLog('CONTEO_CAJA_REINTENTO', movimientoId, {
            timeline_title: 'Se reintentó ajustar el inventario de un producto del conteo',
            dimension: 'OPERATIVE',
        });
        return data;
    },

    marcarAjusteErp: async (conteoId, nota) => {
        const { data, error } = await supabase.rpc('marcar_ajuste_erp', { p_conteo_id: conteoId, p_nota: nota || null });
        if (error) throw traducirError(error);

        const detalle = await get().fetchConteoDetalle(conteoId);
        await get().appendAuditLog('CONTEO_AJUSTE_ERP_APLICADO', conteoId, {
            timeline_title: 'Ajuste del conteo aplicado',
            dimension: 'OPERATIVE',
            branch_id: detalle?.branch_id,
            new_value: nota || 'Sin nota',
        });

        await get().fetchConteosInventario();
        return data;
    },

    fetchTodosLosItemsConteo: async (conteoId) => {
        const { data, error } = await supabase.rpc('get_conteo_items_jsonb', { p_conteo_id: conteoId });
        if (error) throw error;
        return data || [];
    },
});
