import { supabase } from '../supabaseClient';
import { insertApprovalRequestSilent } from './requests';
import { buscarProductos, buscarIdsDeProducto, enElOrdenDe } from './busquedaProductos';
import { hoySV, relojSV, sumarDias } from '../utils/fecha';
import { sumaUnidades, unidadesDe, unidadesEnSala, lotesEnUnidades } from '../utils/unidadesInventario';
import { anotar } from './audit';
import { mensajeAmigable } from '../utils/errorMessages';
import { fetchAllRows } from '../utils/supabaseUtils';
import { correccionDeCaja } from '../utils/loteDeEnvio';

// Datos del widget de cargas y descartes de inventario.
//
// La idea del widget es dar vuelta el trabajo: en vez de que alguien busque
// producto por producto, el portal PROPONE la lista y la persona tilda. Eso se
// puede porque `inventory` ya guarda lote, fecha de vencimiento, cantidad y
// presentación por sucursal — el sync lo trae cada minuto.
//
// ── La presentación NO es su id ────────────────────────────────────────────
// El portal y el sistema de origen numeran las presentaciones distinto (para el
// producto 2: 1/102/230 acá, 8421/7213/3 allá), así que acá se arma el
// SIGNIFICADO —tipo + factor— y del otro lado se resuelve por etiqueta. Nunca
// mandar `product_precios.id_presentacion` como si fuera el del movimiento.

// Tope deliberado, por debajo del corte de 1000 filas de PostgREST: si una
// sucursal tuviera más vencidos que esto, el widget lo DICE en vez de mostrar
// una lista recortada que se lee como completa.
export const TOPE_LISTA = 400;

/**
 * Lo que está vencido o por vencer en una sucursal, lote por lote.
 *
 * `dias = 0` es "ya vencido"; 30/60/90 agregan lo que vence dentro de ese
 * plazo. Devuelve `{ filas, hayMas }`.
 */
export async function fetchLotesPorVencer({ erpSucursalId, dias = 0 }) {
    const corte = relojSV();   // fecha de El Salvador
    corte.setDate(corte.getDate() + Number(dias || 0));
    const hasta = corte.toISOString().slice(0, 10);

    const { data, error } = await supabase
        .from('v_inventario_lotes')
        .select('erp_product_id, descripcion, presentacion, detalle, factor, lote, fecha_vencimiento, cantidad')
        .eq('erp_sucursal_id', Number(erpSucursalId))
        .eq('is_vencidos', false)          // la bodega de vencidos ya es el destino, no el origen
        .gt('cantidad', 0)
        .not('fecha_vencimiento', 'is', null)
        .lte('fecha_vencimiento', hasta)
        .order('fecha_vencimiento', { ascending: true })
        .range(0, TOPE_LISTA);             // uno de más: así se sabe si hay cola

    if (error) return { filas: [], hayMas: false, error };
    const filas = (data ?? []).slice(0, TOPE_LISTA);
    return { filas, hayMas: (data ?? []).length > TOPE_LISTA, error: null };
}

/**
 * Busca en el catálogo activo, para CARGAR.
 *
 * Lo que se carga es justamente lo que la sala no tiene registrado, así que
 * buscar sobre su inventario deja afuera el caso normal: reportado el
 * 2026-08-12 con AVAMYS, que no aparecía porque Salud 4 lo tenía en cero.
 * Descargar sigue buscando sobre la existencia —no se puede sacar lo que no
 * está— y por eso son dos funciones y no una con bandera.
 *
 * Trae `regulado` porque de eso depende que la pantalla exija el número de
 * lote, y `perecedero` porque de eso depende que exija la fecha. Los dos viajan
 * en la misma consulta: pedirlos después es otro viaje por producto.
 *
 * La existencia se busca aparte y es SOLO informativa —«había 5»—: en una carga
 * no topa nada. Un producto que la sala no tiene sale igual, con existencia 0.
 */
