import { useCallback, useEffect, useRef, useState } from 'react';
import { anotar } from '../data/audit';
import { fetchDestinoDeSalida, fetchSalidasSinConfirmar } from '../data/bolsas';
import {
    apartarParaRevisar, esDeOtroDia, guardarSalidaSinConfirmar, leerPorRevisar, leerSalidaSinConfirmar, olvidarSalidaSinConfirmar,
    quitarPorRevisar, unirPendientes,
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
 * Una del equipo que es de OTRO día y que la base no tiene no se manda más:
 * entraría en la caja de hoy. Queda para revisar, no frena, y `quitar` la saca de
 * la lista dejando el rastro en la bitácora.
 *
 * `alResolver(destino, registro)` avisa una sola vez en qué quedó la del equipo.
 * `pausa` mientras se manda algo: si no, la lectura y el envío resolverían la
 * misma salida a la vez y el vale saldría dos veces.
 */
export function useSalidasSinConfirmar(sala, { activo = true, pausa = false, alResolver = null } = {}) {
    const [leido, setLeido] = useState({ sala: null, filas: VACIO, fallo: false });
    const [local, setLocal] = useState(null);
    const [porRevisar, setPorRevisar] = useState(VACIO);
    // La que el equipo no dejó guardar: vive sólo mientras la pantalla siga abierta.
    const [sinGuardar, setSinGuardar] = useState(null);
    const enMemoria = useRef(null);
    const alResolverRef = useRef(alResolver);
    const pausaRef = useRef(pausa);
    const salaRef = useRef(sala);
    useEffect(() => { alResolverRef.current = alResolver; }, [alResolver]);
    useEffect(() => { pausaRef.current = pausa; }, [pausa]);
    useEffect(() => { salaRef.current = sala; }, [sala]);

    const guardar = useCallback((registro) => {
        const quedo = guardarSalidaSinConfirmar(sala, registro);
        enMemoria.current = quedo ? null : { sala, registro };
        setSinGuardar(quedo ? null : registro.clave);
        setLocal(registro);
    }, [sala]);
    const leerMia = useCallback(() => leerSalidaSinConfirmar(sala)
        ?? (enMemoria.current?.sala === sala ? enMemoria.current.registro : null), [sala]);
    const olvidar = useCallback(() => {
        olvidarSalidaSinConfirmar(sala);
        enMemoria.current = null;
        setSinGuardar(null);
        setLocal(null);
    }, [sala]);
    /** La que la caja rechazó por ser de otro día: deja de frenar y queda para revisar. */
    const apartar = useCallback((registro) => {
        if (!apartarParaRevisar(sala, registro)) return false;
        olvidar();
        setPorRevisar(leerPorRevisar(sala));
        return true;
    }, [sala, olvidar]);
    /** «Ya la revisé»: sólo la que ya no se puede mandar, y nunca sin rastro. */
    const quitar = useCallback(async (p) => {
        const reg = p?.registro;
        if (!reg || p.enElServidor || p.estado !== 'dia_cerrado') return false;
        const anotado = await anotar('SALIDA_SIN_CONFIRMAR_QUITADA', reg.clave, {
            sala, dia: reg.dia ?? null, monto: reg.monto, motivo: reg.etiqueta ?? null,
            boleta: reg.caja?.boleta ?? null, bolsa: p.folio ?? null,
        });
        if (!anotado || !quitarPorRevisar(sala, reg.clave)) return false;
        setPorRevisar(leerPorRevisar(sala));
        return true;
    }, [sala]);

    const releer = useCallback(async () => {
        if (sala == null) return;
        const r = await fetchSalidasSinConfirmar(sala);
        if (salaRef.current !== sala) return;
        // Una lectura fallida no es «no hay»: se queda lo último que se supo.
        setLeido((a) => ({ sala, filas: r.ok ? r.filas : a.sala === sala ? a.filas : VACIO, fallo: !r.ok }));
        const mia = leerMia();
        if (!r.ok || !mia || r.filas.some((f) => f.clave_envio === mia.clave)) return;
        const destino = await fetchDestinoDeSalida(mia.clave);
        if (destino.estado === 'no_esta' && esDeOtroDia(mia)) {
            if (salaRef.current !== sala || leerMia()?.clave !== mia.clave || !apartar(mia)) return;
            return;
        }
        if (!['confirmada', 'no_salio', 'anulada'].includes(destino.estado)) return;
        if (pausaRef.current || salaRef.current !== sala || leerMia()?.clave !== mia.clave) return;
        olvidar();
        alResolverRef.current?.(destino, mia);
    }, [sala, leerMia, olvidar, apartar]);

    useEffect(() => {
        if (!activo || sala == null) return;
        setLocal(leerMia()); // eslint-disable-line react-hooks/set-state-in-effect -- lo guardado en el equipo, al abrir
        setPorRevisar(leerPorRevisar(sala));
        releer();
    }, [activo, sala, releer, leerMia]);

    const pendientes = unirPendientes(local, leido.sala === sala ? leido.filas : VACIO, porRevisar);
    const porConfirmar = pendientes.some((p) => p.estado === 'sin_confirmar');
    const fallo = leido.sala === sala && leido.fallo;
    // Si la lectura falló se vuelve a intentar sola: puede haber una de otro equipo.
    useRefrescoEnVivo(releer, { ms: 30_000, activo: activo && !pausa && (porConfirmar || fallo) });

    return { pendientes, bloquea: porConfirmar, fallo, noSeGuardo: !!local && sinGuardar === local.clave, guardar, olvidar, apartar, quitar, releer };
}
