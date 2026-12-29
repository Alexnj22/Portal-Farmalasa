import React, { useState, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ClipboardList, Plus, RefreshCw } from 'lucide-react';
import Button from '../../components/common/Button';
import ConfirmModal from '../../components/common/ConfirmModal';
import FilterBar from '../../components/common/FilterBar';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { EmptyState } from '../../components/common/StateViews';
import { RequestCard, ModalSolicitud } from '../solicitudes/TarjetaSolicitud';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useNowTick } from '@nucleo/hooks/useNowTick';
import { useRecargarAlVolver } from '@nucleo/hooks/useRecargarAlVolver';
import { useDecidirSolicitud } from '@nucleo/hooks/useDecidirSolicitud';
import { puedeDecidirSolicitud, sePuedeCancelarPropia } from '@nucleo/utils/bandejaDeSolicitudes';
import { misSolicitudes } from '@nucleo/utils/misDocumentos';
import { TIPOS_PARA_UNO_MISMO } from '@nucleo/utils/solicitudPersonal';
import { salaDelUsuario } from '@nucleo/utils/salaDelUsuario';

import MisVacaciones from './MisVacaciones';

const ModalNuevaPersonal = lazy(() => import('../solicitudes/ModalNuevaPersonal'));

/**
 * Las solicitudes PROPIAS, dentro de «Mis documentos»: pedir, ver cómo van,
 * cancelar lo pendiente y contestar los cambios de turno que esperan la
 * respuesta de uno. No necesita el permiso de Solicitudes personales: qué se
 * puede leer, pedir y contestar lo decide la base.
 */
