import { useEffect, useState } from 'react';

/** Lee y guarda sólo la última respuesta: cambiar el filtro no mezcla dos. */
export function useLectura(leer, deps) {
    const [estado, setEstado] = useState({ data: null, error: null, cargando: true });
    useEffect(() => {
        let vivo = true;
        setEstado((e) => ({ ...e, cargando: true })); // eslint-disable-line react-hooks/set-state-in-effect -- otro filtro, otra lectura
        leer().then(({ data, error }) => { if (vivo) setEstado({ data: error ? null : data, error, cargando: false }); });
        return () => { vivo = false; };
    }, deps); // eslint-disable-line react-hooks/exhaustive-deps -- las dependencias las da quien llama
    return estado;
}
