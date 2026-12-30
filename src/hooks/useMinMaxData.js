// Bloque 6.C (continuación) — hook de estado/fetch extraído de TabMinMax.jsx.
// Extracción mecánica: mismos nombres, misma lógica, sin cambios de
// comportamiento. Única desviación no textual: los 2 fetchers de tooltip de
// Bodega (antes duplicados inline en el JSX) y `_openBodegaEdit` se
// consolidan aquí en `openBodegaTooltip`/`closeBodegaTooltip`/`openBodegaEdit`.
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { signPhotosDeep } from '../utils/storageFiles';
import { planDeGuardadoMinMax, planDePonerEnCeroMinMax, planDeRestaurarMinMax } from '../utils/minmaxGuardar';
import { useStaffStore as useStaff } from '../store/staffStore';
import { useToastStore } from '../store/toastStore';
import { smartFilter } from '../utils/searchUtils';
import { hasDispatchRisk, parParaLaRegla } from '../utils/minmaxTabla';
import { ERP_ORDEN as ERP_ORDER } from '../constants/erp';
import { ACCIONES_DEL_HISTORIAL_MINMAX, ALERTA_ETIQUETA, ESTADOS_DE_STOCK, ESTADOS_DE_AJUSTE } from '../constants/minmax';
import { calcularMinMaxDeSala, calcularMinMaxDeTodasLasSalas, descartarBorradorDeFila, descartarBorradoresDeMinMax, effectiveMinMaxPair, fetchAjustesManuales, fetchAnalisisDeStock, fetchAuditLogsForProduct, fetchCostoEstimadoDelBorrador, fetchEmployeeByEmail, fetchEmployeesBasic, fetchResumenDeCostoDelInventario, fetchResumenDelProductoPorSala, fetchStockConfig, fetchStockParams, fetchStockParamsUpdates, ponerEnCeroProductoEnTodasLasSalas, publicarMinMax, updateStockParams, updateStockParamsBulk, upsertStockParams, upsertStockParamsBulk, upsertStockParamsReturning } from '../data/stockParams';
import { fetchSolicitudesDeProducto } from '../data/minmaxRequests';

// Warns (but does NOT block) when a saved value is 4× above or 4× below the calculated reference.
import { mensajeAmigable } from '../utils/errorMessages';
import { usuarioDeLaSesion } from '../data/auth';
const warnIfOutrageous = (field, numVal, row) => {
    if (!numVal || numVal <= 0 || !row) return;
    const calcRef = field === 'min' ? (row.calc_min ?? 0) : (row.calc_max ?? 0);
    if (calcRef <= 0) return;
    const label = field === 'min' ? 'MIN' : 'MAX';
    if (numVal > calcRef * 4) {
        const mult = Math.round(numVal / calcRef);
        useToastStore.getState().showToast(
            row.product_name || 'Producto',
            `${label} ${numVal} es ${mult}× el calculado (${calcRef}). Verifica que sea correcto.`,
            'info'
        );
    } else if (numVal * 4 < calcRef) {
        const mult = Math.round(calcRef / numVal);
        useToastStore.getState().showToast(
            row.product_name || 'Producto',
            `${label} ${numVal} está ${mult}× por debajo del calculado (${calcRef}). Verifica que sea correcto.`,
            'info'
        );
    }
};

// `estadoAjuste` y el filtro de la sala viven en el núcleo (`revisionDeSala`):
// la app del teléfono revisa la sala con las mismas reglas.
import { estadoAjuste, filaPasaFiltros, cuentaADescartar, motivoDeSaltoDelCalculo, mensajeDePublicacion, nombreDeSala, nombreParaGuardar, ordenarFilasDeMinMax, filasParaOcultar } from '../utils/revisionDeSala';
import { visibilidad } from '@plataforma/cicloDeVida';
export { estadoAjuste };

const SIN_EXTRAS = [];
const SIN_MARCAS = new Set();

