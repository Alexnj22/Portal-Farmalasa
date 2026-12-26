import React, { useState, useEffect, useMemo } from 'react';
import Notice from '../common/Notice';
import Button from '../common/Button';
import Badge from '../common/Badge';
import { SkeletonText, EmptyState } from '../common/StateViews';
import { Laptop, AlertCircle, Unplug, PowerOff, Activity, Receipt, Printer, CheckCircle2 } from 'lucide-react';
import SegmentedControl from '../common/SegmentedControl';
import { useAuth } from '@nucleo/context/AuthContext';
import { emitirTicketDeVinculacion } from '@nucleo/data/kioskAuth';
import { imprimirDocumento } from '@nucleo/utils/imprimirDiferido';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { hora12 } from '@nucleo/utils/hora';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fechaTexto } from '@nucleo/utils/fecha';
import { kioscosActivos, cupoDeKioscos, tipoDeKiosco, rotuloDeKiosco, TIPOS_DE_KIOSCO } from '@nucleo/utils/kioscos';

const FormDispositivos = ({ formData }) => {
    const [kiosks, setKiosks] = useState([]);
    const [loading, setLoading] = useState(true);
    const [errorMsg, setErrorMsg] = useState('');

    // ESTADO PARA CONFIRMACIÓN EN LÍNEA
    const [confirmingId, setConfirmingId] = useState(null);
    const [isRevoking, setIsRevoking] = useState(false);

    // Vincular con ticket (2026-11-17): sólo quien tiene `kiosco_vincular`
    // (hoy, Supervisor/a de Ventas) lo manda a la ticketera de la sucursal.
    const { user, hasPermission } = useAuth();
    const puedeVincular = hasPermission('kiosco_vincular');
    const [tipoTicket, setTipoTicket] = useState(TIPOS_DE_KIOSCO.CAJA);
    const [enviando, setEnviando] = useState(false);
    const [enviado, setEnviado] = useState(null);
    const appendAuditLog = useStaff(state => state.appendAuditLog);

    const getBranchKiosks = useStaff(state => state.getBranchKiosks);
    const revokeKioskDevice = useStaff(state => state.revokeKioskDevice);

    useEffect(() => {
        if (errorMsg) {
            const timer = setTimeout(() => setErrorMsg(''), 5000);
            return () => clearTimeout(timer);
        }
    }, [errorMsg]);

    useEffect(() => {
        if (formData.id) {
            getBranchKiosks(formData.id).then((data) => {
                setKiosks(data || []);
                setLoading(false);
            }).catch((err) => {
                setErrorMsg(mensajeAmigable(err, 'No se pudo cargar la lista de dispositivos.'));
                setLoading(false);
            });
        }
    }, [formData.id, getBranchKiosks]);

    // SOLO ACTIVOS, de los dos tipos: el kiosco de caja también es un equipo
    // de la sucursal y se desconecta desde aquí. El cupo es por tipo.
    const activeKiosks = useMemo(() => kioscosActivos(kiosks, null), [kiosks]);
    const cupoMarcadores = useMemo(() => cupoDeKioscos(kiosks, TIPOS_DE_KIOSCO.MARCACION), [kiosks]);
    const cupoCaja = useMemo(() => cupoDeKioscos(kiosks, TIPOS_DE_KIOSCO.CAJA), [kiosks]);

    const executeRevoke = async (deviceId, deviceName) => {
        setIsRevoking(true);
        try {
            const success = await revokeKioskDevice(deviceId, deviceName, formData.id);
            if (success) {
                setKiosks(prev => prev.filter(k => k.id !== deviceId));
            } else {
                setErrorMsg('No se pudo desconectar el equipo.');
            }
        } catch (err) {
            setErrorMsg(mensajeAmigable(err, 'No se pudo desconectar el equipo. Intenta de nuevo.'));
        } finally {
            setIsRevoking(false);
            setConfirmingId(null);
        }
    };

    const imprimirTicket = async () => {
        setEnviando(true);
        setEnviado(null);
        setErrorMsg('');
        try {
            const t = await emitirTicketDeVinculacion(formData.id, tipoTicket);
            if (!t.ok) { setErrorMsg(t.motivo); return; }
            const { construirTicketDeVinculacion } = await import('@nucleo/utils/ticketDeVinculacion');
            const sala = formData.name || '';
            const r = await imprimirDocumento(construirTicketDeVinculacion({
                codigo: t.codigo, tipo: t.tipo, sala, nombre: t.device_name, venceAt: t.vence_at,
                emitidoPor: user ? shortEmployeeName(user) : '',
            }), { sala: formData.id, soloCola: true, tituloDeCola: `VINCULAR ${sala}` });
            appendAuditLog?.('KIOSCO_TICKET_EMITIDO', formData.id, { tipo: t.tipo, vence_at: t.vence_at, impreso: !!r?.ok });
            if (!r?.ok) { setErrorMsg(r?.detalle || `La ticketera de ${sala || 'la sucursal'} no recibió el ticket.`); return; }
            setEnviado({ tipo: t.tipo, vence: t.vence_at });
        } catch {
            setErrorMsg('No se pudo enviar el ticket. Intenta de nuevo.');
        } finally {
            setEnviando(false);
        }
    };

    return (
        <div className="w-full flex flex-col space-y-5 animate-in fade-in duration-[var(--dur-slow)]">

            {/* BANNER DE ERROR DINÁMICO */}
            <div inert={!(errorMsg) ? true : undefined} className={`transition-all duration-[var(--dur-slow)] overflow-hidden ${errorMsg ? 'max-h-20 opacity-100' : 'max-h-0 opacity-0'}`}>
                <Notice variant="danger" icon={AlertCircle}>{errorMsg}</Notice>
            </div>

            {/* 🎛️ ENCABEZADO MINIMALISTA */}
            <div className="flex items-center justify-between px-1">
                <h4 className="text-body-sm font-black uppercase tracking-widest text-content flex items-center gap-2">
                    <Activity size={16} className="text-brand-text"/> Dispositivos aprobados
                </h4>
                {/* El cupo es un dato, no algo vivo: sin el punto que latía. */}
                <div className="flex items-center gap-1.5">
                    <Badge size="sm" variant={cupoMarcadores.lleno ? 'warning' : 'success'} uppercase={false}>
                        Marcadores {cupoMarcadores.activos} de {cupoMarcadores.limite}
                    </Badge>
                    <Badge size="sm" variant={cupoCaja.lleno ? 'info' : 'neutral'} uppercase={false}>
                        Caja {cupoCaja.activos} de {cupoCaja.limite}
                    </Badge>
                </div>
            </div>

            {puedeVincular && (
                <section data-surface="card" aria-label="Vincular un equipo" className="p-4 flex flex-col gap-3">
                    <div>
                        <p className="text-body font-black text-content">Vincular un equipo</p>
                        <p className="text-label text-content-3">Sale un ticket en la caja de la sucursal. Se escanea en el equipo, sin iniciar sesión. Sirve una vez y vence en 15 minutos.</p>
                    </div>
                    <SegmentedControl
                        label="Será"
                        layout="block"
                        options={[
                            { value: TIPOS_DE_KIOSCO.CAJA, label: 'Kiosco de caja', disabled: cupoCaja.lleno },
                            { value: TIPOS_DE_KIOSCO.MARCACION, label: 'Marcador', disabled: cupoMarcadores.lleno },
                        ]}
                        value={tipoTicket}
                        onChange={(v) => { setTipoTicket(v); setEnviado(null); }}
                        disabled={enviando}
                    />
                    <Button icon={Printer} loading={enviando} disabled={enviando || (tipoTicket === TIPOS_DE_KIOSCO.CAJA ? cupoCaja.lleno : cupoMarcadores.lleno)} onClick={imprimirTicket}>
                        Imprimir ticket en la sucursal
                    </Button>
                    {enviado && (
                        <Notice variant="success" icon={CheckCircle2}>
                            Ticket enviado. Escanéalo antes de las {hora12(enviado.vence)}.
                        </Notice>
                    )}
                </section>
            )}

            {/* CONTENEDOR DE LISTA ÚNICA */}
            <div className="relative min-h-[150px]">
                {loading ? (
                    <div className="absolute inset-0 p-2"><SkeletonText lines={4} /></div>
                ) : (
                    <div className="space-y-3">
                        {activeKiosks.length > 0 ? (
                            activeKiosks.map(kiosk => {
                                const isConfirming = confirmingId === kiosk.id;
                                const esCaja = tipoDeKiosco(kiosk) === TIPOS_DE_KIOSCO.CAJA;
                                const Icono = esCaja ? Receipt : Laptop;

                                return (
                                    <div key={kiosk.id} data-surface="card" data-tono={isConfirming ? 'danger' : undefined}
                                        className="flex flex-col p-4 transition-all duration-[var(--dur-slow)]">
                                        
                                        {/* FILA 1: INFORMACIÓN PRINCIPAL (Nunca se desborda gracias al min-w-0 y truncate) */}
                                        <div className="flex items-center justify-between gap-4">
                                            <div className="flex items-center gap-3 min-w-0">
                                                <div aria-hidden="true" className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 transition-colors ${isConfirming ? 'bg-danger/10 text-danger-text' : 'bg-surface-card-hover text-content-3'}`}>
                                                    <Icono size={20} strokeWidth={isConfirming ? 2.5 : 2} />
                                                </div>
                                                <div className="min-w-0">
                                                    <p className={`text-body font-black leading-tight truncate ${isConfirming ? 'text-danger-text' : 'text-content'}`}>
                                                        {kiosk.device_name}
                                                    </p>
                                                    <p className="text-label text-content-3 mt-0.5 truncate">
                                                        {isConfirming ? '¿Desconectar este equipo?' : `${rotuloDeKiosco(tipoDeKiosco(kiosk))} · vinculado el ${fechaTexto(kiosk.created_at)}`}
                                                    </p>
                                                </div>
                                            </div>
                                            
                                            {/* BOTÓN DE APAGAR (Se oculta al confirmar) */}
                                            {!isConfirming && (
                                                <Button variant="ghost" tone="danger" size="sm" icon={PowerOff} aria-label={esCaja ? 'Desconectar el kiosco de caja' : 'Desconectar el marcador'} iconOnly onClick={() => setConfirmingId(kiosk.id)} />
                                            )}
                                        </div>

                                        {/* 🚨 FILA 2: BOTONES DE CONFIRMACIÓN (Usamos grid-cols-2 para que se adapten perfecto al 50% de la tarjeta) */}
                                        {isConfirming && (
                                            <div className="grid grid-cols-2 gap-3 pt-3 mt-3 border-t border-danger/30 animate-in fade-in slide-in-from-top-2 duration-[var(--dur-base)]">
                                                <Button variant="secondary" disabled={isRevoking} onClick={() => setConfirmingId(null)}>Cancelar</Button>
                                                <Button variant="destructive" icon={Unplug} loading={isRevoking} disabled={isRevoking} onClick={() => executeRevoke(kiosk.id, kiosk.device_name)}>Desconectar</Button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        ) : (
                            <EmptyState compact icon={Laptop} title="Sin equipos vinculados"
                                subtitle={puedeVincular ? 'Imprime un ticket y escanéalo en el equipo.' : 'Pide al supervisor el ticket para vincular el equipo.'} />
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default FormDispositivos;