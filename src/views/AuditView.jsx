import React, { useState, useEffect, useMemo, useCallback, memo } from 'react';
import { useBusqueda } from '@nucleo/hooks/useBusqueda';
import Notice from '../components/common/Notice';
import Button from '../components/common/Button';
import ViewTabBar from '../components/common/ViewTabBar';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import {
    Clock, ShieldCheck, Search, Globe,
    Database, AlertCircle, ListFilter, Hash,
    Radio, Power, Check, Download,
    MonitorSmartphone, AlertTriangle, Info
} from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import LiquidDatePicker from '../components/common/LiquidDatePicker';
import FilterBar from '../components/common/FilterBar';
import TablePagination from '../components/common/TablePagination';
import LiquidSelect from '../components/common/LiquidSelect';
import { DataTable, DataRow, DataCell } from '../components/common/DataTable';
import { smartFilter } from '@nucleo/utils/searchUtils';
import Badge from '../components/common/Badge';
import { hora12, hora12ConSegundos } from '@nucleo/utils/hora';
import { hoySV } from '@nucleo/utils/fecha';
import { ACCIONES_DE_BITACORA, COLUMNAS_CSV_BITACORA, filasCsvDeBitacora, filtrarBitacora, ordenarBitacora } from '@nucleo/utils/bitacora';
import { fetchBitacoraPagina } from '@nucleo/data/audit';
import { exportCsv } from '@nucleo/utils/csvExport';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import AvatarConEstado from '../components/common/AvatarConEstado';

// Cuántas entradas trae como mucho un rango pedido a la base. El día más
// cargado ronda las 700; 20,000 son semanas. Si se llega, se avisa.
const TOPE_DEL_RANGO = 20000;
const POR_VUELTA = 500;

// Acciones, filtro y orden: `bitacora` (núcleo, lo mismo de la app).
const ACTION_OPTIONS = ACCIONES_DE_BITACORA;

// ============================================================================
// 🎨 FUNCIONES AUXILIARES (MODO PRO)
// ============================================================================
const getSeverityInfo = (severity) => {
    switch (severity) {
        case 'CRITICAL':
            return { color: 'text-danger', bg: 'bg-danger/10', border: 'border-danger/30', icon: <AlertCircle size={12} />, variante: 'danger' };
        case 'WARNING':
            return { color: 'text-warning', bg: 'bg-warning/10', border: 'border-warning/30', icon: <AlertTriangle size={12} />, variante: 'warning' };
        case 'INFO':
        default:
            return { color: 'text-brand-text', bg: 'bg-brand/10', border: 'border-brand/20', icon: <Info size={12} />, variante: 'info' };
    }
};

const getSourceIcon = (source) => {
    if (source === 'KIOSK') return <MonitorSmartphone size={10} className="md:w-3 md:h-3 text-chart-3-text" />;
    if (source === 'SYSTEM') return <Database size={10} className="md:w-3 md:h-3 text-content-3" />;
    return <Globe size={10} className="md:w-3 md:h-3 text-brand-text" />; // ADMIN_PANEL
};

