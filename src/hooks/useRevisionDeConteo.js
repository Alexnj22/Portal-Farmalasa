/**
 * El estado de revisar un conteo, el mismo en la app y en el portal. Se vuelve
 * a leer después de cada cambio y, mientras faltan ventas por leer, cada 20
 * segundos: se sigue vendiendo y algo puede volver a pedir recuento.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ponerMotivo, recontarProducto, revisionDelConteo } from '../data/conteoPorZonas';
import { fetchProductPresentacionesForConteo } from '../data/conteoInventario';
import { useStaffStore } from '../store/staffStore';
import { mensajeAmigable } from '../utils/errorMessages';
import { presentacionesParaContar } from '../utils/inventarioInicial';
import { esperandoVentas, loQueFalta, porAtenderEnOrden } from '../utils/revisionConteo';

const RELEER = 20000;

export function useRevisionDeConteo(conteoId) {
    const cerrarProductoRecuento = useStaffStore((s) => s.cerrarProductoRecuento);
    const [datos, setDatos] = useState(null);
    const [error, setError] = useState(null);
    const cargar = useCallback(async () => {
        const r = await revisionDelConteo(conteoId);
        if (r.error) setError(r.error); else { setError(null); setDatos(r.datos); }
        return r;
    }, [conteoId]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- lee de la base al abrir
    useEffect(() => { cargar(); }, [cargar]);
    const esperando = esperandoVentas(datos);
    useEffect(() => {
        if (!esperando) return undefined;
        const t = setInterval(cargar, RELEER);
        return () => clearInterval(t);
    }, [esperando, cargar]);

    /** Tras guardar se vuelve a leer: `quedan` es lo que sigue por atender (null si no se pudo leer). */
    const luego = useCallback(async (r) => {
        if (r.error) return r;
        const n = await cargar();
        return { ...r, quedan: n.error ? null : porAtenderEnOrden(n.datos?.por_atender) };
    }, [cargar]);
    const recontar = useCallback(async (fila, partes, nota) => luego(await recontarProducto(fila.item_id, partes, nota || null)), [luego]);
    const motivar = useCallback(async (filas, motivo, nota) => luego(await ponerMotivo(conteoId, filas.map((f) => f.item_id), motivo, nota || null)), [conteoId, luego]);
    /** Los lotes sin recontar del producto quedan en 0. */
    const cerrarProducto = useCallback(async (fila) => {
        try { await cerrarProductoRecuento(conteoId, fila.producto_id, !!fila.vencidos); } catch (e) { return { error: mensajeAmigable(e) }; }
        return luego({ error: null });
    }, [conteoId, cerrarProductoRecuento, luego]);

    const filas = useMemo(() => porAtenderEnOrden(datos?.por_atender), [datos]);
    const falta = useMemo(() => loQueFalta(datos), [datos]);
    return { datos, error, filas, falta, listo: !!datos?.puede_aprobar && !falta.length, cargar, recontar, motivar, cerrarProducto };
}

/** Cuántas unidades trae la presentación contada: sin eso no se puede guardar un precio. */
export function useFactorDePresentacion(fila) {
    const [r, setR] = useState({ clave: null, factor: null });
    const clave = fila ? `${fila.producto_id}|${fila.presentacion}` : null;
    useEffect(() => {
        if (!clave) return undefined;
        let vivo = true;
        const [producto, nombre] = [clave.slice(0, clave.indexOf('|')), clave.slice(clave.indexOf('|') + 1)];
        fetchProductPresentacionesForConteo(Number(producto)).then(({ data, error }) => {
            if (error) console.error('[revisión del conteo] presentaciones', error.message);
            const n = (t) => String(t ?? '').trim().toUpperCase();
            const iguales = presentacionesParaContar(data).filter((p) => n(p.label) === n(nombre));
            // Con dos contenidos distintos no se sabe de cuál es el precio.
            if (vivo) setR({ clave, factor: iguales.length === 1 ? iguales[0].factor : null });
        });
        return () => { vivo = false; };
    }, [clave]);
    return r.clave === clave ? r.factor : null;
}
