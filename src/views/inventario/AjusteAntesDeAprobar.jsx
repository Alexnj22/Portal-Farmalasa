import React, { useEffect, useState } from 'react';
import { X, ShieldCheck, AlertTriangle, PackageX } from 'lucide-react';
import LiquidModal from '../../components/common/LiquidModal';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import Notice from '../../components/common/Notice';
import PortalTextarea from '../../components/common/PortalTextarea';
import { SkeletonText } from '../../components/common/StateViews';
import { useStaffStore } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { PROBLEMA_DE_AJUSTE, rotuloDeAjuste } from '@nucleo/utils/conteoDeInventario';

import TituloDeSeccion from '../../components/common/TituloDeSeccion';
/**
 * El conteo que ajusta el inventario, antes de firmarlo (2026-11-06).
 *
 * Aprobar NO cambia la caja (2026-12-23): firma el conteo y deja los productos
 * por autorizar, que es el segundo paso (`AjusteEnCaja`). Acá se ve qué
 * entraría y qué saldría, lote por lote, y los avisos que conviene mirar antes
 * (una venta pegada al momento en que se contó, una presentación sin contenido).
 *
 * El plan lo calcula la base (`get_conteo_caja_plan`) con la MISMA función que
 * después arma la cola: lo que se aprueba es lo que se aplica.
 */
export default function AjusteAntesDeAprobar({ open, conteoId, busy, onClose, onConfirm }) {
    const fetchConteoCajaPlan = useStaffStore((s) => s.fetchConteoCajaPlan);
    const [plan, setPlan] = useState(null);
    const [error, setError] = useState(null);
    const [nota, setNota] = useState('');

    // Se monta al abrirlo (la pantalla lo pone con `{abierto && …}`): así cada
    // apertura lee el plan de nuevo, sin arrastrar el de la vez anterior.
    useEffect(() => {
        let vivo = true;
        fetchConteoCajaPlan(conteoId)
            .then((p) => { if (vivo) setPlan(p); })
            .catch((e) => { if (vivo) setError(mensajeAmigable(e)); });
        return () => { vivo = false; };
    }, [conteoId, fetchConteoCajaPlan]);

    const productos = plan?.productos ?? [];
    const problemas = plan?.problemas ?? [];
    const porProducto = new Map();
    problemas.forEach((p) => {
        const k = `${p.erp_product_id}|${p.is_vencidos}`;
        porProducto.set(k, [...(porProducto.get(k) ?? []), p]);
    });
    // El que quedó a medio contar no se ajusta: no se suma a lo que se autoriza.
    const porAutorizar = productos.filter((p) => !p.a_medio_contar);
    const lineas = porAutorizar.flatMap((p) => p.lineas ?? []);
    const entra = lineas.reduce((n, l) => n + Math.max(0, Number(l.unidades) || 0), 0);
    const sale = lineas.reduce((n, l) => n + Math.max(0, -(Number(l.unidades) || 0)), 0);
    const avisos = problemas;
    // Un lote que entró después del conteo sin recontar: la base no deja aprobar.
    const frena = problemas.some((p) => p.tipo === 'LOTE_ENTRO_DESPUES');

    return (
        <LiquidModal open={open} onClose={onClose} maxWidth="max-w-2xl" ariaLabel="Aprobar el conteo">
            <div className="flex-none bg-transparent px-6 py-5 border-b border-border-card flex items-center justify-between gap-3 relative z-base">
                <div className="min-w-0">
                    <TituloDeSeccion nivel="tarjeta">Aprobar el conteo</TituloDeSeccion>
                    <p className="text-caption text-content-3">Paso 1 de 2. Aprobar no cambia la caja.</p>
                </div>
                <Button variant="ghost" size="sm" icon={X} iconOnly aria-label="Cerrar" onClick={onClose} />
            </div>

            <div className="px-6 py-5 max-h-[60vh] overflow-y-auto flex flex-col gap-3 relative z-base">
                {error ? (
                    <Notice variant="danger">{error}</Notice>
                ) : !plan ? (
                    <SkeletonText lines={5} className="w-full" />
                ) : productos.length === 0 ? (
                    <Notice variant="success">No hay diferencias. No habrá nada que autorizar en la caja.</Notice>
                ) : (
                    <>
                        <Notice variant="info">
                            Al aprobar, el conteo queda firmado. Después, en el paso 2, autorizas lo que entra y sale de la caja.
                        </Notice>
                        <p className="text-body-sm text-content-2">
                            Quedan por autorizar <strong>{porAutorizar.length}</strong> {porAutorizar.length === 1 ? 'producto' : 'productos'}:
                            entrarían <strong className="tabular-nums">{entra}</strong> y saldrían <strong className="tabular-nums">{sale}</strong> unidades.
                        </p>
                        {avisos.length > 0 && (
                            <Notice variant="warning" icon={AlertTriangle}>
                                {avisos.length === 1 ? 'Hay un producto' : `Hay ${avisos.length} productos`} para revisar antes de aprobar (están marcados abajo).
                                {frena ? ' Los marcados en rojo hay que recontarlos: sin eso no se puede aprobar.' : ' Si se vendió mientras se contaba, vuelve a contarlo.'}
                            </Notice>
                        )}
                        <ul className="flex flex-col gap-2">
                            {productos.map((p) => {
                                const suyos = porProducto.get(`${p.erp_product_id}|${p.is_vencidos}`) ?? [];
                                return (
                                    <li key={`${p.erp_product_id}|${p.is_vencidos}`}
                                        className="flex flex-col gap-1 rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-body font-bold text-content">{p.producto ?? `Producto ${p.erp_product_id}`}</span>
                                            {p.is_vencidos && <Badge variant="neutral" size="sm" uppercase={false}>Área de vencidos</Badge>}
                                            {p.a_medio_contar && <Badge variant="danger" size="sm" uppercase={false} icon={PackageX}>No se ajusta. Faltan lotes por contar</Badge>}
                                            {suyos.map((q) => (
                                                <Badge key={q.tipo} variant={q.bloquea ? 'danger' : 'warning'} size="sm" uppercase={false}>{PROBLEMA_DE_AJUSTE[q.tipo] ?? q.tipo}</Badge>
                                            ))}
                                        </div>
                                        <ul className="text-caption text-content-2 tabular-nums">
                                            {(p.lineas ?? []).map((l) => (
                                                <li key={`${l.lote}|${l.vence}`} className={Number(l.unidades) > 0 ? 'text-success-text' : 'text-danger-text'}>
                                                    {rotuloDeAjuste(l)}
                                                </li>
                                            ))}
                                        </ul>
                                        {suyos.map((q, k) => (
                                            <p key={`${q.tipo}-${k}`} className="text-micro text-content-3">{q.detalle}</p>
                                        ))}
                                    </li>
                                );
                            })}
                        </ul>
                    </>
                )}
                {/* Primero se lee la lista: el foco no salta a la nota del final. */}
                <PortalTextarea
                    data-sin-foco-inicial
                    aria-label="Nota de aprobación"
                    value={nota}
                    onChange={(e) => setNota(e.target.value)}
                    placeholder="Nota de aprobación (opcional)"
                    rows={2}
                />
            </div>

            <div className="flex-none px-6 py-4 border-t border-border-card flex flex-wrap items-center justify-end gap-2 relative z-base">
                <Button variant="ghost" onClick={onClose}>Cancelar</Button>
                <Button tone="success" icon={ShieldCheck} loading={busy} disabled={busy || !plan || frena}
                    onClick={() => onConfirm(nota)}>
                    Aprobar el conteo
                </Button>
            </div>
        </LiquidModal>
    );
}

