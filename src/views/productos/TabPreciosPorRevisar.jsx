import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { CheckCircle2 } from 'lucide-react';
import Badge from '../../components/common/Badge';
import { EmptyState, SkeletonText } from '../../components/common/StateViews';
import { agruparPreciosPorRevisar, leerPreciosPorRevisar, MOTIVO_PRECIO, PRECIOS_DE_VENTA } from '@nucleo/data/precios';
import { filtrar } from '@nucleo/utils/busqueda';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';

const TONO = { bajo_costo: 'danger', en_cero: 'danger', publico_sobre_regular: 'warning' };

/**
 * Precios por revisar (usuario, 2026-12-22): los que quedaron en $0, bajo el
 * costo, con el Público sobre el Regular, fuera de su porcentaje o distintos
 * entre dos presentaciones iguales. La lista se llena sola cada mañana y un
 * producto sale cuando se corrige. Aquí no se escribe ningún precio.
 */
export default function TabPreciosPorRevisar({ searchTerm = '' }) {
    const [filas, setFilas] = useState(null);
    const [error, setError] = useState(null);

    const cargar = useCallback(() => {
        let vivo = true;
        leerPreciosPorRevisar().then(({ data, error: e }) => {
            if (!vivo) return;
            setError(e);
            setFilas(data ?? []);
        });
        return () => { vivo = false; };
    }, []);
    useEffect(() => cargar(), [cargar]);

    const productos = useMemo(() => agruparPreciosPorRevisar(filas ?? []), [filas]);
    const visibles = useMemo(() => (searchTerm.trim() ? filtrar(searchTerm, productos, p => [p.nombre]) : productos), [productos, searchTerm]);

    if (filas === null) return <SkeletonText lines={6} />;
    if (error) return <EmptyState title="No se pudo cargar la lista" subtitle={error} />;
    if (!productos.length) return <EmptyState icon={CheckCircle2} title="Sin precios por revisar" subtitle="La lista se actualiza cada mañana." />;
    if (!visibles.length) return <EmptyState title="Sin coincidencias" />;

    return (
        <div className="space-y-3">
            <p className="text-label font-bold text-content-3">
                {formatQty(productos.length)} {productos.length === 1 ? 'producto' : 'productos'}. Corrige el precio en sus datos y sale de la lista a la mañana siguiente.
            </p>
            <ul className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                {visibles.map(p => (
                    <li key={p.product_id} data-surface="card" className="px-4 py-3.5 space-y-2.5">
                        <p className="text-body font-black text-content truncate" title={p.nombre}>{p.nombre}</p>
                        <ul className="divide-y divide-divider border-t border-divider">
                            {p.presentaciones.map(x => (
                                <li key={x.id_presentacion} className="pt-2 pb-1.5 space-y-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-label font-bold text-content-2">{x.descripcion}</span>
                                        {x.motivos.map(m => <Badge key={m} size="sm" uppercase={false} variant={TONO[m] ?? 'neutral'}>{MOTIVO_PRECIO[m] ?? m}</Badge>)}
                                    </div>
                                    <dl className="grid grid-cols-5 gap-2 tabular-nums">
                                        {PRECIOS_DE_VENTA.map(([k, rotulo]) => (
                                            <div key={k} className="min-w-0">
                                                <dt className="text-micro text-content-3 truncate" title={rotulo}>{rotulo}</dt>
                                                <dd className={`text-label font-bold ${Number(x[k]) > 0 ? 'text-content' : 'text-danger-text'}`}>{formatMoney(x[k])}</dd>
                                            </div>
                                        ))}
                                    </dl>
                                </li>
                            ))}
                        </ul>
                    </li>
                ))}
            </ul>
        </div>
    );
}
