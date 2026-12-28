import { useEffect, useMemo, useState } from 'react';
import { leerHistoricos } from '../data/historico';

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
