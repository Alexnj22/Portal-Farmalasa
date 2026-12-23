import React, { useEffect, useState } from 'react';
import { CalendarX } from 'lucide-react';
import Notice from '../../components/common/Notice';
import { vencidosPorApartar } from '@nucleo/data/conteoPorZonas';
import { avisoDeVencidos } from '@nucleo/utils/ajusteEnCaja';

/** Lo vencido que sobra y no entra a la venta: ya no sale en la lista, así que se dice aquí. */
export default function AvisoDeVencidos({ conteoId }) {
    const [r, setR] = useState(null);
    useEffect(() => {
        let vivo = true;
        vencidosPorApartar(conteoId).then((x) => { if (vivo) setR(x); });
        return () => { vivo = false; };
    }, [conteoId]);
    if (r?.error) return <Notice variant="warning">No se pudo ver lo vencido. {r.error}</Notice>;
    const texto = avisoDeVencidos(r?.datos);
    return texto ? <Notice variant="warning" icon={CalendarX}>{texto}</Notice> : null;
}
