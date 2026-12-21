import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDestinoDeSalida, fetchSalidasSinConfirmar } from '../data/bolsas';
import {
    guardarSalidaSinConfirmar, leerSalidaSinConfirmar, olvidarSalidaSinConfirmar, unirPendientes,
} from '../utils/salidaSinConfirmar';
import { useRefrescoEnVivo } from './useRefrescoEnVivo';

const VACIO = [];

/**
 * Las salidas que la caja no ha confirmado en una sucursal (D2/D4, 2026-12-21).
 *
 * Quien confirma es el SERVIDOR, solo y cada minuto. La pantalla lee cómo va,
 * cada 30 s mientras quede alguna, y las ve desde cualquier equipo de la
 * sucursal, no sólo desde el que la anotó.
 *
 * La copia del equipo sigue haciendo falta para dos cosas que la base no tiene:
 * la salida que nunca llegó al servidor, y lo que se necesita para imprimir su
 * papel cuando se confirme. Por eso, si la del equipo ya no está entre las
 * pendientes, se pregunta en qué quedó (`fetchDestinoDeSalida`) y sólo con esa
 * respuesta se olvida. Si no se pudo leer, no se olvida nada.
 *
 * `alResolver(destino, registro)` avisa una sola vez en qué quedó la del equipo.
 * `pausa` mientras se manda algo: si no, la lectura y el envío resolverían la
 * misma salida a la vez y el vale saldría dos veces.
 */
export function useSalidasSinConfirmar(sala, { activo = true, pausa = false, alResolver = null } = {}) {
    const [leido, setLeido] = useState({ sala: null, filas: VACIO, fallo: false });
    const [local, setLocal] = useState(null);
    const alResolverRef = useRef(alResolver);
    const pausaRef = useRef(pausa);
    const salaRef = useRef(sala);
    useEffect(() => { alResolverRef.current = alResolver; }, [alResolver]);
    useEffect(() => { pausaRef.current = pausa; }, [pausa]);
    useEffect(() => { salaRef.current = sala; }, [sala]);

    const guardar = useCallback((registro) => {
        guardarSalidaSinConfirmar(sala, registro);
        setLocal(registro);
    }, [sala]);
    const olvidar = useCallback(() => {
        olvidarSalidaSinConfirmar(sala);
        setLocal(null);
    }, [sala]);

    const releer = useCallback(async () => {
        if (sala == null) return;
        const r = await fetchSalidasSinConfirmar(sala);
        if (salaRef.current !== sala) return;
        // Una lectura fallida no es «no hay»: se queda lo último que se supo.
        setLeido((a) => ({ sala, filas: r.ok ? r.filas : a.sala === sala ? a.filas : VACIO, fallo: !r.ok }));
        const mia = leerSalidaSinConfirmar(sala);
        if (!r.ok || !mia || r.filas.some((f) => f.clave_envio === mia.clave)) return;
        const destino = await fetchDestinoDeSalida(mia.clave);
        if (!['confirmada', 'no_salio', 'anulada'].includes(destino.estado)) return;
        if (pausaRef.current || salaRef.current !== sala || leerSalidaSinConfirmar(sala)?.clave !== mia.clave) return;
        olvidarSalidaSinConfirmar(sala);
        setLocal(null);
        alResolverRef.current?.(destino, mia);
    }, [sala]);

    useEffect(() => {
        if (!activo || sala == null) return;
        setLocal(leerSalidaSinConfirmar(sala)); // eslint-disable-line react-hooks/set-state-in-effect -- lo guardado en el equipo, al abrir
        releer();
    }, [activo, sala, releer]);

    const pendientes = unirPendientes(local, leido.sala === sala ? leido.filas : VACIO);
    const porConfirmar = pendientes.some((p) => p.estado === 'sin_confirmar');
    const fallo = leido.sala === sala && leido.fallo;
    // Si la lectura falló se vuelve a intentar sola: puede haber una de otro equipo.
    useRefrescoEnVivo(releer, { ms: 30_000, activo: activo && !pausa && (porConfirmar || fallo) });

    return { pendientes, bloquea: porConfirmar, fallo, guardar, olvidar, releer };
}
