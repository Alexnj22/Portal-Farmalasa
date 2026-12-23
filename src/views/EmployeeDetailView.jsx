import React, { useState, useMemo, useCallback, useEffect, lazy, Suspense } from 'react';
import CuerpoDialogo from '../components/common/CuerpoDialogo';
import Button from '../components/common/Button';
import SegmentedControl from '../components/common/SegmentedControl';
import Badge from '../components/common/Badge';
import { EmptyState, LoadingState } from '../components/common/StateViews';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import {
    Pencil, Mail, Phone, Shield,
    Clock, FileText, Paperclip,
    CheckCircle2, Plus, UploadCloud, Activity, ShieldAlert,
    MapPin, Briefcase, HeartPulse,
    Cake, AlertCircle, AlertTriangle, Wallet, CalendarDays, Coffee, User, ArrowLeft, ArrowRightLeft, Ban,
    KeyRound, Camera, ClipboardList, Palmtree, RefreshCw, DollarSign, FileCheck, Check, X, Search, Stethoscope, ChevronLeft, ChevronRight,
    Copy, Printer
} from 'lucide-react';
import { REQUEST_TYPES, REQUEST_STATUS } from '@nucleo/store/slices/requestsSlice';
import { EVENT_TYPES, WEEK_DAYS, SIN_ASIGNAR } from '../components/common/catalogos/constantes';
import { formatDate, formatTime12h, getEffectiveStatus } from '@nucleo/utils/helpers';
import { useStaffStore } from '@nucleo/store/staffStore';
import { departamentoDeCargo, respondeA as aQuienResponde } from '@nucleo/utils/roles';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fetchEmployeeApprovalRequestsDetail } from '@nucleo/data/requests';
import { fetchEmployeeTimeline, fetchCredenciales } from '@nucleo/data/employees';
import { descuentoDeSuspension } from '@nucleo/utils/quincena';
import { historialDeFicha, ausenciasFiltradas, diasDeAusencia, varianteDeEvento, eventoVigente, datosParaCorregir, soporteDe, esSancion } from '@nucleo/utils/historialDeFicha';
// `lazy`: el carné del día arrastra el selector de sala y su diálogo, y esta
// vista la abre TODO el personal para mirar su propio expediente. Sólo lo baja
// quien tiene el permiso — y sólo cuando el bloque llega a pintarse.
const CarneDelDia = lazy(() => import('../components/personal/CarneDelDia'));

// `lazy` por el mismo motivo, y medido: estático costaba **+4 kB gzip** en el
// chunk de esta vista, que abre TODO el personal para mirar su propio
// expediente. Sancionar es de unos pocos y ocurre pocas veces al año — no puede
// viajar en la carga de todos los días.
const SancionModal = lazy(() => import('../components/personal/SancionModal'));
// El respaldo de un evento se ve DENTRO del portal, no en otra pestaña.
const VisorDeDocumento = lazy(() => import('../components/common/VisorDeDocumento'));
// `lazy`: la lista del expediente (con las reglas de vigencia de cada
// documento) sólo se pinta en la pestaña Archivo, y la ficha abre en
// Historial. Viajaba en la carga de todos (~5 kB gzip, 2026-10-24).
const EmployeeDocumentsList = lazy(() => import('../components/common/EmployeeDocumentsList'));
import AvatarConEstado from '../components/common/AvatarConEstado';
import { tiempoEnLaEmpresa } from '@nucleo/utils/miPerfil';
import GlassViewLayout from '../components/GlassViewLayout';
import ConfirmModal from '../components/common/ConfirmModal';
import PortalTextarea from '../components/common/PortalTextarea';
import SearchInput from '../components/common/SearchInput';
import { clickable } from '@nucleo/utils/clickable';
import ModalShell from '../components/common/ModalShell';

import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { lactanciaVigente } from '@nucleo/utils/lactancia';
import LiquidDatePicker from '../components/common/LiquidDatePicker';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fijarContrasenaDeEmpleado } from '@nucleo/data/auth';