export async function buscarEnCatalogo({ erpSucursalId, texto }) {
    const q = String(texto ?? '').trim();
    if (q.length < 2) return { filas: [], error: null };

    const { data, error, aproximado } = await buscarProductos(q, {
        select: 'id, nombre, regulado, perecedero', limite: 61,
    });

    if (error) return { filas: [], error };
    const productos = data ?? [];
    if (!productos.length) return { filas: [], error: null };

    // La existencia de esos productos en la sala. Va sobre los ids que ya se
    // encontraron —nunca sobre todo el inventario— y son 61 como mucho, así que
    // entra de sobra bajo el corte de 1000 filas.
    //
    // Si esta consulta falla NO se cae la búsqueda: la existencia es un dato al
    // margen —en una carga no topa nada— y perderla no puede costar el listado
    // entero. Pero se mira el error igual, porque descartarlo sin leerlo deja
    // todas las existencias en cero y eso se ve idéntico a que no haya nada.
    //
    // Sale de `v_inventario_lotes`, que trae el `factor` resuelto por la base
    // (PENDIENTES 27): la pantalla ya no lo deduce de `detalle`. Y se pagina:
    // cada producto ocupa una fila por lote y presentación (hasta 16 medidas
    // en una sala), así que 61 productos pueden pasar las 1000 filas — y ahí
    // PostgREST corta sin avisar y un producto saldría «había 0» teniendo.
    const exis = await fetchAllRows(() => supabase
        .from('v_inventario_lotes')
        .select('erp_product_id, cantidad, detalle, factor')
        .eq('erp_sucursal_id', Number(erpSucursalId))
        .eq('is_vencidos', false)
        .gt('cantidad', 0)
        .in('erp_product_id', productos.map(p => p.id))
        .order('id'), { completo: true });
    const exisErr = exis === null;

    // En UNIDADES: `cantidad` está en la presentación de cada fila, y el mismo
    // producto llega partido en CAJA, BLISTER y UNIDAD. Sumarlas crudas daba
    // «había 28» sobre 24 cajas de 30, un blíster de 10 y 3 sueltas — que son
    // 733 unidades. `detalle` viaja para que `unidadesDe` saque el factor.
    const porProducto = new Map();
    for (const r of exisErr ? [] : (exis ?? [])) {
        porProducto.set(r.erp_product_id, (porProducto.get(r.erp_product_id) ?? 0) + unidadesDe(r));
    }

    return {
        filas: productos.map(p => ({
            erp_product_id: p.id,
            descripcion: p.nombre,
            // `null` cuando la existencia no se pudo leer: distinto de 0, que
            // afirma que la sala no tiene ninguna.
            cantidad: exisErr ? null : (porProducto.get(p.id) ?? 0),
            regulado: p.regulado,
            perecedero: p.perecedero,
        })),
        error: null,
        aproximado,
    };
}

/** Busca por nombre dentro de lo que esa sucursal tiene con existencia. */
export async function buscarConExistencia({ erpSucursalId, texto, vencidos = false }) {
    const q = String(texto ?? '').trim();
    if (q.length < 2) return { filas: [], error: null };

    // Con la regla del portal y no con `ilike` de la frase entera, que no
    // quitaba tildes, exigía el orden de las palabras y no leía el código de
    // barras (la CARGA sí lo leía: el mismo widget buscaba distinto según el
    // sentido). El texto se busca en `products`: la descripción del inventario
    // ES el nombre del producto (medido en 24,226 de 24,226 filas).
    const { ids, aproximado, error: errIds } = await buscarIdsDeProducto(q, { limite: 200, soloActivos: false });
    if (errIds) return { filas: [], error: errIds };
    if (!ids.length) return { filas: [], error: null };
    // Hasta 200 productos con una fila por lote y presentación: paginado, por
    // la misma razón que arriba. Una lista cortada en silencio dejaría fuera
    // justo los productos del final del orden de búsqueda.
    const data = await fetchAllRows(() => supabase
        .from('v_inventario_lotes')
        .select('erp_product_id, descripcion, presentacion, detalle, factor, lote, fecha_vencimiento, cantidad')
        .eq('erp_sucursal_id', Number(erpSucursalId))
        .eq('is_vencidos', vencidos === true)
        .gt('cantidad', 0)
        .in('erp_product_id', ids)
        .order('id'), { completo: true });
    if (data === null) return { filas: [], error: new Error('No se pudo leer la existencia.') };

    return { filas: enElOrdenDe(data, ids, 'erp_product_id').slice(0, 61), error: null, aproximado };
}

