import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { CheckCircle2, Hand } from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import ConfirmModal from '../../components/common/ConfirmModal';
import { EmptyState, SkeletonText } from '../../components/common/StateViews';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { agruparPreciosPorRevisar, leerPreciosPorRevisar, marcarPreciosAMano, MOTIVO_PRECIO, PRECIOS_DE_VENTA } from '@nucleo/data/precios';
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
    const { hasPermission } = useAuth();
    const puedeEditar = hasPermission('productos_editar_precios', 'can_edit');
    const [filas, setFilas] = useState(null);
    const [error, setError] = useState(null);
    const [aMano, setAMano] = useState(null);
    const [guardando, setGuardando] = useState(false);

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

    const marcar = async () => {
        setGuardando(true);
        const { ok, error: e } = await marcarPreciosAMano(aMano.product_id, true);
        setGuardando(false);
        if (!ok) { useToastStore.getState().showToast('No se pudo guardar', e, 'error'); return; }
        useStaffStore.getState().appendAuditLog('PRECIOS_A_MANO', String(aMano.product_id), { producto: aMano.nombre });
        useToastStore.getState().showToast('Precios a mano', `${aMano.nombre} ya no se recalcula solo.`, 'success');
        setAMano(null);
        cargar();
    };

    if (filas === null) return <SkeletonText lines={6} />;
    if (error) return <EmptyState title="No se pudo cargar la lista" subtitle={error} />;
    if (!productos.length) return <EmptyState icon={CheckCircle2} title="Ningún precio por revisar" subtitle="La lista se actualiza cada mañana." />;
    if (!visibles.length) return <EmptyState title="Ningún producto coincide con la búsqueda" />;

    return (
        <div className="space-y-3">
            <p className="text-label font-bold text-content-3">
                {formatQty(productos.length)} {productos.length === 1 ? 'producto' : 'productos'}. Corrige el precio en sus datos y sale de la lista a la mañana siguiente.
            </p>
            <ul className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                {visibles.map(p => (
                    <li key={p.product_id} data-surface="card" className="px-4 py-3.5 space-y-2.5">
                        <div className="flex items-start gap-3">
                            <p className="min-w-0 flex-1 text-body font-black text-content truncate" title={p.nombre}>{p.nombre}</p>
                            {puedeEditar && <Button size="sm" variant="secondary" icon={Hand} onClick={() => setAMano(p)}>Precios a mano</Button>}
                        </div>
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
            <ConfirmModal isOpen={!!aMano} onClose={() => setAMano(null)} onConfirm={marcar} isProcessing={guardando}
                title="Poner sus precios a mano" confirmText="Sí, a mano"
                message={aMano ? `${aMano.nombre} no se recalcula cuando una compra cambia el Regular, y no se compara con su porcentaje. Un precio en $0 o bajo el costo sí se sigue avisando.` : ''} />
        </div>
    );
}
