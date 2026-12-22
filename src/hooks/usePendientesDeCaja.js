import { useCallback, useEffect, useState } from 'react';
import { fetchPendientesDeCaja, fetchPuedeResolverCaja } from '../data/pendientesDeCaja';

const VACIO = [];

/**
 * Lo que frena la caja de una sucursal, y si esta persona puede resolverlo.
 * `recarga` es el tirón de la pantalla: al cambiar, se vuelve a leer. Una
 * lectura que falla no borra lo que se veía: se dice que no se pudo leer.
 */
export function usePendientesDeCaja(sala, recarga) {
    const [leido, setLeido] = useState({ sala: null, filas: VACIO, fallo: false, lecturas: 0 });
    const [puede, setPuede] = useState(null); // null = no se sabe
    const [vez, setVez] = useState(0);

    const recargar = useCallback(() => setVez((n) => n + 1), []);
    useEffect(() => {
        if (!sala) return undefined;
        let vivo = true;
        // El permiso se lee cada vez con la lista: si falló, la siguiente lo corrige.
        Promise.all([fetchPendientesDeCaja(sala), fetchPuedeResolverCaja()]).then(([r, p]) => {
            if (!vivo) return;
            if (p !== null) setPuede(p);
            setLeido((antes) => ({
                sala,
                filas: r.ok ? r.filas : antes.sala === sala ? antes.filas : VACIO,
                fallo: !r.ok && r.instalada,
                lecturas: antes.lecturas + 1,
            }));
        });
        return () => { vivo = false; };
    }, [sala, recarga, vez]);

    const deEsta = leido.sala === sala;
    return { filas: deEsta ? leido.filas : VACIO, fallo: deEsta && leido.fallo, puede, recargar, lecturas: leido.lecturas };
}
