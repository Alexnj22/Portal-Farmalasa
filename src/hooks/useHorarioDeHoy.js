import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchHorariosDeFarmacias } from '../data/horarios';
import { hoySV } from '../utils/fecha';
import { conHorarioDelDia } from '../utils/sucursales';
import { useRecargarAlVolver } from './useRecargarAlVolver';

/**
 * El horario que cada farmacia tiene HOY, según los días especiales y los turnos
 * publicados (2026-12-23). Devuelve una función que recibe la sucursal y la
 * regresa con el día de hoy corregido, para `abiertaAhora` y `horarioDeHoy`, y
 * con `proximosDias` (hoy y los seis que siguen) para la ficha.
 *
 * Mientras carga, o si la lectura falla, la sucursal sale con su semanal.
 */
export function useHorarioDeHoy(sucursales) {
    const fecha = hoySV();
    const hayFarmacias = (sucursales || []).some((b) => b && (b.type || 'FARMACIA') === 'FARMACIA');
    const [leido, setLeido] = useState({ fecha: null, horarios: new Map() });

    const leer = useCallback(async () => (
        hayFarmacias ? { fecha, horarios: await fetchHorariosDeFarmacias(fecha) } : null
    ), [hayFarmacias, fecha]);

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
        .map((b) => {
            const dias = leido.horarios.get(Number(b.id));
            const hoy = dias.find((d) => d.fecha === fecha);
            return [b, { ...conHorarioDelDia(b, fecha, hoy?.abre ? hoy : null), proximosDias: dias }];
        })), [leido, fecha, sucursales]);
    return useCallback((branch) => corregidas.get(branch) ?? branch, [corregidas]);
}
