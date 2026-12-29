import React from 'react';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Notice from '../../components/common/Notice';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import TabBarAction from '../../components/common/TabBarAction';
import { SkeletonText, EmptyState} from '../../components/common/StateViews';
import { createPortal } from 'react-dom';
import { AnimatePresence, m as motion } from 'framer-motion';
import {
    RefreshCw, AlertTriangle, Building2, Package, X, Download,
    CheckCircle2, Check, Info, RotateCcw, ChevronRight, History,
    TrendingUp, TrendingDown, Layers, Settings2, Save, Clock, XCircle, Eye, EyeOff, BarChart2, FlaskConical, Search, MoreHorizontal, Filter,
} from 'lucide-react';
import LiquidSelect from '../../components/common/LiquidSelect';
import { dialogoDiferido } from '@nucleo/utils/dialogoDiferido';
// Los tres diálogos por fila se bajan la primera vez que se abren, no al
// entrar a Mín·Máx (2026-10-24): anotar el motivo, poner en cero en todas y la
// regla de despacho son acciones sobre UNA fila, y viajaban en el trozo.
const MotivoAjusteModal = dialogoDiferido(() => import('./tabminmax/MotivoAjusteModal'));
const CeroEnTodasModal = dialogoDiferido(() => import('./tabminmax/CeroEnTodasModal'));
const ReglaDeDespachoModal = dialogoDiferido(() => import('./tabminmax/ReglaDeDespachoModal'));
import FilterBar from '../../components/common/FilterBar';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import TablePagination from '../../components/common/TablePagination';
import ConfirmModal from '../../components/common/ConfirmModal';
import SegmentedControl from '../../components/common/SegmentedControl';
import { useToastStore } from '@nucleo/store/toastStore';
import { useNavigate } from 'react-router-dom';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { useAuth } from '@nucleo/context/AuthContext';
import { csvDeMinMax } from '@nucleo/utils/csvMinMax';
import { normXyz, sortedPres, smallestPres, formatUnits, formatDominant, hasDispatchRisk } from '@nucleo/utils/minmaxTabla';
import { ERP_ORDER, ALERT, STAT_CFGS, VISIBLE_STAT_KEYS, AJUSTE_CFGS, MOTIVO_AJUSTE } from './tabminmax/constants';
import CoverageBar from './tabminmax/CoverageBar';
import StockBar from './tabminmax/StockBar';
import AbcXyzBadge from './tabminmax/AbcXyzBadge';
import CarrilCards from '../../components/common/CarrilCards';
import CardSkeletons from './tabminmax/CardSkeletons';
import CostCards from './tabminmax/CostCards';
import DraftCostCard from './tabminmax/DraftCostCard';
import AbcXyzMatrix from './tabminmax/AbcXyzMatrix';
import RowActions from './tabminmax/RowActions';
import useMediaQuery from '../../plataforma/useMediaQuery';
import ExpandedPanel from './tabminmax/ExpandedPanel';
import ExpedienteMovil from '../../components/common/ExpedienteMovil';
import { useExpedienteMovil } from '../../components/common/usarExpediente';
import ConfigPanel from './tabminmax/ConfigPanel';
import LabsPanel from './tabminmax/LabsPanel';
import BorradoresRanura from './tabminmax/BorradoresRanura';
import { fetchProveedorPrincipal, fetchStockNetoPorSala, ocultarProductoMinMax } from '@nucleo/data/stockParams';
import { useMinMaxData, estadoAjuste } from '@nucleo/hooks/useMinMaxData';
import { avisoDeEtapa, esPorAgregar, nombreParaGuardar, sinAlertasDeSala } from '@nucleo/utils/revisionDeSala';
import Checkbox from '../../components/common/Checkbox';
import PortalInput from '../../components/common/PortalInput';
import { clickable } from '@nucleo/utils/clickable';
import { hora12 } from '@nucleo/utils/hora';
import PhotoLightbox from '../../components/common/PhotoLightbox';
import LiquidTooltip from '../../components/common/LiquidTooltip';
import ModalShell from '../../components/common/ModalShell';
import CuerpoDialogo from '../../components/common/CuerpoDialogo';

import { registrarEgreso } from '@nucleo/data/egreso';
import { descargarArchivo } from '../../plataforma/descargas';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { HISTORIAL_MINMAX_META } from '@nucleo/constants/minmax';
import PuntoDeEstado from '../../components/common/PuntoDeEstado';
import FotoMiniatura from '../../components/common/FotoMiniatura';
import { ordenarSucursales } from '@nucleo/constants/erp';
// ─── Animation presets ────────────────────────────────────────────────────────
// easeOutExpo — snappy entry, silky exit. Standard for Apple/Liquid Glass UIs.
const EASE_OUT_EXPO = [0.16, 1, 0.3, 1];

// Acá vivían `chipAnim`, `ctaAnim` e `iconAnim`: tres escalas de hover/tap con
// framer-motion para los botones de la barra. Se fueron con ellos al migrar al
// `Button` canónico, que resuelve hover y tap con CSS y —a diferencia de estos—
// respeta los dos gates de movimiento (tema y `prefers-reduced-motion`).
// ─── Constants ────────────────────────────────────────────────────────────────
// ERP_NAMES, ERP_ORDER, ALERT, STAT_CFGS, VISIBLE_STAT_KEYS: extraídos a
// ./tabminmax/constants.js (Bloque 6.C, continuación) — importados arriba.

// Historial MIN/MAX: label + color por tipo de acción. Vive en el núcleo
// (`constants/minmax`) porque la app del teléfono pinta el mismo historial.
const MINMAX_HISTORY_ACTION_META = HISTORIAL_MINMAX_META;

// STAT_CFGS, VISIBLE_STAT_KEYS: extraídos a ./tabminmax/constants.js (Bloque
// 6.C, continuación) — usados aquí (render de chips) y en useMinMaxData.js
// (inicializar contadores) — importados arriba.

// ABC_CFG, XYZ_CFG, normXyz, fmtMoney: extracted to ./tabminmax/constants.js
// y ./tabminmax/helpers.js (Bloque 6.C) — importados arriba.

// translateDbError, warnIfOutrageous: extraídos a useMinMaxData.js (Bloque
// 6.C, continuación) — solo los usa loadData/saveDraftCell/saveDraftPair.

// Pure validation: receives the edit + the current row object directly (no closure lookup)
// edit.pendingMin is set when the user Tab-ed from MIN → MAX within the same product;
// it holds the just-typed (but async-saving) MIN value so the cross-check stays accurate.
const validateEditForRow = (edit, row) => {
    if (!edit || !row) return null;
    const numVal = edit.value === '' ? null : parseInt(edit.value, 10);
    if (numVal === null || Number.isNaN(numVal)) return null;
    const isBodegaRow = row._erp_sucursal_id === 6;
    const hasDraftRow = row.draft_status === 'pending' && !isBodegaRow;
    let other;
    if (edit.field === 'max') {
        other = edit.pendingMin !== undefined
            ? (edit.pendingMin === '' ? 0 : (parseInt(edit.pendingMin, 10) || 0))
            : Number(hasDraftRow ? (row.draft_min ?? 0) : (row.effective_min ?? 0));
    } else {
        other = Number(hasDraftRow ? (row.draft_max ?? 0) : (row.effective_max ?? 0));
    }
    // Bodega: el valor manual no puede ser menor que la Σ de sucursales publicadas.
    // edit.bodegaPubMin/Max contiene el valor fresco leído de DB al abrir la celda;
    // row.pub_min puede ser stale si sucursales publicaron después del último fetch.
    if (isBodegaRow) {
        if (edit.field === 'min') {
            const floor = edit.bodegaPubMin ?? row.pub_min ?? 0;
            if (floor > 0 && numVal < floor)
                return `El Mín de Bodega no puede ser menor que la suma de las sucursales (${floor.toLocaleString('es-SV')}).`;
        }
        if (edit.field === 'max') {
            const floor = edit.bodegaPubMax ?? row.pub_max ?? 0;
            if (floor > 0 && numVal < floor)
                return `El Máx de Bodega no puede ser menor que la suma de las sucursales (${floor.toLocaleString('es-SV')}).`;
            if (edit.pendingMin !== undefined) {
                const pendMinNum = parseInt(edit.pendingMin, 10) || 0;
                const floorMin = edit.bodegaPubMin ?? row.pub_min ?? 0;
                if (floorMin > 0 && pendMinNum < floorMin)
                    return `El Mín de Bodega no puede ser menor que la suma de las sucursales (${floorMin.toLocaleString('es-SV')}).`;
            }
        }
    }
    if (edit.field === 'max') {
        if (numVal === 0 && other > 0)     return 'El Máx no puede ser 0 si el Mín es mayor que 0.';
        if (numVal > 0 && numVal <= other) return 'El Máx debe ser mayor que el Mín.';
        if (other === 0 && numVal > 1)     return 'Con Mín 0, el Máx solo puede ser 0 o 1.';
    } else {
        if (numVal > 0 && other === 0)                   return 'Con Máx 0, el Mín también debe ser 0.';
        if (numVal > 0 && other > 0 && numVal >= other)  return 'El Mín debe ser menor que el Máx.';
        if (numVal === 0 && other > 1)                   return 'Con Mín 0, el Máx no puede ser mayor que 1.';
    }
    return null;
};

