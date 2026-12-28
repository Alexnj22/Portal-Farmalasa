import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, Palmtree, RefreshCw } from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import LiquidDatePicker from '../../components/common/LiquidDatePicker';
import LiquidModal from '../../components/common/LiquidModal';
import Notice from '../../components/common/Notice';
import PieDeModal from '../../components/common/PieDeModal';
import PortalTextarea from '../../components/common/PortalTextarea';
import AvisoDeFalta from '../../components/common/AvisoDeFalta';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { irAlCampo } from '../../plataforma/irAlCampo';
import { fetchOwnVacationPlansActive } from '@nucleo/data/employeeSelfService';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fechaTexto, hoySV, sumarDias } from '@nucleo/utils/fecha';
import { AVISO_DE_CHOQUE, ESTADO_PARA_LA_PERSONA, faltaParaOtraFecha, finDeLasMismas, misVacaciones } from '@nucleo/utils/planDeVacaciones';

const larga = (d) => fechaTexto(d, { day: 'numeric', month: 'long', year: 'numeric' });
const corta = (d) => fechaTexto(d, { day: 'numeric', month: 'long' });
// El año una sola vez, salvo que crucen de un año a otro.
const periodo = (p) => `${(p.start_date.slice(0, 4) === p.end_date.slice(0, 4) ? corta : larga)(p.start_date)} al ${larga(p.end_date)}`;

function PedirOtraFecha({ plan, miId, onClose, onListo }) {
    const createRequest = useStaffStore(s => s.createRequest);
    const [inicio, setInicio] = useState('');
    const [motivo, setMotivo] = useState('');
    const [enviando, setEnviando] = useState(false);
    const falta = faltaParaOtraFecha(plan, { inicio, motivo }, hoySV());

    const enviar = async () => {
        if (falta || enviando) return;
        setEnviando(true);
        const ok = await createRequest(miId, 'VACATION_CHANGE', { vacation_plan_id: plan.id, requested_start: inicio }, motivo.trim());
        setEnviando(false);
        if (!ok) return; // el motivo ya salió en pantalla
        useToastStore.getState().showToast('Solicitud enviada',
            ok.metadata?.choca ? `${AVISO_DE_CHOQUE} Puede que no se apruebe.` : 'La responde Talento Humano.',
            ok.metadata?.choca ? 'warning' : 'success');
        onListo();
    };

    return (
        <LiquidModal open onClose={enviando ? undefined : onClose} maxWidth="max-w-md" ariaLabel="Pedir otra fecha">
            <LiquidModal.Header titulo="Pedir otra fecha" onClose={onClose} />
            <LiquidModal.Body>
              <div className="flex flex-col gap-4">
                <p className="text-body-sm text-content-2 font-medium">Ahora son del {periodo(plan)}.</p>
                <div data-campo="inicio">
                    <p className="text-caption font-black uppercase tracking-widest text-content-3 mb-1.5 ml-1">Empezar el</p>
                    <LiquidDatePicker value={inicio} onChange={(v) => setInicio(v || '')} min={sumarDias(hoySV(), 1)} max={sumarDias(hoySV(), 730)} />
                    {inicio && <p className="text-label text-content-2 font-medium mt-1.5 ml-1">Hasta el {larga(finDeLasMismas(plan, inicio))}, {plan.days} días.</p>}
                </div>
                <PortalTextarea label="Motivo" name="motivo" value={motivo} onChange={e => setMotivo(e.target.value)} rows={3} placeholder="Por qué necesitas otra fecha" />
              </div>
            </LiquidModal.Body>
            <PieDeModal izquierda={falta && !enviando ? <AvisoDeFalta motivo={falta.texto} onIr={() => irAlCampo(falta.campo)} /> : null}>
                <Button variant="ghost" onClick={onClose} disabled={enviando}>Cancelar</Button>
                <Button loading={enviando} disabled={!!falta} onClick={enviar}>Enviar</Button>
            </PieDeModal>
        </LiquidModal>
    );
}

/** Las vacaciones propias del plan del año, con «Pedir otra fecha». */
export default function MisVacaciones({ miId, solicitudes, onPedido }) {
    const [planes, setPlanes] = useState([]);
    const [error, setError] = useState(null);
    const [pidiendo, setPidiendo] = useState(null);

    const leer = useCallback(async () => {
        const { data, error: e } = await fetchOwnVacationPlansActive(miId);
        setError(e ?? null);
        if (!e) setPlanes(data || []);
    }, [miId]);
    // Se relee con las solicitudes: un cambio aprobado mueve la fecha.
    useEffect(() => { leer(); }, [leer, solicitudes]); // eslint-disable-line react-hooks/set-state-in-effect -- trae de la base

    const mias = useMemo(() => misVacaciones(planes, solicitudes, hoySV()), [planes, solicitudes]);

    if (error) {
        return (
            <Notice variant="danger" bloque icon={AlertTriangle}>
                <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span>No se pudieron cargar tus vacaciones. {mensajeAmigable(error)}</span>
                    <Button variant="secondary" size="sm" icon={RefreshCw} onClick={leer}>Volver a intentar</Button>
                </div>
            </Notice>
        );
    }
    if (!mias.length) return null;

    return (
        <section>
            <div className="mb-3"><TituloDeSeccion nivel="seccion">Tus vacaciones</TituloDeSeccion></div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                {mias.map(p => (
                    <div key={p.id} data-surface="card" className="p-4 flex flex-col gap-2">
                        <div className="flex items-start justify-between gap-2">
                            <p className="flex items-center gap-2 text-body font-black text-content min-w-0">
                                <Palmtree size={16} className="text-success shrink-0" strokeWidth={2} />
                                {periodo(p)}
                            </p>
                            <Badge variant={p.status === 'CONFIRMED' ? 'success' : 'warning'} size="sm">{ESTADO_PARA_LA_PERSONA[p.status]}</Badge>
                        </div>
                        <p className="text-label text-content-2 font-medium">{p.days} días</p>
                        {p.cambio && <p className="text-label text-content-2 font-medium">Pediste empezar el {larga(p.cambio.metadata.requested_start)}. Falta la respuesta.</p>}
                        {p.sePuedeCambiar && (
                            <div><Button variant="secondary" size="sm" icon={CalendarClock} onClick={() => setPidiendo(p)}>Pedir otra fecha</Button></div>
                        )}
                    </div>
                ))}
            </div>
            {pidiendo && <PedirOtraFecha plan={pidiendo} miId={miId} onClose={() => setPidiendo(null)}
                onListo={() => { setPidiendo(null); onPedido?.(); }} />}
        </section>
    );
}
