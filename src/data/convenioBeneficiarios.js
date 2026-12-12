import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// Beneficiarios de un convenio (ola de la venta, 5; 2026-12-12).
//
// En la Diócesis la receta viene a nombre de un beneficiario (normalmente un
// niño) de la persona del convenio. Se guarda una vez, ligado a esa persona y
// a ese convenio, y la próxima venta lo ofrece para elegirlo. La tabla
// `convenio_beneficiarios` sólo se escribe por estas funciones; la venta lo
// manda con `enviarPreventaDirecta({ …, beneficiarioId })`. Ninguna lanza.
// ═══════════════════════════════════════════════════════════════════════════

/** Los beneficiarios de una persona en un convenio. Devuelve `{ beneficiarios, error }`. */
export async function listarBeneficiarios({ branchId, convenioId, titularId }) {
    const { data, error } = await supabase.rpc('convenio_beneficiarios_de', {
        p_branch: Number(branchId), p_convenio: Number(convenioId), p_titular: Number(titularId),
    });
    if (error) return { beneficiarios: [], error: error.message };
    return { beneficiarios: Array.isArray(data) ? data : [], error: null };
}

/**
 * Agrega un beneficiario con el nombre como viene en la receta. Si ya estaba
 * (mismo nombre, sin importar tildes ni mayúsculas), devuelve ese con
 * `nuevo: false`. Devuelve `{ beneficiario, error }`.
 */
export async function agregarBeneficiario({ branchId, convenioId, titularId, nombre, fechaNacimiento = null }) {
    const { data, error } = await supabase.rpc('convenio_beneficiario_agregar', {
        p_branch: Number(branchId), p_convenio: Number(convenioId), p_titular: Number(titularId),
        p_nombre: nombre, p_fecha_nacimiento: fechaNacimiento || null,
    });
    if (error) return { beneficiario: null, error: error.message };
    return { beneficiario: data ?? null, error: null };
}