import TituloDeSeccion from '../components/common/TituloDeSeccion';
import PuntoDeEstado from '../components/common/PuntoDeEstado';
import IconoEnCaja from '../components/common/IconoEnCaja';
const EmployeeDetailView = ({ activeEmployee, openModal, setView, activeTab, setActiveTab }) => {
    const navigate = useNavigate(); 
    const employees = useStaffStore(s => s.employees);
    const branches = useStaffStore(s => s.branches);
    const shifts = useStaffStore(s => s.shifts);
    const cargosDeLaEmpresa = useStaffStore(s => s.roles);
    const employeesStatus = useStaffStore(s => s.employeesStatus);
    const { user, hasPermission } = useAuth();
    const canEdit = hasPermission('staff_detail', 'can_edit');
    // La sección de dinero del expediente estaba gateada por `canEdit`, o sea
    // por poder EDITAR la ficha — no por el módulo que existe para eso. Con
    // `staff_salary` sin gatear nada, la llave de la pantalla de Permisos era
    // decorativa y quien podía editar veía el sueldo tuviera o no la llave.
    // Desde el 2026-08-23 el dato tampoco VIAJA sin permiso: salió de
    // `employees_safe` y vive detrás de `get_employee_salarios`.
    const puedeVerSalario = hasPermission('staff_salary', 'can_view');
    // UN solo permiso para los DOS papeles — corrección del usuario el
    // 2026-08-20: «los que pueden imprimir carné solo es admin». Antes la
    // reimpresión del plástico colgaba de `kiosk_pin`, que tiene otra lista de
    // roles y además significa otra cosa (ver y copiar el PIN de marcación, que
    // es lo que decide si a alguien se le muestra el suyo en su propia
    // pantalla). Dos llaves con listas distintas para «imprimir un carné» es
    // exactamente lo que él vio y corrigió.
    const puedeImprimirCarne = hasPermission('carne_temporal', 'can_edit');
    
    const [_activeTab, _setActiveTab] = useState('history');
    const currentTab = activeTab || _activeTab;
    const setCurrentTab = setActiveTab || _setActiveTab;

    const [showResetConfirm, setShowResetConfirm] = useState(false);
    const [respaldoViendo, setRespaldoViendo] = useState(null);
    const [isResetting, setIsResetting] = useState(false);
    const [resetResult, setResetResult] = useState(null); // contraseña temporal generada
    const [copiedPwd, setCopiedPwd]     = useState(false);
    const [cancelingEventId, setCancelingEventId] = useState(null);
    const [cancelReason, setCancelReason] = useState('');
    const [showCancelModal, setShowCancelModal] = useState(false);
    const [cancelModalRender, setCancelModalRender] = useState(false);
    const [isCancelling, setIsCancelling] = useState(false);

    // ── Timeline: fuente de verdad desde employee_timeline view ──────────────
    const [timelineData, setTimelineData]         = useState([]);
    const [isLoadingTimeline, setIsLoadingTimeline] = useState(false);

    // ── Tab Solicitudes: solo lectura, historial del empleado (crear/cancelar
    // se hace desde Gestión de Solicitudes — ver botón "Nueva solicitud" abajo) ──
    const [empRequests, setEmpRequests]       = useState([]);
    const [isLoadingEmpReqs, setIsLoadingEmpReqs] = useState(false);

    const loadEmpRequests = useCallback(async () => {
        const eid = activeEmployee?.id || user?.id;
        if (!eid) return;
        setIsLoadingEmpReqs(true);
        try {
            // Devuelve el ARRAY —ya paginado—, y `null` si falló la primera
            // página (el motivo ya quedó en consola). Distinguirlo de `[]`
            // importa: un historial vacío por error se lee como «esta persona
            // nunca pidió nada».
            const data = await fetchEmployeeApprovalRequestsDetail(eid);
            if (data === null) console.error('loadEmpRequests: no se pudo cargar el historial');
            setEmpRequests(data || []);
        } catch { /* silencioso */ }
        finally { setIsLoadingEmpReqs(false); }
    }, [activeEmployee?.id, user?.id]);

    useEffect(() => {
        if (currentTab === 'requests') loadEmpRequests();
    }, [currentTab, loadEmpRequests]);

    useEffect(() => {
        if (showCancelModal) setCancelModalRender(true);
        else { const t = setTimeout(() => setCancelModalRender(false), 300); return () => clearTimeout(t); }
    }, [showCancelModal]);

    // ── Cargar timeline desde la VIEW employee_timeline ──────────────────────
    const fetchTimeline = useCallback(async () => {
        const eid = activeEmployee?.id || user?.id;
        if (!eid) return;
        setIsLoadingTimeline(true);
        try {
            const { data, error } = await fetchEmployeeTimeline(eid);
            if (error) console.error('fetchTimeline failed:', error.message);
            setTimelineData(data || []);
        } catch (e) {
            console.error('Error cargando timeline:', e);
        } finally {
            setIsLoadingTimeline(false);
        }
    }, [activeEmployee?.id, user?.id]);

    useEffect(() => { fetchTimeline(); }, [fetchTimeline]);

    useEffect(() => {
        window.addEventListener('force-history-refresh', fetchTimeline);
        return () => window.removeEventListener('force-history-refresh', fetchTimeline);
    }, [fetchTimeline]);

    const targetId = activeEmployee?.id || user?.id;
    const emp = employees.find(e => String(e.id) === String(targetId)) || (activeEmployee || user);
    const superiores = aQuienResponde(cargosDeLaEmpresa, emp?.role_id);
    const departamento = departamentoDeCargo(cargosDeLaEmpresa, emp?.role_id);

    const branch = branches.find(b => String(b.id) === String(emp?.branchId || emp?.branch_id));

    const [ausenciasSearch, setAusenciasSearch]           = useState('');

    // El contrato de §24 (Escape cierra y limpia, clic afuera cierra solo si
    // está vacío) ya lo trae `SearchInput expandable` adentro — acá estaba
    // cableado a mano junto con el toggle y el `<input>`.
    const [ausenciasSelectedDay, setAusenciasSelectedDay] = useState(null);
    const [ausenciasCalMonth, setAusenciasCalMonth]       = useState(() => new Date());

    // El historial sale del núcleo (`historialDeFicha`), que además amarra cada
    // novedad con su fila real de `employee_events`: la vista no trae el id, y
    // con el id sintético de antes «Editar», «Cancelar» y «Adjuntar» no
    // encontraban la fila.
    const timeline = useMemo(() => historialDeFicha(timelineData, emp?.history || []), [timelineData, emp]);
    // La lactancia se DERIVA de la maternidad (RIT Art. 61, `lactancia.js`).
    const lactancia = useMemo(() => lactanciaVigente(emp?.history || [], hoySV()), [emp]);
    const terminarLactancia = useStaffStore((s) => s.terminarLactancia);
    const [terminandoLactancia, setTerminandoLactancia] = useState(null);   // null = cerrado; 'AAAA-MM-DD' = abierto
    const [guardandoLactancia, setGuardandoLactancia] = useState(false);
    const confirmarFinDeLactancia = useCallback(async () => {
        if (!lactancia || !terminandoLactancia) return;
        setGuardandoLactancia(true);
        try {
            await terminarLactancia(lactancia.eventoId, emp.id, terminandoLactancia);
            useToastStore.getState().showToast('Lactancia terminada', `Último día: ${fechaTexto(terminandoLactancia, { day: 'numeric', month: 'long' })}.`, 'success');
            setTerminandoLactancia(null);
        } catch (err) {
            useToastStore.getState().showToast('No se pudo guardar', mensajeAmigable(err), 'error');
        } finally {
            setGuardandoLactancia(false);
        }
    }, [lactancia, terminandoLactancia, terminarLactancia, emp]);

    // `?corregir=<evento>`: llega desde «Bajas con el cierre pendiente» de
    // Personal y abre la corrección de esa novedad (2026-11-14). Una sola vez:
    // el parámetro se quita al abrir. Espera al historial, que llega después
    // de la ficha (y con él, la ficha ya es la activa del modal).
    const [params, setParams] = useSearchParams();
    const corregir = params.get('corregir');
    useEffect(() => {
        if (!corregir || !timeline.length || typeof openModal !== 'function') return;
        const ev = timeline.find(e => String(e.eventoId) === String(corregir));
        setParams(p => { const q = new URLSearchParams(p); q.delete('corregir'); return q; }, { replace: true });
        if (ev && eventoVigente(ev) && canEdit) openModal('newEvent', datosParaCorregir(ev, emp.id));
    }, [corregir, timeline]); // eslint-disable-line react-hooks/exhaustive-deps

    // `?accion=prorroga|baja`: llega desde «Contratos vencidos» de Personal y
    // abre la novedad ya elegida (2026-11-20). La baja va por fin del plazo,
    // con la fecha en que venció el contrato. Una sola vez: el parámetro se quita.
    const accion = params.get('accion');
    useEffect(() => {
        if (!accion || !emp?.id || typeof openModal !== 'function') return;
        setParams(p => { const q = new URLSearchParams(p); q.delete('accion'); return q; }, { replace: true });
        if (!canEdit) return;
        const fin = emp.contract_end_date ? String(emp.contract_end_date).slice(0, 10) : null;
        if (accion === 'prorroga') openModal('newEvent', { type: 'CONTRACT_EXTENSION', employeeId: emp.id, date: hoySV() });
        if (accion === 'baja') openModal('newEvent', { type: 'TERMINATION', employeeId: emp.id, terminationReason: 'VENCIMIENTO_PLAZO', date: fin || hoySV(), ultimoDiaLaborado: fin || undefined });
    }, [accion, emp?.id]); // eslint-disable-line react-hooks/exhaustive-deps

    const ausenciasData = useMemo(() => {
        const mes = `${ausenciasCalMonth.getFullYear()}-${String(ausenciasCalMonth.getMonth() + 1).padStart(2, '0')}`;
        let list = ausenciasFiltradas(timeline, { mes, dia: ausenciasSelectedDay });
        if (ausenciasSearch.trim()) list = list.filter(ev => tokenMatch(ausenciasSearch, ev.note, ev.type));
        return list;
    }, [timeline, ausenciasSelectedDay, ausenciasCalMonth, ausenciasSearch]);

    // Calendar: expand date ranges → map { dateStr: { types, events, isInsuranceDay } }
    // Calendario: cada día con sus ausencias (núcleo, `diasDeAusencia`).
    const ausenciasCalEvents = useMemo(() => {
        const dias = diasDeAusencia(timeline, hoySV());
        return Object.fromEntries(Object.entries(dias).map(([d, c]) => [d, {
            types: new Set([c.permiso && 'PERMIT', c.incapacidad && 'DISABILITY'].filter(Boolean)),
            events: c.eventos, isInsuranceDay: c.seguro,
        }]));
    }, [timeline]);

    // Shift hours per Spanish day name, for tooltip "horas de turno"
    const shiftHoursMap = useMemo(() => {
        const map = {};
        const scheduleMap = emp.weeklySchedule || {};
        WEEK_DAYS.forEach(wd => {
            const shiftId = scheduleMap[wd.id];
            if (!shiftId || shiftId === 'LIBRE') return;
            const shift = shifts.find(s => String(s.id) === String(shiftId));
            if (!shift?.start || !shift?.end) return;
            const [sh, sm] = shift.start.split(':').map(Number);
            const [eh, em] = shift.end.split(':').map(Number);
            let mins = (eh * 60 + em) - (sh * 60 + sm);
            if (mins < 0) mins += 24 * 60;
            map[wd.name] = Math.round(mins / 6) / 10;
        });
        return map;
    }, [emp?.weeklySchedule, shifts]);

    const ausenciasCalDays = useMemo(() => {
        const y = ausenciasCalMonth.getFullYear(), m = ausenciasCalMonth.getMonth();
        const firstDow = new Date(y, m, 1).getDay();
        const dim = new Date(y, m + 1, 0).getDate();
        const cells = [];
        for (let i = 0; i < firstDow; i++) cells.push(null);
        for (let d = 1; d <= dim; d++) cells.push(d);
        return { cells, year: y, month: m };
    }, [ausenciasCalMonth]);

    // Las iniciales de respaldo se fueron con el avatar suelto que había acá:
    // hoy las resuelve `AvatarConEstado` con `shortEmployeeName`, que da DOS
    // letras —primer nombre y primer apellido— en vez de la primera del nombre
    // completo. Es el mismo respaldo que ya usa el resto del portal.
    //
    // El nombre del componente viejo NO se escribe entre ángulos ni siquiera en
    // un comentario: el detector `import` de `gate:design` lee el fuente como
    // texto y no distingue una etiqueta de una mención, así que lo marcaría
    // como «usado sin importar». Y tiene razón en no distinguirlo — un
    // detector que intente adivinar cuál de los dos es dejaría pasar el caso
    // real, que el build tampoco ve.

    const age = useMemo(() => {
        if (!emp?.birth_date && !emp?.birthDate) return null;
        const bDate = new Date((emp.birth_date || emp.birthDate) + 'T12:00:00');
        const diff = Date.now() - bDate.getTime();
        return Math.floor(diff / (1000 * 60 * 60 * 24 * 365.25));
    }, [emp?.birth_date, emp?.birthDate]);

    // La antigüedad sale del canónico (`tiempoEnLaEmpresa`): esta copia a mano
    // contaba meses de calendario sin mirar el día y daba «2 Meses» a quien
    // llevaba 1 mes y 30 días.
    const tenure = useMemo(() => {
        const hire = emp?.hire_date || emp?.hireDate;
        return hire ? tiempoEnLaEmpresa(hire) : 'Sin fecha';
    }, [emp?.hire_date, emp?.hireDate]);

    const latePunches = useMemo(() => {
        return (emp?.attendance || []).filter(a => a.type === 'LATE').length;
    }, [emp?.attendance]);

    const scheduleData = useMemo(() => {
        const scheduleMap = emp?.weeklySchedule || {};
        return WEEK_DAYS.map(wd => {
            const shiftId = scheduleMap[wd.id];
            if (!shiftId || shiftId === 'LIBRE') {
                return { day: wd.name, active: false, start: '-', end: '-', break: '-' };
            }
            const assignedShift = shifts.find(s => String(s.id) === String(shiftId));
            if (!assignedShift) {
                return { day: wd.name, active: false, start: '-', end: '-', break: '-' };
            }
            return {
                day: wd.name, active: true, start: formatTime12h(assignedShift.start),
                end: formatTime12h(assignedShift.end), break: 'Definido por Ley'
            };
        });
    }, [emp?.weeklySchedule, shifts]);

    const todayName = useMemo(() => {
        const days = { 0: 'Domingo', 1: 'Lunes', 2: 'Martes', 3: 'Miércoles', 4: 'Jueves', 5: 'Viernes', 6: 'Sábado' };
        return days[new Date().getDay()];
    }, []);

    // 🚨 MODO PRO 1: useCallback para evitar re-renders innecesarios en componentes hijos
    // Mismo gate que StaffManagementView.jsx (Bloque 6.B): sin employeesStatus==='ready',
    // `emp` puede venir del snapshot sanitizado de localStorage (sin DUI/ISSS/AFP/banco/
    // kiosk_pin) y guardar sin darse cuenta los sobrescribe con NULL en la BD.
    const handleEditProfile = useCallback((e) => {
        if(e) { e.preventDefault(); e.stopPropagation(); }
        if (employeesStatus !== 'ready') {
            useToastStore.getState().showToast(
                'Cargando datos completos…',
                'Todavía se están cargando los datos del empleado. Espera un momento y vuelve a intentarlo.',
                'info'
            );
            return;
        }
        if (typeof openModal === 'function') openModal('editEmployee', emp);
    }, [openModal, emp, employeesStatus]);

    const handleNewHRAction = useCallback((e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof openModal === 'function') openModal('newEvent', { type: 'TRANSFER', employeeId: emp?.id });
    }, [openModal, emp?.id]);

    // Dos props y no una: al poner el empleado en null, el cuerpo se
    // desmontaría en el acto mientras `ModalShell` todavía anima su salida, y
    // la hoja no se cerraría sino que desaparecería. Está escrito en ModalShell.
    const [sancionAbierta, setSancionAbierta] = useState(false);

    const handleVacationRecall = useCallback((e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof openModal === 'function') openModal('vacationRecall', { employee: emp });
    }, [openModal, emp]);

    // 🚨 MODO PRO 4: Fallback Skeleton en lugar de pantalla blanca (return null)
    if (!emp) return (
        <div className="w-full h-[100dvh] flex items-center justify-center bg-surface-page">
            <div className="flex flex-col items-center gap-4">
                <div className="w-24 h-24 skeleton rounded-full" />
                <div className="h-4 w-40 skeleton rounded-full" />
                <div className="h-3 w-24 skeleton rounded-full" />
            </div>
        </div>
    );

    const handleResetPassword = () => setShowResetConfirm(true);

    /**
     * Reimprime el carné de PLÁSTICO: la MISMA tarjeta de pie que sale al crear
     * al empleado (`descargarHojaDeCarnes` de `documentoDeBienvenida`), en PDF
     * carta con marcas de corte. No sale por la ticketera a propósito: lleva el
     * PIN permanente de esta persona.
     *
     * El PIN no viaja con la ficha —es una credencial, se pide aparte con la
     * misma compuerta que gobierna verlo— así que se busca al apretar el botón.
     */
    const reimprimirCarne = async () => {
        const { showToast } = useToastStore.getState();
        try {
            const mapa = await fetchCredenciales([emp.id], { lanzar: true });
            const { descargarHojaDeCarnes } = await import('../plataforma/documentoDeBienvenida');
            const r = await descargarHojaDeCarnes([{
                nombre: emp.name,
                cargo: emp.role || '',
                sala: branch?.name || '',
                tipoDeSede: branch?.type || '',
                cargoId: emp.role_id ?? emp.roleId ?? null,
                fechaDeInicio: emp.hire_date || emp.hireDate || null,
                valorDelCarne: mapa.get(emp.id)?.kiosk_pin || null,
                foto: emp.photo || null,
            }], { archivo: `carne-${String(emp.name || 'empleado').trim().toLowerCase().replace(/\s+/g, '-')}.pdf` });
            if (!r.ok) { showToast('No se pudo imprimir el carné', r.motivo || 'Intenta de nuevo.', 'error'); return; }
            showToast('Carné descargado', 'Ábrelo e imprímelo al 100 %. Recórtalo por las marcas.', 'success');
        } catch (err) {
            showToast('No se pudo imprimir el carné', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        }
    };

    const executeResetPassword = async () => {
        setIsResetting(true);
        try {
            // Sin mirar el error, una edge function que falla cae en el `else`
            // de abajo con un mensaje genérico y el motivo real se pierde.
            // `CONTRASENA_RESTABLECIDA` lo anota `fijarContrasenaDeEmpleado`.
            const { data, error } = await fijarContrasenaDeEmpleado(emp.username, '1234', { employeeId: emp.id });
            if (error) throw error;
            if (data?.ok) {
                setShowResetConfirm(false);
                if (data.tempPassword) {
                    setCopiedPwd(false);
                    setResetResult({ password: data.tempPassword });
                } else {
                    useToastStore.getState().showToast(
                        'Contraseña Restablecida',
                        `${emp.name} deberá cambiar su contraseña en su próximo acceso.`,
                        'success'
                    );
                }
            } else {
                useToastStore.getState().showToast('Error', 'No se pudo restablecer.', 'error');
            }
        } catch {
            useToastStore.getState().showToast('Error', 'Error de conexión.', 'error');
        } finally {
            setIsResetting(false);
        }
    };

    // 🚨 MODO PRO 2: Inteligencia Regional (WhatsApp SV)
    const formatWhatsAppLink = (phoneString) => {
        if (!phoneString) return '#';
        const cleanPhone = phoneString.replace(/\D/g, '');
        // Si tiene exactamente 8 dígitos, asumimos que es número local de SV y le ponemos el 503
        if (cleanPhone.length === 8) return `https://wa.me/503${cleanPhone}`;
        return `https://wa.me/${cleanPhone}`;
    };

    const headerControls = (
        <div data-surface="card" className="flex items-center gap-2 md:gap-3 p-2 md:p-2.5 w-max max-w-full overflow-x-auto hide-scrollbar">
            
            {/* Cinco pestañas escritas a mano, con una píldora deslizante
                propia: un `<div absolute>` cuyo `translateX` se calculaba con
                una cadena de cinco ternarios y `w-[calc(20%-2px)]` — o sea que
                agregar una sexta pestaña rompía la aritmética en silencio. Y su
                fondo era `bg-white` FIJO, que en los dos temas oscuros dejaba
                una píldora blanca.
                `SegmentedControl` ya modela esto, y de paso trae el
                `role="radiogroup"` que decía "1 de 5". */}
            <SegmentedControl
                label="Sección del perfil"
                value={currentTab}
                onChange={setCurrentTab}
                options={[
                    { value: 'history',     label: 'Historial',   icon: Clock },
                    { value: 'documents',   label: 'Archivo',     icon: FileText },
                    { value: 'permissions', label: 'Ausencias',   icon: Stethoscope },
                    { value: 'payroll',     label: 'Horarios',    icon: Wallet },
                    { value: 'requests',    label: 'Solicitudes', icon: ClipboardList },
                ]}
            />

            {canEdit && <div className="w-px h-6 bg-divider mx-1 shrink-0"></div>}

            {canEdit && getEffectiveStatus(emp) === 'En Vacaciones' && (
                <Button tone="warning" size="sm" icon={Palmtree} disabled={!canEdit} onClick={handleVacationRecall} aria-label="Ingreso en vacaciones"><span className="hidden sm:inline">Ingreso en Vacaciones</span></Button>
            )}
            {/* En el teléfono el rótulo es `hidden sm:inline`: sin `aria-label`
                el botón quedaba como un ícono mudo para el lector de pantalla
                (prueba en vivo, 2026-10-22). */}
            {canEdit && (
                <Button size="sm" tone="warning" icon={AlertTriangle} disabled={!canEdit} onClick={handleNewHRAction} aria-label="Acciones de personal: traslado, ascenso, salario, incapacidad o baja" title="Traslado, ascenso, salario, incapacidad, baja…"><span className="hidden sm:inline">Acciones</span></Button>
            )}
            {/* Sanciona quien puede editar la ficha — el mismo permiso que exige
                `registrar_sancion` en la base. Que los dos coincidan importa: un
                botón visible que la base rechaza enseña a desconfiar del portal. */}
            {canEdit && (
                <Button tone="warning" size="sm" icon={ShieldAlert} onClick={() => setSancionAbierta(true)} aria-label="Registrar una sanción"><span className="hidden sm:inline">Sanción</span></Button>
            )}
            {/* Sólo se monta cuando se abre: montarlo siempre traería el chunk
                al entrar al expediente, que es exactamente lo que el `lazy`
                viene a evitar. */}
            {sancionAbierta && (
                <Suspense fallback={null}>
                    <SancionModal
                        open={sancionAbierta}
                        onClose={() => setSancionAbierta(false)}
                        empleado={emp}
                        sala={branch?.name}
                        firmante={user?.name}
                        // Sin esto la sanción recién puesta no aparecía en el
                        // historial —ni la etiqueta «Suspendido»— hasta recargar.
                        onGuardado={(eventoId) => {
                            window.dispatchEvent(new CustomEvent('force-history-refresh'));
                            if (eventoId) useStaffStore.getState().traerEventoAlHistorial(emp.id, eventoId);
                        }}
                    />
                </Suspense>
            )}
            {respaldoViendo && (
                <Suspense fallback={null}>
                    <VisorDeDocumento url={respaldoViendo.url}
                        nombre={respaldoViendo.file_name || respaldoViendo.name || 'Respaldo'}
                        alCerrar={() => setRespaldoViendo(null)} />
                </Suspense>
            )}
        </div>
    );

    return (
        <>
        <GlassViewLayout
            icon={null} 
            title={
                <div className="flex items-center gap-3 md:gap-4">
                    {canEdit && (
                        <Button
                            icon={ArrowLeft}
                            iconOnly
                            size="lg"
                            variant="secondary"
                            onClick={() => {
                                if (typeof setView === 'function') setView('dashboard');
                                else navigate('/personal');
                            }}
                            title="Volver a personal"
                        />
                    )}

                    <div className="w-10 h-10 md:w-12 md:h-12 rounded-2xl md:rounded-2xl bg-brand text-white flex items-center justify-center shadow-[var(--shadow-glow-brand)] shrink-0">
                        <User size={20} className="md:w-6 md:h-6" strokeWidth={2} />
                    </div>

                    <div className="flex flex-col items-start justify-center cursor-default">
                        <h2 className="text-title md:text-title-lg font-black text-content leading-none tracking-tight">Perfil de empleado</h2>
                    </div>
                </div>
            }
            filtersContent={headerControls}
            transparentBody={true}
        >
            <div className="w-full relative z-base animate-in fade-in duration-[var(--dur-lento)]">
                <div className="max-w-7xl mx-auto w-full pb-12">


                    {/* --- MINI-DASHBOARD (SIGNOS VITALES) --- */}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0 mb-4 md:mb-5">
                        <div data-surface="card" className="p-4 md:p-5 flex items-center gap-4 transition-all hover:bg-surface-card-hover">
                            <div className="p-2.5 bg-success/10 text-success rounded-xl shadow-sm border border-success/30"><CheckCircle2 size={18} strokeWidth={2.5}/></div>
                            <div>
                                <p className="text-micro font-black text-content-2 uppercase tracking-widest">Estado</p>
                                <p className="text-body md:text-body-lg font-bold text-content">{emp.effectiveStatus || emp.status || 'Activo'}</p>
                            </div>
                        </div>
                        <div data-surface="card" className="p-4 md:p-5 flex items-center gap-4 transition-all hover:bg-surface-card-hover">
                            <div className="p-2.5 bg-chart-1/10 text-brand-text rounded-xl shadow-sm border border-chart-1/30"><Briefcase size={18} strokeWidth={2.5}/></div>
                            <div>
                                <p className="text-micro font-black text-content-2 uppercase tracking-widest">Antigüedad</p>
                                <p className="text-body md:text-body-lg font-bold text-content truncate">{tenure}</p>
                            </div>
                        </div>
                        <div data-surface="card" className="p-4 md:p-5 flex items-center gap-4 transition-all hover:bg-surface-card-hover">
                            <div className="p-2.5 bg-chart-6/10 text-chart-6 rounded-xl shadow-sm border border-chart-6/30"><Cake size={18} strokeWidth={2.5}/></div>
                            <div>
                                <p className="text-micro font-black text-content-2 uppercase tracking-widest">Edad</p>
                                <p className="text-body md:text-body-lg font-bold text-content">{age ? `${age} Años` : 'N/D'}</p>
                            </div>
                        </div>
                        <div data-surface="card" className="p-4 md:p-5 flex items-center gap-4 transition-all hover:bg-surface-card-hover">
                            <div className={`p-2.5 rounded-xl shadow-sm border ${latePunches > 0 ? 'bg-danger/10 text-danger border-danger/30' : 'bg-surface-card-hover text-content-3 border-divider'}`}><AlertCircle size={18} strokeWidth={2.5}/></div>
                            <div>
                                <p className="text-micro font-black text-content-2 uppercase tracking-widest">Tardanzas (Mes)</p>
                                <p className={`text-body md:text-body-lg font-bold ${latePunches > 0 ? 'text-danger' : 'text-content'}`}>{latePunches} Acumuladas</p>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 md:gap-8">
                        
                        {/* --- TARJETA DE PERFIL (IZQUIERDA) --- */}
                        <div className="lg:col-span-4 space-y-5">
                            <div data-surface="card" className="relative w-full overflow-hidden">
                                
                                <div className="absolute top-0 h-32 w-full bg-gradient-to-b from-brand/15 to-transparent"></div>
                                
                                <div className="px-6 pb-8 pt-10 flex flex-col items-center relative z-base">
                                    
                                    {/* El aro del estado, también acá — es la pantalla donde se
                                        viene a saber de esta persona en particular, así que si no
                                        está, es lo primero que hay que ver. A este tamaño la
                                        escalera de `AvatarConEstado` sí pinta el chip con el
                                        ícono, que es lo que dice QUÉ pasa sin leer.

                                        104 es el tamaño de RETRATO de la escala (2026-11-06):
                                        el mismo en el perfil y acá, en todo ancho. */}
                                    <div className="rounded-full p-1.5 bg-surface-card border border-border-card shadow-xl mb-5 group relative">
                                        <AvatarConEstado
                                            emp={emp} px={104} marco=""
                                            className="group-hover:scale-105 transition-transform duration-[var(--dur-lento)]"
                                        />
                                        {canEdit && (
                                            <div className="absolute inset-0 rounded-full bg-scrim opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-all duration-[var(--dur-slow)] flex items-center justify-center cursor-pointer"
                                                onClick={handleEditProfile}>
                                                <Camera size={24} className="text-white"/>
                                            </div>
                                        )}
                                        {(emp.effectiveStatus === 'Activo' || emp.effectiveStatus === 'En Apoyo') && (
                                            <span className="absolute bottom-2 right-4 w-5 h-5 bg-success border-4 border-surface-card rounded-full shadow-sm z-base"></span>
                                        )}
                                    </div>
                                    
                                    <h2 className="text-2xl md:text-3xl font-black text-content text-center leading-tight mb-1.5 tracking-tight">
                                        {emp.name}
                                    </h2>
                                    
                                    <div className="flex flex-col items-center gap-2 mb-8">
                                        <Badge variant="info"> {emp.role || 'Sin Cargo Asignado'}</Badge>
                                        {departamento && <span className="text-caption font-bold text-content-2 text-center">{departamento}</span>}
                                        {superiores && <span className="text-caption text-content-2 text-center">Responde a {superiores}</span>}
                                        <span className="text-caption font-black text-content-2 uppercase tracking-widest">
                                            CÓD: {emp.code || 'S/N'}
                                        </span>
                                        {lactancia && (
                                            <div className="flex items-center gap-2 mt-1">
                                                <Badge variant="info">Lactancia hasta el {fechaTexto(lactancia.hasta, { day: 'numeric', month: 'short', year: 'numeric' })}</Badge>
                                                {canEdit && (
                                                    <Button size="sm" variant="secondary" onClick={() => setTerminandoLactancia(hoySV())} aria-label="Terminar la lactancia antes">Terminar</Button>
                                                )}
                                            </div>
                                        )}
                                        {canEdit && (
                                            <div className="flex gap-2 mt-3 justify-center animate-in fade-in duration-[var(--dur-slow)]">
                                                <Button icon={Pencil} disabled={!canEdit} onClick={handleEditProfile}>Editar</Button>
                                                <Button tone="warning" icon={KeyRound} onClick={handleResetPassword}>Contraseña</Button>
                                            </div>
                                        )}
                                        {puedeImprimirCarne && (
                                            <div className="mt-1 animate-in fade-in duration-[var(--dur-slow)]">
                                                <Suspense fallback={null}>
                                                    <CarneDelDia
                                                        employeeId={emp.id}
                                                        nombre={emp.name}
                                                        cargo={emp.role || ''}
                                                        sala={branch?.name || ''}
                                                    />
                                                </Suspense>
                                                <div className="flex justify-center mt-2">
                                                    <Button variant="secondary" size="sm" icon={Printer} onClick={reimprimirCarne}>
                                                        Reimprimir el carné de plástico
                                                    </Button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                    
                                    <div className="w-full space-y-3">
                                        <div data-surface="card" className="group flex items-center gap-3.5 p-3.5 hover:bg-surface-card-hover transition-colors">
                                            <div className="size-9 grid place-items-center bg-surface-card border border-divider rounded-xl shadow-sm text-brand-text group-hover:scale-110 transition-transform"><Mail size={16} strokeWidth={2.5}/></div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-micro font-black text-content-3 uppercase tracking-widest mb-0.5">Correo</p>
                                                <p className="text-body-sm font-bold text-content-2 truncate">{emp.email || emp.username || 'No registrado'}</p>
                                            </div>
                                        </div>

                                        <div data-surface="card" className="group flex items-center gap-3.5 p-3.5 hover:bg-surface-card-hover transition-colors relative">
                                            <div className="size-9 grid place-items-center bg-surface-card border border-divider rounded-xl shadow-sm text-success group-hover:scale-110 transition-transform"><Phone size={16} strokeWidth={2.5}/></div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-micro font-black text-content-3 uppercase tracking-widest mb-0.5">Celular</p>
                                                <p className="text-body-sm font-bold text-content-2">{emp.phone || 'No registrado'}</p>
                                            </div>
                                            {emp.phone && (
                                                <a href={formatWhatsAppLink(emp.phone)} target="_blank" rel="noreferrer" className="absolute right-3 p-2 bg-success/10 text-success rounded-full opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                                    <Phone size={14} strokeWidth={3}/>
                                                </a>
                                            )}
                                        </div>

                                        <div data-surface="card" className="group flex items-center gap-3.5 p-3.5 hover:bg-surface-card-hover transition-colors">
                                            <div className="size-9 grid place-items-center bg-surface-card border border-divider rounded-xl shadow-sm text-chart-3-text group-hover:scale-110 transition-transform"><Shield size={16} strokeWidth={2.5}/></div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-micro font-black text-content-3 uppercase tracking-widest mb-0.5">Documento (DUI)</p>
                                                <p className="text-body-sm font-bold text-content-2">{emp.dui || 'No registrado'}</p>
                                            </div>
                                        </div>

                                        <div data-surface="card" className="group flex items-center gap-3.5 p-3.5 hover:bg-surface-card-hover transition-colors">
                                            <div className="size-9 grid place-items-center bg-surface-card border border-divider rounded-xl shadow-sm text-chart-4-text group-hover:scale-110 transition-transform"><MapPin size={16} strokeWidth={2.5}/></div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-micro font-black text-content-3 uppercase tracking-widest mb-0.5">Sucursal Base</p>
                                                <p className="text-body-sm font-bold text-content-2 truncate">{branch ? branch.name : SIN_ASIGNAR}</p>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* TARJETA DE EMERGENCIA */}
                            {(emp.emergency_contact_name || emp.emergency_contact_phone || emp.blood_type) && (
                                <div className="w-full bg-danger/10 rounded-modal border border-danger/30 shadow-sm p-6 relative overflow-hidden group">
                                    <div className="absolute top-0 right-0 p-4 opacity-10 text-danger group-hover:scale-110 transition-transform duration-[var(--dur-lento)]"><HeartPulse size={80} /></div>
                                    <TituloDeSeccion nivel="seccion" tono="danger" className="mb-4 flex items-center gap-2">
                                        <HeartPulse size={14} strokeWidth={3}/> Contacto de Emergencia
                                    </TituloDeSeccion>
                                    <div className="space-y-3 relative z-base">
                                        {emp.emergency_contact_name && (
                                            <div>
                                                <p className="text-micro font-black text-content-2 uppercase tracking-widest">Avisar a</p>
                                                <p className="text-body font-bold text-content">{emp.emergency_contact_name}</p>
                                            </div>
                                        )}
                                        {emp.emergency_contact_phone && (
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-micro font-black text-content-2 uppercase tracking-widest">Teléfono</p>
                                                    <p className="text-body font-bold text-content">{emp.emergency_contact_phone}</p>
                                                </div>
                                                <a href={`tel:${emp.emergency_contact_phone.replace(/\D/g,'')}`} className="p-2.5 bg-danger/10 text-danger rounded-full hover:bg-danger-solid hover:text-white transition-colors shadow-sm">
                                                    <Phone size={14} strokeWidth={2.5}/>
                                                </a>
                                            </div>
                                        )}
                                        {emp.blood_type && (
                                            <div className="pt-2 border-t border-danger/30">
                                                <p className="text-micro font-black text-content-2 uppercase tracking-widest">Tipo de Sangre</p>
                                                <p className="text-body font-black text-danger">{emp.blood_type}</p>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* --- CONTENIDO PRINCIPAL (DERECHA) --- */}
                        <div className="lg:col-span-8">
                            <div data-surface="card" className="p-5 md:p-8 min-h-[600px] overflow-hidden relative">
                                
                                {/* PESTAÑA 1: HISTORIAL */}
                                {currentTab === 'history' && (
                                    <div className="space-y-8 animate-in fade-in slide-in-from-right-4 duration-[var(--dur-lento)]">
                                        <div className="flex justify-between items-center mb-6">
                                            <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                                                <Clock size={18} className="text-brand-text"/> Historial Operativo
                                            </TituloDeSeccion>
                                            <div className="px-3 py-1 bg-surface-card text-content-3 rounded-full text-micro font-black uppercase tracking-widest border border-border-card shadow-sm flex items-center gap-1.5">
                                                {isLoadingTimeline && <LoadingState variant="inline" size="sm" />}
                                                {timeline.length} Eventos
                                            </div>
                                        </div>

                                        <div className="relative border-l border-divider ml-4 md:ml-6 space-y-8 pb-4">
                                            {timeline.length > 0 ? timeline.map((ev, idx) => {
                                                const label = ev.category || EVENT_TYPES[ev.type]?.label || 'Movimiento';
                                                const isHiring = ev.type === 'HIRE' || ev.type === 'HIRING';
                                                // Era una cascada de QUINCE ramas, cada una escribiendo
                                                // `bg-X/10 text-X-text border-X/30` a mano — la paleta SOFT de
                                                // `Badge` copiada quince veces. Ahora es una tabla que devuelve
                                                // el NOMBRE de la variante y el color lo pone el canónico.
                                                // Mismo cambio que `SUC_COLORS` en TabSinVenta (v2.114.0).
                                                //
                                                // El criterio no cambia (T7): los hitos claramente buenos o malos
                                                // usan success/warning/danger; el resto —transferencias,
                                                // categorías de puesto— es categórico puro sin severidad, con los
                                                // mismos chart-N que usa EmployeeProfileView.
                                                // El tono de cada evento sale del núcleo (`varianteDeEvento`).
                                                const evVariante = varianteDeEvento(ev.type, EVENT_TYPES);
                                                return (
                                                    <div key={ev.id || `evt-${idx}`} className="relative pl-8 group">
                                                        <div className={`absolute -left-[9px] top-1.5 w-4 h-4 rounded-full bg-surface-card border-[4px] shadow-sm group-hover:scale-125 transition-transform duration-[var(--dur-slow)] z-base ${isHiring ? 'border-success' : 'border-brand'}`}></div>
                                                        
                                                        <div data-surface="card" className={`hover:bg-surface-card p-5 transition-all duration-[var(--dur-slow)] ${ev.metadata?.status === 'CANCELLED' || ev.metadata?.status === 'SUPERSEDED' ? 'opacity-50' : ''}`}>
                                                            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2 mb-3">
                                                                <Badge variant={evVariante} size="sm">{label}</Badge>
                                                                <Badge>{formatDate(ev.date)}</Badge>
                                                            </div>
                                                            
                                                            <p className="text-body text-content-2 leading-relaxed font-semibold mb-1">
                                                                {ev.note}
                                                            </p>

                                                            {ev.metadata?.permissionDates && ev.metadata.permissionDates.length > 0 && (
                                                                <div className="mt-3 flex flex-wrap gap-1.5">
                                                                    <span className="text-micro font-black uppercase tracking-widest text-content-3 w-full mb-0.5">Días de Ausencia Autorizada:</span>
                                                                    {ev.metadata.permissionDates.map((d, i) => (
                                                                        <Badge key={i} variant="chart-1" uppercase={false}>{formatDate(d)}</Badge>
                                                                    ))}
                                                                </div>
                                                            )}
                                                            
                                                            {ev.metadata?.old_value && ev.metadata?.new_value && (
                                                                 <p className="text-label font-medium text-content-3 mt-2 bg-surface-card-hover p-2 rounded-lg border border-divider flex gap-2 items-center">
                                                                     <span className="font-bold line-through opacity-70">{ev.metadata.old_value}</span> <ArrowRightLeft size={10}/> <span className="font-bold text-brand-text">{ev.metadata.new_value}</span>
                                                                 </p>
                                                            )}
                                                            
                                                            {/* Una suspensión lleva o no descuento de sueldo según decida
                                                                Talento Humano (el dueño, 2026-10-22). Sin decisión, la
                                                                planilla la marca pendiente y no se aprueba. */}
                                                            {ev.type === 'SUSPENSION' && ev.eventoId && ev.metadata?.reclamo?.estado !== 'REVOCADA' && (
                                                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                                                    {descuentoDeSuspension(ev) === true && <Badge variant="danger" size="sm" uppercase={false}>Con descuento de sueldo</Badge>}
                                                                    {descuentoDeSuspension(ev) === false && <Badge variant="success" size="sm" uppercase={false}>Sin descuento de sueldo</Badge>}
                                                                    {descuentoDeSuspension(ev) === null && (
                                                                        <>
                                                                            <Badge variant="warning" size="sm" uppercase={false}>Descuento sin decidir</Badge>
                                                                            {canEdit && [true, false].map(con => (
                                                                                <Button key={String(con)} tone={con ? 'danger' : 'success'} soft size="xs"
                                                                                    onClick={async () => {
                                                                                        try {
                                                                                            // Por `import()`: sólo al decidir (2026-10-24).
                                                                                            const { decidirDescuentoDeSuspension } = await import('@nucleo/data/disciplina');
                                                                                            await decidirDescuentoDeSuspension(ev.eventoId, con);
                                                                                            window.dispatchEvent(new CustomEvent('force-history-refresh'));
                                                                                            useStaffStore.getState().traerEventoAlHistorial(emp.id, ev.eventoId);
                                                                                            useToastStore.getState().showToast('Decidido', con ? 'La suspensión se descuenta del sueldo.' : 'La suspensión no se descuenta del sueldo.', 'success');
                                                                                        } catch (err) {
                                                                                            useToastStore.getState().showToast('No se guardó', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
                                                                                        }
                                                                                    }}>
                                                                                    {con ? 'Con descuento' : 'Sin descuento'}
                                                                                </Button>
                                                                            ))}
                                                                        </>
                                                                    )}
                                                                </div>
                                                            )}

                                                            {!ev.isSystem && typeof openModal === 'function' && (
                                                                <div className="pt-4 mt-3 border-t border-divider flex justify-between items-center">
                                                                    {ev.metadata?.status === 'CANCELLED' ? (
                                                                        <Badge variant="danger" size="sm">CANCELADO</Badge>
                                                                    ) : ev.metadata?.status === 'SUPERSEDED' ? (
                                                                        <Badge size="sm">EDITADO</Badge>
                                                                    ) : soporteDe(ev, emp.documents, emp.history) ? (
                                                                        // El soporte se busca por `event_id` en los documentos de la
                                                                        // ficha: `metadata.document_id`, que era lo único que miraba
                                                                        // este botón, no lo escribe nadie. Con eso, una boleta recién
                                                                        // adjuntada seguía ofreciendo «Adjuntar respaldo».
                                                                        <Button tone="chart-1" soft size="xs" icon={FileText} onClick={() => {
                                                                            const doc = soporteDe(ev, emp.documents, emp.history);
                                                                            if (doc?.url) setRespaldoViendo(doc);
                                                                        }}>Ver respaldo</Button>
                                                                    ) : esSancion(ev) ? null : (
                                                                        <Button tone="chart-4" icon={Paperclip} disabled={!canEdit || !ev.eventoId} onClick={() => openModal('uploadDocument', {}, ev.eventoId)}>Adjuntar respaldo</Button>
                                                                    )}
                                                                    {canEdit && eventoVigente(ev) && (
                                                                        <Button tone="chart-1" icon={Pencil} disabled={!canEdit} onClick={() => openModal('newEvent', datosParaCorregir(ev, emp.id))}>Editar</Button>
                                                                    )}
                                                                    {/* `destructive` a propósito, y por eso lleva `Ban` y no `X`: acá
                                                                        «Cancelar» no cierra un diálogo, ANULA el evento del empleado
                                                                        —pasa a CANCELLED y pide confirmación—. El glifo es lo que
                                                                        separa los dos sentidos de la misma palabra (§15.2). */}
                                                                    {canEdit && eventoVigente(ev) && (
                                                                        <Button variant="destructive" icon={Ban} disabled={!canEdit} onClick={() => { setCancelingEventId(ev.eventoId); setShowCancelModal(true); }}>Cancelar</Button>
                                                                    )}
                                                                </div>
                                                            )}
                                                            {isHiring && (
                                                                <div className="pt-3 mt-1 flex items-center gap-1.5 text-success opacity-70">
                                                                    <Briefcase size={12} strokeWidth={2.5}/> 
                                                                    <span className="text-micro font-black uppercase tracking-widest">Inicio de labores</span>
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                );
                                            }) : (
                                                <EmptyState compact icon={Clock} title="Historial en blanco" />
                                            )}
                                        </div>
                                    </div>
                                )}
                                
                                {/* PESTAÑA 2: DOCUMENTOS */}
                                {currentTab === 'documents' && (
                                    <div className="animate-in fade-in slide-in-from-right-4 duration-[var(--dur-lento)]">
                                         <div className="flex justify-between items-center mb-6">
                                            <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                                                <FileText size={18} className="text-brand-text"/> Documentos
                                            </TituloDeSeccion>
                                        </div>
                                        <Suspense fallback={null}>
                                            <EmployeeDocumentsList documents={emp.employee_documents} emptyLabel="Sin documentos" />
                                        </Suspense>
                                    </div>
                                )}

                                {/* PESTAÑA 3: AUSENCIAS (Permisos + Incapacidades) */}
                                {currentTab === 'permissions' && (() => {
                                    const todayStr = hoySV();
                                    return (
                                    <div className="animate-in fade-in slide-in-from-right-4 duration-[var(--dur-lento)] space-y-5">

                                        {/* ── Cabecera ── */}
                                        <div className="flex flex-wrap items-center justify-between gap-3">
                                            <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                                                <Stethoscope size={18} className="text-warning"/> Ausencias
                                                <span className="text-label font-bold text-content-3 normal-case tracking-normal">Permisos e Incapacidades</span>
                                            </TituloDeSeccion>
                                            <div className="flex items-center gap-2">
                                                {ausenciasSelectedDay && (
                                                    <Button variant="destructive" icon={X} onClick={() => setAusenciasSelectedDay(null)}>{ausenciasSelectedDay}</Button>
                                                )}
                                                {/* Era `SearchInput expandable` reconstruido: contenedor con su propio
                                                    toggle, botón de lupa/X y un `<input>` suelto adentro. El
                                                    canónico ya trae los tres, más el contrato de Escape y clic
                                                    afuera (DESIGN.md §24). */}
                                                <SearchInput
                                                    expandable size="sm"
                                                    value={ausenciasSearch}
                                                    onChange={setAusenciasSearch}
                                                    placeholder="Buscar..."
                                                    ariaLabel="Buscar en las ausencias"
                                                />
                                            </div>
                                        </div>

                                        {/* ── Calendario ── */}
                                        <div data-surface="card" className="p-4 overflow-visible">
                                            {/* Navegación de mes */}
                                            <div className="flex items-center justify-between mb-3">
                                                <Button tone="chart-1" size="xs" icon={ChevronLeft} iconOnly onClick={() => { setAusenciasCalMonth(m => new Date(m.getFullYear(), m.getMonth() - 1, 1)); setAusenciasSelectedDay(null); }} />
                                                <span className="text-body font-black text-content-2 capitalize">
                                                    {ausenciasCalMonth.toLocaleDateString('es-SV', { month: 'long', year: 'numeric' })}
                                                </span>
                                                <Button tone="chart-1" size="xs" icon={ChevronRight} iconOnly onClick={() => { setAusenciasCalMonth(m => new Date(m.getFullYear(), m.getMonth() + 1, 1)); setAusenciasSelectedDay(null); }} />
                                            </div>
                                            {/* Encabezados días */}
                                            <div className="grid grid-cols-7 mb-1">
                                                {['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'].map(d => (
                                                    <div key={d} className="text-center text-micro font-black text-content-3 uppercase tracking-widest py-1">{d}</div>
                                                ))}
                                            </div>
                                            {/* Celdas */}
                                            <div className="grid grid-cols-7 overflow-visible" style={{ gridAutoRows: 'minmax(34px,1fr)' }}>
                                                {ausenciasCalDays.cells.map((day, i) => {
                                                    if (!day) return <div key={`pad-${i}`}/>;
                                                    const mm = String(ausenciasCalDays.month + 1).padStart(2,'0');
                                                    const dd = String(day).padStart(2,'0');
                                                    const ds = `${ausenciasCalDays.year}-${mm}-${dd}`;
                                                    const isToday      = ds === todayStr;
                                                    const isSelected   = ds === ausenciasSelectedDay;
                                                    const cell         = ausenciasCalEvents[ds];
                                                    const hasPermit    = cell?.types?.has('PERMIT');
                                                    const hasDisab     = cell?.types?.has('DISABILITY');
                                                    const isInsurance  = cell?.isInsuranceDay;
                                                    const hasEvents    = hasPermit || hasDisab;

                                                    const _dow     = new Date(ds + 'T12:00:00').getDay();
                                                    const _dayName = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'][_dow];
                                                    const shiftHrs = shiftHoursMap[_dayName];
                                                    const tooltipLines = (cell?.events || []).map(ev => {
                                                        const meta      = ev.metadata || {};
                                                        const isHours   = !!(meta.hours || meta.hoursOnly);
                                                        const label     = ev.type === 'DISABILITY' ? 'Incapacidad' : isHours ? 'Permiso por Horas' : 'Permiso';
                                                        const hoursStr  = isHours ? `${meta.hours || meta.hoursOnly}h ausente` : shiftHrs ? `${shiftHrs}h de turno` : null;
                                                        const note      = ev.note ? ev.note.slice(0, 45) + (ev.note.length > 45 ? '…' : '') : null;
                                                        return { label, hoursStr, note };
                                                    });

                                                    let cellBg;
                                                    if (isSelected) {
                                                        cellBg = 'bg-success shadow-[var(--shadow-glow-success)] ring-2 ring-success/45';
                                                    } else if (isToday) {
                                                        cellBg = 'bg-brand';
                                                    } else if (isInsurance && hasPermit) {
                                                        cellBg = 'bg-gradient-to-br from-warning/10 to-chart-3/10 border border-chart-3/30';
                                                    } else if (isInsurance) {
                                                        cellBg = 'bg-chart-3/10 border border-chart-3/30';
                                                    } else if (hasPermit && hasDisab) {
                                                        cellBg = 'bg-gradient-to-br from-warning/10 to-danger/10 border border-warning/30';
                                                    } else if (hasPermit) {
                                                        cellBg = 'bg-warning/10 border border-warning/30';
                                                    } else if (hasDisab) {
                                                        cellBg = 'bg-danger/10 border border-danger/30';
                                                    } else {
                                                        cellBg = 'hover:bg-chart-1/10';
                                                    }

                                                    return (
                                                        <div key={ds}
                                                            className={`relative group/cal flex flex-col items-center justify-center rounded-lg transition-all duration-[var(--dur-base)] ${hasEvents ? 'cursor-pointer hover:scale-110 hover:z-content hover:shadow-md' : 'cursor-default'} ${cellBg}`}
                                                            {...clickable(() => hasEvents && setAusenciasSelectedDay(prev => prev === ds ? null : ds))}>
                                                            <span className={`text-body-sm font-bold leading-none select-none ${isSelected || isToday ? 'text-white' : hasEvents ? 'text-content-2' : 'text-content-3'}`}>
                                                                {day}
                                                            </span>
                                                            {hasEvents && !isSelected && !isToday && (
                                                                <div className="flex gap-0.5 mt-0.5">
                                                                    {hasPermit   && <PuntoDeEstado tamano="sm" className="bg-warning" />}
                                                                    {hasDisab    && <PuntoDeEstado tamano="sm" className="bg-danger" />}
                                                                    {isInsurance && <PuntoDeEstado tamano="sm" className="bg-chart-3" />}
                                                                </div>
                                                            )}
                                                            {/* Tooltip */}
                                                            {hasEvents && tooltipLines.length > 0 && (
                                                                <div data-surface="tooltip" className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 z-tooltip min-w-[170px] max-w-[230px] pointer-events-none opacity-0 group-hover/cal:opacity-100 focus-within:opacity-100 transition-opacity duration-[var(--dur-base)] text-left">
                                                                    <p className="text-micro font-black uppercase tracking-widest text-content-tooltip-2 mb-1.5">{ds}</p>
                                                                    {tooltipLines.map((item, li) => (
                                                                        <div key={li} className={li > 0 ? 'mt-2 pt-2 border-t border-border-tooltip' : ''}>
                                                                            <div className="flex items-center justify-between gap-3">
                                                                                <span className="text-label font-black">{item.label}</span>
                                                                                {item.hoursStr && <span className="text-caption font-bold text-warning whitespace-nowrap">{item.hoursStr}</span>}
                                                                            </div>
                                                                            {item.note && <p className="text-caption text-content-tooltip-2 mt-0.5 leading-snug whitespace-normal">{item.note}</p>}
                                                                        </div>
                                                                    ))}
                                                                    <div className="absolute top-full left-1/2 -translate-x-1/2 w-0 h-0 border-4 border-transparent border-t-slate-800/95"/>
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                            {/* Leyenda */}
                                            <div className="flex flex-wrap items-center gap-3 mt-3 pt-2.5 border-t border-divider">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="w-3 h-3 rounded-sm bg-warning/10 border border-warning/30 flex-shrink-0"/>
                                                    <span className="text-micro font-black text-content-2 uppercase tracking-widest">Permiso</span>
                                                </div>
                                                <div className="flex items-center gap-1.5">
                                                    <span className="w-3 h-3 rounded-sm bg-danger/10 border border-danger/30 flex-shrink-0"/>
                                                    <span className="text-micro font-black text-content-2 uppercase tracking-widest">Incapacidad</span>
                                                </div>
                                                <div className="flex items-center gap-1.5">
                                                    <span className="w-3 h-3 rounded-sm bg-chart-3/10 border border-chart-3/30 flex-shrink-0"/>
                                                    <span className="text-micro font-black text-content-2 uppercase tracking-widest">Día 4+ Seguro</span>
                                                </div>
                                                {ausenciasSelectedDay && (
                                                    <div className="flex items-center gap-1.5 ml-auto">
                                                        <span className="w-3 h-3 rounded-sm bg-success flex-shrink-0"/>
                                                        <span className="text-micro font-black text-success uppercase tracking-widest">Seleccionado</span>
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        {/* ── Cards 2 columnas ── */}
                                        {ausenciasData.length > 0 ? (
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                                {ausenciasData.map((ev, idx) => {
                                                    const isDisability = ev.type === 'DISABILITY';
                                                    const meta         = ev.metadata || {};
                                                    const hasHours     = !!(meta.hours || meta.hoursOnly);
                                                    const daysNum      = meta.days ? Number(meta.days) : 0;
                                                    const isInsuranceDays = isDisability && daysNum > 3;

                                                    const cfg = isDisability
                                                        ? { bg: 'bg-danger/10',    border: 'border-danger/30',    text: 'text-danger-text',    variante: 'danger',       Icon: Stethoscope, label: 'Incapacidad',
                                                            hover: 'hover:bg-danger/10 hover:border-danger/40 hover:shadow-[var(--shadow-glow-danger)]' }
                                                        : hasHours
                                                        ? { bg: 'bg-chart-4/10', border: 'border-chart-4/30', text: 'text-chart-4-text', variante: 'chart-4', Icon: Clock,       label: 'Permiso por Horas',
                                                            hover: 'hover:bg-chart-4/10 hover:border-chart-4/40 hover:shadow-[var(--shadow-glow-chart-4)]' }
                                                        : { bg: 'bg-warning/10',  border: 'border-warning/30',  text: 'text-warning-text',  variante: 'warning',  Icon: FileText,    label: 'Permiso',
                                                            hover: 'hover:bg-warning/10 hover:border-warning/40 hover:shadow-[var(--shadow-glow-warning)]' };

                                                    return (
                                                        <div key={ev.id || idx} className={`group/card ${cfg.bg} border ${cfg.border} rounded-3xl p-4 flex flex-col gap-3 ${cfg.hover} hover:translate-y-[var(--lift-card)] transition-all duration-[var(--dur-slow)] shadow-sm cursor-default`}>
                                                            <div className="flex items-start justify-between gap-3">
                                                                <div className="flex items-center gap-2.5">
                                                                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${cfg.badge} border group-hover/card:scale-110 transition-transform duration-[var(--dur-slow)]`}>
                                                                        <cfg.Icon size={15} strokeWidth={2}/>
                                                                    </div>
                                                                    <div>
                                                                        <span className={`text-caption font-black uppercase tracking-widest ${cfg.text}`}>{cfg.label}</span>
                                                                        <p className="text-caption text-content-3 font-bold">
                                                                            {formatDate(ev.date)}{meta.endDate && meta.endDate !== ev.date && ` → ${formatDate(meta.endDate)}`}
                                                                        </p>
                                                                    </div>
                                                                </div>
                                                                <div className="flex flex-col items-end gap-1 flex-shrink-0">
                                                                    {daysNum > 0 && (
                                                                        <Badge variant={cfg.variante} uppercase={false}>
                                                                            {daysNum} día{daysNum !== 1 ? 's' : ''}
                                                                        </Badge>
                                                                    )}
                                                                    {hasHours && (
                                                                        <Badge variant={cfg.variante} uppercase={false}>{meta.hours || meta.hoursOnly}h ausente</Badge>
                                                                    )}
                                                                    {isInsuranceDays && (
                                                                        <Badge variant="chart-3" size="sm" uppercase={false}> {daysNum - 3}d Seguro</Badge>
                                                                    )}
                                                                </div>
                                                            </div>
                                                            {ev.note && (
                                                                <p className="text-body-sm font-medium text-content-2 rounded-lg bg-surface-card-hover px-3 py-1.5">
                                                                    {ev.note}
                                                                </p>
                                                            )}
                                                            {meta.permissionDates?.length > 0 && (
                                                                <div className="flex flex-wrap gap-1.5">
                                                                    {meta.permissionDates.map((d, i) => (
                                                                        <Badge key={i} variant={cfg.variante} size="sm" uppercase={false}>{formatDate(d)}</Badge>
                                                                    ))}
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ) : (
                                            <div className="flex flex-col items-center justify-center py-16 opacity-50">
                                                <IconoEnCaja tamano="lg" className="mb-3 border border-divider">
                                                    <Stethoscope size={24} className="text-content-3" strokeWidth={1.5}/>
                                                </IconoEnCaja>
                                                <p className="font-black uppercase tracking-widest text-label text-content-3">
                                                    {ausenciasSelectedDay ? `Sin ausencias el ${ausenciasSelectedDay}` : 'Sin Ausencias este Mes'}
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                    );
                                })()}

                                {/* PESTAÑA 4: HORARIOS */}
                                {currentTab === 'payroll' && (
                                    <div className="space-y-8 animate-in fade-in slide-in-from-right-4 duration-[var(--dur-lento)]">
                                        
                                        {puedeVerSalario && (
                                            <div>
                                                <div className="flex justify-between items-center mb-5">
                                                    <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                                                        <Wallet size={18} className="text-success"/> Información Salarial
                                                    </TituloDeSeccion>
                                                </div>
                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                    <div className="p-5 bg-gradient-to-br from-success/10 to-surface-card rounded-3xl border border-success/30 shadow-sm">
                                                        <p className="text-caption font-black uppercase tracking-widest text-success/70 mb-1">Salario Base Contractual</p>
                                                        {/* Un guión y no `$0.00`: cero es un SUELDO, y decirlo cuando el
                                                            dato falta es afirmar algo que nadie escribió. */}
                                                        <p className="text-2xl font-black text-success-text tracking-tight">
                                                            {(emp.salary || emp.base_salary) ? formatMoney(emp.salary || emp.base_salary) : '—'}
                                                        </p>
                                                    </div>
                                                    <div data-surface="card" className="p-5 flex flex-col justify-center">
                                                        <p className="text-caption font-black uppercase tracking-widest text-content-2 mb-2">Depósito de Planilla</p>
                                                        <div className="flex items-center justify-between">
                                                            <span className="text-body-lg font-bold text-content-2">{emp.bank_name || 'No configurado'}</span>
                                                            <Badge uppercase={false}>CTA: {emp.account_number || '---'}</Badge>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        <div>
                                            <div className="flex justify-between items-center mb-5 pt-4 border-t border-divider">
                                                <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                                                    <CalendarDays size={18} className="text-brand-text"/> Turnos de la Semana
                                                </TituloDeSeccion>
                                            </div>
                                            
                                            <div data-surface="card" className="overflow-hidden">
                                                <div className="grid grid-cols-1 divide-y divide-divider">
                                                    {scheduleData.map((dia, idx) => {
                                                        const isToday = dia.day === todayName; 

                                                        return (
                                                            <div key={idx} className={`relative p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 transition-colors ${dia.active ? 'hover:bg-surface-card' : 'opacity-50 grayscale bg-surface-card-hover/50'} ${isToday ? 'bg-chart-1/10 ring-1 ring-brand/30 shadow-[var(--shadow-shine)]' : ''}`}>
                                                                
                                                                {isToday && (
                                                                    <div className="absolute left-0 top-0 bottom-0 w-1.5 bg-brand shadow-[var(--shadow-glow-brand-md)]"></div>
                                                                )}

                                                                <div className="flex items-center gap-3 w-32 shrink-0 relative">
                                                                    <PuntoDeEstado className={dia.active ? 'bg-success shadow-[var(--shadow-glow-chart-9-md)]' : 'bg-content-3'} />
                                                                    <span className={`text-body-sm font-black uppercase tracking-widest ${dia.active ? 'text-content-2' : 'text-content-2'}`}>{dia.day}</span>
                                                                    {isToday && (
                                                                        <span className="ml-2 px-1.5 py-0.5 rounded text-micro font-black uppercase tracking-widest bg-brand text-white shadow-sm animate-pulse">Hoy</span>
                                                                    )}
                                                                </div>
                                                                
                                                                {dia.active ? (
                                                                    <div className="flex-1 grid grid-cols-2 md:grid-cols-3 gap-4 w-full">
                                                                        <div>
                                                                            <p className="text-micro font-black text-content-2 uppercase tracking-widest mb-1">Entrada</p>
                                                                            <p className="text-body font-bold text-content bg-surface-card px-3 py-1.5 rounded-xl shadow-sm border border-divider w-max">{dia.start}</p>
                                                                        </div>
                                                                        <div>
                                                                            <p className="text-micro font-black text-content-2 uppercase tracking-widest mb-1">Salida</p>
                                                                            <p className="text-body font-bold text-content bg-surface-card px-3 py-1.5 rounded-xl shadow-sm border border-divider w-max">{dia.end}</p>
                                                                        </div>
                                                                        <div className="col-span-2 md:col-span-1">
                                                                            <p className="text-micro font-black text-content-2 uppercase tracking-widest mb-1">Almuerzo / Receso</p>
                                                                            <p className="text-label font-bold text-chart-4-text flex items-center gap-1.5 bg-chart-4/10 px-3 py-1.5 rounded-xl border border-chart-4/30 w-max">
                                                                                <Coffee size={12} strokeWidth={3}/> {dia.break}
                                                                            </p>
                                                                        </div>
                                                                    </div>
                                                                ) : (
                                                                    <div className="flex-1">
                                                                        <Badge>Día Libre / Descanso</Badge>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* PESTAÑA 5: SOLICITUDES */}
                                {currentTab === 'requests' && (
                                    <div className="space-y-5 animate-in fade-in slide-in-from-right-4 duration-[var(--dur-lento)]">

                                        {/* Solo lectura — crear/aprobar vive en Gestión de Solicitudes */}
                                        <div className="flex items-center justify-between">
                                            <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                                                <ClipboardList size={18} className="text-brand-text"/> Solicitudes del Empleado
                                            </TituloDeSeccion>
                                            <Button icon={Plus} onClick={() => navigate('/solicitudes', { state: { prefillEmployeeId: emp.id } })}>Nueva solicitud</Button>
                                        </div>

                                        {isLoadingEmpReqs ? (
                                            <div className="space-y-3">
                                                {Array.from({ length: 4 }).map((_, i) => (
                                                    <div key={i} data-surface="card" className="flex items-start gap-4 p-4 border-divider">
                                                        <div className="w-9 h-9 skeleton rounded-2xl shrink-0" />
                                                        <div className="flex-1 space-y-2">
                                                            <div className="flex gap-2">
                                                                <div className="h-5 w-20 skeleton rounded-md" />
                                                                <div className="h-5 w-16 skeleton rounded-md" />
                                                            </div>
                                                            <div className="h-3 w-40 skeleton rounded-full" />
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : empRequests.length === 0 ? (
                                            <EmptyState compact icon={ClipboardList} title="Sin solicitudes" />
                                        ) : (
                                            <div className="space-y-3">
                                                {empRequests.map(req => {
                                                    const typeConf = REQUEST_TYPES[req.type]  || { label: req.type,   color: 'bg-surface-card-hover text-content-2', border: 'border-divider' };
                                                    const statConf = REQUEST_STATUS[req.status] || { label: req.status, color: 'bg-surface-card-hover text-content-3', border: 'border-divider', dot: 'bg-content-3' };
                                                    const TypeIcon = { VACATION: Palmtree, PERMIT: FileText, SHIFT_CHANGE: RefreshCw, OVERTIME: Coffee, ADVANCE: DollarSign, CERTIFICATE: FileCheck }[req.type] || FileText;
                                                    return (
                                                        <div key={req.id} data-surface="card" className={`flex items-start gap-4 p-4 ${typeConf.border}`}>
                                                            <div className={`w-9 h-9 rounded-2xl flex items-center justify-center flex-shrink-0 ${typeConf.color}`}>
                                                                <TypeIcon size={16} strokeWidth={2} />
                                                            </div>
                                                            <div className="flex-1 min-w-0">
                                                                <div className="flex flex-wrap items-center gap-2 mb-1">
                                                                    <Badge variant={typeConf.variante} size="sm">{typeConf.label}</Badge>
                                                                    <Badge variant={statConf.variante} size="sm" dot>{statConf.label}</Badge>
                                                                </div>
                                                                {req.note && <p className="text-body-sm text-content-2 line-clamp-2">{req.note}</p>}
                                                                {req.approver_note && <p className="text-label text-content-3 mt-1 italic">Nota: {req.approver_note}</p>}
                                                                <p className="text-caption text-content-3 mt-1">{fechaTexto(req.created_at, { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                )}

                            </div>

                        </div>
                    </div>

                </div>
            </div>
        </GlassViewLayout>

        {terminandoLactancia !== null && (
            <ConfirmModal
                isOpen={terminandoLactancia !== null}
                onClose={() => !guardandoLactancia && setTerminandoLactancia(null)}
                onConfirm={confirmarFinDeLactancia}
                title="Terminar la lactancia"
                message={(
                    <div className="flex flex-col gap-3 text-left">
                        <p>¿Cuál es el último día con lactancia?</p>
                        <div className="h-[40px]">
                            <LiquidDatePicker value={terminandoLactancia || ''} onChange={(v) => setTerminandoLactancia(v || '')} icon={CalendarDays} />
                        </div>
                    </div>
                )}
                confirmText="Terminar"
                isDestructive={false}
                isProcessing={guardandoLactancia}
                confirmDisabled={!terminandoLactancia || !lactancia || terminandoLactancia < lactancia.desde}
            />
        )}

        {showResetConfirm && (
            <ConfirmModal
                isOpen={showResetConfirm}
                onClose={() => !isResetting && setShowResetConfirm(false)}
                onConfirm={executeResetPassword}
                title="Restablecer contraseña"
                message={`¿Restablecer contraseña de ${emp.name}? Deberá cambiarla en su próximo acceso.`}
                confirmText="Restablecer"
                isDestructive={false}
                isProcessing={isResetting}
            />
        )}

        {/* ModalShell aporta scrim, Escape, role="dialog"/aria-modal y bloqueo
            de scroll. Escrito a mano no tenía ninguna de las cuatro cosas
            (auditoría 2026-07-29). El cuerpo queda igual: `AlertModal` solo
            acepta title+message y acá hay una contraseña con botón de copiar. */}
        {/* La guarda `resetResult &&` es obligatoria, no defensiva: los hijos de un
            elemento JSX se evalúan al CREARLO, no cuando el padre decide pintarlos,
            así que `resetResult.password` de más abajo corre en cada render — con
            `resetResult` en `null` eso es un TypeError y la vista al ErrorBoundary.
            `open={!!x}` LEE como si condicionara los hijos y no lo hace. Mismo
            defecto que tenía RequestsView; los dos vienen del pase a `ModalShell`
            de v2.183.0, donde los modales a mano sí traían la guarda. */}
        {resetResult && (
        <ModalShell open={!!resetResult} onClose={() => setResetResult(null)} maxWidthClass="max-w-sm" zClass="z-confirm" ariaLabel="Contraseña temporal generada" surface={null}>
                <CuerpoDialogo
                    titulo="Contraseña temporal"
                    icono={KeyRound}
                    tono="success"
                    pie={<Button variant="secondary" onClick={() => setResetResult(null)}>Listo</Button>}
                >
                        <p className="text-body-sm text-content-3 font-medium mb-4 leading-relaxed">
                            Compártela con <span className="font-bold text-content-2">{emp.name}</span>. Deberá cambiarla en su próximo acceso.
                            <br /><span className="text-warning font-bold">No se volverá a mostrar.</span>
                        </p>
                        <div className="w-full flex items-center gap-2 bg-surface-card-hover border border-divider rounded-2xl pl-4 pr-2 py-2.5 mb-4">
                            <span className="flex-1 text-title font-black tracking-[0.2em] text-content text-center select-all">{resetResult.password}</span>
                            <Button
                                iconOnly
                                icon={copiedPwd ? Check : Copy}
                                tone={copiedPwd ? 'success' : 'brand'}
                                className="shrink-0"
                                aria-label={copiedPwd ? 'Contraseña copiada' : 'Copiar la contraseña'}
                                onClick={async () => {
                                    try { await navigator.clipboard.writeText(resetResult.password); } catch { /* noop */ }
                                    setCopiedPwd(true);
                                    setTimeout(() => setCopiedPwd(false), 2000);
                                }}
                            />
                        </div>
                </CuerpoDialogo>
        </ModalShell>
        )}

        <ModalShell open={cancelModalRender} onClose={!isCancelling ? () => { setShowCancelModal(false); setCancelReason(''); setCancelingEventId(null); } : () => {}} maxWidthClass="max-w-sm" zClass="z-confirm" closeOnEsc={!isCancelling} ariaLabel="Cancelar el evento del historial" surface={null}>
                <CuerpoDialogo
                    titulo={isCancelling ? 'Procesando…' : 'Cancelar acción de personal'}
                    subtitulo={isCancelling
                        ? 'No cierres esta ventana.'
                        : 'Quedará registrada como cancelada. No se puede deshacer.'}
                    icono={AlertTriangle}
                    tono="danger"
                    pie={<>
                        <Button variant="destructive" disabled={!cancelReason.trim() || isCancelling}
                            loading={isCancelling}
                            onClick={async () => {
                                setIsCancelling(true);
                                const { cancelEmployeeEvent } = useStaffStore.getState();
                                // El store relanza: un fallo se dice, no se cierra el diálogo en silencio.
                                try {
                                    await cancelEmployeeEvent(cancelingEventId, cancelReason.trim());
                                    useToastStore.getState().showToast('Acción cancelada', 'El evento quedó cancelado.', 'success');
                                } catch (err) {
                                    useToastStore.getState().showToast('No se canceló', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
                                }
                                setIsCancelling(false);
                                setShowCancelModal(false);
                                setCancelReason('');
                                setCancelingEventId(null);
                            }}>Confirmar cancelación</Button>
                        {!isCancelling && (
                            <Button variant="secondary"
                                onClick={() => { setShowCancelModal(false); setCancelReason(''); setCancelingEventId(null); }}>
                                Volver
                            </Button>
                        )}
                    </>}
                >
                        {!isCancelling && (
                            <>
                                <label className={rotuloCampo('text-content-3')}>Motivo de cancelación *</label>
                                <PortalTextarea
                                    value={cancelReason}
                                    onChange={e => setCancelReason(e.target.value)}
                                    placeholder="Explica el motivo de la cancelación..."
                                    rows={3}
                                />
                            </>
                        )}
                </CuerpoDialogo>
        </ModalShell>
        </>
    );
};

export default EmployeeDetailView;