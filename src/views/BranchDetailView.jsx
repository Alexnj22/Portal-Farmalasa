import React, { useMemo, useState, useLayoutEffect, useRef, useEffect } from 'react';
import Button from '../components/common/Button';
import { useNavigate } from 'react-router-dom'; // 🚨 1. IMPORTAMOS EL ROUTER
import {
    MapPin, Users, Monitor, Clock, Phone, CalendarClock, Building2, ShieldCheck, Briefcase, Pencil,
    Scale, Zap, ChevronRight, X, SlidersHorizontal, CircleUserRound, FolderOpen, ArrowLeft, Sparkles
} from 'lucide-react';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { formatTime12h } from '@nucleo/utils/helpers';
import { WEEK_DAYS } from '../components/common/catalogos/constantes';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import PestanaDiferida from '../components/common/PestanaDiferida';
import TabResumen from './branch-tabs/TabResumen';
import HorarioDeLosProximosDias from './branch-tabs/HorarioDeLosProximosDias';

import GlassViewLayout from '../components/GlassViewLayout';
import { useAuth } from '@nucleo/context/AuthContext';
import { useHorarioDeHoy } from '@nucleo/hooks/useHorarioDeHoy';
import { horarioDeHoy } from '@nucleo/utils/sucursales';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import { traerDeFondo } from '../plataforma/piezaDiferida';
import { soloPersonalEnPlanilla } from '@nucleo/utils/tipoDeFicha';
import { fechaTexto, relojSV } from '@nucleo/utils/fecha';
import { jefaturaDeSucursal } from '@nucleo/utils/edicionDeSucursal';
import { sucursalLlevaKiosco } from '@nucleo/utils/kioscos';
import { alertaDelExpediente, personalNormativoDeSucursal } from '@nucleo/utils/expedienteDeSucursal';
import { esInmuebleAlquilado } from '@nucleo/utils/gastosDeSucursal';

import IconoEnCaja from '../components/common/IconoEnCaja';
import PuntoDeEstado from '../components/common/PuntoDeEstado';

// Se entra por Resumen. Las otras pestañas se bajan solas un momento después, para
// que abrirlas no dependa de tener señal justo entonces.
const traerTabHistory = () => import('./branch-tabs/TabHistory');
const traerTabExpediente = () => import('./branch-tabs/TabExpediente');
const traerTabExpenses = () => import('./branch-tabs/TabExpenses');
const traerTabStaff = () => import('./branch-tabs/TabStaff');
const PESTANAS = [traerTabHistory, traerTabExpediente, traerTabExpenses, traerTabStaff];

