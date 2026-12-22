import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// Reportar un error de un producto (ola de la venta, 12; 2026-12-12).
//
// Desde la venta, cualquiera reporta que la foto, el precio, la presentación,
// el nombre, el código o la categoría de un producto están mal. Le llega a
// toda Bodega (cargos 12, 14, 15) y a los 4 de administración; cualquiera de
// ellos lo corrige o lo descarta, y quien lo reportó recibe la respuesta. La
// tabla `producto_errores_reportados` sólo se escribe por estas funciones.
// Ninguna lanza: devuelven `{ ..., error }`.
// ═══════════════════════════════════════════════════════════════════════════

/** Lo que se puede reportar, en el orden del formulario. El `value` es el dato. */
export const TIPOS_DE_ERROR = Object.freeze([
    { value: 'foto', label: 'Foto' },
    { value: 'precio', label: 'Precio' },
    { value: 'presentacion', label: 'Presentación' },
    { value: 'nombre', label: 'Nombre' },
    { value: 'codigo', label: 'Código' },
    { value: 'categoria', label: 'Categoría' },
    { value: 'otro', label: 'Otro' },
]);

/**
 * Reporta un error. Devuelve `{ id, repetido, avisados, error }`: `repetido`
 * dice que ya había un reporte abierto tuyo de lo mismo (no se vuelve a avisar).
 */
export async function reportarErrorProducto({ productoId, tipo, detalle, branchId = null }) {
    const { data, error } = /** @type {{ data: { id?: string|number, repetido?: boolean, avisados?: number } | null, error: any }} */ (
        await supabase.rpc('reportar_error_producto', {
        p_product: Number(productoId), p_tipo: tipo, p_detalle: detalle,
        p_branch: Number(branchId) > 0 ? Number(branchId) : null,
    }));
    if (error) return { id: null, repetido: false, avisados: 0, error: error.message };
    return { id: data?.id ?? null, repetido: !!data?.repetido, avisados: Number(data?.avisados ?? 0), error: null };
}

/** Corrige o descarta (con motivo) un reporte. Devuelve `{ ok, error }`. */
export async function responderErrorProducto(id, estado, respuesta = null) {
    const { error } = await supabase.rpc('responder_error_producto', {
        p_id: Number(id), p_estado: estado, p_respuesta: respuesta,
    });
    return { ok: !error, error: error?.message ?? null };
}

/**
 * Los reportes: quien atiende ve todos; los demás, los suyos. `estado`:
 * 'pendiente' (por defecto), otro, o null para todos. Devuelve `{ reportes, error }`.
 */
export async function listarErroresProducto({ estado = 'pendiente', productoId = null, dias = 60 } = {}) {
    const { data, error } = await supabase.rpc('errores_producto_lista', {
        p_estado: estado, p_product: Number(productoId) > 0 ? Number(productoId) : null, p_dias: dias,
    });
    if (error) return { reportes: [], error: error.message };
    return { reportes: Array.isArray(data) ? data : [], error: null };
}