// netStockMap: { erp_product_id → net_sucursal_stock } fetched before calling
// El contenido sale del núcleo (`csvDeMinMax`), el mismo que exporta el teléfono.
function exportCsv(rows, erp, isBodega = false, netStockMap = {}, supplierMap = {}) {
    const sucursalName = nombreParaGuardar(erp);
    const SEP = ';';
    const { headers: h, filas } = csvDeMinMax(rows, sucursalName, isBodega, netStockMap, supplierMap);
    const sorted = filas;
    // Las columnas de texto van entre comillas, como siempre salió el archivo.
    const deTexto = new Set(isBodega ? [0, 1, 2, 6, 9] : [0, 1, 2]);
    const lines = filas.map(f => f.map((v, i) => (deTexto.has(i) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(SEP));

    // BOM + semicolon-separated + CRLF for Excel compatibility (Spanish locale)
    const blob = new Blob(['﻿' + [h.join(SEP), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    descargarArchivo(blob, `minmax_${sucursalName}_${hoySV()}.csv`);
    // Esta función es una SOMBRA del `exportCsv` canónico —mismo nombre, otra
    // firma— así que no hereda su registro de egreso y hay que anotarlo acá.
    registrarEgreso('minmax', { formato: 'csv', filas: sorted.length, detalle: { sucursal: sucursalName, sucursal_id: erp, bodega: isBodega } });
}

// ─── ABC × XYZ Matrix ────────────────────────────────────────────────────────
// AbcXyzMatrix: extraído a ./tabminmax/AbcXyzMatrix.jsx (Bloque 6.C) —
// importado arriba.

// ─── RowActions — máx 3 elementos visibles + dropdown "Más" ──────────────────
// RowActions: extraído a ./tabminmax/RowActions.jsx (Bloque 6.C) —
// importado arriba.

// ─── Cost summary cards ───────────────────────────────────────────────────────

// CostCards, DraftCostCard, CardSkeletons: extracted to ./tabminmax/
// (Bloque 6.C) — importados arriba.

// ─── Helpers ─────────────────────────────────────────────────────────────────

// sortedPres, smallestPres, formatUnits, formatDominant: extraídos a
// ./tabminmax/helpers.js (Bloque 6.C) — importados arriba.
// ExpandedPanel: extraído a ./tabminmax/ExpandedPanel.jsx (Bloque 6.C) —
// importado arriba.

// ConfigPanel, LabsPanel: extraídos a ./tabminmax/ (Bloque 6.C) —
// importados arriba.

/**
 * Una firma del historial: el ACTO, la cara y el nombre.
 *
 * El rótulo no es decoración. Pedir y aprobar son dos personas distintas —
 * `manual_por` guarda la sesión que hizo el UPDATE, que al aprobar es la del
 * aprobador— y un nombre suelto en una lista de caras se lee como si esa
 * persona lo hubiera decidido sola.
 *
 * `manual_por` a veces es un nombre y a veces una cuenta (sale de
 * `auth.email()`), así que primero se RESUELVE contra el índice de personas y
 * recién ahí el nombre sale del canónico. Sin ficha no hay nombre que acortar:
 * se muestra lo de antes de la arroba, porque el dominio es siempre el mismo.
 */
/** Busca una ficha por cualquiera de sus claves. Ver el índice en `openHistory`. */
const quienEs = (indice, ...claves) => {
    for (const k of claves) {
        if (!k) continue;
        const hit = indice[String(k).trim().toLowerCase()];
        if (hit) return hit;
    }
    return null;
};

function FirmaDeAjuste({ rotulo, quien, persona, px = 20, clase = 'text-micro font-bold text-content-2' }) {
    // Con ficha, el nombre sale del CANÓNICO — así «edwin.nunez@farmalasa.app» y
    // «EDWIN ALEXANDER NUNEZ JOYA» se ven los dos como la misma persona. Sin
    // ficha no hay nombre que acortar: se muestra lo que haya, sin el dominio,
    // que es siempre el mismo y sólo gasta ancho.
    const visible = persona?.name
        ? shortEmployeeName(persona.name)
        : String(quien ?? '').split('@')[0];
    return (
        <LiquidTooltip content={persona?.name || quien}>
            <span className="inline-flex items-center gap-1.5 min-w-0">
                {rotulo && <span className="text-micro font-semibold text-content-3 shrink-0">{rotulo}</span>}
                {/* El canónico y no un `<img>`: trae el aro de estado. Se le pasa la
                    FICHA entera cuando se la pudo resolver — sin `id` el aro no sale
                    nunca, y una firma sin aro se ve igual que la de alguien presente. */}
                <AvatarConEstado emp={persona ?? { name: visible }} px={px} mostrarChip={false} />
                <span className={`${clase} truncate`}>{visible}</span>
            </span>
        </LiquidTooltip>
    );
}

const SIN_HISTORICOS = [];
// Distingue un histórico de una sucursal en el mismo selector.
const CLAVE_HISTORICO = 'h:';

// ─── Main Component ───────────────────────────────────────────────────────────
// Bloque 6.C (continuación): el estado/fetch de este componente vive en el
// hook useMinMaxData (./tabminmax/useMinMaxData.js) — mismos nombres, misma
// lógica, extracción mecánica. Este archivo queda solo con el JSX.
export default function TabMinMax({ searchTerm = '', config, onConfigChange, onRecargarConfig, lockedErpId, historicos = SIN_HISTORICOS, extras = SIN_HISTORICOS, onHistorico }) {
    const cycleDays = config?.cycle_days ?? 45;

    const { hasPermission, getScope } = useAuth();
    const canManage = hasPermission('minmax', 'can_edit');
    const canDownload = hasPermission('minmax_descargar');
    // La regla de despacho vive en Pedidos → Reglas de despacho. El badge lleva
    // ahí sólo si esa pestaña se puede abrir: un enlace a una vista que devuelve
    // «sin permiso» es peor que ningún enlace.
    const puedeVerReglas = hasPermission('pedidos_tab_reglas');
    const navigate = useNavigate();
    // «Ya no rota» es el motivo que borra historial de demanda: la base lo
    // restringe a quien decide sobre todas las salas, y acá se oculta la opción
    // en vez de dejar que la elija y le rebote.
    const puedeYaNoRota = getScope('minmax') === 'ALL';
    // «0 en todas las salas» lo tiene quien decide sobre todas, o quien recibió
    // esa función sola (`minmax_cero_en_todas`) sin el alcance total: es la
    // jefa de Compras y Logística, que retira productos pero no edita el
    // MIN·MAX de cada sala. La base pide lo mismo.
    const puedeCeroEnTodas = canManage && (puedeYaNoRota || hasPermission('minmax_cero_en_todas'));
    // Los parámetros del cálculo y los laboratorios ocultos no son de ninguna
    // sala: cambiarlos mueve el MIN·MAX de las siete. La base los exige con
    // alcance total (`stock_config_update`, `laboratorios_update`); acá el botón
    // se apaga para que no se abra un panel cuyo «Guardar» no escribiría nada.
    const puedeGlobal = canManage && getScope('minmax') === 'ALL';

    const {
        selectedErp, setSelectedErp,
        filterAbc, setFilterAbc,
        filterXyz, setFilterXyz,
        filterAlert, setFilterAlert,
        data, setData,
        costSummary,
        draftCost,
        loading,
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
        reglaRow, setReglaRow, aplicandoRegla, setAplicandoRegla,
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
        erpOptions, noCargo,
        COLS,
        glass,
        openBodegaEdit,
        openBodegaTooltip,
        closeBodegaTooltip,
    } = useMinMaxData({ searchTerm, lockedErpId, extras });

    const angosto = useMediaQuery('(max-width: 1279.98px)');
    // Mientras nada esté publicado, «BORRADOR» saldría en todas las filas.
    const todoEnBorrador = !!extra && !data.some(r => Number(r.pub_max) > 0);

    // El panel del producto vive en un `<tr colSpan>` hermano, que en el
    // teléfono no se pinta: `DataTable` ahí dibuja fichas. Va al expediente.
    // `pageRows` y no `sorted`: el expediente muestra la fila que se tocó, y la
    // que se tocó está en la página que se está viendo.
    const { enTelefono, abierto: abiertoMovil } =
        useExpedienteMovil(pageRows, expandedId, 'erp_product_id');

    // Al expandir, el panel se trae a la vista cuando termina la animación de
    // altura (350ms). Vive acá y no en `useMinMaxData`: mover la página es
    // cosa de la pantalla, y el hook es lógica que la app nativa reutiliza.
    React.useEffect(() => {
        if (!expandedId) return;
        const t = setTimeout(() => {
            document.querySelector(`[data-expand-row="${expandedId}"]`)
                ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 380);
        return () => clearTimeout(t);
    }, [expandedId]);

    // ─── Render ───────────────────────────────────────────────────────────────
    // Los filtros de estado, como UN control. Todos contestan la misma pregunta
    // —¿qué recorte de la lista quiero ver?— y estaban dibujados como ocho
    // interruptores independientes; en la práctica nadie combina "excesos" con
    // "sin historial", así que el select dice la verdad sobre cómo se usan.
    const estadoActivo = hasAnyFilter || filterHidden;
    const limpiarEstado = () => {
        setFilterAlert('all');
        setFilterAbc(p => (p === 'A' ? 'all' : p));
        setFilterSparse(false);
        setFilterDispatchRisk(false);
        setFilterAjuste('all');
        setFilterHidden(false);
        setFilterAgregar(false);
        setPage(1);
    };

    const agregarCount = extra ? data.filter(r => !hiddenIds.has(r.erp_product_id) && esPorAgregar(r, porAgregar)).length : 0;

    // Cada opción lleva su conteo, que es el dato por el que se elige: "261
    // excesos" pesa distinto que "2 excesos". Las que dan cero no se listan.
    const opcionesEstado = [
        ...STAT_CFGS.filter(c => VISIBLE_STAT_KEYS.includes(c.key))
            .map(cfg => ({ value: cfg.key, label: `${loading ? '–' : stats[cfg.key]} ${cfg.label}` })),
        ...(hasPublishedData && criticalACount > 0 && !loading
            ? [{ value: 'criticoA', label: `${criticalACount} Crítico A` }] : []),
        ...(agregarCount > 0 && !loading
            ? [{ value: 'agregar', label: `${agregarCount} Por agregar` }] : []),
        ...(sparseCount > 0 && !loading
            ? [{ value: 'sparse', label: `${sparseCount} Poca venta` }] : []),
        ...(!isBodega && dispatchRiskCount > 0 && !loading
            ? [{ value: 'riesgo', label: `${dispatchRiskCount} Regla` }] : []),
        ...(hiddenIds.size > 0
            ? [{ value: 'ocultos', label: `${hiddenIds.size} Ocultos` }] : []),
        // Lo que puso una persona. Va en el MISMO control que el resto porque
        // contesta la misma pregunta —qué recorte de la lista quiero ver— y
        // porque «en conflicto» compite por la atención con «excesos» o
        // «bajo mínimo»: verlos en dos sitios distintos sería fingir que son
        // decisiones separadas.
        ...(!loading && ajusteCount > 0
            ? [{ value: 'ajuste:any', label: `${ajusteCount} Ajustado a mano` }] : []),
        ...(!loading
            ? AJUSTE_CFGS.filter(a => ajusteStats[a.key] > 0)
                .map(a => ({ value: `ajuste:${a.key}`, label: `${ajusteStats[a.key]} · ${a.label}` }))
            : []),
    ];

    // Cuál está puesto. El orden importa poco porque el select apaga los otros
    // al elegir, pero `filterHidden` va primero: es el único que AGREGA filas en
    // vez de recortarlas, así que manda sobre lo demás.
    const estadoSel = filterHidden ? 'ocultos'
        : filterAjuste !== 'all' ? `ajuste:${filterAjuste}`
        : filterAgregar ? 'agregar'
        : filterSparse ? 'sparse'
        : filterDispatchRisk ? 'riesgo'
        : filterAlert !== 'all' ? filterAlert
        : filterAbc === 'A' ? 'criticoA'
        : '';

    const setEstadoSel = v => {
        limpiarEstado();
        if (v === 'criticoA') setFilterAbc('A');
        else if (v === 'agregar') setFilterAgregar(true);
        else if (v === 'sparse') setFilterSparse(true);
        else if (v === 'riesgo') setFilterDispatchRisk(true);
        else if (v === 'ocultos') setFilterHidden(true);
        else if (v?.startsWith('ajuste:')) setFilterAjuste(v.slice(7));
        else if (v) setFilterAlert(v);
    };

    // ── Las acciones de la vista, en la píldora (§17) ────────────────────
    // Estaban sueltas al lado: "CSV" con su rótulo, dos íconos pelados que abren
    // paneles, y DOS botones de calcular —"Todas las sucursales" y "Calcular"—
    // que son la misma acción con distinto alcance. El alcance ahora se elige
    // DENTRO del modal de confirmación, que es donde ya se explica qué va a pasar.
    const exportarCsv = async () => {
                            let netStockMap = {};
                            let supplierMap = {};
                            if (isBodega && filtered.length > 0) {
                                const ids = filtered.map(r => r.erp_product_id);
                                // Chunk input by 1000 so each RPC call returns ≤1000 rows (PostgREST cap)
                                const CHUNK = 1000;
                                const chunks = [];
                                for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
                                const [nsResults, spResults] = await Promise.all([
                                    Promise.all(chunks.map(c => fetchStockNetoPorSala({ p_product_ids: c }))),
                                    Promise.all(chunks.map(c => fetchProveedorPrincipal({ p_product_ids: c }))),
                                ]);
                                nsResults.forEach(r => { if (r.data) r.data.forEach(row => { netStockMap[row.erp_product_id] = row.net_stock; }); });
                                spResults.forEach(r => { if (r.data) r.data.forEach(row => { supplierMap[row.erp_product_id] = row.proveedor; }); });
                            }
                            exportCsv(filtered, selectedErp, isBodega, netStockMap, supplierMap);
                            };

    const accionesMinMax = [
        ...(salaDeMas && historicos.some(h => h.value === String(salaDeMas.branch_id)) ? [{
            key: 'historico', icon: History, label: 'Ver el histórico', rotulo: 'Histórico', soloIcono: true,
            onClick: () => onHistorico(String(salaDeMas.branch_id)),
        }] : []),
        ...(isBodega || extra ? [] : [{
            key: 'calcular', icon: RefreshCw, variant: 'primary',
            // El progreso vive en el rótulo: al recalcular TODAS las sucursales
            // esto dice por cuál va ("Bayer 3/7"), que es la única señal de que
            // sigue trabajando en una operación que tarda minutos.
            label: !calculating ? 'Calcular'
                : calcMode === 'all' && calcProgress
                    ? `${calcProgress.name} ${calcProgress.current}/${calcProgress.total}`
                    : 'Calculando…',
            // …pero NO en el clúster del pulgar: ahí la columna mide 60px y un
            // rótulo que cambia de texto por sucursal cambiaría de ancho en cada
            // paso. El avance se ve en el ícono, que gira.
            rotulo: 'Calcular',
            disabled: !canManage || calculating || loading,
            onClick: () => setCalcularConfirm({ open: true, mode: 'single' }),
        }]),
        ...(canDownload ? [{
            key: 'descargar', icon: Download, label: 'Descargar', rotulo: 'Descarga', soloIcono: true,
            disabled: data.length === 0 || loading,
            onClick: exportarCsv,
        }] : []),
        {
            key: 'config', icon: Settings2, label: 'Configurar parámetros', rotulo: 'Ajustes', soloIcono: true,
            disabled: !puedeGlobal, activo: configOpen,
            onClick: () => setConfigOpen(o => !o),
        },
        {
            key: 'labs', icon: FlaskConical, label: 'Laboratorios ocultos', rotulo: 'Ocultos', soloIcono: true,
            disabled: !puedeGlobal, activo: labsOpen,
            onClick: () => setLabsOpen(o => !o),
        },
    ];

    return (
        <div className="px-4 lg:px-5 py-4 flex flex-col gap-4 w-full min-w-0">

            {/* ── Config panel ── */}
            {/* Sin la configuración leída no hay panel para guardarla (2026-11-23). */}
            {configOpen && !config && (
                <Notice variant="danger">
                    <span>No se pudo cargar la configuración.</span>
                    <Button variant="ghost" size="sm" onClick={() => onRecargarConfig?.()}>Reintentar</Button>
                </Notice>
            )}
            {configOpen && config && (
                <ConfigPanel
                    config={config}
                    onSave={cfg => { onConfigChange?.(cfg); setConfigChanged(true); }}
                    onClose={() => setConfigOpen(false)}
                />
            )}

            {/* ── Labs panel ── */}
            {labsOpen && (
                <LabsPanel
                    onClose={() => setLabsOpen(false)}
                    onChanged={() => loadData(selectedErp)}
                />
            )}

            {/* ── Controls row ── */}
            {/* La fila NO envuelve. Cuando envolvía, la píldora se iba a su propia
                línea y ahí `shrink-0` la dejaba estirarse de borde a borde: se
                veía pegada a la izquierda y su cupo de ranuras nunca llegaba a
                agotarse, así que el control de desborde no aparecía jamás. El
                carril absorbe la falta de ancho deslizando las tarjetas.

                El 2026-08-09 se le puso `flex-wrap` a esta fila —el carril
                recibía 348px para 772 de tarjetas y la idea era que los filtros
                bajaran de renglón— y el usuario lo corrigió sobre esta misma
                vista: la píldora no baja nunca; si no cabe, las tarjetas se
                esconden en el carril y se deslizan. Revertido. */}
            <div className="flex items-stretch gap-3 min-w-0">

                {/* LEFT: Cost cards */}
                <CarrilCards className="flex-1" ariaLabel="Resumen de costo del inventario">
                    {loading
                        ? <CardSkeletons isBodega={isBodega} />
                        : costSummary
                            ? <CostCards summary={costSummary} isBodega={isBodega} />
                            : null}
                    {!loading && draftCost && <DraftCostCard draftCost={draftCost} isBodega={isBodega} />}
                </CarrilCards>

                {/* §17 — esto era UNA píldora con un filtro (sucursal) y cinco
                    ACCIONES adentro (CSV, config, labs, recalcular ×2), todas
                    `motion.button` escritas a mano. Separado en lo que cada cosa
                    es: la barra filtra, los botones actúan. De paso se van cinco
                    usos de framer-motion, que §11 marca como "no agregar más". */}
                <div className="flex items-center gap-2 shrink-0 justify-end">

                    <FilterBar
                        // `clearAllFilters` y no una lista propia: el hook ya sabe
                        // cuáles son TODOS los filtros de esta vista, incluidos los
                        // que no tienen ranura visible (borrador, solo-cambios).
                        // Escribirlos otra vez acá era garantizar que se
                        // desincronizaran al agregar el siguiente.
                        onClear={() => { clearAllFilters(); setFilterHidden(false); setPage(1); }}
                        activeCount={[
                            filterAbc !== 'all', filterXyz !== 'all', filterAlert !== 'all',
                            filterSparse, filterDispatchRisk, filterHidden,
                            filterDraft, filterChangesOnly, filterAgregar,
                        ].filter(Boolean).length}
                        acciones={accionesMinMax}
                    >
                        {!lockedErpId && (
                            <FilterBar.Section label="sucursal">
                                <FilterBar.Sucursal
                                    value={String(selectedErp)}
                                    onChange={v => { if (String(v).startsWith(CLAVE_HISTORICO)) { onHistorico(v.slice(CLAVE_HISTORICO.length)); return; } if (v) { setSelectedErp(Number(v)); setFilterAbc('all'); setFilterXyz('all'); setFilterAlert('all'); setSortBy('laboratorio'); setSortDir('asc'); setFilterDraft(false); setFilterHidden(false); } }}
                                    options={ordenarSucursales([...erpOptions, ...historicos.filter(h => !extras.some(e => String(e.branch_id) === h.value)).map(h => ({ value: CLAVE_HISTORICO + h.value, label: h.label }))], (o) => o.label)}
                                />
                            </FilterBar.Section>
                        )}

                        {/* La clasificación: ranura que se abre con las barras.
                            Antes era un bloque de 124px entre la píldora y la tabla. */}
                        {!isBodega && (
                            <FilterBar.Section
                                active={filterAbc !== 'all' || filterXyz !== 'all'}
                                onClear={() => { setFilterAbc('all'); setFilterXyz('all'); setPage(1); }}
                                label="clasificación">
                                <AbcXyzMatrix
                                    data={data}
                                    filterAbc={filterAbc} setFilterAbc={setFilterAbc}
                                    filterXyz={filterXyz} setFilterXyz={setFilterXyz}
                                    loading={loading}
                                />
                            </FilterBar.Section>
                        )}

                        {/* Los ocho filtros de estado, en UN control.
                            Eran una tira suelta de 44px entre la matriz y la
                            tabla; después ocho chips en línea. Las dos formas
                            fallaban en lo mismo: contestan **una sola pregunta**
                            —¿qué estado quiero ver?— y estaban dibujadas como
                            ocho preguntas independientes. Como select, además,
                            elegir uno apaga a los otros, que es lo que la lista
                            hacía de todos modos. */}
                        {!neverCalc && opcionesEstado.length > 0 && (
                            <FilterBar.Section
                                // Cede DESPUÉS de la clasificación: el usuario lo
                                // dijo mirando la píldora a 1280px, donde quedaba
                                // la matriz ABC y se escondía esto. §17 ordena
                                // cómo se DIBUJAN las ranuras, no cuál importa.
                                prioridad={2}
                                active={estadoActivo}
                                onClear={limpiarEstado}
                                label="estado">
                                <FilterBar.Opciones
                                    icon={Filter}
                                    label="Estado"
                                    placeholder="Estado"
                                    // Vacío pide una palabra; puesto pide el valor
                                    // entero ("18 Sin movimiento"). Cobrar los 156
                                    // siempre dejaba medio control en blanco.
                                    ancho={estadoSel ? '156px' : '104px'}
                                    umbral={0}
                                    value={estadoSel}
                                    onChange={setEstadoSel}
                                    options={opcionesEstado}
                                />
                                {/* Pegado al select y no en el grupo de acciones:
                                    restaurar es lo único que se puede HACER con
                                    la opción "Ocultos", y a 300px de distancia no
                                    se leía como parte de ella. Solo existe con esa
                                    opción puesta — restaurar filas que no están en
                                    pantalla es un cambio a ciegas. */}
                                {filterHidden && hiddenIds.size > 0 && canManage && (
                                    <LiquidTooltip side="bottom"
                                        content={`Restaurar ${hiddenIds.size} oculto${hiddenIds.size === 1 ? '' : 's'}`}>
                                        <TabBarAction size="sm" soloIcono icon={RotateCcw}
                                            onClick={unhideAll}
                                            label={`Restaurar ${hiddenIds.size} oculto${hiddenIds.size === 1 ? '' : 's'}`} />
                                    </LiquidTooltip>
                                )}
                            </FilterBar.Section>
                        )}

                        {/* Los borradores: última ranura porque es el filtro más
                            angosto de todos —recorta lo que las otras cuatro ya
                            dejaron— y porque desaparece sola cuando no hay
                            ninguno, así que ir al final es lo que hace que las
                            demás no se muevan de sitio al publicar. */}
                        {draftCount > 0 && !loading && canManage && !isBodega && (
                            <FilterBar.Section
                                fija
                                active={filterDraft || filterChangesOnly}
                                onClear={() => { setFilterDraft(false); setFilterChangesOnly(false); }}
                                label="borradores">
                                <BorradoresRanura
                                    draftCount={draftCount}
                                    changesCount={changesCount}
                                    hasPublishedData={hasPublishedData}
                                    filterDraft={filterDraft}
                                    filterChangesOnly={filterChangesOnly}
                                    onSoloBorradores={() => { setFilterDraft(f => !f); setFilterSparse(false); setFilterChangesOnly(false); }}
                                    onSoloCambios={() => { setFilterChangesOnly(f => !f); setFilterDraft(false); setFilterSparse(false); }}
                                    hasActiveFilter={hasActiveFilter}
                                    filterLabel={filterLabel}
                                    filtradosCount={filtered.length}
                                    filteredDraftIds={filteredDraftIds}
                                    onOcultarFiltrados={() => setHideFilteredConfirm(true)}
                                    ocultando={hidingFiltered}
                                    // Sin recálculo, lo descartado no vuelve.
                                    onDescartar={extra ? null : () => setDiscardConfirm(true)}
                                    descartando={discardingAll}
                                    onPublicar={requestPublish}
                                    publicando={publishing}
                                />
                            </FilterBar.Section>
                        )}
                    </FilterBar>
                </div>
            </div>

            {avisoDeEtapa(extra) && !loading && (
                <Notice variant="info">{avisoDeEtapa(extra)}</Notice>
            )}

            {/* Se queda a la vista al bajar: se marca más abajo de donde se quita. */}
            {extra && canManage && marcadas.size > 0 && (
                <div data-surface="card" className="sticky top-[6.5rem] z-tabs flex items-center gap-3 px-4 py-2 text-body-sm font-medium">
                    <span className="flex-1">{marcadas.size === 1 ? '1 producto marcado' : `${marcadas.size} productos marcados`}</span>
                    <Button variant="ghost" onClick={desmarcar}>Desmarcar</Button>
                    <Button variant="destructive" icon={EyeOff} disabled={loading || hidingFiltered} onClick={() => setHideFilteredConfirm('marcadas')}>{`Quitar ${marcadas.size}`}</Button>
                </div>
            )}

            {configChanged && !calculating && !extra && (
                <div className="flex items-center gap-3 px-4 py-2.5 rounded-xl bg-chart-1/10 border border-chart-1/30 text-body-sm text-chart-1-text font-medium">
                    <Settings2 size={13} className="shrink-0 text-chart-1-text" />
                    <span className="flex-1">Configuración guardada. Recalcula para que se apliquen los cambios.</span>
                    <Button icon={RefreshCw} onClick={() => setCalcularConfirm({ open: true, mode: 'single' })}>Recalcular ahora</Button>
                    <Button variant="ghost" icon={X} iconOnly onClick={() => setConfigChanged(false)} />
                </div>
            )}


            {!loading && neverCalc && (
                <div data-surface="card" className={glass}>
                    <EmptyState
                        icon={Package}
                        title={`Sin datos para ${nombreDe(selectedErp)}`}
                        subtitle={isBodega
                            ? 'Bodega se actualiza sola cuando las sucursales publican su Mín/Máx. Elige una sucursal para calcular.'
                            : extra ? 'No hay borradores ni Mín/Máx publicado para esta sucursal.'
                            : `Toca Calcular para revisar ${config?.analysis_days ?? 180} días de ventas y generar el Mín/Máx.`}
                        action={!isBodega && !extra ? (
                            <Button loading={calculating} onClick={handleRecalcular}>
                                Calcular {nombreDe(selectedErp)}</Button>
                        ) : undefined}
                    />
                </div>
            )}

            {/* ── Bodega: de dónde sale su MIN/MAX ──────────────────────────
                Esta fila llegó a tener tres cosas: los filtros de estado, la
                barra de borradores y este aviso. Las dos primeras son ranuras
                de la píldora desde el 2026-08-05 (los filtros no pueden vivir
                en dos sitios, §17), así que queda solo el aviso — y con él la
                fila entera desaparece fuera de Bodega. */}
            {!neverCalc && !loading && isBodega && (
                <div className="flex items-center gap-2.5 flex-wrap">
                        <div className="flex items-center gap-1.5 shrink-0 px-2.5 py-1.5 rounded-xl"
                             style={{
                                 background: 'var(--surface-card)',
                                 backdropFilter: 'blur(20px)',
                                 WebkitBackdropFilter: 'blur(20px)',
                                 border: '1px solid var(--border-card)',
                                 boxShadow: 'var(--shadow-glass-1)',
                             }}>
                            <Info size={10} className="text-chart-3-text shrink-0" />
                            <span className="text-caption text-content-2 whitespace-nowrap">Mín/Máx = suma de las sucursales publicadas</span>
                            {bodegaPendingCount > 0 ? (
                                <>
                                    <div className="h-3.5 w-px bg-divider mx-0.5 shrink-0" />
                                    <PuntoDeEstado tamano="sm" className="bg-warning animate-pulse" />
                                    <span className="text-caption font-bold text-warning-text whitespace-nowrap">{bodegaPendingCount} pendiente{bodegaPendingCount !== 1 ? 's' : ''}</span>
                                </>
                            ) : hasPublishedData ? (
                                <>
                                    <div className="h-3.5 w-px bg-divider mx-0.5 shrink-0" />
                                    <CheckCircle2 size={9} className="text-success shrink-0" />
                                    <span className="text-caption font-bold text-success-text whitespace-nowrap">Al día</span>
                                </>
                            ) : null}
                        </div>
                </div>
            )}

            {/* ── Table + Pagination ── */}
            {!neverCalc && (
                <>
                <motion.div
                    key={`table-page-${page}`}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0, transition: { duration: 0.28, ease: EASE_OUT_EXPO } }}
                >
                {isSearchFuzzy && searchTerm && (
                    <Notice variant="warning" icon={Search} className="mb-3">
                    No hay coincidencias exactas para &ldquo;{searchTerm}&rdquo;. Estos son los más parecidos.
                </Notice>
                )}
                <DataTable
                    dense
                    columns={COLS}
                    // Ninguna columna de esta tabla se alinea a la derecha, así
                    // que la inferencia tomaba la última como ancla. El número
                    // que motiva la pantalla es MIN·MAX, y además es el control
                    // que se toca para editarlo.
                    // `usarAccionDeFila`: el toque abre el MISMO panel que la
                    // fila expande en escritorio. Sin declararlo gana la hoja
                    // genérica de `DataTable`, que sólo repite las columnas —y
                    // el panel, que es donde vive el análisis del producto, no
                    // se alcanzaba desde el teléfono.
                    //
                    // `apilada`: la celda del producto no es un nombre, es un
                    // bloque —foto, insignias, existencias, velocidad y última
                    // venta— escrito para una columna del 30%. En la mitad
                    // izquierda de 390px se recortaban 105px por ficha: el
                    // nombre a la mitad y la línea de velocidad a media palabra.
                    //
                    // `acciones: 'mantener'`: son cinco por fila y la lista trae
                    // 25 — una tira visible en cada tarjeta convierte la pantalla
                    // en una grilla de botones donde el producto es lo que menos
                    // se ve. Detrás de la mantenida (§32.7), que es el gesto que
                    // este proyecto ya usa para lo mismo en la lista de conteos.
                    movil={{
                        ancla: 'effective_min',
                        usarAccionDeFila: true,
                        apilada: true,
                        acciones: 'mantener',
                    }}
                    sortKey={sortBy}
                    sortDir={sortDir}
                    onSort={handleSort}
                    loading={loading}
                    error={noCargo}
                    empty={{
                        icon: Package,
                        message: searchHiddenByFilter
                            ? `"${searchTerm}" existe, pero está fuera del filtro activo`
                            : 'Sin productos con ese filtro',
                        action: searchHiddenByFilter
                            ? { label: 'Quitar filtros y ver resultado', onClick: () => { setFilterAbc('all'); setFilterXyz('all'); setFilterAlert('all'); } }
                            : { label: 'Quitar filtros', onClick: () => { setFilterAbc('all'); setFilterXyz('all'); setFilterAlert('all'); } },
                    }}
                    minWidth="340px"
                >

                    {pageRows.map((row, rowIdx) => {
                        const isExpanded = expandedId === row.erp_product_id;
                        // Sin inventario cargado todas estarían en rojo: ahí el color no dice nada.
                        const alert      = (sinAlertasDeSala(extra) ? null : ALERT[row.alert_status]) ?? ALERT.ok;
                        const pres       = row.presentations || [];
                        const dead       = row.is_dead_stock;
                        const noHistory  = row.alert_status === 'no_data';
                        const stock      = Number(row.current_stock);
                        const minN       = Number(row.effective_min);
                        const maxN       = Number(row.effective_max);
                        const v30        = Number(row.velocity_30d ?? 0);
                        const v6m        = Number(row.daily_velocity ?? 0);
                        const canExpand  = stock > 0 || row.last_sale_date != null || row.is_catalog_only || (row.effective_min ?? 0) > 0 || (row.effective_max ?? 0) > 0 || v6m > 0;
                        const hasDraft   = row.draft_status === 'pending';
                        const isSparse   = row.draft_status === 'sparse_data';
                        // El par que la fila MUESTRA. En una sucursal con borrador es el
                        // borrador; en Bodega no, porque ahí el borrador va aparte en su
                        // propia insignia y las cajas siguen siendo el valor vigente.
                        // Vivía suelto dentro de la celda de Despacho, así que la celda de
                        // MIN·MAX lo volvía a resolver a mano — y en el editor no lo hacía:
                        // al editar el MIN, la caja del MAX de al lado pintaba el PUBLICADO
                        // con los colores del borrador (2·4 en borrador se leía 2·2).
                        const vistaMin   = (hasDraft && !isBodega) ? (row.draft_min ?? 0) : minN;
                        const vistaMax   = (hasDraft && !isBodega) ? (row.draft_max ?? 0) : maxN;
                        const limitedData = hasDraft &&
                            row.draft_data_days != null &&
                            row.draft_data_days < (analysisConfig.analysis_days ?? 180);
                        const dispatchRisk = !isBodega && hasDispatchRisk(vistaMax, row.dispatch_pres_factor, row.dispatch_multiplo);
                        // El badge decía sólo que había un problema, no CUÁL era ni
                        // dónde se arregla. La regla vive en Pedidos → Reglas de
                        // despacho, y el número que la vuelve inalcanzable está acá:
                        // se dicen los dos, que es lo que evita el viaje de ida y
                        // vuelta a averiguar de cuánto despacha el producto.
                        const reglaPack = dispatchRisk
                            ? Number(row.dispatch_pres_factor) * Number(row.dispatch_multiplo ?? 1)
                            : 0;
                        const reglaAyuda = dispatchRisk
                            ? `Se despacha de a ${reglaPack.toLocaleString('es-SV')} und`
                              + `${row.dispatch_tipo ? ` (${row.dispatch_tipo}${Number(row.dispatch_multiplo ?? 1) > 1 ? ` ×${row.dispatch_multiplo}` : ''})` : ''}`
                              + `. El Máx${hasDraft ? ' del borrador' : ''} de ${Number(vistaMax ?? 0).toLocaleString('es-SV')} no llega ni a una. `
                              + 'Este producto nunca va a entrar en un pedido. Sube el Máx o cambia la regla.'
                              + (puedeVerReglas ? ' Toca para ver la regla.' : '')
                            : '';

                        return (
                            <React.Fragment key={row.erp_product_id}>
                                <DataRow
                                    index={rowIdx}
                                    onClick={canExpand ? () => toggleExpand(row.erp_product_id) : undefined}
                                    className={alert.row}
                                    data-product-row={row.erp_product_id}
                                >
                                    {/* Producto */}
                                    <DataCell align="left" className="!py-2.5">
                                        <div className="flex items-center gap-2 min-w-0">
                                            {extra && canManage && !filterHidden && (
                                                <span className="shrink-0" onClick={e => e.stopPropagation()}>
                                                    <Checkbox size="sm" checked={marcadas.has(row.erp_product_id)}
                                                        onChange={() => marcar(row.erp_product_id)} aria-label={`Marcar ${row.product_name}`} />
                                                </span>
                                            )}
                                            {/* Product photo — click to zoom; alert dot badge */}
                                            <div
                                                className={`shrink-0 relative w-7 h-7 rounded-md overflow-visible bg-surface-card-hover/80 border border-divider flex items-center justify-center ${row.foto_url ? 'cursor-zoom-in' : ''}`}
                                                {...clickable(row.foto_url ? e => { e.stopPropagation(); setZoomPhoto(row.foto_url); } : undefined)}
                                                title={alert.label}
                                            >
                                                {row.foto_url
                                                    ? <FotoMiniatura src={row.foto_url} lado={28} className="w-full h-full object-contain rounded-md" />
                                                    : <Package size={13} className="text-content-3" />}
                                                {!sinAlertasDeSala(extra) && row.alert_status && row.alert_status !== 'ok' && (
                                                    <span className={`absolute -top-1 -right-1 w-2 h-2 rounded-full border border-border-card shadow-sm shrink-0 ${alert.dot}`} />
                                                )}
                                            </div>
                                            <div className={`shrink-0 w-4 h-4 flex items-center justify-center ${!canExpand ? 'opacity-0' : ''}`}>
                                                <ChevronRight size={12} className={`text-content-3 transition-transform duration-[var(--dur-base)] ${isExpanded ? 'rotate-90' : ''}`} />
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <div className={`flex items-center gap-1.5 min-w-0 ${extra ? 'flex-wrap' : ''}`}>
                                                    <span className="text-body font-medium text-content truncate leading-tight">{row.product_name || '—'}</span>
                                                    {(() => {
                                                        /* El indicador de «este número no lo puso el cálculo», y la
                                                           puerta para saber por qué.

                                                           Antes eran DOS badges mudos —`MANUAL` y el de estado— y todo
                                                           lo que explicaba el número vivía en un `title`: invisible en
                                                           un teléfono, y en escritorio invisible hasta que alguien
                                                           adivina que hay que pasar el mouse por encima. Ahora se
                                                           APRIETA y abre el historial, que ya sabía contar quién
                                                           modificó, quién solicitó y quién aprobó.

                                                           `blanco-tactil` sube el área de impacto a 44 sin cambiar el
                                                           tamaño pintado: un badge en una fila densa no puede crecer,
                                                           pero sí puede ser tocable. Exige `relative`, que va acá
                                                           porque el badge no lo trae. */
                                                        const est = estadoAjuste(row);
                                                        if (!est && !row.has_manual) return null;
                                                        const cfg = est ? AJUSTE_CFGS.find(a => a.key === est) : null;
                                                        const motivo = row._manual_motivo ? MOTIVO_AJUSTE[row._manual_motivo]?.label : null;
                                                        const cuando = row._manual_at
                                                            ? fechaTexto(row._manual_at, { day: '2-digit', month: 'short', year: 'numeric' })
                                                            : null;
                                                        const detalle = [
                                                            cfg?.ayuda,
                                                            row._manual_por ? `Lo puso ${row._manual_por}${cuando ? ` el ${cuando}` : ''}` : null,
                                                            est ? (motivo ? `Motivo: ${motivo}` : 'Sin motivo') : null,
                                                            row._manual_nota || null,
                                                            'Toca para ver quién y por qué',
                                                        ].filter(Boolean).join(' · ');
                                                        // «A mano» va NEUTRO: no hay nada que decidir, sólo
                                                        // dice quién escribió el número de hoy. Los colores
                                                        // de aviso quedan para lo sellado, que sí pide algo.
                                                        const variant = est === 'en_conflicto' ? 'warning'
                                                            : est === 'volvio_a_moverse' ? 'chart-1'
                                                            : est === 'respetado' ? 'success'
                                                            : 'neutral';
                                                        return (
                                                            <Badge
                                                                title={detalle}
                                                                variant={variant}
                                                                size="sm"
                                                                uppercase={false}
                                                                className="shrink-0 relative blanco-tactil"
                                                                {...clickable(e => { e.stopPropagation(); openHistory(row); })}
                                                            >
                                                                {est ? (est === 'respetado' ? 'AJUSTADO' : cfg?.label?.toUpperCase()) : 'MANUAL'}
                                                            </Badge>
                                                        );
                                                    })()}
                                                    {hasDraft && !isBodega && !todoEnBorrador && <Badge size="sm" uppercase={false}>BORRADOR</Badge>}
                                                    {extra && esPorAgregar(row, porAgregar) && <Badge variant="success" size="sm" uppercase={false} className="shrink-0">POR AGREGAR</Badge>}
                                                    {hasDraft && isBodega && <Badge variant="warning" size="sm" uppercase={false} className="shrink-0">SUC. PEND.</Badge>}
                                                    {dispatchRisk && (
                                                        <Badge
                                                            title={reglaAyuda}
                                                            variant="danger"
                                                            size="sm"
                                                            uppercase={false}
                                                            className="shrink-0 relative blanco-tactil"
                                                            {...clickable(e => {
                                                                e.stopPropagation();
                                                                // Abre el detalle, no la pantalla de Reglas: allá se ve
                                                                // CÓMO se despacha el producto pero no por qué su MAX no
                                                                // da ni cuánto habría que subirlo, y la resta queda para
                                                                // la cabeza de quien mira. El enlace a Reglas está adentro
                                                                // del modal, y sólo con el permiso de esa pestaña.
                                                                setReglaRow(row);
                                                            })}
                                                        >
                                                            REGLA
                                                        </Badge>
                                                    )}
                                                    {isBodega && (
                                                        (hasDraft && Number(row.draft_min ?? 0) === 0 && Number(row.draft_max ?? 0) === 0) ||
                                                        (!hasDraft && Number(row.pub_min ?? 0) === 0 && Number(row.pub_max ?? 0) === 0 && row.has_manual)
                                                    ) && <Badge title="Fuera de Mín/Máx en todas las sucursales" variant="danger" size="sm" uppercase={false}>SIN SUCURSALES</Badge>}
                                                    {limitedData && (
                                                        <Badge title={`Solo ${row.draft_data_days} días de historial de compras (ventana: ${analysisConfig.analysis_days} días)`} variant="warning" size="sm" uppercase={false}>{row.draft_data_days}d DATOS</Badge>
                                                    )}
                                                </div>
                                                {/* Stock actual inline */}
                                                {/* Stock + velocity — single compact row */}
                                                <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                                                    <Package size={10} className="text-content-3 shrink-0" />
                                                    <span className="text-label font-black tabular-nums text-content-2">
                                                        {formatUnits(stock, pres)}
                                                    </span>
                                                    {!dead && minN > 0 && stock < minN && (
                                                        <span className="text-micro font-bold text-warning-text">↓{(minN - stock).toLocaleString('es-SV')}</span>
                                                    )}
                                                    {!dead && maxN > 0 && stock > maxN && (
                                                        <span className="text-micro font-bold text-chart-1-text">↑{(stock - maxN).toLocaleString('es-SV')}</span>
                                                    )}
                                                    <span className="text-content-3 text-caption select-none mx-0.5">|</span>
                                                    {noHistory && (
                                                        <span className="text-caption text-warning-text font-semibold italic">Sin ventas</span>
                                                    )}
                                                    {isSparse && (
                                                        <span className="text-caption text-warning-text font-semibold flex items-center gap-0.5">
                                                            <AlertTriangle size={9} />
                                                            {Number(row.units_sold_6m) >= 10
                                                                ? `Mayorista: ${Number(row.units_sold_6m).toLocaleString('es-SV')} uds.`
                                                                : Number(row.units_sold_6m) > 0
                                                                    ? `${Number(row.units_sold_6m).toLocaleString('es-SV')} uds. 6m`
                                                                    : 'Sin ventas'
                                                            }
                                                            {row.last_sale_date && <span className="text-warning-text/70 ml-0.5">· {isBodega && row.last_sale_sucursal_id ? `${nombreDe(row.last_sale_sucursal_id) ?? `Suc.${row.last_sale_sucursal_id}`} ` : ''}{fechaTexto(row.last_sale_date, { day: '2-digit', month: 'short', year: '2-digit' })}</span>}
                                                        </span>
                                                    )}
                                                    {!dead && !noHistory && !isSparse && (
                                                        <span className="text-caption text-content-3 flex items-center gap-0.5 font-medium">
                                                            <BarChart2 size={9} className="text-content-3 shrink-0" />
                                                            {v6m.toFixed(2)}/día
                                                            {v30 > 0 && v30 > v6m * 1.1 && <TrendingUp size={9} className="text-success ml-0.5" title={`30d: ${v30.toFixed(2)}/día`} />}
                                                            {v30 > 0 && v30 < v6m * 0.9 && <TrendingDown size={9} className="text-danger ml-0.5" title={`30d: ${v30.toFixed(2)}/día`} />}
                                                            <span className="text-content-3 mx-0.5">·</span>
                                                            {Math.round(v6m * 30)}/mes
                                                            {Number(row.units_sold_6m) > 0 && <><span className="text-content-3 mx-0.5">·</span>{Number(row.units_sold_6m).toLocaleString('es-SV')} vend.</>}
                                                            <span className="text-content-3 mx-0.5">·</span>
                                                            {row.last_sale_date
                                                                ? <span className="font-semibold text-content-2">{isBodega && row.last_sale_sucursal_id ? <span className="font-normal text-content-3">{nombreDe(row.last_sale_sucursal_id) ?? `Suc.${row.last_sale_sucursal_id}`} · </span> : null}{fechaTexto(row.last_sale_date, { day: '2-digit', month: 'short', year: '2-digit' })}</span>
                                                                : <span className="text-content-3 italic">sin venta</span>
                                                            }
                                                        </span>
                                                    )}
                                                    {(dead || noHistory) && (
                                                        <span className="text-caption font-semibold text-content-3">
                                                            {row.last_sale_date
                                                                ? <><span className="text-content-3">Últ.</span> {isBodega && row.last_sale_sucursal_id ? <span className="text-content-3">{nombreDe(row.last_sale_sucursal_id) ?? `Suc.${row.last_sale_sucursal_id}`} · </span> : null}{fechaTexto(row.last_sale_date, { day: '2-digit', month: 'short', year: '2-digit' })}</>
                                                                : <span className="text-content-3 italic">sin ventas</span>
                                                            }
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    </DataCell>

                                    {/* Laboratorio */}
                                    <DataCell hideBelow="2xl" align="left" className="!py-2.5">
                                        <span className="text-label text-content-2 truncate block max-w-[160px]">
                                            {row.laboratorio_nombre || <span className="text-content-3">—</span>}
                                        </span>
                                    </DataCell>

                                    {/* Clase — show draft badge when no published value yet */}
                                    <DataCell hideBelow="sm" align="center" className="!py-2.5">
                                        {!row.abc_class && hasDraft
                                            ? <AbcXyzBadge abc={row.draft_abc_class} xyz={row.draft_demand_variability} />
                                            : (
                                                <div className="flex flex-col items-center gap-0.5">
                                                    <AbcXyzBadge abc={row.abc_class} xyz={row.demand_variability} />
                                                    {hasDraft && row.draft_abc_class && (
                                                        row.draft_abc_class !== row.abc_class ||
                                                        normXyz(row.draft_demand_variability) !== normXyz(row.demand_variability)
                                                    ) && (
                                                        <div className="flex items-center gap-0.5">
                                                            <span className="text-micro text-content-3">→</span>
                                                            <AbcXyzBadge abc={row.draft_abc_class} xyz={row.draft_demand_variability} />
                                                        </div>
                                                    )}
                                                </div>
                                            )
                                        }
                                    </DataCell>

                                    {/* MIN · MAX — combined cell; Tab/ArrowRight moves min→max */}
                                    <DataCell align="center" className="!py-2.5">
                                        <div className="flex flex-col items-center w-full">
                                        {(() => {
                                            const isEditMin = canManage && inlineDraftEdit?.productId === row.erp_product_id && inlineDraftEdit?.field === 'min';
                                            const isEditMax = canManage && inlineDraftEdit?.productId === row.erp_product_id && inlineDraftEdit?.field === 'max';
                                            const sep = <span className="text-content-3 mx-1 select-none text-label">·</span>;

                                            if (isEditMin) return (
                                                <div className="flex flex-col items-center">
                                                    <div className="flex items-center gap-1.5">
                                                        <PortalInput
                                                            aria-label="Nuevo valor"
                                                            type="number"
                                                            min="0"
                                                            value={inlineDraftEdit.value}
                                                            onChange={e => setInlineDraftEdit(p => ({ ...p, value: e.target.value, error: undefined }))}
                                                            onFocus={e => e.target.select()}
                                                            onKeyDown={e => {
                                                                if (e.key === 'Escape') { setInlineDraftEdit(null); return; }
                                                                if (e.key === 'Tab' || e.key === 'ArrowRight') {
                                                                    e.preventDefault(); skipBlurSave.current = true;
                                                                    if (inlineDraftEdit.value === '') { setInlineDraftEdit(null); return; }
                                                                    setInlineDraftEdit({ productId: row.erp_product_id, sucursalId: row._erp_sucursal_id, field: 'max', value: hasDraft ? ((row.draft_max > 0 || row.draft_min > 0) ? String(row.draft_max ?? 0) : '') : ((row.effective_max > 0 || row.effective_min > 0) ? String(row.effective_max ?? 0) : ''), pendingMin: inlineDraftEdit.value });
                                                                    return;
                                                                }
                                                                if (e.key === 'Enter' || e.key === 'ArrowDown') {
                                                                    e.preventDefault();
                                                                    if (inlineDraftEdit.value !== '') { const err = validateEditForRow(inlineDraftEdit, row); if (err) { skipBlurSave.current = true; useToastStore.getState().showToast(row.product_name, err, 'error'); setInlineDraftEdit(null); return; } skipBlurSave.current = true; saveDraftCell(inlineDraftEdit); }
                                                                    const next = pageRows.slice(rowIdx + 1).find(r => !hiddenIds.has(r.erp_product_id));
                                                                    if (next) setInlineDraftEdit({ productId: next.erp_product_id, sucursalId: next._erp_sucursal_id, field: 'min', value: next.draft_status === 'pending' ? ((next.draft_min > 0 || next.draft_max > 0) ? String(next.draft_min ?? 0) : '') : (next.is_dead_stock || next.is_catalog_only || (next.effective_min === null && !next.effective_max) ? '' : String(next.effective_min ?? 0)) });
                                                                    else setInlineDraftEdit(null); return;
                                                                }
                                                                if (e.key === 'ArrowUp') {
                                                                    e.preventDefault();
                                                                    if (inlineDraftEdit.value !== '') { const err = validateEditForRow(inlineDraftEdit, row); if (err) { skipBlurSave.current = true; useToastStore.getState().showToast(row.product_name, err, 'error'); setInlineDraftEdit(null); return; } skipBlurSave.current = true; saveDraftCell(inlineDraftEdit); }
                                                                    const prev = [...pageRows.slice(0, rowIdx)].reverse().find(r => !hiddenIds.has(r.erp_product_id));
                                                                    if (prev) setInlineDraftEdit({ productId: prev.erp_product_id, sucursalId: prev._erp_sucursal_id, field: 'min', value: prev.draft_status === 'pending' ? ((prev.draft_min > 0 || prev.draft_max > 0) ? String(prev.draft_min ?? 0) : '') : (prev.is_dead_stock || prev.is_catalog_only || (prev.effective_min === null && !prev.effective_max) ? '' : String(prev.effective_min ?? 0)) });
                                                                    else setInlineDraftEdit(null); return;
                                                                }
                                                            }}
                                                            onBlur={() => {
                                                                if (skipBlurSave.current) { skipBlurSave.current = false; return; }
                                                                if (inlineDraftEdit.value === '') { setInlineDraftEdit(null); return; }
                                                                const err = validateEditForRow(inlineDraftEdit, row);
                                                                if (err) { skipBlurSave.current = true; useToastStore.getState().showToast(row.product_name, err, 'error'); setInlineDraftEdit(null); return; }
                                                                saveDraftCell(inlineDraftEdit);
                                                            }}
                                                            autoFocus
                                                            compact
                                                            className="w-20"
                                                            inputClassName="text-center font-black tabular-nums"
                                                        />
                                                        {sep}
                                                        <div data-surface={hasDraft ? undefined : 'card'} className={`min-w-[36px] text-center text-body-sm font-black tabular-nums rounded-md border-2 border-dashed px-1 py-0.5 ${hasDraft ? 'text-chart-1-text bg-chart-1/10 border-chart-1/40' : 'text-content-3 bg-surface-card-hover'}`}>{vistaMax > 0 ? vistaMax.toLocaleString('es-SV') : '—'}</div>
                                                    </div>
                                                    {sortedPres(pres).length > 0 && inlineDraftEdit.value !== '' && <div className={`text-micro font-bold mt-0.5 tabular-nums ${hasDraft ? 'text-warning-text' : 'text-success-text'}`}>≈ {formatDominant(parseInt(inlineDraftEdit.value, 10) || 0, pres)}</div>}
                                                    {(dead || noHistory) && <div className="text-micro text-warning-text font-semibold mt-0.5">⚠ Sin ventas en 6 meses</div>}
                                                </div>
                                            );

                                            if (isEditMax) return (
                                                <div className="flex flex-col items-center">
                                                    <div className="flex items-center gap-1.5">
                                                        <div className={`min-w-[36px] text-center text-body-sm font-black tabular-nums rounded-md border-2 border-dashed px-1 py-0.5 ${hasDraft ? 'text-warning bg-warning/10 border-warning' : 'text-success-text bg-success/10 border-success'}`}>{inlineDraftEdit.pendingMin !== undefined ? (inlineDraftEdit.pendingMin === '' ? '—' : (parseInt(inlineDraftEdit.pendingMin, 10) || 0).toLocaleString('es-SV')) : ((vistaMin > 0 || vistaMax > 0) ? vistaMin.toLocaleString('es-SV') : '—')}</div>
                                                        {sep}
                                                        <PortalInput
                                                            aria-label="Nuevo valor"
                                                            type="number"
                                                            min="0"
                                                            value={inlineDraftEdit.value}
                                                            onChange={e => setInlineDraftEdit(p => ({ ...p, value: e.target.value, error: undefined }))}
                                                            onFocus={e => e.target.select()}
                                                            onBlur={() => {
                                                            if (skipBlurSave.current) { skipBlurSave.current = false; return; }
                                                            if (inlineDraftEdit.value === '') { setInlineDraftEdit(null); return; }
                                                            const errB = validateEditForRow(inlineDraftEdit, row);
                                                            if (errB) { skipBlurSave.current = true; useToastStore.getState().showToast(row.product_name, errB, 'error'); setInlineDraftEdit(null); return; }
                                                            if (inlineDraftEdit.pendingMin !== undefined) { const { productId, sucursalId, pendingMin, value } = inlineDraftEdit; skipBlurSave.current = true; setInlineDraftEdit(null); saveDraftPair(productId, sucursalId, pendingMin, value, row.product_name); } else { saveDraftCell(inlineDraftEdit); }
                                                            }}
                                                            onKeyDown={e => {
                                                                if (e.key === 'Escape') { setInlineDraftEdit(null); return; }
                                                                if (e.key === 'ArrowLeft') {
                                                                    e.preventDefault(); skipBlurSave.current = true;
                                                                    if (inlineDraftEdit.pendingMin !== undefined) { setInlineDraftEdit({ productId: row.erp_product_id, sucursalId: row._erp_sucursal_id, field: 'min', value: inlineDraftEdit.pendingMin }); }
                                                                    // ArrowLeft desde MAX era el ÚNICO de los 5 caminos de guardado que
                                                                    // no validaba: guardaba MAX suelto y el par inválido (MAX≤MIN,
                                                                    // MAX=0 con MIN>0) recién explotaba en el publish, abortando el
                                                                    // lote entero. Ahora valida igual que blur/Enter/ArrowUp.
                                                                    else { if (inlineDraftEdit.value !== '') { const errL = validateEditForRow(inlineDraftEdit, row); if (errL) { useToastStore.getState().showToast(row.product_name, errL, 'error'); setInlineDraftEdit(null); return; } saveDraftCell(inlineDraftEdit); } setInlineDraftEdit({ productId: row.erp_product_id, sucursalId: row._erp_sucursal_id, field: 'min', value: hasDraft ? ((row.draft_min > 0 || row.draft_max > 0) ? String(row.draft_min ?? 0) : '') : ((row.effective_min > 0 || row.effective_max > 0) ? String(row.effective_min ?? 0) : '') }); }
                                                                    return;
                                                                }
                                                                if (e.key === 'Enter' || e.key === 'ArrowDown') {
                                                                    e.preventDefault();
                                                                    if (inlineDraftEdit.value === '') { const next = pageRows.slice(rowIdx + 1).find(r => !hiddenIds.has(r.erp_product_id)); if (next) setInlineDraftEdit({ productId: next.erp_product_id, sucursalId: next._erp_sucursal_id, field: 'min', value: next.draft_status === 'pending' ? ((next.draft_min > 0 || next.draft_max > 0) ? String(next.draft_min ?? 0) : '') : (next.is_dead_stock || next.is_catalog_only || (next.effective_min === null && !next.effective_max) ? '' : String(next.effective_min ?? 0)) }); else setInlineDraftEdit(null); return; }
                                                                    const err = validateEditForRow(inlineDraftEdit, row); if (err) { skipBlurSave.current = true; useToastStore.getState().showToast(row.product_name, err, 'error'); setInlineDraftEdit(null); return; }
                                                                    skipBlurSave.current = true;
                                                                    const next = pageRows.slice(rowIdx + 1).find(r => !hiddenIds.has(r.erp_product_id));
                                                                    if (inlineDraftEdit.pendingMin !== undefined) { const { productId, sucursalId, pendingMin, value } = inlineDraftEdit; if (next) setInlineDraftEdit({ productId: next.erp_product_id, sucursalId: next._erp_sucursal_id, field: 'min', value: next.draft_status === 'pending' ? ((next.draft_min > 0 || next.draft_max > 0) ? String(next.draft_min ?? 0) : '') : (next.is_dead_stock || next.is_catalog_only || (next.effective_min === null && !next.effective_max) ? '' : String(next.effective_min ?? 0)) }); else setInlineDraftEdit(null); saveDraftPair(productId, sucursalId, pendingMin, value, row.product_name); }
                                                                    else { saveDraftCell(inlineDraftEdit); if (next) setInlineDraftEdit({ productId: next.erp_product_id, sucursalId: next._erp_sucursal_id, field: 'min', value: next.draft_status === 'pending' ? ((next.draft_min > 0 || next.draft_max > 0) ? String(next.draft_min ?? 0) : '') : (next.is_dead_stock || next.is_catalog_only || (next.effective_min === null && !next.effective_max) ? '' : String(next.effective_min ?? 0)) }); else setInlineDraftEdit(null); }
                                                                    return;
                                                                }
                                                                if (e.key === 'ArrowUp') {
                                                                    e.preventDefault();
                                                                    if (inlineDraftEdit.value === '') { const prev = [...pageRows.slice(0, rowIdx)].reverse().find(r => !hiddenIds.has(r.erp_product_id)); if (prev) setInlineDraftEdit({ productId: prev.erp_product_id, sucursalId: prev._erp_sucursal_id, field: 'min', value: prev.draft_status === 'pending' ? ((prev.draft_min > 0 || prev.draft_max > 0) ? String(prev.draft_min ?? 0) : '') : (prev.is_dead_stock || prev.is_catalog_only || (prev.effective_min === null && !prev.effective_max) ? '' : String(prev.effective_min ?? 0)) }); else setInlineDraftEdit(null); return; }
                                                                    const err = validateEditForRow(inlineDraftEdit, row); if (err) { skipBlurSave.current = true; useToastStore.getState().showToast(row.product_name, err, 'error'); setInlineDraftEdit(null); return; }
                                                                    skipBlurSave.current = true;
                                                                    const prev = [...pageRows.slice(0, rowIdx)].reverse().find(r => !hiddenIds.has(r.erp_product_id));
                                                                    if (inlineDraftEdit.pendingMin !== undefined) { const { productId, sucursalId, pendingMin, value } = inlineDraftEdit; if (prev) setInlineDraftEdit({ productId: prev.erp_product_id, sucursalId: prev._erp_sucursal_id, field: 'min', value: prev.draft_status === 'pending' ? ((prev.draft_min > 0 || prev.draft_max > 0) ? String(prev.draft_min ?? 0) : '') : (prev.is_dead_stock || prev.is_catalog_only || (prev.effective_min === null && !prev.effective_max) ? '' : String(prev.effective_min ?? 0)) }); else setInlineDraftEdit(null); saveDraftPair(productId, sucursalId, pendingMin, value, row.product_name); }
                                                                    else { saveDraftCell(inlineDraftEdit); if (prev) setInlineDraftEdit({ productId: prev.erp_product_id, sucursalId: prev._erp_sucursal_id, field: 'min', value: prev.draft_status === 'pending' ? ((prev.draft_min > 0 || prev.draft_max > 0) ? String(prev.draft_min ?? 0) : '') : (prev.is_dead_stock || prev.is_catalog_only || (prev.effective_min === null && !prev.effective_max) ? '' : String(prev.effective_min ?? 0)) }); else setInlineDraftEdit(null); }
                                                                    return;
                                                                }
                                                            }}
                                                            autoFocus
                                                            compact
                                                            className="w-20"
                                                            inputClassName="text-center font-black tabular-nums"
                                                        />
                                                    </div>
                                                    {sortedPres(pres).length > 0 && inlineDraftEdit.value !== '' && <div className={`text-micro font-bold mt-0.5 tabular-nums ${hasDraft ? 'text-chart-1-text' : 'text-success-text'}`}>≈ {formatDominant(parseInt(inlineDraftEdit.value, 10) || 0, pres)}</div>}
                                                </div>
                                            );

                                            // ── Display (non-editing) ──
                                            // Bodega: openBodegaEdit (hook) hace fetch fresco antes de mostrar el
                                            // editor. Floor = max(min_units, draft_min) porque Bodega puede no estar
                                            // publicada pero ya tener un draft_min > 0 (Σ efectivo de sucursales via trigger).
                                            const openMinEdit = canManage ? e => { e.stopPropagation(); setExpandedId(null); if (isBodega) { openBodegaEdit(row, 'min', isBodega); return; } setInlineDraftEdit({ productId: row.erp_product_id, sucursalId: row._erp_sucursal_id, field: 'min', value: hasDraft ? ((row.draft_min > 0 || row.draft_max > 0) ? String(row.draft_min ?? 0) : '') : ((dead || noHistory) ? '' : ((row.effective_min > 0 || row.effective_max > 0) ? String(row.effective_min ?? 0) : '')) }); } : undefined;
                                            const openMaxEdit = canManage ? e => { e.stopPropagation(); setExpandedId(null); if (isBodega) { openBodegaEdit(row, 'max', isBodega); return; } setInlineDraftEdit({ productId: row.erp_product_id, sucursalId: row._erp_sucursal_id, field: 'max', value: hasDraft ? ((row.draft_max > 0 || row.draft_min > 0) ? String(row.draft_max ?? 0) : '') : ((dead || noHistory) ? '' : ((row.effective_max > 0 || row.effective_min > 0) ? String(row.effective_max ?? 0) : '')) }); } : undefined;

                                            // `.blanco-tactil` y no un tamaño mayor: la caja mide 36×23
                                            // porque las dos tienen que caber una al lado de la otra en la
                                            // celda MIN·MAX, y estirarlas a 44 rompe la fila. El área de
                                            // impacto se separa del tamaño pintado (index.css). Eran 50 de
                                            // los 72 blancos que quedaban en la vista — dos por fila.
                                            // Pide `relative`: el pseudo es `absolute`.
                                            const box = (val, colorCls, borderCls, clickFn) => (
                                                <div {...clickable(clickFn)}
                                                    className={`min-w-[36px] text-center text-body-sm font-black tabular-nums rounded-md border px-1 py-0.5 transition-colors duration-[var(--dur-fast)] ${colorCls} ${borderCls} ${clickFn ? 'relative blanco-tactil cursor-pointer hover:brightness-95 active:scale-[0.97]' : ''}`}>
                                                    {val}
                                                </div>
                                            );

                                            if (hasDraft) return isBodega ? (
                                                <div className="flex flex-col items-center gap-0.5">
                                                    <div className="flex items-center gap-1">
                                                        {box((minN > 0 || maxN > 0) ? minN.toLocaleString('es-SV') : '—', stock < minN ? 'text-warning-text bg-warning/10' : 'text-content-2 bg-surface-card', stock < minN ? 'border-warning/30' : 'border-border-card', openMinEdit)}
                                                        {sep}
                                                        {box(maxN > 0 ? maxN.toLocaleString('es-SV') : '—', stock > maxN && maxN > 0 ? 'text-chart-1-text bg-chart-1/10' : 'text-content-3 bg-surface-card', stock > maxN && maxN > 0 ? 'border-chart-1/30' : 'border-border-card', openMaxEdit)}
                                                    </div>
                                                    {row.has_manual && (row.pub_min > 0 || row.pub_max > 0 || (row.draft_min ?? 0) > 0 || (row.draft_max ?? 0) > 0) && (
                                                        <div className="text-micro font-semibold text-chart-3-text tabular-nums">Σ {Math.max(row.pub_min ?? 0, row.draft_min ?? 0).toLocaleString('es-SV')}·{Math.max(row.pub_max ?? 0, row.draft_max ?? 0).toLocaleString('es-SV')}</div>
                                                    )}
                                                    <Badge
                                                        variant="warning" size="sm" uppercase={false}
                                                        title="Pasa el mouse para ver las sucursales pendientes"
                                                        className="gap-1 cursor-help select-none"
                                                        onMouseEnter={e => openBodegaTooltip(row.erp_product_id, e.currentTarget.getBoundingClientRect())}
                                                        onMouseLeave={closeBodegaTooltip}
                                                    >
                                                        <PuntoDeEstado tamano="sm" className="bg-warning animate-pulse" />
                                                        {(row.draft_min ?? 0).toLocaleString('es-SV')}·{(row.draft_max ?? 0).toLocaleString('es-SV')}
                                                    </Badge>
                                                </div>
                                            ) : (
                                                <div className="flex flex-col items-center gap-0.5">
                                                    <div className="flex items-center gap-1">
                                                        {box((row.draft_min > 0 || row.draft_max > 0) ? (row.draft_min ?? 0).toLocaleString('es-SV') : '—', 'text-warning-text bg-warning/10', 'border-warning/30', openMinEdit)}
                                                        {sep}
                                                        {box(row.draft_max > 0 ? row.draft_max.toLocaleString('es-SV') : '—', 'text-chart-1-text bg-chart-1/10', 'border-chart-1/30', openMaxEdit)}
                                                    </div>
                                                    {(minN > 0 || maxN > 0) && <div className="text-micro text-content-3 tabular-nums">{minN.toLocaleString('es-SV')} · {maxN.toLocaleString('es-SV')} act.</div>}
                                                </div>
                                            );

                                            if (isSparse) return (
                                                <div className="flex flex-col items-center gap-0.5">
                                                    <div className="flex items-center gap-1">
                                                        {box((minN > 0 || maxN > 0) ? minN.toLocaleString('es-SV') : '—', 'text-warning-text bg-warning/10', 'border-dashed border-warning/40', openMinEdit)}
                                                        {sep}
                                                        {box(maxN > 0 ? maxN.toLocaleString('es-SV') : '—', 'text-warning-text bg-warning/10', 'border-dashed border-warning/40', openMaxEdit)}
                                                    </div>
                                                    <div className="text-micro text-warning-text font-semibold">⚠ Confirmar</div>
                                                </div>
                                            );

                                            if ((minN === 0 && maxN === 0) || (row.effective_min === null && row.effective_max === null)) return (
                                                <div className="flex items-center gap-1">
                                                    {box('—', 'text-content-3 bg-surface-card', 'border-divider', openMinEdit)}
                                                    {sep}
                                                    {box('—', 'text-content-3 bg-surface-card', 'border-divider', openMaxEdit)}
                                                </div>
                                            );

                                            const pendingBadge = isBodega && row.has_pending_branches ? (
                                                <Badge
                                                    variant="warning" size="sm" uppercase={false}
                                                    title="Pasa el mouse para ver las sucursales pendientes"
                                                    className="gap-1 cursor-help select-none"
                                                    onMouseEnter={e => openBodegaTooltip(row.erp_product_id, e.currentTarget.getBoundingClientRect())}
                                                    onMouseLeave={closeBodegaTooltip}
                                                >
                                                    <PuntoDeEstado tamano="sm" className="bg-warning animate-pulse" />
                                                    Suc. pendientes
                                                </Badge>
                                            ) : null;

                                            if (isBodega && row.has_manual && (row.pub_min > 0 || row.pub_max > 0)) return (
                                                <div className="flex flex-col items-center gap-0.5">
                                                    <div className="flex items-center gap-1">
                                                        {box(minN.toLocaleString('es-SV'), stock < minN ? 'text-warning-text bg-warning/10' : 'text-content-2 bg-surface-card', stock < minN ? 'border-warning/30' : 'border-border-card', openMinEdit)}
                                                        {sep}
                                                        {box(maxN.toLocaleString('es-SV'), stock > maxN && maxN > 0 ? 'text-chart-1-text bg-chart-1/10' : 'text-content-3 bg-surface-card', stock > maxN && maxN > 0 ? 'border-chart-1/30' : 'border-border-card', openMaxEdit)}
                                                    </div>
                                                    <div className="text-micro font-semibold text-chart-3-text tabular-nums">Σ {(row.pub_min ?? 0).toLocaleString('es-SV')}·{(row.pub_max ?? 0).toLocaleString('es-SV')}</div>
                                                    {pendingBadge}
                                                </div>
                                            );

                                            return (
                                                <div className="flex flex-col items-center gap-0.5">
                                                    <div className="flex items-center gap-1">
                                                        {box(minN.toLocaleString('es-SV'), stock < minN ? 'text-warning-text bg-warning/10' : 'text-content-2 bg-surface-card', stock < minN ? 'border-warning/30' : 'border-border-card', openMinEdit)}
                                                        {sep}
                                                        {box(maxN.toLocaleString('es-SV'), stock > maxN && maxN > 0 ? 'text-chart-1-text bg-chart-1/10' : 'text-content-3 bg-surface-card', stock > maxN && maxN > 0 ? 'border-chart-1/30' : 'border-border-card', openMaxEdit)}
                                                    </div>
                                                    {pendingBadge}
                                                </div>
                                            );
                                        })()}
                                        </div>
                                    </DataCell>

                                    {/* Despacho — presentación catálogo siempre visible + regla + cantidades */}
                                    <DataCell hideBelow="md" align="center" className="!py-2 !px-2">
                                        {(() => {
                                            // 7A.7: dispMin/dispMax + applyRule calculan el MIN/MAX ya
                                            // redondeado por la regla de despacho — se muestran debajo del
                                            // badge de presentación/regla (solo cuando hay regla + presentación
                                            // real, para no mostrar un redondeo basado en factores default=1).
                                            const dispMin = vistaMin;
                                            const dispMax = vistaMax;
                                            const hasPres = pres.length > 0;

                                            // Catalog presentation label (always shown)
                                            const sp = smallestPres(pres);
                                            const spTipo = sp?.tipo?.trim() ?? '';
                                            const isGenericUnit = !spTipo || spTipo.toLowerCase() === 'und' || spTipo.toLowerCase() === 'unidad';
                                            const capTipo = t => t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : 'und';
                                            const displayTipo = capTipo(isGenericUnit ? (spTipo || 'und') : spTipo);
                                            const displayFactor = sp?.factor ?? 1;
                                            const displayDesc = sp?.descripcion ?? null;
                                            const factorInName = displayFactor > 1 && new RegExp(`\\b${displayFactor}\\b`).test(spTipo);
                                            const baseLabel = displayFactor > 1 && !factorInName
                                                ? `${displayTipo} ×${displayFactor}`
                                                : displayDesc
                                                ? `${displayTipo} ${displayDesc}`
                                                : displayTipo || 'und';

                                            // Dispatch rule — rounds quantities, always shown as note when present.
                                            // packSize ya viene resuelto por la RPC (factor de la presentación de
                                            // despacho × múltiplo), mismo cálculo que get_pedido_preview.
                                            const dpFactor = row.dispatch_pres_factor != null ? Number(row.dispatch_pres_factor) : null;
                                            const dpMultiplo = Number(row.dispatch_multiplo ?? 1);
                                            const dpTipo = row.dispatch_tipo || null;
                                            const hasRule = dpFactor != null;
                                            const packSize = hasRule ? dpFactor * dpMultiplo : 1;
                                            const ruleNote = hasRule
                                                ? `${capTipo(dpTipo)}${dpMultiplo > 1 ? ` ×${dpMultiplo}` : ''}`
                                                : null;

                                            const applyRule = (qty) => {
                                                if (!qty || qty <= 0 || !hasRule || packSize <= 1) return qty;
                                                const rounded = Math.round(qty / packSize) * packSize;
                                                return rounded > 0 ? rounded : packSize;
                                            };

                                            return (
                                                <div className="flex flex-col items-center gap-0.5">
                                                    <Badge variant="neutral" uppercase={false} className="gap-1 whitespace-nowrap">
                                                        {baseLabel}
                                                        {ruleNote && <>
                                                            <span className="w-px h-2.5 bg-content-3 inline-block" />
                                                            <span className="text-micro font-semibold text-content-3">{ruleNote}</span>
                                                        </>}
                                                    </Badge>
                                                    {hasRule && hasPres && (
                                                        <LiquidTooltip content="Mín/Máx ya redondeado a la regla de despacho">
                                                            <span className="text-micro font-semibold text-content-3 tabular-nums">
                                                                {applyRule(dispMin).toLocaleString('es-SV')} · {applyRule(dispMax).toLocaleString('es-SV')}
                                                            </span>
                                                        </LiquidTooltip>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                    </DataCell>

                                    {/* Acciones */}
                                    <DataCell align="center" className="!py-2">
                                        <RowActions
                                            row={row}
                                            filterHidden={filterHidden}
                                            hasDraft={hasDraft}
                                            dead={dead}
                                            noHistory={noHistory}
                                            canManage={canManage}
                                            puedeCeroEnTodas={puedeCeroEnTodas}
                                            publishing={publishing}
                                            hidingIds={hidingIds}
                                            onOpenMotivo={() => setMotivoRow(row)}
                                            isBodegaRow={isBodega}
                                            compacta={!!extra && angosto}
                                            onUnhide={async () => { await unhideProduct(row.erp_product_id); }}
                                            onHide={async () => {
                                                setHidingIds(prev => { const n = new Set(prev); n.add(row.erp_product_id); return n; });
                                                // Oculto queda en -/- PUBLICADO, no en un borrador de 0/0.
                                                // El borrador era inalcanzable —la tabla no lista ocultos y el
                                                // contador de borradores los saltea (useMinMaxData.js:298)— así
                                                // que quedaba pendiente para siempre y bloqueaba el recálculo
                                                // mensual de toda la sucursal.
                                                await ocultarProductoMinMax(row.erp_product_id, row._erp_sucursal_id,
                                                    { product: row.product_name });
                                                setHidingIds(prev => { const n = new Set(prev); n.delete(row.erp_product_id); return n; });
                                                setHiddenIds(prev => { const n = new Set(prev); n.add(row.erp_product_id); return n; });
                                                setData(prev => prev.map(r => r.erp_product_id === row.erp_product_id && r._erp_sucursal_id === row._erp_sucursal_id
                                                    ? { ...r, is_hidden: true, min_units: null, max_units: null, draft_min: null, draft_max: null, draft_status: 'none' } : r));
                                            }}
                                            onZeroOut={() => {
                                                const cls = row.draft_abc_class || row.abc_class;
                                                if (cls === 'A' || cls === 'B') setZeroOutConfirm({ open: true, row, pendingCell: null, pendingPair: null });
                                                else zeroOutRow(row);
                                            }}
                                            onResetToCalc={() => resetToCalc(row)}
                                            onOpenHistory={() => openHistory(row)}
                                            onDiscardDraft={() => setDiscardRowConfirm({ open: true, row })}
                                            onPublish={(ids) => requestPublish(ids)}
                                            onZeroAllBranches={() => setZeroAllConfirm({ open: true, row })}
                                        />
                                    </DataCell>
                                </DataRow>

                                {/* El `<tr>` es SOLO de escritorio: en el teléfono
                                    `DataTable` pinta fichas y esta fila hermana no
                                    se dibuja. Ahí el panel va al expediente, abajo. */}
                                {!enTelefono && (
                                <tr data-expand-row={row.erp_product_id}>
                                    <td colSpan={COLS.length} className="p-0">
                                        <AnimatePresence initial={false}>
                                        {isExpanded && canExpand && (
                                            <motion.div
                                                key={`exp-${row.erp_product_id}`}
                                                initial={{ height: 0, opacity: 0 }}
                                                animate={{ height: 'auto', opacity: 1 }}
                                                exit={{ height: 0, opacity: 0, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } }}
                                                transition={{ type: 'spring', stiffness: 380, damping: 36, mass: 0.7, opacity: { duration: 0.15 } }}
                                                style={{ overflow: 'hidden', willChange: 'height' }}
                                            >
                                                <ExpandedPanel row={row} cycleDays={cycleDays} />
                                            </motion.div>
                                        )}
                                        </AnimatePresence>
                                    </td>
                                </tr>
                                )}
                            </React.Fragment>
                        );
                    })}
                </DataTable>
                </motion.div>

                {/* El panel del producto, en la hoja canónica.
                    Estuvo con `variante="pantalla"` desde v2.693.0 con el
                    argumento de que «son siete bloques con gráficos, o sea que
                    ESTO es una pantalla». El usuario lo corrigió probándolo en
                    el teléfono: *«no abre como los demás modales, se abre
                    completo y no se puede deslizar para abajo, así que al tener
                    2 tipos siento que rompe el diseño»*. Tenía razón — la
                    coherencia de CÓMO se abre y se cierra pesa más que lo largo
                    del contenido, y la hoja ya crece con lo que tiene y
                    scrollea por dentro a partir de 88dvh. */}
                <ExpedienteMovil
                    abierto={abiertoMovil}
                    onClose={() => setExpandedId(null)}
                    titulo={abiertoMovil?.product_name || 'Producto'}
                >
                    {(row) => <ExpandedPanel row={row} cycleDays={cycleDays} />}
                </ExpedienteMovil>

                {!loading && sorted.length > 0 && (
                    <TablePagination
                        pageSize={pageSize}
                        onPageSizeChange={size => { setPageSize(size); setPage(1); }}
                        page={page}
                        totalPages={totalPages}
                        onPageChange={setPage}
                        total={data.length}
                        unit="productos"
                        filteredTotal={sorted.length < data.length ? sorted.length : undefined}
                    />
                )}
                </>
            )}

            {/* ── Bodega pending-branch tooltip ── */}
            {bodegaTooltip && bodegaTooltip.pending.length > 0 && createPortal(
                <div
                    style={{
                        position: 'fixed',
                        top:  bodegaTooltip.rect.bottom + 6,
                        left: bodegaTooltip.rect.left + bodegaTooltip.rect.width / 2,
                        transform: 'translateX(-50%)',
                        zIndex: 10001,
                        pointerEvents: 'none',
                    }}
                    data-surface="dropdown"
                    className="px-3 py-2 min-w-[148px]"
                >
                    <div className="text-micro font-black text-warning uppercase tracking-widest mb-1.5">Sucursales pendientes</div>
                    {bodegaTooltip.pending.map(b => (
                        <div key={b.erp_sucursal_id} className="flex items-center justify-between gap-3">
                            <span className="text-caption text-content-2 font-medium">{nombreDe(b.erp_sucursal_id) ?? `Suc. ${b.erp_sucursal_id}`}</span>
                            <span className="text-caption text-warning-text tabular-nums font-semibold">{(b.draft_min ?? 0).toLocaleString('es-SV')}·{(b.draft_max ?? 0).toLocaleString('es-SV')}</span>
                        </div>
                    ))}
                </div>,
                document.body
            )}

            {/* ── Toast notification (portal → fuera de backdrop-filter, siempre en viewport) ── */}
            {toast && createPortal(
                <div className={`fixed bottom-6 right-6 z-toast flex items-center gap-3 px-4 py-3 rounded-xl text-white shadow-2xl text-body font-semibold animate-in slide-in-from-bottom-2 ${toast.type === 'error' ? 'bg-danger-solid' : 'bg-brand'}`}>
                    {/* La condición es la PERSONA, no su foto: sin foto el avatar
                        pinta su inicial, y preguntar por `photo_url` cambiaba la
                        cara por un ícono genérico a quien no la tuviera cargada. */}
                    {currentEmployee
                        ? <AvatarConEstado emp={currentEmployee} px={20} marco="" />
                        : <Info size={15} className="shrink-0" />}
                    <span>{toast.message}</span>
                    {toast.action && (
                        <Button variant="secondary" onClick={toast.action.onClick}>{toast.action.label}</Button>
                    )}
                    <Button variant="ghost" icon={X} iconOnly onClick={() => setToast(null)} />
                </div>,
                document.body
            )}

            {/* ── Historial MIN/MAX ── */}
            {/* `ModalShell` y no un overlay a mano (2026-07-30). Era el último modal
                escrito a mano del proyecto: su propio `fixed inset-0`, su propio
                scrim, su propio `backdrop-filter` en `style` y su propio
                `rounded-3xl` — sin `role="dialog"`, sin Escape, sin atrapar el
                foco y sin bloquear el scroll de atrás. Y como no pasaba por el
                canónico, se quedaba centrado en el teléfono mientras todos los
                demás pasaban a hoja. */}
            {/* El guard va AFUERA y no en `open`: los children de JSX se evalúan
                al crear el elemento, no al montarlo, así que `open={!!historyRow}`
                no protege nada — el cuerpo dereferencia `historyRow` y revienta
                con null. Es el mismo defecto que el refactor a ModalShell dejó en
                RequestsView y EmployeeDetailView. */}
            {historyRow && (
            <ModalShell
                open
                onClose={() => setHistoryRow(null)}
                maxWidthClass="max-w-md"
                zClass="z-tooltip"
                surface={null}
                ariaLabel="Historial de Mín/Máx">
                {/* `CuerpoDialogo` en vez del envoltorio a mano: traía su propio
                    `max-h`, su propio `rounded-modal` y su fila de título con la ✕.
                    El botón de cerrar pasa al pie —explícito, porque en un teléfono
                    no hay `Escape` y el fondo no se ve— y la foto del producto se
                    queda en el cuerpo, que es donde identifica de qué historial se
                    trata sin competir con el título. */}
                <CuerpoDialogo
                    titulo={historyRow.product_name}
                    subtitulo={`${nombreDe(historyRow._erp_sucursal_id)} · Historial de Mín/Máx`}
                    icono={History}
                    anchoEscritorio="max-w-md"
                    pie={<Button variant="secondary" onClick={() => setHistoryRow(null)}>Cerrar</Button>}
                >
                        <div className="flex flex-col gap-2 text-left">
                            {historyLoading && (
                                <div className="flex justify-center py-10"><SkeletonText lines={4} className="w-full max-w-md" /></div>
                            )}
                            {/* Lo VIGENTE arriba, antes de la lista. El historial cuenta
                                lo que fue pasando; la pregunta que trae a alguien acá es
                                «¿por qué es este número HOY?», y esa respuesta estaba
                                sólo en el `title` del badge. */}
                            {!historyLoading && historyRow._manual_at && (() => {
                                /* De dónde salió el número que rige HOY.

                                   `manual_por` guarda la sesión que hizo el UPDATE, y al
                                   aprobar una solicitud esa sesión es la del APROBADOR: la
                                   ficha decía «Lo puso celina.escobar@…» sobre un cambio que
                                   pidió otra persona con su motivo escrito. Es una cadena de
                                   firmas que dice un nombre y esconde dos actos.

                                   Se cruza por el instante: `approve_minmax_request` escribe
                                   `decided_at` — antes se cruzaba por el instante, que servía
                                   para leer pero no para decidir; hoy la aprobación SELLA la
                                   fila con `ajuste_solicitud_id`, que además es lo que frena
                                   al recálculo del mes siguiente. */
                                const origen = historyRow._ajuste_solicitud_id
                                    ? historySolicitudes.find(s => s.id === historyRow._ajuste_solicitud_id)
                                    : null;
                                const fecha = fechaTexto(historyRow._manual_at, { day: '2-digit', month: 'short', year: 'numeric' });
                                const motivoAjuste = historyRow._manual_motivo
                                    ? (MOTIVO_AJUSTE[historyRow._manual_motivo]?.label ?? historyRow._manual_motivo)
                                    : null;
                                /* El motivo se dice UNA vez. Salían tres, y no por
                                   descuido: `approve_minmax_request` copia el `reason` de
                                   la solicitud dentro de `manual_nota`, así que
                                   `motivo`, `nota` y el «Motivo:» de la entrada del
                                   historial eran literalmente la misma cadena. Se
                                   comparan normalizadas —espacios y mayúsculas— porque
                                   son el mismo texto pasando por dos columnas. */
                                const igual = (a, b) => a && b
                                    && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
                                const razon = motivoAjuste || origen?.reason || historyRow._manual_nota || null;
                                const nota  = igual(historyRow._manual_nota, razon) ? null : historyRow._manual_nota;
                                const pedido = igual(origen?.reason, razon) ? null : origen?.reason;
                                return (
                                <div data-surface="card" className="px-4 py-3.5 flex flex-col gap-3">
                                    {/* El PAR de hoy, que es lo que se vino a mirar y no
                                        estaba: el modal contaba quién y por qué sobre un
                                        número que había que ir a buscar a la fila de atrás. */}
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex flex-col gap-0.5">
                                            <span className="text-micro font-black uppercase tracking-widest text-content-3">Vigente</span>
                                            <span className="text-h3 font-black tabular-nums text-content leading-none">
                                                {Number(historyRow.effective_min ?? 0).toLocaleString('es-SV')}
                                                <span className="text-content-3 mx-1.5">·</span>
                                                {Number(historyRow.effective_max ?? 0).toLocaleString('es-SV')}
                                            </span>
                                        </div>
                                        <Badge variant={origen ? 'success' : 'neutral'} size="sm" uppercase={false} className="shrink-0 mt-0.5">
                                            {origen ? 'Solicitud aprobada' : motivoAjuste ? 'Excepción declarada' : 'Puesto a mano'}
                                        </Badge>
                                    </div>

                                    {razon && (
                                        <p className="text-label text-content-2 leading-relaxed">
                                            <strong className="text-content">{razon}</strong>
                                            {historyRow._manual_motivo === 'cliente_fijo'
                                                && historyRow._manual_cliente_unidades > 0
                                                && historyRow._manual_cliente_dias > 0 && (
                                                <span className="text-content-3"> · {historyRow._manual_cliente_unidades} cada {historyRow._manual_cliente_dias} días</span>
                                            )}
                                        </p>
                                    )}
                                    {pedido && <p className="text-label text-content-3 leading-relaxed">Pidió: {pedido}</p>}
                                    {nota   && <p className="text-label text-content-3 leading-relaxed">{nota}</p>}
                                    {origen?.decision_note && (
                                        <p className="text-label text-content-3 leading-relaxed">Al aprobar: {origen.decision_note}</p>
                                    )}

                                    {/* Las firmas con su acto, en fila. Pedir y aprobar son
                                        dos personas distintas y el nombre suelto se leía como
                                        si el aprobador lo hubiera decidido solo. */}
                                    <div className="flex items-center gap-x-4 gap-y-1.5 flex-wrap pt-0.5 border-t border-divider -mx-4 px-4 pt-3">
                                        {origen?.requested_by_name && (
                                            <FirmaDeAjuste rotulo="Pidió" quien={origen.requested_by_name} persona={quienEs(empPhotoMap, origen.requested_by_name)} />
                                        )}
                                        {historyRow._manual_por && (
                                            <FirmaDeAjuste
                                                rotulo={origen ? 'Aprobó' : 'Puso'}
                                                quien={historyRow._manual_por}
                                                persona={quienEs(empPhotoMap, historyRow._manual_por, String(historyRow._manual_por ?? "").split("@")[0])}
                                            />
                                        )}
                                        <span className="text-micro text-content-3 ml-auto tabular-nums">{fecha}</span>
                                    </div>
                                </div>
                                );
                            })()}
                            {!historyLoading && historyLogs.length > 0 && (
                                <span className="text-micro font-black uppercase tracking-widest text-content-3 mt-1 px-0.5">
                                    Todo lo que pasó
                                </span>
                            )}
                            {!historyLoading && historyLogs.length === 0 && (
                                <EmptyState compact icon={History} title="Sin cambios" />
                            )}
                            {!historyLoading && historyLogs.map(log => {
                                const d = log.details || {};
                                // Por `user_id` primero: es el id del empleado y no cambia. El
                                // `user_name` es lo que se escribió ESE día — la misma persona
                                // figura como «EDWIN NUÑEZ» y como «EDWIN ALEXANDER NUNEZ JOYA».
                                const empPhoto = quienEs(empPhotoMap, log.user_id, log.user_name);
                                // La solicitud que originó esta entrada, si la hubo. El log
                                // guarda `request_id` y los nombres, pero NO el motivo que se
                                // escribió al pedir — ese vive en la solicitud y se cruza acá.
                                const sol = d.request_id
                                    ? historySolicitudes.find(s => s.id === d.request_id)
                                    : null;
                                const sucName = log.action === 'MINMAX_ZERO_ALL_BRANCHES' ? 'Todas las sucursales' : (nombreDe(d.sucursal_id) || '');
                                // El `badge:` del fallback viejo no lo leía nadie —`Badge` va
                                // por `variante`— así que una acción sin entrada salía con el
                                // código crudo Y sin color. Ahora al menos sale neutra.
                                const meta = MINMAX_HISTORY_ACTION_META[log.action] || { label: log.action, variante: 'neutral' };
                                const dt = new Date(log.created_at);
                                const dateStr = dt.toLocaleDateString('es-SV', { day: 'numeric', month: 'short', year: 'numeric' });
                                const timeStr = hora12(dt);
                                const fmt = v => v == null ? '—' : v;
                                return (
                                    <div key={log.id} data-surface="card" className="flex items-start gap-3 px-3.5 py-3">
                                        {/* El canónico: el `<img>` a mano no traía aro de
                                            estado, y desde que el mapa guarda la FICHA (y no
                                            una URL suelta) hay `id` con qué resolverlo. */}
                                        <div className="shrink-0 mt-0.5">
                                            <AvatarConEstado emp={empPhoto ?? { name: log.user_name || '?' }} px={36} mostrarChip={false} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            {/* El rótulo del acto, no sólo el nombre. En una
                                                aprobación el de arriba es quien APROBÓ y el de
                                                abajo quien SOLICITÓ: sin decirlo, la cadena de
                                                firmas dice un nombre y esconde dos actos, y se
                                                lee como si el aprobador lo hubiera decidido
                                                solo. En todo lo demás, quien lo modificó. */}
                                            <div className="flex items-baseline justify-between gap-2 flex-wrap">
                                                <span className="text-label font-bold text-content-2 truncate">
                                                    <span className="text-micro font-semibold text-content-3 mr-1">
                                                        {d.requested_by_name ? 'Aprobó' : 'Modificó'}
                                                    </span>
                                                    {log.user_name || 'Sistema'}
                                                </span>
                                                <span className="text-micro text-content-3 shrink-0 tabular-nums">{dateStr} · {timeStr}</span>
                                            </div>
                                            <div className="flex items-center gap-2 mt-1 flex-wrap">
                                                <Badge variant={meta.variante} size="sm" className="shrink-0">{meta.label}</Badge>
                                                {log.action === 'MINMAX_MOTIVO_AJUSTE' ? (
                                                    <span className="text-label text-content-2 min-w-0">
                                                        <strong className="text-content">
                                                            {d.motivo ? (MOTIVO_AJUSTE[d.motivo]?.label ?? d.motivo) : 'Sin motivo'}
                                                        </strong>
                                                        {d.motivo === 'cliente_fijo' && d.cliente_unidades > 0 && d.cliente_dias > 0 && (
                                                            <span className="text-content-3"> · {d.cliente_unidades} cada {d.cliente_dias} días</span>
                                                        )}
                                                        {d.nota && <span className="text-content-3"> · {d.nota}</span>}
                                                    </span>
                                                ) : (<>
                                                <span className="text-label text-content-2 tabular-nums">
                                                    <span className="text-micro text-content-3 font-bold mr-0.5">Mín</span>
                                                    {d.old_min !== d.new_min && <span className="text-content-3">{fmt(d.old_min)} → </span>}
                                                    <strong className="text-content">{fmt(d.new_min)}</strong>
                                                </span>
                                                <span className="text-label text-content-2 tabular-nums">
                                                    <span className="text-micro text-content-3 font-bold mr-0.5">Máx</span>
                                                    {d.old_max !== d.new_max && <span className="text-content-3">{fmt(d.old_max)} → </span>}
                                                    <strong className="text-content">{fmt(d.new_max)}</strong>
                                                </span>
                                                </>)}
                                                {sucName && <span className="text-micro text-content-3 ml-auto shrink-0">{sucName}</span>}
                                            </div>
                                            {/* Quién lo PIDIÓ. La fila nombra a quien hizo el
                                                cambio —es su acción en la bitácora— pero un
                                                ajuste aprobado no nació ahí, y sin esto la
                                                propuesta de la sala quedaba sin autor: se leía
                                                como si el aprobador lo hubiera decidido solo.
                                                Con cara, igual que arriba: un nombre suelto en
                                                un historial de caras se lee como texto, no como
                                                persona. */}
                                            {d.requested_by_name && (
                                                <div className="flex items-center mt-1.5">
                                                    <FirmaDeAjuste rotulo="Solicitó" quien={d.requested_by_name} persona={quienEs(empPhotoMap, d.requested_by_id, d.requested_by_name)} />
                                                </div>
                                            )}
                                            {/* El POR QUÉ de la solicitud y el de la decisión.
                                                La bitácora guarda quién y cuánto; el motivo se
                                                escribió en la solicitud.

                                                Salvo que ESTA sea la solicitud que rige hoy:
                                                entonces su motivo ya está arriba, en la tarjeta
                                                de «Vigente», y repetirlo dos renglones más abajo
                                                hace leer dos hechos donde hay uno. */}
                                            {/* El porqué de «0 en todas las salas»: obligatorio
                                                desde el 2026-09-28 y guardado en la bitácora. */}
                                            {log.action === 'MINMAX_ZERO_ALL_BRANCHES' && d.nota && (
                                                <p className="text-micro text-content-3 mt-1 leading-relaxed">
                                                    <span className="font-semibold">
                                                        {d.motivo === 'ya_no_rota' ? `${MOTIVO_AJUSTE.ya_no_rota.label}:` : 'Por qué:'}
                                                    </span> {d.nota}
                                                </p>
                                            )}
                                            {sol?.reason && sol.id !== historyRow._ajuste_solicitud_id && (
                                                <p className="text-micro text-content-3 mt-1 leading-relaxed">
                                                    <span className="font-semibold">Motivo:</span> {sol.reason}
                                                </p>
                                            )}
                                            {(sol?.decision_note || d.note) && sol?.id !== historyRow._ajuste_solicitud_id && (
                                                <p className="text-micro text-content-3 mt-0.5 leading-relaxed">
                                                    <span className="font-semibold">Al aprobar:</span> {sol?.decision_note || d.note}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                </CuerpoDialogo>
            </ModalShell>
            )}

            <PhotoLightbox src={zoomPhoto} alt="Foto del producto" onClose={() => setZoomPhoto(null)} />

            {/* ── Confirm publish modal ── */}
            {/* El detalle de la regla y su sugerencia. `key` por producto·sala:
                abrirlo sobre otra fila monta un componente nuevo en vez de
                arrastrar el estado de la anterior — mismo criterio que
                MotivoAjusteModal. */}
            <ReglaDeDespachoModal
                key={reglaRow ? `regla-${reglaRow.erp_product_id}-${reglaRow._erp_sucursal_id}` : 'sin-regla'}
                open={!!reglaRow}
                row={reglaRow}
                guardando={aplicandoRegla}
                onVerReglas={puedeVerReglas ? () => { setReglaRow(null); navigate('/pedidos?tab=reglas'); } : null}
                onAceptar={async (min, max) => {
                    setAplicandoRegla(true);
                    // El MISMO camino que la celda de la tabla: escribe en el
                    // borrador o en el valor vigente según corresponda, y deja su
                    // línea en la bitácora. Un segundo escritor acá se desviaría
                    // el día que esa regla cambie.
                    await saveDraftPair(reglaRow.erp_product_id, reglaRow._erp_sucursal_id,
                        String(min), String(max), reglaRow.product_name);
                    setAplicandoRegla(false);
                    setReglaRow(null);
                }}
                onClose={() => setReglaRow(null)}
            />

            <MotivoAjusteModal
                key={motivoRow ? `${motivoRow.erp_product_id}-${motivoRow._erp_sucursal_id}` : 'sin-fila'}
                open={!!motivoRow}
                row={motivoRow}
                puedeYaNoRota={puedeYaNoRota}
                guardando={guardandoMotivo}
                onGuardar={guardarMotivo}
                onClose={() => setMotivoRow(null)}
            />

            {/* El ALCANCE se elige acá cuando hay filas ajustadas a mano, con el
                mismo criterio que el diálogo de recalcular: dos caminos que se
                distinguen por una condición no van en dos botones afuera.

                Antes no había elección — la pantalla mandaba siempre el barrido,
                que deja quieta toda fila con ajuste manual, y el número se
                enteraba después en un toast de 3.5 s. */}
            <ConfirmModal
                isOpen={publishConfirm.open}
                onClose={() => setPublishConfirm({ ...publishConfirm, open: false })}
                onConfirm={() => {
                    const soloSin = publishConfirm.modo === 'sin_ajuste';
                    const ids   = soloSin ? publishConfirm.idsSinAjuste : publishConfirm.idsTodos;
                    const fuera = soloSin ? publishConfirm.ajustadas : 0;
                    startDeferredPublish(ids, ids.length, fuera);
                }}
                title={`¿Publicar ${publishConfirm.count} borrador${publishConfirm.count !== 1 ? 'es' : ''}?`}
                message={
                    <div className="flex flex-col gap-3 text-left">
                        <p className="text-body font-medium leading-relaxed text-content-3">
                            Se aplicará el Mín/Máx en {nombreDe(selectedErp)}. Tienes 5 segundos para cancelar.
                        </p>
                        {publishConfirm.ajustadas > 0 && (
                            <>
                                <p className="text-body font-medium leading-relaxed text-content-3">
                                    <strong className="text-content-1">
                                        {publishConfirm.ajustadas} de ellos
                                    </strong>{' '}
                                    tienen hoy un Mín/Máx que salió de una solicitud aprobada
                                    {/* Crudo, igual que el badge AJUSTADO de la fila: `manual_por`
                                        guarda lo que devolvió `auth.email()`, que a veces es un
                                        nombre y a veces una cuenta — no es `employees.name`. */}
                                    {publishConfirm.ajustePor ? `. El último, ${publishConfirm.ajustePor}` : ''}
                                    {publishConfirm.ajusteAt
                                        ? ` el ${fechaTexto(publishConfirm.ajusteAt, { day: '2-digit', month: 'short', year: 'numeric' })}`
                                        : ''}.
                                </p>
                                <SegmentedControl
                                    size="sm"
                                    label="Qué hacer con esos"
                                    value={publishConfirm.modo}
                                    onChange={m => setPublishConfirm(c => ({ ...c, modo: m }))}
                                    options={[
                                        { value: 'todos',      label: `Publicar los ${publishConfirm.count}` },
                                        { value: 'sin_ajuste', label: `Dejar esos ${publishConfirm.ajustadas} como están` },
                                    ]}
                                />
                                <p className="text-caption leading-relaxed text-content-3">
                                    {publishConfirm.modo === 'todos'
                                        ? `Los ${publishConfirm.count} borradores reemplazan lo que hay hoy, incluido lo que se aprobó por solicitud.`
                                        : `Se publican ${publishConfirm.idsSinAjuste.length}. Los otros ${publishConfirm.ajustadas} no cambian y su borrador sigue esperando.`}
                                </p>
                            </>
                        )}
                    </div>
                }
                confirmText="Publicar"
                cancelText="Cancelar"
                isDestructive={false}
            />

            {/* ── Confirm calcular modal ── */}
            <ConfirmModal
                isOpen={calcularConfirm.open}
                onClose={() => setCalcularConfirm({ open: false, mode: null })}
                onConfirm={() => { const m = calcularConfirm.mode; setCalcularConfirm({ open: false, mode: null }); m === 'all' ? handleRecalcularAll() : handleRecalcular(); }}
                title="¿Recalcular el Mín/Máx?"
                // El ALCANCE se elige acá, no con dos botones distintos afuera.
                // "Calcular esta sucursal" y "calcular todas" son la misma acción
                // con distinto alcance: dos botones gemelos obligaban a leerlos
                // enteros para ver en qué se diferencian, y el destructivo —todas—
                // quedaba a un clic sin confirmar cuál se había apretado.
                message={
                    <div className="flex flex-col gap-3 text-left">
                        <SegmentedControl
                            size="sm"
                            label="Alcance del cálculo"
                            value={calcularConfirm.mode ?? 'single'}
                            onChange={m => setCalcularConfirm(c => ({ ...c, mode: m }))}
                            options={[
                                { value: 'single', label: nombreDe(selectedErp) },
                                { value: 'all',    label: 'Todas las sucursales' },
                            ]}
                        />
                        <p className="text-body font-medium leading-relaxed text-content-3">
                            {calcularConfirm.mode === 'all'
                                ? 'Se crean borradores nuevos para todas las sucursales. Reemplazan a los borradores sin publicar.'
                                : `Se crean borradores nuevos para ${nombreDe(selectedErp)}. Reemplazan a los borradores sin publicar.`}
                        </p>
                    </div>
                }
                confirmText="Calcular"
                cancelText="Cancelar"
                isDestructive={false}
            />

            {/* ── La sala tiene borradores: descartarlos y recalcular, o nada ── */}
            <ConfirmModal
                isOpen={descartarYCalcular}
                onClose={() => setDescartarYCalcular(false)}
                onConfirm={handleDescartarYRecalcular}
                title={`${nombreDe(selectedErp)} tiene ${draftCount} borrador${draftCount !== 1 ? 'es' : ''} sin revisar`}
                message={`Para recalcular, primero hay que descartarlos. Vuelven al Mín/Máx publicado y el cálculo nuevo crea los suyos. No se puede deshacer.`}
                confirmText="Descartar y recalcular"
                cancelText="Cancelar"
                isDestructive={true}
            />

            {/* ── Confirm discard individual draft modal ── */}
            <ConfirmModal
                isOpen={discardRowConfirm.open}
                onClose={() => setDiscardRowConfirm({ open: false, row: null })}
                onConfirm={() => { const r = discardRowConfirm.row; setDiscardRowConfirm({ open: false, row: null }); discardDraft(r); }}
                title="¿Descartar borrador?"
                message={`"${discardRowConfirm.row?.product_name ?? ''}" vuelve al Mín/Máx publicado. No se puede deshacer.`}
                confirmText="Descartar"
                cancelText="Cancelar"
                isDestructive={true}
            />

            {/* ── Confirm poner 0 en producto de alta rotación ── */}
            <ConfirmModal
                isOpen={zeroOutConfirm.open}
                onClose={() => setZeroOutConfirm({ open: false, row: null, pendingCell: null, pendingPair: null })}
                onConfirm={() => {
                    const { row, pendingCell, pendingPair } = zeroOutConfirm;
                    setZeroOutConfirm({ open: false, row: null, pendingCell: null, pendingPair: null });
                    if (pendingCell) saveDraftCell(pendingCell, { confirmed: true });
                    else if (pendingPair) saveDraftPair(...pendingPair, { confirmed: true });
                    else zeroOutRow(row);
                }}
                title="¿Poner 0 en producto de alta rotación?"
                message={`"${zeroOutConfirm.row?.product_name ?? ''}" es clase ${zeroOutConfirm.row?.draft_abc_class || zeroOutConfirm.row?.abc_class || '?'} con ${Number(zeroOutConfirm.row?.daily_velocity ?? 0).toFixed(1)} und/día. ¿Pones el Mín/Máx en 0?`}
                confirmText="Poner 0"
                cancelText="Cancelar"
                isDestructive={true}
            />

            {/* ── 0 en todas las salas: pide el porqué (obligatorio) ── */}
            <CeroEnTodasModal
                key={zeroAllConfirm.row?.erp_product_id ?? 'ninguno'}
                open={zeroAllConfirm.open}
                row={zeroAllConfirm.row}
                puedeYaNoRota={puedeYaNoRota}
                onClose={() => setZeroAllConfirm({ open: false, row: null })}
                onConfirmar={async (motivo) => {
                    const ok = await handleZeroAllBranches(zeroAllConfirm.row, motivo);
                    if (ok) setZeroAllConfirm({ open: false, row: null });
                }}
            />

            {/* ── Confirm discard all modal ── */}
            <ConfirmModal
                isOpen={discardConfirm}
                onClose={() => setDiscardConfirm(false)}
                onConfirm={handleDiscardAll}
                title={`¿Descartar ${draftCount} borrador${draftCount !== 1 ? 'es' : ''}?`}
                /* El segundo párrafo existe porque este botón limpia DOS cosas y
                   sólo una está en pantalla: el diálogo prometía 38 y el aviso
                   volvía con 735. Se nombra antes, no después. */
                message={
                    <div className="flex flex-col gap-3 text-left">
                        <p className="text-body font-medium leading-relaxed text-content-3">
                            Se descartan los valores calculados de {nombreDe(selectedErp)} y vuelven
                            al Mín/Máx publicado. No se puede deshacer.
                        </p>
                        {aDescartar.sinDatos > 0 && (
                            <p className="text-body font-medium leading-relaxed text-content-3">
                                Además se limpiarán{' '}
                                <strong className="text-content-1">
                                    {aDescartar.sinDatos.toLocaleString('es-SV')} productos sin ventas suficientes
                                </strong>{' '}
                                para calcular. No salen en esta lista y vuelven solos en el próximo cálculo.
                                El total será {aDescartar.total.toLocaleString('es-SV')}.
                            </p>
                        )}
                    </div>
                }
                confirmText="Descartar"
                cancelText="Cancelar"
                isDestructive={true}
                isProcessing={discardingAll}
            />

            {/* ── Confirm hide filtered modal (7A.6) ── */}
            <ConfirmModal
                isOpen={!!hideFilteredConfirm}
                onClose={() => setHideFilteredConfirm(false)}
                onConfirm={hideFiltered}
                title={`¿${hideFilteredConfirm === 'marcadas' ? 'Quitar' : 'Ocultar'} ${idsAOcultar.length} producto${idsAOcultar.length !== 1 ? 's' : ''}?`}
                message={extra
                    ? `${idsAOcultar.length === 1 ? 'Queda oculto y sin Mín/Máx. Para verlo' : 'Quedan ocultos y sin Mín/Máx. Para verlos'} otra vez: Estado › Ocultos. El borrador se pierde.`
                    : `Los productos de "${filterLabel}" en ${nombreDe(selectedErp)} quedarán ocultos, con el Mín/Máx en borrador 0/0. Puedes revertirlo desde el filtro de ocultos.`}
                confirmText={hideFilteredConfirm === 'marcadas' ? 'Quitar' : 'Ocultar'}
                cancelText="Cancelar"
                isDestructive={true}
                isProcessing={hidingFiltered}
            />
        </div>
    );
}
