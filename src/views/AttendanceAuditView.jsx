import React, { useMemo, useRef, useState, useCallback, useEffect } from "react";
import CuerpoDialogo from '../components/common/CuerpoDialogo';
import AvatarConEstado from '../components/common/AvatarConEstado';
import CarrilCards from '../components/common/CarrilCards';
import StatCard from '../components/common/StatCard';
import Button from '../components/common/Button';
import PromptModal from '../components/common/PromptModal';
import Badge from '../components/common/Badge';
import Notice from '../components/common/Notice';
import { EmptyState } from '../components/common/StateViews';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle, ChevronDown, ArrowRight,
  Bot, ShieldAlert, Pencil, Building2, X, Plus, ArrowRightLeft,
  Palmtree, CheckCircle2, LogIn, LogOut, Clock, Calendar, Check,
  Baby, Coffee, Loader2, ShieldCheck, LockKeyhole, CalendarRange,
  Users, TrendingUp, Download, RefreshCw,
} from "lucide-react";
import { hora12 } from '@nucleo/utils/hora';
import { useMarcasEnVivo } from '@nucleo/hooks/useMarcasEnVivo';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useAuth } from "@nucleo/context/AuthContext";
import { useToastStore } from "@nucleo/store/toastStore";
import ModalShell from "../components/common/ModalShell";
import GlassViewLayout from "../components/GlassViewLayout";
import LiquidSelect from '../components/common/LiquidSelect';
import ViewTabBar from '../components/common/ViewTabBar';
import FilterBar from '../components/common/FilterBar';
import PeriodStepper from '../components/common/PeriodStepper';
import TimePicker12 from '../components/common/TimePicker12';
import { smartFilter } from '@nucleo/utils/searchUtils';
import {
    fetchPendingShiftExceptions, fetchQuincenaTimesheets, approveTimesheetsBulk,
    closeQuincenaTimesheets, marcarMarcajesRevisados, resolverTurnoExtra, TEXTO_DE_HORAS,
    fetchPendientesDeQuincena, avisoAsistenciaSinLeer, textoDePendientes, fetchHorariosDeSemanas,
    buildCSTDate,
} from '@nucleo/data/attendanceAudit';
import NocturnalLegalInfo from '../components/common/NocturnalLegalInfo';
import PortalTextarea from '../components/common/PortalTextarea';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { registrarEgreso } from '@nucleo/data/egreso';
import { getMondayOfCurrentWeek, fmtTimeCSTStr, formatTime12h, isEditedPunch, isAutoPunch,
         isPendingPunch, motivoDeAlerta, getCurrentQuincenaStart, getQuincenaEnd, prevQuincena, nextQuincena }
    from '@nucleo/utils/quincena';
import { descargarArchivo } from '../plataforma/descargas';
import { fechaTexto, lunesDe, sumarDias } from '@nucleo/utils/fecha';
import { auditarDia, horarioDeLaSemana, indexarHorarios, resumenDeQuincena, RESUMEN_VACIO, ROTULO_MARCA, tiposDeMarcaParaCorregir } from '@nucleo/utils/auditoriaDeTiempos';
import { aHora, aMinutos } from '@nucleo/utils/turnoDelDia';

import IconoEnCaja from '../components/common/IconoEnCaja';
import PorDecidirPanel from '../components/asistencia/PorDecidirPanel';
// ── Constants ─────────────────────────────────────────────────────────────────
const EMPTY_ARRAY = [];
const PUNCH_TYPE_LABELS = ROTULO_MARCA;   // núcleo (`auditoriaDeTiempos`)
const PUNCH_TYPE_OPTIONS = [
  { value: 'IN',            label: 'Entrada' },
  { value: 'OUT',           label: 'Salida' },
  { value: 'OUT_LUNCH',     label: 'Salida almuerzo' },
  { value: 'IN_LUNCH',      label: 'Regreso almuerzo' },
  { value: 'OUT_LACTATION', label: 'Salida lactancia' },
  { value: 'IN_LACTATION',  label: 'Regreso lactancia' },
  { value: 'OUT_EARLY',     label: 'Salida anticipada' },
  { value: 'OUT_BUSINESS',  label: 'Gestión externa' },
];
const DAY_NAMES_SHORT = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
const DAY_NAMES_FULL  = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];

// Role hierarchy (lower index = higher rank)
const ROLE_KEYWORDS = [
  ['JEFE','JEFA','GERENTE','GERENTA'],
  ['SUBJEFE','SUBJEFA'],
  ['SUPERVISOR','SUPERVISORA'],
  ['REGENTE'],
  ['FARMACéUTICO','FARMACéUTICA','FARMACEUTICO','FARMACEUTICA'],
  ['DEPENDIENTE'],
  ['ASISTENTE','AUXILIAR'],
  ['CAJERO','CAJERA'],
  ['BODEGUERO','BODEGUERA'],
];
function getRoleOrder(role) {
  const r = (role || '').toUpperCase();
  const idx = ROLE_KEYWORDS.findIndex(group => group.some(k => r.includes(k)));
  return idx === -1 ? 99 : idx;
}


// Las horas y los bordes de la quincena viven en `utils/quincena.js`, con
// sus tres hermanas de `data/attendanceAudit.js`: es matemática pura y adentro
// de esta vista de 1.497 líneas no se podía probar.

// ── Branch sort ───────────────────────────────────────────────────────────────
function getBranchSortKey(name, id) {
  if (!id || id === 'sin-sucursal') return 'zz_sin';
  const n = (name || '').toLowerCase().trim();
  if (n.includes('popular'))  return '00_popular';
  if (n.includes('salud')) {
    const num = (n.match(/\d+/) || ['0'])[0].padStart(3, '0');
    return `10_salud_${num}`;
  }
  if (n.includes('bodega'))   return '80_bodega';
  if (n.includes('admin'))    return '90_admin';
  return `50_${n}`;
}

// ── Mock data ─────────────────────────────────────────────────────────────────
function buildMockData() {
  const monday = getMondayOfCurrentWeek();
  const dates = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().slice(0, 10);
  });
  const [mon, tue, wed, thu, fri] = dates;
  const SHIFT = { id: 999, name: 'Apertura', start_time: '08:00:00', end_time: '17:00:00', start: '08:00', end: '17:00' };
  const mkDay = (ex = {}) => ({ shiftId: '999', lunchStart: '12:00', hasLunch: true, ...ex });
  const sched = { 1: mkDay(), 2: mkDay(), 3: mkDay(), 4: mkDay(), 5: mkDay(), 6: { isOff: true }, 0: { isOff: true } };
  return {
    branches: [{ id: 1, name: 'Sucursal Centro' }, { id: 2, name: 'Sucursal Norte' }],
    shifts: [SHIFT],
    employees: [
      {
        id: 'DEMO_1', name: 'Ana García', branchId: 1, role: 'Cajera',
        weeklySchedule: sched,
        attendance: [
          // Lunes: completo OK, entrada tarde
          { id: 'd1a', timestamp: `${mon}T14:08:00Z`, type: 'IN',        details: {}, branch_id: 1 },
          { id: 'd1b', timestamp: `${mon}T18:06:00Z`, type: 'OUT_LUNCH', details: {}, branch_id: 1 },
          { id: 'd1c', timestamp: `${mon}T19:05:00Z`, type: 'IN_LUNCH',  details: {}, branch_id: 1 },
          { id: 'd1d', timestamp: `${mon}T23:05:00Z`, type: 'OUT',       details: {}, branch_id: 1 },
          // Martes: solo entrada → inconsistencia
          { id: 'd1e', timestamp: `${tue}T14:10:00Z`, type: 'IN',        details: {}, branch_id: 1 },
        ],
      },
      {
        id: 'DEMO_2', name: 'Carlos Mejía', branchId: 1, role: 'Bodeguero',
        weeklySchedule: sched,
        attendance: [
          // Lunes: salida corregida manualmente
          { id: 'd2a', timestamp: `${mon}T14:09:00Z`, type: 'IN',        details: {}, branch_id: 1 },
          { id: 'd2b', timestamp: `${mon}T18:07:00Z`, type: 'OUT_LUNCH', details: {}, branch_id: 1 },
          { id: 'd2c', timestamp: `${mon}T19:06:00Z`, type: 'IN_LUNCH',  details: {}, branch_id: 1 },
          { id: 'd2d', timestamp: `${mon}T23:02:00Z`, type: 'OUT',
            details: { manualAudit: true, auditedByName: 'Supervisora Gómez', reason: 'Salida ajustada por cierre de caja tarde' }, branch_id: 1 },
          // Miércoles: OUT_EARLY pendiente TH
          { id: 'd2e', timestamp: `${wed}T14:07:00Z`, type: 'IN',        details: {}, branch_id: 1 },
          { id: 'd2f', timestamp: `${wed}T19:30:00Z`, type: 'OUT_EARLY',
            details: { pendingHRReview: true, skipReason: 'Empleado salió sin autorización de supervisor' }, branch_id: 1 },
        ],
      },
      {
        id: 'DEMO_3', name: 'María López', branchId: 2, role: 'Asistente Farmacéutica',
        weeklySchedule: sched,
        attendance: [
          // Jueves: solo entrada, salida auto-generada
          { id: 'd3a', timestamp: `${thu}T14:05:00Z`, type: 'IN',  details: {}, branch_id: 2 },
          { id: 'd3b', timestamp: `${thu}T23:00:00Z`, type: 'OUT',
            details: { autoInserted: true, pendingHRReview: true, reason: 'Salida no registrada. Se generó sola.' }, branch_id: 2 },
        ],
      },
      {
        id: 'DEMO_4', name: 'Pedro Jiménez', branchId: 2, role: 'Auxiliar',
        weeklySchedule: sched,
        attendance: [
          // Viernes: marcó en Sucursal Centro (cross-branch)
          { id: 'd4a', timestamp: `${fri}T14:12:00Z`, type: 'IN',  details: {}, branch_id: 1 },
          { id: 'd4b', timestamp: `${fri}T23:03:00Z`, type: 'OUT', details: {}, branch_id: 1 },
        ],
      },
    ],
    timesheets: [
      { id:'ts1', employee_id:'DEMO_1', work_date:mon, regular_hours:8.0, overtime_hours:0, late_minutes:8,  status:'PENDING',     actual_start_time:`${mon}T14:08:00Z`, actual_end_time:`${mon}T23:05:00Z` },
      { id:'ts2', employee_id:'DEMO_2', work_date:mon, regular_hours:8.0, overtime_hours:0, late_minutes:9,  status:'PENDING',     actual_start_time:`${mon}T14:09:00Z`, actual_end_time:`${mon}T23:02:00Z` },
      { id:'ts3', employee_id:'DEMO_3', work_date:thu, regular_hours:9.0, overtime_hours:0, late_minutes:0,  status:'AUTO_PUNCHED',actual_start_time:`${thu}T14:05:00Z`, actual_end_time:`${thu}T23:00:00Z` },
      { id:'ts4', employee_id:'DEMO_4', work_date:fri, regular_hours:8.0, overtime_hours:0, late_minutes:12, status:'PENDING',     actual_start_time:`${fri}T14:12:00Z`, actual_end_time:`${fri}T23:03:00Z` },
    ],
  };
}


