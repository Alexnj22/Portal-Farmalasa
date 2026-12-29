import { useCallback, useEffect, useMemo, useState } from 'react';
import { leerHistoricos, leerSalasExtraDeMinMax } from '../data/historico';

const NINGUNA = [];

/**
 * Los históricos de sólo consulta, como opciones de un selector, y cuál está
 * elegido. Quién los ve lo decide la base: al resto le llega la lista vacía. `puede` sólo evita preguntar de más.
 */
export function useHistoricos(elegida, puede) {
    const [lista, setLista] = useState(NINGUNA);

    useEffect(() => {
        if (!puede) return undefined;
        let vivo = true;
        leerHistoricos().then(({ data, error }) => {
            if (error) console.error('No se pudo leer el histórico:', error.message);
            else if (vivo) setLista(data);
        });
        return () => { vivo = false; };
    }, [puede]);

    const historicos = puede ? lista : NINGUNA;
    const opciones = useMemo(() => historicos.map((s) => ({ value: String(s.id), label: s.nombre })), [historicos]);
    const historica = elegida ? historicos.find((s) => String(s.id) === String(elegida)) || null : null;
    return { opciones, historica };
}

/** El nombre de una sucursal según la lista que recibe la pantalla. */
export const nombreDeLaLista = (sucursales, id) =>
    (sucursales || []).find((b) => String(b.id) === String(id))?.name || `Sucursal ${id}`;

/** Igual, pero si la lista no lo trae, toma el del histórico. */
export function useNombreDeSucursal(sucursales, puede) {
    const { opciones } = useHistoricos(null, puede);
    return useCallback((id) => {
        const enLista = (sucursales || []).some((b) => String(b.id) === String(id) && b.name);
        return (!enLista && opciones.find((o) => o.value === String(id))?.label) || nombreDeLaLista(sucursales, id);
    }, [sucursales, opciones]);
}

/** Las sucursales de más que se revisan en Mín/Máx. Quién las ve lo decide la base. */
export function useSalasExtraDeMinMax(puede) {
    const [lista, setLista] = useState(NINGUNA);

    useEffect(() => {
        if (!puede) return undefined;
        let vivo = true;
        leerSalasExtraDeMinMax().then(({ data, error }) => {
            if (error) console.error('No se pudieron leer las otras sucursales:', error.message);
            else if (vivo) setLista(data || NINGUNA);
        });
        return () => { vivo = false; };
    }, [puede]);

    return puede ? lista : NINGUNA;
}
