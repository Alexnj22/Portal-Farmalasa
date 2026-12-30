// En qué va la carga de un inventario inicial aprobado. Se vuelve a leer sola
// mientras siga: cada 20 segundos, que es más que lo que tarda un producto. Si una
// lectura falla de paso, espera cada vez más y a la sexta se detiene; con cualquier
// otro error (sin permiso, por ejemplo) no vuelve a preguntar.
import { useEffect, useState } from 'react';
import { cargaDeInventarioInicial } from '../data/inventarioInicial';

const CADA = 20000;
const FALLAS = 6;

/** `conteoId` null: no hay nada que mirar. Devuelve el avance o null. */
export function useCargaDeInventarioInicial(conteoId) {
    const [visto, setVisto] = useState({ de: null, avance: null });
    useEffect(() => {
        if (!conteoId) return undefined;
        let vivo = true, reloj = null, fallas = 0;
        const leer = async () => {
            const { avance, error, dePaso } = await cargaDeInventarioInicial(conteoId);
            if (!vivo) return;
            // Si una lectura falla, queda lo último que se supo.
            if (error) {
                fallas += 1;
                if (dePaso && fallas < FALLAS) reloj = setTimeout(leer, CADA * 2 ** (fallas - 1));
                return;
            }
            fallas = 0;
            setVisto({ de: conteoId, avance });
            if (avance?.sigue) reloj = setTimeout(leer, CADA);
        };
        leer();
        return () => { vivo = false; clearTimeout(reloj); };
    }, [conteoId]);
    return visto.de === conteoId ? visto.avance : null;
}
