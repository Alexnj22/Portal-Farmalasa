import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import AvisoDeFalta from '../../components/common/AvisoDeFalta';
import { irAlCampo } from '../../plataforma/irAlCampo';
import LiquidModal from '../../components/common/LiquidModal';
import CampoMesAnio from '../../components/common/CampoMesAnio';
import PortalInput from '../../components/common/PortalInput';
import { useAuth } from '@nucleo/context/AuthContext';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { venceDelMes } from '@nucleo/utils/fecha';
import { esLoteGenerico, reglaDeLoteYVence, planDeLotesReales, unidadDeConteo, lotesDelSistema, loteParecido } from '@nucleo/utils/conteoDeInventario';
import { fetchReglaDeLoteDelProducto } from '@nucleo/data/conteoInventario';
import { Campo, SugerenciaDeLote } from './camposDeConteo';

/**
 * «Lote y vence» de un renglón del sistema, en un conteo que ajusta el
 * inventario (2026-11-06). Pedido del usuario al ver que un conteo con todo
 * «Sin lote» sólo dejaba poner cantidad: «si no tiene lote deben salir los
 * campos a llenar; si tiene, deben salir para confirmar o editarlos».
 *
 * Rehecho tras la prueba en Salud 4, el mismo día:
 * - Una caja «sin lote» puede ser VARIOS lotes (Alerkem: 3 + 2). Se anotan
 *   todos de una vez con «Otro lote», no abriendo la ventana dos veces.
 * - El vencimiento es MES y año (`CampoMesAnio`): es lo que trae el empaque;
 *   el día lo inventaba quien contaba.
 * - «Sin lote impreso» se calcula solo: lo que había menos lo anotado. Se
 *   puede cambiar; una vez cambiado, deja de calcularse.
 *
 * La regla vive en `planDeLotesReales`; los pasos, en `anotarLotesRealesConteo`.
 *
 * `recuento` (2026-11-27, Bodega: «debe haber una 3 salida, ajustar ahí
 * mismo»): el mismo diálogo desde el modo recuento, con el conteo ya
 * finalizado. Las cantidades se guardan como recuento (`recontar_conteo_item`)
 * y, como el recuento es ciego, no se muestra ni se precarga lo que había:
 * quien recuenta escribe todo lo que ve.
 */
const aMes = (fecha) => (fecha ? String(fecha).slice(0, 7) : '');
const loteVacio = () => ({ lote: '', vence: '', cantidad: '' });

