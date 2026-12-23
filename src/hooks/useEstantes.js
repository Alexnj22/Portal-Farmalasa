/** Los estantes de una sucursal, igual en la app y en el portal. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { estantesDeLaSucursal, guardarEstantes } from '../data/conteoPorZonas';
import { useStaffStore } from '../store/staffStore';
import { estanteParaGuardar } from '../utils/estantes';

export function useEstantes(branchId) {
    const [leido, setLeido] = useState(null);   // { branchId, estantes, error }
    const [guardando, setGuardando] = useState(false);
    const vigente = useRef(branchId);
    useEffect(() => { vigente.current = branchId; }, [branchId]);

    const cargar = useCallback(async () => {
        if (!branchId) return;
        const r = await estantesDeLaSucursal(branchId);
        // Se cambió de sucursal mientras contestaba.
        if (vigente.current !== branchId) return;
        setLeido((x) => ({ branchId, estantes: r.error ? (x?.branchId === branchId ? x.estantes : null) : r.datos ?? [], error: r.error ?? null }));
    }, [branchId]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- lee de la base al abrir; el estado cambia cuando contesta
    useEffect(() => { cargar(); }, [cargar]);

    /** Agrega o cambia UNO: `{ error }`. La base devuelve la lista completa. */
    const guardar = useCallback(async (estante, cambio = {}) => {
        setGuardando(true);
        const fila = estanteParaGuardar(estante, cambio);
        const r = await guardarEstantes(branchId, [fila]);
        setGuardando(false);
        if (r.error) return { error: r.error };
        if (vigente.current === branchId) setLeido({ branchId, estantes: r.datos ?? [], error: null });
        useStaffStore.getState().appendAuditLog('ESTANTE_GUARDADO', String(estante.id ?? branchId), {
            timeline_title: estante.id ? 'Estante cambiado' : 'Estante agregado', dimension: 'OPERATIVE',
            new_value: `${fila.zona} · ${fila.nombre}${fila.activa ? '' : ' (sin usar)'}`,
        });
        return { error: null };
    }, [branchId]);

    const deEsta = leido?.branchId === branchId ? leido : null;
    return { estantes: deEsta?.estantes ?? null, error: deEsta?.error ?? null, guardando, cargar, guardar };
}
