// Fotos de productos (2026-10-30): una cola común para completar la foto y el
// principio activo del catálogo. Medido ese día: de 4,382 productos activos,
// 4,362 sin foto y 3,632 sin principio activo.
//
// Todo va por funciones de la base y no por `.update()` sobre `products`: el
// módulo `fotos_productos` deja escribir SÓLO la foto y los principios, y abrir
// la policy de UPDATE de `products` le habría dado la ficha entera (precios,
// categoría…). `guardar_carga_producto` comprueba el permiso y toca esas dos.
import { supabase } from '../supabaseClient';
import { anotar } from './audit';
import { buscarIdsDeProducto } from './busquedaProductos';
import { fetchAllRows } from '../utils/supabaseUtils';
import { claveDePrincipio, normalizarPrincipio } from '../utils/concentracion';
import { PRINCIPIO_PRESETS } from '../utils/edicionDeProducto';

/** Qué se le pide a la cola: lo que falta. */
export const FALTAS = ['cualquiera', 'foto', 'principio'];

/**
 * Los productos por completar, los que más se venden primero. Los que otra
 * persona está trabajando (hace menos de 15 minutos) no salen.
 * Con `ids` (la búsqueda) devuelve esos, estén completos o no.
 */
export async function fetchColaDeCarga({ falta = 'cualquiera', ids = null, limite = 40 } = {}) {
    const { data, error } = await supabase.rpc('cola_carga_productos', {
        p_falta: falta,
        p_ids: ids,
        p_limite: limite,
    });
    if (error) throw error;
    return /** @type {any[]} */ (data || []);
}

/** Buscar por nombre, principio activo o código de barras, para corregir uno puntual. */
export async function buscarParaCarga(texto) {
    const { ids, error } = await buscarIdsDeProducto(texto, { limite: 30, conPrincipioActivo: true, conLaboratorio: true });
    if (error) throw error;
    if (!ids.length) return [];
    return fetchColaDeCarga({ ids, limite: ids.length });
}

/**
 * Tomar el producto que se abrió: así nadie más lo trabaja a la vez.
 * Devuelve `{ ok, tomado_por }`; `ok: false` = lo tiene otra persona.
 */
export async function tomarProducto(productId) {
    const { data, error } = await supabase.rpc('tomar_producto_para_carga', { p_product_id: Number(productId) });
    if (error) throw error;
    return /** @type {{ ok: boolean, tomado_por?: string }} */ (data);
}

/**
 * Quita el margen blanco de la foto recién subida (la app de empleados no puede
 * leer los píxeles; el portal ya recorta al subir). Nunca lanza: si falla, la
 * foto queda como se subió. Devuelve la dirección vigente o null.
 */
export async function recortarFotoProducto(productId) {
    try {
        const { data, error } = await supabase.functions.invoke('recortar-foto-producto', { body: { id: Number(productId) } });
        if (error || !data?.ok) return null;
        return data.foto_url ?? null;
    } catch {
        return null;
    }
}

/**
 * Guardar la foto y/o los principios. Un `null` deja ese dato como está.
 * `principios` es `{ rows, text }` de `principiosParaGuardar`.
 */
export async function guardarCarga(productId, { fotoUrl = null, principios = null } = {}, contexto = {}) {
    const { data, error } = await supabase.rpc('guardar_carga_producto', {
        p_product_id: Number(productId),
        p_foto_url: fotoUrl,
        p_filas: principios
            ? principios.rows.map((r, i) => ({ nombre: r.nombre, concentracion: r.concentracion ?? null, orden: r.orden ?? i }))
            : null,
        p_texto: principios ? (principios.text || null) : null,
    });
    if (error) throw error;
    if (fotoUrl) anotar('PRODUCTO_FOTO_CAMBIADA', productId, { origen: 'fotos_productos', ...contexto });
    if (principios) anotar('UPDATE_PRODUCT_PRINCIPLES', productId, { origen: 'fotos_productos', count: principios.rows.length, ...contexto });
    return data;
}

/**
 * Lo último que se completó, el más reciente primero: para volver a abrir uno
 * y corregirlo. Un producto sale una vez (su cambio más reciente), con quién y
 * cuándo. Lee 500 filas del registro —tope deliberado, bajo el techo de 1000—:
 * alcanza de sobra para los 60 productos distintos que se muestran.
 */
export async function fetchRecientesDeCarga({ limite = 60 } = {}) {
    const { data, error } = await supabase.from('producto_carga_log')
        .select('product_id, employee_id, created_at')
        .order('created_at', { ascending: false })
        .limit(500);
    if (error) throw error;
    const ultimo = new Map();
    for (const r of data || []) {
        if (!ultimo.has(r.product_id)) ultimo.set(r.product_id, r);
        if (ultimo.size >= limite) break;
    }
    if (!ultimo.size) return [];
    const filas = await fetchColaDeCarga({ ids: [...ultimo.keys()], limite: ultimo.size });
    const porId = new Map(filas.map((f) => [f.id, f]));
    return [...ultimo.values()]
        .filter((r) => porId.has(r.product_id))
        .map((r) => ({ ...porId.get(r.product_id), hecho_por: r.employee_id, hecho_el: r.created_at }));
}

