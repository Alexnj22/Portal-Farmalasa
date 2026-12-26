import React, { useState, useMemo, useEffect, useCallback, memo, useRef } from 'react';
import Badge from '../components/common/Badge';
import SegmentedControl from '../components/common/SegmentedControl';
import { EmptyState } from '../components/common/StateViews';
import Button from '../components/common/Button';
import { AnimatePresence, m as motion } from 'framer-motion';
import { tokenMatch, normSearch } from '@nucleo/utils/searchUtils';
import {
    CalendarDays, ChevronLeft, ArrowRight, Building2, BookOpen,
    X, Save, Loader2,
    Star, Trash2, Plus, Pencil, Globe, MapPin, RefreshCw, ChevronRight, CheckCircle2,
    AlertTriangle
} from 'lucide-react';

import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import GlassViewLayout from '../components/GlassViewLayout';
import TabShifts from './schedule-tabs/TabShifts';
import LiquidSelect from '../components/common/LiquidSelect';
import LiquidDatePicker from '../components/common/LiquidDatePicker';
import ViewTabBar from '../components/common/ViewTabBar';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import FilterBar from '../components/common/FilterBar';
import PeriodStepper from '../components/common/PeriodStepper';

import { formatDateLocal, DAY_NAMES } from '@nucleo/utils/scheduleHelpers';
import { getLocalMonday, formatWeekRange } from '@nucleo/utils/semana';

import InlineDayEditor from './schedule-tabs/components/InlineDayEditor';
import ScheduleChart from './schedule-tabs/components/ScheduleChart';
import ScheduleCalendar from './schedule-tabs/components/ScheduleCalendar';
import ConfirmModal from '../components/common/ConfirmModal';
import QuitarFeriado from './schedule-tabs/components/QuitarFeriado';
import { puedeQuitarFeriados } from '@nucleo/data/system';
import {
    fetchScheduleCoverageAtBranch, fetchScheduleCoverageFromBranch,
    fetchBranchHourlySales, deleteScheduleCoverage, upsertScheduleCoverage,
} from '@nucleo/data/schedules';
import { fetchRostersForWeekByEmployees } from '@nucleo/data/requests';
import { estadisticasDeVentaPorHora } from '@nucleo/utils/ventasPorHora';
import { reparosDeLaSemana } from '@nucleo/utils/reparosDeLaSemana';
import PortalInput from '../components/common/PortalInput';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { personasDelHorario } from '@nucleo/utils/horarioDeLaSala';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { asuetosDelAnio, asuetoCompleto, cambiaElPago, esAsuetoLocal, sucursalesDelAsueto } from '@nucleo/utils/asuetos';

const MONTHS_ES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

const ALL_SCHED_TABS = [
    { key: 'calendar', label: 'Horarios', icon: CalendarDays },
    { key: 'shifts',   label: 'Catálogo', icon: BookOpen     },
    { key: 'holidays', label: 'Feriados', icon: Star         },
];

// `formatWeekRange` vive en `scheduleHelpers` desde que Solicitudes y Traslados
// estrenaron su propio filtro de semana: una sola definición para las tres.

