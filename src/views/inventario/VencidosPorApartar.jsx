// Lo vencido que apareció entre lo que está a la venta. Se aparta con el
// retiro de vencidos; aquí sólo se dice cuál es y cuánto hay.
import React, { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import FotoMiniatura from '../../components/common/FotoMiniatura';
import IconoEnCaja from '../../components/common/IconoEnCaja';
import Notice from '../../components/common/Notice';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { vencidosPorApartar } from '@nucleo/data/conteoPorZonas';
import { formatQty } from '@nucleo/utils/formatNumber';
import { loteDelRenglon, queHacerConVencido } from '@nucleo/utils/revisionConteo';

export default function VencidosPorApartar({ conteoId }) {
    const [r, setR] = useState(null);
    useEffect(() => {
        let vivo = true;
        vencidosPorApartar(conteoId).then((x) => { if (vivo) setR(x); });
        return () => { vivo = false; };
    }, [conteoId]);
    if (r?.error) return <Notice variant="warning">{`No se pudo ver lo vencido. ${r.error}`}</Notice>;
    if (!r?.datos?.length) return null;
    return (
        <section data-surface="card" className="p-4 md:p-5" aria-label="Vencidos por apartar">
            <TituloDeSeccion nivel="seccion">Vencidos por apartar</TituloDeSeccion>
            <p className="text-label text-content-3 mb-2">Se encontraron en el estante de venta. Lo que sobra no entra a la venta.</p>
            <ul>
                {r.datos.map((x) => (
                    <li key={x.item_id} className="flex items-center gap-3 py-2.5 border-t border-divider first:border-t-0">
                        <IconoEnCaja className="overflow-hidden">{x.foto ? <FotoMiniatura src={x.foto} lado={40} className="w-full h-full object-contain" /> : <Package size={18} className="text-content-3" />}</IconoEnCaja>
                        <span className="flex-1 min-w-0">
                            <span className="block text-body font-bold text-content truncate">{x.producto}</span>
                            <span className="block text-label text-content-3 truncate">{loteDelRenglon(x)}</span>
                            <span className="block text-label font-semibold text-content-2">{queHacerConVencido(x)}</span>
                        </span>
                        <span className="text-body-xl font-black text-content tabular-nums">{formatQty(x.cantidad)}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}
