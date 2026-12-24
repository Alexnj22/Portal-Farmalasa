import React from 'react';
import { AlertTriangle, CheckCircle2, Plus, X } from 'lucide-react';
import AvisoDeFalta from '../common/AvisoDeFalta';
import Button from '../common/Button';
import Checkbox from '../common/Checkbox';
import LiquidModal from '../common/LiquidModal';
import LiquidSelect from '../common/LiquidSelect';
import Notice from '../common/Notice';
import PortalInput from '../common/PortalInput';
import PortalTextarea from '../common/PortalTextarea';
import SegmentedControl from '../common/SegmentedControl';
import { useResolverPendiente } from '@nucleo/hooks/useResolverPendiente';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { avisoDeLoQueFalta, ayudaDe, candidatosDe, numeroDeAbono, opcionesDe, rotuloDeAbono, textoDeLoQueFalta, textoDeLoResuelto } from '@nucleo/utils/pendientesDeCaja';
import { useToastStore } from '@nucleo/store/toastStore';
import { irAlCampo } from '../../plataforma/irAlCampo';

const NINGUNO = 'ninguno';

/**
 * Resolver a mano un movimiento que no se sabe si entró a la caja (2026-12-21).
 * Las reglas viven en `useResolverPendiente`, que comparte con la app.
 */
