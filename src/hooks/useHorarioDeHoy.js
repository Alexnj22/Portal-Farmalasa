import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchHorariosDelDia } from '../data/horarios';
import { hoySV } from '../utils/fecha';
import { conHorarioDelDia } from '../utils/sucursales';
import { useRecargarAlVolver } from './useRecargarAlVolver';

/**
 * El horario que cada farmacia tiene HOY, con los días especiales y los
 * feriados (2026-12-23). Devuelve una función que recibe la sucursal y la
 * regresa con el día de hoy corregido, para `abiertaAhora` y `horarioDeHoy`.
 *
 * Mientras carga, o si la lectura falla, la sucursal sale con su semanal.
 */
export function useHorarioDeHoy(sucursales) {
    const fecha = hoySV();
    const ids = useMemo(() => (sucursales || [])
        .filter((b) => b && (b.type || 'FARMACIA') === 'FARMACIA').map((b) => Number(b.id)).sort((a, b) => a - b).join(','), [sucursales]);
    const [leido, setLeido] = useState({ fecha: null, horarios: new Map() });

    const leer = useCallback(async () => {
        if (!ids) return null;
        return { fecha, horarios: await fetchHorariosDelDia(ids.split(',').map(Number), fecha) };
    }, [ids, fecha]);

    useEffect(() => {
        let vivo = true;
        leer().then((r) => { if (vivo && r) setLeido(r); })
            .catch((e) => console.warn('horario de hoy:', e?.message));
        return () => { vivo = false; };
    }, [leer]);

    useRecargarAlVolver(() => {
        leer().then((r) => { if (r) setLeido(r); }).catch((e) => console.warn('horario de hoy:', e?.message));
    });

    // Una sola copia por sucursal mientras nada cambie: las tarjetas van con `memo`.
    const corregidas = useMemo(() => new Map((leido.fecha === fecha ? sucursales || [] : [])
        .filter((b) => leido.horarios.has(Number(b?.id)))
        .map((b) => [b, conHorarioDelDia(b, fecha, leido.horarios.get(Number(b.id)))])), [leido, fecha, sucursales]);
    return useCallback((branch) => corregidas.get(branch) ?? branch, [corregidas]);
}