/**
 * Las presentaciones de cada producto, con su factor.
 *
 * Es lo que después identifica la presentación del otro lado, así que se pide
 * el tipo y el factor y NO el id. Chunkeado de a 1000 porque el `in()` viaja
 * como filtro y la respuesta se corta en 1000 filas sin avisar.
 */
export async function fetchPresentaciones(productIds) {
    const ids = [...new Set((productIds ?? []).map(Number).filter(Boolean))];
    if (!ids.length) return { porProducto: new Map(), error: null };

    const tandas = [];
    for (let i = 0; i < ids.length; i += 1000) tandas.push(ids.slice(i, i + 1000));

    const respuestas = await Promise.all(tandas.map(t => supabase
        .from('product_precios')
        .select('product_id, factor, activo, presentaciones(tipo)')
        .in('product_id', t)
        .eq('activo', true)));

    const fallo = respuestas.find(r => r.error);
    if (fallo) return { porProducto: new Map(), error: fallo.error };

    const porProducto = new Map();
    for (const r of respuestas) {
        for (const fila of r.data ?? []) {
            const tipo = fila.presentaciones?.tipo;
            const factor = Number(fila.factor);
            if (!tipo || !factor) continue;
            const lista = porProducto.get(fila.product_id) ?? [];
            // Misma etiqueta = misma presentación: el otro lado también las
            // tiene repetidas y son intercambiables.
            if (!lista.some(p => p.tipo === tipo && p.factor === factor)) {
                lista.push({ tipo, factor });
            }
            porProducto.set(fila.product_id, lista);
        }
    }
    // La unidad primero: es la que se usa en un descarte casi siempre.
    for (const lista of porProducto.values()) lista.sort((a, b) => a.factor - b.factor);
    return { porProducto, error: null };
}

/**
 * Los lotes de un producto en una sucursal, con su fecha y su existencia.
 *
 * Verificado el 2026-08-06 contra el sistema de origen en tres productos
 * regulados: los pares (lote, vencimiento) son IDÉNTICOS. La única diferencia
 * es la forma — acá van separados por presentación y allá sumados en unidades
 * base; PREDIN son 1 UNIDAD + 1 CAJA + 1 BLISTER acá y 111 allá. Por eso el
 * buscador puede ofrecer los lotes al instante sin salir a preguntar.
 *
 * La identidad de un lote es **número + fecha**, no el número: GLIMEPIRIDA
 * tiene dos «L31800» con vencimientos distintos y son existencias separadas.
 *
 * Devuelve además `unidades`: TODO lo que la sala tiene del producto, sumando
 * cada fila (todas las presentaciones y lotes, el GENERICO incluido). Es el
 * tope de un descargo. Se contaba sobre la fila que dejaba el buscador —que
 * deja UNA por producto— y TEGADERM con 7 sueltas y una caja de 8 decía
 * «7 unidades» cuando había 15 (prueba en vivo, 2026-10-22). `null` si la
 * lectura pudo quedar cortada: un tope inventado es peor que ninguno.
 */