export function useMinMaxData({ searchTerm = '', lockedErpId, extras = SIN_EXTRAS }) {
    const [selectedErp,  setSelectedErp]  = useState(lockedErpId ?? 5);
    const nombreDe = useCallback((erp) => nombreDeSala(erp, extras), [extras]);
    const nombreDeRef = useRef(nombreDe);
    useEffect(() => { nombreDeRef.current = nombreDe; }, [nombreDe]);
    // `salaDeMas`: la elegida, si es una de más. `extra`: la misma mientras no
    // se recalcula; después se comporta como cualquier otra.
    const salaDeMas = extras.find((e) => e.erp === selectedErp) || null;
    const extra = salaDeMas?.etapa === 'normal' ? null : salaDeMas;
    const porAgregar = useMemo(() => new Set(extra?.por_agregar || []), [extra]);
    const [filterAgregar, setFilterAgregar] = useState(false);
    // Las filas marcadas para quitarlas juntas.
    const [marcadas, setMarcadas] = useState(SIN_MARCAS);
    const marcar = useCallback((id) => setMarcadas((prev) => { const n = new Set(prev); if (!n.delete(id)) n.add(id); return n; }), []);
    const desmarcar = useCallback(() => setMarcadas(SIN_MARCAS), []);

    useEffect(() => { if (lockedErpId) setSelectedErp(lockedErpId); }, [lockedErpId]);
    const [filterAbc,    setFilterAbc]    = useState('all');
    const [filterXyz,    setFilterXyz]    = useState('all');
    const [filterAlert,  setFilterAlert]  = useState('all');
    const [data,         setData]         = useState([]);
    const [costSummary,  setCostSummary]  = useState(null);
    const [draftCost,    setDraftCost]    = useState(null);
    const [loading,      setLoading]      = useState(false);
    const [noCargo, setNoCargo] = useState(false);
    const [calculating,  setCalculating]  = useState(false);
    const [calcMode,     setCalcMode]     = useState('single'); // 'single' | 'all'
    const [calcProgress, setCalcProgress] = useState(null); // { current, total, name }
    const [expandedId,   setExpandedId]   = useState(null);
    const [zoomPhoto,    setZoomPhoto]    = useState(null);
    const [configOpen,   setConfigOpen]   = useState(false);
    const [labsOpen,     setLabsOpen]     = useState(false);
    const [sortBy,       setSortBy]       = useState('laboratorio');
    const [sortDir,      setSortDir]      = useState('asc');
    const [page,         setPage]         = useState(1);
    const [pageSize,     setPageSize]     = useState(25);
    const [publishing,   setPublishing]   = useState(false);
    const [filterDraft,       setFilterDraft]       = useState(false);
    const [filterSparse,      setFilterSparse]      = useState(false);
    const [filterDispatchRisk, setFilterDispatchRisk] = useState(false);
    const [hidingIds,         setHidingIds]         = useState(new Set());
    const [filterChangesOnly, setFilterChangesOnly] = useState(false);
    const [filterAjuste,      setFilterAjuste]      = useState('all');   // all | en_conflicto | volvio_a_moverse | respetado | any
    const [motivoRow,         setMotivoRow]         = useState(null);
    const [guardandoMotivo,   setGuardandoMotivo]   = useState(false);
    const [filterHidden,      setFilterHidden]      = useState(false);
    const [hiddenIds,       setHiddenIds]       = useState(new Set());
    const publishTimer     = useRef(null);
    const skipBlurSave     = useRef(false);
    const [publishConfirm,  setPublishConfirm]  = useState({
        open: false, ids: null, count: 0, modo: 'todos',
        idsTodos: [], idsSinAjuste: [], ajustadas: 0, ajustePor: null, ajusteAt: null,
    });
    const [discardConfirm,  setDiscardConfirm]  = useState(false);
    const [zeroAllConfirm,  setZeroAllConfirm]  = useState({ open: false, row: null });
    const [calcularConfirm, setCalcularConfirm] = useState({ open: false, mode: null });
    // La sala no se deja recalcular con borradores pendientes: en vez de sólo
    // negarse, se le ofrece descartarlos y recalcular en un paso.
    const [descartarYCalcular, setDescartarYCalcular] = useState(false);
    const [discardRowConfirm, setDiscardRowConfirm] = useState({ open: false, row: null });
    const [zeroOutConfirm,  setZeroOutConfirm]  = useState({ open: false, row: null, pendingCell: null, pendingPair: null });
    const [discardingAll,  setDiscardingAll]  = useState(false);
    const [hideFilteredConfirm, setHideFilteredConfirm] = useState(/** @type {boolean | 'marcadas'} */ (false));
    const [hidingFiltered,      setHidingFiltered]      = useState(false);
    const [analysisConfig, setAnalysisConfig] = useState({ analysis_days: 180, approaching_pct: 20 });
    const analysisConfigRef = useRef({ analysis_days: 180, approaching_pct: 20 });
    useEffect(() => { analysisConfigRef.current = analysisConfig; }, [analysisConfig]);

    // Cleanup publish timer on unmount
    useEffect(() => () => clearTimeout(publishTimer.current), []);

    // hiddenIds se carga desde is_hidden en get_stock_analysis al hacer loadData
    const [configChanged,   setConfigChanged]   = useState(false);
    const [inlineDraftEdit, setInlineDraftEdit] = useState(null); // { productId, sucursalId, field:'min'|'max', value, error? }
    const [toast,           setToast]           = useState(null); // { message, type }
    const [currentEmployee, setCurrentEmployee] = useState(null);
    const [historyRow,      setHistoryRow]      = useState(null);
    const [historyLogs,     setHistoryLogs]     = useState([]);
    const [historySolicitudes, setHistorySolicitudes] = useState([]);
    // La fila cuyo MAX no alcanza la regla de despacho, mientras se mira su
    // detalle. Vive acá y no en el JSX porque este hook es donde está TODO el
    // estado de la vista — `TabMinMax.jsx` quedó sólo con el render.
    const [reglaRow,       setReglaRow]       = useState(null);
    const [aplicandoRegla, setAplicandoRegla] = useState(false);
    const [historyLoading,  setHistoryLoading]  = useState(false);
    const [empPhotoMap,     setEmpPhotoMap]     = useState({});
    const [bodegaTooltip,   setBodegaTooltip]   = useState(null); // { productId, pending:[{erp_sucursal_id,draft_min,draft_max}], rect }
    const tooltipCancelRef = useRef(null); // cancela async in-flight si el mouse se va antes de que resuelva
    const loadRef = useRef(0);

    // F3.2 — get_inventory_cost_summary + get_draft_cost_estimate se disparaban
    // las DOS en cada celda guardada: ~200 ms de base de datos por edición, y
    // editando con el teclado (Enter salta de fila) eso es una ráfaga. Los dos
    // recalculan un total de la SUCURSAL, así que solo importa el último: se
    // debouncean. El tiempo se elige para que el total ya esté actualizado
    // cuando alguien deja de teclear y mira el encabezado.
    const costTimer = useRef(null);
    const refreshCosts = useCallback((sucursalId) => {
        if (costTimer.current) clearTimeout(costTimer.current);
        costTimer.current = setTimeout(() => {
            costTimer.current = null;
            Promise.all([
                fetchResumenDeCostoDelInventario({ p_erp_sucursal_id: sucursalId }),
                fetchCostoEstimadoDelBorrador({ p_erp_sucursal_id: sucursalId }),
            ]).then(([{ data: cost }, { data: draft }]) => {
                if (cost)  setCostSummary(cost);
                if (draft) setDraftCost(draft);
            });
        }, 900);
    }, []);

    useEffect(() => () => { if (costTimer.current) clearTimeout(costTimer.current); }, []);

    useEffect(() => {
        // La cuenta atrás se queda hasta el final: sin aviso no hay cómo cancelarla.
        if (!toast || toast.action) return;
        const t = setTimeout(() => setToast(null), 4500);
        return () => clearTimeout(t);
    }, [toast]);

    useEffect(() => {
        usuarioDeLaSesion().then((user) => {
            if (!user?.email) return;
            fetchEmployeeByEmail(user.email)
                .then(async ({ data: emp }) => { if (emp) { await signPhotosDeep(emp); setCurrentEmployee(emp); } });
        });
    }, []);

    const toggleExpand = useCallback((id) => {
        setExpandedId(prev => prev === id ? null : id);
    }, []);

    const loadData = useCallback(async (erpId) => {
        const rid = ++loadRef.current;
        setNoCargo(false);
        setLoading(true); setInlineDraftEdit(null); setExpandedId(null);
        try {
            // Una sola llamada JSON (Patrón C): el patrón anterior de count +
            // chunks con .range() RE-EJECUTABA get_stock_analysis una vez por
            // chunk — ~6 ejecuciones por load. El wrapper devuelve todo de un
            // solo, sin el cap de 1000 filas (json_agg, no jsonb_agg: 0.4s vs
            // 1.9s server-side por el spill a disco del jsonb de 4.6MB).
            // Los ajustes a mano van aparte del RPC grande: agregarle columnas
            // obliga a recrearlo entero (cambia el tipo de retorno) y es la
            // consulta más pesada de la vista. Son pocas filas y las cubre
            // `idx_psp_manual_at`.
            const [rowsRes, costRes, draftRes, cfgRes, ajustesRes] = await Promise.all([
                fetchAnalisisDeStock({ p_erp_sucursal_id: erpId }),
                fetchResumenDeCostoDelInventario({ p_erp_sucursal_id: erpId }),
                fetchCostoEstimadoDelBorrador({ p_erp_sucursal_id: erpId }),
                fetchStockConfig(),
                fetchAjustesManuales(erpId),
            ]);
            if (rowsRes.error) throw rowsRes.error;
            if (costRes.error) throw costRes.error;
            // `null` = no se pudo leer. Sin los ajustes a mano, al publicar no se
            // avisaría cuáles puso una persona. Igual que la app.
            if (ajustesRes?.data == null) throw new Error('No se pudieron leer los ajustes a mano. Intenta de nuevo.');
            if (rid !== loadRef.current) return;
            const ajustes = new Map(ajustesRes.data.map(a => [a.erp_product_id, a]));
            const mapped = (rowsRes.data || []).map(r => {
                const a = ajustes.get(r.erp_product_id);
                return {
                    ...r,
                    _erp_sucursal_id: erpId,
                    _manual_at:     a?.manual_at     ?? null,
                    _manual_por:    a?.manual_por    ?? null,
                    _manual_motivo: a?.manual_motivo ?? null,
                    _manual_nota:   a?.manual_nota   ?? null,
                    _manual_cliente_unidades: a?.manual_cliente_unidades ?? null,
                    _manual_cliente_dias:     a?.manual_cliente_dias     ?? null,
                    // Lo que FRENA a la publicación y al recálculo: una solicitud
                    // aprobada. `manual_at` sólo dice que alguien tocó la fila —
                    // corregir un borrador durante la revisión del mes es trabajo
                    // de ese ciclo, no una excepción permanente.
                    _ajuste_solicitud_id: a?.ajuste_solicitud_id ?? null,
                };
            });
            setData(mapped);
            setHiddenIds(new Set(mapped.filter(r => r.is_hidden).map(r => r.erp_product_id)));
            setCostSummary(costRes.data  || null);
            setDraftCost(draftRes.data   || null);
            if (cfgRes.data) setAnalysisConfig(cfgRes.data);
        } catch (e) {
            // Y sin filas: al cambiar de sucursal quedaban las de la anterior.
            if (rid === loadRef.current) { setNoCargo(true); setData([]); setCostSummary(null); setDraftCost(null); }
            if (rid === loadRef.current) useToastStore.getState().showToast(nombreDeRef.current(erpId) ?? 'Mín/Máx', mensajeAmigable(e), 'error');
        } finally {
            if (rid === loadRef.current) setLoading(false);
        }
    }, []);

    // Lo marcado que un filtro dejó fuera no se ve: no se puede quitar a ciegas.
    useEffect(() => { setMarcadas(SIN_MARCAS); }, [filterAbc, filterXyz, filterAlert, filterDraft, filterSparse, filterChangesOnly,
        filterHidden, filterAgregar, filterAjuste, filterDispatchRisk, searchTerm]);
    useEffect(() => { loadData(selectedErp); setFilterChangesOnly(false); setFilterDraft(false); setFilterSparse(false); setFilterAgregar(false); setMarcadas(SIN_MARCAS); }, [selectedErp, loadData]);

    // Sync de bodega: actualización quirúrgica de la fila inline cuando otro
    // usuario/el trigger escribe bodega. No recarga toda la tabla — solo
    // parchea el producto afectado en el estado local (preserva scroll y
    // cualquier edición en curso en otras filas).
    //
    // Antes era postgres_changes (push instantáneo) — se cambió a polling
    // por `updated_at` (Bloque 4.3): product_stock_params concentraba el
    // 99.8% del costo de decode de WAL de toda la publicación realtime
    // (~25% del CPU de la DB), y esta era su única suscripción real en todo
    // el proyecto (verificado: ningún otro archivo se conecta a este canal).
    // El polling solo trae LAS FILAS QUE CAMBIARON desde la última consulta
    // (`updated_at > cursor`, con índice por erp_sucursal_id) y les aplica
    // el mismo parche de arriba — el usuario nota como máximo POLL_MS de
    // demora en vez de instantáneo, pero el mecanismo de actualización es
    // idéntico (no full-reload).
    useEffect(() => {
        if (selectedErp !== 6) return;
        // 5 s → 30 s (2026-12-21, a pedido del usuario), y sólo a la vista.
        const POLL_MS = 30_000;
        let cancelled = false;
        let cursor = new Date().toISOString();
        let cursorProductId = 0; // keyset: (updated_at, erp_product_id) — ver fetchStockParamsUpdates (B-1)

        const poll = async () => {
            const { data: rows, error } = await fetchStockParamsUpdates(6, cursor, cursorProductId);
            if (cancelled || error || !rows?.length) return;
            const last = rows[rows.length - 1];
            cursor = last.updated_at;
            cursorProductId = last.erp_product_id;

            const apMult = 1 + (analysisConfigRef.current.approaching_pct ?? 20) / 100;
            const byId = new Map(rows.map(u => [u.erp_product_id, u]));
            setData(prev => prev.map(row => {
                const u = byId.get(row.erp_product_id);
                if (!u) return row;
                const pubMin  = u.min_units  ?? 0;
                const pubMax  = u.max_units  ?? 0;
                const efPar   = effectiveMinMaxPair(u);
                const effMin  = efPar.min ?? 0;
                const effMax  = efPar.max ?? 0;
                const hasManual = u.manual_min !== null || u.manual_max !== null;
                const stock = Number(row.current_stock ?? 0);
                const alertStatus =
                    stock === 0                         ? 'out_of_stock' :
                    stock < effMin                      ? 'below_min'    :
                    stock < effMin * apMult             ? 'approaching'  :
                    effMax > 0 && stock > effMax        ? 'overstocked'  : 'ok';
                return { ...row, effective_min: effMin, effective_max: effMax,
                    pub_min: pubMin, pub_max: pubMax, has_manual: hasManual,
                    draft_status: u.draft_status ?? 'none',
                    draft_min: u.draft_min ?? null, draft_max: u.draft_max ?? null,
                    alert_status: alertStatus };
            }));
        };

        const timer = setInterval(() => { if (visibilidad() === 'visible') poll(); }, POLL_MS);
        return () => { cancelled = true; clearInterval(timer); };
    }, [selectedErp]);

    // El timeout tiene consejo propio (recalcular de a una sucursal), así que se
    // resuelve acá; todo lo demás baja al traductor canónico, que nunca deja
    // pasar el texto crudo de Postgres.
    const fmtCalcError = err => {
        const crudo = typeof err === 'string' ? err : (err?.message || '');
        if (/timeout|canceling statement/i.test(crudo))
            return 'El cálculo tardó demasiado. Intenta recalcular por sucursal en vez de todas a la vez.';
        return mensajeAmigable(err, 'No se pudo calcular. Intenta de nuevo.');
    };

    // `calculate_stock_params` no lanza cuando se niega: devuelve `skipped` con
    // su motivo. Sin mirarlo, la sala con borradores pendientes salía en verde
    // con «0 borradores generados» y nada se había recalculado.
    const motivoDeSalto = motivoDeSaltoDelCalculo;


    const handleRecalcular = async () => {
        const wasPublished = hasPublishedData;
        setCalculating(true); setCalcMode('single'); setConfigChanged(false);
        try {
            const { data: res, error: e } = await calcularMinMaxDeSala({ p_erp_sucursal_id: selectedErp });
            if (e) throw e;
            const salto = motivoDeSalto(res);
            if (salto) {
                setConfigChanged(true);  // la configuración nueva sigue sin aplicarse
                if (res.reason === 'branch_has_pending_drafts') setDescartarYCalcular(true);
                else useToastStore.getState().showToast(nombreDe(selectedErp), salto, 'error');
                return;
            }
            useToastStore.getState().showToast(nombreDe(selectedErp), `${(/** @type {{ rows?: number } | null} */ (res)?.rows ?? 0).toLocaleString('es-SV')} borradores generados`, 'success');
            await loadData(selectedErp);
            if (wasPublished) { setFilterChangesOnly(true); setFilterDraft(false); }
        } catch (e) { useToastStore.getState().showToast(nombreDe(selectedErp), fmtCalcError(e), 'error'); }
        finally { setCalculating(false); }
    };

    // Descarta los borradores de la sala y recalcula. Dos llamadas y no una
    // función nueva en la base: el descarte es el mismo `discard_stock_drafts`
    // del botón «Descartar todo», con su misma bitácora.
    const handleDescartarYRecalcular = async () => {
        setDescartarYCalcular(false);
        setCalculating(true); setCalcMode('single');
        const { data: count, error: e } = await descartarBorradoresDeMinMax({ p_erp_sucursal_id: selectedErp });
        if (e) {
            setCalculating(false);
            useToastStore.getState().showToast(nombreDe(selectedErp), `Error al descartar: ${mensajeAmigable(e)}`, 'error');
            return;
        }
        useStaff.getState().appendAuditLog('MINMAX_DISCARD_ALL', String(selectedErp), {
            sucursal: nombreParaGuardar(selectedErp), sucursal_id: selectedErp, count, motivo: 'recalcular',
        });
        await handleRecalcular();
    };

    const handleRecalcularAll = async () => {
        const wasPublished = hasPublishedData;
        setCalculating(true); setCalcMode('all'); setConfigChanged(false);
        const ids = ERP_ORDER.filter(id => id !== 6); // Bodega se actualiza sola vía trigger + publish_stock_params
        // El recorrido sala por sala: núcleo, el mismo que usa la app.
        const r = await calcularMinMaxDeTodasLasSalas(ids,
            (current, total, id) => setCalcProgress({ current, total, name: nombreDe(id) }));
        const totalRows = r.filas;
        const failed = r.fallidas.map(id => nombreDe(id));
        const saltadas = r.saltadas.map(id => nombreDe(id));
        setCalcProgress(null);
        if (failed.length > 0 || saltadas.length > 0) {
            const partes = [];
            if (saltadas.length > 0) partes.push(`Con borradores sin revisar (no se recalcularon): ${saltadas.join(', ')}`);
            if (failed.length > 0) partes.push(`Error en: ${failed.join(', ')}`);
            useToastStore.getState().showToast('Calcular', partes.join('. '), 'error');
        } else {
            useToastStore.getState().showToast('Todas las sucursales', `${totalRows.toLocaleString('es-SV')} borradores generados`, 'success');
        }
        await loadData(selectedErp);
        if (wasPublished) { setFilterChangesOnly(true); setFilterDraft(false); }
        setCalculating(false);
    };

    const {
        hasPublishedData, draftCount, sparseCount, changesCount,
        bodegaPendingCount, dispatchRiskCount,
        stats, ajusteStats, ajusteCount,
        criticalACount,
    } = useMemo(() => {
        const statCounts = Object.fromEntries(ESTADOS_DE_STOCK.map(s => [s.key, 0]));
        const ajusteCounts = Object.fromEntries(ESTADOS_DE_AJUSTE.map(a => [a.key, 0]));
        let ajustadas = 0;
        let hasPublished = false, drafts = 0, sparse = 0, changes = 0, bPending = 0, dispatchRisk = 0;
        let firstCalc = null, firstDraftCalc = null;
        let critA = 0, critAOut = 0, critABelow = 0;
        for (const r of data) {
            // Los ocultos nunca aparecen en la tabla filtrada (filteredBase los excluye
            // incondicionalmente) — si se cuentan acá, el badge "N borradores" queda
            // desincronizado del filtro "Solo borradores" (ej. "1 borrador" pero 0 resultados).
            if (r.is_hidden) continue;
            if (r.published_by != null) hasPublished = true;
            if (r.draft_status === 'pending') {
                if (r._erp_sucursal_id === 6) {
                    bPending++;
                } else {
                    drafts++;
                    if (r.draft_min !== r.effective_min || r.draft_max !== r.effective_max) changes++;
                }
            }
            if (r.draft_status === 'sparse_data') sparse++;
            if (r.alert_status in statCounts) statCounts[r.alert_status]++;
            const est = estadoAjuste(r);
            if (est) { ajustadas++; ajusteCounts[est]++; }
            if (hasDispatchRisk(parParaLaRegla(r, r._erp_sucursal_id === 6).max, r.dispatch_pres_factor, r.dispatch_multiplo)) dispatchRisk++;
            if (!firstCalc && r.calculated_at && !r.is_dead_stock) firstCalc = r.calculated_at;
            if (!firstDraftCalc && r.draft_status === 'pending' && r.draft_calculated_at) firstDraftCalc = r.draft_calculated_at;
            if (r.abc_class === 'A') {
                if (r.alert_status === 'out_of_stock' || r.alert_status === 'below_min') critA++;
                if (r.alert_status === 'out_of_stock') critAOut++;
                if (r.alert_status === 'below_min') critABelow++;
            }
        }
        return {
            hasPublishedData: hasPublished,
            draftCount: drafts, sparseCount: sparse, changesCount: changes,
            bodegaPendingCount: bPending, dispatchRiskCount: dispatchRisk,
            stats: statCounts,
            ajusteStats: ajusteCounts, ajusteCount: ajustadas,
            lastCalcAt: firstCalc, lastDraftCalcAt: firstDraftCalc,
            criticalACount: critA, criticalAOut: critAOut, criticalABelow: critABelow,
        };
    }, [data]);

    const calcAlertStatus = (stock, effMin, effMax) => {
        const s  = Number(stock ?? 0);
        const mn = Number(effMin ?? 0);
        const mx = Number(effMax ?? 0);
        if (s === 0) return 'out_of_stock';
        if (mn > 0 && s < mn) return 'below_min';
        const mult = 1 + (analysisConfigRef.current.approaching_pct ?? 20) / 100;
        if (mn > 0 && s < mn * mult) return 'approaching';
        if (mx > 0 && s > mx) return 'overstocked';
        return 'ok';
    };

    const zeroOutRow = useCallback(async (row) => {
        // Qué se escribe lo decide el núcleo (`planDePonerEnCeroMinMax`), la
        // misma regla que usa la revisión de la sala en el teléfono.
        const plan = planDePonerEnCeroMinMax({ row, productId: row.erp_product_id, sucursalId: row._erp_sucursal_id, hayPublicado: hasPublishedData });
        const { error: e } = await upsertStockParams(plan.payload);
        if (!e) {
            setData(prev => prev.map(r =>
                r.erp_product_id === row.erp_product_id && r._erp_sucursal_id === row._erp_sucursal_id
                    ? (plan.tipo === 'vivo' ? { ...r, effective_min: 0, effective_max: 0 } : { ...r, draft_min: 0, draft_max: 0, draft_status: 'pending' }) : r
            ));
        }
        useStaff.getState().appendAuditLog(plan.accion, String(row.erp_product_id), { ...plan.detalle, product: row.product_name });
    }, [hasPublishedData]);

    const handleZeroAllBranches = useCallback(async (row, { motivo, nota }) => {
        // Ya no hace falta pedir el usuario: la RPC resuelve published_by con
        // auth.email() (F4.2), asi que este getUser() era un round-trip para nada.
        // El porqué es obligatorio (2026-09-28): la RPC lo guarda en la fila y
        // acá va también a la bitácora, que es lo que lee el historial.
        const { error } = await ponerEnCeroProductoEnTodasLasSalas({
            p_erp_product_id: row.erp_product_id,
            p_motivo: motivo,
            p_nota: nota,
        });
        if (error) {
            useToastStore.getState().showToast(row.product_name, mensajeAmigable(error), 'error');
            return false;
        }
        const ahora = new Date().toISOString();
        setData(prev => prev.map(r =>
            r.erp_product_id === row.erp_product_id
                ? { ...r, min_units: 0, max_units: 0, draft_min: null, draft_max: null, draft_status: 'none', has_manual: false, effective_min: 0, effective_max: 0,
                    _manual_motivo: motivo, _manual_nota: nota, _manual_at: ahora, _manual_cliente_unidades: null, _manual_cliente_dias: null }
                : r
        ));
        useToastStore.getState().showToast(row.product_name, 'Quedó en 0 en todas las sucursales', 'success');
        useStaff.getState().appendAuditLog('MINMAX_ZERO_ALL_BRANCHES', String(row.erp_product_id), {
            field: 'min+max', product: row.product_name,
            new_min: 0, new_max: 0,
            motivo, nota,
        });
        return true;
    }, []);

    const saveDraftCell = useCallback(async (edit, opts = {}) => {
        if (!edit) return;
        const numVal = edit.value === '' ? null : parseInt(edit.value, 10);
        if (Number.isNaN(numVal) && edit.value !== '') { setInlineDraftEdit(null); return; }
        const targetRow = data.find(r => r.erp_product_id === edit.productId && r._erp_sucursal_id === edit.sucursalId);

        // Confirmar si el valor pasa de >0 a 0 en producto clase A/B (salvo que ya fue confirmado)
        if (!opts.confirmed && numVal === 0) {
            const cls = targetRow?.draft_abc_class || targetRow?.abc_class;
            const curVal = edit.field === 'min'
                ? (targetRow?.draft_min ?? targetRow?.effective_min ?? 0)
                : (targetRow?.draft_max ?? targetRow?.effective_max ?? 0);
            if ((cls === 'A' || cls === 'B') && curVal > 0) {
                setInlineDraftEdit(null);
                setZeroOutConfirm({ open: true, row: targetRow, pendingCell: edit, pendingPair: null });
                return;
            }
        }
        const rowHasDraft  = targetRow?.draft_status === 'pending';
        const rowIsSparse  = targetRow?.draft_status === 'sparse_data';
        const saveLive = hasPublishedData && !rowHasDraft && !rowIsSparse;

        setInlineDraftEdit(null);

        // Bodega: siempre guarda en manual_min/manual_max (los draft son auto-gestionados por el trigger)
        if (targetRow?._erp_sucursal_id === 6) {
            const currentEffective = edit.field === 'min' ? (targetRow?.effective_min ?? 0) : (targetRow?.effective_max ?? 0);
            if (numVal === currentEffective) return; // Valor sin cambio — evita marcar como manual innecesariamente
            // Segunda línea de defensa: re-valida el floor (edit.bodegaPubMin/Max viene del fetch fresco de openBodegaEdit)
            const floor = edit.field === 'min' ? (edit.bodegaPubMin ?? targetRow?.pub_min ?? 0) : (edit.bodegaPubMax ?? targetRow?.pub_max ?? 0);
            if (floor > 0 && numVal < floor) {
                useToastStore.getState().showToast(targetRow?.product_name || 'Producto',
                    `El ${edit.field === 'min' ? 'Mín' : 'Máx'} de Bodega no puede ser menor que la suma de las sucursales (${floor.toLocaleString('es-SV')})`, 'error');
                return;
            }
            const col    = edit.field === 'min' ? 'manual_min' : 'manual_max';
            const effCol = edit.field === 'min' ? 'effective_min' : 'effective_max';
            // Modelo aditivo: guardar el DELTA (excedente sobre el sum de sucursales).
            // effective = sum + delta. Si no hay excedente (numVal === floor), delta = null.
            const delta = numVal - floor;
            const deltaToStore = delta > 0 ? delta : null;
            // F2.6: `.select()` de vuelta para poder registrar el delta que NO se
            // editó. get_stock_analysis no devuelve manual_min/manual_max, así que
            // el `targetRow?.manual_min` de abajo era SIEMPRE undefined y el log
            // guardaba null en la mitad no tocada del par.
            const { data: guardada, error: e } = await upsertStockParamsReturning(
                { erp_product_id: edit.productId, erp_sucursal_id: 6, [col]: deltaToStore, updated_at: new Date().toISOString() },
                'manual_min, manual_max, min_units, max_units'
            );
            if (e) { useToastStore.getState().showToast(targetRow?.product_name || 'Producto', mensajeAmigable(e), 'error'); return; }
            const newMinEff = edit.field === 'min' ? (numVal ?? 0) : (targetRow?.effective_min ?? 0);
            const newMaxEff = edit.field === 'max' ? (numVal ?? 0) : (targetRow?.effective_max ?? 0);
            setData(prev => prev.map(r => {
                if (r.erp_product_id !== edit.productId || r._erp_sucursal_id !== 6) return r;
                return { ...r, [effCol]: numVal ?? 0, has_manual: deltaToStore !== null, alert_status: calcAlertStatus(r.current_stock, newMinEff, newMaxEff) };
            }));
            // Historial: siempre MIN+MAX juntos (estado completo, no el campo suelto) —
            // así una entrada sola alcanza para reconstruir el antes/después real.
            useStaff.getState().appendAuditLog('MINMAX_BODEGA_MANUAL_OVERRIDE', String(edit.productId), {
                field: 'min+max', product: targetRow?.product_name, sucursal_id: 6,
                old_min: targetRow?.effective_min ?? 0, old_max: targetRow?.effective_max ?? 0,
                new_min: newMinEff, new_max: newMaxEff,
                delta_min: edit.field === 'min' ? deltaToStore : (guardada?.manual_min ?? null),
                delta_max: edit.field === 'max' ? deltaToStore : (guardada?.manual_max ?? null),
                pub_sum_min: edit.field === 'min' ? floor : (guardada?.min_units ?? targetRow?.pub_min ?? 0),
                pub_sum_max: edit.field === 'max' ? floor : (guardada?.max_units ?? targetRow?.pub_max ?? 0),
            });
            return;
        }

        if (saveLive) {
            const col    = edit.field === 'min' ? 'min_units'    : 'max_units';
            const effCol = edit.field === 'min' ? 'effective_min' : 'effective_max';
            const newMin = edit.field === 'min' ? numVal : (targetRow?.effective_min ?? null);
            const newMax = edit.field === 'max' ? numVal : (targetRow?.effective_max ?? null);
            setData(prev => prev.map(r => {
                if (r.erp_product_id !== edit.productId || r._erp_sucursal_id !== edit.sucursalId) return r;
                return { ...r, [effCol]: numVal, draft_status: 'none', alert_status: calcAlertStatus(r.current_stock, newMin, newMax) };
            }));
            const { error: e } = await upsertStockParams(
                { erp_product_id: edit.productId, erp_sucursal_id: edit.sucursalId, [col]: numVal, draft_status: 'none', draft_min: null, draft_max: null, updated_at: new Date().toISOString() }
            );
            if (e) {
                setData(prev => prev.map(r => r.erp_product_id === edit.productId && r._erp_sucursal_id === edit.sucursalId ? targetRow : r));
                useToastStore.getState().showToast(targetRow?.product_name || 'Producto', mensajeAmigable(e), 'error');
                return;
            }
            refreshCosts(edit.sucursalId);
            useStaff.getState().appendAuditLog('MINMAX_LIVE_EDIT', String(edit.productId), {
                field: 'min+max', product: targetRow?.product_name, sucursal_id: edit.sucursalId,
                old_min: targetRow?.effective_min ?? 0, old_max: targetRow?.effective_max ?? 0,
                new_min: newMin ?? 0, new_max: newMax ?? 0,
            });
            warnIfOutrageous(edit.field, numVal, targetRow);
        } else {
            const col = edit.field === 'min' ? 'draft_min' : 'draft_max';
            const newMin = edit.field === 'min' ? numVal : (targetRow?.draft_min ?? targetRow?.effective_min ?? null);
            const newMax = edit.field === 'max' ? numVal : (targetRow?.draft_max ?? targetRow?.effective_max ?? null);
            setData(prev => prev.map(r => {
                if (r.erp_product_id !== edit.productId || r._erp_sucursal_id !== edit.sucursalId) return r;
                return { ...r, [col]: numVal, draft_status: 'pending', alert_status: calcAlertStatus(r.current_stock, newMin, newMax) };
            }));
            const { error: e } = await upsertStockParams(
                { erp_product_id: edit.productId, erp_sucursal_id: edit.sucursalId, [col]: numVal, draft_status: 'pending', updated_at: new Date().toISOString() }
            );
            if (e) {
                setData(prev => prev.map(r => r.erp_product_id === edit.productId && r._erp_sucursal_id === edit.sucursalId ? targetRow : r));
                useToastStore.getState().showToast(targetRow?.product_name || 'Producto', mensajeAmigable(e), 'error');
                return;
            }
            refreshCosts(edit.sucursalId);
            useStaff.getState().appendAuditLog('MINMAX_DRAFT_EDIT', String(edit.productId), {
                field: 'min+max', product: targetRow?.product_name, sucursal_id: edit.sucursalId,
                old_min: targetRow?.draft_min ?? targetRow?.effective_min ?? 0,
                old_max: targetRow?.draft_max ?? targetRow?.effective_max ?? 0,
                new_min: newMin ?? 0, new_max: newMax ?? 0,
            });
            warnIfOutrageous(edit.field, numVal, targetRow);
        }
    }, [data, hasPublishedData, refreshCosts]);

    // Guarda MIN y MAX en una sola llamada a la BD (par atómico).
    const saveDraftPair = useCallback(async (productId, sucursalId, minValue, maxValue, productName, opts = {}) => {
        const targetRow = data.find(r => r.erp_product_id === productId && r._erp_sucursal_id === sucursalId);
        // La decisión —Bodega, en vivo o borrador— y lo que se escribe salen del
        // núcleo (`utils/minmaxGuardar`), la misma función que usa la app.
        const plan = planDeGuardadoMinMax({
            row: targetRow, productId, sucursalId, min: minValue, max: maxValue,
            hayPublicado: hasPublishedData, confirmado: !!opts.confirmed,
        });
        if (plan.sinCambio) return;
        if (plan.error) {
            if (plan.error !== 'Escribe números enteros.') useToastStore.getState().showToast(productName || 'Producto', plan.error, 'error');
            return;
        }
        if (plan.confirmarCero) {
            setZeroOutConfirm({ open: true, row: targetRow, pendingCell: null, pendingPair: [productId, sucursalId, minValue, maxValue, productName] });
            return;
        }
        const { minNum, maxNum } = plan;

        if (plan.tipo === 'bodega') {
            const { error: e } = await upsertStockParams(plan.payload);
            if (e) { useToastStore.getState().showToast(productName || 'Producto', mensajeAmigable(e), 'error'); return; }
            setData(prev => prev.map(r => {
                if (r.erp_product_id !== productId || r._erp_sucursal_id !== 6) return r;
                return { ...r, effective_min: minNum ?? 0, effective_max: maxNum ?? 0, has_manual: plan.payload.manual_min !== null || plan.payload.manual_max !== null, alert_status: calcAlertStatus(r.current_stock, minNum, maxNum) };
            }));
            useStaff.getState().appendAuditLog(plan.accion, String(productId), { ...plan.detalle, product: productName });
            return;
        }

        const saveLive = plan.tipo === 'vivo';
        setData(prev => prev.map(r => {
            if (r.erp_product_id !== productId || r._erp_sucursal_id !== sucursalId) return r;
            return saveLive
                ? { ...r, effective_min: minNum, effective_max: maxNum, draft_status: 'none', alert_status: calcAlertStatus(r.current_stock, minNum, maxNum) }
                : { ...r, draft_min: minNum, draft_max: maxNum, draft_status: 'pending', alert_status: calcAlertStatus(r.current_stock, minNum, maxNum) };
        }));
        const { error: e } = await upsertStockParams(plan.payload);
        if (e) {
            setData(prev => prev.map(r => r.erp_product_id === productId && r._erp_sucursal_id === sucursalId ? targetRow : r));
            useToastStore.getState().showToast(productName || 'Producto', mensajeAmigable(e), 'error'); return;
        }
        refreshCosts(sucursalId);
        useStaff.getState().appendAuditLog(plan.accion, String(productId), { ...plan.detalle, product: productName });
        warnIfOutrageous('min', minNum, targetRow);
        warnIfOutrageous('max', maxNum, targetRow);
    }, [data, hasPublishedData, refreshCosts]);

    // Las tres escrituras de ocultar/desocultar miran su `error`: antes la
    // pantalla cambiaba, anotaba en la bitácora y avisaba «Ocultó N» aunque la
    // base no hubiera guardado nada (2026-10-21).
    const unhideProduct = useCallback(async (productId) => {
        const { error: e } = await updateStockParams(productId, selectedErp, { is_hidden: false, updated_at: new Date().toISOString() });
        if (e) { useToastStore.getState().showToast('No se pudo mostrar el producto', mensajeAmigable(e), 'error'); return; }
        setHiddenIds(prev => { const n = new Set(prev); n.delete(productId); return n; });
        setData(prev => prev.map(r => r.erp_product_id === productId ? { ...r, is_hidden: false } : r));
        useStaff.getState().appendAuditLog('MINMAX_UNHIDE', String(productId), { sucursal_id: selectedErp });
    }, [selectedErp]);

    const unhideAll = useCallback(async () => {
        const ids = [...hiddenIds];
        if (!ids.length) return;
        const { error: e } = await updateStockParamsBulk(ids, selectedErp, { is_hidden: false, updated_at: new Date().toISOString() });
        if (e) { useToastStore.getState().showToast('No se pudieron mostrar', mensajeAmigable(e), 'error'); return; }
        setHiddenIds(new Set());
        setData(prev => prev.map(r => ids.includes(r.erp_product_id) ? { ...r, is_hidden: false } : r));
        setFilterHidden(false);
        useStaff.getState().appendAuditLog('MINMAX_UNHIDE_ALL', 'batch', { count: ids.length, sucursal_id: selectedErp });
    }, [hiddenIds, selectedErp]);

    const resetToCalc = useCallback(async (row) => {
        // Bodega: "Restaurar" significa limpiar el override manual → vuelve a Σ sucursales automáticamente
        // Qué se escribe lo decide el núcleo (`planDeRestaurarMinMax`), la misma
        // regla que usa la ficha del teléfono.
        const plan = planDeRestaurarMinMax({ row, productId: row.erp_product_id, sucursalId: row._erp_sucursal_id, hayPublicado: hasPublishedData });
        if (plan.sinCambio) return;
        if (plan.tipo === 'bodega') {
            const { error: e } = await updateStockParams(row.erp_product_id, 6, plan.patch);
            if (e) { useToastStore.getState().showToast(row.product_name, `Error: ${mensajeAmigable(e)}`, 'error'); return; }
            // Re-leer desde DB: pub_min local puede ser stale si sucursales publicaron después del último fetch
            const { data: fresh } = await fetchStockParams(row.erp_product_id, 6, 'min_units, max_units, draft_min, draft_max, draft_status');
            const newEff    = fresh?.min_units ?? fresh?.draft_min ?? 0;
            const newEffMax = fresh?.max_units ?? fresh?.draft_max ?? 0;
            setData(prev => prev.map(r => {
                if (r.erp_product_id !== row.erp_product_id || r._erp_sucursal_id !== 6) return r;
                return { ...r,
                    effective_min: newEff, effective_max: newEffMax,
                    has_manual: false,
                    pub_min: Math.max(fresh?.min_units ?? 0, fresh?.draft_min ?? 0), pub_max: Math.max(fresh?.max_units ?? 0, fresh?.draft_max ?? 0),
                    draft_min: fresh?.draft_min ?? null, draft_max: fresh?.draft_max ?? null,
                    draft_status: fresh?.draft_status ?? 'none',
                    alert_status: calcAlertStatus(r.current_stock, newEff, newEffMax),
                };
            }));
            useToastStore.getState().showToast(row.product_name, 'Se quitó el manual. Bodega vuelve a la suma de las sucursales', 'success');
            useStaff.getState().appendAuditLog('MINMAX_BODEGA_RESET_MANUAL', String(row.erp_product_id), {
                field: 'min+max', product: row.product_name, sucursal_id: 6,
                old_min: row.effective_min ?? 0, old_max: row.effective_max ?? 0,
                new_min: newEff, new_max: newEffMax,
                restored_min: newEff, restored_max: newEffMax,
            });
            return;
        }
        if (plan.tipo === 'limpiar') {
            // Sin valores calculados: limpia borrador y manual dejando -- (null)
            const { error: e } = await updateStockParams(row.erp_product_id, row._erp_sucursal_id, plan.patch);
            if (e) { useToastStore.getState().showToast(row.product_name, `Error: ${mensajeAmigable(e)}`, 'error'); return; }
            setData(prev => prev.map(r =>
                r.erp_product_id === row.erp_product_id && r._erp_sucursal_id === row._erp_sucursal_id
                    ? { ...r, draft_min: null, draft_max: null, draft_status: 'none', manual_min: null, manual_max: null, has_manual: false, effective_min: null, effective_max: null, alert_status: calcAlertStatus(r.current_stock, null, null) } : r
            ));
            useToastStore.getState().showToast(row.product_name, 'Valores limpiados a —', 'success');
            useStaff.getState().appendAuditLog('MINMAX_RESET_CLEAR', String(row.erp_product_id), {
                field: 'min+max', product: row.product_name, sucursal_id: row._erp_sucursal_id,
                old_min: row.draft_min ?? row.effective_min ?? 0, old_max: row.draft_max ?? row.effective_max ?? 0,
                new_min: null, new_max: null,
            });
            return;
        }
        const cMin = plan.min;
        const cMax = plan.max;
        const saveLive = plan.tipo === 'vivo';
        const { error: e } = await upsertStockParams(plan.payload);
        if (e) { useToastStore.getState().showToast(row.product_name, `Error al restaurar: ${mensajeAmigable(e)}`, 'error'); return; }
        setData(prev => prev.map(r => {
            if (r.erp_product_id !== row.erp_product_id || r._erp_sucursal_id !== row._erp_sucursal_id) return r;
            const newAlert = calcAlertStatus(r.current_stock, cMin, cMax);
            return saveLive
                ? { ...r, effective_min: cMin, effective_max: cMax, has_manual: false, alert_status: newAlert }
                : { ...r, draft_min: cMin, draft_max: cMax, draft_status: 'pending', alert_status: newAlert };
        }));
        useToastStore.getState().showToast(row.product_name, `Restaurado a Mín ${cMin} / Máx ${cMax} (calculado)`, 'success');
        useStaff.getState().appendAuditLog('MINMAX_RESET_CALC', String(row.erp_product_id), {
            field: 'min+max', product: row.product_name, sucursal_id: row._erp_sucursal_id, mode: saveLive ? 'live' : 'draft',
            old_min: saveLive ? (row.effective_min ?? 0) : (row.draft_min ?? row.effective_min ?? 0),
            old_max: saveLive ? (row.effective_max ?? 0) : (row.draft_max ?? row.effective_max ?? 0),
            new_min: cMin, new_max: cMax,
            calc_min: cMin, calc_max: cMax,
        });
    }, [hasPublishedData]);

    // Descarta el borrador de un producto individual: revierte draft al valor publicado actual.
    const discardDraft = useCallback(async (row) => {
        // La escritura: núcleo (`descartarBorradorDeFila`), la misma de la app.
        const { min: revertMin, max: revertMax, error: e } = await descartarBorradorDeFila(row);
        if (e) { useToastStore.getState().showToast(row.product_name, `Error: ${mensajeAmigable(e)}`, 'error'); return; }
        setData(prev => prev.map(r =>
            r.erp_product_id === row.erp_product_id && r._erp_sucursal_id === row._erp_sucursal_id
                ? { ...r, draft_min: revertMin, draft_max: revertMax, draft_status: 'none' } : r
        ));
        useStaff.getState().appendAuditLog('MINMAX_DISCARD_DRAFT', String(row.erp_product_id), {
            field: 'min+max', product: row.product_name, sucursal_id: row._erp_sucursal_id,
            old_min: row.draft_min ?? 0, old_max: row.draft_max ?? 0,
            new_min: revertMin, new_max: revertMax,
        });
    }, []);

    /**
     * Qué se lleva «Descartar», contado ACÁ y no después.
     *
     * `discard_stock_drafts` limpia `draft_status IN ('pending','sparse_data')`,
     * o sea DOS cosas: los borradores que la pantalla lista, y las filas de
     * «datos escasos» —productos con una o dos ventas en seis meses, que no
     * aparecen en esa lista y tienen su propio filtro—. El diálogo prometía 38
     * y el aviso volvía con 735, que es como se lee un botón que hizo algo que
     * nadie pidió (reportado el 2026-09-04: «ese aviso me asustó»).
     *
     * Los ocultos entran igual: el RPC no los filtra, así que contarlos afuera
     * dejaría un resto sin explicar.
     */
    const aDescartar = useMemo(() => cuentaADescartar(data, selectedErp), [data, selectedErp]);

    // Descarta todos los borradores de la sucursal actual usando el RPC discard_stock_drafts.
    const handleDiscardAll = useCallback(async () => {
        setDiscardingAll(true);
        const { data: count, error: e } = await descartarBorradoresDeMinMax({ p_erp_sucursal_id: selectedErp });
        setDiscardingAll(false);
        setDiscardConfirm(false);
        if (e) { useToastStore.getState().showToast(nombreDe(selectedErp), `Error al descartar: ${mensajeAmigable(e)}`, 'error'); return; }
        const total = count ?? 0;
        // El desglose sólo se afirma si CUADRA con lo que el servidor dice haber
        // tocado. Si no cuadra —otra sesión publicó en el medio, un recálculo
        // entró recién— se informa el total a secas: un desglose que no suma
        // sería la misma sorpresa con más palabras.
        const cuadra = aDescartar.total === total && aDescartar.sinDatos > 0;
        useToastStore.getState().showToast(
            nombreDe(selectedErp),
            cuadra
                ? `Se descartaron ${aDescartar.borradores.toLocaleString('es-SV')} borradores · y ${aDescartar.sinDatos.toLocaleString('es-SV')} productos sin ventas para calcular, que vuelven solos`
                : `Se descartaron ${total.toLocaleString('es-SV')} borradores`,
            cuadra ? 'info' : 'success',
        );
        useStaff.getState().appendAuditLog('MINMAX_DISCARD_ALL', String(selectedErp), {
            sucursal: nombreParaGuardar(selectedErp), sucursal_id: selectedErp, count,
            borradores: aDescartar.borradores, sin_datos: aDescartar.sinDatos,
        });
        await loadData(selectedErp);
    }, [selectedErp, loadData, aDescartar, nombreDe]);


    const openHistory = useCallback(async (row) => {
        setHistoryRow(row);
        setHistoryLogs([]);
        setHistoryLoading(true);
        // Toda acción que cambia MIN/MAX de este producto — incluye Bodega manual,
        // ediciones desde Pedidos y los "0 en todas las salas" (que no llevan sucursal_id propio
        // porque tocan TODAS las sucursales a la vez, por eso van con .or() aparte).
        // La bitácora de la aprobación trae quién pidió y quién decidió, pero NO
        // el motivo que se escribió al pedir: ese vive en la solicitud, y se
        // cruza por `request_id`. Sin él, la única respuesta a «¿por qué este
        // número?» era el `title` del badge, que en un teléfono no existe.
        const [{ data: logs }, { data: emps }, { data: sols }] = await Promise.all([
            fetchAuditLogsForProduct(ACCIONES_DEL_HISTORIAL_MINMAX, row.erp_product_id, row._erp_sucursal_id),
            fetchEmployeesBasic(),
            fetchSolicitudesDeProducto(row.erp_product_id, row._erp_sucursal_id),
        ]);
        /* El índice de personas, por las TRES claves con las que aparece una
         * firma. El mapa lleva la ficha entera y no sólo la foto: sin `id`,
         * `AvatarConEstado` no puede pintar el aro de estado.
         *
         * Tres claves porque la misma persona se nombra distinto según de
         * dónde salga la firma (medido el 2026-09-04):
         *
         *   employees.name                → «EDWIN ALEXANDER NUNEZ JOYA»
         *   audit_logs.user_name          → «EDWIN NUÑEZ» (lo que se escribió ese día)
         *   product_stock_params.manual_por → «edwin.nunez@farmalasa.app» (auth.email(): el usuario más el dominio)
         *
         * Un índice por nombre acertaba en una de las tres, y el modo de falla es
         * el de siempre: no hay error, sale la inicial en un círculo y el nombre
         * crudo. Se ve como si esa persona no tuviera foto cargada.
         *
         * El `id` es la clave BUENA —`audit_logs.user_id` es el id del empleado,
         * verificado— y las otras dos son la red para lo que sólo trae texto.
         */
        const photoMap = {};
        await signPhotosDeep(emps || []);
        (emps || []).forEach(e => {
            [e.id, e.name, e.username].forEach(k => {
                if (k) photoMap[String(k).trim().toLowerCase()] = e;
            });
        });
        setHistoryLogs(logs || []);
        setHistorySolicitudes(sols || []);
        setEmpPhotoMap(photoMap);
        setHistoryLoading(false);
    }, []);

    /**
     * Guarda el porqué de un ajuste. `manual_at` y `manual_por` NO se mandan
     * desde acá: los pone el trigger con el dato de la sesión, así que quien
     * edita no puede firmar en nombre de otro.
     *
     * La base puede rechazar «ya no rota» a quien no decide sobre todas las
     * salas. Ese rechazo se muestra tal cual: es una regla, no un error.
     */
    const guardarMotivo = useCallback(async (patch) => {
        const row = motivoRow;
        if (!row) return;
        setGuardandoMotivo(true);
        try {
            const { error: e } = await updateStockParams(row.erp_product_id, row._erp_sucursal_id, {
                ...patch,
                updated_at: new Date().toISOString(),
            });
            if (e) throw e;
            setData(prev => prev.map(r =>
                (r.erp_product_id === row.erp_product_id && r._erp_sucursal_id === row._erp_sucursal_id)
                    ? {
                        ...r,
                        _manual_motivo: patch.manual_motivo,
                        _manual_nota:   patch.manual_nota,
                        _manual_cliente_unidades: patch.manual_cliente_unidades,
                        _manual_cliente_dias:     patch.manual_cliente_dias,
                        // Un motivo recién puesto marca la fila aunque nadie
                        // haya tocado el número — es lo que hace el trigger.
                        _manual_at: r._manual_at ?? (patch.manual_motivo ? new Date().toISOString() : null),
                    }
                    : r));
            useStaff.getState().appendAuditLog('MINMAX_MOTIVO_AJUSTE', String(row.erp_product_id), {
                product: row.product_name, sucursal_id: row._erp_sucursal_id,
                motivo: patch.manual_motivo, nota: patch.manual_nota,
                cliente_unidades: patch.manual_cliente_unidades, cliente_dias: patch.manual_cliente_dias,
            });
            setMotivoRow(null);
        } catch (e) {
            useToastStore.getState().showToast(row.product_name || 'Producto', mensajeAmigable(e), 'error');
        } finally {
            setGuardandoMotivo(false);
        }
    }, [motivoRow]);

    /**
     * Arma la confirmación de publicar CON lo que hay que saber antes de
     * decidir, no después.
     *
     * `publish_stock_params` tiene dos modos y la diferencia importa: el
     * barrido (sin ids) deja quieta toda fila con `manual_at`, y la publicación
     * dirigida a productos concretos sí la pisa —«porque alguien los eligió uno
     * por uno», dice su comentario—. Hasta hoy la pantalla mandaba siempre el
     * barrido y el resultado se enteraba en un toast: «Publicó 0 borradores ·
     * 38 sin tocar, las ajustó alguien a mano».
     *
     * Ese aviso además leía al revés lo que había pasado. `manual_at` marca
     * quién tocó el número VIGENTE, meses atrás; el borrador que se está
     * publicando lo puede haber tecleado una persona hace veinte minutos, y no
     * deja marca de ninguna clase. Medido en Salud 1 el 2026-09-02: alguien
     * editó 38 borradores a mano durante 45 minutos, apretó Publicar, y el
     * portal frenó los 38 nombrando «alguien» a quien estaba esperando.
     *
     * Así que el alcance se elige acá, viendo el número y el nombre.
     */
    const requestPublish = useCallback((ids = null) => {
        const soloEstos = ids ? new Set(ids) : null;
        // Mismo criterio que `draftCount` — ocultos fuera, Bodega aparte — para
        // que el título del diálogo no discuta con el badge del botón.
        const alcance = data.filter(r =>
            !r.is_hidden
            && r.draft_status === 'pending'
            && r._erp_sucursal_id !== 6
            && (!soloEstos || soloEstos.has(r.erp_product_id)));
        // Frenadas = las que el barrido NO va a tocar, que desde el 2026-09-04
        // son las SELLADAS: vinieron de una solicitud aprobada, o alguien
        // declaró un motivo. Contar `_manual_at` acá sobraba por mucho —de 416
        // filas frenadas, 365 eran la revisión del mes anterior— y hacía que el
        // diálogo pidiera decidir sobre algo que ya no está en juego.
        const ajustadas = alcance.filter(r => r._ajuste_solicitud_id || r._manual_motivo);
        const ultimo = ajustadas.reduce(
            (a, r) => (!a || String(r._manual_at) > String(a._manual_at) ? r : a), null);
        setPublishConfirm({
            open: true,
            ids: ids ?? null,
            count: alcance.length,
            modo: 'todos',
            idsTodos:     alcance.map(r => r.erp_product_id),
            idsSinAjuste: alcance.filter(r => !r._ajuste_solicitud_id && !r._manual_motivo).map(r => r.erp_product_id),
            ajustadas:    ajustadas.length,
            ajustePor:    ultimo?._manual_por ?? null,
            ajusteAt:     ultimo?._manual_at  ?? null,
        });
    }, [data]);

    /**
     * `dejadasAparte` son las que NO se mandaron porque quien publicó eligió
     * dejarlas. Viaja aparte de `omitidas_por_ajuste_manual` a propósito: la
     * base cuenta lo que ELLA frenó, y con ids explícitos no frena nada. Sin
     * este número, elegir «sólo las 9 sin ajuste» y ver «Publicó 9 productos»
     * no se distingue de que hubiera 9 nomás.
     */
    const handlePublish = useCallback(async (productIds = null, dejadasAparte = 0) => {
        setPublishing(true);
        try {
            const user = await usuarioDeLaSesion();
            const rpcParams = { p_erp_sucursal_id: selectedErp };   // sin p_published_by (F4.2: muerto)
            if (productIds) rpcParams.p_erp_product_ids = productIds;
            const { data: res, error: e } = await publicarMinMax(rpcParams);
            if (e) throw e;
            useStaff.getState().appendAuditLog('MINMAX_PUBLISH', String(selectedErp), {
                sucursal: nombreParaGuardar(selectedErp),
                sucursal_id: selectedErp,
                published_by: user?.email ?? null,
                published_count: res?.published,
                omitidas_por_ajuste_manual: res?.omitidas_por_ajuste_manual ?? 0,
                dejadas_aparte: dejadasAparte,
                scope: productIds ? 'selective' : 'all',
                product_ids: productIds ?? null,
            });
            await loadData(selectedErp);
            // Qué quedó quieto se DICE, y de quién fue la decisión: núcleo
            // (`mensajeDePublicacion`), el mismo texto que la app.
            const m = mensajeDePublicacion(res, dejadasAparte);
            useToastStore.getState().showToast(nombreDe(selectedErp), m.texto, m.aviso ? 'info' : 'success');
        } catch (e) { useToastStore.getState().showToast('Error al publicar', mensajeAmigable(e), 'error'); }
        finally { setPublishing(false); }
    }, [selectedErp, loadData, nombreDe]);

    const startDeferredPublish = useCallback((ids, count, dejadasAparte = 0) => {
        setPublishConfirm({
            open: false, ids: null, count: 0, modo: 'todos',
            idsTodos: [], idsSinAjuste: [], ajustadas: 0, ajustePor: null, ajusteAt: null,
        });
        const label = count === 1 ? 'borrador' : 'borradores';
        // Una sola cuenta a la vez: la de antes ya no tendría cómo cancelarse.
        clearTimeout(publishTimer.current);
        setToast({
            message: `Publicando ${count} ${label} en 5 s…`,
            type: 'info',
            action: {
                label: 'Cancelar',
                onClick: () => { clearTimeout(publishTimer.current); setToast({ message: 'Publicación cancelada', type: 'info' }); },
            },
        });
        publishTimer.current = setTimeout(async () => {
            setToast(null);
            await handlePublish(ids ?? undefined, dejadasAparte);
        }, 5000);
    }, [handlePublish]);

    // ── Derived ──────────────────────────────────────────────────────────────
    const hasActiveFilter = filterAbc !== 'all' || filterXyz !== 'all' || filterAlert !== 'all' || searchTerm !== '' || filterAgregar;
    const hasAnyFilter    = hasActiveFilter || filterDraft || filterSparse || filterChangesOnly || filterDispatchRisk || filterAjuste !== 'all';
    const clearAllFilters = useCallback(() => {
        setFilterAbc('all'); setFilterXyz('all'); setFilterAlert('all');
        setFilterDraft(false); setFilterSparse(false); setFilterChangesOnly(false); setFilterDispatchRisk(false);
        setFilterAjuste('all'); setFilterAgregar(false);
    }, []);
    const isBodega      = selectedErp === 6;
    const neverCalc     = data.length > 0 && data.filter(d => !d.is_catalog_only).every(d => d.is_dead_stock || d.alert_status === 'no_data');

    const filteredBase = useMemo(() => {
        // El predicado: núcleo (`filaPasaFiltros`), el mismo que usa la app.
        const f = {
            ocultos: hiddenIds, soloOcultos: filterHidden, soloSinDatos: filterSparse, soloBorradores: filterDraft,
            soloCambios: filterChangesOnly, riesgoDeDespacho: filterDispatchRisk, ajuste: filterAjuste,
            abc: filterAbc, xyz: filterXyz, alerta: filterAlert, hayBusqueda: !!searchTerm,
            porAgregar: filterAgregar ? porAgregar : null,
        };
        return data.filter(r => filaPasaFiltros(r, f));
    }, [data, filterAbc, filterXyz, filterAlert, searchTerm, filterDraft, filterSparse, filterChangesOnly, filterDispatchRisk, filterAjuste, hiddenIds, filterHidden, filterAgregar, porAgregar]);

    const { filtered, isSearchFuzzy, searchHiddenByFilter } = useMemo(() => {
        if (!searchTerm) return { filtered: filteredBase, isSearchFuzzy: false, searchHiddenByFilter: false };
        const { results, isFuzzy } = smartFilter(
            searchTerm, filteredBase,
            r => [r.product_name, r.laboratorio_nombre]
        );
        // Si 0 resultados Y hay filtro de categoría activo, verificar si existen fuera del filtro
        const hasCategoryFilter = filterAbc !== 'all' || filterXyz !== 'all' || filterAlert !== 'all';
        const hiddenByFilter = hasCategoryFilter && results.length === 0 &&
            smartFilter(searchTerm, data.filter(r => !hiddenIds.has(r.erp_product_id)), r => [r.product_name, r.laboratorio_nombre]).results.length > 0;
        return { filtered: results, isSearchFuzzy: isFuzzy, searchHiddenByFilter: hiddenByFilter };
    }, [filteredBase, searchTerm, filterAbc, filterXyz, filterAlert, data, hiddenIds]);

    const filteredDraftIds = useMemo(
        () => hasActiveFilter ? filtered.filter(r => r.draft_status === 'pending').map(r => r.erp_product_id) : [],
        [filtered, hasActiveFilter]
    );

    // 7A.6: bulk-hide de todo lo filtrado — botón en la toolbar con
    // ConfirmModal (mismo patrón que "Descartar"), ver hideFilteredConfirm.
    const idsAOcultar = useMemo(() => hideFilteredConfirm === 'marcadas' ? [...marcadas] : filtered.map(r => r.erp_product_id),
        [hideFilteredConfirm, marcadas, filtered]);
    const hideFiltered = useCallback(async () => {
        const ids = idsAOcultar;
        if (!ids.length) return;
        setHidingFiltered(true);
        try {
            // upsert en vez de update para que dead-stock products (sin fila en product_stock_params) también queden ocultos
            //
            // Oculto queda en -/- PUBLICADO, no en un borrador de 0/0. El borrador
            // era inalcanzable —la tabla no lista ocultos y el contador de borradores
            // los saltea a propósito (ver el `continue` de arriba)— así que quedaba
            // pendiente para siempre, y calculate_stock_params se salta la sucursal
            // ENTERA ante un solo pendiente: eso dejó el recálculo mensual sin correr
            // desde junio en las 6 sucursales.
            const { error: e } = await upsertStockParamsBulk(filasParaOcultar(ids, selectedErp));
            if (e) throw e;
            setHiddenIds(prev => { const n = new Set(prev); ids.forEach(id => n.add(id)); return n; });
            setData(prev => prev.map(r =>
                ids.includes(r.erp_product_id) && r._erp_sucursal_id === selectedErp
                    ? { ...r, is_hidden: true, min_units: null, max_units: null, draft_min: null, draft_max: null, draft_status: 'none' } : r
            ));
            setMarcadas(SIN_MARCAS);
            useStaff.getState().appendAuditLog('MINMAX_HIDE_FILTERED', 'batch', { count: ids.length, sucursal_id: selectedErp });
            useToastStore.getState().showToast(nombreDe(selectedErp), `Ocultó ${ids.length} producto${ids.length !== 1 ? 's' : ''}`, 'success');
        } catch (e) {
            useToastStore.getState().showToast('Error al ocultar', mensajeAmigable(e), 'error');
        } finally {
            setHidingFiltered(false);
            setHideFilteredConfirm(false);
        }
    }, [idsAOcultar, selectedErp, nombreDe]);
    const filterLabel = useMemo(() => {
        if (filterAgregar && filterAbc === 'all' && filterXyz === 'all' && filterAlert === 'all' && !searchTerm) return 'Por agregar';
        if (filterAbc !== 'all' && filterXyz === 'all' && filterAlert === 'all' && !searchTerm) return `Clase ${filterAbc}`;
        if (filterAlert !== 'all' && filterAbc === 'all' && filterXyz === 'all' && !searchTerm) return ALERTA_ETIQUETA[filterAlert] ?? filterAlert;
        if (searchTerm && filterAbc === 'all' && filterXyz === 'all' && filterAlert === 'all') return `"${searchTerm}"`;
        return 'Filtrados';
    }, [filterAbc, filterXyz, filterAlert, searchTerm, filterAgregar]);

    const handleSort = useCallback((key) => {
        setSortBy(prev => {
            if (prev === key) { setSortDir(d => d === 'asc' ? 'desc' : 'asc'); return prev; }
            setSortDir('asc');
            return key;
        });
        setPage(1);
    }, []);

    // El orden: núcleo (`ordenarFilasDeMinMax`), el mismo que usa la app.
    const sorted = useMemo(() => ordenarFilasDeMinMax(filtered, sortBy, sortDir), [filtered, sortBy, sortDir]);

    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    const pageRows   = sorted.slice((page - 1) * pageSize, page * pageSize);
    useEffect(() => { setPage(1); }, [filterAbc, filterXyz, filterAlert, searchTerm, sortBy, sortDir, selectedErp, filterDraft, filterSparse, filterDispatchRisk, filterAjuste, filterHidden, filterAgregar]);

    const erpOptions = [...new Set([...ERP_ORDER, ...extras.map(e => e.erp)])].map(id => ({ value: String(id), label: nombreDe(id) }));

    // `hideBelow` es la estrategia del portal para pantallas angostas (§32): la
    // tabla no se reflowea a tarjetas, deja caer columnas. Estas seis no
    // declaraban NINGUNA, así que la tabla pedía `minWidth: 860px` y en un
    // teléfono había que arrastrarla de lado: se veía el nombre del producto y
    // para leer su MIN/MAX —el dato de la vista— había que desplazar.
    //
    // Lo que queda en un teléfono es lo que la vista existe para contestar:
    // qué producto, cuánto MIN/MAX, y qué hacer con él.
    const COLS = [
        { key: 'product_name',  label: 'Producto',    align: 'left',   sortable: true, className: 'w-[30%]' },
        // `2xl`: a 1280 las seis columnas pedían 975px contra los 892 del marco y la
        // de **Acciones** —«Poner 0 · Restaurar · Más»— quedaba fuera. El laboratorio
        // ocupa el 18% del ancho, es contexto del producto y además tiene filtro
        // propio arriba; los botones de la fila no se alcanzaban de ninguna forma.
        { key: 'laboratorio',   label: 'Laboratorio', align: 'left',   sortable: true, className: 'w-[18%]', hideBelow: '2xl' },
        { key: 'abc_xyz',       label: 'Clase',       align: 'center', sortable: true, className: 'w-14',    hideBelow: 'sm' },
        { key: 'effective_min', label: 'Mín/Máx',     align: 'center', sortable: true, className: 'w-[150px]' },
        { key: 'presentacion',  label: 'Presentación', align: 'center', className: 'w-[130px]', hideBelow: 'md' },
        { key: 'acciones',      label: 'Acciones',    align: 'center', className: 'w-20' },
    ];

    // `glassStyle` era `background: rgba(255,255,255,.38)` — blanco FIJO, así
    // que en los dos temas oscuros estas superficies quedaban blancas. Y al ir
    // en `style` inline no lo veía el barrido de clases: solo lo pescó el gate
    // por el `rgba` crudo. Ahora el vidrio sale de `data-surface="card"`, que
    // sigue al tema; queda solo el radio.
    const glass = 'rounded-2xl';

    // ── Bodega: editar celda (consolidado — antes `_openBodegaEdit`, definida
    // inline dentro de cada fila renderizada en el JSX) ──────────────────────
    const openBodegaEdit = useCallback(async (row, field, isBodegaCtx) => {
        const hasDraft  = row.draft_status === 'pending';
        const dead      = row.is_dead_stock;
        const noHistory = row.alert_status === 'no_data';
        const { data: fresh } = await fetchStockParams(row.erp_product_id, 6, 'min_units, max_units, draft_min, draft_max');
        const freshFloorMin = Math.max(fresh?.min_units ?? 0, fresh?.draft_min ?? 0);
        const freshFloorMax = Math.max(fresh?.max_units ?? 0, fresh?.draft_max ?? 0);
        if (freshFloorMin !== (row.pub_min ?? 0) || freshFloorMax !== (row.pub_max ?? 0)) {
            setData(prev => prev.map(r =>
                r.erp_product_id === row.erp_product_id && r._erp_sucursal_id === 6
                    ? { ...r, pub_min: freshFloorMin, pub_max: freshFloorMax }
                    : r
            ));
        }
        const toastMsg = (freshFloorMin > 0 || freshFloorMax > 0)
            ? `Suma de las sucursales: Mín ${freshFloorMin.toLocaleString('es-SV')} · Máx ${freshFloorMax.toLocaleString('es-SV')}. Ingresa el total de bodega con el excedente.`
            : 'Las sucursales no tienen Mín/Máx. Ingresa el excedente que debe quedar en bodega.';
        useToastStore.getState().showToast('Bodega', toastMsg, 'info');
        setInlineDraftEdit({
            productId: row.erp_product_id, sucursalId: row._erp_sucursal_id,
            field,
            value: (hasDraft && !isBodegaCtx) ? String(field === 'min' ? (row.draft_min ?? '') : (row.draft_max ?? '')) : ((dead || noHistory) ? '' : String(field === 'min' ? (row.effective_min ?? '') : (row.effective_max ?? ''))),
            bodegaPubMin: freshFloorMin,
            bodegaPubMax: freshFloorMax,
        });
    }, []);

    // ── Bodega: tooltip de sucursales pendientes (consolidado — antes 2
    // bloques onMouseEnter idénticos, duplicados inline en el JSX) ──────────
    const openBodegaTooltip = useCallback(async (productId, rect) => {
        if (bodegaTooltip?.productId === productId) return;
        tooltipCancelRef.current?.();
        let cancelled = false;
        tooltipCancelRef.current = () => { cancelled = true; };
        const { data: branches, error: branchesErr } = await fetchResumenDelProductoPorSala({ p_erp_product_id: productId });
        if (cancelled) return;
        // Un tooltip vacío por error se lee como "no hay nada pendiente".
        if (branchesErr) console.error('[minmax] get_product_branch_summary', branchesErr.message);
        const pending = (branches || []).filter(b => b.erp_sucursal_id !== 6 && b.draft_status === 'pending' && !extras.some(e => e.erp === b.erp_sucursal_id && !['sinCalculo', 'normal'].includes(e.etapa)));
        setBodegaTooltip({ productId, pending, rect });
    }, [bodegaTooltip, extras]);

    const closeBodegaTooltip = useCallback(() => {
        tooltipCancelRef.current?.();
        setBodegaTooltip(null);
    }, []);

    return {
        selectedErp, setSelectedErp,
        filterAbc, setFilterAbc,
        filterXyz, setFilterXyz,
        filterAlert, setFilterAlert,
        data, setData,
        costSummary,
        draftCost,
        loading, noCargo,
        calculating,
        calcMode,
        calcProgress,
        expandedId, setExpandedId,
        zoomPhoto, setZoomPhoto,
        configOpen, setConfigOpen,
        labsOpen, setLabsOpen,
        sortBy, setSortBy,
        sortDir, setSortDir,
        page, setPage,
        pageSize, setPageSize,
        publishing,
        filterDraft, setFilterDraft,
        filterSparse, setFilterSparse,
        filterDispatchRisk, setFilterDispatchRisk,
        filterAjuste, setFilterAjuste, ajusteStats, ajusteCount,
        motivoRow, setMotivoRow, guardarMotivo, guardandoMotivo,
        hidingIds, setHidingIds,
        filterChangesOnly, setFilterChangesOnly,
        filterHidden, setFilterHidden,
        extra, salaDeMas, nombreDe, porAgregar, filterAgregar, setFilterAgregar, marcadas, marcar, desmarcar, idsAOcultar,
        hiddenIds, setHiddenIds,
        skipBlurSave,
        publishConfirm, setPublishConfirm,
        discardConfirm, setDiscardConfirm, aDescartar,
        zeroAllConfirm, setZeroAllConfirm,
        calcularConfirm, setCalcularConfirm,
        descartarYCalcular, setDescartarYCalcular,
        discardRowConfirm, setDiscardRowConfirm,
        zeroOutConfirm, setZeroOutConfirm,
        discardingAll,
        hideFilteredConfirm, setHideFilteredConfirm,
        hidingFiltered,
        analysisConfig,
        configChanged, setConfigChanged,
        inlineDraftEdit, setInlineDraftEdit,
        toast, setToast,
        currentEmployee,
        historyRow, setHistoryRow,
        historyLogs, historySolicitudes,
        reglaRow, setReglaRow, aplicandoRegla, setAplicandoRegla,
        historyLoading,
        empPhotoMap,
        bodegaTooltip,
        toggleExpand,
        loadData,
        handleRecalcular,
        handleRecalcularAll,
        handleDescartarYRecalcular,
        hasPublishedData, draftCount, sparseCount, changesCount, bodegaPendingCount, dispatchRiskCount, stats, criticalACount,
        zeroOutRow,
        handleZeroAllBranches,
        saveDraftCell,
        saveDraftPair,
        unhideProduct,
        unhideAll,
        resetToCalc,
        discardDraft,
        handleDiscardAll,
        openHistory,
        requestPublish,
        startDeferredPublish,
        hasActiveFilter, hasAnyFilter, clearAllFilters, isBodega, neverCalc,
        filtered, isSearchFuzzy, searchHiddenByFilter,
        filteredDraftIds,
        hideFiltered,
        filterLabel,
        handleSort,
        sorted,
        totalPages, pageRows,
        erpOptions,
        COLS,
        glass,
        openBodegaEdit,
        openBodegaTooltip,
        closeBodegaTooltip,
    };
}
