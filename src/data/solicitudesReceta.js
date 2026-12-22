import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// Solicitar receta (ola de la venta, 9; 2026-12-12).
//
// Quien vende le pide una receta a la médico consultante: le llega al cargo
// Medico Consultante con aviso y push. Ella (o su supervisor, o administración)
// la atiende o la rechaza, y quien la pidió recibe la respuesta. La tabla
// `solicitudes_receta` sólo se escribe por estas funciones. Ninguna lanza:
// devuelven `{ ..., error }`.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Pide una receta. `productos`: [{ producto_id, cantidad }] (de 1 a 30).
 * Devuelve `{ id, avisados, error }`: `avisados` es cuántas personas del cargo
 * la recibieron (0 = nadie con ese cargo activo).
 */
export async function solicitarReceta({ branchId, customerId = null, productos, nota = null }) {
    const { data, error } = /** @type {{ data: { id?: string|number, avisados?: number } | null, error: any }} */ (
        await supabase.rpc('solicitar_receta', {
        p_branch: Number(branchId),
        p_customer: Number(customerId) > 0 ? Number(customerId) : null,
        p_productos: (productos ?? []).map((p) => ({
            producto_id: Number(p.producto_id ?? p.productoId),
            cantidad: Math.max(1, Math.trunc(Number(p.cantidad) || 1)),
        })),
        p_nota: nota,
    }));
    if (error) return { id: null, avisados: 0, error: error.message };
    return { id: data?.id ?? null, avisados: Number(data?.avisados ?? 0), error: null };
}

/**
 * Responde una solicitud: 'atendida' o 'rechazada' (con motivo) la médico
 * consultante; 'cancelada' quien la pidió. Devuelve `{ ok, error }`.
 */
export async function responderSolicitudReceta(id, estado, respuesta = null) {
    const { error } = await supabase.rpc('responder_solicitud_receta', {
        p_id: Number(id), p_estado: estado, p_respuesta: respuesta,
    });
    return { ok: !error, error: error?.message ?? null };
}

/**
 * Las solicitudes. Quien atiende ve todas (o las de `branchId`); los demás,
 * sólo con `branchId`. `estado`: 'pendiente' (por defecto), otro, o null para
 * todas; `dias`: hacia atrás (30). Devuelve `{ solicitudes, error }`.
 */
export async function listarSolicitudesReceta({ estado = 'pendiente', branchId = null, dias = 30 } = {}) {
    const { data, error } = await supabase.rpc('solicitudes_receta_lista', {
        p_estado: estado, p_branch: Number(branchId) > 0 ? Number(branchId) : null, p_dias: dias,
    });
    if (error) return { solicitudes: [], error: error.message };
    return { solicitudes: Array.isArray(data) ? data : [], error: null };
}
