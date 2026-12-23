import React from 'react';
import { rotuloDeAjuste } from '@nucleo/utils/conteoDeInventario';
import { estadoDeLinea } from '@nucleo/utils/ajusteEnCaja';

/** Lo que entra y sale de un producto, lote por lote. `conEstado`: cómo quedó cada uno. */
export default function LineasDelAjuste({ lineas, conEstado = false }) {
    return (
        <ul className="flex flex-col gap-0.5 text-caption text-content-2">
            {(lineas ?? []).filter((l) => Number(l.unidades)).map((l) => {
                const entra = Number(l.unidades) > 0;
                return (
                    <li key={`${l.lote}|${l.vence}`} className="flex items-baseline gap-2">
                        <span className={`w-10 shrink-0 font-bold ${entra ? 'text-chart-1-text' : 'text-content-2'}`}>
                            {entra ? 'Entra' : 'Sale'}
                        </span>
                        <span className="tabular-nums min-w-0">
                            {rotuloDeAjuste(l)}{conEstado && ` · ${estadoDeLinea(l)}`}
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}