const TOPE_FILAS_DE_PRODUCTO = 200;
export async function fetchLotesDeProducto({ erpProductId, erpSucursalId, vencidos = false }) {
    const { data, error } = await supabase
        .from('v_inventario_lotes')
        .select('erp_product_id, lote, fecha_vencimiento, presentacion, detalle, factor, cantidad')
        .eq('erp_product_id', Number(erpProductId))
        .eq('erp_sucursal_id', Number(erpSucursalId))
        // `vencidos`: el área de vencidos de Bodega, para descartar desde ahí.
        .eq('is_vencidos', vencidos === true)
        .gt('cantidad', 0)
        .order('fecha_vencimiento', { ascending: true })
        .range(0, TOPE_FILAS_DE_PRODUCTO);

    if (error) return { lotes: [], unidades: null, sinLote: 0, conVence: null, error };
    const unidades = (data ?? []).length > TOPE_FILAS_DE_PRODUCTO
        ? null
        : unidadesEnSala(data ?? [], Number(erpProductId));

    // Un producto sin control de lote guarda todo bajo 'GENERICO'. Eso no es un
    // lote: es la ausencia de uno, y ofrecerlo para elegir sería mentir.
    const reales = (data ?? []).filter(r => r.lote && r.lote !== 'GENERICO');
    const porClave = new Map();
    for (const r of reales) {
        const clave = `${r.lote}|${r.fecha_vencimiento ?? ''}`;
        const previo = porClave.get(clave);
        if (previo) {
            previo.presentaciones.push({ presentacion: r.presentacion, cantidad: r.cantidad });
            previo.unidades += unidadesDe(r);
        } else porClave.set(clave, {
            lote: r.lote,
            vence: r.fecha_vencimiento,
            presentaciones: [{ presentacion: r.presentacion, cantidad: r.cantidad }],
            // (2026-11-30) Lo que tiene ESTE lote, en unidades: es el tope de un
            // descarte que lo elige. Con el del producto, Salud 3 pidió 3 cajas
            // del 55137A (que tenía 1) porque la sala tenía 3 en tres lotes, y
            // la solicitud se trabó recién al aprobarla.
            unidades: unidadesDe(r),
        });
    }
    /* (2026-11-13) Lo que el formulario necesita para pedir lo que falta al
     * descargar: las unidades SIN lote asignado (un regulado también descarta
     * de ahí, y entonces pide el lote de la caja) y si alguna fila tiene fecha
     * (un perecedero sin control de lote y sin fecha pide la de la caja). */
    const sinLote = sumaUnidades((data ?? []).filter(r => !r.lote || r.lote === 'GENERICO'));
    const conVence = (data ?? []).some(r => r.fecha_vencimiento);
    return { lotes: [...porClave.values()], unidades, sinLote, conVence, error: null };
}

/**
 * Si cada producto es perecedero — o sea, si una carga suya necesita fecha.
 *
 * No todos lo son: 4,230 de 5,205. Para el resto el sistema de origen ni
 * dibuja el campo, así que pedir la fecha sería inventar un requisito.
 */
/**
 * Los proveedores a quien Bodega le puede entregar producto («Entregar al
 * proveedor»): `[{ nit, nombre }]`. Nunca lanza.
 */
export async function fetchProveedoresParaEntrega() {
    const { data, error } = await supabase.rpc('proveedores_para_entrega');
    if (error) console.error('[ajuste] proveedores:', error.message);
    return { proveedores: Array.isArray(data) ? data : [], error: error?.message ?? null };
}

export async function fetchPerecederos(productIds) {
    const ids = [...new Set((productIds ?? []).map(Number).filter(Boolean))];
    if (!ids.length) return { perecederos: new Set(), error: null };

    const tandas = [];
    for (let i = 0; i < ids.length; i += 1000) tandas.push(ids.slice(i, i + 1000));
    const res = await Promise.all(tandas.map(t =>
        supabase.from('products').select('id, perecedero').in('id', t)));

    const fallo = res.find(r => r.error);
    if (fallo) return { perecederos: new Set(), error: fallo.error };
    return {
        perecederos: new Set(res.flatMap(r => r.data ?? []).filter(p => p.perecedero).map(p => p.id)),
        error: null,
    };
}

/**
 * Cuántas líneas vencidas hay en una sala. Es lo que la baldosa del tablero
 * muestra para dar un motivo de abrirla: sin ese número, la puerta no dice
 * nada de lo que hay del otro lado.
 *
 * `head: true` — se pide el CONTEO, no las filas: la baldosa no las dibuja.
 */
