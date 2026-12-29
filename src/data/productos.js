// Bloque 6.A — capa de datos, entidad "productos" (catálogo). Extraído de
// TabCatalogo.jsx: 29 llamadas supabase.from() distintas. Dos pares de
// sitios eran duplicados literales (el update de foto_url en dos
// componentes de foto separados; el fetch de detalle expandido en
// prefetchRow y toggleRow) y quedan en una sola función acá.
import { supabase } from '../supabaseClient';
import { buscarIdsDeProducto, enElOrdenDe } from './busquedaProductos';
import { anotar, conBitacora } from './audit';
import { specialLossKeys, worstMarginOf } from '../utils/preciosDeProducto';

// Las escrituras de la ficha anotan su propia entrada en la bitácora (D3,
// 2026-09-28): cualquier cliente que las llame la deja. `contexto` son los
// datos legibles que sólo la pantalla conoce; la acción es fija.

// Un UPDATE que el RLS no deja pasar no da error: escribe CERO filas y la
// pantalla decía «Guardado» (H26). Toda escritura de la ficha sobre UN producto
// pide la fila de vuelta y convierte el cero en error. La forma `{ data, error }`
// se mantiene: los llamadores ya miran `error`.
async function unaFila(escritura, quePaso) {
    const res = await escritura.select('id');
    if (res.error) return res;
    if (!Array.isArray(res.data) || res.data.length === 0) {
        return { data: null, error: new Error(`PERMISSION_DENIED: no se pudo ${quePaso} (¿permiso de editar productos?)`) };
    }
    return res;
}

// ── Principios activos ──────────────────────────────────────────────────────

/**
 * Reemplaza los principios activos de un producto —las filas y el texto de
 * `products.principio_activo`— y lo anota. Es lo que hace el editor de la ficha
 * del catálogo.
 *
 * Es UNA función de la base (H26): antes eran tres llamadas que no miraban su
 * error, y si el insert fallaba el producto quedaba sin principios mientras la
 * pantalla decía «Guardado». La función es INVOKER (el RLS sigue decidiendo),
 * todo o nada, y lanza si el producto no se pudo escribir. Devuelve
 * `{ data, error }`.
 */
export async function guardarPrincipiosActivos(productId, rows, text, contexto = {}) {
    const res = await supabase.rpc('guardar_principios_activos', {
        p_product_id: Number(productId),
        p_filas: (rows || []).map((r, i) => ({ nombre: r.nombre, concentracion: r.concentracion ?? null, orden: r.orden ?? i })),
        p_texto: text || null,
    });
    if (!res?.error) anotar('UPDATE_PRODUCT_PRINCIPLES', productId, { count: rows.length, ...contexto });
    return res;
}

// ── Categoría ────────────────────────────────────────────────────────────────

export function updateProductCategoria(productId, categoria) {
    return conBitacora(unaFila(supabase.from('products').update({ tipo_medicamento: categoria || null }).eq('id', productId), 'cambiar la categoría'),
        'UPDATE_PRODUCT_CATEGORY', productId, { categoria: categoria || null });
}

// Una categoría nueva queda en el catálogo para todos: se anota (la app del
// teléfono la crea con la misma función y hereda la entrada).
export function insertProductCategory(nombre, contexto = {}) {
    return conBitacora(supabase.from('product_categories').insert({ nombre }),
        'CREAR_CATEGORIA_PRODUCTO', null, { categoria: nombre, ...contexto });
}

// ── Ubicaciones ──────────────────────────────────────────────────────────────

export function upsertProductLocations(rows) {
    return supabase.from('product_locations').upsert(rows, { onConflict: 'product_id,branch_id' });
}

export function deleteProductLocations(productId, branchIds) {
    return supabase.from('product_locations').delete().eq('product_id', productId).in('branch_id', branchIds);
}

/**
 * Guarda las ubicaciones de un producto por sala: las que tienen datos se
 * escriben, las vacías se borran. Anota una sola entrada por guardado.
 */
