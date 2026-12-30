import React, { useState } from 'react';
import { PackageCheck } from 'lucide-react';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { hora12 } from '@nucleo/utils/hora';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { comparacionDelInicial, primeroSinPersona, productos, textoDeDistinto } from '@nucleo/utils/ajusteEnCaja';

const cuando = (v) => `${fechaNumerica(v)} · ${hora12(v)}`;
const TANDA = 12;

/**
 * Lo propio de un inventario inicial (2026-12-24): se carga primero un solo
 * producto, alguien lo confirma y, al terminar, se compara la caja con lo
 * contado. Comparar no corrige nada.
 */
export default function PasosDelInicial({ inicial, primero, puede, ocupado, onAutorizar, onConfirmar, onComparar, onSeguir }) {
    const [visibles, setVisibles] = useState(TANDA);
    const c = comparacionDelInicial(inicial);
    const quien = inicial.confirmado_por, solo = primeroSinPersona(inicial);
    return (
        <>
            {primero && (
                <Notice variant={primero.estado === 'CON_PROBLEMA' || primero.accion === 'comparar' ? 'warning' : 'info'} icon={PackageCheck}
                    action={puede && primero.accion && primero.mov && (primero.accion === 'comparar' ? (
                        <span className="flex flex-wrap gap-2">
                            <Button size="sm" variant="secondary" disabled={ocupado} onClick={onConfirmar}>Ya lo vi en la caja</Button>
                            <Button size="sm" loading={ocupado} disabled={ocupado} onClick={onSeguir}>Comparar otra vez</Button>
                        </span>
                    ) : (
                        <Button size="sm" tone="success" disabled={ocupado} onClick={primero.accion === 'autorizar' ? onAutorizar : onConfirmar}>
                            {primero.accion === 'autorizar' ? 'Cargar el primero' : 'Ya lo vi en la caja'}
                        </Button>
                    ))}>
                    {primero.mov && <span className="block font-bold">{primero.mov.producto ?? `Producto ${primero.mov.erp_product_id}`}</span>}
                    <span className="block">{primero.texto}</span>
                    {primero.detalles?.map((d) => <span key={d} className="block tabular-nums">{d}</span>)}
                </Notice>
            )}
            {inicial.confirmado_at && (
                <div className="flex items-center gap-2 text-caption text-content-2">
                    {solo ? <span>{solo} <span className="tabular-nums">{cuando(inicial.confirmado_at)}</span></span> : <>
                        <AvatarConEstado emp={{ id: quien?.id, name: quien?.nombre }} px={28} marco="" />
                        <span><strong className="text-content">{shortEmployeeName({ nombre_corto: quien?.nombre })}</strong> confirmó el primer producto · <span className="tabular-nums">{cuando(inicial.confirmado_at)}</span></span>
                    </>}
                </div>
            )}
            {c && (
                <Notice variant={c.hecha && !c.lista.length ? 'success' : 'warning'}
                    action={puede && <Button size="sm" variant="secondary" loading={ocupado} disabled={ocupado} onClick={onComparar}>{c.hecha ? 'Comparar de nuevo' : 'Comparar ahora'}</Button>}>
                    <span className="block font-bold">{c.texto}</span>
                    {c.hecha && <span className="block tabular-nums">{cuando(inicial.comparado_at)}</span>}
                </Notice>
            )}
            {c?.lista.length > 0 && (
                <section aria-label="Productos que no coinciden con la caja" className="flex flex-col gap-2">
                    <ul className="flex flex-col gap-1.5">
                        {c.lista.slice(0, visibles).map((d) => (
                            <li key={d.producto_id} className="rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                                <span className="block text-body font-bold text-content">{d.producto ?? `Producto ${d.producto_id}`}</span>
                                <span className="block text-body-sm text-content-2 tabular-nums">{textoDeDistinto(d)}</span>
                            </li>
                        ))}
                    </ul>
                    {c.lista.length > visibles && (
                        <div><Button size="sm" variant="ghost" onClick={() => setVisibles((v) => v + 50)}>Ver {productos(c.lista.length - visibles)} más</Button></div>
                    )}
                </section>
            )}
        </>
    );
}