// ── DayCorrectionModal ────────────────────────────────────────────────────────
function DayCorrectionModal({ isOpen, onClose, emp, dateStr, dayPunches, turno, dayConfig, isDemoMode, onSave, user, branchNameById }) {
  const [newType, setNewType] = useState('');
  const [newTime, setNewTime] = useState('');
  const [reason,  setReason]  = useState('');
  const [saving,  setSaving]  = useState(false);

  useEffect(() => { if (isOpen) { setNewType(''); setNewTime(''); setReason(''); } }, [isOpen]);

  // Must be before early return — Rules of Hooks
  // La lista de marcas que se pueden agregar: núcleo (`tiposDeMarcaParaCorregir`), la misma de la app.
  const availablePunchTypes = useMemo(() => tiposDeMarcaParaCorregir(dayConfig), [dayConfig]);

  if (!isOpen || !emp || !dateStr) return null;

  const dow    = new Date(dateStr + 'T12:00:00Z').getUTCDay();
  const fmtDia = `${DAY_NAMES_FULL[dow]} ${new Date(dateStr + 'T12:00:00Z').getUTCDate()} de ${fechaTexto(dateStr, { month: 'long' })}`;

  // El turno del día lo resolvió `resolverTurnoDelDia` (vía `auditarDia`):
  // las horas propias del día mandan sobre las del catálogo, así que un día con
  // `customStart` y sin turno del catálogo SÍ tiene horario.
  const conHorario = !!turno?.trabaja;

  const handleAdd = async () => {
    if (!newType || !newTime) return;
    setSaving(true);
    try {
      await onSave({ type: newType, time: newTime, reason: reason.trim() });
      setNewType(''); setNewTime(''); setReason('');
    } catch (e) {
        console.error('AttendanceAuditView.jsx: ', e);
        useToastStore.getState().showToast('No se pudo guardar', 'La marca no se registró. Intenta de nuevo.', 'error');
    } finally { setSaving(false); }
  };

  return (
    <ModalShell open={isOpen} onClose={onClose} maxWidthClass="max-w-lg" surface={null} ariaLabel={`Corrección de marcación · ${fmtDia}`}>
      {/* El contenedor y la cabecera los pone `CuerpoDialogo`: hoja en el
          teléfono, panel centrado en escritorio. Antes eran un `bg-surface-card
          backdrop-blur-2xl` a mano —o sea material escrito en clases, no en
          `data-surface`— más su propia fila de título con la ✕. */}
      <CuerpoDialogo titulo="Corrección de marcación" subtitulo={fmtDia} icono={Calendar}
        anchoEscritorio="max-w-lg">
        <div className="space-y-4 text-left">

          {/* Horario planificado */}
          {conHorario ? (
            <div className="flex items-start gap-3 bg-brand/[0.07] border border-brand/15 rounded-2xl px-4 py-3.5">
              <Calendar size={15} className="text-brand-text shrink-0 mt-0.5" strokeWidth={2.5} />
              <div>
                <p className="text-micro font-black uppercase tracking-widest text-brand-text mb-1">Horario planificado</p>
                <p className="text-body-lg font-black text-content">
                  {turno.nombre} · {formatTime12h(turno.inicio)} – {formatTime12h(turno.fin)}
                </p>
                {turno.pausa && (
                  <p className="text-label text-content-3 font-bold mt-0.5">
                    Almuerzo {formatTime12h(turno.pausa.inicio)} – {formatTime12h(aHora(aMinutos(turno.pausa.inicio) + turno.pausa.minutos))}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div data-surface="card" className="bg-surface-card-hover/80 px-4 py-3">
              <p className="text-label font-bold text-content-3">Sin horario planificado para este día</p>
            </div>
          )}

          {/* Marcajes actuales */}
          <div>
            <p className="text-micro font-black uppercase tracking-widest text-content-2 mb-2 px-0.5">Marcaciones del día</p>
            {dayPunches.length === 0 ? (
              <p className="text-body-sm text-content-3 font-bold">Sin marcaciones registradas</p>
            ) : (
              <div className="space-y-1.5">
                {dayPunches.map(p => (
                  <div key={p.id} data-surface="card" className="flex items-center gap-3 border-divider px-4 py-2.5">
                    <div className="flex-1 min-w-0">
                      <p className="text-body-sm font-black text-content">{PUNCH_TYPE_LABELS[p.type] || p.type}</p>
                      <p className="text-label font-bold text-content-3">{fmtTimeCSTStr(p.timestamp)}</p>
                      {(() => { const bid = p.details?.audit_info?.branchId ?? p.branch_id; return bid && branchNameById.get(String(bid)) && String(bid) !== String(emp.branchId) ? (
                        <p className="text-micro font-black text-chart-1-text flex items-center gap-1 mt-0.5">
                          <ArrowRightLeft size={8} /> Apoyo {branchNameById.get(String(bid))}
                        </p>
                      ) : null; })()}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {isAutoPunch(p)    && <Badge variant="chart-3" size="sm" uppercase={false}>Auto</Badge>}
                      {isPendingPunch(p) && <Badge variant="warning" size="sm" uppercase={false}>Pend. TH</Badge>}
                      {isEditedPunch(p)  && <Badge variant="success" size="sm" uppercase={false}>Editado</Badge>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Agregar marcaje */}
          <div data-surface="card" className="bg-surface-card-hover/70 p-4 space-y-3">
            <p className="text-micro font-black uppercase tracking-widest text-content-3 flex items-center gap-1.5">
              <Plus size={10} strokeWidth={3} /> Agregar marcación
            </p>
            <div className="grid grid-cols-2 gap-2">
              <LiquidSelect value={newType} onChange={setNewType} options={availablePunchTypes} placeholder="Tipo" compact clearable={false} />
              <TimePicker12
                value={newTime} onChange={setNewTime}
                className="bg-surface-card border border-divider rounded-2xl"
              />
            </div>
            <PortalTextarea
                value={reason}
                onChange={e => setReason(e.target.value)}
                placeholder="Razón de la corrección (opcional)"
                rows={2}
            />
            <div className="flex items-center justify-between gap-2">
              <p className="text-caption font-bold text-content-3">
                Por: <span className="text-content-2">{user?.name ? shortEmployeeName(user) : (user?.email || '—')}</span>
              </p>
              <Button disabled={saving || !newType || !newTime} onClick={handleAdd}>{saving ? '...' : <><Check size={12} strokeWidth={3} /> Guardar</>}</Button>
            </div>
          </div>

          {isDemoMode && (
            <div className="bg-warning/10 border border-warning/30 rounded-2xl px-4 py-2.5">
              <p className="text-caption text-warning-text font-bold text-center">Modo demo. Los cambios no se guardan.</p>
            </div>
          )}
        </div>
      </CuerpoDialogo>
    </ModalShell>
  );
}

// ── DayCard ───────────────────────────────────────────────────────────────────
function DayCard({ dateStr, emp, horario, shiftById, timesheets, homeBranchId, branchNameById, onCorrect, onMarkReviewed, reviewedPunchIds, now }) {
  // Qué pasó ese día: `auditarDia` (núcleo, la misma regla que la app).
  const {
    dayD, dow, isFuture, isToday, dayConfig, isNoSchedule, isOff, trabajoSinHorario, turno, shiftStart, shiftEnd,
    dayPunches, entryPunch, exitPunch, lunchOut, lunchIn, ts, inconsistencies,
    isAutoDay, isPendDay, isEditedDay, editedInfo, crossBranchName, lateMin,
  } = useMemo(() => auditarDia({ dateStr, emp, horario, shiftById, timesheets, homeBranchId, branchNameById, reviewedPunchIds, now }),
    [dateStr, emp, horario, shiftById, timesheets, homeBranchId, branchNameById, reviewedPunchIds, now]);

  const cardBg = isToday
    ? 'bg-brand/[0.09] border-brand/25 shadow-[var(--shadow-glow-brand-sm)]'
    : isFuture
    ? 'bg-surface-card-hover border-divider'
    : 'bg-surface-card border-divider shadow-[var(--shadow-elevation-sm)]';

  return (
    <div className={`rounded-card border p-4 transition-all duration-[var(--dur-base)] ${cardBg}`}>
      {/* Header row */}
      <div className="flex items-start gap-3">
        {/* Date pill */}
        <div className={`w-11 h-11 rounded-2xl flex flex-col items-center justify-center shrink-0 ${isToday ? 'bg-brand text-white' : isOff ? 'bg-surface-card-hover text-content-3' : 'bg-surface-card-hover text-content-2'}`}>
          <span className="text-micro font-black uppercase tracking-widest leading-none">{DAY_NAMES_SHORT[dow]}</span>
          <span className="text-body-xl font-black leading-tight">{dayD.getUTCDate()}</span>
        </div>

        {/* Info */}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
            <span className="text-body-sm font-black text-content">{DAY_NAMES_FULL[dow]}</span>
            {isToday && <Badge variant="info" tone="solid" size="sm">Hoy</Badge>}
            {isOff && (
              isNoSchedule
                ? <Badge size="sm">Sin turno</Badge>
                : <Badge size="sm">Libre</Badge>
            )}
            {trabajoSinHorario && <Badge variant="warning" size="sm">Trabajó sin horario</Badge>}
            {isFuture && !isOff && <span className="text-micro font-black uppercase tracking-widest text-content-2 px-1">Próximo</span>}
            {!isOff && !isFuture && inconsistencies.length > 0 && !ts?.absence_type && (
              <Badge variant="danger" size="sm">{inconsistencies.length} falta{inconsistencies.length > 1 ? 'n' : ''}</Badge>
            )}
            {isAutoDay  && <Badge variant="chart-3" size="sm">Auto-marcado</Badge>}
            {isPendDay  && <Badge variant="warning" size="sm">Pend. TH</Badge>}
            {isEditedDay && <Badge variant="success" size="sm" icon={Check}>Editado</Badge>}
            {crossBranchName && (
              <Badge variant="chart-1" size="sm" icon={ArrowRightLeft}>Apoyo {crossBranchName}</Badge>
            )}
            {ts?.is_absent && ts?.absence_type === 'VACATION'   && <Badge variant="success" size="sm" icon={Palmtree}>Vacación</Badge>}
            {ts?.is_absent && ts?.absence_type === 'DISABILITY' && <Badge variant="danger" size="sm">Incapacidad</Badge>}
            {ts?.is_absent && ts?.absence_type === 'PERMIT'     && <Badge variant="success" size="sm">Permiso</Badge>}
            {ts?.is_absent && !ts?.absence_type && !isOff && !isFuture && <Badge size="sm">Ausente</Badge>}
            {/* Falta una marca (p. ej. la entrada) pero hay otras: no es ausencia, lo revisa Talento Humano. */}
            {ts?.status === 'INCOMPLETE' && <Badge variant="warning" size="sm">Marcación incompleta</Badge>}
          </div>
          {turno.trabaja && (
            <p className="text-caption font-bold text-content-3">
              {turno.nombre} · {formatTime12h(shiftStart)} – {formatTime12h(shiftEnd)}
              {dayConfig?.lunchStart && <span> · Almuerzo {formatTime12h(dayConfig.lunchStart)}</span>}
            </p>
          )}
        </div>

        {/* Action buttons */}
        {!isOff && !isFuture && (
          <div className="flex flex-col gap-1.5 shrink-0">
            <Button icon={Pencil} onClick={() => onCorrect(emp, dateStr, dayPunches, turno, dayConfig)}>Corregir</Button>
            {isPendDay && onMarkReviewed && (
              <Button tone="warning" icon={ShieldCheck} onClick={() => onMarkReviewed(emp, dateStr, dayPunches.filter(p => isPendingPunch(p) && !reviewedPunchIds?.has(p.id)))}>Revisado</Button>
            )}
          </div>
        )}
      </div>

      {/* Details section */}
      {!isOff && !isFuture && (
        <div className="mt-3 ml-14 space-y-2">
          {/* Entry / Exit row */}
          <div className="flex flex-wrap gap-4">
            {/* Entrada */}
            <div className="flex items-center gap-2">
              <LogIn size={13} className={entryPunch ? 'text-success-text' : 'text-content-3'} strokeWidth={2.5} />
              <div>
                <p className="text-micro font-black uppercase tracking-widest text-content-2">Entrada</p>
                {entryPunch ? (
                  <div className="flex items-center gap-1.5">
                    <p className="text-body font-black text-content">{fmtTimeCSTStr(entryPunch.timestamp)}</p>
                    {lateMin > 0 && <Badge variant="chart-4" size="sm" uppercase={false}>+{lateMin} min</Badge>}
                    {isEditedPunch(entryPunch) && <span className="text-micro font-black text-success-text">✎</span>}
                  </div>
                ) : (
                  <p className="text-label font-black text-content-3">—</p>
                )}
              </div>
            </div>

            {/* Salida */}
            <div className="flex items-center gap-2">
              <LogOut size={13} className={exitPunch ? 'text-content-3' : 'text-content-3'} strokeWidth={2.5} />
              <div>
                <p className="text-micro font-black uppercase tracking-widest text-content-2">Salida</p>
                {exitPunch ? (
                  <div className="flex items-center gap-1.5">
                    <p className="text-body font-black text-content">{fmtTimeCSTStr(exitPunch.timestamp)}</p>
                    {isAutoPunch(exitPunch)  && <span className="text-micro font-black text-chart-3-text">Auto</span>}
                    {isPendingPunch(exitPunch) && <span className="text-micro font-black text-warning-text">Pend.</span>}
                    {isEditedPunch(exitPunch) && <span className="text-micro font-black text-success-text">✎</span>}
                  </div>
                ) : (
                  <p className="text-label font-black text-content-3">—</p>
                )}
              </div>
            </div>

            {/* Almuerzo */}
            {dayConfig?.hasLunch && (lunchOut || lunchIn) && (
              <div className="flex items-center gap-2">
                <Coffee size={13} className="text-chart-4-text" strokeWidth={2.5} />
                <div>
                  <p className="text-micro font-black uppercase tracking-widest text-content-2">Almuerzo</p>
                  <p className="text-body-sm font-black text-content-2">
                    {lunchOut ? fmtTimeCSTStr(lunchOut.timestamp) : '—'} → {lunchIn ? fmtTimeCSTStr(lunchIn.timestamp) : '—'}
                  </p>
                </div>
              </div>
            )}

            {/* Horas */}
            {ts && !ts.is_absent && (
              <div className="flex items-center gap-2">
                <Clock size={13} className="text-brand-text/50" strokeWidth={2.5} />
                <div>
                  <p className="text-micro font-black uppercase tracking-widest text-content-2">Horas</p>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <p className="text-body font-black text-content">{(ts.regular_hours||0).toFixed(1)}h</p>
                    {ts.overtime_hours > 0 && <span className="text-micro font-black text-chart-3-text">+{ts.overtime_hours.toFixed(1)}h OT</span>}
                    {(ts.nocturnal_hours > 0) && (
                      <span className="text-micro font-black text-chart-3-text flex items-center gap-0.5">
                        🌙 {ts.nocturnal_hours.toFixed(1)}h noct. <NocturnalLegalInfo />
                      </span>
                    )}
                    {(ts.nocturnal_overtime_hours > 0) && (
                      <span className="text-micro font-black text-chart-3-text flex items-center gap-0.5">
                        🌙 +{ts.nocturnal_overtime_hours.toFixed(1)}h OT noct.
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Inconsistencies */}
          {inconsistencies.length > 0 && (
            <div className="bg-danger/10 border border-danger/30 rounded-xl px-3 py-2 flex flex-wrap gap-2">
              {inconsistencies.map(inc => (
                <span key={inc.type} className="text-caption font-bold text-danger-text flex items-center gap-1">
                  ⚠ {inc.label} no registrada
                </span>
              ))}
            </div>
          )}

          {/* Edited by */}
          {isEditedDay && editedInfo?.details?.auditedByName && (
            <p className="text-micro font-bold text-success-text flex items-center gap-1">
              <Check size={9} strokeWidth={3} />
              Editado por {editedInfo.details.auditedByName}
              {editedInfo.details.reason && ` · "${editedInfo.details.reason}"`}
            </p>
          )}

          {/* Auto-punch note */}
          {isAutoDay && (
            <p className="text-micro font-bold text-chart-3-text flex items-center gap-1">
              <Bot size={10} strokeWidth={2.5} />
              Salida generada automáticamente. Hay que verificarla.
            </p>
          )}

          {/* Por qué espera a Talento Humano. La que se puso sola ya lo dice arriba. */}
          {isPendDay && dayPunches.filter(p => isPendingPunch(p) && !isAutoPunch(p) && !reviewedPunchIds?.has(p.id)).map(p => (
            <p key={p.id} className="text-micro font-bold text-warning-text flex items-center gap-1">
              <ShieldAlert size={10} strokeWidth={2.5} />
              {motivoDeAlerta(p)}
            </p>
          ))}
        </div>
      )}

      {/* Off day */}
      {isOff && (
        <div className="mt-2 ml-14 flex items-center gap-2 text-content-3">
          <Palmtree size={14} strokeWidth={1.5} />
          <span className="text-label font-bold">Día libre</span>
        </div>
      )}
    </div>
  );
}

// ── EmployeeAuditRow ──────────────────────────────────────────────────────────
function EmployeeAuditRow({ emp, quinceaDates, horarios, shiftById, timesheets, branchNameById, onCorrect, onApproveAll, onMarkReviewed, reviewedPunchIds, now }) {
  const [expanded, setExpanded] = useState(false);

  // Alert counts across the quincena
  const alerts = useMemo(() => {
    let inconsistencies = 0, autoPunched = 0, pendingReview = 0, crossBranch = 0;
    // Cada día con el horario de SU semana y la misma regla del DayCard
    // (`auditarDia`): la cuenta del encabezado no puede decir otra cosa que
    // las tarjetas de abajo.
    quinceaDates.forEach(dateStr => {
      const d = auditarDia({ dateStr, emp, horario: horarioDeLaSemana(horarios, emp.id, dateStr), shiftById, timesheets, homeBranchId: emp.branchId, reviewedPunchIds, now });
      if (d.isFuture || d.isOff) return;
      if (d.turno.trabaja && !d.entryPunch) { inconsistencies++; return; }
      if (d.inconsistencies.length > 0) inconsistencies++;
      if (d.dayPunches.some(p => isAutoPunch(p)))   autoPunched++;
      if (d.isPendDay) pendingReview++;
      if (d.crossBranchName) crossBranch++;
    });
    return { inconsistencies, autoPunched, pendingReview, crossBranch, total: inconsistencies + autoPunched + pendingReview };
  }, [emp, quinceaDates, horarios, shiftById, timesheets, now, reviewedPunchIds]);

  const empTimesheets = timesheets.filter(t => String(t.employee_id) === String(emp.id));
  const allApproved    = empTimesheets.length > 0 && empTimesheets.every(t => t.status === 'APPROVED');
  const totalReg       = empTimesheets.reduce((s, t) => s + (t.regular_hours          || 0), 0);
  const totalOT        = empTimesheets.reduce((s, t) => s + (t.overtime_hours         || 0), 0);
  const totalLate      = empTimesheets.reduce((s, t) => s + (t.late_minutes           || 0), 0);
  const totalAbs       = empTimesheets.reduce((s, t) => s + (t.is_absent ? 1 : 0),           0);
  const totalNocturnal = empTimesheets.reduce((s, t) => s + (t.nocturnal_hours        || 0), 0);
  const totalNoctOT    = empTimesheets.reduce((s, t) => s + (t.nocturnal_overtime_hours || 0), 0);

  const hasCrossBranch = alerts.crossBranch > 0;
  const alertColor = alerts.inconsistencies > 0 ? 'bg-danger'
    : alerts.autoPunched > 0 ? 'bg-chart-3'
    : alerts.pendingReview > 0 ? 'bg-warning'
    : null;

  return (
    <div data-surface="card" className="overflow-hidden transition-all duration-[var(--dur-base)]">
      {/* Fila colapsada.
          Era un `<button>` que CONTENÍA el `<Button>` de "Aprobar todo": HTML
          inválido (React lo avisa en cada carga de /audit) y dos paradas de
          tabulación para la misma fila, con el `stopPropagation` de rigor para
          que el click de adentro no disparara el de afuera. Ahora la fila es un
          `<div>` y quien se expande es un disparador propio que ocupa la parte
          clickeable — el botón de aprobar queda al lado, no adentro. */}
      <div className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-surface-card transition-all duration-[var(--dur-fast)]">
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Contraer' : 'Expandir'} la quincena de ${shortEmployeeName(emp)}`}
          className="flex items-center gap-3 flex-1 min-w-0 text-left transition-transform duration-[var(--dur-fast)] active:scale-[0.99]"
        >
        {/* Avatar + alert dot */}
        <div className="relative shrink-0">
          <div className="w-11 h-11 rounded-full bg-surface-card border-2 border-surface-card shadow-sm flex items-center justify-center font-black text-content-3 text-body-lg overflow-hidden">
            <AvatarConEstado emp={emp} px={36} marco="" />
          </div>
          {alertColor ? (
            <div className={`absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full ${alertColor} flex items-center justify-center text-white text-micro font-black shadow-sm`}>
              {alerts.total}
            </div>
          ) : (
            <div className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-success flex items-center justify-center shadow-sm">
              <Check size={8} strokeWidth={3} className="text-white" />
            </div>
          )}
        </div>

        {/* Name + role + alert chips */}
        <div className="flex-1 min-w-0">
          <p className="text-body font-black text-content leading-none truncate" title={emp.name}>{shortEmployeeName(emp)}</p>
          <p className="text-micro font-black text-content-2 uppercase tracking-widest mt-0.5">{emp.role || '—'}</p>
          {(alerts.total > 0 || hasCrossBranch) && (
            <div className="flex items-center gap-1 mt-1.5 flex-wrap">
              {alerts.inconsistencies > 0 && (
                <Badge variant="danger" size="sm" icon={AlertTriangle} uppercase={false}>{alerts.inconsistencies} faltante{alerts.inconsistencies > 1 ? 's' : ''}</Badge>
              )}
              {alerts.autoPunched > 0 && (
                <Badge variant="chart-3" size="sm" icon={Bot} uppercase={false}>{alerts.autoPunched} auto</Badge>
              )}
              {alerts.pendingReview > 0 && (
                <Badge variant="warning" size="sm" icon={ShieldAlert} uppercase={false}>{alerts.pendingReview} pend.</Badge>
              )}
              {hasCrossBranch && (
                <Badge variant="chart-1" size="sm" icon={ArrowRightLeft} uppercase={false}>Apoyo</Badge>
              )}
            </div>
          )}
        </div>

        </button>

        {/* Quincena stats strip — sm+ */}
        <div className="hidden sm:flex items-center gap-3 shrink-0">
          {totalReg > 0 && (
            <div className="flex flex-col items-end min-w-[3.5rem]">
              <span className="text-subtitle font-black text-content tabular-nums leading-none">
                {totalReg.toFixed(1)}<span className="text-caption font-bold text-content-3 ml-0.5">h</span>
              </span>
              <span className="text-micro font-black uppercase tracking-widest text-content-2 mt-0.5">regular</span>
            </div>
          )}
          {totalOT > 0 && (
            <div className="flex flex-col items-end min-w-[3rem]">
              <span className="text-subtitle font-black text-warning-text tabular-nums leading-none">
                {totalOT.toFixed(1)}<span className="text-caption font-bold text-warning-text ml-0.5">h</span>
              </span>
              <span className="text-micro font-black uppercase tracking-widest text-warning-text mt-0.5">extra</span>
            </div>
          )}
          {totalLate > 0 && (
            <div className="flex flex-col items-end min-w-[2.5rem]">
              <span className="text-subtitle font-black text-chart-4-text tabular-nums leading-none">
                {totalLate}<span className="text-caption font-bold text-chart-4-text/70 ml-0.5">m</span>
              </span>
              <span className="text-micro font-black uppercase tracking-widest text-chart-4-text mt-0.5">tardanza</span>
            </div>
          )}
          {totalAbs > 0 && (
            <div className="flex flex-col items-end min-w-[2rem]">
              <span className="text-subtitle font-black text-danger-text tabular-nums leading-none">{totalAbs}</span>
              <span className="text-micro font-black uppercase tracking-widest text-danger-text mt-0.5">ausencia{totalAbs > 1 ? 's' : ''}</span>
            </div>
          )}
          {(totalNocturnal + totalNoctOT) > 0 && (
            <div className="flex flex-col items-end min-w-[2.5rem]">
              <span className="text-body font-black text-chart-3-text tabular-nums leading-none flex items-center gap-0.5">
                🌙 {(totalNocturnal + totalNoctOT).toFixed(1)}<span className="text-micro font-bold text-chart-3-text/70 ml-0.5">h</span>
                <NocturnalLegalInfo />
              </span>
              <span className="text-micro font-black uppercase tracking-widest text-chart-3-text mt-0.5">noct.</span>
            </div>
          )}
          {!allApproved && onApproveAll && (
            <Button tone="success" icon={ShieldCheck} onClick={onApproveAll}>Aprobar todo</Button>
          )}
          <div className="w-px h-8 bg-divider mx-0.5" />
          {allApproved ? (
            <div className="flex flex-col items-center min-w-[2.5rem]">
              <ShieldCheck size={16} className="text-success-text" strokeWidth={2} />
              <span className="text-micro font-black uppercase tracking-widest text-success-text mt-0.5">OK</span>
            </div>
          ) : (
            <div className="flex flex-col items-end min-w-[2.5rem]">
              <span className="text-body font-black text-content-3 tabular-nums leading-none">
                {empTimesheets.filter(t => t.status === 'APPROVED').length}/{empTimesheets.length}
              </span>
              <span className="text-micro font-black uppercase tracking-widest text-content-2 mt-0.5">aprob.</span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          aria-hidden="true" tabIndex={-1}
          className="shrink-0 p-1 -m-1 rounded-full text-content-3 hover:text-content transition-colors">
          <ChevronDown
            size={16}
            className={`transition-transform duration-[var(--dur-slow)] ease-out ${expanded ? 'rotate-180' : ''}`}
            strokeWidth={2.5}
          />
        </button>
      </div>

      {/* 15-day quincena detail */}
      {expanded && (
        <div className="animate-in fade-in slide-in-from-top-3 duration-[var(--dur-base)] ease-out px-3 pb-3 pt-1 space-y-2 border-t border-border-card">
          {quinceaDates.map((dateStr, idx) => {
            const isMonday = new Date(dateStr + 'T12:00:00Z').getUTCDay() === 1;
            return (
              <React.Fragment key={dateStr}>
                {isMonday && idx > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <div className="h-px flex-1 bg-gradient-to-r from-divider to-transparent" />
                    <span className="text-micro font-black uppercase tracking-widest text-content-3">nueva semana</span>
                    <div className="h-px w-8 bg-divider" />
                  </div>
                )}
                <DayCard
                  now={now}
                  dateStr={dateStr}
                  emp={emp}
                  horario={horarioDeLaSemana(horarios, emp.id, dateStr)}
                  shiftById={shiftById}
                  timesheets={timesheets}
                  homeBranchId={emp.branchId}
                  branchNameById={branchNameById}
                  onCorrect={onCorrect}
                  onMarkReviewed={onMarkReviewed}
                  reviewedPunchIds={reviewedPunchIds}
                />
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

const DIAS_DE_MARCAS = 62;

// ── Main view ─────────────────────────────────────────────────────────────────
const AttendanceAuditView = () => {
  const navigate  = useNavigate();
  const { user, hasPermission, getScope } = useAuth();
  const canEdit   = hasPermission('time_audit', 'can_edit');
  // El CSV se lleva las marcaciones fuera del portal (canon 2026-08-03).
  const canDownload = hasPermission('time_audit_descargar');
  const showToast = useToastStore(s => s.showToast);
  const storeEmployees = useStaff(s => s.employees);
  const storeBranches = useStaff(s => s.branches);
  const storeShifts = useStaff(s => s.shifts);
  const insertAttendancePunchAt = useStaff(s => s.insertAttendancePunchAt);

  // ── Demo mode (auto — activates only when no real employees exist) ─────────
  const mockData   = useMemo(() => buildMockData(), []);
  const isDemoMode = !storeEmployees?.length;
  const employees  = isDemoMode ? mockData.employees : (storeEmployees || EMPTY_ARRAY);
  const branches   = isDemoMode ? mockData.branches   : (storeBranches  || EMPTY_ARRAY);
  const shifts     = isDemoMode ? mockData.shifts     : (storeShifts    || EMPTY_ARRAY);

  // ── State ─────────────────────────────────────────────────────────────────
  const [filterBranch,      setFilterBranch]      = useState(
    getScope('time_audit') !== 'ALL' ? String(user?.branchId || '') : ''
  );
  const [search, setSearch] = useState('');
  const [correctionTarget,  setCorrectionTarget]  = useState(null); // { emp, dateStr, dayPunches, turno, dayConfig }
  const [selectedQuincena,  setSelectedQuincena]  = useState(() => getCurrentQuincenaStart());
  const [reviewedPunchIds,  setReviewedPunchIds]  = useState(() => new Set());
  const [horasLeidas,       setQuincenaTS]        = useState([]);
  // Manda el día que trae cada fila: las de otra quincena no se aprueban ni se exportan aquí.
  const quincenaTS = useMemo(() => {
    const hasta = getQuincenaEnd(selectedQuincena);
    return horasLeidas.filter(t => t.work_date >= selectedQuincena && t.work_date <= hasta);
  }, [horasLeidas, selectedQuincena]);
  const [isClosingQuincena, setIsClosingQuincena] = useState(false);
  /* Lo que falta resolver antes de cerrar (horas de más, descanso en duda,
   * marcaciones incompletas). La cuenta es de la base (`pendientes_de_quincena`)
   * y la misma base frena la escritura. `versionPendientes` sube cuando el
   * panel «Por decidir» guarda una decisión. */
  const [pendientesQ, setPendientesQ] = useState(null);
  // Lo de la quincena que no se pudo leer: `{ horas, horarios, turnos, marcas }`.
  const [sinLeerQ, setSinLeerQ] = useState({});
  const sinCuentas = !!(sinLeerQ.horas || sinLeerQ.marcas); // sin esto no hay totales ni faltas que valgan
  const [vueltaQ, setVueltaQ] = useState(0);
  const anotarLectura = useCallback((que, error) => {
    if (error) mensajeAmigable(error); // avisa a Soporte
    setSinLeerQ(prev => (!!prev[que] === !!error ? prev : { ...prev, [que]: !!error }));
  }, []);
  const [versionPendientes, setVersionPendientes] = useState(0);
  const refrescarPendientes = useCallback(() => setVersionPendientes(v => v + 1), []);
  const [shiftExceptions,   setShiftExceptions]   = useState([]);
  const [processingExId,    setProcessingExId]    = useState(null);
  /* El turno extra que se está rechazando, mientras se escribe por qué. Hasta
   * el 2026-08-18 «Rechazar» resolvía de una y no guardaba motivo en ningún
   * campo, así que el empleado veía su turno rechazado sin saber la razón. */
  const [rechazandoEx,     setRechazandoEx]     = useState(null);
  const [editingExId,       setEditingExId]       = useState(null);
  const [editStart,         setEditStart]         = useState('');
  const [editEnd,           setEditEnd]           = useState('');


  // Las marcas, al día mientras se mira: 62 días cubren ~4 quincenas. Lo que
  // falta se juzga con la hora de la última lectura (`ahora`), no con la del
  // reloj: con el portal abierto desde ayer saldrían faltas que no son.
  const { alDia, dia, completaEn, vencida, refrescar: releerMarcas } = useMarcasEnVivo({ activo: !isDemoMode, dias: DIAS_DE_MARCAS });
  const [abiertoEn] = useState(() => new Date());
  const ahora = completaEn || abiertoEn;
  useEffect(() => { setSinLeerQ(prev => (!!prev.marcas === vencida ? prev : { ...prev, marcas: vencida })); }, [vencida]);
  const releerTodo = useCallback(() => { setVueltaQ(v => v + 1); refrescarPendientes(); }, [refrescarPendientes]);
  // Cambió el día: también las horas y los horarios.
  const diaVisto = useRef(null);
  useEffect(() => {
    if (dia && diaVisto.current && diaVisto.current !== dia) releerTodo();
    if (dia) diaVisto.current = dia;
  }, [dia, releerTodo]);
  const [releyendo, setReleyendo] = useState(false);
  const actualizar = async () => {
    setReleyendo(true);
    releerTodo();
    await releerMarcas(DIAS_DE_MARCAS);
    setReleyendo(false);
  };

  // ── Load SHIFT_EXCEPTION requests for the quincena ──────────────────────
  useEffect(() => {
    if (isDemoMode) { setShiftExceptions([]); return; }
    const qEnd = getQuincenaEnd(selectedQuincena);
    let cancelled = false;
    // Devuelve el ARRAY —ya paginado—, no `{ data }`.
    fetchPendingShiftExceptions()
      .then((rows) => {
        if (cancelled) return;
        if (rows === null) throw new Error('No se pudieron leer los turnos extra');
        anotarLectura('turnos', null);
        const inQuincena = rows.filter(r => {
          const d = r.metadata?.date;
          return d && d >= selectedQuincena && d <= qEnd;
        });
        setShiftExceptions(inQuincena);
      })
      .catch((e) => { if (!cancelled) { setShiftExceptions([]); anotarLectura('turnos', e); } });
    return () => { cancelled = true; };
  }, [selectedQuincena, isDemoMode, vueltaQ, anotarLectura]);

  // `versionHoras` sube al corregir una marca: las horas del día ya cambiaron.
  const [versionHoras, setVersionHoras] = useState(0);
  // ── Load quincena timesheets ─────────────────────────────────────────────
  useEffect(() => {
    if (isDemoMode) return;
    let cancelled = false;
    const qEnd = getQuincenaEnd(selectedQuincena);
    fetchQuincenaTimesheets(selectedQuincena, qEnd)
      .then(({ data, error }) => {
        if (cancelled) return;
        anotarLectura('horas', error);
        if (!error) setQuincenaTS(data || []);
      });
    return () => { cancelled = true; };
  }, [selectedQuincena, isDemoMode, versionHoras, vueltaQ, anotarLectura]);

  // Lo pendiente de la quincena anterior no se dice bajo la nueva.
  useEffect(() => { setPendientesQ(null); }, [selectedQuincena]);

  useEffect(() => {
    if (isDemoMode) { setPendientesQ(null); return; }
    let cancelled = false;
    fetchPendientesDeQuincena(selectedQuincena, getQuincenaEnd(selectedQuincena))
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) console.error('AttendanceAuditView: pendientes de la quincena falló:', error.message);
        setPendientesQ(error ? null : data);
      });
    return () => { cancelled = true; };
  }, [selectedQuincena, isDemoMode, versionPendientes, quincenaTS]);

  const irAlPanel = useCallback(() => {
    document.getElementById('por-decidir')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // ── El horario de cada semana de la quincena ─────────────────────────────
  // Cada día se juzga con el horario publicado de SU semana. Antes toda la
  // quincena se leía con el de la semana en curso (`emp.weeklySchedule`).
  // Mientras carga (o en demo) queda `null` y `auditarDia` usa el de esta semana.
  const [horariosQ, setHorariosQ] = useState(null);
  useEffect(() => {
    if (isDemoMode) { setHorariosQ(null); return; }
    let cancelled = false;
    const lunes = [];
    for (let d = selectedQuincena; d <= getQuincenaEnd(selectedQuincena); d = sumarDias(d, 7)) lunes.push(lunesDe(d));
    lunes.push(lunesDe(getQuincenaEnd(selectedQuincena)));
    fetchHorariosDeSemanas(lunes).then(({ data, error }) => {
      if (cancelled) return;
      anotarLectura('horarios', error);
      setHorariosQ(error ? null : indexarHorarios(data));
    });
    return () => { cancelled = true; };
  }, [selectedQuincena, isDemoMode, vueltaQ, anotarLectura]);

  // ── Lookup maps ─────────────────────────────────────────────────────────
  const shiftById = useMemo(() => {
    const m = new Map(); shifts.forEach(s => m.set(String(s.id), s)); return m;
  }, [shifts]);
  const branchNameById = useMemo(() => {
    const m = new Map(); branches.forEach(b => m.set(String(b.id), b.name)); return m;
  }, [branches]);

  // ── Quincena memos ──────────────────────────────────────────────────────
  const quincenaEnd   = useMemo(() => getQuincenaEnd(selectedQuincena), [selectedQuincena]);
  const quinceaDates  = useMemo(() => {
    const dates = [];
    let d = new Date(selectedQuincena + 'T12:00:00Z');
    const end = new Date(quincenaEnd + 'T12:00:00Z');
    while (d <= end) {
      dates.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return dates;
  }, [selectedQuincena, quincenaEnd]);
  const quincenaLabel = useMemo(() => {
    const s = new Date(selectedQuincena + 'T12:00:00');
    const e = new Date(quincenaEnd + 'T12:00:00');
    return `${s.getDate()} – ${e.getDate()} ${e.toLocaleDateString('es-SV', { month: 'long', year: 'numeric' })}`;
  }, [selectedQuincena, quincenaEnd]);
  const isCurrentQuincena = useMemo(() => selectedQuincena === getCurrentQuincenaStart(), [selectedQuincena]);
  const isQuincenaPast = useMemo(() => selectedQuincena < getCurrentQuincenaStart(), [selectedQuincena]);

  // La suma de la quincena por persona: núcleo (`resumenDeQuincena`), la
  // misma de la app.
  const quincenaByEmployee = useMemo(() => resumenDeQuincena(quincenaTS).porPersona, [quincenaTS]);

  const quincenaSummary = useMemo(() => {
    let filtered = filterBranch
      ? employees.filter(e => String(e.branchId) === filterBranch)
      : employees;
    if (search.trim()) filtered = smartFilter(search, filtered, e => [e.name]).results;
    return filtered.map(emp => ({
      emp,
      stats: quincenaByEmployee.get(String(emp.id)) || RESUMEN_VACIO,
    })).sort((a, b) => getRoleOrder(a.emp.role) - getRoleOrder(b.emp.role));
  }, [employees, filterBranch, search, quincenaByEmployee]);

  // Quienes entran al panel «Por decidir»: los mismos de la vista (sucursal).
  const visiblePorDecidir = useMemo(() => (filterBranch
    ? employees.filter(e => String(e.branchId) === filterBranch)
    : employees), [employees, filterBranch]);

  const handleApproveAllForEmployee = useCallback(async (emp) => {
    if (isDemoMode) { showToast('Demo', 'En modo demo no se aprueban las horas.', 'info'); return; }
    const pending = quincenaTS.filter(ts => String(ts.employee_id) === String(emp.id) && ts.status !== 'APPROVED');
    if (!pending.length) return;
    const ids = pending.map(ts => ts.id);
    // Lo pendiente de ESTA persona frena su aprobación (la base frena igual).
    const { data: pend, error: pendErr } = await fetchPendientesDeQuincena(selectedQuincena, quincenaEnd, [emp.id]);
    if (pendErr) { showToast('No se pudo revisar', mensajeAmigable(pendErr), 'error'); return; }
    if (Number(pend?.total) > 0) {
      showToast('Falta resolver', `${shortEmployeeName(emp)} tiene ${textoDePendientes(pend)}. Resuélvelo en «Por decidir».`, 'warning');
      irAlPanel();
      return;
    }
    // La firma (`TIMESHEETS_BULK_APPROVED`) la anota `approveTimesheetsBulk`.
    const { error } = await approveTimesheetsBulk(ids, { employeeId: emp.id, quincena: selectedQuincena });
    if (!error) {
      setQuincenaTS(prev => prev.map(ts => ids.includes(ts.id) ? { ...ts, status: 'APPROVED' } : ts));
      showToast('Aprobado', `${ids.length} día(s) aprobado(s) para ${shortEmployeeName(emp)}.`, 'success');
    } else {
      showToast('No se pudo aprobar', mensajeAmigable(error), 'error');
    }
  }, [isDemoMode, quincenaTS, selectedQuincena, quincenaEnd, showToast, irAlPanel]);

  const handleCloseQuincena = useCallback(async () => {
    if (isClosingQuincena) return;
    const unapproved = quincenaTS.filter(ts => ts.status !== 'APPROVED');
    if (unapproved.length === 0) { showToast('Sin cambios', 'Todos los registros ya están aprobados.', 'info'); return; }
    setIsClosingQuincena(true);
    // Se vuelve a preguntar justo antes: lo de la pantalla puede ser viejo.
    const { data: pend, error: pendErr } = await fetchPendientesDeQuincena(selectedQuincena, quincenaEnd);
    if (pendErr || Number(pend?.total) > 0) {
      setIsClosingQuincena(false);
      if (pend) setPendientesQ(pend);
      showToast('No se puede cerrar', pendErr ? mensajeAmigable(pendErr) : `Falta resolver ${textoDePendientes(pend)}.`, 'warning');
      if (!pendErr) irAlPanel();
      return;
    }
    const ids = unapproved.map(ts => ts.id);
    const { error, aprobados } = await closeQuincenaTimesheets(ids, { quincena: selectedQuincena });
    const listos = new Set(aprobados);
    if (listos.size) setQuincenaTS(prev => prev.map(ts => listos.has(ts.id) ? { ...ts, status: 'APPROVED' } : ts));
    if (error) {
      showToast(listos.size ? `Se aprobaron ${listos.size} de ${ids.length} días` : 'No se pudo cerrar', mensajeAmigable(error), 'error');
    }
    setIsClosingQuincena(false);
  }, [isClosingQuincena, quincenaTS, selectedQuincena, quincenaEnd, showToast, irAlPanel]);

  // ── Export quincena CSV ──────────────────────────────────────────────────
  const handleExportCSVQuincena = useCallback(() => {
    const rows = [
      ['Sucursal', 'Nombre', 'Cargo', 'Horas Regulares', 'Horas extra', 'Tardanzas (min)', 'Ausencias', 'Aprobados', 'Total días'],
    ];
    quincenaSummary.forEach(({ emp, stats }) => {
      rows.push([
        branchNameById.get(String(emp.branchId)) || '—',
        emp.name,
        emp.role || '—',
        stats.regular.toFixed(1),
        stats.overtime.toFixed(1),
        stats.late,
        stats.absent,
        stats.approved,
        stats.total,
      ]);
    });
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    descargarArchivo(blob, `quincena-${selectedQuincena}.csv`);
    registrarEgreso('asistencia', { formato: 'csv', filas: rows.length - 1, detalle: { quincena: selectedQuincena } });
  }, [quincenaSummary, branchNameById, selectedQuincena]);

  // ── Group employees by branch ────────────────────────────────────────────
  const employeesByBranch = useMemo(() => {
    const map = new Map();
    let filtered = filterBranch
      ? employees.filter(e => String(e.branchId) === filterBranch)
      : employees;
    if (search.trim()) filtered = smartFilter(search, filtered, e => [e.name]).results;
    // Sort by role hierarchy
    const sorted = [...filtered].sort((a, b) => getRoleOrder(a.role) - getRoleOrder(b.role));
    sorted.forEach(emp => {
      const bId = String(emp.branchId || 'sin-sucursal');
      if (!map.has(bId)) map.set(bId, []);
      map.get(bId).push(emp);
    });
    return map;
  }, [employees, filterBranch, search]);

  // ── Correction handler ───────────────────────────────────────────────────
  const handleCorrect = useCallback((emp, dateStr, dayPunches, turno, dayConfig) => {
    if (!(canEdit || isDemoMode)) { showToast('Sin permisos','No tienes permiso para corregir marcaciones.','info'); return; }
    setCorrectionTarget({ emp, dateStr, dayPunches, turno, dayConfig });
  }, [canEdit, isDemoMode, showToast]);

  // Desde «Por decidir»: abre la corrección de ese día, igual que su tarjeta.
  const corregirDia = useCallback((empId, dateStr) => {
    const emp = employees.find(e => String(e.id) === String(empId));
    if (!emp) return;
    const d = auditarDia({ dateStr, emp, horario: horarioDeLaSemana(horariosQ, emp.id, dateStr), shiftById, timesheets: quincenaTS, homeBranchId: emp.branchId, branchNameById });
    handleCorrect(emp, dateStr, d.dayPunches, d.turno, d.dayConfig);
  }, [employees, horariosQ, shiftById, quincenaTS, branchNameById, handleCorrect]);
  const anotarRevisadas = useCallback((ids) => setReviewedPunchIds(prev => new Set([...prev, ...ids])), []);

  const handleSaveCorrection = useCallback(async ({ type, time, reason }) => {
    if (!correctionTarget) return;
    const { emp, dateStr } = correctionTarget;
    if (isDemoMode) {
      showToast('Demo','Marcación simulada guardada.','info');
      setCorrectionTarget(null); return;
    }
    const ts = buildCSTDate(dateStr, time);
    if (!ts) { showToast('Error','Hora inválida.','error'); return; }
    try {
      // `manualAudit` hace que la capa de datos anote ATTENDANCE_PUNCH_MANUAL_ADDED.
      const marca = await insertAttendancePunchAt(emp.id, ts.toISOString(), type, {
        manualAudit:    true,
        auditedByName:  user?.name || user?.email,
        auditedById:    user?.id,
        reason,
        editedAt:       new Date().toISOString(),
      });
      setVersionHoras(v => v + 1);
      showToast('Marcación registrada', TEXTO_DE_HORAS[marca.horas], marca.horas === 'madrugada' ? 'info' : 'success');
      setCorrectionTarget(null);
      refrescarPendientes();
    } catch(err) {
      console.error(err);
      showToast('Error','No se pudo guardar la marcación.','error');
    }
  }, [correctionTarget, isDemoMode, insertAttendancePunchAt, user, showToast, refrescarPendientes]);

  // ── Mark pending HR review punches as reviewed ──────────────────────────
  const handleMarkReviewed = useCallback(async (emp, dateStr, pendingPunches) => {
    if (isDemoMode) { showToast('Demo', 'En modo demo no se puede marcar como revisado.', 'info'); return; }
    if (!canEdit) { showToast('Sin permisos', 'No tienes permiso para revisar marcaciones.', 'info'); return; }
    if (!pendingPunches.length) return;
    try {
      await marcarMarcajesRevisados(pendingPunches, { employeeId: emp.id, date: dateStr, revisadoPor: user?.name });
      showToast('Revisado', `${pendingPunches.length} marcación(es) marcada(s) como revisada(s).`, 'success');
      const ids = pendingPunches.map(p => p.id);
      setReviewedPunchIds(prev => new Set([...prev, ...ids]));
      refrescarPendientes();
    } catch (err) {
      console.error(err);
      showToast('Error', 'No se pudo marcar como revisado.', 'error');
    }
  }, [isDemoMode, canEdit, user, showToast, refrescarPendientes]);

  // ── Process SHIFT_EXCEPTION (confirm or reject) ─────────────────────────
  const handleProcessShiftException = useCallback(async (req, action, confirmedStart, confirmedEnd, motivo = '') => {
    setProcessingExId(req.id);
    try {
      // Decidir, escribir la excepción en la ficha y anotar
      // `SHIFT_EXCEPTION_*` lo hace `resolverTurnoExtra`, en ese orden.
      const { error, yaResuelta } = await resolverTurnoExtra(req, action === 'APPROVE', {
        confirmedStart, confirmedEnd, motivo, approverId: user?.id, approverName: user?.name,
      });
      if (error) throw error;
      if (yaResuelta) {
        showToast('Ya estaba resuelta',
          'Alguien la decidió antes. No se volvió a aplicar.', 'error');
        setShiftExceptions(prev => prev.filter(r => r.id !== req.id));
        setEditingExId(null);
        return;
      }

      setShiftExceptions(prev => prev.filter(r => r.id !== req.id));
      setEditingExId(null);
      showToast(action === 'APPROVE' ? 'Confirmado' : 'Rechazado', action === 'APPROVE' ? 'Turno extra aplicado al empleado.' : 'Solicitud rechazada.', action === 'APPROVE' ? 'success' : 'info');
    } catch (err) {
      showToast('Error', mensajeAmigable(err), 'error');
    } finally {
      setProcessingExId(null);
    }
  }, [user, showToast]);

  // ── Branch options sorted by custom order ───────────────────────────────
  const sortedBranchOptions = useMemo(() => {
    const opts = branches.map(b => ({ value: String(b.id), label: b.name }));
    opts.sort((a, b) =>
      getBranchSortKey(a.label, a.value).localeCompare(getBranchSortKey(b.label, b.value))
    );
    return [{ value: '', label: 'Todas' }, ...opts];
  }, [branches]);

  // ── Header: pestañas/buscador + acciones (§16.9) ─────────────────────────
  // Antes esto era un `<div className="flex items-center gap-2 flex-wrap">` con
  // TODO adentro: buscador, navegador de quincena, sucursal y las acciones de
  // cierre. Sin contenedor no había orden de ranuras, ni limpiar-todo, ni
  // colapso en móvil — los filtros simplemente se envolvían a otra fila.
  const filtersContent = (
    <ViewTabBar
      searchValue={search}
      onSearchChange={setSearch}
      placeholder="Buscar empleado…"
    />
  );

  // ── Las acciones de la quincena, en la píldora del cuerpo (§17) ──────────
  // Solo aparecen sobre una quincena pasada con marcajes: es cuando cerrarla
  // significa algo. El `Badge` de "Quincena cerrada" no es un botón, así que va
  // por `accionesExtra` — la escotilla para lo que no es una acción.
  const quincenaCerrada = quincenaTS.length > 0 && quincenaTS.every(ts => ts.status === 'APPROVED');
  // Sin las horas recién leídas no se cierra.
  const hayAccionQuincena = !isDemoMode && isQuincenaPast && quincenaTS.length > 0 && !sinCuentas;

  const accionesAsistencia = !hayAccionQuincena ? [] : quincenaCerrada ? [{
    key: 'planilla', icon: ArrowRight, label: 'Ver planilla', tone: 'success',
    onClick: () => navigate('/nomina'),
  }] : [{
    key: 'cerrar',
    icon: isClosingQuincena ? Loader2 : LockKeyhole,
    label: isClosingQuincena ? 'Cerrando…' : 'Cerrar quincena',
    // El avance vive en el `label` —y en el ícono, que gira— pero no en el
    // rótulo del clúster: ahí cambiar de ancho mientras trabaja mueve la fila.
    rotulo: 'Quincena',
    variant: 'primary',
    disabled: isClosingQuincena,
    onClick: handleCloseQuincena,
  }];

  const extraAsistencia = hayAccionQuincena && quincenaCerrada ? (
    <Badge variant="success" icon={ShieldCheck} uppercase={false}>Quincena cerrada</Badge>
  ) : null;

  // ── Cuerpo: la barra de filtros (§17) ────────────────────────────────────
  // Quincena y sucursal RECORTAN los datos: son filtros, no navegación. El
  // selector de sucursal era un dropdown escrito a mano —con su propio estado
  // abierto/cerrado, su ref y su listener de clic afuera—; con `LiquidSelect`
  // esas tres cosas desaparecen, que es la regla del proyecto desde siempre.
  const filtrosCuerpo = (
    <FilterBar
      onClear={() => { setFilterBranch(''); setSelectedQuincena(getCurrentQuincenaStart()); }}
      activeCount={[!!filterBranch, !isCurrentQuincena].filter(Boolean).length}
      acciones={accionesAsistencia}
      accionesExtra={extraAsistencia}
    >
      {getScope('time_audit') === 'ALL' && (
        <FilterBar.Section active={!!filterBranch} onClear={() => setFilterBranch('')} label="sucursal">
          <FilterBar.Sucursal value={filterBranch}
            onChange={val => setFilterBranch(val || '')} options={sortedBranchOptions} />
        </FilterBar.Section>
      )}

      <FilterBar.Section active={!isCurrentQuincena}
        onClear={() => setSelectedQuincena(getCurrentQuincenaStart())} label="quincena">
        <PeriodStepper
          unit="quincena"
          label={quincenaLabel}
          isCurrent={isCurrentQuincena}
          onPrev={() => setSelectedQuincena(prevQuincena(selectedQuincena))}
          onNext={() => setSelectedQuincena(nextQuincena(selectedQuincena))}
          onReset={() => setSelectedQuincena(getCurrentQuincenaStart())}
          nextDisabled={isCurrentQuincena}
        />
      </FilterBar.Section>
    </FilterBar>
  );

  return (
    <>
    <GlassViewLayout icon={AlertTriangle} title="Auditoría de tiempos" filtersContent={filtersContent}>
      {/* Correction modal */}
      <DayCorrectionModal
        isOpen={!!correctionTarget}
        onClose={() => setCorrectionTarget(null)}
        emp={correctionTarget?.emp}
        dateStr={correctionTarget?.dateStr}
        dayPunches={correctionTarget?.dayPunches || []}
        turno={correctionTarget?.turno}
        dayConfig={correctionTarget?.dayConfig}
        isDemoMode={isDemoMode}
        onSave={handleSaveCorrection}
        user={user}
        branchNameById={branchNameById}
      />

      <div className="px-4 md:px-6 pt-5 pb-8 space-y-4">

        {/* Barra de filtros: cuerpo, a la derecha (§17) */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {!isDemoMode && <Button size="sm" variant="secondary" icon={RefreshCw} onClick={actualizar} disabled={releyendo}>{releyendo ? 'Actualizando…' : 'Actualizar'}</Button>}
            {alDia && <span className="text-caption font-semibold text-content-3">Marcas de las {hora12(alDia)}</span>}
          </div>
          {filtrosCuerpo}
        </div>

        {!isDemoMode && avisoAsistenciaSinLeer(sinLeerQ) && (
          <Notice variant="danger" icon={AlertTriangle}
            action={<Button size="sm" variant="secondary" onClick={actualizar} disabled={releyendo}>Volver a intentar</Button>}>
            {avisoAsistenciaSinLeer(sinLeerQ)}
          </Notice>
        )}

        {/* El freno del cierre: mientras quede algo por resolver, la quincena
            no se cierra (la base también lo frena). */}
        {hayAccionQuincena && !quincenaCerrada && Number(pendientesQ?.total) > 0 && (
          <div className="bg-danger/10 border border-danger/30 rounded-2xl px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
            <div className="flex items-start gap-2 min-w-0">
              <LockKeyhole size={14} className="text-danger-text mt-0.5 flex-shrink-0" strokeWidth={2.5} />
              <p className="text-label text-danger-text">
                <span className="font-black">No puedes cerrar la quincena.</span>{' '}
                Falta resolver {textoDePendientes(pendientesQ)}.
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={irAlPanel}>Ver lo pendiente</Button>
          </div>
        )}

        {/* Horas de más y descanso semanal: lo decide Talento Humano (reglas de pago). */}
        <PorDecidirPanel desde={selectedQuincena} hasta={quincenaEnd} empleados={visiblePorDecidir}
          canEdit={canEdit} enDemo={isDemoMode} onCambio={refrescarPendientes} version={versionPendientes + versionHoras}
          onCorregir={corregirDia} onRevisadas={anotarRevisadas} revisadoPor={user?.name} userId={user?.id} />

        {/* SHIFT_EXCEPTION review panel */}
        {shiftExceptions.length > 0 && (
          <div className="bg-chart-3/10 border border-chart-3/30 rounded-2xl overflow-hidden">
            <div className="px-5 py-3 border-b border-chart-3/30 flex items-center gap-2">
              <ShieldAlert size={14} className="text-chart-3-text" strokeWidth={2.5} />
              <span className="text-label font-black text-chart-3-text uppercase tracking-widest">
                Turnos Extra Sin Autorizar · Revisión TH
              </span>
              <Badge variant="chart-3" tone="solid" size="sm" uppercase={false}>{shiftExceptions.length}</Badge>
            </div>
            <div className="divide-y divide-chart-3/20">
              {shiftExceptions.map(req => {
                const meta = req.metadata || {};
                const emp = employees.find(e => String(e.id) === String(req.employee_id));
                const isEditing = editingExId === req.id;
                const isBusy    = processingExId === req.id;
                const fmtDate = meta.date
                  ? fechaTexto(meta.date, { weekday: 'long', day: 'numeric', month: 'long' })
                  : '—';
                return (
                  <div key={req.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-body-sm font-black text-content">{meta.employeeName || (emp?.name ? shortEmployeeName(emp) : null) || `Empleado #${req.employee_id}`}</p>
                      <p className="text-caption text-content-3 mt-0.5 capitalize">{fmtDate}</p>
                      {meta.declaredStart && meta.declaredEnd ? (
                        <p className="text-label font-bold text-chart-3-text mt-1">
                          Declara: {meta.declaredStart} – {meta.declaredEnd}
                          {meta.pinOmitido && <span className="ml-2 text-warning-text text-micro uppercase tracking-widest font-black">sin PIN</span>}
                        </p>
                      ) : (
                        <p className="text-caption text-content-3 mt-1 italic">No declaró horario. Solo registró la entrada.</p>
                      )}
                    </div>
                    {isEditing ? (
                      <div className="flex items-center gap-2 flex-wrap">
                        <TimePicker12 value={editStart} onChange={setEditStart}
                          className="bg-surface-card border border-chart-3/40 rounded-xl" />
                        <span className="text-content-3 text-body-sm">–</span>
                        <TimePicker12 value={editEnd} onChange={setEditEnd}
                          className="bg-surface-card border border-chart-3/40 rounded-xl" />
                        <Button tone="success" disabled={isBusy} onClick={() => handleProcessShiftException(req, 'APPROVE', editStart, editEnd)}>{isBusy ? '…' : 'Aplicar'}</Button>
                        <Button variant="ghost" onClick={() => setEditingExId(null)}>Cancelar</Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        {meta.declaredStart && meta.declaredEnd && (
                          <>
                            <Button tone="success" disabled={isBusy} onClick={() => handleProcessShiftException(req, 'APPROVE', meta.declaredStart, meta.declaredEnd)}>{isBusy ? '…' : 'Confirmar'}</Button>
                            <Button tone="chart-3" disabled={isBusy} onClick={() => { setEditingExId(req.id); setEditStart(meta.declaredStart); setEditEnd(meta.declaredEnd); }}>Editar</Button>
                          </>
                        )}
                        <Button variant="destructive" disabled={isBusy} onClick={() => setRechazandoEx(req)}>{isBusy ? '…' : 'Rechazar'}</Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Quincena accordion view ──────────────────────────────── */}
        {(() => {
          const totReg  = quincenaSummary.reduce((s, { stats }) => s + stats.regular, 0);
          const totOT   = quincenaSummary.reduce((s, { stats }) => s + stats.overtime, 0);
          const totAbs  = quincenaSummary.reduce((s, { stats }) => s + stats.absent, 0);
          const withData = quincenaSummary.filter(({ stats }) => stats.total > 0).length;

          return (
            <div className="space-y-4">

              {/* Las cuatro métricas de la quincena, en el canónico (§17).
                  Eran tarjetas a mano: su propia grilla de 2×4, su propio
                  `p-4`, su propio squircle y un `text-[1.85rem]` que no está en
                  ninguna rampa. Se veían distintas a las de las otras 13 vistas
                  y no deslizaban en el teléfono.

                  El color va en el NÚMERO y en el ÍCONO, nunca en el fondo de la
                  tarjeta: es la regla que `StatCard` documenta y la razón por la
                  que `activeBg`/`inactiveBg` se retiraron. */}
              <CarrilCards ariaLabel="Resumen de la quincena">
                <StatCard icon={Users} label="Empleados" value={sinCuentas ? '—' : withData}
                  iconBg="bg-brand/10" iconCls="text-brand-text" sub="Con marcaciones" />
                <StatCard icon={Clock} label="Horas regulares" value={sinCuentas ? '—' : `${totReg.toFixed(1)}h`}
                  sub="En la quincena" />
                <StatCard icon={TrendingUp} label="Horas extra" value={sinCuentas ? '—' : `${totOT.toFixed(1)}h`}
                  valueCls={totOT > 0 ? 'text-warning-text' : 'text-content-3'}
                  iconBg={totOT > 0 ? 'bg-warning/10' : undefined}
                  iconCls={totOT > 0 ? 'text-warning-text' : undefined}
                  sub="Sobre la jornada" />
                <StatCard icon={CalendarRange} label="Ausencias" value={sinCuentas ? '—' : totAbs}
                  valueCls={totAbs > 0 ? 'text-danger-text' : 'text-content-3'}
                  iconBg={totAbs > 0 ? 'bg-danger/10' : undefined}
                  iconCls={totAbs > 0 ? 'text-danger-text' : undefined}
                  sub="Días sin marcación" />
              </CarrilCards>

              {/* Por sucursal. Sin las horas no se muestra: a todos les saldrían faltas que no son. */}
              {!sinCuentas && Array.from(employeesByBranch.entries())
                .sort(([aId], [bId]) =>
                  getBranchSortKey(branchNameById.get(aId) || '', aId)
                    .localeCompare(getBranchSortKey(branchNameById.get(bId) || '', bId))
                )
                .map(([branchId, branchEmployees]) => {
                  const bName = branchNameById.get(branchId) || `Sucursal ${branchId}`;
                  const bReg  = branchEmployees.reduce((s, e) => {
                    const stats = quincenaByEmployee.get(String(e.id));
                    return s + (stats?.regular || 0);
                  }, 0);
                  return (
                    <div key={branchId} className="space-y-2">
                      <div className="flex items-center gap-3 px-1 pt-1">
                        <IconoEnCaja tamano="sm" tono="brand">
                          <Building2 size={13} className="text-brand-text" strokeWidth={2.5} />
                        </IconoEnCaja>
                        <div className="min-w-0">
                          <p className="text-body-sm font-black text-content-2 leading-none">{bName}</p>
                          <p className="text-micro font-black text-content-2 uppercase tracking-widest mt-0.5">
                            {branchEmployees.length} empleado{branchEmployees.length !== 1 ? 's' : ''}
                          </p>
                        </div>
                        <div className="flex-1 h-px bg-gradient-to-r from-divider to-transparent" />
                        {bReg > 0 && (
                          <span className="text-label font-black text-content-3 tabular-nums shrink-0">{bReg.toFixed(1)}h regulares</span>
                        )}
                      </div>
                      {branchEmployees.map(emp => (
                        <EmployeeAuditRow
                          key={emp.id}
                          now={ahora}
                          emp={emp}
                          quinceaDates={quinceaDates}
                          horarios={horariosQ}
                          shiftById={shiftById}
                          timesheets={quincenaTS}
                          branchNameById={branchNameById}
                          onCorrect={handleCorrect}
                          onApproveAll={canEdit ? () => handleApproveAllForEmployee(emp) : null}
                          onMarkReviewed={canEdit ? handleMarkReviewed : null}
                          reviewedPunchIds={reviewedPunchIds}
                        />
                      ))}
                    </div>
                  );
                })}

              {/* Empty state */}
              {employeesByBranch.size === 0 && (
                <EmptyState compact icon={CalendarRange} title="Sin empleados" />
              )}

              {/* Export CSV */}
              {quincenaSummary.length > 0 && (
                <div className="flex justify-end pb-2">
                  {canDownload && (
                    <Button variant="secondary" icon={Download} onClick={handleExportCSVQuincena}>Exportar CSV</Button>
                  )}
                </div>
              )}

            </div>
          );
        })()}
      </div>
    </GlassViewLayout>

      {/* Un rechazo se explica. Mismo diálogo canónico que usa el plan de
          vacaciones para lo mismo — `required`, así que sin motivo no se
          confirma. */}
      <PromptModal
        isOpen={Boolean(rechazandoEx)}
        onClose={() => setRechazandoEx(null)}
        onConfirm={async (motivo) => {
          await handleProcessShiftException(rechazandoEx, 'REJECT', null, null, motivo);
          setRechazandoEx(null);
        }}
        title="Rechazar el turno declarado"
        message="No se le va a contar el turno extra. Dile por qué."
        placeholder="Por qué no se confirma..."
        confirmText="Rechazar"
        isProcessing={Boolean(processingExId)}
        required
      />
    </>
  );
};

export default AttendanceAuditView;