export async function guardarUbicacionesProducto(productId, toUpsert, toDelete, contexto = {}) {
    let error = null;
    if (toUpsert.length > 0) ({ error } = await upsertProductLocations(toUpsert));
    if (!error && toDelete.length > 0) ({ error } = await deleteProductLocations(productId, toDelete));
    if (!error) anotar('UPDATE_PRODUCT_LOCATIONS', productId, { branches: toUpsert.length, ...contexto });
    return { error };
}

// ── Devolutivo / foto ────────────────────────────────────────────────────────

export function updateProductDevolutivo(productId, value, contexto = {}) {
    return conBitacora(unaFila(supabase.from('products').update({ devolutivo: value }).eq('id', productId), 'marcar el devolutivo'),
        'PRODUCTO_DEVOLUTIVO', productId, { devolutivo: value, ...contexto });
}

/** ¿Se muestra en el catálogo de la app de clientes? Por defecto sí; una fila en `app_catalogo_ocultos` lo oculta. */
export async function fetchVisibleEnApp(productId) {
    const { data, error } = await supabase.from('app_catalogo_ocultos').select('product_id').eq('product_id', productId).maybeSingle();
    if (error) throw error;
    return !data;
}

export async function setVisibleEnApp(productId, visible, contexto = {}) {
    const q = visible
        ? supabase.from('app_catalogo_ocultos').delete().eq('product_id', productId)
        : supabase.from('app_catalogo_ocultos').upsert({ product_id: productId }, { onConflict: 'product_id', ignoreDuplicates: true });
    const { error } = await q;
    if (error) throw error;
    anotar(visible ? 'PRODUCTO_MOSTRAR_EN_APP' : 'PRODUCTO_OCULTAR_EN_APP', productId, { visible, ...contexto });
}

/** ¿Es insumo? (2026-10-20). Un insumo no se aparta: se ENCARGA, aunque haya
 *  en la sala. Marcarlo pide editar productos (`producto_insumo_marcar`). */
export async function fetchEsInsumo(productId) {
    const { data, error } = await supabase.from('producto_insumo').select('product_id').eq('product_id', productId).maybeSingle();
    if (error) throw error;
    return !!data;
}

export async function marcarInsumo(productId, insumo, contexto = {}) {
    const { error } = await supabase.rpc('producto_insumo_marcar', { p_product_id: Number(productId), p_insumo: !!insumo });
    if (error) throw error;
    anotar(insumo ? 'PRODUCTO_MARCAR_INSUMO' : 'PRODUCTO_QUITAR_INSUMO', productId, { insumo, ...contexto });
}

// Se anota que la foto cambió, no la URL: es la del bucket público y no dice
// nada que el id del producto no diga.
export function updateProductFoto(productId, fotoUrl, contexto = {}) {
    return conBitacora(unaFila(supabase.from('products').update({ foto_url: fotoUrl }).eq('id', productId), 'guardar la foto'),
        fotoUrl ? 'PRODUCTO_FOTO_CAMBIADA' : 'PRODUCTO_FOTO_QUITADA', productId, { ...contexto });
}

// Decir que un producto NO tiene principio activo lo saca de la clasificación
// regulada: es una decisión de una persona sobre el catálogo, y se toma de a
// cientos en una corrida. Por eso se anota siempre.
export function updateProductSinPrincipioActivo(productId, value) {
    return conBitacora(supabase.from('products').update({ sin_principio_activo: value }).eq('id', productId),
        'MARCAR_SIN_PRINCIPIO_ACTIVO', productId, { sin_principio_activo: value });
}

// ── Enriquecimiento SRS (principios activos por lote) ───────────────────────