/**
 * Lo que impide finalizar un conteo que ajusta: productos a medio contar, de
 * más sin lote, o de más sin vencimiento. Se muestra en vez de finalizar, para
 * que se resuelva mientras quien contó sigue frente al estante.
 */
export function ProblemasDelAjuste({ open, problemas, onClose, onIr, titulo = 'Antes de finalizar', todos = false }) {
    // `todos`: también los avisos que no frenan (la revisión antes de aprobar).
    const lista = (problemas ?? []).filter((p) => todos || p.bloquea);
    return (
        <LiquidModal open={open} onClose={onClose} maxWidth="max-w-lg" ariaLabel={titulo}>
            <div className="flex-none bg-transparent px-6 py-5 border-b border-border-card flex items-center justify-between gap-3 relative z-base">
                <div className="min-w-0">
                    <TituloDeSeccion nivel="tarjeta">{titulo}</TituloDeSeccion>
                    <p className="text-caption text-content-3">
                        {todos
                            ? (lista.length === 0 ? 'No hay nada que revisar.' : lista.length === 1 ? 'Un producto para revisar.' : `${lista.length} productos para revisar.`)
                            : `${lista.length === 1 ? 'Un producto no se podría ajustar' : `${lista.length} productos no se podrían ajustar`} así como están.`}
                    </p>
                </div>
                <Button variant="ghost" size="sm" icon={X} iconOnly aria-label="Cerrar" onClick={onClose} />
            </div>
            <div className="px-6 py-5 max-h-[60vh] overflow-y-auto relative z-base">
                <ul className="flex flex-col gap-2">
                    {lista.map((p) => (
                        <li key={`${p.erp_product_id}|${p.is_vencidos}|${p.tipo}`}
                            className="flex flex-col gap-1 rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-body font-bold text-content">{p.producto ?? `Producto ${p.erp_product_id}`}</span>
                                {p.is_vencidos && <Badge variant="neutral" size="sm" uppercase={false}>Área de vencidos</Badge>}
                                <Badge variant={p.bloquea ? 'danger' : 'warning'} size="sm" uppercase={false}>{PROBLEMA_DE_AJUSTE[p.tipo] ?? p.tipo}</Badge>
                            </div>
                            <p className="text-caption text-content-2">{p.detalle}</p>
                            {onIr && (
                                <div>
                                    <Button variant="secondary" size="sm" onClick={() => onIr(p)}>Ir al producto</Button>
                                </div>
                            )}
                        </li>
                    ))}
                </ul>
            </div>
        </LiquidModal>
    );
}
