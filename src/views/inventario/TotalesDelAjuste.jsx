import React from 'react';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { textoSinValor } from '@nucleo/utils/ajusteEnCaja';

/** Los tres números que se confirman. Con `dinero`, también cuánto vale lo que entra y lo que sale. */
export default function TotalesDelAjuste({ t, dinero = null, entra = 'Entran', sale = 'Salen' }) {
    const sinValor = textoSinValor(dinero);
    return (
        <div className="flex flex-col gap-1.5">
            <dl className="grid grid-cols-3 gap-2">
                {[['Productos', t.productos], [entra, t.entran, dinero?.entra], [sale, t.salen, dinero?.sale]].map(([rotulo, n, vale], i) => (
                    <div key={rotulo} className="rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                        <dt className="text-caption text-content-3">{rotulo}</dt>
                        <dd className="text-title-sm font-black text-content tabular-nums">{formatQty(n)}{i > 0 && <span className="text-caption font-normal text-content-3">{Number(n) === 1 ? ' unidad' : ' unidades'}</span>}</dd>
                        {vale != null && <dd className="text-body font-bold text-content tabular-nums">{formatMoney(vale)}</dd>}
                    </div>
                ))}
            </dl>
            {sinValor && <p className="text-caption text-content-2">{sinValor}</p>}
        </div>
    );
}
