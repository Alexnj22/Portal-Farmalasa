import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDiasConDiferencia, leerDiferencias } from '../data/cortes';
import { conEstados, unirResoluciones } from '../utils/diferenciasDeCaja';

/* Desde cuándo hay cortes capturados. Antes no existe nada que mirar. */
export const DIFERENCIAS_DESDE = '2026-08-14';

/**
 * Los días con diferencia de TODO el historial, con su estado.
 *
 * No sigue al período de la pantalla, y es a propósito: una diferencia sin
 * resolver o con saldo sigue siendo trabajo pendiente aunque sea de hace un
 * mes — la misma regla que ya tiene el aviso de las diferencias sin resolver
 * (migración `una_diferencia_sin_resolver_no_depende_de_las_fechas_de_la_pantalla`).
 * Todo el historial cuesta 65 ms en la base.
 *
 * `hasta` llega desde afuera (la fecha de hoy en El Salvador) para que la
 * lógica no dependa del reloj del equipo.
 *
 * Son dos lecturas y hacen falta las DOS: sin los días no se sabe qué falta
 * resolver, y sin las resoluciones no se sabe qué falta cobrar o anotar. Si una
 * falla, `error` lo dice y no se entrega nada: con la mitad de los datos la
 * pantalla dejaría resolver o anotar otra vez lo que ya está hecho.
 * `leido` separa «todavía no se ha leído» de «se leyó y no hay».
 */
export default function useDiasConDiferencia({ activo, hasta }) {
    const [dias, setDias] = useState([]);
    const [resoluciones, setResoluciones] = useState([]);
    const [cargando, setCargando] = useState(false);
    const [error, setError] = useState(null);
    const [errorResoluciones, setErrorResoluciones] = useState(null);
    const [leido, setLeido] = useState(false);
    // Abrir la pantalla y volver a ella piden a la vez: gana la última.
    const lectura = useRef(0);

    const cargar = useCallback(async () => {
        if (!activo || !hasta) return;
        const esta = ++lectura.current;
        setCargando(true);
        const [r, d] = await Promise.all([
            fetchDiasConDiferencia({ desde: DIFERENCIAS_DESDE, hasta }),
            leerDiferencias({ desde: DIFERENCIAS_DESDE, hasta }),
        ]);
        if (esta !== lectura.current) return;
        const fallo = r.error || d.error;
        setError(fallo);
        setErrorResoluciones(d.error);
        setResoluciones(fallo ? [] : d.filas);
        setDias(fallo ? [] : conEstados(unirResoluciones(r.dias, d.filas)));
        setLeido(true);
        setCargando(false);
    }, [activo, hasta]);

    useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga al abrir la pestaña

    return { dias, resoluciones, cargando, error, errorResoluciones, leido, recargar: cargar };
}
