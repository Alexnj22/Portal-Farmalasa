// Las dos lecturas del cambio de turno: los turnos de hoy al pedirlo, y cómo
// quedan los dos si se aprueba.
import { useCallback, useEffect, useState } from 'react';
import { fetchTurnosDelCambio, verCambioDeTurno } from '../data/requests';
import { mensajeAmigable } from '../utils/errorMessages';

function useLectura(clave, leer) {
    const [resultado, setResultado] = useState({ clave: null, data: null, sinLeer: false });
    const [vuelta, setVuelta] = useState(0);
    useEffect(() => {
        if (!clave) return undefined;
        let vivo = true;
        (async () => {
            let r;
            try { r = await leer(); } catch (error) { r = { data: null, error }; }
            if (!vivo) return;
            if (r.error) mensajeAmigable(r.error); // avisa a Soporte
            setResultado({ clave, data: r.error ? null : r.data, sinLeer: !!r.error });
        })();
        return () => { vivo = false; };
        // `leer` cambia en cada pintada; lo que manda es la clave.
    }, [clave, vuelta]); // eslint-disable-line react-hooks/exhaustive-deps
    const reintentar = useCallback(() => setVuelta((n) => n + 1), []);
    const vigente = !!clave && resultado.clave === clave;
    return { data: vigente ? resultado.data : null, sinLeer: vigente && resultado.sinLeer, leyendo: !!clave && !vigente, reintentar };
}

/** El turno de los dos en la fecha elegida, de SU semana: `{ propio, companero }`. */
export function useTurnosDelCambio({ empleadoId, companeroId, fecha, turnos }) {
    const clave = empleadoId && companeroId && fecha ? `${empleadoId}|${companeroId}|${fecha}` : null;
    return useLectura(clave, () => fetchTurnosDelCambio(empleadoId, companeroId, fecha, turnos));
}

/**
 * Cómo quedan los dos si se aprueba. Sólo mientras está pendiente.
 * `onPuede`: avisa si se puede aprobar, para apagar el botón. Sin respuesta
 * (cargando o sin leer) se queda en que sí: la base vuelve a decidir.
 */
export function useVistaDelCambio(req, onPuede) {
    const clave = req?.type === 'SHIFT_CHANGE' && req.status === 'PENDING' ? String(req.id) : null;
    const vista = useLectura(clave, () => verCambioDeTurno(req.id));
    const puede = /** @type {any} */ (vista.data)?.puede !== false;
    useEffect(() => { onPuede?.(puede); }, [puede]); // eslint-disable-line react-hooks/exhaustive-deps
    return vista;
}
