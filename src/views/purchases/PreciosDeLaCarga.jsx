import React from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { formatMoney } from '@nucleo/utils/formatNumber';

/**
 * Cómo quedan los otros precios cuando la compra cambia el Regular (usuario,
 * 2026-12-22). Se ve ANTES de cargar y se guarda exactamente esto. Lo que
 * quedaría bajo el costo va en rojo: ese precio no se cambia.
 */
export default function PreciosDeLaCarga({ precios }) {
    const productos = (precios ?? []).filter(p => p.cambios?.length || p.avisos?.length);
    if (!productos.length) return null;
    return (
        <section data-surface="card" className="mt-3 px-4 py-3 space-y-3" aria-label="Precios que cambian">
            <div>
                <p className="text-caption font-black text-content-3 uppercase tracking-widest">Precios que cambian</p>
                <p className="text-label text-content-2">Al cargar, estos precios llegan a la caja en unos minutos.</p>
            </div>
            {productos.map(p => (
                <div key={p.product_id} className="border-t border-divider pt-2.5 space-y-2">
                    <p className="text-body font-black text-content">{p.nombre}</p>
                    {p.presentaciones
                        .filter(x => x.regular !== x.regular_antes || x.precios.some(c => c.antes !== c.despues || c.motivo === 'bajo_costo'))
                        .map(x => (
                            <div key={x.id_presentacion} className="space-y-1">
                                <p className="text-label font-bold text-content-3">{x.descripcion}{x.nueva ? ' · nueva' : ''}</p>
                                <dl className="grid grid-cols-2 sm:grid-cols-5 gap-x-4 gap-y-1.5 tabular-nums">
                                    <Precio rotulo="Regular" antes={x.nueva ? x.regular : x.regular_antes} despues={x.regular} />
                                    {x.precios.map(c => <Precio key={c.lista} rotulo={c.nombre} antes={x.nueva ? c.despues : c.antes} despues={c.despues} malo={c.motivo === 'bajo_costo'} />)}
                                </dl>
                            </div>
                        ))}
                    {p.avisos.map((t, i) => {
                        const malo = /bajo el costo/.test(t);
                        return (
                            <p key={i} className={`flex items-start gap-1.5 text-label font-bold ${malo ? 'text-danger-text' : 'text-warning-text'}`}>
                                <AlertTriangle size={14} className="shrink-0 mt-0.5" aria-hidden /> <span>{t}</span>
                            </p>
                        );
                    })}
                </div>
            ))}
        </section>
    );
}

function Precio({ rotulo, antes, despues, malo = false }) {
    const cambia = Math.abs(Number(antes) - Number(despues)) > 0.004;
    return (
        <div className="min-w-0">
            <dt className="text-micro text-content-3">{rotulo}</dt>
            <dd className={`flex items-center gap-1 text-label font-bold ${malo ? 'text-danger-text' : 'text-content'}`}>
                {cambia && <><span className="text-content-3 font-medium">{formatMoney(antes)}</span><ArrowRight size={12} className="text-content-3 shrink-0" aria-label="pasa a" /></>}
                {formatMoney(despues)}
            </dd>
        </div>
    );
}