export default function LoteRealDelRenglon({ open, conteoId, item, hermanos = [], recuento = false, onClose, onListo }) {
    const { showToast } = useToastStore();
    const anotar = useStaffStore((s) => s.anotarLotesRealesConteo);
    const { user } = useAuth();
    const [regla, setRegla] = useState({ pideLote: true, pideVence: true });
    const [lotes, setLotes] = useState([loteVacio()]);
    const [sinLoteEscrito, setSinLoteEscrito] = useState(null);
    const [saving, setSaving] = useState(false);
    // El campo que falta se busca dentro de ESTE formulario (2026-11-14).
    const formRef = useRef(null);

    const sinLote = esLoteGenerico(item?.lote);
    // Lo que había en el renglón: lo contado, o lo que dice el sistema.
    const total = Number(item?.fisico_cantidad ?? item?.sistema_cantidad ?? 0) || 0;

    useEffect(() => {
        if (!open || !item) return;
        setLotes(sinLote
            ? [loteVacio()]
            // En el recuento arranca vacío (a ciegas), salvo que el renglón ya se
            // haya recontado: ahí corregir el lote no obliga a volver a contar.
            : [{ lote: item.lote, vence: aMes(item.fecha_vencimiento), cantidad: recuento && !item.recontado_at ? '' : String(total) }]);
        setSinLoteEscrito(null);
        let vivo = true;
        fetchReglaDeLoteDelProducto(item.erp_product_id).then(({ data, error }) => {
            if (!vivo) return;
            if (error) { console.error('regla de lote:', error.message); return; }
            if (data) setRegla(reglaDeLoteYVence(data));
        });
        return () => { vivo = false; };
    }, [open, item, sinLote, total, recuento]);

    const anotado = lotes.reduce((t, l) => t + (Number(l.cantidad) || 0), 0);
    const sinLoteAuto = Math.max(0, total - anotado);
    // En el recuento no se calcula: partiría de lo que había, que es lo tapado.
    const sinLoteValor = sinLoteEscrito ?? (recuento ? '' : String(sinLoteAuto));

    const plan = useMemo(() => planDeLotesReales({
        item,
        lotes: lotes.map((l) => ({ lote: l.lote, vence: l.vence ? venceDelMes(l.vence) : null, cantidad: l.cantidad })),
        sinLote: sinLoteValor,
        hermanos,
        regla,
    }), [item, lotes, sinLoteValor, hermanos, regla]);

    const conocidos = useMemo(() => lotesDelSistema(hermanos), [hermanos]);

    if (!item) return null;
    const unidad = unidadDeConteo(item);

    const cambiar = (i, campo, valor) => setLotes((prev) => prev.map((l, j) => (j === i ? { ...l, [campo]: valor } : l)));
    const quitar = (i) => setLotes((prev) => (prev.length > 1 ? prev.filter((_, j) => j !== i) : prev));

    const guardar = async () => {
        if (plan.error) { showToast('Falta un dato', plan.error, 'error'); return; }
        setSaving(true);
        try {
            await anotar(conteoId, item, plan, { recuento, hermanos, yo: user?.id });
            const n = plan.nuevos.length + plan.aHermanos.length;
            showToast(n ? 'Lotes anotados' : 'Lote confirmado',
                n ? `${n} ${n === 1 ? 'lote' : 'lotes'}${sinLote ? `; sin lote impreso: ${plan.original}` : ''}.` : `${plan.original} ${unidad.nombre} en el lote ${item.lote}.`,
                'success');
            onClose();
        } catch (err) {
            showToast('No se guardó todo', mensajeAmigable(err), 'error');
        } finally {
            setSaving(false);
            await onListo?.();
        }
    };

    return (
        <LiquidModal open={open} onClose={onClose} maxWidth="max-w-md" ariaLabel={`Lote y vencimiento — ${item.product_nombre || ''}`}>
            <div className="flex-none bg-transparent px-6 py-5 border-b border-border-card flex items-center justify-between relative z-base">
                <div className="min-w-0">
                    <TituloDeSeccion nivel="tarjeta">{sinLote ? 'Anotar lote' : 'Confirmar lote'}</TituloDeSeccion>
                    <p className="text-caption text-content-3 truncate max-w-[280px]">
                        {item.product_nombre} · {unidad.texto}{recuento ? '' : ` · había ${total}`}
                    </p>
                </div>
                <Button variant="ghost" size="sm" icon={X} iconOnly aria-label="Cerrar" onClick={onClose} />
            </div>
            <form ref={formRef} className="px-6 py-5 flex flex-col gap-3 relative z-base" onSubmit={(e) => { e.preventDefault(); guardar(); }}>
                <p className="text-label text-content-3">
                    {sinLote
                        ? 'Anota cada lote impreso en las cajas, con su vencimiento y cuántas hay. Si hay más de uno, toca «Otro lote».'
                        : 'Revisa el lote y el vencimiento contra la caja. Si coinciden, sólo confirma la cantidad; si no, corrígelos o agrega otro lote.'}
                </p>
                {lotes.map((l, i) => (
                    <div key={i} className="grid grid-cols-[1fr_auto] gap-2 items-end p-3 rounded-2xl border border-border-card">
                        <div className="grid grid-cols-2 gap-2 min-w-0">
                            {regla.pideLote && (
                                <div className="col-span-2" data-campo={`lote-${i}`}>
                                    <Campo label={lotes.length > 1 ? `Lote ${i + 1}` : 'Lote'}>
                                        <PortalInput aria-label={`Lote ${i + 1}`} type="text" value={l.lote} placeholder="Ej. 260412"
                                            onChange={(e) => cambiar(i, 'lote', e.target.value)} inputClassName="text-body-xl uppercase" />
                                    </Campo>
                                    <SugerenciaDeLote valor={l.lote} conocidos={conocidos} parecido={loteParecido(l.lote, conocidos)}
                                        onUsar={(c) => cambiar(i, 'lote', c)} />
                                </div>
                            )}
                            {regla.pideVence && (
                                <div data-campo={`vence-${i}`} className="min-w-0">
                                    <CampoMesAnio label="Vence (mes/año)" value={l.vence} onChange={(v) => cambiar(i, 'vence', v)} compact />
                                </div>
                            )}
                            <Campo label={`Cantidad (${unidad.nombre})`}>
                                <PortalInput name={`cantidad-${i}`} aria-label={`Cantidad del lote ${i + 1}`} type="number" inputMode="numeric" min="0"
                                    value={l.cantidad} onChange={(e) => cambiar(i, 'cantidad', e.target.value)} inputClassName="text-body-xl tabular-nums" />
                            </Campo>
                        </div>
                        {lotes.length > 1 && (
                            <Button variant="ghost" icon={Trash2} iconOnly aria-label={`Quitar el lote ${i + 1}`} onClick={() => quitar(i)} />
                        )}
                    </div>
                ))}
                <Button variant="secondary" size="sm" icon={Plus} onClick={() => setLotes((prev) => [...prev, loteVacio()])}>Otro lote</Button>
                {sinLote && (
                    <Campo label={`Sin lote impreso (${unidad.nombre})`}>
                        <PortalInput name="sinLote" aria-label="Sin lote impreso" type="number" inputMode="numeric" min="0" placeholder="0"
                            value={sinLoteValor} onChange={(e) => setSinLoteEscrito(e.target.value)} inputClassName="text-body-xl tabular-nums" />
                    </Campo>
                )}
                {sinLote && recuento && (
                    <Notice variant="info">
                        Escribe todo lo que hay de esta presentación: cada lote y lo que no trae lote. Se guarda como tu recuento.
                    </Notice>
                )}
                {sinLote && !recuento && (
                    <Notice variant="info">
                        Había {total}; anotaste {anotado} con lote. Al aprobar, las que tienen lote salen de «Sin lote» y entran a su lote.
                    </Notice>
                )}
                <Button type="submit" tone="chart-9" icon={CheckCircle2} loading={saving} disabled={saving || !!plan.error}>
                    {plan.nuevos?.length || plan.aHermanos?.length ? 'Guardar lotes' : 'Confirmar'}
                </Button>
                {/* Lo que falta, y un toque lleva al campo (antes era un texto
                    gris suelto, sin a dónde ir). */}
                {plan.error && !saving && (
                    <AvisoDeFalta motivo={plan.error}
                        onIr={plan.campo ? () => irAlCampo(plan.campo, formRef.current ?? undefined) : null} />
                )}
            </form>
        </LiquidModal>
    );
}
