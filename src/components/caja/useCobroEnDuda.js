import { useCallback, useEffect, useRef, useState } from 'react';
import { estadoDelCobro } from '@nucleo/data/preventas';
import { casoDelCobro, casoDelEstado } from '@nucleo/utils/enQueQuedoElCobro';

const CADA_MS = 15_000;
// El último toque de cada venta que quedó sin respuesta. Sobrevive a cerrar la
// venta y abrirla otra vez: con él, «no se cobró» es definitivo.
const sinRespuesta = new Map();

/**
 * La venta que no se sabe si se cobró (2026-12-24): mientras `duda` tenga algo,
 * la pantalla no deja cobrarla.
 *
 * Se revisa al abrirla (la tarjeta se pasa ANTES de tocar Cobrar), sola cada 15
 * segundos y al tocar «Revisar». Revisar lee la base y nunca cobra.
 * `alSaber(caso, r, { alAbrir })` avisa `cobrada`, `sin_cobro` o `duda`.
 */
export function useCobroEnDuda({ preventaId, alSaber }) {
    const [duda, setDuda] = useState(null);
    const [revisando, setRevisando] = useState(false);
    const [sinLeer, setSinLeer] = useState(false); // al abrir no se pudo saber
    const turno = useRef(0);
    const avisar = useRef(alSaber);
    useEffect(() => { avisar.current = alSaber; });

    const revisar = useCallback(async ({ alAbrir = false, sola = false } = {}) => {
        if (!preventaId) return;
        turno.current += 1;
        const este = turno.current;
        if (!sola) setRevisando(true); // la que corre sola no apaga el botón
        const r = await estadoDelCobro(preventaId, { intento: sinRespuesta.get(Number(preventaId)) ?? null });
        // Mientras contestaba se volvió a cobrar o se cambió de venta: ya no vale.
        if (este !== turno.current) return;
        setRevisando(false);
        const caso = casoDelEstado(r);
        if (alAbrir) setSinLeer(!caso);
        if (!caso) { setDuda((d) => (d ? { ...d, sinLeer: true } : d)); return; }
        if (caso === 'cobrada' || caso === 'sin_cobro') {
            sinRespuesta.delete(Number(preventaId));
            setDuda(null);
            setSinLeer(false);
            if (caso === 'cobrada' || !alAbrir) avisar.current?.(caso, r, { alAbrir });
            return;
        }
        setSinLeer(false);
        setDuda((d) => ({ ...d, caso, guardada: r.guardada_con ?? (caso === 'guardada' ? d?.guardada : null) ?? null, sinLeer: false, revisadoAt: Date.now() }));
        if (alAbrir) avisar.current?.('duda', r, { alAbrir });
    }, [preventaId]);

    useEffect(() => {
        if (!preventaId) return undefined;
        const t = setTimeout(() => revisar({ alAbrir: true }), 0);
        return () => { clearTimeout(t); turno.current += 1; setDuda(null); setSinLeer(false); setRevisando(false); };
    }, [preventaId, revisar]);

    /** Se va a cobrar: lo que se estaba revisando ya no cuenta. */
    const empezar = useCallback(() => { turno.current += 1; setRevisando(false); }, []);

    /** La respuesta de un cobro que no es ni «sí» ni «no». */
    const marcar = useCallback((r, { pago = null, tarjeta = false, total = null } = {}) => {
        const caso = casoDelCobro(r);
        if (r?.intento) sinRespuesta.set(Number(preventaId), r.intento);
        setSinLeer(false);
        setDuda((d) => ({
            ...d, caso, pago: pago ?? d?.pago ?? null, tarjeta: tarjeta || Boolean(d?.tarjeta), total: total ?? d?.total ?? null,
            guardada: r?.guardada_con ?? d?.guardada ?? null, otraForma: r?.codigo === 'GUARDADA_CON_OTRA_FORMA' || Boolean(d?.otraForma),
            error: caso === 'guardada' && r?.codigo !== 'GUARDADA_CON_OTRA_FORMA' ? r?.error ?? null : null, sinLeer: false, revisadoAt: null,
        }));
        // Guardada, y no se dijo con qué: se pregunta en el acto.
        if (caso === 'guardada' && !r?.guardada_con) revisar();
    }, [preventaId, revisar]);

    const espera = duda?.caso === 'no_se_sabe' || duda?.caso === 'en_curso';
    useEffect(() => {
        if (!espera) return undefined;
        const id = setInterval(() => { if (document.visibilityState === 'visible') revisar({ sola: true }); }, CADA_MS);
        return () => clearInterval(id);
    }, [espera, revisar]);

    return { duda, revisando, sinLeer, revisar, marcar, empezar };
}
