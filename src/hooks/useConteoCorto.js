/** Lo que conviene contar hoy en una sucursal, igual en la app y en el portal. */
import { useCallback, useEffect, useState } from 'react';
import { conteoCortoSugerido } from '../data/conteoPorZonas';

export const TAMANOS_DE_CONTEO_CORTO = [10, 25, 50];

export function useConteoCorto(branchId, cuantos, activo) {
    const [leido, setLeido] = useState(null);      // { clave, productos, error }
    const [quitados, setQuitados] = useState([]);
    const [vuelta, setVuelta] = useState(0);
    const clave = activo && branchId ? `${branchId}|${cuantos}` : null;
    useEffect(() => {
        if (!clave) return undefined;
        let vivo = true;
        conteoCortoSugerido(Number(branchId), cuantos).then((r) => { if (vivo) setLeido({ clave, productos: r.datos ?? [], error: r.error ?? null }); });
        return () => { vivo = false; };
    }, [clave, branchId, cuantos, vuelta]);
    const deEsta = clave && leido?.clave === clave ? leido : null;
    const quitar = useCallback((id) => setQuitados((x) => [...x, `${branchId}|${id}`]), [branchId]);
    return {
        cargando: !!clave && !deEsta, error: deEsta?.error ?? null,
        productos: (deEsta?.productos ?? []).filter((p) => !quitados.includes(`${branchId}|${p.id}`)),
        quitar, intentar: () => { setLeido(null); setVuelta((n) => n + 1); },
    };
}