// ── HOLIDAYS PANEL ─────────────────────────────────────────────────────────────
const HolidaysPanel = ({
    holidays, holidayYear, setHolidayYear, currentYear,
    showForm,
    hName, setHName, hDate, setHDate, hType, setHType,
    hMuni, setHMuni, hRecurring, setHRecurring, hSucursales, setHSucursales, branches,
    hSaving, canEdit, editando, onAbrir, onCerrar, onSave,
    searchTerm = '',
}) => {
    // Quitar uno es sólo de Talento Humano: sin respuesta, no hay botón.
    const [puedeQuitar, setPuedeQuitar] = useState(false);
    const [porQuitar, setPorQuitar] = useState(null);
    const showToast = useToastStore(s => s.showToast);
    // Cambiar algo más que el nombre pasa por el mismo aviso que quitarlo.
    const guardar = () => {
        const datos = { holiday_date: hDate, name: hName, type: hType, municipality: hMuni, branch_ids: hSucursales, is_recurring: hRecurring };
        const antes = editando && (holidays || []).find(h => h.id === editando);
        if (!antes || !cambiaElPago(antes, datos)) onSave();
        else if (puedeQuitar) setPorQuitar({ ...antes, cambio: datos });
        else showToast('No se cambió', 'Sólo Talento Humano puede cambiar algo más que el nombre.', 'error');
    };
    useEffect(() => {
        let vigente = true;
        puedeQuitarFeriados().then((si) => vigente && setPuedeQuitar(si)).catch(() => {});
        return () => { vigente = false; };
    }, []);
    // Al tocar «Cambiar» en un mes de abajo, el formulario se abre arriba.
    const formulario = useRef(null);
    useEffect(() => { if (editando) formulario.current?.scrollIntoView({ block: 'nearest' }); }, [editando]);
    const yearHolidays = asuetosDelAnio(holidays, holidayYear)
        .filter(h => !searchTerm || tokenMatch(searchTerm, `${h.name} ${sucursalesDelAsueto(h, branches)}`));
    const completo = asuetoCompleto({ holiday_date: hDate, name: hName, type: hType, municipality: hMuni, branch_ids: hSucursales });
    const byMonth = MONTHS_ES.map((month, idx) => ({
        month, idx,
        items: yearHolidays.filter(h => Number(h.fecha.slice(5, 7)) === idx + 1),
    })).filter(m => m.items.length > 0);

    return (
        <div className="p-4 md:p-6 space-y-6 animate-view-enter">
            {porQuitar && <QuitarFeriado key={porQuitar.id} feriado={porQuitar} cambio={porQuitar.cambio} onClose={() => setPorQuitar(null)} onListo={porQuitar.cambio ? onCerrar : undefined} />}
            {/* Year toggle + Add button */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <SegmentedControl
                    size="sm"
                    tone="warning"
                    label="Año"
                    value={holidayYear}
                    onChange={setHolidayYear}
                    options={[currentYear - 1, currentYear, currentYear + 1].map(y => ({ value: y, label: String(y) }))}
                />
                {canEdit && (
                    <Button
                        size="sm"
                        aria-expanded={showForm}
                        variant={showForm ? 'secondary' : undefined}
                        tone={showForm ? null : 'warning'}
                        icon={showForm ? X : Plus}
                        onClick={() => (showForm ? onCerrar() : onAbrir(null))}
                    >
                        {showForm ? 'Cancelar' : 'Agregar feriado'}
                    </Button>
                )}
            </div>

            {/* Add form */}
            {showForm && canEdit && (
                <div ref={formulario} data-surface="card" className="p-5 space-y-4 animate-in slide-in-from-top-2 duration-[var(--dur-base)]">
                    <p className="text-caption font-black text-warning uppercase tracking-widest">{editando ? 'Cambiar feriado' : 'Nuevo feriado'}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label className={rotuloCampo('text-content-2', { denso: true })}>Nombre</label>
                            <PortalInput
                                        aria-label="Nombre del feriado"
                                        value={hName} onChange={e => setHName(e.target.value)}
                                        placeholder="Ej: Día del Trabajo"
                                    />
                        </div>
                        <div>
                            <label className={rotuloCampo('text-content-2', { denso: true })}>Fecha</label>
                            <LiquidDatePicker value={hDate} onChange={setHDate} />
                        </div>
                    </div>
                    <div className="flex items-center gap-3 flex-wrap">
                        <SegmentedControl
                            size="sm"
                            tone="warning"
                            label="Tipo de feriado"
                            value={hType}
                            onChange={setHType}
                            options={[
                                { value: 'NATIONAL',  label: 'Nacional',  icon: Globe },
                                { value: 'LOCAL',     label: 'Municipal', icon: MapPin },
                            ]}
                        />
                        {hType === 'LOCAL' && (
                            <PortalInput
                                        aria-label="Municipio del feriado" className="flex-1 min-w-[140px]"
                                        value={hMuni} onChange={e => setHMuni(e.target.value)}
                                        placeholder="Municipio"
                                    />
                        )}
                        <Button
                            size="sm"
                            aria-pressed={hRecurring}
                            variant={hRecurring ? undefined : 'secondary'}
                            tone={hRecurring ? 'success' : null}
                            soft
                            icon={RefreshCw}
                            onClick={() => setHRecurring(v => !v)}
                        >
                            Recurrente
                        </Button>
                    </div>
                    {hType === 'LOCAL' && (
                        <div>
                            <p className={rotuloCampo('text-content-2', { denso: true })}>Sucursales donde es asueto</p>
                            <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Sucursales donde es asueto">
                                {(branches || []).map(b => {
                                    const marcada = hSucursales.includes(Number(b.id));
                                    return (
                                        <Button key={b.id} size="sm" soft
                                            aria-pressed={marcada}
                                            variant={marcada ? undefined : 'secondary'}
                                            tone={marcada ? 'success' : null}
                                            icon={marcada ? CheckCircle2 : Building2}
                                            onClick={() => setHSucursales(v => (marcada ? v.filter(x => x !== Number(b.id)) : [...v, Number(b.id)]))}
                                        >
                                            {b.name}
                                        </Button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    <Button tone="warning" icon={Save} loading={hSaving} disabled={!completo} onClick={guardar}>
                        {hSaving ? 'Guardando...' : 'Guardar feriado'}</Button>
                </div>
            )}

            {/* Holiday list */}
            {byMonth.length === 0 ? (
                <EmptyState
                    compact
                    icon={Star}
                    iconClass="text-warning"
                    glowClass="bg-warning/30"
                    title={searchTerm ? 'Sin resultados' : 'Sin feriados'}
                    subtitle={searchTerm
                        ? `No encontramos feriados que coincidan con "${searchTerm}".`
                        : `Todavía no hay feriados registrados para ${holidayYear}.`}
                />
            ) : (
                <div className="space-y-8">
                    {byMonth.map(({ month, items }) => (
                        <div key={month}>
                            <div className="flex items-center gap-3 mb-4">
                                <div className="flex items-center gap-2.5">
                                    <div className="w-2 h-7 bg-gradient-to-b from-warning to-chart-4 rounded-full shrink-0" />
                                    <span className="text-body-xl font-black text-content-2 tracking-tight">{month}</span>
                                </div>
                                <div className="h-px flex-1 bg-gradient-to-r from-warning/20 to-transparent" />
                                <Badge variant="warning" size="sm" uppercase={false}>{items.length} {items.length === 1 ? 'feriado' : 'feriados'}</Badge>
                            </div>
                            <div className="space-y-2.5">
                                {items.map(h => {
                                    const d = new Date(h.fecha + 'T12:00:00Z');
                                    const dayNum  = d.getUTCDate();
                                    const dayName = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'][d.getUTCDay()];
                                    const isNat   = !esAsuetoLocal(h);
                                    // §20.3 · el material y el lift los pone `data-surface="card"`;
                                    // escribir el lift además en la clase los SUMA (DESIGN.md §5).
                                    return (
                                        <div key={h.id} data-surface="card"
                                            className="group relative flex items-center overflow-hidden
                                                transition-all duration-[var(--dur-slow)]">
                                            {/* Color stripe */}
                                            <div className={`w-1.5 self-stretch shrink-0 rounded-l-card ${isNat ? 'bg-gradient-to-b from-warning to-chart-4' : 'bg-gradient-to-b from-chart-1 to-brand'}`} />
                                            <div className="flex items-center gap-3 px-4 py-3.5 flex-1 min-w-0">
                                                {/* Date badge */}
                                                <div className={`w-11 h-11 rounded-xl flex flex-col items-center justify-center flex-shrink-0 ${isNat ? 'bg-warning/10 border border-warning/30' : 'bg-chart-1/10 border border-chart-1/30'}`}>
                                                    <span className={`text-micro font-black uppercase tracking-widest leading-none ${isNat ? 'text-warning' : 'text-chart-1-text'}`}>{dayName}</span>
                                                    <span className={`text-title-sm font-black leading-tight ${isNat ? 'text-warning-text' : 'text-chart-1-text'}`}>{dayNum}</span>
                                                </div>
                                                {/* Info */}
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-body font-black text-content truncate">{h.name}</p>
                                                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                                        {isNat ? (
                                                            <Badge variant="warning" size="sm" icon={Globe} uppercase={false}>Nacional</Badge>
                                                        ) : (
                                                            <Badge variant="chart-1" size="sm" icon={MapPin} uppercase={false}>Municipal{h.municipality ? ` · ${h.municipality}` : ''}</Badge>
                                                        )}
                                                        {!isNat && (
                                                            <Badge variant="neutral" size="sm" icon={Building2} uppercase={false}>{sucursalesDelAsueto(h, branches) || 'Sin sucursales'}</Badge>
                                                        )}
                                                        {h.is_recurring && (
                                                            <Badge variant="success" size="sm" icon={RefreshCw} uppercase={false}>Recurrente</Badge>
                                                        )}
                                                    </div>
                                                </div>
                                                {canEdit && (
                                                    <Button variant="secondary" size="sm" iconOnly icon={Pencil} aria-label="Cambiar feriado" onClick={() => onAbrir(h)} />
                                                )}
                                                {puedeQuitar && (
                                                    <Button variant="destructive" size="sm" iconOnly icon={Trash2} aria-label={`Quitar ${h.name}`} onClick={() => setPorQuitar(h)} />
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

// ── SCHEDULES VIEW ─────────────────────────────────────────────────────────────
const SchedulesView = ({ openModal, setView }) => {
    const employees = useStaff(s => s.employees);
    const shifts = useStaff(s => s.shifts);
    const branches = useStaff(s => s.branches);
    const holidays = useStaff(s => s.holidays);
    const fetchWeekRosters = useStaff(s => s.fetchWeekRosters);
    const publishWeekRosters = useStaff(s => s.publishWeekRosters);
    const guardarDia = useStaff(s => s.guardarDiaDeHorario);
    const fetchBoot = useStaff(s => s.fetchBoot);
    const addHoliday = useStaff(s => s.addHoliday);
    const updateHoliday = useStaff(s => s.updateHoliday);
    const { user, hasPermission, getScope } = useAuth();
    const canEdit  = hasPermission('schedules', 'can_edit');
    const SCHED_TABS = ALL_SCHED_TABS.filter(t => hasPermission(`schedules_tab_${t.key}`));
    const showToast = useToastStore(s => s.showToast);
    const [isPublishing, setIsPublishing] = useState(false);

    useEffect(() => {
        if (shifts.length === 0) fetchBoot?.();
    }, [shifts.length, fetchBoot]);

    const [publishState, setPublishState] = useState({
        isOpen: false, isDestructive: false,
        title: '', message: '', confirmText: '',
    });

    const [viewMode, setViewMode] = usePestanaEnUrl(SCHED_TABS.length ? SCHED_TABS : ALL_SCHED_TABS, 'calendar');
    const viewOrderMap = { calendar: 0, shifts: 1, holidays: 2 };
    const viewDirRef = useRef(0);
    const goToView = useCallback((next) => {
        viewDirRef.current = (viewOrderMap[next] ?? 1) >= (viewOrderMap[viewMode] ?? 0) ? 1 : -1;
        setViewMode(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [viewMode]);

    const [filterBranch, setFilterBranch] = useState('');
    const [rawSearch, setRawSearch] = useState('');
    const [searchTerm, setSearchTerm] = useState('');

    useEffect(() => {
        const t = setTimeout(() => setSearchTerm(rawSearch.trim().toLowerCase()), 250);
        return () => clearTimeout(t);
    }, [rawSearch]);

    // ── Feriados state ──────────────────────────────────────────────────────────
    const currentYear = new Date().getFullYear();
    const [holidayYear, setHolidayYear]   = useState(currentYear);
    const [showHolidayForm, setShowHolidayForm] = useState(false);
    const [hName, setHName]               = useState('');
    const [hDate, setHDate]               = useState('');
    const [hType, setHType]               = useState('NATIONAL');
    const [hMuni, setHMuni]               = useState('');
    const [hRecurring, setHRecurring]     = useState(false);
    const [hSucursales, setHSucursales]   = useState([]);
    const [hEditando, setHEditando]       = useState(null);
    const [hSaving, setHSaving]           = useState(false);
    // Abre el formulario vacío, o con los datos del feriado que se va a cambiar.
    const abrirFeriado = (h) => {
        setHEditando(h?.id ?? null);
        setHName(h?.name ?? ''); setHDate(h?.holiday_date ?? ''); setHMuni(h?.municipality ?? '');
        setHType(h && esAsuetoLocal(h) ? 'LOCAL' : 'NATIONAL');
        setHRecurring(!!h?.is_recurring); setHSucursales((h?.branch_ids || []).map(Number));
        setShowHolidayForm(true);
    };
    const cerrarFeriado = () => { setShowHolidayForm(false); setHEditando(null); };

    const [startDate, setStartDate]       = useState(getLocalMonday());
    const [weeklyRosters, setWeeklyRosters] = useState({});
    const [publishedIds, setPublishedIds] = useState(new Set());
    const [isLoading, setIsLoading]       = useState(true);
    // Una semana vacía y una semana que NO CARGÓ se veían igual, y desde ahí
    // «Publicar» escribía `{}` sobre toda la sucursal: un corte de red se
    // convertía en un borrado. Con esto la pantalla lo dice y el botón se apaga.
    const [falloDeCarga, setFalloDeCarga] = useState(null);
    const [borradores, setBorradores]     = useState(0);
    const [editingCell, setEditingCell]   = useState(null);

    const [chartView, setChartView]       = useState('DAYS');
    const [salesStats, setSalesStats]     = useState({ generalHours: [], days: [], specificHours: {} });

    const [coveragesAtBranch, setCoveragesAtBranch]     = useState([]);
    const [coveragesFromBranch, setCoveragesFromBranch] = useState([]);
    const [coverageRosters, setCoverageRosters]         = useState({});
    const [addedCoverageEmpIds, setAddedCoverageEmpIds] = useState(new Set());
    const [isLoadingSales, setIsLoadingSales] = useState(false);

    useEffect(() => {
        // Con alcance de una sola sala, la que arranca es la PROPIA y no «La
        // Popular»: el selector ya no se dibuja, así que este valor es el
        // único que va a existir en toda la sesión.
        if (branches && branches.length > 0 && !filterBranch && getScope('schedules') !== 'ALL' && user?.branchId) {
            setFilterBranch(String(user.branchId));
            return;
        }
        if (branches && branches.length > 0 && !filterBranch) {
            const popular = branches.find(b => b.name.toLowerCase().includes('popular'));
            setFilterBranch(popular ? String(popular.id) : String(branches[0].id));
        }
    }, [branches, filterBranch, getScope, user?.branchId]);

    const isDefaultWeek = useMemo(() => startDate === getLocalMonday(), [startDate]);
    const isPastWeek    = useMemo(() => startDate < getLocalMonday(), [startDate]);

    const handleResetFilters = useCallback(() => setStartDate(getLocalMonday()), []);

    const changeWeek = useCallback((daysToAdd) => {
        setStartDate(prev => {
            const [y, m, d] = prev.split('-').map(Number);
            const next = new Date(y, m - 1, d + daysToAdd);
            return `${next.getFullYear()}-${String(next.getMonth()+1).padStart(2,'0')}-${String(next.getDate()).padStart(2,'0')}`;
        });
    }, []);

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                if (editingCell) setEditingCell(null);
                if (publishState.isOpen) setPublishState(prev => ({ ...prev, isOpen: false }));
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [editingCell, publishState.isOpen]);

    useEffect(() => {
        let isMounted = true;
        const loadRosters = (isSilent = false) => {
            if (viewMode === 'shifts' || !filterBranch) return;
            if (!isSilent) { setIsLoading(true); setWeeklyRosters({}); setFalloDeCarga(null); }
            fetchWeekRosters(startDate, filterBranch).then(result => {
                if (!isMounted) return;
                if (result?.fallo) {
                    setFalloDeCarga(result.fallo);
                } else {
                    setFalloDeCarga(null);
                    setWeeklyRosters(result?.rosters || {});
                    setPublishedIds(result?.publishedIds || new Set());
                    setBorradores(result?.borradores || 0);
                }
            }).catch((err) => {
                // La parte que lee los horarios no se descargó.
                if (isMounted) setFalloDeCarga(mensajeAmigable(err));
            }).finally(() => { if (isMounted && !isSilent) setIsLoading(false); });
        };
        loadRosters(false);
        const handleRefresh = () => loadRosters(true);
        window.addEventListener('force-history-refresh', handleRefresh);
        window.addEventListener('employee-event-updated', handleRefresh);
        return () => {
            isMounted = false;
            window.removeEventListener('force-history-refresh', handleRefresh);
            window.removeEventListener('employee-event-updated', handleRefresh);
        };
    }, [startDate, fetchWeekRosters, viewMode, filterBranch]);

    useEffect(() => {
        if (viewMode !== 'calendar' || !filterBranch || !startDate) return;
        let isMounted = true;
        const load = async () => {
            const { data: atBranch } = await fetchScheduleCoverageAtBranch(filterBranch, startDate);
            if (!isMounted) return;
            const entries = atBranch || [];
            setCoveragesAtBranch(entries);
            setAddedCoverageEmpIds(new Set());

            const empIds = [...new Set(entries.map(e => e.employee_id))];
            if (empIds.length > 0) {
                const { data: rosters } = await fetchRostersForWeekByEmployees(startDate, empIds);
                if (!isMounted) return;
                const map = {};
                (rosters || []).forEach(r => { map[r.employee_id] = r.schedule_data; });
                setCoverageRosters(map);
            } else {
                setCoverageRosters({});
            }

            const myEmpIds = employees
                .filter(e => String(e.branchId || e.branch_id) === String(filterBranch) && (e.status || '').toUpperCase() !== 'INACTIVO')
                .map(e => e.id);
            if (myEmpIds.length > 0) {
                const { data: fromBranch } = await fetchScheduleCoverageFromBranch(myEmpIds, startDate);
                if (!isMounted) return;
                setCoveragesFromBranch(fromBranch || []);
            } else {
                setCoveragesFromBranch([]);
            }
        };
        load();
        return () => { isMounted = false; };
    }, [viewMode, filterBranch, startDate, employees]);

    const calendarDates = useMemo(() => Array.from({ length: 7 }).map((_, i) => {
        const [y, m, d] = startDate.split('-').map(Number);
        const cur = new Date(y, m - 1, d + i);
        return `${cur.getFullYear()}-${String(cur.getMonth()+1).padStart(2,'0')}-${String(cur.getDate()).padStart(2,'0')}`;
    }), [startDate]);

    useEffect(() => {
        if (!filterBranch || viewMode === 'shifts') return;
        const fetchSales = async () => {
            setIsLoadingSales(true);
            try {
                const standardDaysBack = 90;
                const today = new Date();
                today.setDate(today.getDate() - standardDaysBack);
                const dateStr = today.toISOString().split('T')[0];

                const { data: rawSalesData, error } = await fetchBranchHourlySales(filterBranch, dateStr);

                if (error) throw error;

                // La cuenta (horas de apertura, promedios, niveles): núcleo,
                // `estadisticasDeVentaPorHora`, la misma de la app.
                const currentBranch = branches.find(b => String(b.id) === String(filterBranch));
                setSalesStats(estadisticasDeVentaPorHora(rawSalesData, currentBranch));
            } catch (err) {
                console.error("Error cargando ventas WFM:", err);
            } finally {
                setIsLoadingSales(false);
            }
        };
        fetchSales();
    }, [filterBranch, viewMode, branches]);

    // Planilla activa de la sala, por cargo y nombre: `personasDelHorario` (núcleo).
    // Y sus practicantes al final, medidos contra su propio patrón (2026-11-03).
    const practicantes = useStaff(s => s.practicantes);
    const fetchPracticantes = useStaff(s => s.fetchPracticantes);
    useEffect(() => {
        if (!(practicantes || []).length && (employees || []).some(e => (e.tipo_ficha ?? e.tipoFicha) === 'practicante')) fetchPracticantes();
    }, [practicantes, employees, fetchPracticantes]);
    const employeesInView = useMemo(() => personasDelHorario(employees, filterBranch, practicantes), [employees, filterBranch, practicantes]);

    const filteredEmployees = useMemo(() => {
        if (!searchTerm) return employeesInView;
        return employeesInView.filter(e => tokenMatch(searchTerm, e.name));
    }, [employeesInView, searchTerm]);

    const weekIsPublished = useMemo(() => {
        if (employeesInView.length === 0) return false;
        return employeesInView.some(e => publishedIds.has(String(e.id)));
    }, [employeesInView, publishedIds]);

    const handleSaveCell = useCallback(async (empId, dayId, newCellData) => {
        // Se pinta primero para que la celda responda al toque sin esperar la
        // red, pero si la escritura falla se REVIERTE y se avisa. Antes esto
        // era un `console.error` a secas: la persona veía el turno puesto y no
        // estaba.
        let anterior;
        setWeeklyRosters(prev => {
            const cur = prev[empId] || {};
            const sch = (typeof cur === 'string') ? JSON.parse(cur || '{}') : { ...cur };
            anterior = cur;
            sch[dayId] = newCellData;
            return { ...prev, [empId]: sch };
        });
        try {
            // `guardarDiaDeHorario` escribe UN día: no pisa los otros —dos
            // personas editando días distintos de la misma persona ya no se
            // pisan— y no toca el estado de publicación.
            await guardarDia(empId, startDate, dayId, newCellData);
        } catch (err) {
            setWeeklyRosters(prev => ({ ...prev, [empId]: anterior }));
            showToast('No se guardó el turno', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        }
    }, [startDate, guardarDia, showToast]);

    const handleEditCell = useCallback((empId, dayId, dateStr, currentData, rect) => {
        setEditingCell({ empId, dayId, dateStr, currentData, rect });
    }, []);

    const handleAddCoverageEmployee = useCallback((empId) => {
        setAddedCoverageEmpIds(prev => new Set([...prev, empId]));
    }, []);

    const handleRemoveCoverageEmployee = useCallback(async (empId) => {
        setCoveragesAtBranch(prev => prev.filter(e => e.employee_id !== empId));
        setAddedCoverageEmpIds(prev => { const s = new Set(prev); s.delete(empId); return s; });
        const { error } = await deleteScheduleCoverage(empId, filterBranch, startDate);
        if (error) {
            showToast('No se quitó la cobertura', mensajeAmigable(error, 'Intenta de nuevo.'), 'error');
            return;
        }
        // `QUITAR_COBERTURA` lo anota `deleteScheduleCoverage`.
    }, [filterBranch, startDate, showToast]);

    const handleSaveCoverageCell = useCallback(async (empId, homeBranchId, dayOfWeek, scheduleData) => {
        const entry = {
            employee_id: empId,
            coverage_branch_id: Number(filterBranch),
            home_branch_id: homeBranchId ? Number(homeBranchId) : null,
            week_start_date: startDate,
            day_of_week: dayOfWeek,
            schedule_data: scheduleData,
            updated_at: new Date().toISOString(),
        };
        setCoveragesAtBranch(prev => {
            const idx = prev.findIndex(e => e.employee_id === empId && e.day_of_week === dayOfWeek);
            if (idx >= 0) { const next = [...prev]; next[idx] = { ...next[idx], schedule_data: scheduleData }; return next; }
            return [...prev, entry];
        });
        const { error } = await upsertScheduleCoverage(entry);
        if (error) {
            // Revertir y decirlo: el estado local ya pintó la cobertura, y
            // dejarla puesta hace creer que alguien va a estar en esa sala.
            setCoveragesAtBranch(prev => prev.filter(
                e => !(e.employee_id === empId && e.day_of_week === dayOfWeek && e.updated_at === entry.updated_at)));
            showToast('No se guardó la cobertura', mensajeAmigable(error, 'Intenta de nuevo.'), 'error');
            return;
        }
        // `GUARDAR_COBERTURA` lo anota `upsertScheduleCoverage`.
    }, [filterBranch, startDate, showToast]);

    /* La revisión previa a publicar.
     *
     * Ya no arma `bulkUpdates`: publicar dejó de reescribir el horario y pasó a
     * ser sólo un cambio de estado en la base. Antes se mandaba el roster
     * entero con `status: 'DRAFT'` y eso, sobre una semana que no había
     * cargado, escribía `{}` sobre TODA la sucursal.
     *
     * Los reparos salen del reglamento y no de un número suelto: 44 h la semana
     * diurna y un día de descanso (Art. 16 y 19), y ocho horas entre el fin de
     * una jornada y el inicio de la siguiente (Art. 21) — que con turnos
     * rotativos es el que más se escapa. */
    const triggerPublishAudit = () => {
        // La revisión de la semana: núcleo (`reparosDeLaSemana`), la misma de la app.
        const { reparos, porPublicar: cuantos } = reparosDeLaSemana({
            personas: employeesInView, rosters: weeklyRosters, turnos: shifts, fechas: calendarDates, publicados: publishedIds,
        });
        const queSeVaAPublicar = cuantos === 1
            ? 'Se publicará 1 horario'
            : `Se publicarán ${cuantos} horarios`;

        if (reparos.length > 0) {
            setPublishState({
                isOpen: true, isDestructive: true,
                title: 'La semana tiene reparos',
                message: `${reparos.join('\n')}\n\n${queSeVaAPublicar} de la semana del ${formatDateLocal(startDate)}. ¿Publicar de todas formas?`,
                confirmText: 'Publicar con reparos',
            });
        } else {
            setPublishState({
                isOpen: true, isDestructive: false,
                title: 'La semana está completa',
                message: `${queSeVaAPublicar} de la semana del ${formatDateLocal(startDate)}.`,
                confirmText: 'Publicar horarios',
            });
        }
    };

    const executePublish = async () => {
        setIsPublishing(true);
        try {
            const cuantos = await publishWeekRosters(startDate, filterBranch);
            setPublishedIds(new Set(employeesInView
                .filter(e => (weeklyRosters[e.id] && Object.keys(weeklyRosters[e.id]).length > 0) || publishedIds.has(String(e.id)))
                .map(e => String(e.id))));
            setBorradores(0);
            showToast(
                'Horarios publicados',
                cuantos === 1
                    ? `1 horario de la semana del ${formatDateLocal(startDate)}.`
                    : `${cuantos} horarios de la semana del ${formatDateLocal(startDate)}.`,
                'success');
            window.dispatchEvent(new CustomEvent('force-history-refresh'));
            setPublishState({ isOpen: false, isDestructive: false, title: '', message: '', confirmText: '' });
        } catch (error) {
            showToast('No se pudieron publicar', mensajeAmigable(error, 'Intenta de nuevo.'), 'error');
        } finally {
            setIsPublishing(false);
        }
    };

    const goToPersonal = () => {
        if (setView) setView('DashboardView');
        else {
            const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Personal'));
            if (btn) btn.click();
        }
    };

    const validBranches = branches.filter(b => {
        const n = normSearch(b.name);
        return !n.includes('bodega') && !n.includes('administracion') && !n.includes('externos');
    });

    const searchPlaceholder =
        viewMode === 'calendar' ? 'Buscar empleado...' :
        viewMode === 'shifts'   ? 'Buscar turno...' :
                                  'Buscar feriado...';

    const filtersContent = (
        <ViewTabBar
            tabs={SCHED_TABS.length ? SCHED_TABS : ALL_SCHED_TABS}
            activeTab={viewMode}
            onTabChange={goToView}
            searchValue={rawSearch}
            onSearchChange={setRawSearch}
            placeholder={searchPlaceholder}
        />
    );

    // "Publicar" volvió a la píldora de filtros el 2026-07-30, y esta vez sin el
    // problema que la había echado: entonces se mezclaba con las ranuras y leía
    // como un filtro más; ahora las acciones van tras un divisor y en su propio
    // bloque, que es lo que las distingue.
    const puedePublicar = viewMode === 'calendar' && canEdit && getScope('schedules') === 'ALL';

    // Publicar dejó de ser un booleano.
    //
    // Antes el botón quedaba `disabled` con `onClick: undefined` en cuanto UNA
    // persona de la sala figuraba publicada. Y como guardar una celda mandaba
    // `status: 'DRAFT'`, corregir un día de una semana publicada la devolvía a
    // borrador… y ya no se podía volver a publicar. Esas horas no llegaban a
    // planilla y la pantalla decía «Publicado».
    //
    // Hoy guardar no cambia el estado y publicar es repetible, así que lo único
    // que hay que saber es CUÁNTOS quedan sin publicar.
    const sinPublicar = borradores;
    const todoPublicado = !falloDeCarga && employeesInView.length > 0 && sinPublicar === 0 && weekIsPublished;
    const accionesHorarios = puedePublicar ? [{
        key: 'publicar',
        icon: isPublishing ? Loader2 : todoPublicado ? CheckCircle2 : Save,
        label: isPublishing ? 'Publicando…'
             : todoPublicado ? 'Publicado'
             : sinPublicar > 0 ? `Publicar (${sinPublicar})`
             : 'Publicar',
        // Bajo el pulgar el rótulo es fijo: los tres estados los dicen el ícono
        // (guardar / reloj / ✔) y el color, y "PUBLICANDO…" no entra en la columna.
        rotulo: 'Publicar',
        variant: todoPublicado ? 'quiet' : 'primary',
        tone: 'success',
        // El botón se apaga si la semana NO CARGÓ: publicar sobre una pantalla
        // en blanco es lo que convertía un corte de red en un borrado.
        disabled: isPublishing || todoPublicado || employeesInView.length === 0 || isPastWeek || Boolean(falloDeCarga),
        onClick: todoPublicado ? undefined : triggerPublishAudit,
    }] : [];

    let currentChartData = [];
    let chartTitle = 'Tx promedio · últimos 3 meses';
    if (chartView === 'DAYS') {
        currentChartData = salesStats.days || [];
    } else if (chartView === 'HOURS') {
        currentChartData = salesStats.generalHours || [];
        chartTitle = 'Tx por hora · general';
    } else {
        currentChartData = salesStats.specificHours?.[chartView] || [];
        chartTitle = `Tx por hora · ${DAY_NAMES[chartView]}`;
    }

    // ── Barra de filtros (§17) ────────────────────────────────────────────────
    // Era una píldora escrita a mano, y encima `hidden lg:flex`: bajo 1024px la
    // vista se quedaba SIN selector de sucursal y SIN navegador de semana —
    // desde una tablet no había forma de ver otra semana. `FilterBar` colapsa a
    // hoja inferior en vez de desaparecer, así que el filtro existe siempre.
    //
    // Las flechas de semana también se revelaban al pasar el mouse
    // (`w-0 opacity-0 group-hover/week:w-8`): con dedo o con teclado no había
    // forma de descubrirlas. `PeriodStepper` las muestra siempre.
    const filtrosCuerpo = (
        <FilterBar
            onClear={handleResetFilters}
            activeCount={[!isDefaultWeek].filter(Boolean).length}
            acciones={accionesHorarios}
        >
            {/* Sólo con alcance sobre todas. `validBranches` sale del catálogo
                —todas las farmacias— y no del permiso, así que sin esta guarda
                una sala podía abrir el horario de otra. Cuando no la hay, el
                efecto de arranque de más arriba deja fija la propia. */}
            {getScope('schedules') === 'ALL' && (
                <FilterBar.Section label="sucursal">
                    <FilterBar.Sucursal value={filterBranch} onChange={setFilterBranch}
                        options={validBranches.map(b => ({ value: String(b.id), label: b.name }))} />
                </FilterBar.Section>
            )}

            <FilterBar.Section active={!isDefaultWeek} onClear={handleResetFilters} label="semana">
                <PeriodStepper
                    unit="semana"
                    label={formatWeekRange(startDate)}
                    isCurrent={isDefaultWeek}
                    resetLabel="Semana actual"
                    onPrev={() => changeWeek(-7)}
                    onNext={() => changeWeek(7)}
                    onReset={handleResetFilters}
                />
            </FilterBar.Section>
        </FilterBar>
    );

    return (
        <GlassViewLayout
            icon={CalendarDays}
            title="Horarios"
            filtersContent={filtersContent}
            transparentBody={viewMode === 'shifts' || viewMode === 'holidays'}
            fixedScrollMode={viewMode === 'shifts'}
        >
            <AnimatePresence mode="wait" initial={false}>
            {viewMode === 'shifts' ? (
                <motion.div key="shifts"
                    initial={{ opacity: 0, x: viewDirRef.current * 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: viewDirRef.current * -40 }}
                    transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                    className="w-full h-full relative">
                    <TabShifts branches={branches} searchTerm={searchTerm} />
                </motion.div>
            ) : viewMode === 'holidays' ? (
                <motion.div key="holidays"
                    initial={{ opacity: 0, x: viewDirRef.current * 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: viewDirRef.current * -40 }}
                    transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                    className="w-full h-full">
                    <HolidaysPanel
                        holidays={holidays}
                        holidayYear={holidayYear} setHolidayYear={setHolidayYear}
                        currentYear={currentYear}
                        showForm={showHolidayForm} editando={hEditando}
                        onAbrir={abrirFeriado} onCerrar={cerrarFeriado}
                        hName={hName} setHName={setHName}
                        hDate={hDate} setHDate={setHDate}
                        hType={hType} setHType={setHType}
                        hMuni={hMuni} setHMuni={setHMuni}
                        hRecurring={hRecurring} setHRecurring={setHRecurring}
                        hSucursales={hSucursales} setHSucursales={setHSucursales} branches={branches}
                        hSaving={hSaving}
                        canEdit={canEdit}
                        searchTerm={searchTerm}
                        onSave={async () => {
                            const datos = { holiday_date: hDate, name: hName, type: hType, municipality: hMuni, branch_ids: hSucursales, is_recurring: hRecurring };
                            if (!asuetoCompleto(datos)) return;
                            setHSaving(true);
                            try {
                                if (hEditando) await updateHoliday(hEditando, datos); else await addHoliday(datos);
                                showToast(hEditando ? 'Feriado cambiado' : 'Feriado agregado', `${hName.trim()} guardado correctamente.`, 'success');
                                cerrarFeriado();
                            } catch(e) { showToast('Error', mensajeAmigable(e), 'error'); }
                            finally { setHSaving(false); }
                        }}
                    />
                </motion.div>
            ) : (
                <motion.div key="calendar"
                    initial={{ opacity: 0, x: viewDirRef.current * 40 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: viewDirRef.current * -40 }}
                    transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                    className="w-full flex-1 flex flex-col p-2 md:p-4 lg:px-6 mx-auto h-full overflow-hidden">

                    {/* Chart (left) + filter pill (right) — same height */}
                    <div className="flex items-stretch gap-3 pb-3 shrink-0">
                        <div className="flex-1 min-w-0">
                            <ScheduleChart
                                chartTitle={chartTitle}
                                chartView={chartView} setChartView={setChartView}
                                isLoadingSales={isLoadingSales}
                                currentChartData={currentChartData}
                                openModal={openModal}
                            />
                        </div>
                        <div className="flex items-center shrink-0">
                            {filtrosCuerpo}
                        </div>
                    </div>

                    {falloDeCarga ? (
                        <EmptyState
                            icon={AlertTriangle}
                            iconClass="text-danger"
                            glowClass="bg-danger/30"
                            title="No se pudieron cargar los horarios"
                            subtitle={`${falloDeCarga} La semana no cargó y no se puede publicar.`}
                            action={
                                <Button icon={RefreshCw} onClick={() => window.dispatchEvent(new CustomEvent('force-history-refresh'))}>
                                    Reintentar
                                </Button>
                            }
                        />
                    ) : employeesInView.length === 0 ? (
                        <EmptyState
                            icon={CalendarDays}
                            title="Sin empleados"
                            subtitle="No hay empleados activos en esta sucursal."
                            action={
                                <Button icon={ArrowRight} onClick={goToPersonal}>
                                    Ir al módulo de Personal
                                </Button>
                            }
                        />
                    ) : (
                        <div className="flex flex-col pb-10 flex-1 min-h-0 overflow-y-auto hide-scrollbar relative">
                            <ScheduleCalendar
                                isLoading={isLoading}
                                calendarDates={calendarDates}
                                employeesInView={filteredEmployees}
                                weeklyRosters={weeklyRosters}
                                shifts={shifts}
                                handleEditCell={handleEditCell}
                                salesStats={salesStats}
                                isReadOnly={isPastWeek || !hasPermission('schedules', 'can_edit')}
                                coveragesAtBranch={coveragesAtBranch}
                                coveragesFromBranch={coveragesFromBranch}
                                coverageRosters={coverageRosters}
                                addedCoverageEmpIds={addedCoverageEmpIds}
                                allEmployees={employees}
                                branches={branches}
                                currentBranchId={filterBranch}
                                onAddCoverageEmployee={handleAddCoverageEmployee}
                                onRemoveCoverageEmployee={handleRemoveCoverageEmployee}
                                onEditCoverageCell={(emp, dayId, dateStr, currentData, rect, homeBranch) => {
                                    setEditingCell({
                                        empId: emp.id, dayId, dateStr,
                                        currentData: currentData || {},
                                        rect, isCoverage: true,
                                        coverageHomeBranchId: homeBranch?.id,
                                        coverageHomeBranchName: homeBranch?.name || 'su sucursal',
                                    });
                                }}
                            />
                        </div>
                    )}
                </motion.div>
            )}
            </AnimatePresence>

            {editingCell && (
                <InlineDayEditor
                    employee={editingCell.isCoverage
                        ? employees.find(e => e.id === editingCell.empId)
                        : employeesInView.find(e => e.id === editingCell.empId)
                    }
                    dateStr={editingCell.dateStr}
                    dayId={editingCell.dayId}
                    currentData={editingCell.currentData}
                    shifts={shifts}
                    filterBranch={filterBranch}
                    anchorRect={editingCell.rect}
                    onClose={() => setEditingCell(null)}
                    onSave={(dayId, newData) => {
                        if (editingCell.isCoverage) {
                            handleSaveCoverageCell(editingCell.empId, editingCell.coverageHomeBranchId, Number(dayId), newData);
                        } else {
                            handleSaveCell(editingCell.empId, dayId, newData);
                        }
                    }}
                    coverageMeta={editingCell.isCoverage ? { homeBranchName: editingCell.coverageHomeBranchName } : null}
                />
            )}

            <ConfirmModal
                isOpen={publishState.isOpen}
                onClose={() => setPublishState(prev => ({ ...prev, isOpen: false }))}
                onConfirm={executePublish}
                title={publishState.title}
                message={<span className="whitespace-pre-line text-body">{publishState.message}</span>}
                confirmText={publishState.confirmText}
                cancelText="Cancelar"
                isDestructive={publishState.isDestructive}
                isProcessing={isPublishing}
            />
        </GlassViewLayout>
    );
};

export default memo(SchedulesView);