/**
 * La cola del enriquecimiento SRS, con los del LIBRO BAJO RECETA primero.
 *
 * Son 3,676 productos sin principio activo y la cola iba por orden alfabético,
 * así que los 47 que le importan al libro —los antibióticos— quedaban repartidos
 * entre todos y la deuda no bajaba nunca. Y ahí el principio activo no es un
 * dato lindo de tener: es lo único que permite comprobar la regla por molécula;
 * sin él la única defensa es acertarle al nombre comercial, que ya falló una vez
 * (BACTIVANZ 300 resultó ser cefdinir, no claritromicina).
 *
 * Se filtra por `es_antibiotico`, que hoy cubre los 47 exactos (verificado el
 * 2026-09-22: 47 por la casilla, 0 que entren sólo por `dispensacion_clases`).
 * Si algún día una clase agrega un producto que la casilla no marca, ése vuelve
 * a caer en el montón — lo dirá `npm run gate:receta`.
 */
export async function fetchProductsWithoutPrincipioActivo(batchSize) {
    const pendientes = () => supabase
        .from('products')
        .select('id, nombre, laboratorios(nombre)')
        .eq('activo', true)
        .eq('sin_principio_activo', false)
        .or('principio_activo.is.null,principio_activo.eq.');

    const { data: libro, error } = await pendientes()
        .eq('es_antibiotico', true)
        .order('nombre')
        .limit(batchSize);
    if (error) return { data: null, error };

    const faltan = batchSize - (libro?.length ?? 0);
    if (faltan <= 0) return { data: libro, error: null };

    // `not is true` y no `eq false`: la casilla admite nulo, y un `eq false`
    // dejaría fuera a todos los que nadie clasificó — que son la mayoría.
    const { data: resto, error: e2 } = await pendientes()
        .not('es_antibiotico', 'is', true)
        .order('nombre')
        .limit(faltan);
    if (e2) return { data: null, error: e2 };

    return { data: [...(libro ?? []), ...(resto ?? [])], error: null };
}

// ── Stats de márgen (página recursiva, PostgREST cap-safe) ──────────────────

// El costo NO se lee de la tabla: desde la regla 5 (docs/PLAN-CERRAR-AUTORIZACION)
// la columna sólo la entrega `get_precios_con_costo`, que mira el permiso de
// costos y devuelve `[]` sin él. Es un único JSON (Patrón C): la primera página
// trae todo y las siguientes vienen vacías, así el bucle del llamador termina.
async function preciosConCosto(productIds, soloActivos = true) {
    const { data, error } = await supabase.rpc('get_precios_con_costo', {
        p_product_ids: productIds, p_solo_activos: soloActivos,
    });
    return { data: error ? null : /** @type {any[]} */ (data || []), error };
}

export async function fetchProductPreciosMarginPage(_priceSelect, from) {
    if (from > 0) return { data: [], error: null };
    const { data, error } = await preciosConCosto(null);
    return { data: data && data.filter(r => Number(r.costo) > 0), error };
}

// ── Contadores de productos (activos/inactivos/nuevos del mes) ─────────────

export async function fetchProductCounts(startOfMonthIso) {
    const res = await Promise.all([
        supabase.from('products').select('*', { count: 'exact', head: true }).eq('activo', true),
        supabase.from('products').select('*', { count: 'exact', head: true }).eq('activo', false),
        supabase.from('products').select('*', { count: 'exact', head: true }).gte('created_at', startOfMonthIso),
    ]);
    // H34: una cuenta que falló no es cero.
    const fallo = res.find((r) => r.error);
    if (fallo) throw fallo.error;
    return res;
}

// ── Changelog (página recursiva, PostgREST cap-safe) ────────────────────────
// products_changelog trae 'campo, valor_anterior' además de product_id (usado
// para filtrar CHANGELOG_HIDDEN); product_precios_changelog solo necesita el id.

export function fetchChangelogPage(table, isProd, startOfMonthIso, from, pageSize) {
    return supabase.from(table)
        .select(isProd ? 'product_id, campo, valor_anterior' : 'product_id')
        .gte('detected_at', startOfMonthIso)
        // H35: sin orden, Postgres no garantiza filas estables entre páginas:
        // una página podía repetir o saltarse filas y «Modificados» salía corto.
        .order('id')
        .range(from, from + pageSize - 1);
}

// ── Lista principal de productos (tabla paginada del catálogo) ─────────────

const CATALOGO_SELECT = 'id, nombre, principio_activo, tipo_medicamento, es_antibiotico, requiere_receta, activo, foto_url, devolutivo, laboratorios(nombre)';

