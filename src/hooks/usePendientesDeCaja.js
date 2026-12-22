import { useCallback, useEffect, useState } from 'react';
import { fetchPendientesDeCaja, fetchPuedeResolverCaja } from '../data/pendientesDeCaja';

const VACIO = [];

/**
 * Lo que frena la caja de una sucursal, y si esta persona puede resolverlo.
 * `recarga` es el tirón de la pantalla: al cambiar, se vuelve a leer. Una
 * lectura que falla no borra lo que se veía: se dice que no se pudo leer.
 */
export function usePendientesDeCaja(sala, recarga) {
    const [leido, setLeido] = useState({ sala: null, filas: VACIO, fallo: false });
    const [puede, setPuede] = useState(false);
    const [vez, setVez] = useState(0);

    useEffect(() => {
        let vivo = true;
        fetchPuedeResolverCaja().then((p) => { if (vivo) setPuede(p); });
        return () => { vivo = false; };
    }, []);

    const recargar = useCallback(() => setVez((n) => n + 1), []);
    useEffect(() => {
        if (!sala) return undefined;
        let vivo = true;
        fetchPendientesDeCaja(sala).then((r) => {
            if (!vivo) return;
            setLeido((antes) => ({
                sala,
                filas: r.ok ? r.filas : antes.sala === sala ? antes.filas : VACIO,
                fallo: !r.ok && r.instalada,
            }));
        });
        return () => { vivo = false; };
    }, [sala, recarga, vez]);

    const deEsta = leido.sala === sala;
    return { filas: deEsta ? leido.filas : VACIO, fallo: deEsta && leido.fallo, puede, recargar };
}
