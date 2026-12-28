import { useCallback, useEffect, useState } from 'react';

/** Lee y guarda sólo la última respuesta: cambiar el filtro no mezcla dos. `reintentar` repite la lectura. */
export function useLectura(leer, deps) {
    const [estado, setEstado] = useState({ data: null, error: null, cargando: true });
    const [vuelta, setVuelta] = useState(0);
    const reintentar = useCallback(() => setVuelta((n) => n + 1), []);
    useEffect(() => {
        let vivo = true;
        setEstado((e) => ({ ...e, cargando: true })); // eslint-disable-line react-hooks/set-state-in-effect -- otro filtro, otra lectura
        leer().then(({ data, error }) => { if (vivo) setEstado({ data: error ? null : data, error, cargando: false }); });
        return () => { vivo = false; };
    }, [...deps, vuelta]); // eslint-disable-line react-hooks/exhaustive-deps -- las dependencias las da quien llama
    return { ...estado, reintentar };
}