export default function DialogoResolver({ fila, onClose, onReleer, onResuelto }) {
    const showToast = useToastStore((s) => s.showToast);
    const f = useResolverPendiente(fila);
    const opciones = opcionesDe(fila.clase);
    const sinAplicar = avisoDeLoQueFalta(f.resultado);
    const esCredito = fila.clase === 'cobro_credito';
    // La pantalla se recarga al CERRAR y no al guardar: recargar quita la lista
    // un momento, y con ella este diálogo y lo que faltó aplicar.
    const terminar = () => { onClose(); if (f.resultado) onResuelto(); };
    const cerrar = f.enviando ? undefined : terminar;

    const guardar = async () => {
        const r = await f.enviar();
        if (!r) return;
        if (r.ok) {
            // Con dinero sin aplicar el diálogo se queda: un aviso que se va solo no alcanza.
            if (avisoDeLoQueFalta(r)) return;
            showToast('Resuelto', textoDeLoResuelto(r), 'success');
            onClose();
            onResuelto();
        } else if (['NO_PENDIENTE', 'YA_RESUELTO'].includes(r.codigo)) onReleer();
        // Con NO_SE_SABE no se relee: la fila se iría y con ella el modo de volver a preguntar.
    };

    return (
        <LiquidModal open onClose={cerrar} maxWidth="max-w-lg" ariaLabel="Resolver un movimiento sin confirmar">
            <LiquidModal.Header titulo="¿Qué pasó en la caja?"
                subtitulo={`${fila.concepto}${fila.monto != null ? ` · ${formatMoney(fila.monto)}` : ''}`} onClose={cerrar} />
            <LiquidModal.Body>
                {f.resultado ? (
                    <div className="space-y-3">
                        <Notice variant="success" icon={CheckCircle2}>{textoDeLoResuelto(f.resultado)}</Notice>
                        {sinAplicar && (
                            <Notice variant="warning" icon={AlertTriangle}>
                                {sinAplicar.texto}
                                {sinAplicar.filas.length > 0 && (
                                    <ul className="mt-1.5 space-y-0.5 tabular-nums">
                                        {sinAplicar.filas.map((x, i) => <li key={i}>{x}</li>)}
                                    </ul>
                                )}
                            </Notice>
                        )}
                    </div>
                ) : (
                    <div className="space-y-4">
                        {opciones.length > 0 ? (
                            <div data-campo="decision">
                                <SegmentedControl layout="block" label="Qué pasó" options={opciones}
                                    value={f.decision} onChange={f.setDecision} disabled={f.enviando} />
                                {ayudaDe(fila.clase) && <p className="mt-1.5 text-label text-content-2">{ayudaDe(fila.clase)}</p>}
                            </div>
                        ) : (
                            <p className="text-body-sm text-content-2">Al guardar se buscan los abonos en la caja y se anotan.</p>
                        )}

                        {f.rechazo && <Notice variant="warning" icon={AlertTriangle}>{f.rechazo.texto}</Notice>}

                        {esCredito && f.decision === 'entro' && (
                            <div data-campo="abonos" className="space-y-3">
                                {f.abonos.map((a, i) => (
                                    <div key={i} className="flex items-end gap-2">
                                        <div className="flex-1 min-w-0">
                                            <PortalInput name={`credito-${i}`} label="Crédito n.º" inputMode="numeric" value={a.credito}
                                                readOnly={f.enviando} onChange={(e) => f.cambiarAbono(i, 'credito', e.target.value)} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <PortalInput name={`abono-${i}`} label="Abono n.º" inputMode="numeric" value={a.abono}
                                                readOnly={f.enviando} onChange={(e) => f.cambiarAbono(i, 'abono', e.target.value)} />
                                        </div>
                                        {f.abonos.length > 1 && (
                                            <Button variant="ghost" icon={X} iconOnly aria-label="Quitar este abono"
                                                disabled={f.enviando} onClick={() => f.quitarAbono(i)} />
                                        )}
                                    </div>
                                ))}
                                <Button size="sm" variant="ghost" icon={Plus} disabled={f.enviando} onClick={f.agregarAbono}>Agregar otro abono</Button>
                            </div>
                        )}

                        {esCredito && f.dudosos.length > 0 && (
                            <div data-campo="dudosos" className="space-y-2">
                                <ul className="space-y-1 text-body-sm text-content tabular-nums">
                                    {f.dudosos.map((d, i) => <li key={i}>{rotuloDeAbono(d)}</li>)}
                                </ul>
                                {!f.marcado && <Checkbox checked={f.esOtro} onChange={() => f.setEsOtro(!f.esOtro)} label="Son de otro cobro, no de este" />}
                            </div>
                        )}

                        {fila.clase === 'abonos_mostrador' && f.dudosos.length > 0 && (
                            <div data-campo="dudosos" className="space-y-3">
                                {f.dudosos.map((d) => (
                                    <div key={d.n} className="space-y-1.5">
                                    <p className="text-body-sm font-bold text-content tabular-nums">{textoDeLoQueFalta(d)}</p>
                                    <LiquidSelect ariaLabel={`Cuál es en la caja: ${textoDeLoQueFalta(d)}`} placeholder="¿Cuál es en la caja?"
                                        value={f.elegidos[d.n] === null ? NINGUNO : f.elegidos[d.n] ?? ''}
                                        onChange={(v) => f.elegir(d.n, v === NINGUNO ? null : v || undefined)}
                                        options={[
                                            ...candidatosDe(d).elegibles.map((c) => ({ value: numeroDeAbono(c), label: rotuloDeAbono(c) })),
                                            ...(f.sinDescartar.includes(d.n) ? [] : [{ value: NINGUNO, label: 'Ninguno es' }]),
                                        ]} />
                                    {candidatosDe(d).sinNumero.map((c, i) => (
                                        <p key={i} className="text-body-sm text-content-2 tabular-nums">{rotuloDeAbono(c)}. No se puede elegir.</p>
                                    ))}
                                    </div>
                                ))}
                            </div>
                        )}

                        <PortalTextarea name="motivo" label="¿Qué revisaste en la caja?" rows={3} value={f.motivo}
                            readOnly={f.enviando} onChange={(e) => f.setMotivo(e.target.value)} />
                    </div>
                )}
            </LiquidModal.Body>
            <LiquidModal.Footer>
                {f.resultado ? <Button className="ml-auto" onClick={terminar}>Listo</Button> : (
                    <>
                        {f.falta && !f.enviando && <AvisoDeFalta motivo={f.falta.texto} onIr={() => irAlCampo(f.falta.campo)} />}
                        <Button variant="ghost" onClick={onClose} disabled={f.enviando}>Cancelar</Button>
                        <Button loading={f.enviando} disabled={!!f.falta} onClick={guardar}>{f.enviando ? 'Guardando…' : 'Guardar'}</Button>
                    </>
                )}
            </LiquidModal.Footer>
        </LiquidModal>
    );
}
