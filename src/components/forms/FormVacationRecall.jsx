import React, { useMemo } from 'react';
import { AlertTriangle, Calendar, FileText, Palmtree } from 'lucide-react';
import TimePicker12 from '../common/TimePicker12';
import Checkbox from '../common/Checkbox';
import Notice from '../common/Notice';
import LiquidDatePicker from '../common/LiquidDatePicker';
import AvatarConEstado from '../common/AvatarConEstado';
import { useAuth } from '@nucleo/context/AuthContext';
import { formatDate } from '@nucleo/utils/helpers';
import PortalTextarea from '../common/PortalTextarea';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { clickable } from '@nucleo/utils/clickable';
import { hoySV } from '@nucleo/utils/fecha';
import { vacacionEnCurso, ingresoFueraDelPeriodo, horasDelIngreso } from '@nucleo/utils/reingresoYRecontratacion';

const FormVacationRecall = ({ formData, setFormData }) => {
    const { hasPermission } = useAuth();
    const horas = horasDelIngreso(formData);

    const emp = formData?.employee;

    // Detectar el rango de vacaciones activo desde el historial
    const activeVacation = useMemo(() => vacacionEnCurso(emp, hoySV()), [emp]);

    const vacStart = activeVacation?.date || formData?.vacStart;
    const vacEnd   = activeVacation?.metadata?.endDate || formData?.vacEnd;

    const set = (key, val) => setFormData(prev => ({ ...prev, [key]: val }));

    const labelClass = "text-caption font-black uppercase tracking-widest text-content-3 mb-1.5 block";

    return (
        <div className="space-y-4">
            {!hasPermission('schedules', 'can_edit') && (
                <Notice variant="warning">Autorizar un ingreso cambia el horario de ese día. Necesitas permiso para editar Horarios.</Notice>
            )}
            {/* Alerta */}
            <div className="bg-warning/10 border border-warning/30 rounded-2xl p-4 flex gap-3">
                <AlertTriangle size={18} className="text-warning shrink-0 mt-0.5" strokeWidth={2.5} />
                <div>
                    <p className="text-label font-black uppercase tracking-widest text-warning-text">Ingreso durante Vacaciones</p>
                    <p className="text-label text-warning-text/80 mt-0.5 leading-snug">
                        Este empleado está de vacaciones. Al autorizar su ingreso, las horas de ese día quedan como <b>horas debidas</b> a su favor.
                    </p>
                </div>
            </div>

            {/* Info empleado */}
            {emp && (
                <div data-surface="card" className="p-4 flex items-center gap-3">
                    <AvatarConEstado emp={emp} px={44} marco="" />
                    <div>
                        <p className="text-body font-black text-content">{shortEmployeeName(emp)}</p>
                        <div className="flex items-center gap-2 mt-0.5">
                            <Palmtree size={10} className="text-success" strokeWidth={2.5} />
                            <span className="text-caption text-success-text font-bold">
                                Vacaciones: {vacStart ? formatDate(vacStart) : '—'} → {vacEnd ? formatDate(vacEnd) : '—'}
                            </span>
                        </div>
                    </div>
                </div>
            )}

            {/* Fecha de ingreso */}
            <div>
                <label className={labelClass}>Fecha de ingreso</label>
                <LiquidDatePicker
                    value={formData?.recall_date || ''}
                    onChange={val => set('recall_date', val)}
                    icon={Calendar}
                    />
                {ingresoFueraDelPeriodo(formData?.recall_date, vacStart, vacEnd) && (
                    <p className="text-caption text-danger-text font-bold mt-1 ml-1">
                        ⚠ La fecha debe estar dentro del período de vacaciones ({formatDate(vacStart)} – {formatDate(vacEnd)})
                    </p>
                )}
            </div>

            {/* Las horas del día */}
            <div className="grid grid-cols-2 gap-3">
                <div>
                    <span className={rotuloCampo('text-content-2')}>Entrada</span>
                    <TimePicker12 value={formData?.recall_start || ''} onChange={val => set('recall_start', val)} />
                </div>
                <div>
                    <span className={rotuloCampo('text-content-2')}>Salida</span>
                    <TimePicker12 value={formData?.recall_end || ''} onChange={val => set('recall_end', val)} defaultMeridiem="PM" />
                </div>
            </div>
            <div className="space-y-2">
                <div className="flex items-center gap-2 min-h-[var(--tap-min)] cursor-pointer" {...clickable(() => set('recall_lunch', !formData?.recall_lunch))}>
                    <Checkbox checked={!!formData?.recall_lunch} size="sm" />
                    <span className="text-body-sm font-bold text-content">Almuerzo</span>
                </div>
                {formData?.recall_lunch && (
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <span className={rotuloCampo('text-content-2')}>Sale</span>
                            <TimePicker12 value={formData?.recall_lunch_start || ''} onChange={val => set('recall_lunch_start', val)} defaultMeridiem="PM" />
                        </div>
                        <div>
                            <span className={rotuloCampo('text-content-2')}>Regresa</span>
                            <TimePicker12 value={formData?.recall_lunch_end || ''} onChange={val => set('recall_lunch_end', val)} defaultMeridiem="PM" />
                        </div>
                    </div>
                )}
            </div>

            {/* Motivo */}
            <div>
                <label className={labelClass}>Motivo / Autorización</label>
                <PortalTextarea
                    rows={3}
                    placeholder="Ej: Urgencia operativa, cobertura de sucursal, evento especial..."
                    value={formData?.recall_reason || ''}
                    onChange={e => set('recall_reason', e.target.value)}
                />
            </div>

            {/* Nota informativa */}
            <div className="bg-chart-1/10 border border-chart-1/30 rounded-xl p-3 flex gap-2">
                <FileText size={13} className="text-chart-1-text shrink-0 mt-0.5" strokeWidth={2.5} />
                <p className="text-caption text-chart-1-text leading-snug">
                    {horas > 0 ? <b>Quedan {horas} horas debidas por ese día. </b> : null}El almuerzo no se cuenta.
                </p>
            </div>
        </div>
    );
};

export default FormVacationRecall;