/*
 * Con búsqueda, el texto lo resuelve `buscar_productos_ids` (la regla del
 * portal: el nombre, el principio activo y el laboratorio, que la tabla
 * muestra, y el código de barras). Es un catálogo: con el orden por defecto,
 * lo más parecido va primero (plan §8.1); si el usuario eligió otra columna,
 * manda esa columna.
 */
// Un foco del catálogo («Modificados», «En pérdida», «Margen bajo») llega como
// una lista de ids que viaja en la URL (`id=in.(…)`). Medido el 2026-10-12:
// hoy son 100, 5 y 36, pero «Modificados» llegó a 1,268 en mayo-2026 — unos
// 9 KB de URL, más de lo que el gateway acepta. Pasado este número, los ids se
// piden en tandas y la página se arma acá (`paginaDeIdsGrandes`).
export const MAX_IDS_EN_URL = 300;

/** Orden local del catálogo, el mismo que pide `fetchProductsList` a la base. */
export function compararCatalogo(sortField, sortDir) {
    const dir = sortDir === 'desc' ? -1 : 1;
    const txt = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { sensitivity: 'base' });
    const nulosAlFinal = (a, b, cmp) => (a == null && b == null ? 0 : a == null ? 1 : b == null ? -1 : cmp(a, b) * dir);
    return (a, b) => {
        let r = 0;
        if (sortField === 'activo') r = (Number(!!a.activo) - Number(!!b.activo)) * dir;
        else if (sortField === 'categoria') r = nulosAlFinal(a.tipo_medicamento, b.tipo_medicamento, txt);
        else if (sortField === 'lab') r = nulosAlFinal(a.laboratorios?.nombre ?? null, b.laboratorios?.nombre ?? null, txt);
        else if (sortField === 'nombre') return txt(a.nombre, b.nombre) * dir;
        return r || txt(a.nombre, b.nombre);
    };
}

