import { useCallback, useEffect, useState } from 'react';
import { apagarSucursal, leerAjustesDeSucursal, reintentarSucursal } from '../data/ajustesDeSucursal';

const cuantos = (n, uno, varios) => (n > 0 ? `${n} ${n === 1 ? uno : varios}` : null);

/** Lo que le falta a una sucursal, una frase por cosa. */
export function pendientesDeSucursal(s) {
    return [
        s.estado === 'pendiente' ? 'No se terminó de preparar.' : null,
        s.faltan_datos?.length ? `Falta: ${s.faltan_datos.join(', ')}.` : null,
        cuantos(s.minmax_por_publicar, 'producto con Mín/Máx por publicar.', 'productos con Mín/Máx por publicar.'),
        cuantos(s.diferencias, 'producto no coincide con el conteo. Avisa a Soporte.', 'productos no coinciden con el conteo. Avisa a Soporte.'),
        cuantos(s.bodega_aparte, 'producto por revisar en el Mín/Máx de Bodega.', 'productos por revisar en el Mín/Máx de Bodega.'),
    ].filter(Boolean);
}

/** El estado en una palabra y su tono (`success`, `warning`, `neutral`). */
export function estadoDeSucursal(s) {
    if (s.estado === 'pendiente') return { texto: 'Pendiente', tono: 'warning' };
    if (s.estado === 'apagada') return { texto: 'Apagada', tono: 'neutral' };
    return s.existencia_lista_at ? { texto: 'Recibe pedidos', tono: 'success' } : { texto: 'Cargando existencia', tono: 'warning' };
}

/** Lo que hace su primer botón: `texto` es el rótulo y `listo`, lo que se dice al terminar. */
export const accionDeSucursal = (s) => (s.estado === 'apagada'
    ? { texto: 'Encender', listo: 'La sucursal quedó encendida.' }
    : { texto: 'Reintentar', listo: 'La sucursal quedó preparada.' });

/** Sólo las que ya tienen algo que ver o que cambiar. */
export function useAjustesDeSucursal(puede) {
    const [filas, setFilas] = useState(/** @type {any[]} */ ([]));
    const [error, setError] = useState(/** @type {string | null} */ (null));
    const [ocupada, setOcupada] = useState(/** @type {number | null} */ (null));

    const cargar = useCallback(async () => {
        const r = await leerAjustesDeSucursal();
        setError(r.error);
        if (!r.error) setFilas(r.data.filter((s) => s.estado !== 'esperando'));
    }, []);
    useEffect(() => { if (puede) Promise.resolve().then(cargar); }, [puede, cargar]);

    const hacer = useCallback(async (branchId, accion) => {
        setOcupada(branchId);
        const r = await accion();
        await cargar();
        setOcupada(null);
        return r;
    }, [cargar]);
    const reintentar = useCallback((id) => hacer(id, () => reintentarSucursal(id)), [hacer]);
    const apagar = useCallback((id, motivo) => hacer(id, () => apagarSucursal(id, motivo)), [hacer]);

    return { filas: puede ? filas : [], error: puede ? error : null, ocupada, cargar, reintentar, apagar };
}