// ============================================================================
// 🚀 COMPONENTE PRINCIPAL
// ============================================================================
const BranchDetailView = ({ branch, setActiveEmployee, openModal }) => {
    const navigate = useNavigate(); // 🚨 2. INICIALIZAMOS NAVEGACIÓN
    const { hasPermission } = useAuth();
    const canEdit = hasPermission('branches', 'can_edit');
    const employees = useStaff(s => s.employees);
    const branches = useStaff(s => s.branches);
    const getBranchHistory = useStaff(s => s.getBranchHistory);

    useEffect(() => {
        const t = setTimeout(() => PESTANAS.forEach(traerDeFondo), 1500);
        return () => clearTimeout(t);
    }, []);

    const [history, setHistory] = useState([]);
    const [isLoadingHistory, setIsLoadingHistory] = useState(false);
    const [historyError, setHistoryError] = useState(null);
    
    const [refreshKey, setRefreshKey] = useState(0);
    const [isEditMode, setIsEditMode] = useState(false);

    const [showProfile, setShowProfile] = useState(false);
    const hoverTimeoutRef = useRef(null);


    const liveBranch = useMemo(() => {
        return branches.find(b => String(b.id) === String(branch?.id)) || branch;
    }, [branches, branch]);

    const conHorarioDeHoy = useHorarioDeHoy(branches);

    const branchType = liveBranch?.type || 'FARMACIA';
    const isFarmacia = branchType === 'FARMACIA';
    const isBodega   = branchType === 'BODEGA';
    const hasKiosk   = sucursalLlevaKiosco(branchType);
    const hasLegal   = isFarmacia;
    const hasServices = isFarmacia;
    const hasPhone   = isFarmacia || isBodega;

    useEffect(() => {
        const handleForceRefresh = () => {
            setTimeout(() => setRefreshKey(prev => prev + 1), 500);
        };
        window.addEventListener('force-history-refresh', handleForceRefresh);
        return () => window.removeEventListener('force-history-refresh', handleForceRefresh);
    }, []);

    useEffect(() => {
        let isMounted = true;
        const fetchHistory = async () => {
            if (!liveBranch?.id) return;
            if (history.length === 0) setIsLoadingHistory(true);
            // Un error de lectura NO es un historial vacío: se muestra como
            // error y no como «Sin registros» (auditoría 2026-10, H3).
            try {
                const data = await getBranchHistory(liveBranch.id);
                if (isMounted) { setHistory(data || []); setHistoryError(null); }
            } catch (err) {
                if (isMounted) setHistoryError(mensajeAmigable(err, 'No se pudo cargar el historial de la sucursal.'));
            } finally {
                if (isMounted) setIsLoadingHistory(false);
            }
        };
        fetchHistory();
        return () => { isMounted = false; };
        // history.length queda fuera a propósito: solo se lee para decidir si mostrar
        // el spinner (skip si ya hay datos de un refresh anterior) — incluirlo
        // dispararía un refetch en bucle cada vez que este mismo efecto actualiza history.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [liveBranch?.id, refreshKey, getBranchHistory]);

    // `soloPersonalEnPlanilla`: esto se pinta como «N Activos» de la sala, o sea
    // un conteo de cabezas. «QA Testing» está asignada a Salud 1 y el «Contador
    // Externo» a Administración, así que las dos inflaban el número de su sala.
    // Ver `utils/tipoDeFicha.js`.
    const currentStaff = useMemo(() => {
        return soloPersonalEnPlanilla(employees).filter(e =>
            (String(e.branchId) === String(liveBranch?.id) || String(e.branch_id) === String(liveBranch?.id)) &&
            (e.status || '').toUpperCase() !== 'INACTIVO'
        );
    }, [employees, liveBranch?.id]);

    // 🚨 3. RE-ENRUTAMOS AL PERFIL DEL EMPLEADO MEDIANTE URL
    const goToProfile = (emp) => {
        if (emp) {
            if (setActiveEmployee) setActiveEmployee(emp);
            navigate(`/personal/empleado/${emp.id}`);
        }
    };

    // Los puntos de las pestañas salen de las MISMAS funciones que pintan cada
    // pestaña: la jefatura y el personal normativo de `TabStaff`, los
    // documentos y su estado de `TabExpediente`. Antes cada punto tenía su
    // regla propia —«JEFE» en mayúsculas, el id del regente escrito aunque la
    // persona estuviera de baja, `new Date('AAAA-MM-DD')` que vence seis horas
    // antes en la sala— y podía decir «todo bien» sobre una tarjeta que decía
    // «Falta Regente».
    const getTabAlert = (tabId) => {
        const legalData = liveBranch?.settings?.legal || {};

        if (tabId === 'staff' && isFarmacia) {
            const { jefe, subjefe } = jefaturaDeSucursal(currentStaff, branchType);
            const { regente, referente, enfermeria } = personalNormativoDeSucursal(legalData, employees);
            const hasInjections = legalData.injections === true;
            if (!jefe || !regente || !referente || (hasInjections && enfermeria.length === 0)) return 'critical';
            if (!subjefe) return 'warning';
            return null;
        }

        if (tabId === 'dossier' && isFarmacia) {
            return alertaDelExpediente(liveBranch);
        }

        if (tabId === 'expenses' && (isFarmacia || isBodega)) {
            const rentData = liveBranch?.settings?.rent || {};
            const svcData = liveBranch?.settings?.services || {};
            if (esInmuebleAlquilado(liveBranch) && !rentData.contract?.documentUrl) return 'warning';
            if (isFarmacia && (!svcData.light?.provider || !svcData.water?.provider)) return 'warning';
            return null;
        }

        return null;
    };

    const groupedSchedule = useMemo(() => {
        let raw = liveBranch?.weekly_hours || liveBranch?.weeklyHours || {};
        if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = {}; } }

        const grouped = [];
        let currentGroup = null;

        WEEK_DAYS.forEach((day, index) => {
            const data = raw[String(day.id)] || {};
            const isOpen = data.isOpen !== false && !!data.start && !!data.end;
            const timeStr = isOpen ? `${formatTime12h(data.start)} - ${formatTime12h(data.end)}` : 'Cerrado';

            if (!currentGroup) {
                currentGroup = { days: [day.name], timeStr, isOpen, startIndex: index, endIndex: index };
            } else if (currentGroup.timeStr === timeStr) {
                currentGroup.days.push(day.name);
                currentGroup.endIndex = index;
            } else {
                grouped.push(currentGroup);
                currentGroup = { days: [day.name], timeStr, isOpen, startIndex: index, endIndex: index };
            }
        });
        if (currentGroup) grouped.push(currentGroup);

        return grouped.map(g => {
            let label = '';
            if (g.days.length === 1) label = g.days[0];
            else if (g.days.length === 2) label = `${g.days[0]} y ${g.days[1]}`;
            else label = `${g.days[0]} a ${g.days[g.days.length - 1]}`;

            const jsDay = new Date().getDay();
            // WEEK_DAYS: Mon=0, Tue=1, ..., Sat=5, Sun=6 (JS: Sun=0, Mon=1, ..., Sat=6)
            const todayIdx = jsDay === 0 ? 6 : jsDay - 1;
            const isToday = todayIdx >= g.startIndex && todayIdx <= g.endIndex;

            return { label, timeStr: g.timeStr, isOpen: g.isOpen, isToday };
        });
    }, [liveBranch]);

    const todaySchedule = useMemo(() => {
        // Hoy tiene un horario distinto al de la semana (día especial, turnos o feriado).
        const deHoy = conHorarioDeHoy(liveBranch);
        const texto = deHoy === liveBranch ? null : horarioDeHoy(deHoy, relojSV().getUTCDay());
        const semanal = texto && horarioDeHoy(liveBranch, relojSV().getUTCDay());
        if (texto && texto !== semanal) return { label: 'Hoy', timeStr: texto === 'CERRADO' ? 'Cerrado' : texto, isOpen: texto !== 'CERRADO', isToday: true };
        const todayGroup = groupedSchedule.find(g => g.isToday);
        return todayGroup ? todayGroup : { label: 'Hoy', timeStr: 'No definido', isOpen: false, isToday: true };
    }, [groupedSchedule, conHorarioDeHoy, liveBranch]);

    const TABS = [
        // El resumen diario (PENDIENTES 32) es de las salas de venta: es donde
        // hay ventas, cortes y estantes que mirar.
        { id: 'resumen',  label: 'Resumen',     icon: Sparkles,   show: isFarmacia },
        { id: 'history',  label: 'Historial',   icon: Clock,      show: true },
        { id: 'staff',    label: 'Personal',     icon: Users,      show: true },
        { id: 'dossier',  label: 'Datos',        icon: FolderOpen, show: hasLegal && !liveBranch?.expedienteOculto },
        { id: 'expenses', label: 'Gastos',        icon: Briefcase,  show: (isFarmacia || isBodega) && !liveBranch?.expedienteOculto },
    ].filter(t => t.show);

    // La pestaña va DESPUÉS de `TABS` y no arriba con el resto del estado:
    // `usePestanaEnUrl` valida el `?tab=` contra las que esta sucursal
    // realmente muestra —Expediente y Gastos dependen del tipo de sala—, así
    // que necesita la lista ya armada.
    const [activeTab, setActiveTab] = usePestanaEnUrl(TABS, isFarmacia ? 'resumen' : 'history');

    const tabsRef = useRef(null);
    const tabBtnRefs = useRef(new Map());
    const [pill, setPill] = useState({ left: 8, width: 0, show: false });

    useLayoutEffect(() => {
        if (isEditMode || showProfile) {
            setPill(p => ({ ...p, show: false })); // mide posición real del tab activo (getBoundingClientRect) antes de pintar
            return;
        }
        const wrap = tabsRef.current;
        const btn = tabBtnRefs.current.get(activeTab);
        if (!wrap || !btn) return setPill((p) => ({ ...p, show: false }));
        const w = wrap.getBoundingClientRect();
        const b = btn.getBoundingClientRect();
        setPill({ left: b.left - w.left, width: b.width, show: true });
    }, [activeTab, isEditMode, showProfile]);

    const handleMouseEnter = () => {
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        setShowProfile(true);
    };

    const handleMouseLeave = () => {
        hoverTimeoutRef.current = setTimeout(() => {
            setShowProfile(false);
        }, 300);
    };

    const renderHeaderActions = () => {
        return (
            <div data-surface="card" className={`flex items-center overflow-x-auto hide-scrollbar h-[4rem] md:h-[4.5rem] p-2 md:p-3 transition-colors ${showProfile ? 'bg-surface-card' : 'bg-surface-card'}`}>

                {showProfile ? (
                    <div className="flex items-center gap-3 md:gap-4 px-2 md:px-4 h-full animate-in fade-in zoom-in-95 duration-[var(--dur-slow)] w-max" onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave}>
                        <div className="flex items-center gap-2.5">
                            <IconoEnCaja tamano="sm" forma="circulo" tono="chart-1"><MapPin size={14} strokeWidth={2.5} /></IconoEnCaja>
                            <div className="flex flex-col">
                                <span className="text-micro font-black text-content-2 uppercase tracking-widest">Ubicación</span>
                                <span className="text-label font-bold text-content-2 truncate max-w-[150px]">{liveBranch.address || "No registrada"}</span>
                            </div>
                        </div>
                        <div className="w-px h-6 bg-divider shrink-0"></div>
                        {hasPhone && (
                            <>
                                <div className="flex items-center gap-2.5">
                                    <IconoEnCaja tamano="sm" forma="circulo" tono="success"><Phone size={14} strokeWidth={2.5} /></IconoEnCaja>
                                    <div className="flex flex-col">
                                        <span className="text-micro font-black text-content-2 uppercase tracking-widest">Contacto</span>
                                        <span className="text-label font-bold text-content-2 truncate max-w-[100px]">{liveBranch.phone || liveBranch.cell || "N/A"}</span>
                                    </div>
                                </div>
                                <div className="w-px h-6 bg-divider shrink-0"></div>
                            </>
                        )}
                        <div className="flex items-center gap-2.5">
                            <IconoEnCaja tamano="sm" forma="circulo" tono="warning"><CalendarClock size={14} strokeWidth={2.5} /></IconoEnCaja>
                            <div className="flex flex-col">
                                <span className="text-micro font-black text-content-2 uppercase tracking-widest">Horario ({todaySchedule.label})</span>
                                <span className="text-label font-bold text-content-2 truncate max-w-[120px]">{todaySchedule.timeStr}</span>
                            </div>
                        </div>
                        <div className="w-px h-6 bg-divider shrink-0"></div>
                        <div className="flex items-center gap-2.5">
                            <IconoEnCaja tamano="sm" forma="circulo" tono="chart-3"><CircleUserRound size={14} strokeWidth={2.5} /></IconoEnCaja>
                            <div className="flex flex-col">
                                <span className="text-micro font-black text-content-2 uppercase tracking-widest">Personal</span>
                                <span className="text-label font-bold text-content-2 truncate max-w-[150px]">{currentStaff.length} Activos</span>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="flex items-center h-full shrink-0 origin-right animate-in fade-in zoom-in-95 duration-[var(--dur-slow)]">

                        <div inert={isEditMode ? true : undefined} className={`overflow-hidden transition-all duration-[var(--dur-lento)] ease-[var(--ease-spring)] ${isEditMode ? 'max-w-0 opacity-0 pointer-events-none' : 'max-w-[800px] opacity-100'}`}>
                            <div ref={tabsRef} className="flex items-center gap-1 md:gap-2 pr-1 md:pr-2 w-max relative">
                                <div
                                    className="absolute top-0 bottom-0 bg-white rounded-full shadow-[var(--shadow-elevation-sm)] transition-all duration-[var(--dur-lento)] ease-[var(--ease-spring)]"
                                    style={{ left: `${pill.left}px`, width: `${pill.width}px`, opacity: pill.show ? 1 : 0 }}
                                ></div>

                                {TABS.map(tab => {
                                    const Icon = tab.icon;
                                    const isActive = activeTab === tab.id;
                                    const alertStatus = getTabAlert(tab.id);

                                    return (
                                        <Button
                                            variant="secondary"
                                            icon={Icon}
                                            key={tab.id}
                                            ref={(el) => tabBtnRefs.current.set(tab.id, el)}
                                            onClick={() => setActiveTab(tab.id)}
                                            aria-current={isActive ? 'page' : undefined}
                                        >
                                            <span className="hidden xl:inline">{tab.label}</span>
                                            {/* El punto va DESPUÉS del rótulo, en la línea: absoluto
                                                en la esquina caía encima de la última letra
                                                («Perso●al», «Gast●s»). Sin `animate-pulse`: cuatro
                                                pestañas latiendo a la vez no dicen más que una quieta. */}
                                            {alertStatus && (
                                                <PuntoDeEstado aria-label={alertStatus === 'critical' ? 'requiere atención' : 'con avisos'}
                                                    className={alertStatus === 'critical' ? 'bg-danger' : 'bg-warning'} />
                                            )}
                                        </Button>
                                    );
                                })}
                            </div>
                        </div>

                        {canEdit && (
                        <div inert={!isEditMode ? true : undefined} className={`overflow-hidden transition-all duration-[var(--dur-lento)] ease-[var(--ease-spring)] ${!isEditMode ? 'max-w-0 opacity-0 pointer-events-none' : 'max-w-[800px] opacity-100'}`}>
                            <div className="flex items-center gap-1 md:gap-1.5 ml-1 pr-1 w-max">
                                <Button variant="secondary" size="sm" icon={Pencil} onClick={() => openModal && openModal('editBranch', liveBranch)}>General</Button>
                                <Button variant="secondary" size="sm" icon={CalendarClock} onClick={() => openModal && openModal('editBranchHorarios', liveBranch)}>Horarios</Button>
                                <Button variant="secondary" size="sm" icon={Building2} onClick={() => openModal && openModal('editBranchInmueble', liveBranch)}>Local</Button>
                                {hasServices && <Button variant="secondary" size="sm" icon={Zap} onClick={() => openModal && openModal('editBranchServicios', liveBranch)}>Serv.</Button>}
                                {hasLegal && <Button variant="secondary" size="sm" icon={Scale} onClick={() => openModal && openModal('editBranchLegal', liveBranch)}>Legal</Button>}
                                {hasKiosk && <Button variant="secondary" size="sm" icon={Monitor} onClick={() => openModal && openModal('manageKiosks', liveBranch)}>Marcadores</Button>}
                            </div>
                        </div>
                        )}

                        <div className="w-px h-6 md:h-8 bg-content-3/30 mx-1.5 shrink-0"></div>

                        {canEdit && <Button
                            iconOnly
                            aria-pressed={isEditMode}
                            variant="secondary"
                            tone={isEditMode ? 'danger' : null}
                            soft
                            icon={isEditMode ? X : SlidersHorizontal}
                            className="shrink-0"
                            title={isEditMode ? 'Cerrar edición' : 'Configurar sucursal'}
                            onClick={() => setIsEditMode(!isEditMode)}
                        />}
                    </div>
                )}
            </div>
        );
    };

    return (
        <>
            <GlassViewLayout
                icon={null}
                title={
                    <div className="flex items-center gap-3 md:gap-4">
                        {/* 🚨 4. EL BOTÓN "VOLVER" AHORA USA EL ROUTER DIRECTO */}
                        <Button
                            icon={ArrowLeft}
                            iconOnly
                            size="lg"
                            variant="secondary"
                            onClick={() => navigate('/sucursales')}
                            title="Volver a sucursales"
                        />

                        <div className="w-10 h-10 md:w-12 md:h-12 rounded-2xl md:rounded-2xl bg-brand text-white flex items-center justify-center shadow-[var(--shadow-glow-brand)] shrink-0">
                            <Building2 size={20} className="md:w-6 md:h-6" strokeWidth={1.5} />
                        </div>

                        <div
                            className="flex flex-col items-start gap-1 cursor-pointer group/title relative transition-all"
                            onMouseEnter={handleMouseEnter}
                            onMouseLeave={handleMouseLeave}
                        >
                            <div className="flex items-center gap-3">
                                <span className="text-title md:text-title-lg font-black text-content leading-none tracking-tight">{liveBranch?.name || "Detalle de Sucursal"}</span>
                                <PuntoDeEstado className={todaySchedule.isOpen ? 'bg-success shadow-[var(--shadow-glow-success-md)] animate-pulse' : 'bg-content-3'} role="img" title={todaySchedule.isOpen ? 'Operativa' : 'Cerrada'} />

                                <div className={`flex items-center justify-center w-5 h-5 md:w-6 md:h-6 rounded-full border shadow-sm transition-all duration-[var(--dur-slow)] ml-0.5 md:ml-1 ${showProfile ? 'bg-brand border-brand text-white translate-x-1' : 'bg-brand/10 border-brand/20 text-brand-text group-hover/title:translate-x-0.5'}`}>
                                    <ChevronRight size={12} strokeWidth={3} className="transition-transform duration-[var(--dur-slow)]" />
                                </div>
                            </div>
                            <span className="text-micro md:text-caption font-black text-content-2 uppercase tracking-widest">
                                {(liveBranch?.openingDate || liveBranch?.opening_date)
                                    ? `Inaugurada en ${fechaTexto(liveBranch.openingDate || liveBranch.opening_date, { month: 'long', year: 'numeric' })}`
                                    : 'Fecha de inauguración pendiente'}
                            </span>
                        </div>
                    </div>
                }
                filtersContent={renderHeaderActions()}
                transparentBody={true}
            >
                <div className="w-full flex-1 flex flex-col relative z-base pb-12">

                    <div data-surface="card" className="p-6 md:p-8 min-h-[700px] relative overflow-hidden flex flex-col w-full mt-2">
                        <div key={activeTab} className="animate-view-enter flex-1 flex flex-col">
                        {activeTab === 'resumen' && (
                            <>
                                <HorarioDeLosProximosDias dias={conHorarioDeHoy(liveBranch).proximosDias} />
                                <TabResumen liveBranch={liveBranch} />
                            </>
                        )}

                        {activeTab === 'history' && (
                            <PestanaDiferida key="TabHistory" traer={traerTabHistory} liveBranch={liveBranch} history={history} isLoadingHistory={isLoadingHistory} historyError={historyError} employees={employees} openModal={openModal} />
                        )}

                        {activeTab === 'staff' && (
                            <PestanaDiferida key="TabStaff" traer={traerTabStaff} liveBranch={liveBranch} currentStaff={currentStaff} employees={employees} goToProfile={goToProfile} openModal={openModal} />
                        )}

                        {/* `canEdit` baja al expediente, que hasta el 2026-09-03 no lo
                            recibía: sus botones de subir y reemplazar estaban siempre
                            encendidos aunque la cabecera de acá arriba ya los escondía
                            sin `branches.can_edit`. Ver el comentario de `TabExpediente`. */}
                        {activeTab === 'dossier' && (
                            <PestanaDiferida key="TabExpediente" traer={traerTabExpediente} liveBranch={liveBranch} openModal={openModal} puedeEditar={canEdit} />
                        )}
                        {activeTab === 'expenses' && (
                            <PestanaDiferida key="TabExpenses" traer={traerTabExpenses} liveBranch={liveBranch} openModal={openModal} branchType={branchType} />
                        )}
                        </div>
                    </div>
                </div>
            </GlassViewLayout>
        </>
    );
};

export default BranchDetailView;