export async function fetchProductsList({
    search, page, pageSize, filterActivo, laboratorioId, categoria,
    filterNuevos, effectiveBids, sortField, sortDir,
}) {
    const idsGrandes = effectiveBids !== null && effectiveBids !== undefined && effectiveBids.length > MAX_IDS_EN_URL;
    const filtrar = (qb, { sinBids = false } = {}) => {
        if (filterActivo === 'activos') qb = qb.eq('activo', true);
        if (laboratorioId) qb = qb.eq('laboratorio_id', laboratorioId);
        if (categoria) qb = qb.eq('tipo_medicamento', categoria);
        if (filterNuevos) qb = qb.gte('created_at', filterNuevos);
        if (!sinBids && !idsGrandes && effectiveBids !== null && effectiveBids !== undefined) qb = qb.in('id', effectiveBids);
        return qb;
    };

    // Foco con muchos ids y sin búsqueda: tandas cortas, orden y página acá.
    if (idsGrandes && !search) {
        const tandas = [];
        for (let i = 0; i < effectiveBids.length; i += MAX_IDS_EN_URL) tandas.push(effectiveBids.slice(i, i + MAX_IDS_EN_URL));
        const res = await Promise.all(tandas.map((t) => filtrar(supabase.from('products').select(CATALOGO_SELECT).in('id', t), { sinBids: true })));
        const fallo = res.find((r) => r.error);
        if (fallo) return { data: null, count: 0, error: fallo.error, aproximado: false };
        const todas = res.flatMap((r) => r.data ?? []).sort(compararCatalogo(sortField, sortDir));
        return { data: todas.slice((page - 1) * pageSize, page * pageSize), count: todas.length, error: null, aproximado: false };
    }

    if (search) {
        // H27: los filtros de la pantalla van DENTRO de la búsqueda, antes del
        // tope de 1000. Antes se aplicaban acá sobre los 1000 primeros: «mg»
        // tiene 1,345 coincidencias y con el laboratorio MK la tabla mostraba
        // 65 de 96.
        const { ids, aproximado, topado, error } = await buscarIdsDeProducto(search, {
            limite: 1000, conPrincipioActivo: true, conLaboratorio: true,
            soloActivos: filterActivo === 'activos',
            laboratorioId: laboratorioId || null, categoria: categoria || null, creadoDesde: filterNuevos || null,
        });
        if (error) return { data: null, count: 0, error };
        // Con un foco, la búsqueda ya acota: se cruzan acá.
        const enFoco = effectiveBids !== null && effectiveBids !== undefined ? new Set(effectiveBids.map(String)) : null;
        const cruzados = enFoco ? ids.filter((id) => enFoco.has(String(id))) : ids;
        if (!cruzados.length) return { data: [], count: 0, error: null, aproximado, topado };

        // Orden por defecto + búsqueda = relevancia: la página sale de la
        // lista ya filtrada y viaja sólo la página.
        if (sortField === 'nombre' && sortDir === 'asc') {
            const pagina = cruzados.slice((page - 1) * pageSize, page * pageSize);
            if (!pagina.length) return { data: [], count: cruzados.length, error: null, aproximado, topado };
            const { data, error: e2 } = await supabase.from('products')
                .select(CATALOGO_SELECT).in('id', pagina);
            if (e2) return { data: null, count: 0, error: e2 };
            return { data: enElOrdenDe(data, pagina), count: cruzados.length, error: null, aproximado, topado };
        }

        // Otro orden: hasta 1000 ids no caben en una URL. Se piden en tandas,
        // se ordenan y se pagina acá (como el foco grande).
        const tandas = [];
        for (let i = 0; i < cruzados.length; i += MAX_IDS_EN_URL) tandas.push(cruzados.slice(i, i + MAX_IDS_EN_URL));
        const res = await Promise.all(tandas.map((t) => supabase.from('products').select(CATALOGO_SELECT).in('id', t)));
        const fallo = res.find((r) => r.error);
        if (fallo) return { data: null, count: 0, error: fallo.error, aproximado: false };
        const todas = res.flatMap((r) => r.data ?? []).sort(compararCatalogo(sortField, sortDir));
        return { data: todas.slice((page - 1) * pageSize, page * pageSize), count: todas.length, error: null, aproximado, topado };
    }

    let qb = supabase
        .from('products')
        .select(CATALOGO_SELECT, { count: 'exact' })
        .range((page - 1) * pageSize, page * pageSize - 1);
    qb = filtrar(qb);

    if (sortField === 'nombre')        qb = qb.order('nombre', { ascending: sortDir === 'asc' });
    else if (sortField === 'activo')   qb = qb.order('activo', { ascending: sortDir === 'asc' }).order('nombre');
    else if (sortField === 'categoria') qb = qb.order('tipo_medicamento', { ascending: sortDir === 'asc', nullsFirst: false }).order('nombre');
    else if (sortField === 'lab')      qb = qb.order('nombre', { referencedTable: 'laboratorios', ascending: sortDir === 'asc', nullsFirst: false }).order('nombre');
    else                               qb = qb.order('nombre');

    return { ...(await qb), aproximado: false };
}

// ── Datos derivados (changelog + margen) para un lote de IDs visibles ──────

export function fetchProductChangeAndMarginData(ids) {
    return Promise.all([
        supabase.from('product_precios_changelog').select('product_id').in('product_id', ids),
        supabase.from('products_changelog').select('product_id, campo, valor_anterior').in('product_id', ids),
        preciosConCosto(ids).then(r => ({ ...r, data: r.data && r.data.filter(p => Number(p.costo) > 0) })),
    ]);
}

/**
 * Las marcas de cada fila del catálogo (2026-10-15, mudado de `TabCatalogo`
 * para que la app las muestre igual): `{ cambiados: Set, margen: {id: peor},
 * perdidaEspecial: {id: Set<'premium'|'precio_7'>} }`. `camposMargen` = los
 * niveles de precio que mira el margen (sin precio_7 ni premium). Los cambios
 * de laboratorio sin valor anterior no cuentan (alta, no cambio). Lanza si
 * alguna lectura falla: decir «sin cambios» por una lectura que no llegó sería
 * mentir.
 */