// ============================================================================
// 🚀 FILA DE TABLA ULTRA EFICIENTE (Pura)
// ============================================================================
const AuditRow = memo(({ log, openModal, userPhoto }) => {
    // 🚨 MEJORA: Ahora usamos la Severidad real de la base de datos para los colores
    const severityInfo = useMemo(() => getSeverityInfo(log.severity), [log.severity]);
    const logDate = useMemo(() => new Date(log.created_at), [log.created_at]);
    return (
        <DataRow>
            <DataCell>
                <div className="text-label md:text-body-sm font-black text-content uppercase tracking-tight transition-colors group-hover:text-brand-text">
                    {logDate.toLocaleDateString('es-SV')}
                </div>
                <div className="text-micro md:text-caption font-bold text-content-3 mt-1 flex flex-col md:flex-row md:items-center gap-1 md:gap-1.5 font-mono">
                    <span className="flex items-center gap-1"><Clock size={10} className="md:w-3 md:h-3" /> {hora12(logDate)}</span>
                    <span className="hidden md:inline mx-1 text-content-3/50">|</span>
                    {/* 🚨 MEJORA: Muestra si fue Kiosco o Panel */}
                    <span className="flex items-center gap-1">
                        {getSourceIcon(log.source)}
                        <span className="truncate max-w-[100px] md:max-w-[150px]">
                            {log.device_name || (log.source === 'ADMIN_PANEL' ? 'Panel Web' : 'Sistema')}
                        </span>
                    </span>
                </div>
            </DataCell>
            <DataCell>
                <div className="flex items-center gap-2 md:gap-3">
                    {/* La foto canónica (2026-11-05): con el id resuelve la firmada
                        del store y trae el aro de estado. */}
                    <AvatarConEstado emp={{ id: log.user_id, name: log.user_name, photo: userPhoto }} px={28} />
                    <div className="flex flex-col">
                        <span className="text-label md:text-body font-bold text-content-2 truncate max-w-[120px] md:max-w-none leading-tight">
                            {log.user_name || 'Sistema/Anónimo'}
                        </span>
                        {/* 🚨 MEJORA: Muestra la sucursal debajo del nombre si existe */}
                        {log.branch_name && (
                            <span className="text-micro md:text-micro font-black text-content-2 uppercase tracking-widest mt-0.5 truncate max-w-[120px]">
                                {log.branch_name}
                            </span>
                        )}
                    </div>
                </div>
            </DataCell>
            <DataCell>
                <Badge variant={severityInfo.variante || 'neutral'} size="sm">
                    {severityInfo.icon} <span className="hidden sm:inline">{log.action?.replace(/_/g, ' ') || 'ACCIÓN'}</span>
                </Badge>
            </DataCell>
            <DataCell align="right">
                <Button variant="secondary" size="sm" icon={Database} title="Ver detalles" onClick={() => openModal('viewAuditDetail', log)}><span className="hidden md:inline">Detalles</span></Button>
            </DataCell>
        </DataRow>
    );
});

const EMPTY_ARRAY = [];