export async function contarPorVencer({ erpSucursalId }) {
    if (!erpSucursalId) return { vencidas: 0, en7: 0, en30: 0, error: null };

    // El día se corre a UTC-6 antes de recortarlo, como ya hacía el conteo de
    // vencidas: sin eso, entre las 18:00 y la medianoche local la fecha de
    // corte es la de mañana y los lotes que vencen hoy se cuentan como vencidos.
    const dia = (offset = 0) => sumarDias(hoySV(), offset);
    const hoy = dia(0), en7 = dia(7), en30 = dia(30);

    // La fila de `inventory` es un LOTE, no un producto: el mismo producto
    // aparece tantas veces como fechas de vencimiento distintas tenga. Por eso
    // la baldosa dice «líneas» y no «productos» — cambiarlo por un conteo de
    // productos distintos daría un número más chico y menos accionable, porque
    // lo que se descarga es el lote.
    // ── Un recorrido, no tres (2026-08-20) ──────────────────────────────────
    // Esto eran tres `HEAD` a `inventory` con `count: exact`. Salían en
    // paralelo —así que costaban un round-trip de reloj, y el comentario que
    // lo decía era cierto—, pero eran tres conexiones y tres recorridos del
    // índice sobre la tabla más caliente de la base. Medidos en producción
    // dentro de la carga del Inicio: 188, 198 y 206 ms, y ahí no compiten con
    // nadie más que con las otras 48 llamadas de la misma avalancha.
    //
    // `contar_inventario_por_vencer` hace los tres tramos con `count(*)
    // FILTER` en una pasada. Verificado contra los tres HEAD en las SIETE
    // salas: los 21 números, iguales.
    //
    // Las fechas siguen calculándose ACÁ y viajan como parámetro: el corte a
    // UTC-6 de arriba es el que decide si un lote que vence hoy cuenta como
    // vencido, y moverlo al servidor cambiaría los números.
    const { data, error } = await supabase.rpc('contar_inventario_por_vencer', {
        p_erp_sucursal_id: Number(erpSucursalId),
        p_hoy: hoy,
        p_en7: en7,
        p_en30: en30,
    });

    return {
        vencidas: data?.vencidas ?? 0,
        en7:      data?.en7      ?? 0,
        en30:     data?.en30     ?? 0,
        error: error ?? null,
    };
}

/**
 * Crea la solicitud. El aviso al aprobador lo dispara el trigger, no esto.
 * La bitácora (`INVENTORY_LOAD_REQUEST_CREATED` / `INVENTORY_DISCARD_REQUEST_
 * CREATED`) la anota `insertApprovalRequestSilent` con la `metadata`;
 * `contexto` agrega lo que la metadata no dice (cuántas líneas, cuántas fotos).
 */
export function insertMovimientoInventario(payload, contexto = {}) {
    return insertApprovalRequestSilent(payload, contexto);
}

/**
 * ¿La sala está contando, y qué?
 *
 * Devuelve `{ en_conteo, conteo_abierto, sala, productos }`. Desde el
 * 2026-10-15 el freno es por PRODUCTO: `productos` son los `erp_product_id` de
 * los conteos abiertos y sólo ésos no se pueden ajustar. `en_conteo` conserva
 * su significado de antes —la sala ENTERA está frenada— y hoy sólo es `true`
 * con un conteo abierto que todavía no tiene renglones.
 *
 * La regla la aplica el trigger `frenar_ajuste_si_hay_conteo_abierto` sobre
 * `approval_requests` — el alta es un INSERT directo del navegador, así que un
 * `if` acá sería una sugerencia. Esto existe para lo OTRO: avisar antes de que
 * alguien arme una solicitud entera que va a rebotar al enviarla.
 *
 * Nunca lanza. Si no se puede preguntar, el formulario se abre igual y el
 * trigger sigue frenando lo que tenga que frenar: la falla segura de una
 * ADVERTENCIA es no darla, no cerrar la puerta.
 */
export async function fetchSucursalEnConteo(branchId) {
    if (branchId == null) return { en_conteo: false };
    const { data, error } = await supabase.rpc('sucursal_en_conteo', { p_branch_id: Number(branchId) });
    if (error) {
        console.error('[ajuste] no se pudo preguntar si la sala está contando:', error);
        return { en_conteo: false };
    }
    return data ?? { en_conteo: false };
}

/**
 * Los lotes de un producto en una sala, en UNIDADES y por número + fecha
 * (2026-11-16). Para corregir un lote: la cantidad que se corrige se cuenta en
 * unidades sueltas, igual que el sistema cuenta cada lote.
 */
