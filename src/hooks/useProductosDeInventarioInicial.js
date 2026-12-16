import { useCallback, useEffect, useState } from 'react';
import { buscarParaInventarioInicial } from '../data/inventarioInicial';
import { useTextoRebotado } from './useBusqueda';

const MINIMO = 2;

/**
 * Los productos que coinciden MIENTRAS se escribe, para el inventario inicial
 * (2026-12-15, usuario: «al escribir debe sugerir»). `resultado` es
 * `{ texto, porCodigo, porNombre, aproximado, error }` o null; mientras llega
 * el siguiente se conserva el anterior, y `buscando` dice que falta.
 * `reintentar()` vuelve a buscar lo mismo, para cuando regresa la señal.
 * Sólo sugiere: elegir solo un código leído lo decide la pantalla con Enter.
 */
export function useProductosDeInventarioInicial(texto) {
    const limpio = String(texto ?? '').trim();
    const q = useTextoRebotado(limpio);
    const [resultado, setResultado] = useState(null);
    const [vuelta, setVuelta] = useState(0);
    const reintentar = useCallback(() => { setResultado(null); setVuelta((v) => v + 1); }, []);
    useEffect(() => {
        if (q.length < MINIMO) return undefined;
        let vivo = true;
        buscarParaInventarioInicial(q).then((r) => { if (vivo) setResultado({ texto: q, ...r }); });
        return () => { vivo = false; };
    }, [q, vuelta]);
    if (limpio.length < MINIMO) return { resultado: null, buscando: false, reintentar };
    return { resultado, buscando: resultado?.texto !== limpio, reintentar };
}

/** Las filas de un resultado, sin repetir: primero las del código. */
export const filasDeResultado = (r) => (!r ? []
    : [...r.porCodigo, ...r.porNombre.filter((p) => !r.porCodigo.some((c) => c.id === p.id))]);
