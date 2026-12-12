import { supabase } from '../supabaseClient';

// ═══════════════════════════════════════════════════════════════════════════
// Reglas de dosis por principio activo, edad y peso (ola de la venta, 17;
// usuario 2026-12-12). Las escribe y valida el médico (cargos 24 y 22,
// `dosis_valida` en la base). SIN REGLA VALIDADA NO SE CALCULA: `calcularDosis`
// devuelve `calcula: false` con el motivo. Ninguna función lanza.
// ═══════════════════════════════════════════════════════════════════════════

export const UNIDADES_DE_DOSIS = ['tableta', 'capsula', 'ml', 'sobre', 'gota', 'supositorio', 'ampolla', 'aplicacion'];

/**
 * La dosis de un producto para una persona. `edadMeses` y `pesoKg`, los que
 * pida la regla. Devuelve `{ dosis, error }`; `dosis`: `{ calcula, motivo,
 * principio, regla_id, mg_toma, tomas_dia, cada_horas, mg_dia, dias, con_tope,
 * notas, unidad, unidades_toma, unidades_toma_exactas, unidades_tratamiento,
 * empaques }`. La toma va redondeada HACIA ABAJO a media unidad.
 */
export async function calcularDosis(productId, { edadMeses = null, pesoKg = null } = {}) {
    const { data, error } = await supabase.rpc('dosis_calcular', {
        p_product: Number(productId),
        p_edad_meses: edadMeses == null || edadMeses === '' ? null : Math.round(Number(edadMeses)),
        p_peso_kg: pesoKg == null || pesoKg === '' ? null : Number(pesoKg),
    });
    if (error) return { dosis: null, error: error.message };
    return { dosis: data, error: null };
}

/** Las reglas (de un principio activo o todas). El médico ve también borradores. `{ reglas, error }`. */
export async function listarReglasDeDosis(principio = null) {
    const { data, error } = await supabase.rpc('dosis_reglas_lista', { p_clave: principio || null });
    if (error) return { reglas: [], error: error.message };
    return { reglas: Array.isArray(data) ? data : [], error: null };
}

/**
 * Crear (`id` null) o corregir una regla. Sólo el médico. `validar: true` la
 * deja validada; corregir sin validar la vuelve a borrador. `{ id, error }`.
 */
export async function guardarReglaDeDosis(r) {
    const n = v => (v === '' || v == null ? null : Number(v));
    const { data, error } = await supabase.rpc('dosis_regla_guardar', {
        p_id: r.id ?? null, p_clave: r.principio, p_modo: r.modo, p_mg: n(r.mg),
        p_tomas_dia: n(r.tomasDia), p_dias: n(r.dias),
        p_edad_min_meses: n(r.edadMinMeses), p_edad_max_meses: n(r.edadMaxMeses),
        p_peso_min_kg: n(r.pesoMinKg), p_peso_max_kg: n(r.pesoMaxKg),
        p_max_toma_mg: n(r.maxTomaMg), p_max_dia_mg: n(r.maxDiaMg),
        p_molecula_ref: r.moleculaRef || null, p_notas: r.notas || null, p_validar: !!r.validar,
    });
    if (error) return { id: null, error: error.message };
    return { id: data, error: null };
}

/** Retira una regla (deja de calcularse). `{ error }`. */
export async function retirarReglaDeDosis(id) {
    const { error } = await supabase.rpc('dosis_regla_retirar', { p_id: Number(id) });
    return { error: error ? error.message : null };
}

/** El contenido de un producto (mg por unidad, unidades por empaque). Sólo el médico. `{ error }`. */
export async function guardarContenidoDeProducto(productId, { unidad, mgPorUnidad, unidadesPorEmpaque, validar = false }) {
    const { error } = await supabase.rpc('dosis_producto_guardar', {
        p_product: Number(productId), p_unidad: unidad, p_mg_por_unidad: Number(mgPorUnidad),
        p_unidades_por_empaque: Number(unidadesPorEmpaque), p_validar: !!validar,
    });
    return { error: error ? error.message : null };
}