export async function fetchIndicadoresDeCatalogo(ids, camposMargen, ocultos = new Set(['laboratorio_id'])) {
    if (!ids?.length) return { cambiados: new Set(), margen: {}, perdidaEspecial: {} };
    const [{ data: pc, error: e1 }, { data: prc, error: e2 }, { data: pp, error: e3 }] = await fetchProductChangeAndMarginData(ids);
    if (e1 || e2 || e3) throw e1 || e2 || e3;
    const visibles = (prc || []).filter((c) => !(ocultos.has(c.campo) && !c.valor_anterior));
    const cambiados = new Set([...(pc || []).map((c) => c.product_id), ...visibles.map((c) => c.product_id)]);
    const margen = {};
    const perdidaEspecial = {};
    for (const row of pp || []) {
        const w = worstMarginOf(row, camposMargen);
        if (w !== null && (margen[row.product_id] === undefined || w < margen[row.product_id])) margen[row.product_id] = w;
        for (const k of specialLossKeys(row)) {
            if (!perdidaEspecial[row.product_id]) perdidaEspecial[row.product_id] = new Set();
            perdidaEspecial[row.product_id].add(k);
        }
    }
    return { cambiados, margen, perdidaEspecial };
}

/** Los precios de un producto por presentación, sin costos: para quien sólo
 *  tiene que decir cuánto cuesta (la ficha del producto en el teléfono). */
export function fetchPreciosDelProducto(productId, columnas) {
    return supabase.from('product_precios')
        .select(`id_presentacion, activo, descripcion, factor, ${columnas}, presentaciones(tipo)`)
        .eq('product_id', productId)
        .order('activo', { ascending: false });
}

// ── Detalle expandido de un producto (prefetch + expand comparten la forma) ─

export function fetchProductDetail(productId, priceSelect, canSeeCosts) {
    return Promise.all([
        canSeeCosts
            ? preciosConCosto([productId], false)
            : supabase.from('product_precios').select(`id_presentacion, activo, descripcion, factor, ${priceSelect}, presentaciones(tipo)`).eq('product_id', productId).order('activo', { ascending: false }),
        supabase.from('product_precios_changelog').select('id_presentacion, campo, valor_anterior, valor_nuevo, detected_at').eq('product_id', productId).order('detected_at', { ascending: false }),
        supabase.from('products_changelog').select('campo, valor_anterior, valor_nuevo, detected_at').eq('product_id', productId).order('detected_at', { ascending: false }),
        supabase.from('product_active_principles').select('id, nombre, concentracion, orden').eq('product_id', productId).order('orden'),
        canSeeCosts
            ? supabase.from('purchase_receipt_items').select('cantidad, precio_unitario, purchase_receipts(fecha, proveedor)').eq('erp_product_id', productId).order('receipt_id', { ascending: false }).limit(60)
            : Promise.resolve({ data: [] }),
        // 7B.6 — serie histórica de precios vigentes (SCD2, distinto del
        // changelog campo-a-campo de arriba). product_precios_history ya
        // acumula una fila por corrida del sync aunque el precio no cambie
        // (write-churn preexistente, fuera de alcance tocar el sync acá) —
        // el dedupe de snapshots idénticos se hace en la UI, no en la query.
        // Con costo va por función: la columna no la lee `authenticated`.
        canSeeCosts
            ? supabase.rpc('get_historial_precios_con_costo', { p_product_id: productId })
            : supabase.from('product_precios_history')
                .select('id_presentacion, valid_from, vineta, descuento_1, vip, clinica, mayoreo, premium, precio_7, presentaciones(tipo)')
                .eq('product_id', productId)
                .order('id_presentacion', { ascending: true })
                .order('valid_from', { ascending: true }),
    ]);
}

/**
 * La fila de UN producto para su ficha: lo mismo que trae una fila del
 * catálogo (`CATALOGO_SELECT`) más si es perecedero. La ficha del teléfono no
 * pasa por la lista del catálogo, así que la pide sola.
 */