const AuditView = ({ openModal }) => {
    const storeAuditLog = useStaff(state => state.auditLog);
    const auditLog = storeAuditLog || EMPTY_ARRAY;
    const fetchAuditLogs = useStaff(state => state.fetchAuditLogs);
    const sinLeer = useStaff(state => !!state.auditLogError);

    // 👇 NUEVO: Traemos empleados y creamos un diccionario rápido de fotos
    const employees = useStaff(state => state.employees) || EMPTY_ARRAY;
    const employeePhotoMap = useMemo(() => {
        const map = {};
        employees.forEach(e => {
            const pic = e.photo || e.photo_url;
            if (e.id && pic) map[e.id] = pic;
        });
        return map;
    }, [employees]);

    const [rawSearchTerm, setRawSearchTerm, debouncedSearchTerm] = useBusqueda();
    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [actionFilter, setActionFilter] = useState('ALL');

    /* Con fecha o acción elegida, la lista sale de la BASE y no de las 1000
     * entradas que tiene el store. Antes se filtraba en el navegador sobre
     * esas 1000 —día y medio de 33,812— y **un tope se aplica antes del
     * filtro**: un rango anterior salía vacío sin aviso, y el CSV traía a lo
     * sumo esas mil (2026-10-21). `clave` ata la respuesta al filtro que la
     * pidió, para que una respuesta lenta no pise a una más nueva. */
    const filtraEnLaBase = !!(startDate || endDate || actionFilter !== 'ALL');
    const claveDelRango = `${actionFilter}|${startDate}|${endDate}`;
    const [delRango, setDelRango] = useState(null);
    useEffect(() => {
        if (!filtraEnLaBase) return undefined;
        let vigente = true;
        (async () => {
            const filas = [];
            for (let desdeFila = 0; desdeFila < TOPE_DEL_RANGO; desdeFila += POR_VUELTA) {
                const { data, error } = await fetchBitacoraPagina({
                    accion: actionFilter, desde: startDate, hasta: endDate, desdeFila, limite: POR_VUELTA,
                });
                if (!vigente) return;
                if (error) { setDelRango({ clave: claveDelRango, filas, topado: false, error }); return; }
                filas.push(...(data || []));
                if (!data || data.length < POR_VUELTA) { setDelRango({ clave: claveDelRango, filas, topado: false, error: null }); return; }
            }
            setDelRango({ clave: claveDelRango, filas, topado: true, error: null });
        })();
        return () => { vigente = false; };
    }, [filtraEnLaBase, claveDelRango, actionFilter, startDate, endDate]);
    const rango = filtraEnLaBase && delRango?.clave === claveDelRango ? delRango : null;
    const cargandoRango = filtraEnLaBase && !rango;

    const [sortConfig, setSortConfig] = useState({ key: 'created_at', direction: 'desc' });
    const [currentPage, setCurrentPage] = useState(1);
    // 25 y no 15: es el primer valor de `PAGE_SIZE_OPTIONS`, la escala del
    // canónico. Con 15 el selector de tamaño quedaba sin opción que coincidiera
    // y se veía vacío — un tamaño de página propio por vista es justo la
    // divergencia que `TablePagination` vino a cerrar.
    const [itemsPerPage, setItemsPerPage] = useState(25);
    const [isLive, setIsLive] = useState(false);
    const [isExporting, setIsExporting] = useState(false);

    // Acá vivía un `isDatePickerOpen` con su listener global de Escape. Era
    // mecanismo fingido: cerrar ese estado no cerraba el calendario, porque el
    // calendario es dueño de su propio abierto/cerrado — `onOpenChange` solo
    // avisa. Se fue con los datepickers al cuerpo.

    useEffect(() => {
        // 🚨 FIX: Disparamos el fetch SIEMPRE al montar la vista para asegurar datos frescos de Supabase, ignorando la caché local.
        fetchAuditLogs();

        let interval;
        if (isLive) {
            // Sólo con la pestaña a la vista (2026-12-21): oculta, nadie mira el resultado.
            interval = setInterval(() => { if (document.visibilityState === 'visible') fetchAuditLogs(); }, 10000);
        }

        return () => {
            if (interval) clearInterval(interval);
        };
    }, [isLive, fetchAuditLogs]); // 🚨 IMPORTANTE: Eliminamos auditLog.length de las dependencias.


    useEffect(() => { setCurrentPage(1); }, [debouncedSearchTerm, startDate, endDate, actionFilter]); // eslint-disable-line react-hooks/set-state-in-effect -- resetea paginación al cambiar filtros

    const handleSort = useCallback((key) => {
        setSortConfig(prev => ({
            key,
            direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
        }));
    }, []);

    const clearFilters = useCallback(() => {
        setRawSearchTerm('');
        setStartDate(''); setEndDate(''); setActionFilter('ALL');
    }, [setRawSearchTerm]);

    const processedLogsBase = useMemo(
        () => {
            const fuente = filtraEnLaBase ? (rango?.filas || EMPTY_ARRAY) : auditLog;
            return Array.isArray(fuente) ? filtrarBitacora(fuente, { accion: actionFilter, desde: startDate, hasta: endDate }) : [];
        },
        [filtraEnLaBase, rango, auditLog, actionFilter, startDate, endDate]);

    const { results: processedLogs, isFuzzy: isLogSearchFuzzy } = useMemo(() => {
        const base = ordenarBitacora(processedLogsBase, sortConfig);
        if (!debouncedSearchTerm.trim()) return { results: base, isFuzzy: false };
        return smartFilter(debouncedSearchTerm, base, log => [log.user_name, log.action, log.branch_name, log.device_name]);
    }, [processedLogsBase, debouncedSearchTerm, sortConfig]);

    // Columnas y filas: núcleo (`bitacora`), las mismas de la app. Por el
    // canónico `exportCsv`: el URI `data:` armado con `encodeURI` no codifica
    // `#`, así que el archivo se cortaba en el primer `#` de un detalle; y esa
    // descarga no quedaba anotada como egreso.
    const exportToCSV = useCallback(() => {
        setIsExporting(true);
        try {
            exportCsv(COLUMNAS_CSV_BITACORA, filasCsvDeBitacora(processedLogs, hora12ConSegundos),
                `auditoria_completa_${hoySV()}.csv`, 'auditview');
        } catch (e) {
            useToastStore.getState().showToast('No se pudo descargar', mensajeAmigable(e), 'error');
        }
        setTimeout(() => setIsExporting(false), 600);
    }, [processedLogs]);

    const totalItems = processedLogs.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;

    const paginatedLogs = useMemo(() => {
        const startIndex = (currentPage - 1) * itemsPerPage;
        return processedLogs.slice(startIndex, startIndex + itemsPerPage);
    }, [processedLogs, currentPage, itemsPerPage]);


// D3.9 (2026-07-27): barra reescrita a mano → canónico.
// El "selector de acciones" era una píldora que se expandía EN LÍNEA en una fila
// de 5 opciones, colapsando el resto de la barra: un tercer estado propio, y un
// dropdown escrito a mano — justo lo que la regla del proyecto prohíbe
// (feedback_liquid_select: nunca un dropdown nuevo). Con 5 opciones eso es un
// LiquidSelect, que es lo que ya usan Facturación y Monitor en su barra. Al
// cambiarlo desaparece el tercer estado y la vista queda como las otras doce.
//
// §17 (v2.99.1): los tres filtros que vivían acá —acciones y el rango de
// fechas— bajaron al CUERPO. El header es de las pestañas y el buscador; acá
// solo quedan las dos ACCIONES de la vista, que antes eran `<button>` crudos
// dentro de la tabla, cada uno con su propio relleno, su glow y su forma.
const filtersContent = (
    <ViewTabBar
        searchValue={rawSearchTerm}
        onSearchChange={setRawSearchTerm}
        placeholder="Buscar por usuario, acción o detalle..."
    />
);

// Las acciones de la vista viven en la píldora del cuerpo (§17). "En vivo" es
// un interruptor, no un disparador: lleva `activo` para que emita `aria-pressed`
// y para que en el teléfono el botón del clúster se vea encendido.
const accionesAuditoria = [
    {
        key: 'vivo',
        icon: isLive ? Radio : Power,
        label: isLive ? 'En vivo' : 'En vivo (apagado)',
        // El rótulo del clúster no lleva el estado: ya lo dicen el color y el
        // ícono, y "(off)" hace que la etiqueta cambie de ancho al prenderse.
        rotulo: 'En vivo',
        tone: isLive ? 'danger' : 'brand',
        variant: isLive ? 'primary' : 'quiet',
        activo: isLive,
        principal: false,
        onClick: () => setIsLive(!isLive),
    },
    {
        key: 'exportar',
        icon: isExporting ? Check : Download,
        label: isExporting ? 'Listo' : 'Exportar',
        tone: isExporting ? 'success' : 'brand',
        disabled: processedLogs.length === 0 || isExporting,
        onClick: exportToCSV,
    },
];

// ── Cuerpo: la barra de filtros (§17) ────────────────────────────────────
// Orden de ranuras: entidad (acción) → tiempo (rango). No hay ámbito acá: la
// auditoría es del sistema entero, no de una sucursal.
const filtrosCuerpo = (
    <FilterBar
        onClear={clearFilters}
        activeCount={[actionFilter !== 'ALL', !!startDate, !!endDate].filter(Boolean).length}
        acciones={accionesAuditoria}
    >
        <FilterBar.Section active={actionFilter !== 'ALL'} onClear={() => setActionFilter('ALL')} label="acción">
            <div className="w-[170px]">
                <LiquidSelect
                    value={actionFilter}
                    onChange={val => setActionFilter(val || 'ALL')}
                    options={ACTION_OPTIONS}
                    icon={ListFilter}
                    placeholder="Acciones"
                    compact bare clearable={false}
                />
            </div>
        </FilterBar.Section>

        <FilterBar.Section active={!!startDate || !!endDate}
            onClear={() => { setStartDate(''); setEndDate(''); }} label="fecha">
            <div className="flex items-center gap-1">
                <LiquidDatePicker compact shortcuts value={startDate} onChange={setStartDate} />
                <span className="text-content-3 font-bold mx-0.5">-</span>
                <LiquidDatePicker compact shortcuts value={endDate} onChange={setEndDate} />
            </div>
        </FilterBar.Section>
    </FilterBar>
);
    return (
        <GlassViewLayout
            icon={ShieldCheck}
            title="Auditoría de sistema"
            liveIndicator={isLive}
            filtersContent={filtersContent}
        >
            {/* Cuenta a la izquierda, barra de filtros a la derecha (§17) */}
            <div className="px-4 md:px-8 py-4 bg-surface-card border-b border-border-card flex justify-between items-center gap-4 flex-wrap">
                <div className="flex items-center gap-2 text-caption md:text-label font-black uppercase text-content-2 tracking-widest">
                    <Hash size={12} className="text-brand-text md:w-3 md:h-3" />
                    {totalItems} <span className="hidden sm:inline">Registros</span>
                </div>
                {filtrosCuerpo}
            </div>

            {/* Fuera de la tabla: adentro contaban como filas y «Sin registros» no salía nunca. */}
            {!filtraEnLaBase && sinLeer && (
                <Notice variant="danger" icon={AlertCircle} className="mt-3"
                    action={<Button size="sm" variant="secondary" onClick={() => fetchAuditLogs()}>Volver a intentar</Button>}>
                    {auditLog.length ? 'No se pudo leer lo más reciente. Lo que ves puede estar atrasado.' : 'No se pudo leer la bitácora.'}
                </Notice>
            )}
            {!filtraEnLaBase && auditLog.length >= 1000 && (
                <Notice variant="info" icon={Info} className="mt-3">
                    Se ven las 1,000 entradas más recientes. Para ver anteriores, elige un rango de fechas.
                </Notice>
            )}
            {cargandoRango && (
                <Notice variant="info" icon={Clock} className="mt-3">Buscando en toda la bitácora…</Notice>
            )}
            {rango?.error && (
                <Notice variant="danger" icon={AlertCircle} className="mt-3">
                    No se pudo leer todo el rango: faltan entradas. Vuelve a intentarlo.
                </Notice>
            )}
            {rango?.topado && (
                <Notice variant="warning" icon={AlertTriangle} className="mt-3">
                    Se muestran las {TOPE_DEL_RANGO.toLocaleString('es-SV')} entradas más recientes del rango. Acota las fechas para ver el resto.
                </Notice>
            )}
            {isLogSearchFuzzy && debouncedSearchTerm && (
                <Notice variant="warning" icon={Search} className="mt-3">
                Resultados similares para &ldquo;{debouncedSearchTerm}&rdquo;. No hay coincidencias exactas.
            </Notice>
            )}

            <DataTable
                columns={[
                    { key: 'created_at', label: 'Origen / Hora', sortable: true },
                    { key: 'user_name',  label: 'Usuario',       sortable: true },
                    { key: 'action',     label: 'Acción',        sortable: true },
                    { key: 'details',    label: 'Detalles',      align: 'right' },
                ]}
                sortKey={sortConfig.key}
                sortDir={sortConfig.direction}
                onSort={handleSort}
                loading={cargandoRango}
                error={filtraEnLaBase ? !!rango?.error : sinLeer && !auditLog.length}
                empty={{
                    icon: ListFilter,
                    message: 'Sin registros',
                    subtext: 'Limpia los filtros o cambia la búsqueda.',
                    action: { label: 'Limpiar filtros', onClick: clearFilters },
                }}
                // §17.2 — la paginación NUNCA se escribe a mano. Esta era tres
                // islas separadas por `justify-between`, con "Pág 1 de 52" pero
                // sin decir cuántos registros se están viendo, y en móvil se
                // partía en dos filas. El canónico dice el RANGO (`1–15 de 320`),
                // que responde "dónde estoy" y "cuánto hay" a la vez.
                footer={totalItems > 0 ? (
                    <TablePagination
                        page={currentPage}
                        totalPages={totalPages}
                        onPageChange={setCurrentPage}
                        pageSize={itemsPerPage}
                        onPageSizeChange={val => { setItemsPerPage(Number(val)); setCurrentPage(1); }}
                        total={totalItems}
                        unit="registros"
                    />
                ) : null}
            >
                {paginatedLogs.map((log) => {
                    const foundPhoto = employeePhotoMap[log.user_id] || employeePhotoMap[log.target_id];
                    return (
                        <AuditRow key={log.id} log={log} openModal={openModal} userPhoto={foundPhoto} />
                    );
                })}
            </DataTable>
        </GlassViewLayout>
    );
};

export default AuditView;