/**
 * Revisar lo completado (2026-12-07): los que falta confirmar, primero los de
 * más halo (2026-12-08) y después el último guardado, ya con su ficha. Un producto vuelve a salir si alguien lo
 * guarda de nuevo después de confirmarlo. `saltar` = los que se dejaron para
 * después en esta visita.
 */
export async function fetchColaDeRevision({ limite = 30, saltar = [] } = {}) {
    const { data, error } = await supabase.rpc('cola_revision_carga', {
        p_limite: limite,
        p_saltar: saltar.length ? saltar.map(Number) : null,
    });
    if (error) throw error;
    const r = /** @type {{ pendientes: number, confirmados: number, ids: number[] }} */ (data);
    const filas = r.ids?.length ? await fetchColaDeCarga({ ids: r.ids, limite: r.ids.length }) : [];
    // El orden lo decide la base (más halo primero); la ficha llega en otro orden.
    const orden = new Map((r.ids || []).map((id, i) => [Number(id), i]));
    filas.sort((a, b) => (orden.get(Number(a.id)) ?? 0) - (orden.get(Number(b.id)) ?? 0));
    return { pendientes: r.pendientes ?? 0, confirmados: r.confirmados ?? 0, filas };
}

/**
 * Anota cuánto halo claro tiene la foto recién guardada (0 a 1), para que la
 * revisión muestre primero las peores. No lanza: si falla, la foto ya quedó
 * guardada y sólo se pierde el orden.
 */
export async function anotarMedidaDeFoto(productId, fotoUrl, halo) {
    if (!fotoUrl || !Number.isFinite(halo)) return;
    const { error } = await supabase.rpc('medir_foto_producto', {
        p_product_id: Number(productId), p_foto_url: fotoUrl, p_halo: Math.min(1, Math.max(0, halo)),
    });
    if (error) console.warn('anotarMedidaDeFoto', error);
}

/** «Se ve bien»: confirma el producto tal como quedó. */
export async function confirmarRevision(productId, contexto = {}) {
    const { error } = await supabase.rpc('revisar_carga_producto', { p_product_id: Number(productId) });
    if (error) throw error;
    anotar('PRODUCTO_CARGA_REVISADA', productId, { origen: 'fotos_productos', ...contexto });
}

/**
 * Los otros productos activos con el MISMO principio activo escrito: lo que el
 * portal y la app de clientes ofrecen como alternativa. Al revisar se ve si la
 * molécula quedó agrupada con lo que corresponde. Tope deliberado de 8.
 */
export async function fetchMismoPrincipio(productId, principioActivo) {
    const texto = (principioActivo || '').trim();
    if (!texto || PRINCIPIO_PRESETS.includes(texto)) return { filas: [], total: 0 };
    const { data, error, count } = await supabase.from('products')
        .select('id, nombre, foto_url', { count: 'exact' })
        .eq('activo', true).eq('principio_activo', texto).neq('id', Number(productId))
        .order('nombre').limit(8);
    if (error) throw error;
    return { filas: data || [], total: count ?? (data || []).length };
}

/** Cuánto falta y cuánto hizo cada persona hoy y en los últimos 7 días. */
export async function fetchResumenDeCarga() {
    const { data, error } = await supabase.rpc('resumen_carga_productos');
    if (error) throw error;
    return /** @type {any} */ (data);
}

/**
 * Los principios que ya existen en el catálogo, uno por molécula: para elegir
 * de la lista en vez de escribir una variante nueva («ACETAMINOFEN» al lado de
 * «ACETAMINOFÉN»). De cada grupo que sólo difiere en tildes o mayúsculas gana
 * la forma más usada. Son ~1,100 filas: se pagina (el techo de 1000).
 */
export async function fetchNombresDePrincipios() {
    const filas = await fetchAllRows(() => supabase.from('product_active_principles').select('nombre').order('id'));
    if (!filas) throw new Error('No se pudo leer la lista de principios activos.');
    const grupos = new Map();
    for (const { nombre } of filas) {
        const n = normalizarPrincipio(nombre);
        if (!n || PRINCIPIO_PRESETS.includes(nombre)) continue;
        const k = claveDePrincipio(n);
        const g = grupos.get(k) || new Map();
        g.set(n, (g.get(n) || 0) + 1);
        grupos.set(k, g);
    }
    return [...grupos.values()]
        .map((g) => [...g.entries()].sort((a, b) => b[1] - a[1])[0][0])
        .sort((a, b) => a.localeCompare(b, 'es'));
}