export default function MisSolicitudes() {
    const { user, hasPermission, getScope } = useAuth();
    const miId = String(user?.id ?? '');
    const requests      = useStaffStore(s => s.requests);
    const cargando      = useStaffStore(s => s.isLoadingRequests);
    const error         = useStaffStore(s => s.requestsError);
    const fetchRequests = useStaffStore(s => s.fetchRequests);
    const leerUna       = useStaffStore(s => s._solicitudParaDecidir);
    const cancelRequest = useStaffStore(s => s.cancelRequest);
    const employees     = useStaffStore(s => s.employees);
    const holidays      = useStaffStore(s => s.holidays);
    const personas      = useStaffStore(s => s.personasDeSolicitudes);
    const ahora = useNowTick(60_000);

    const [abierta, setAbierta]       = useState(null); // { req, accionInicial }
    const [nueva, setNueva]           = useState(false);
    const [cancelarId, setCancelarId] = useState(null);

    const recargar = useCallback(() => { if (miId) fetchRequests({ soloMiasId: miId }); }, [fetchRequests, miId]);
    useEffect(() => { recargar(); }, [recargar]);
    useEffect(() => {
        window.addEventListener('requests-updated', recargar);
        return () => window.removeEventListener('requests-updated', recargar);
    }, [recargar]);
    useRecargarAlVolver(recargar);

    const { porContestar, mias } = useMemo(() => misSolicitudes(requests, miId), [requests, miId]);

    const empleadosPorId = useMemo(() => {
        const m = new Map((employees || []).map(e => [String(e.id), e]));
        Object.entries(personas || {}).forEach(([id, p]) => { if (!m.has(id)) m.set(id, p); });
        return m;
    }, [employees, personas]);

    /* El aviso abre ESA solicitud. Se lee por su id y no de la lista: el cambio
     * de turno ya cerrado no está en la de la otra persona. */
    const [searchParams, setSearchParams] = useSearchParams();
    const pedida = searchParams.get('solicitud');
    const accion = searchParams.get('accion');
    useEffect(() => {
        if (!pedida) return;
        let vivo = true;
        leerUna(pedida).then((req) => {
            if (!vivo) return;
            if (req) setAbierta({ req, accionInicial: accion === 'rechazar' ? 'reject' : null });
            else useToastStore.getState().showToast('No se pudo abrir la solicitud', 'Puede que ya no esté disponible. Intenta de nuevo.', 'error');
            setSearchParams((antes) => {
                const q = new URLSearchParams(antes);
                q.delete('solicitud'); q.delete('accion');
                return q;
            }, { replace: true });
        });
        return () => { vivo = false; };
    }, [pedida, accion, leerUna, setSearchParams]);

    const alAplicar = useCallback(() => { setAbierta(null); recargar(); }, [recargar]);
    const { decidir, ocupado } = useDecidirSolicitud({ onAplicado: alAplicar });

    const cancelar = async () => {
        // `false` es un error que nadie explicó; YA_AVISADO ya dejó su motivo.
        const ok = await cancelRequest(cancelarId);
        if (ok === false) useToastStore.getState().showToast('No se pudo cancelar', 'La solicitud sigue pendiente. Intenta de nuevo.', 'error');
        setCancelarId(null);
        recargar();
    };

    const grupo = (titulo, filas) => (
        <section>
            <div className="mb-3"><TituloDeSeccion nivel="seccion">{titulo}</TituloDeSeccion></div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                {filas.map(req => (
                    <RequestCard key={req.id} req={req} empleadosPorId={empleadosPorId} ahora={ahora}
                        onOpen={(r) => setAbierta({ req: r, accionInicial: null })} />
                ))}
            </div>
        </section>
    );

    const req = abierta ? ((requests || []).find(r => r.id === abierta.req.id) ?? abierta.req) : null;
    const primeraCarga = cargando && !porContestar.length && !mias.length;

    return (
        <>
            <div className="flex justify-end">
                <FilterBar acciones={[{
                    key: 'nueva', icon: Plus, label: 'Nueva solicitud', variant: 'primary',
                    onClick: () => setNueva(true),
                }]} />
            </div>

            <MisVacaciones miId={miId} solicitudes={requests} onPedido={recargar} />

            {primeraCarga ? (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                    {[1, 2, 3].map(i => <div key={i} className="skeleton rounded-card h-32" />)}
                </div>
            ) : error ? (
                <EmptyState icon={AlertTriangle} iconClass="text-danger" glowClass="bg-danger/30"
                    title="No se pudieron cargar tus solicitudes" subtitle={mensajeAmigable(error)}
                    action={<Button icon={RefreshCw} onClick={recargar}>Volver a intentar</Button>} />
            ) : !porContestar.length && !mias.length ? (
                <EmptyState icon={ClipboardList} title="Todavía no has pedido nada"
                    subtitle="Aquí pides vacaciones, permisos, constancias y cambios de turno, y ves cómo van." />
            ) : (
                <div className="space-y-6">
                    {porContestar.length > 0 && grupo('Esperan tu respuesta', porContestar)}
                    {mias.length > 0 && grupo('Lo que pediste', mias)}
                </div>
            )}

            {req && (
                <ModalSolicitud key={req.id} req={req}
                    canApprove={puedeDecidirSolicitud(req, { miId, miSala: salaDelUsuario(user), hasPermission, getScope })}
                    employeesById={empleadosPorId}
                    accionInicial={abierta.accionInicial}
                    ocupado={ocupado}
                    onCerrar={() => !ocupado && setAbierta(null)}
                    onDecidir={decidir}
                    onResuelto={recargar}
                    accionPropia={sePuedeCancelarPropia(req, miId) ? {
                        label: 'Cancelar solicitud',
                        onClick: (r) => { setAbierta(null); setCancelarId(r.id); },
                    } : null}
                />
            )}

            <ConfirmModal isOpen={!!cancelarId} onClose={() => setCancelarId(null)} onConfirm={cancelar}
                title="Cancelar solicitud"
                message="¿Seguro que quieres cancelar esta solicitud? No se puede deshacer."
                confirmText="Sí, cancelar" cancelText="No" isDestructive={true} />

            {nueva && (
                <Suspense fallback={null}>
                    <ModalNuevaPersonal onClose={() => setNueva(false)} sujetoId={user?.id}
                        tipos={TIPOS_PARA_UNO_MISMO}
                        empleados={employees || []} solicitudes={requests || []} holidays={holidays}
                        onEnviado={recargar} />
                </Suspense>
            )}
        </>
    );
}
