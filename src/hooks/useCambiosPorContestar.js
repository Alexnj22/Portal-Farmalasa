// El número de «Mis solicitudes»: los cambios de turno que esperan la respuesta
// de uno. Sin él, una vez abierto el aviso nada lo recordaba.
import { useCallback, useEffect, useState } from 'react';
import { escuchar } from '@plataforma/eventos';
import { contarCambiosPorContestar } from '../data/requests';

export function useCambiosPorContestar(miId) {
    const [cuantos, setCuantos] = useState(0);
    const contar = useCallback(async () => {
        if (!miId) return;
        const n = await contarCambiosPorContestar(miId);
        if (n !== null) setCuantos(n);
    }, [miId]);
    useEffect(() => {
        contar(); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial de datos
        return escuchar('requests-updated', contar);
    }, [contar]);
    return { cuantos, contar };
}