export function fetchFichaDeProducto(productId) {
    return supabase.from('products')
        .select(`${CATALOGO_SELECT}, perecedero, codigo_barras`)
        .eq('id', productId)
        .maybeSingle();
}

/** Las ubicaciones guardadas del producto en cada sala (vitrina/estante y bodega). */
export function fetchUbicacionesDeProducto(productId) {
    return supabase.from('product_locations')
        .select('branch_id, vitrina, estante, peldano, bodega_numero, bodega_peldano')
        .eq('product_id', productId);
}

/** El nombre de un producto, para la pantalla que llega con el id y nada más
 *  (un enlace o un aviso). `null` si no existe o si falla. */
export async function fetchNombreDeProducto(productId) {
    const { data, error } = await supabase.from('products').select('nombre').eq('id', productId).maybeSingle();
    if (error) { console.error('productos: fetchNombreDeProducto', error.message); return null; }
    return data?.nombre ?? null;
}

/** Los principios activos de un producto, en su orden (para editarlos). */
export async function fetchPrincipiosDeProducto(productId) {
    const { data, error } = await supabase.from('product_active_principles')
        .select('id, nombre, concentracion, orden').eq('product_id', productId).order('orden');
    if (error) throw error;
    return data ?? [];
}

// ── Las cuentas del catálogo, para el portal y el teléfono ─────────────────
// Vivían como bucles dentro de `TabCatalogo`. Se paginan solas (las dos fuentes
// pasan de 1000 filas) y devuelven los ids, que es lo que filtra la lista.

/** Los productos con alguna presentación en pérdida (<0 %) o con margen bajo (<15 %). */
export async function fetchIdsPorMargen(campos) {
    const perdida = new Set();
    const bajo = new Set();
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await fetchProductPreciosMarginPage(null, from);
        // H34: un error no es «cero en pérdida». Lanzar deja que la pantalla
        // diga que no se pudo contar en vez de mostrar 0.
        if (error) throw error;
        if (!data) break;
        for (const pp of data) {
            const w = worstMarginOf(pp, campos);
            if (w === null) continue;
            if (w < 0) perdida.add(pp.product_id);
            if (w < 15) bajo.add(pp.product_id);
        }
        if (data.length !== PAGE) break;
    }
    return { perdida, bajo };
}

/** Los productos con algún cambio (ficha o precio) desde `inicioIso`; sin los cambios ocultos. */
export async function fetchIdsModificadosDesde(inicioIso, ocultos = new Set(['laboratorio_id'])) {
    const ids = new Set();
    const PAGE = 1000;
    const recorrer = async (tabla) => {
        const esProd = tabla === 'products_changelog';
        for (let from = 0; ; from += PAGE) {
            const { data, error } = await fetchChangelogPage(tabla, esProd, inicioIso, from, PAGE);
            if (error) throw error;
            for (const r of /** @type {any[]} */ (data ?? [])) {
                if (esProd && ocultos.has(r.campo) && !r.valor_anterior) continue;
                ids.add(r.product_id);
            }
            if ((data ?? []).length !== PAGE) break;
        }
    };
    await Promise.all([recorrer('products_changelog'), recorrer('product_precios_changelog')]);
    return ids;
}

/**
 * Rentabilidad: los productos (unidad) cuya viñeta deja menos de 15 % sobre el
 * costo, o cuyo margen bajó 5 puntos o más en `dias`. Cada fila trae el antes
 * (del historial de precios, que guarda el costo desde el 2026-08-13). También
 * trae `sugerida`, que no se muestra: el Regular es el precio impreso en la
 * caja y no se propone subirlo. Sólo con `productos_ver_costos`.
 */
export async function fetchRentabilidad(dias = 60) {
    const { data, error } = await supabase.rpc('get_rentabilidad_json', { p_dias: dias });
    if (error) return { filas: [], error: error.message === 'FORBIDDEN' ? 'No tienes permiso para ver costos.' : error.message };
    return { filas: Array.isArray(data) ? data : [], error: null };
}
