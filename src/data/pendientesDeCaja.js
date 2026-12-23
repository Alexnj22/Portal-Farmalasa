import { supabase } from '../supabaseClient';

/**
 * El dinero que se mandó a la caja y no se sabe cómo terminó (2026-12-21).
 *
 * El juez es la base (`caja_dinero_sin_confirmar`): es el mismo que frena el
 * corte y el cierre del día, así que lo que esta lista muestra es exactamente
 * lo que frena.
 *
 * Nunca lanza. `ok: false` = no se pudo leer; `instalada: false` = la función
 * todavía no está en esta base, y ahí la pantalla no tiene nada que decir.
 */
export async function fetchPendientesDeCaja(sala) {
    try {
        const { data, error } = await supabase.rpc('caja_dinero_sin_confirmar', { p_branch_id: Number(sala) });
        if (error) {
            if (error.code === 'PGRST202') return { ok: false, instalada: false, filas: [] };
            console.error('[fetchPendientesDeCaja]', error.message);
            return { ok: false, instalada: true, filas: [] };
        }
        return { ok: true, instalada: true, filas: Array.isArray(data) ? data : [] };
    } catch (e) {
        console.error('[fetchPendientesDeCaja]', e);
        return { ok: false, instalada: true, filas: [] };
    }
}

/**
 * ¿Esta persona puede resolver a mano? Lo decide la base.
 * `null` = no se pudo saber, que no es lo mismo que «no».
 * @returns {Promise<boolean|null>}
 */
export async function fetchPuedeResolverCaja() {
    try {
        const { data, error } = await supabase.rpc('caja_puede_resolver');
        if (error) {
            if (error.code !== 'PGRST202') console.error('[fetchPuedeResolverCaja]', error.message);
            return null;
        }
        return data === true;
    } catch (e) {
        console.error('[fetchPuedeResolverCaja]', e);
        return null;
    }
}

// Los códigos que la base lanza viajan dentro del mensaje.
const CODIGOS = ['PERMISSION_DENIED', 'MOTIVO_CORTO', 'DECISION_INVALIDA', 'NO_PENDIENTE', 'TODAVIA_NO', 'ANOTAR_EN_CREDITOS'];

/* Sólo un «no» escrito por la función es un rechazo. Todo lo demás —la red, el
 * tiempo agotado de la plataforma, que contesta JSON sin `ok`— deja sin saber si
 * alcanzó a guardarse. Repetirlo es seguro: el servidor devuelve lo mismo. */
const NO_SE_SABE = { ok: false, codigo: 'NO_SE_SABE', error: '' };

async function porLaBase({ clase, id, decision, motivo }) {
    const { data, error } = /** @type {any} */ (await supabase.rpc('caja_resolver_pendiente', {
        p_clase: clase, p_id: String(id), p_decision: decision, p_motivo: motivo,
    }));
    if (!error) return data?.ok === true ? data : NO_SE_SABE;
    const codigo = CODIGOS.find((c) => String(error.message).includes(c));
    if (codigo) return { ok: false, codigo, error: '' };
    console.error('[resolverPendienteDeCaja]', error.message);
    return NO_SE_SABE;
}

async function porCreditos(body) {
    const { data, error } = await supabase.functions.invoke('creditos-erp', { body });
    let cuerpo = data;
    if (error) {
        try { cuerpo = await error.context?.json?.(); } catch { cuerpo = null; }
    }
    if (!error && cuerpo?.ok === true) return cuerpo;
    return cuerpo?.ok === false ? { codigo: null, ...cuerpo } : NO_SE_SABE;
}

/**
 * Resolver uno a mano. Los abonos a crédito van por `creditos-erp`, que mira la
 * caja antes de anotar; lo demás, por la base. Nunca lanza.
 * @returns {Promise<{ok: boolean, codigo?: string|null, error?: string, queda?: string, aviso?: string,
 *   credito?: string, abono?: string, abonos?: object[], dudosos?: object[], faltan?: object[],
 *   encontrados?: object[]}>}
 */
export async function resolverPendienteDeCaja({ clase, id, decision, motivo, abonos = [], revisado = false }) {
    try {
        if (clase === 'cobro_credito') {
            return await porCreditos({
                accion: 'resolver_envio', clave: String(id), decision, motivo,
                ...(decision === 'entro' ? { abonos } : {}), ...(revisado ? { revisado: true } : {}),
            });
        }
        if (clase === 'abonos_mostrador') {
            return await porCreditos({
                accion: 'resolver_abonos_mostrador', id: String(id), motivo, ...(abonos.length ? { abonos } : {}),
            });
        }
        return await porLaBase({ clase, id, decision, motivo });
    } catch (e) {
        console.error('[resolverPendienteDeCaja]', e);
        return NO_SE_SABE;
    }
}
