/** «Confirmar precios por lote» de una sucursal, igual en la app y en el portal. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { contestarPrecioDeLote, devolverPrecioDeLote, preciosPorConfirmar, resolverPrecioDeLote } from '../data/conteoPorZonas';
import { fetchBranchIdsConInventario } from '../data/conteoInventario';
import { filtrarPorConfirmar } from '../utils/preciosPorConfirmar';

/** Las sucursales que se pueden elegir: la propia, o todas las que llevan inventario (una oficina no). */
export function useSucursalesConLotes(branches, propia, soloLaSuya) {
    const [conInventario, setConInventario] = useState(null);
    useEffect(() => {
        if (soloLaSuya) return;
        fetchBranchIdsConInventario().then(({ data, error: e }) => {
            if (e) console.error('[precios por lote] sucursales', e); else setConInventario(new Set((data || []).map((r) => String(r.branch_id))));
        });
    }, [soloLaSuya]);
    return useMemo(() => (branches ?? []).filter((b) => (soloLaSuya ? String(b.id) === String(propia) : !conInventario || conInventario.has(String(b.id)))), [branches, propia, soloLaSuya, conInventario]);
}

export function usePreciosPorConfirmar(branchId, texto = '', textoDeConfirmados = '') {
    const [leido, setLeido] = useState(null);   // { branchId, datos, error }
    const [guardando, setGuardando] = useState(null);   // el lote que se está guardando
    const vigente = useRef(branchId);
    useEffect(() => { vigente.current = branchId; }, [branchId]);

    const cargar = useCallback(async () => {
        if (!branchId) return;
        const r = await preciosPorConfirmar(branchId);
        // Se cambió de sucursal mientras contestaba.
        if (vigente.current !== branchId) return;
        setLeido((x) => ({ branchId, datos: r.error ? (x?.branchId === branchId ? x.datos : null) : r.datos, error: r.error ?? null }));
    }, [branchId]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- lee de la base al abrir; el estado cambia cuando contesta
    useEffect(() => { cargar(); }, [cargar]);

    const guardar = useCallback(async (loteId, accion) => {
        setGuardando(loteId);
        const r = await accion();
        setGuardando(null);
        // También con error: puede que otra persona ya lo haya contestado.
        await cargar();
        return r.error ? { error: r.error } : { estado: /** @type {any} */ (r.datos)?.estado, error: null };
    }, [cargar]);
    const contestar = useCallback((loteId, precio, nota = null) => guardar(loteId, () => contestarPrecioDeLote(loteId, precio, nota)), [guardar]);
    const resolver = useCallback((loteId, precio = null) => guardar(loteId, () => resolverPrecioDeLote(loteId, precio)), [guardar]);
    const devolver = useCallback((loteId, precio, motivo) => guardar(loteId, () => devolverPrecioDeLote(loteId, precio, motivo)), [guardar]);

    const datos = leido?.branchId === branchId ? leido.datos : null;
    const pendientes = useMemo(() => filtrarPorConfirmar(datos?.pendientes, texto), [datos, texto]);
    const confirmados = useMemo(() => filtrarPorConfirmar(datos?.confirmados, textoDeConfirmados), [datos, textoDeConfirmados]);
    return { datos, pendientes, confirmados, error: leido?.branchId === branchId ? leido.error : null, guardando, cargar, contestar, resolver, devolver };
}
