import Notice from '../../components/common/Notice';
import Button from '../../components/common/Button';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { avisosDelCambio, cambioDe, textoDelAlmuerzo, textoDelDia } from '@nucleo/utils/cambioDeTurno';
import { useVistaDelCambio } from '@nucleo/hooks/useCambioDeTurno';

const oRaya = (texto) => (texto && texto !== 'No especificado' ? texto : '—');

/**
 * El día de cada quien en un cambio de turno. Pendiente: cómo está y cómo queda
 * si se aprueba, o por qué no se puede. Resuelto: los turnos que se cambiaron.
 */
export default function HorariosDelCambio({ req, meta, onPuede }) {
    const { data: plan, sinLeer, leyendo, reintentar } = useVistaDelCambio(req, onPuede);
    const personas = [
        { id: req.employee_id ?? req.employee?.id, nombre: shortEmployeeName(req.employee), antes: meta.myShift },
        { id: meta.targetEmployeeId, nombre: shortEmployeeName(meta.targetEmployeeName), antes: meta.targetShift },
    ];
    return (
        <>
            {plan?.puede === false && <Notice variant="danger">No se puede aprobar: {plan.motivo}</Notice>}
            {avisosDelCambio(plan, personas).map((texto) => <Notice key={texto} variant="warning">{texto}</Notice>)}
            {meta.sinAceptacion && <Notice variant="info">Se aprobó sin que {shortEmployeeName(meta.targetEmployeeName)} lo aceptara.</Notice>}
            {sinLeer && (
                <Notice variant="warning" action={<Button variant="secondary" size="sm" onClick={reintentar}>Volver a intentar</Button>}>
                    No se pudo ver cómo quedan los horarios.
                </Notice>
            )}
            <div className="grid grid-cols-2 gap-2" aria-busy={leyendo}>
                {personas.map((p) => {
                    const cambio = cambioDe(plan, p.id);
                    const almuerzo = textoDelAlmuerzo(cambio?.despues);
                    return (
                        <div key={String(p.id)} data-surface="card" className="p-2.5">
                            <p className="text-micro font-black text-content-2 uppercase tracking-widest mb-0.5 truncate" title={p.nombre}>{p.nombre}</p>
                            {cambio ? (
                                <>
                                    <p className="text-label text-content-3">Ahora: {textoDelDia(cambio.antes)}</p>
                                    <p className="text-label font-black text-content">Queda: {textoDelDia(cambio.despues)}</p>
                                    {almuerzo && <p className="text-label text-content-3">{almuerzo}</p>}
                                </>
                            ) : <p className="text-label font-black text-content-2">{oRaya(p.antes)}</p>}
                        </div>
                    );
                })}
            </div>
        </>
    );
}