export async function fetchLotesEnUnidades({ erpProductId, erpSucursalId }) {
    const { data, error } = await supabase
        .from('v_inventario_lotes')
        .select('erp_product_id, lote, fecha_vencimiento, presentacion, factor, cantidad')
        .eq('erp_product_id', Number(erpProductId))
        .eq('erp_sucursal_id', Number(erpSucursalId))
        .eq('is_vencidos', false)
        .gt('cantidad', 0)
        .range(0, TOPE_FILAS_DE_PRODUCTO);
    if (error) return { lotes: [], error };
    return { lotes: lotesEnUnidades(data ?? []), error: null };
}

/**
 * Corrige el lote o el vencimiento de existencia de la sala, sin sumar ni
 * restar unidades. Directo, sin solicitud (decisión del usuario, 2026-11-16):
 * ver `supabase/functions/_shared/erp-corregir-lote.ts`. Queda en la bitácora
 * salga bien o mal.
 */
/**
 * Las líneas de un ajuste cuya caja trae otro lote (`l.otroLote.envio`), se
 * corrigen en el inventario ANTES de crear la solicitud (2026-11-30): la
 * corrección no necesita aprobación y la solicitud tiene que nombrar el lote
 * que de verdad sale. Una por línea, y la primera que falla frena: devuelve
 * las líneas como quedaron (las ya corregidas con su lote nuevo y sin
 * `otroLote`, para que un reintento no las corrija dos veces) y el error.
 */
export async function corregirLotesDeCaja({ erpSucursalId, lineas, etiqueta }) {
    const salida = [...lineas];
    for (let i = 0; i < salida.length; i++) {
        const l = salida[i];
        const c = correccionDeCaja({ lote: l.lote, vence: l.vence, sinAsignar: false }, l.otroLote?.envio,
            (Number(l.cantidad) || 0) * (Number(l.factor) || 1));
        if (!c) {
            if (l.otroLote) { const { otroLote: _o, ...resto } = l; salida[i] = resto; }
            continue;
        }
        const { resultado, error } = await corregirLoteEnSala({
            erpSucursalId, erpProductId: l.erp_product_id, descripcion: l.descripcion,
            lote: c.lote, vence: c.vence, unidades: c.unidades,
            loteNuevo: c.loteNuevo, venceNuevo: c.venceNuevo,
            motivo: `${etiqueta || 'Ajuste de inventario'}: la caja trae el lote ${c.loteNuevo}`,
        });
        if (error) return { lineas: salida, error: `${l.descripcion}: no se pudo poner el lote de la caja. ${error}` };
        const { otroLote: _o, ...resto } = l;
        salida[i] = { ...resto, lote: resultado?.lote ?? c.loteNuevo, vence: String(resultado?.vence ?? c.venceNuevo).slice(0, 10) };
    }
    return { lineas: salida, error: null };
}

export async function corregirLoteEnSala({ erpSucursalId, erpProductId, descripcion, lote, vence, unidades, loteNuevo, venceNuevo, motivo }) {
    const { data, error } = await supabase.functions.invoke('corregir-lote-inventario', {
        body: {
            erp_sucursal_id: erpSucursalId, erp_product_id: erpProductId, lote, vence,
            unidades, lote_nuevo: loteNuevo, vence_nuevo: venceNuevo, motivo,
        },
    });
    let msg = null;
    if (error) {
        msg = error.message;
        try { msg = (await error.context?.json?.())?.error ?? msg; } catch { /* sin cuerpo */ }
    } else if (data?.error) msg = data.error;
    anotar('INVENTARIO_CORRIGE_LOTE', erpProductId, {
        ok: !msg, erp_sucursal_id: erpSucursalId, producto: descripcion, unidades,
        de: { lote, vence }, a: { lote: data?.lote ?? loteNuevo, vence: data?.vence ?? venceNuevo },
        motivo, error: msg,
    });
    // La bitácora guarda el texto real; la pantalla, la frase del traductor.
    return { resultado: msg ? null : data, error: msg ? mensajeAmigable(msg, 'No se pudo corregir el lote.') : null };
}
