import { useCallback, useEffect, useRef, useState } from 'react';
import { useStaffStore } from '../store/staffStore';
import { mensajeAmigable } from '../utils/errorMessages';
import { useRefrescoEnVivo } from './useRefrescoEnVivo';

const CADA = 30_000;
const COMPLETA_CADA = 5 * 60_000;
const ESPERA_MAXIMA = 5 * 60_000;
const DIAS = 2; // alcanza para el turno que cruza la noche

/**
 * Las marcas de asistencia al día, para el Monitor del portal y el de la app.
 *
 * Cada 30 s pide sólo las que entraron desde la última lectura; cada 5 minutos
 * relee los dos días, que es como se ve una marca corregida o borrada. Con la
 * pantalla oculta (o `activo: false`) no pide nada, y si falla espera el doble
 * cada vez, hasta 5 minutos.
 *
 * `alDia`: cuándo fue la última lectura buena. `refrescar()`: relee ya, completo.
 */
export function useMarcasEnVivo({ activo = true } = {}) {
    const releer = useStaffStore((s) => s.loadAttendanceLastDays);
    const nuevas = useStaffStore((s) => s.leerMarcasNuevas);
    const [alDia, setAlDia] = useState(null);
    const [fallas, setFallas] = useState(0);
    const fallasRef = useRef(0);
    const completaRef = useRef(0);
    const enCurso = useRef(null);

    const leer = useCallback(async (completa) => {
        const ok = await (completa ? releer(DIAS, { releer: true }) : nuevas(DIAS));
        if (ok === false) {
            // A Soporte, sólo la primera de una racha: no un aviso por vuelta.
            if (!fallasRef.current) mensajeAmigable(new Error('No se pudieron leer las marcas del Monitor'));
            fallasRef.current += 1;
        } else {
            fallasRef.current = 0;
            if (completa) completaRef.current = Date.now();
            setAlDia(new Date());
        }
        setFallas(fallasRef.current);
    }, [releer, nuevas]);

    // Una a la vez: la que llega tarde no puede pisar a una más nueva.
    const refrescar = useCallback(async () => {
        await enCurso.current;
        enCurso.current = leer(true);
        await enCurso.current;
        enCurso.current = null;
    }, [leer]);
    const vuelta = useCallback(async () => {
        if (enCurso.current) return;
        enCurso.current = leer(Date.now() - completaRef.current >= COMPLETA_CADA);
        await enCurso.current;
        enCurso.current = null;
    }, [leer]);

    useEffect(() => { refrescar(); }, [refrescar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial
    useRefrescoEnVivo(vuelta, { ms: Math.min(CADA * 2 ** fallas, ESPERA_MAXIMA), activo });

    return { alDia, sinLeer: fallas > 0, refrescar };
}

export default useMarcasEnVivo;
