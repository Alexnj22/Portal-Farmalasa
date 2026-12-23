import React from 'react';
import Badge from '../../components/common/Badge';
import { rotuloDeAjuste } from '@nucleo/utils/conteoDeInventario';
import { dineroDe, estadoDeLinea, loteYaVencido } from '@nucleo/utils/ajusteEnCaja';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { hoySV } from '@nucleo/utils/fecha';

/**
 * Lo que entra y sale de un producto (`mov`), lote por lote. `conEstado`: cómo
 * quedó cada uno. El dinero sale sólo si vino (quien puede ver montos).
 */
export default function LineasDelAjuste({ mov, conEstado = false }) {
    const lineas = (mov?.lineas ?? []).filter((l) => Number(l.unidades));
    const dinero = dineroDe([mov ?? {}]);
    const hoy = hoySV();
    return (
        <ul className="flex flex-col gap-0.5 text-caption text-content-2">
            {lineas.map((l) => {
                const entra = Number(l.unidades) > 0;
                return (
                    <li key={`${l.lote}|${l.vence}`} className="flex items-baseline gap-2">
                        <span className={`w-10 shrink-0 font-bold ${entra ? 'text-chart-1-text' : 'text-content-2'}`}>
                            {entra ? 'Entra' : 'Sale'}
                        </span>
                        <span className="tabular-nums min-w-0 flex-1">
                            {rotuloDeAjuste(l)}{conEstado && ` · ${estadoDeLinea(l)}`}
                            {loteYaVencido(mov, l, hoy) && <Badge className="ml-2" variant="danger" size="sm" uppercase={false}>Vencido</Badge>}
                        </span>
                        {dinero && (
                            <span className="shrink-0 tabular-nums font-semibold text-content">
                                {l.valor == null ? 'Sin valor' : formatMoney(l.valor)}
                            </span>
                        )}
                    </li>
                );
            })}
            {dinero && lineas.length > 1 && (
                <li className="flex items-baseline justify-between gap-2 border-t border-border-card pt-1">
                    <span className="font-bold text-content">Diferencia del producto</span>
                    <span className="tabular-nums font-bold text-content">{formatMoney(dinero.entra - dinero.sale)}</span>
                </li>
            )}
        </ul>
    );
}
