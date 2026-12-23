/* Los días que cambiaron después de pagada su quincena (2026-12-23): la
 * diferencia va en la planilla siguiente, con su fecha y su motivo. A favor
 * entra sola; en contra, o con algo sin decidir, espera a Talento Humano y
 * frena la aprobación en la base (`planilla_falta_para_aprobar`).
 *
 * Los textos y las acciones salen del núcleo (`utils/planilla`), los mismos de
 * la app. Quién decidió y por qué lo anota la base. */
import React, { useCallback, useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import Badge from '../common/Badge';
import Button from '../common/Button';
import AvatarConEstado from '../common/AvatarConEstado';
import PromptModal from '../common/PromptModal';
import { decidirAjustes, fetchAjustesPendientes } from '@nucleo/data/payroll';
import { accionesDeAjuste, lecturaDeAjuste } from '@nucleo/utils/planilla';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';

export default function AjustesDePlanilla({ canEdit, userId, version }) {
    const employees = useStaffStore((s) => s.employees);
    const { showToast } = useToastStore();
    const [ajustes, setAjustes] = useState([]);
    const [error, setError] = useState(null);
    const [ocupado, setOcupado] = useState(null);
    const [pide, setPide] = useState(null); // { a, accion }

    const cargar = useCallback(async () => {
        const { data, error: e } = await fetchAjustesPendientes();
        setError(e || null);
        if (!e) setAjustes(data || []);
    }, []);
    useEffect(() => { cargar(); }, [cargar, version]); // eslint-disable-line react-hooks/set-state-in-effect -- lectura al abrir y al regenerar

    const decidir = async (a, accion, nota = null) => {
        setPide(null);
        setOcupado(a.id);
        const { error: e } = await decidirAjustes([a.id], accion.que, nota);
        setOcupado(null);
        if (e) { showToast('No se guardó', mensajeAmigable(e), 'error'); return; }
        showToast('Listo', 'Genera la planilla otra vez para que entre.', 'success');
        cargar();
    };

    if (error) {
        return (
            <div data-surface="card" className="px-5 py-3 flex items-center justify-between gap-3">
                <p className="text-label font-bold text-danger">No se pudieron leer los ajustes de quincenas anteriores.</p>
                <Button size="sm" variant="secondary" onClick={cargar}>Reintentar</Button>
            </div>
        );
    }
    if (!ajustes.length) return null;

    return (
        <div data-surface="card" className="overflow-hidden">
            <div className="px-5 py-4 flex items-center gap-3 border-b border-border-card">
                <CalendarClock size={16} className="text-content-2" strokeWidth={2} />
                <p className="text-body-sm font-black text-content flex-1">Ajustes de quincenas anteriores</p>
                <Badge variant="neutral" size="sm">{ajustes.length}</Badge>
            </div>
            <div className="divide-y divide-border-card">
                {ajustes.map((a) => {
                    const emp = (employees || []).find((e) => String(e.id) === String(a.employee_id));
                    const de = { activo: (emp?.status || 'ACTIVO').toUpperCase() === 'ACTIVO', propio: String(a.employee_id) === String(userId) };
                    const l = lecturaDeAjuste(a, de);
                    return (
                        <div key={a.id} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                            <div className="flex flex-col gap-0.5 min-w-0">
                                <div className="flex items-center gap-2 min-w-0">
                                    {emp && <AvatarConEstado emp={emp} px={28} marco="" />}
                                    <span className="text-label font-bold text-content truncate">{emp ? shortEmployeeName(emp) : '—'}</span>
                                    {l.monto !== 0 && <span className={`text-label font-black ${l.monto < 0 ? 'text-danger' : 'text-success-text'}`}>{formatMoney(l.monto)}</span>}
                                    {l.banco !== 0 && <Badge variant="neutral" size="sm">{l.banco} h al banco</Badge>}
                                </div>
                                <span className="text-caption text-content-2">{l.fecha} · {a.motivo}</span>
                                <span className={`text-caption ${l.espera ? 'text-warning-text font-bold' : 'text-content-3'}`}>{l.estado}</span>
                            </div>
                            {canEdit && (
                                <div className="flex gap-2">
                                    {accionesDeAjuste(a, de).map((x) => (
                                        <Button key={x.que} size="sm" variant="secondary" disabled={ocupado === a.id}
                                            onClick={() => (x.nota ? setPide({ a, accion: x }) : decidir(a, x))}>{x.label}</Button>
                                    ))}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            <PromptModal isOpen={!!pide} onClose={() => setPide(null)} required title={pide?.accion.label}
                message="El motivo queda guardado con tu nombre." placeholder="Motivo" confirmText="Guardar"
                onConfirm={(t) => decidir(pide.a, pide.accion, t.trim())} />
        </div>
    );
}
