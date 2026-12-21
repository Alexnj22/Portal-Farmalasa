/**
 * Familias de productos (medicamento → familia → variante → empaque). El
 * empaque es el producto de siempre; la familia lo agrupa con sus hermanos
 * para calcular y enviar por la familia (etapa B). Etapa A: proponer,
 * confirmar y mantener las familias, sin cambiar ningún cálculo.
 *
 * Contrato: migración `20261219152836_familias_base`. Ver = permiso
 * `productos`; escribir = `productos_editar_datos` (Compras y la
 * administración). `producto_reemplazo_anotar` también lo puede `cargar_compra`.
 *
 * Las lecturas devuelven `{ data, error }`; las escrituras `{ ok, problemas }`
 * y nunca lanzan: `problemas` son textos listos para mostrar.
 */
import { supabase } from '../supabaseClient';

const SIN_PERMISO = 'No tienes permiso para cambiar las familias.';
const SIN_PERMISO_VER = 'No tienes permiso para ver las familias.';

function textoDeError(error, ver) {
    if (!error) return null;
    if (error.code === '42501' || /FORBIDDEN/.test(error.message || '')) return ver ? SIN_PERMISO_VER : SIN_PERMISO;
    return 'No se pudo completar. Intenta de nuevo.';
}

async function leer(fn, args) {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) {
        console.error(`[familias] ${fn}:`, error.message);
        return { data: null, error: textoDeError(error, true) };
    }
    return { data, error: null };
}

async function escribir(fn, args) {
    try {
        const { data, error } = await supabase.rpc(fn, args);
        if (error) {
            console.error(`[familias] ${fn}:`, error.message);
            return { ok: false, problemas: [textoDeError(error, false)] };
        }
        return { ...data, ok: data?.ok === true, problemas: data?.problemas ?? [] };
    } catch (e) {
        console.error(`[familias] ${fn}:`, e?.message ?? e);
        return { ok: false, problemas: ['No se pudo completar. Intenta de nuevo.'] };
    }
}

/**
 * Grupos que parecen la misma familia (mismo laboratorio, mismo nombre sin el
 * tamaño, misma unidad). No escribe.
 * @returns {Promise<{ data: Array<{ clave: string, nombre: string, laboratorio_id: number, laboratorio: string|null,
 *   unidad_base: string, unidad_rotulo: string, mezcla_antibiotico: boolean,
 *   productos: Array<{ product_id: number, nombre: string, numero: number, unidades_base_sugerido: number,
 *     precio: number|null, regulado: boolean, antibiotico: boolean }> }>|null, error: string|null }>}
 */
export const leerPropuestasDeFamilias = () => leer('familia_propuestas');

/**
 * Las familias confirmadas.
 * @returns {Promise<{ data: Array<{ id: number, nombre: string, unidad_base: string, estado: 'confirmada'|'pausada',
 *   laboratorio: string|null, confirmada_at: string, confirmada_por_nombre: string|null,
 *   productos: Array<{ product_id: number, nombre: string, unidades_base: number, activo: boolean }> }>|null, error: string|null }>}
 */
export const leerFamilias = () => leer('familias_lista');

/**
 * La familia de un producto, con el precio por unidad base de cada hermano y
 * si está fuera de línea (± `precio_tolerancia` sobre la mediana).
 * @param {number} productId
 */
export const leerFamiliaDeProducto = (productId) => leer('familia_de_producto', { p_product_id: productId });

/** Empaques de una familia confirmada sin existencia en toda la red. Sólo la lista: nada se desactiva solo. */
export const leerParaDesactivar = () => leer('familia_para_desactivar');

/**
 * Modo observar (etapa B): por familia y sucursal, lo que pediría la familia
 * al lado de lo que el pedido de hoy les manda a sus empaques. Sólo lectura: el
 * pedido no cambia. `sucursales` son `erp_sucursal_id`; sin ellas, todas.
 * Devuelve `{ modo, familias: [...] }` (no una lista suelta).
 * Cada fila de `familias`: { familia_id, nombre, unidad_base, erp_sucursal_id, existencia_base,
 * min_base, max_base, velocidad_base, pediria_base, pedido_hoy_base,
 * empaques: [{ product_id, nombre, unidades_base, existencia, pedido_hoy }] }.
 * Pesa como un pedido entero: se pide al abrir, no en cada render.
 */
export const leerFamiliasEnPedido = (sucursales = null) =>
    leer('familia_pedido_observar', { p_sucursal_ids: sucursales });

/**
 * Confirma una familia. Sin esta llamada nada se une.
 * @param {{ nombre: string, unidadBase: string, productos: Array<{ product_id: number, unidades_base: number }>,
 *   laboratorioId?: number|null, clave?: string|null }} f  `clave` si viene de una propuesta.
 * @returns {Promise<{ ok: boolean, problemas: string[], familia_id?: number }>}
 */
export const confirmarFamilia = ({ nombre, unidadBase, productos, laboratorioId = null, clave = null }) =>
    escribir('familia_confirmar', {
        p_nombre: nombre, p_unidad_base: unidadBase, p_productos: productos,
        p_laboratorio_id: laboratorioId, p_clave: clave,
    });

/** La propuesta no vuelve a salir. */
export const descartarPropuesta = (clave) => escribir('familia_descartar_propuesta', { p_clave: clave });

/** Agrega un producto a una familia que ya existe. */
export const agregarAFamilia = (familiaId, productId, unidadesBase, origen = 'a_mano') =>
    escribir('familia_agregar', { p_familia: familiaId, p_product_id: productId, p_unidades_base: unidadesBase, p_origen: origen });

/** Saca un producto de su familia. Si quedan menos de dos, la familia queda pausada. */
export const separarDeFamilia = (productId) => escribir('familia_separar', { p_product_id: productId });

/** Cambia cuántas unidades base trae un producto. Puede devolver `sin_cambio: true`. */
export const cambiarUnidadesBase = (productId, unidadesBase) =>
    escribir('familia_cambiar_unidades', { p_product_id: productId, p_unidades_base: unidadesBase });

/** Pausa o reanuda una familia. @param {'confirmada'|'pausada'} estado */
export const cambiarEstadoDeFamilia = (familiaId, estado) =>
    escribir('familia_estado', { p_familia: familiaId, p_estado: estado });

/**
 * «Es nuevo»: el producto nuevo reemplaza al viejo. Si el viejo está en una
 * familia, `unidadesBase` es obligatorio y el nuevo entra a ella.
 * @returns {Promise<{ ok: boolean, problemas: string[], familia_id?: number|null }>}
 */
export const anotarReemplazo = (nuevoId, viejoId, unidadesBase = null) =>
    escribir('producto_reemplazo_anotar', { p_nuevo: nuevoId, p_viejo: viejoId, p_unidades_base: unidadesBase });
