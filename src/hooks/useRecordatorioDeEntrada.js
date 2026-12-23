import { useCallback, useEffect, useState } from 'react';
import { fetchRecordatorioDeEntrada } from '../data/preventas';

/**
 * Lo que la pantalla de venta le dice a quien la abre sin marcar su entrada
 * (2026-12-23): `{ mensaje, frena }` o `null`. Quién, cuándo y si frena lo
 * decide la base (`mi_recordatorio_de_entrada`). Es una ayuda: si no se puede
 * leer, se vende igual, y la base vuelve a mirar al enviar.
 * `vuelta` la vuelve a pedir; `releer` es el «Ya marqué» de la pantalla.
 */
export default function useRecordatorioDeEntrada(empleadoId, vuelta = 0) {
    const [leido, setLeido] = useState(/** @type {{ de: any, dice: { mensaje: string, frena: boolean } | null }} */ ({ de: null, dice: null }));
    const [otra, setOtra] = useState(0);
    useEffect(() => {
        if (!empleadoId) return undefined;
        let vivo = true;
        fetchRecordatorioDeEntrada().then((dice) => { if (vivo) setLeido({ de: empleadoId, dice }); });
        return () => { vivo = false; };
    }, [empleadoId, vuelta, otra]);
    const releer = useCallback(() => setOtra((n) => n + 1), []);
    // El de otra persona no se muestra a quien acaba de entrar.
    return { recordatorio: leido.de === empleadoId ? leido.dice : null, releer };
}
