import React, { Suspense, lazy, useState, useEffect, useCallback, useRef, forwardRef, useImperativeHandle, useMemo } from 'react';
import { PRINCIPIO_PRESETS, editorDePrincipios, principiosParaGuardar, ubicacionesEditables, ubicacionesParaGuardar } from '@nucleo/utils/edicionDeProducto';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import Notice from '../../components/common/Notice';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { useAuth } from '@nucleo/context/AuthContext';
import {
    Package, FlaskConical, Check,
    ChevronLeft, ChevronRight, ChevronDown, AlertTriangle, Info,
    Camera, TrendingDown, ShieldAlert, Plus, X, Building2, Tag,
    Sparkles, History, MapPin, Search, Eye, RotateCcw, Ban, EyeOff, Smartphone, PackageSearch, ImagePlus, Pencil, Percent, PackagePlus,
} from 'lucide-react';
import LiquidModal from '../../components/common/LiquidModal';
import { EditorDePrecios } from './EditorDePrecios';
import { PreciosDelLaboratorio, ResumenDePreciosPorLaboratorio } from './PreciosPorLaboratorio';
import LiquidSelect from '../../components/common/LiquidSelect';
import FilterBar from '../../components/common/FilterBar';
import StatCard from '../../components/common/StatCard';
import CarrilCards from '../../components/common/CarrilCards';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import TablePagination from '../../components/common/TablePagination';
// Los dos se abren con un clic; el editor trae `react-easy-crop` (~20 kB).
// La extensión va EXPLÍCITA. `ExpedienteMovil.jsx` y `expedienteMovil.js` son
// dos archivos que solo difieren en la primera letra, y macOS no distingue
// mayúsculas: sin extensión, Vite prueba `.js` antes que `.jsx`, encuentra el
// módulo de hooks y falla con «"default" is not exported». Rompía el build
// entero, no solo esta vista.
import ExpedienteMovil from '../../components/common/ExpedienteMovil.jsx';
import { useExpedienteMovil } from '../../components/common/usarExpediente';
import { formatMoney } from '@nucleo/utils/formatNumber';
import SrsBuscadorWidget from '../../components/srs/SrsBuscadorWidget';
const SrsEnriquecerModal = lazy(() => import('../../components/srs/SrsEnriquecerModal'));
// La ficha completa del producto (2026-12-21): crear y cambiar sus datos,
// presentaciones y códigos. Sólo se baja al abrirla.
const FichaDeProducto = lazy(() => import('./FichaDeProducto'));
import SegmentedControl from '../../components/common/SegmentedControl';
import {
    guardarPrincipiosActivos,
    updateProductCategoria, insertProductCategory, guardarUbicacionesProducto,
    updateProductDevolutivo, updateProductFoto, fetchVisibleEnApp, setVisibleEnApp, fetchEsInsumo, marcarInsumo, fetchProductCounts,
    fetchIdsModificadosDesde, fetchIdsPorMargen, fetchProductsList, fetchIndicadoresDeCatalogo, fetchProductDetail,
    fetchPrincipiosDeProducto,
} from '@nucleo/data/productos';
import PortalInput from '../../components/common/PortalInput';
import AvisoParecidos from '../../components/common/AvisoParecidos';
import CargadorDeFoto from '../../components/common/CargadorDeFoto';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import {
    COLUMNAS_DE_PRECIO, NIVELES_DE_MARGEN, NIVELES_DE_PRECIO, nivelesVisibles,
    calcMargin, worstMarginOf, specialLossKeys, specialLossLabel, marginLabel,
    clasificarCompras, comprasOrdenadas, historialDePreciosSinRepetir,
} from '@nucleo/utils/preciosDeProducto';
import { subirFotoDeCatalogo } from '@plataforma/fotoConMiniatura';
import { medirHaloDeFoto } from '@plataforma/fotoDeProducto';
import { anotarMedidaDeFoto } from '@nucleo/data/fotosProductos';
import { LoadingState } from '../../components/common/StateViews';
import FotoMiniatura from '../../components/common/FotoMiniatura';


// Los niveles de precio y cuáles ve cada cargo viven en el núcleo
// (`utils/preciosDeProducto`): la app los muestra igual.
const PRICE_FIELDS = NIVELES_DE_PRECIO;
const PRICE_SELECT = COLUMNAS_DE_PRECIO;
// Los niveles que cuentan para el margen (sin Premium ni Precio 7): núcleo.
const MARGIN_FIELDS = NIVELES_DE_MARGEN;
// internal FK fields that should never appear in the changelog UI
const CHANGELOG_HIDDEN = new Set(['laboratorio_id']);

// ── Helpers ───────────────────────────────────────────────────────────────────

// Las escrituras de la ficha devuelven `{ data, error }` y no lanzan: sin mirar
// el error, una falla decía «Guardado» igual (H26).
function conError(res) {
    if (res?.error) throw res.error;
    return res;
}

function fmtP(v) {
    if (v == null || v === '' || parseFloat(v) === 0) return '—';
    return formatMoney(v);
}

// ── MarginPct ─────────────────────────────────────────────────────────────────

function MarginPct({ pct }) {
    if (pct === null) return <span className="text-micro text-content-3">—</span>;
    const cls = pct < 0 ? 'text-danger-text' : pct < 15 ? 'text-warning-text' : 'text-success-text';
    return <span className={`text-micro font-bold tabular-nums ${cls}`}>{pct.toFixed(1)}%</span>;
}

// ── MarginStatCards ───────────────────────────────────────────────────────────

function MarginStatCards({ stats, loading, filterMargin, onFilter, productStats, productStatsLoading, filterNuevos, onFilterNuevos, filterModificados, onFilterModificados, modificadosStats, modificadosLoading }) {
    const perdidaCount = stats?.perdidaIds?.size ?? 0;
    const bajoCount    = stats?.bajoIds?.size    ?? 0;
    // H34: si la cuenta falló, la tarjeta dice «—» y no 0. «0 en pérdida»
    // después de un error de lectura se lee como «no hay productos en pérdida».
    const sinMargen = !!stats?.error;
    const sinConteo = !!productStats?.error;
    const sinModificados = !!modificadosStats?.error;

    // El fondo, el borde y la sombra los pone `StatCard` con `data-surface`; acá
    // solo queda lo que la tarjeta no puede deducir sola.
    const statText   = 'text-content-2';
    const statIconBg = 'bg-chart-1/10';

    const filterCardDef = [
        {
            id: 'perdida',
            Icon: ShieldAlert,
            label: 'Con pérdida',
            sub: 'precio < costo',
            count: perdidaCount,
            tono: 'danger',
            iconBg: filterMargin === 'perdida'
                ? 'bg-surface-card'
                : 'bg-danger/10',
            iconColor: 'text-danger-text',
            countColor: perdidaCount > 0
                ? 'text-danger-text'
                : 'text-content-3',
        },
        {
            id: 'bajo',
            Icon: TrendingDown,
            label: 'Margen bajo',
            sub: '< 15% en algún precio',
            count: bajoCount,
            tono: 'warning',
            iconBg: filterMargin === 'bajo'
                ? 'bg-surface-card'
                : 'bg-warning/10',
            iconColor: 'text-warning-text',
            countColor: bajoCount > 0
                ? 'text-warning-text'
                : 'text-content-3',
        },
    ];

    // El fondo de la tarjeta ya no se elige acá: lo pone `data-surface="card"` y
    // el estado va por `tono`. Queda solo el color del ÍCONO, que sí es dato.
    const nuevosIconBg = filterNuevos
        ? 'bg-surface-card'
        : 'bg-success/10';

    return (
        // Una sola fila: las que no entren se alcanzan deslizando (§17.0).
        <CarrilCards ariaLabel="Resumen del catálogo">
            {/* Era la MISMA tarjeta escrita a mano —icono, valor, rótulo y
                detalle—, con su propio `rounded-2xl` y su propio `min-w`. Por eso
                en la fila convivía con otro radio y otro ancho. */}
            <StatCard
                icon={Package} iconBg={statIconBg} iconCls="text-brand-text"
                label="Activos"
                value={sinConteo ? '—' : (productStats?.activos ?? 0).toLocaleString('es-SV')} valueCls={statText}
                sub={sinConteo ? 'no se pudo contar' : (productStats?.inactivos ?? 0) > 0
                    ? `${(productStats.inactivos).toLocaleString('es-SV')} inactivos` : undefined}
                loading={productStatsLoading}
            />

            {/* §16.x — estas tarjetas de métrica eran la misma anatomía escrita
                a mano. `StatCard` ya la tenía, con la × al estar activa incluida. */}
            <StatCard
                icon={Sparkles} iconBg={nuevosIconBg} iconCls="text-success-text"
                label="Nuevos"                 sub={`agregados en ${fechaTexto(hoySV(), { month: 'long' })}`}
                value={productStatsLoading || sinConteo ? '–' : (productStats?.nuevos ?? 0).toLocaleString('es-SV')}
                valueCls="text-success-text"
                tono="brand" active={filterNuevos}
                loading={productStatsLoading}
                onClick={onFilterNuevos}
            />

            <StatCard
                icon={History} iconBg={filterModificados ? 'bg-surface-card' : 'bg-warning/10'} iconCls="text-warning-text"
                label="Modificados" sub={sinModificados ? 'no se pudo contar' : 'precios o datos cambiados'}
                value={modificadosLoading || sinModificados ? '–' : (modificadosStats?.count ?? 0).toLocaleString('es-SV')}
                valueCls={(modificadosStats?.count ?? 0) > 0 ? 'text-warning-text' : 'text-content-3'}
                tono="warning" active={filterModificados}
                loading={modificadosLoading}
                onClick={onFilterModificados}
            />

            {/* Divider */}

            {/* Filter cards */}
            {filterCardDef.map(c => {
                const active = filterMargin === c.id;
                return (
                    <StatCard key={c.id}
                        icon={c.Icon} iconBg={c.iconBg} iconCls={c.iconColor}
                        label={c.label} sub={sinMargen ? 'no se pudo contar' : c.sub}
                        value={loading || sinMargen ? '–' : c.count.toLocaleString('es-SV')} valueCls={c.countColor}
                        tono={c.tono} active={active}
                        loading={loading}
                        onClick={() => onFilter(c.id)}
                    />
                );
            })}
        </CarrilCards>
    );
}


// ── PrincipiosEditor ──────────────────────────────────────────────────────────

const PA_PRESETS = PRINCIPIO_PRESETS;

const PrincipiosEditor = forwardRef(function PrincipiosEditor({ productId, initial, onSaved }, ref) {
    const [items, setItems] = useState([]);
    const [preset, setPreset] = useState(null); // null | 'Insumo' | 'No aplica'
    const [savingPA, setSavingPA] = useState(false);
    const skipNextAutosave = useRef(true);

    useEffect(() => {
        skipNextAutosave.current = true;
        // De lo guardado al editor: núcleo (`editorDePrincipios`), el mismo del teléfono.
        const ed = editorDePrincipios(initial ?? []);
        setPreset(ed.preset);
        setItems(ed.items);
    }, [initial]);

    const selectPreset = (p) => {
        if (preset === p) {
            setPreset(null);
            setItems([{ nombre: '', concentracion: '', orden: 0, _key: Date.now() }]);
        } else {
            setPreset(p);
            setItems([]);
        }
    };

    const addItem = () =>
        setItems(prev => [...prev, { nombre: '', concentracion: '', orden: prev.length, _key: Date.now() }]);
    const removeItem = key =>
        setItems(prev => prev.length > 1 ? prev.filter(p => p._key !== key) : [{ nombre: '', concentracion: '', orden: 0, _key: Date.now() }]);
    const updateItem = (key, field, value) =>
        setItems(prev => prev.map(p => p._key === key ? { ...p, [field]: value } : p));

    const save = async ({ quiet = false } = {}) => {
        setSavingPA(true);
        try {
            const { rows, text, saved } = principiosParaGuardar(productId, { preset, items });
            // Borra, inserta, escribe el texto y anota (D3).
            conError(await guardarPrincipiosActivos(productId, rows, text));
            if (!quiet) useToastStore.getState().showToast('Guardado', 'Principios activos actualizados.', 'success');
            if (onSaved) onSaved(saved, text || null);
        } catch (e) {
            useToastStore.getState().showToast('Error', mensajeAmigable(e), 'error');
            throw e;
        } finally {
            setSavingPA(false);
        }
    };

    // Autosave: persist automatically shortly after items/preset settle (no explicit Guardar).
    useEffect(() => {
        if (skipNextAutosave.current) { skipNextAutosave.current = false; return; }
        const t = setTimeout(() => { save({ quiet: true }); }, 700);
        return () => clearTimeout(t);
    }, [items, preset]); // eslint-disable-line react-hooks/exhaustive-deps

    useImperativeHandle(ref, () => ({ save }));
    const numCls = 'text-content-3';
    const rmBtn  = 'text-content-3 hover:text-danger-text hover:bg-danger/10';
    const addCls = 'text-content-3 hover:text-brand-text';

    // `presetChipBase/On/Off` vivían acá: el riel de `SegmentedControl` escrito
    // a mano. Se fueron con los chips (2026-07-28).

    return (
        <div className="space-y-2">
            <SegmentedControl
                size="sm"
                label="Presentación sugerida"
                value={preset}
                onChange={selectPreset}
                options={PA_PRESETS.map(p => ({ value: p, label: p }))}
            />

            {/* Input list — hidden when a preset is active */}
            {!preset && (
                <>
                    {items.map((item, idx) => (
                        <div key={item._key} className="flex items-center gap-1.5">
                            <span className={`text-micro font-bold w-3 text-right shrink-0 ${numCls}`}>{idx + 1}</span>
                            <PortalInput
                                aria-label="Nombre del principio activo"
                                value={item.nombre}
                                onChange={e => updateItem(item._key, 'nombre', e.target.value)}
                                placeholder="Nombre del principio"
                                compact
                                className="flex-1 min-w-0"
                            />
                            <PortalInput
                                aria-label="Concentración del principio activo"
                                value={item.concentracion || ''}
                                onChange={e => updateItem(item._key, 'concentracion', e.target.value)}
                                placeholder="Cant."
                                compact
                                inputClassName="text-center"
                                className="w-[58px] shrink-0"
                            />
                            <Button variant="ghost" size="xs" icon={X} iconOnly className={rmBtn} onClick={() => removeItem(item._key)} />
                        </div>
                    ))}
                    <div className="flex items-center gap-2 pt-1">
                        <Button variant="ghost" icon={Plus} className={addCls} onClick={addItem}>Agregar principio</Button>
                        {savingPA && (
                            <LoadingState variant="inline" size="sm" label="Guardando…" />
                        )}
                    </div>
                </>
            )}
        </div>
    );
});

// ── CategoryEditor ────────────────────────────────────────────────────────

const CategoryEditor = forwardRef(function CategoryEditor({ productId, initial, categories, onCategoryCreated, onCategoryUpdated }, ref) {
    const [selected, setSelected] = useState(initial || '');
    const [savingCat, setSavingCat] = useState(false);
    const skipNextAutosave = useRef(true);

    useEffect(() => { skipNextAutosave.current = true; setSelected(initial || ''); }, [initial]);

    const catOpts = categories.map(c => ({ value: c, label: c }));

    const save = async ({ quiet = false } = {}) => {
        setSavingCat(true);
        try {
            conError(await updateProductCategoria(productId, selected));
            if (!quiet) useToastStore.getState().showToast('Guardado', 'Categoría actualizada.', 'success');
            onCategoryUpdated?.(productId, selected || null);
        } catch (e) {
            useToastStore.getState().showToast('Error', mensajeAmigable(e), 'error');
            throw e;
        } finally {
            setSavingCat(false);
        }
    };

    // Autosave: persist immediately whenever the selection changes (no explicit Guardar).
    useEffect(() => {
        if (skipNextAutosave.current) { skipNextAutosave.current = false; return; }
        save({ quiet: true });
    }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

    const handleCreate = async (nombre) => {
        try {
            conError(await insertProductCategory(nombre));
            setSelected(nombre);
            if (onCategoryCreated) onCategoryCreated(nombre);
        } catch (e) {
            useToastStore.getState().showToast('Error', mensajeAmigable(e), 'error');
        }
    };

    useImperativeHandle(ref, () => ({ save, getValue: () => selected }));

    return (
        <div>
            <LiquidSelect
                value={selected}
                onChange={setSelected}
                options={catOpts}
                placeholder="Sin categoría"
                icon={Tag}
                creatable
                onCreateOption={handleCreate}
            />
            {savingCat && (
                <LoadingState variant="inline" size="sm" label="Guardando…" className="mt-1.5" />
            )}
        </div>
    );
});

// ── LocationGrid ──────────────────────────────────────────────────────────────

const LocationGrid = forwardRef(function LocationGrid({ productId, initial, branches }, ref) {
    const [locs, setLocs] = useState([]);

    useEffect(() => {
        if (!branches) return;
        setLocs(ubicacionesEditables(branches, initial || [])); // eslint-disable-line react-hooks/set-state-in-effect -- deriva la grilla de ubicaciones desde branches/initial
    }, [initial, branches]);

    const setField = (i, field, value) =>
        setLocs(ls => ls.map((l, j) => j === i ? { ...l, [field]: value } : l));


    const save = async ({ quiet = false } = {}) => {
        try {
            const { toUpsert, toDelete } = ubicacionesParaGuardar(productId, locs);
            conError(await guardarUbicacionesProducto(productId, toUpsert, toDelete));
            if (!quiet) useToastStore.getState().showToast('Guardado', 'Ubicaciones actualizadas.', 'success');
        } catch (e) {
            useToastStore.getState().showToast('Error', mensajeAmigable(e), 'error');
            throw e;
        }
    };

    useImperativeHandle(ref, () => ({ save }));


    if (!locs.length) return (
        <p className={`text-label italic ${'text-content-3'}`}>Sin sucursales.</p>
    );

    const labelCls = 'text-content-3';

    return (
        <div className="space-y-2">
            {locs.map((loc, i) => {
                const isSala       = loc.view === 'sala';
                const isMainBodega = loc.branch_type === 'BODEGA';
                const hasSala      = loc.numero.trim() || loc.peldano.trim();
                const hasBodega    = loc.bodega_numero.trim() || loc.bodega_peldano.trim();
                const hasData      = hasSala || hasBodega;

                const rowBg =
                    hasData ? 'bg-chart-1/10 border-chart-1/30' : 'bg-surface-card-hover border-divider';

                return (
                    <div key={loc.branch_id} className={`rounded-xl border px-3.5 py-2.5 transition-colors ${rowBg}`}>
                        {/* Header: branch name + view toggle */}
                        <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                                <span className={`text-label font-black ${'text-content-2'}`}>{loc.branch_name}</span>
                                <Badge variant={loc.branch_type === 'BODEGA' ? 'warning' : 'chart-1'} size="sm">
                                    {loc.branch_type === 'BODEGA' ? 'Bodega' : 'Farmacia'}
                                </Badge>
                                {hasSala && !hasBodega && <span className={`text-micro ${'text-chart-1-text'}`}>Sala</span>}
                                {hasBodega && !hasSala && <span className={`text-micro ${'text-warning-text'}`}>Bodega int.</span>}
                                {hasSala && hasBodega && <span className={`text-micro ${'text-success-text'}`}>Sala + Bodega</span>}
                            </div>
                            {!isMainBodega && (
                                <SegmentedControl
                                    size="sm" tone="chart-9"
                                    options={[{ value: 'sala', label: 'Sala' }, { value: 'bodega', label: 'Bodega int.', tone: 'warning' }]}
                                    value={isSala ? 'sala' : 'bodega'}
                                    onChange={v => setField(i, 'view', v)} label="Vista de ubicación" />
                            )}
                        </div>

                        {/* Inputs */}
                        <div className="flex items-end gap-3">
                            {isSala && (
                                <div className={`flex rounded-lg p-0.5 gap-0.5 self-start mt-0.5 ${'bg-surface-card-hover'}`}>
                                    <SegmentedControl
                                        size="sm" tone="chart-9"
                                        options={[{ value: 'vitrina', label: 'Vit.' }, { value: 'estante', label: 'Est.' }]}
                                        value={loc.tipo} onChange={v => setField(i, 'tipo', v)}
                                        label="Tipo de ubicación" className="self-start mt-0.5" />
                                </div>
                            )}
                            {!isSala && !isMainBodega && (
                                <span className={`text-micro font-bold self-center ${'text-warning-text'}`}>Bodega interna</span>
                            )}
                            {isMainBodega && (
                                <span className={`text-micro font-bold self-center ${'text-warning-text'}`}>Bodega principal</span>
                            )}
                            <div className="flex gap-2 flex-1">
                                <div className="flex-1">
                                    <p className={`text-micro font-semibold mb-1 ${labelCls}`}>N°</p>
                                    <PortalInput
                                        aria-label={isSala ? "N° de ubicación en sala" : "N° de ubicación en bodega"}
                                        value={isSala ? loc.numero : loc.bodega_numero}
                                        onChange={e => setField(i, isSala ? 'numero' : 'bodega_numero', e.target.value)}
                                        placeholder="—"
                                        maxLength={4}
                                        compact
                                        inputClassName="text-center font-bold"
                                    />
                                </div>
                                <div className="flex-1">
                                    <p className={`text-micro font-semibold mb-1 ${labelCls}`}>Peldaño</p>
                                    <PortalInput
                                        aria-label={isSala ? "Peldaño en sala" : "Peldaño en bodega"}
                                        value={isSala ? loc.peldano : loc.bodega_peldano}
                                        onChange={e => setField(i, isSala ? 'peldano' : 'bodega_peldano', e.target.value)}
                                        placeholder="—"
                                        maxLength={4}
                                        compact
                                        inputClassName="text-center font-bold"
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })}
        </div>
    );
});

// inject lightbox keyframe once
if (typeof document !== 'undefined' && !document.getElementById('lb-style')) {
    const s = document.createElement('style');
    s.id = 'lb-style';
    s.textContent = '@keyframes lightbox-in { from { opacity:0; transform:scale(0.88) } to { opacity:1; transform:scale(1) } }';
    document.head.appendChild(s);
}

// ── Purchase history helpers ──────────────────────────────────────────────────

const CLASIF_STYLE = {
    Nuevo:     { variante: 'success', Icon: Sparkles  },
    Reentrada: { variante: 'chart-3', Icon: RotateCcw },
    Regular:   { variante: 'chart-1', Icon: Package   },
};

const COLS_COMPRAS = [
    { key: 'fecha',     label: 'Fecha' },
    { key: 'proveedor', label: 'Proveedor' },
    { key: 'cant',      label: 'Cant.',       align: 'center' },
    { key: 'costo',     label: 'Costo unit.', align: 'right' },
];

function PurchaseHistorySection({ purchases, canSeeCosts = true, comoPanel = false }) {
    const [showAll, setShowAll] = useState(false);

    if (!canSeeCosts)
        return <p className="text-label text-content-3 italic">Sin permiso para ver costos de compra.</p>;

    if (!purchases || purchases.length === 0)
        return <p className="text-label text-content-3 italic">Sin historial de compras registrado.</p>;

    const clasificacion = clasificarCompras(purchases);
    const cs = clasificacion ? CLASIF_STYLE[clasificacion] : null;

    const rows = comprasOrdenadas(purchases);

    const allDates  = rows.map(r => new Date(r.purchase_receipts.fecha));
    const firstDate = allDates.length ? new Date(Math.min(...allDates)) : null;
    const lastDate  = allDates.length ? new Date(Math.max(...allDates)) : null;

    const visible   = showAll ? rows : rows.slice(0, 8);
    // En el teléfono la tabla de 4 columnas obliga a deslizar de lado dentro de
    // un expediente que ya scrollea: cada compra pasa a ser un bloque de dos
    // líneas, con el costo unitario —el dato por el que se abre este historial—
    // a la derecha y siempre visible.
    const filaCompraMovil = (row, i) => (
        <div key={i} className="flex items-baseline justify-between gap-3 py-2 border-b border-divider last:border-b-0">
            <div className="min-w-0">
                <p className="text-body-sm font-bold text-content truncate">
                    {row.purchase_receipts?.proveedor || 'Sin proveedor'}
                </p>
                <p className="text-caption text-content-3 tabular-nums">
                    {fmtDate(row.purchase_receipts?.fecha)} · {row.cantidad ?? '—'} u.
                </p>
            </div>
            <span className="shrink-0 text-body font-black tabular-nums text-content">
                {fmtCost(row.precio_unitario)}
            </span>
        </div>
    );
    const fmtDate   = d => d ? fechaTexto(d, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
    const fmtCost   = v => v != null && parseFloat(v) > 0 ? formatMoney(v, { decimales: 4 }) : '—';

    return (
        <div className="space-y-3">
            {/* Classification badge + summary */}
            <div className="flex items-center gap-3 flex-wrap">
                {cs && (
                    <Badge variant={cs.variante} icon={cs.Icon} uppercase={false}>{clasificacion}</Badge>
                )}
                <span className="text-caption text-content-3">
                    Primera compra: <span className="font-semibold text-content-2">{fmtDate(firstDate)}</span>
                </span>
                <span className="text-micro text-content-3">·</span>
                <span className="text-caption text-content-3">
                    Última: <span className="font-semibold text-content-2">{fmtDate(lastDate)}</span>
                </span>
                <span className="text-micro text-content-3">·</span>
                <span className="text-caption text-content-3">
                    <span className="font-semibold text-content-2">{rows.length}</span> compra{rows.length !== 1 ? 's' : ''}
                </span>
            </div>

            {/* Cost history table */}
            {comoPanel ? (
                <div className="flex flex-col">{visible.map(filaCompraMovil)}</div>
            ) : (
                /* `movil={false}` con su motivo: en el teléfono esta rama no se
                   dibuja — `comoPanel` de arriba ya entrega las fichas, que es el
                   diseño hecho para el expediente. `plano` porque la sección vive
                   dentro de la fila expandida, que ya trae su superficie. */
                <DataTable columns={COLS_COMPRAS} plano dense movil={false} minWidth="480px">
                    {visible.map((row, i) => (
                        <DataRow key={i} index={i}>
                            <DataCell className="text-label text-content-2 whitespace-nowrap">
                                {fmtDate(row.purchase_receipts?.fecha)}
                            </DataCell>
                            <DataCell className="text-label text-content-2 max-w-[180px] truncate">
                                {row.purchase_receipts?.proveedor || '—'}
                            </DataCell>
                            <DataCell align="center" className="text-label text-content-2 tabular-nums">
                                {parseFloat(row.cantidad || 0).toLocaleString('es-SV')}
                            </DataCell>
                            <DataCell align="right" className="text-body-sm font-semibold text-content-2 tabular-nums">
                                {fmtCost(row.precio_unitario)}
                            </DataCell>
                        </DataRow>
                    ))}
                </DataTable>
            )}

            {rows.length > 8 && (
                <Button variant="ghost" onClick={() => setShowAll(v => !v)}>{showAll ? 'Ver menos' : `Ver ${rows.length - 8} compra${rows.length - 8 !== 1 ? 's' : ''} anterior${rows.length - 8 !== 1 ? 'es' : ''}`}</Button>
            )}
        </div>
    );
}

// 7B.6 — historial de precios vigentes (SCD2, distinto del changelog
// campo-a-campo de arriba). product_precios_history acumula una fila por
// corrida del sync aunque el precio no cambie (write-churn preexistente,
// fuera de alcance del changelog) — se colapsan acá los snapshots
// consecutivos idénticos por presentación, solo se muestran cambios reales.
function PriceHistorySection({ history, allowedPriceFields, comoPanel = false, canSeeCosts = false }) {
    const [showAll, setShowAll] = useState(false);

    const deduped = useMemo(() => historialDePreciosSinRepetir(history), [history]);

    if (deduped.length === 0)
        return <p className="text-label text-content-3 italic">Sin historial de precios registrado.</p>;

    const fmtDate = d => d ? fechaTexto(d, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
    const visible = showAll ? deduped : deduped.slice(0, 8);
    // Costo y margen de la viñeta en cada momento: así se ve si la
    // rentabilidad subió o bajó con cada compra (el costo lo mueve la compra).
    const conCosto = canSeeCosts && deduped.some(r => r.costo != null);
    const margenDe = (row) => calcMargin(row.vineta, row.costo);
    const celdaMargen = (row) => {
        const m = margenDe(row);
        const alerta = marginLabel(m);
        return m == null ? '—' : (
            <span className={alerta ? (alerta.variante === 'danger' ? 'text-danger-text' : 'text-warning-text') : ''}>{m.toFixed(1)} %</span>
        );
    };
    // Fecha y presentación son el encabezado del bloque; los siete niveles, la
    // misma escalera que la sección de precios. Como tabla son nueve columnas y
    // ~900px: el único historial del expediente que obligaba a deslizar.
    const filaPrecioMovil = (row, i) => (
        <div key={i} data-surface="card" className="rounded-card overflow-hidden mb-2 last:mb-0">
            <div className="flex items-baseline justify-between gap-3 px-3 py-2 border-b border-divider">
                <span className="text-body-sm font-bold text-content truncate">
                    {row.presentaciones?.tipo || '—'}
                </span>
                <span className="text-caption text-content-3 tabular-nums shrink-0">
                    {fmtDate(row.valid_from)}
                </span>
            </div>
            {allowedPriceFields.map(f => (
                <div key={f.key} className="flex items-baseline gap-3 px-3 py-1.5 border-b border-divider last:border-b-0">
                    <span className="flex-1 text-caption font-black uppercase tracking-widest text-content-2">{f.label}</span>
                    <span className="text-body-sm font-black tabular-nums text-content">{fmtP(row[f.key])}</span>
                </div>
            ))}
            {conCosto && (
                <div className="flex items-baseline gap-3 px-3 py-1.5">
                    <span className="flex-1 text-caption font-black uppercase tracking-widest text-content-2">Costo · margen</span>
                    <span className="text-body-sm font-black tabular-nums text-content">{fmtP(row.costo)} · {celdaMargen(row)}</span>
                </div>
            )}
        </div>
    );

    return (
        <div className="space-y-3">
            {comoPanel ? (
                <div className="flex flex-col">{visible.map(filaPrecioMovil)}</div>
            ) : (
                /* Las columnas de precio salen de `allowedPriceFields`, que
                   depende del nivel del usuario: la lista se arma acá una vez y
                   la fila la recorre igual, así que encabezado y celda no pueden
                   quedar corridos. `movil={false}` porque el teléfono usa la
                   rama `comoPanel` de arriba; `plano` porque la sección vive
                   dentro de la fila expandida, que ya trae su superficie. */
                <DataTable movil={false} plano dense minWidth="520px"
                    columns={[
                        { key: 'fecha', label: 'Fecha' },
                        { key: 'pres',  label: 'Presentación' },
                        ...allowedPriceFields.map(f => ({ key: f.key, label: f.label, align: 'right' })),
                        ...(conCosto ? [{ key: 'costo', label: 'Costo', align: 'right' }, { key: 'margen', label: 'Margen', align: 'right' }] : []),
                    ]}
                >
                    {visible.map((row, i) => (
                        <DataRow key={row.id_presentacion + '-' + row.valid_from + '-' + i} index={i}>
                            <DataCell className="text-label text-content-2 whitespace-nowrap">{fmtDate(row.valid_from)}</DataCell>
                            <DataCell className="text-label text-content-2">{row.presentaciones?.tipo || '—'}</DataCell>
                            {allowedPriceFields.map(f => (
                                <DataCell key={f.key} align="right" className="text-body-sm font-semibold text-content-2 tabular-nums">{fmtP(row[f.key])}</DataCell>
                            ))}
                            {conCosto && <DataCell align="right" className="text-body-sm font-semibold text-content-2 tabular-nums">{fmtP(row.costo)}</DataCell>}
                            {conCosto && <DataCell align="right" className="text-body-sm font-bold tabular-nums">{celdaMargen(row)}</DataCell>}
                        </DataRow>
                    ))}
                </DataTable>
            )}
            {deduped.length > 8 && (
                <Button variant="ghost" onClick={() => setShowAll(v => !v)}>{showAll ? 'Ver menos' : `Ver ${deduped.length - 8} cambio${deduped.length - 8 !== 1 ? 's' : ''} anterior${deduped.length - 8 !== 1 ? 'es' : ''}`}</Button>
            )}
        </div>
    );
}

// ── ExpandedProductRow ────────────────────────────────────────────────────────

// `comoPanel` devuelve el MISMO cuerpo sin el envoltorio `<tr><td colSpan>`.
// Es lo que permite que el expediente tenga dos envases sin dos versiones: la
// fila expandida de escritorio y el modal a pantalla completa del teléfono. Si
// fueran dos componentes, el día que alguien agregue una sección la agregaría en
// uno solo — que es exactamente cómo este proyecto acumuló las cuatro copias de
// la fila expandida que v2.62.4 tuvo que reunificar.
// `enModal` (2026-12-07): el mismo cuerpo dentro del panel de costado de
// escritorio. Sin fila de tabla, como `comoPanel`, pero con la tabla de precios
// de escritorio y no la escalera del teléfono.
export function ExpandedProductRow({ product, data, loadingRow, onPhotoUpdated, onPrinciplesUpdated, onReintentarPrincipios, onCategoryUpdated, onClose, categories, onCategoryCreated, comoPanel = false, enModal = false, onPreciosGuardados }) {
    const { maxPriceLevel, hasPermission } = useAuth();
    const sinFila = comoPanel || enModal;
    // Cambiar precios desde la ficha (2026-12-07): en escritorio, para quien
    // tiene la capacidad. La tabla de solo lectura se cambia por el editor.
    const puedeCambiarPrecios = hasPermission('productos_editar_precios') && !comoPanel;
    const [editandoPrecios, setEditandoPrecios] = useState(false);
    // Nombre, laboratorio, banderas, presentaciones y códigos: los mismos que
    // cambian precios (`productos_editar_datos`), en escritorio.
    const puedeEditarDatos = hasPermission('productos_editar_datos') && !comoPanel;
    const [editandoDatos, setEditandoDatos] = useState(false);
    const canSeeCosts = hasPermission('productos_ver_costos');

    // ── Expanded-row theme tokens ────────────────────────────────────────────
    const xk = {
        // `via-white` (blanco puro, sin alpha) y el hex crudo #EEF4FF eran los
        // dos únicos stops de esta familia que no pasaban por tokens — se
        // alinean con las otras 4 copias de la fila expandida (v2.62.4).
        container: 'bg-gradient-to-br from-chart-1/10 via-[var(--row-expand-sheen)] to-[var(--fila-expandida-fin)] border-t border-brand/[0.12]',
        loadingRow: 'bg-gradient-to-br from-chart-1/10 via-[var(--row-expand-sheen)] to-[var(--fila-expandida-fin)] border-t border-chart-1/30',
        loadingText: 'text-content-3',
        alertDanger: 'bg-danger/10 border-danger/30 text-danger-text',
        alertWarning: 'bg-warning/10 border-warning/30 text-warning-text',
        sectionLabel: 'text-caption font-black uppercase tracking-widest text-content-2',
        emptyPresentaciones: 'bg-surface-card-hover border-divider text-content-3',
        pricingWrapper: 'bg-surface-card border-divider shadow-sm',
        pricingThead: 'bg-brand/[0.05] border-b border-brand/[0.08]',
        pricingThText: 'text-content-3',
        pricingDivide: 'divide-y divide-divider',
        pricingRowChanged: 'bg-warning/10',
        pricingRowLoss: 'bg-danger/10',
        pricingRowNormal: 'bg-surface-card',
        pricingCellChanged: 'bg-warning/10',
        pricingValueChanged: 'text-warning-text',
        pricingValueNormal: 'text-content-2',
        pricingOldValue: 'text-content-3',
        pricingFactor: 'text-content-3',
        pricingCosto: 'text-content-3',
        changelog: 'bg-warning/10 border border-warning/30',
        changelogDate: 'bg-surface-card border-divider text-content-3',
        changelogField: 'text-content-2',
        changelogOld: 'text-content-3',
        changelogArrow: 'text-content-3',
        changelogNew: 'text-content',
        sinCambios: 'text-content-3 italic',
        divider: 'border-divider',
        vertDivider: 'bg-surface-card-hover',
        btnCancel: 'bg-surface-card border-divider text-content-3 hover:border-divider hover:text-content-2',
        srsBtnInactive: 'bg-surface-card-hover text-content-3 border-divider hover:bg-chart-3/10 hover:text-chart-3-text hover:border-chart-3/30',
        srsBtnActive: 'bg-chart-3/10 text-chart-3-text border-chart-3/30',
        srsDivider: 'border-divider',
    };

    const allowedPriceFields = useMemo(() => nivelesVisibles(maxPriceLevel), [maxPriceLevel]);
    const marginCheckFields = useMemo(() => allowedPriceFields.filter(f => f.key !== 'precio_7' && f.key !== 'premium'), [allowedPriceFields]);

    const [localFoto, setLocalFoto]       = useState(product.foto_url);
    const [showSrs, setShowSrs]           = useState(false);
    const [showInactive, setShowInactive] = useState(false);
    const [showAllLog, setShowAllLog]     = useState(false);
    const [devolutivo, setDevolutivo]           = useState(!!product.devolutivo);
    const [savingDevolutivo, setSavingDevolutivo] = useState(false);

    useEffect(() => { setDevolutivo(!!product.devolutivo); }, [product.devolutivo]);

    // ¿Se ve en el catálogo de la app de clientes? (2026-10-07)
    const [enApp, setEnApp] = useState(null);
    const [savingEnApp, setSavingEnApp] = useState(false);
    useEffect(() => {
        let vivo = true;
        fetchVisibleEnApp(product.id).then((v) => { if (vivo) setEnApp(v); })
            .catch((err) => console.error('TabCatalogo: no se pudo leer si se ve en la app', err));
        return () => { vivo = false; };
    }, [product.id]);
    const toggleEnApp = async () => {
        if (savingEnApp || enApp == null) return;
        setSavingEnApp(true);
        try {
            await setVisibleEnApp(product.id, !enApp, { producto: product.nombre });
            setEnApp(!enApp);
        } catch (err) {
            useToastStore.getState().showToast('Error', mensajeAmigable(err), 'error');
        } finally {
            setSavingEnApp(false);
        }
    };

    // ¿Es insumo? (2026-10-20): no se aparta en la sala, se encarga.
    const puedeMarcarInsumo = hasPermission('productos', 'can_edit');
    const [insumo, setInsumo] = useState(null);
    const [savingInsumo, setSavingInsumo] = useState(false);
    useEffect(() => {
        let vivo = true;
        fetchEsInsumo(product.id).then((v) => { if (vivo) setInsumo(v); })
            .catch((err) => console.error('TabCatalogo: no se pudo leer si es insumo', err));
        return () => { vivo = false; };
    }, [product.id]);
    const toggleInsumo = async () => {
        if (savingInsumo || insumo == null) return;
        setSavingInsumo(true);
        try {
            await marcarInsumo(product.id, !insumo, { producto: product.nombre });
            setInsumo(!insumo);
        } catch (err) {
            useToastStore.getState().showToast('Error', mensajeAmigable(err), 'error');
        } finally {
            setSavingInsumo(false);
        }
    };

    const toggleDevolutivo = async () => {
        if (savingDevolutivo) return;
        setSavingDevolutivo(true);
        const newVal = !devolutivo;
        const { error } = await updateProductDevolutivo(product.id, newVal, { producto: product.nombre });
        if (error) {
            useToastStore.getState().showToast('Error', mensajeAmigable(error), 'error');
        } else {
            setDevolutivo(newVal);
        }
        setSavingDevolutivo(false);
    };

    useEffect(() => { setLocalFoto(product.foto_url); }, [product.foto_url]);


    const handlePhotoConfirm = async (blob) => {
        const publicUrl = await subirFotoDeCatalogo(`${product.id}.jpg`, blob);
        const cacheBust = `${publicUrl}?t=${Date.now()}`;
        conError(await updateProductFoto(product.id, cacheBust, { producto: product.nombre }));
        medirHaloDeFoto(blob).then((h) => (h == null ? null : anotarMedidaDeFoto(product.id, cacheBust, h)));
        setLocalFoto(cacheBust);
        onPhotoUpdated(product.id, cacheBust);
        useToastStore.getState().showToast('Foto guardada', 'Imagen actualizada.', 'success');
    };

    if (loadingRow) {
        const cargando = (
            <LoadingState variant="inline" label="Cargando detalle…" />
        );
        if (sinFila) return <div className="px-5 py-6">{cargando}</div>;
        return (
            <tr className={xk.loadingRow}>
                <td colSpan={5} className="px-5 py-4">{cargando}</td>
            </tr>
        );
    }

    const changesMap = {};
    (data?.changelog || []).forEach(c => {
        if (!changesMap[c.id_presentacion]) changesMap[c.id_presentacion] = {};
        const ex = changesMap[c.id_presentacion][c.campo];
        if (!ex || new Date(c.detected_at) > new Date(ex.detected_at))
            changesMap[c.id_presentacion][c.campo] = { anterior: c.valor_anterior, detected_at: c.detected_at };
    });

    const precios    = data?.precios    || [];
    const prodLog    = (data?.prodLog || []).filter(c =>
        !(CHANGELOG_HIDDEN.has(c.campo) && !c.valor_anterior)
    );
    const principles = data?.principles || [];
    // Si la lectura de los principios falló, el editor no se pinta (2026-11-23):
    // abría vacío, y su guardado automático reemplazaba la lista entera.
    const principiosNoCargaron = !loadingRow && (!data || !!data.principlesError);
    const hasChanges = Object.keys(changesMap).length > 0 || prodLog.length > 0;

    const inactiveCount  = precios.filter(pp => pp.activo === false).length;
    const visiblePrecios = showInactive ? precios : precios.filter(pp => pp.activo !== false);

    const _now1 = new Date();
    const _startOfMonth1 = new Date(_now1.getFullYear(), _now1.getMonth(), 1);
    const thisMonthLog1 = prodLog.filter(c => new Date(c.detected_at) >= _startOfMonth1);
    const olderLog1     = prodLog.filter(c => new Date(c.detected_at) < _startOfMonth1);
    const displayLog1   = showAllLog ? prodLog : (thisMonthLog1.length > 0 ? thisMonthLog1 : prodLog.slice(0, 5));

    const worstOverall = precios.reduce((min, pp) => {
        const w = worstMarginOf(pp, marginCheckFields);
        if (w === null) return min;
        return min === null ? w : Math.min(min, w);
    }, null);

    const specialLossSet = precios.reduce((acc, pp) => {
        specialLossKeys(pp).forEach(k => acc.add(k));
        return acc;
    }, new Set());

    const cuerpo = (
                <div className="px-5 py-5 space-y-5">

                    {/* ── Alert banner ── */}
                    {worstOverall !== null && worstOverall < 15 && (
                        <div className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-label font-medium ${
                            worstOverall < 0 ? xk.alertDanger : xk.alertWarning
                        }`}>
                            {worstOverall < 0
                                ? <ShieldAlert size={14} className="shrink-0 text-danger-text" />
                                : <AlertTriangle size={13} className="shrink-0 text-warning-text" />}
                            {worstOverall < 0
                                ? <><strong>Pérdida detectada.</strong> Alguna presentación tiene precio de venta por debajo del costo.</>
                                : <><strong>Margen bajo.</strong> Alguna presentación tiene margen menor al 15 %. Estándar farmacéutico: 20–35 %.</>}
                        </div>
                    )}
                    {specialLossSet.size > 0 && (
                        <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl border text-label font-medium bg-chart-4/10 border-chart-4/30 text-chart-4-text">
                            <TrendingDown size={13} className="shrink-0 text-chart-4-text" />
                            <><strong>Pérdida en precio especial.</strong> {[...specialLossSet].map(specialLossLabel).join(' y ')} está por debajo del costo en alguna presentación.</>
                        </div>
                    )}

                    {/* ── Devolutivo / No devolutivo (ND) toggle ── */}
                    {/* Default esperado: Devolutivo (el proveedor acepta devolución). Activar este
                        botón marca la EXCEPCIÓN — el producto NO se puede devolver (ND) — por eso
                        el estado "activado" se resalta en ámbar, no en verde. */}
                    <Button
                        size="sm"
                        aria-pressed={!devolutivo}
                        loading={savingDevolutivo}
                        variant="secondary"
                        tone={!devolutivo ? 'warning' : null}
                        soft
                        icon={!devolutivo ? Ban : RotateCcw}
                        onClick={toggleDevolutivo}
                        title={devolutivo
                            ? 'Este producto SÍ puede devolverse al proveedor antes de vencer. Clic para marcarlo como No Devolutivo (ND).'
                            : 'Este producto NO puede devolverse al proveedor (ND). Clic para marcarlo como Devolutivo.'}
                    >
                        {!devolutivo ? 'No devolutivo (ND)' : 'Devolutivo'}
                    </Button>

                    {/* ── En la app de clientes: se muestra o no en su catálogo ── */}
                    <Button
                        size="sm"
                        aria-pressed={enApp === false}
                        loading={savingEnApp}
                        disabled={enApp == null}
                        variant="secondary"
                        tone={enApp === false ? 'warning' : null}
                        soft
                        icon={enApp === false ? EyeOff : Smartphone}
                        onClick={toggleEnApp}
                        title={enApp === false
                            ? 'Oculto en el catálogo de la app de clientes. Clic para mostrarlo.'
                            : 'Se muestra en el catálogo de la app de clientes (con precio y precio Preferente). Clic para ocultarlo.'}
                    >
                        {enApp === false ? 'Oculto en la app' : 'Se ve en la app'}
                    </Button>

                    {puedeEditarDatos && (
                        <Button size="sm" variant="secondary" icon={Pencil} onClick={() => setEditandoDatos(true)}>
                            Editar datos
                        </Button>
                    )}
                    {editandoDatos && (
                        <Suspense fallback={null}>
                            <FichaDeProducto productId={product.id} onCerrar={() => setEditandoDatos(false)}
                                onGuardado={() => onPreciosGuardados?.(product.id)} />
                        </Suspense>
                    )}

                    {/* ── Insumo: no se aparta, se encarga (2026-10-20) ── */}
                    {(puedeMarcarInsumo || insumo) && (
                        <Button
                            size="sm"
                            aria-pressed={!!insumo}
                            loading={savingInsumo}
                            disabled={insumo == null || !puedeMarcarInsumo}
                            variant="secondary"
                            tone={insumo ? 'warning' : null}
                            soft
                            icon={PackageSearch}
                            onClick={toggleInsumo}
                            title={insumo
                                ? 'Es insumo. En la sucursal no se aparta: se encarga y Compras confirma el precio. Clic para quitar la marca.'
                                : 'No es insumo. Si hay en la sucursal, se puede apartar con anticipo. Clic para marcarlo como insumo.'}
                        >
                            {insumo ? 'Insumo · se encarga' : 'No es insumo'}
                        </Button>
                    )}

                    {/* ── Main layout: two columns ── */}
                    <div className="grid grid-cols-1 lg:grid-cols-[200px_1fr] gap-6">

                        {/* ── LEFT: Foto ── */}
                        <div>
                            <p className={`${xk.sectionLabel} mb-2.5 flex items-center gap-1.5`}>
                                <Camera size={9} /> Foto del producto
                            </p>
                            <CargadorDeFoto foto={localFoto} etiqueta={`Foto de ${product.nombre}`}
                                busqueda={product.nombre} onFoto={handlePhotoConfirm} />
                        </div>

                        {/* ── RIGHT: Precios ── */}
                        <div className="min-w-0">
                            <p className={`${xk.sectionLabel} mb-2.5 flex items-center gap-2`}>
                                Presentaciones y precios
                                {hasChanges && (
                                    <Badge variant="warning" size="sm" icon={AlertTriangle} uppercase={false}>cambios</Badge>
                                )}
                                {puedeCambiarPrecios && !editandoPrecios && precios.length > 0 && (
                                    <Button variant="secondary" size="sm" icon={Pencil} className="ml-auto normal-case tracking-normal"
                                        onClick={() => setEditandoPrecios(true)}>Cambiar precios</Button>
                                )}
                            </p>

                            {editandoPrecios ? (
                                <EditorDePrecios producto={product}
                                    onGuardado={() => onPreciosGuardados?.(product.id)}
                                    onCerrar={() => setEditandoPrecios(false)} />
                            ) : precios.length === 0 ? (
                                <div className={`flex items-center gap-2 text-label py-3 px-3 rounded-xl border ${xk.emptyPresentaciones}`}>
                                    <Info size={12} className="shrink-0 opacity-60" />
                                    Sin presentaciones registradas.
                                </div>
                            ) : comoPanel ? (
                                /* ── La escalera ────────────────────────────────────────
                                   La misma información que la tabla de al lado, en el orden
                                   en que se lee con el pulgar. Una tabla de 3 columnas fijas
                                   más siete de precio son ~900px: en un teléfono entra
                                   «VÍNETA» y «DESC. 1» queda partido en el borde, que es
                                   justo el problema que el expediente venía a resolver.
                                   Acá cada presentación es una tarjeta y los siete niveles
                                   son una lista: nivel a la izquierda, precio y margen
                                   alineados en columna a la derecha. El color va en el
                                   MARGEN y no en el precio — el precio es un dato, el margen
                                   es un juicio. */
                                <div className="flex flex-col gap-3">
                                    {precios.map(pp => {
                                        const cambios = changesMap[pp.id_presentacion] || {};
                                        return (
                                            <div key={pp.id_presentacion} data-surface="card"
                                                className="rounded-card overflow-hidden">
                                                <div className={`flex items-baseline justify-between gap-3 px-3.5 py-2.5 border-b ${xk.divider}`}>
                                                    <span className="text-body font-black tracking-[-0.01em] text-content">
                                                        {pp.presentaciones?.tipo || '—'}
                                                        {pp.descripcion && (
                                                            <span className="text-caption font-bold ml-1.5 text-content-3">{pp.descripcion}</span>
                                                        )}
                                                    </span>
                                                    <Badge variant={pp.activo !== false ? 'success' : 'neutral'} size="sm" uppercase={false}>
                                                        {pp.activo !== false ? 'Activa' : 'Inactiva'}
                                                    </Badge>
                                                </div>
                                                <div className="flex items-baseline justify-between gap-3 px-3.5 py-2.5 bg-surface-card-hover">
                                                    <span className="text-micro font-black uppercase tracking-widest text-content-3">
                                                        Costo{pp.factor != null && pp.factor !== '' ? ` · factor ${pp.factor}` : ''}
                                                    </span>
                                                    <span className="text-body-xl font-black tabular-nums tracking-[-0.02em] text-content">
                                                        {fmtP(pp.costo)}
                                                    </span>
                                                </div>
                                                {allowedPriceFields.map(f => {
                                                    const m = f.key === 'precio_7' ? null : calcMargin(pp[f.key], pp.costo);
                                                    const ch = cambios[f.key];
                                                    return (
                                                        <div key={f.key}
                                                            className={`flex items-baseline gap-3 px-3.5 py-2 border-t ${xk.divider} ${ch ? xk.pricingCellChanged : ''}`}>
                                                            <span className="flex-1 min-w-0 text-caption font-black uppercase tracking-widest text-content-2">
                                                                {f.label}
                                                            </span>
                                                            {ch && (
                                                                <span className={`text-micro line-through tabular-nums ${xk.pricingOldValue}`}>
                                                                    {fmtP(ch.anterior)}
                                                                </span>
                                                            )}
                                                            <span className="w-[72px] text-right text-body-lg font-black tabular-nums tracking-[-0.01em] text-content">
                                                                {fmtP(pp[f.key])}
                                                            </span>
                                                            <span className="w-[46px] text-right">
                                                                {m !== null && <MarginPct pct={m} />}
                                                            </span>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        );
                                    })}
                                </div>
                            ) : (
                                /* La matriz de precios. `movil={false}` porque arriba
                                   está la rama de fichas del expediente, y `plano`
                                   porque la fila expandida ya trae su superficie. Las
                                   clases por fila —cambiada, en pérdida, normal— siguen
                                   siendo las de `xk`: son señales de negocio, no
                                   decoración de tabla, y el canónico no las conoce. */
                                <DataTable movil={false} plano dense minWidth="720px"
                                    columns={[
                                        { key: 'pres',   label: 'Presentación' },
                                        { key: 'factor', label: 'Factor', align: 'center' },
                                        { key: 'costo',  label: 'Costo',  align: 'right' },
                                        ...allowedPriceFields.map(f => ({ key: f.key, label: f.label, align: 'right' })),
                                        { key: 'estado', label: 'Estado', align: 'center' },
                                    ]}
                                >
                                    {visiblePrecios.map((pp, i) => {
                                        const pCh = changesMap[pp.id_presentacion] || {};
                                        const rowChanged = Object.keys(pCh).length > 0;
                                        const worst = worstMarginOf(pp, marginCheckFields);
                                        return (
                                            <DataRow key={pp.id_presentacion} index={i} className={
                                                rowChanged ? xk.pricingRowChanged :
                                                worst !== null && worst < 0 ? xk.pricingRowLoss :
                                                xk.pricingRowNormal
                                            }>
                                                <DataCell className="whitespace-nowrap">
                                                    <span className={`text-body-sm font-semibold ${xk.pricingValueNormal}`}>{pp.presentaciones?.tipo || '—'}</span>
                                                    {pp.descripcion && (
                                                        <span className={`text-micro ml-1 ${xk.pricingFactor}`}>{pp.descripcion}</span>
                                                    )}
                                                </DataCell>
                                                <DataCell align="center" className={`text-label ${xk.pricingFactor}`}>{pp.factor ?? '—'}</DataCell>
                                                <DataCell align="right" className={`text-label font-medium ${xk.pricingCosto}`}>{fmtP(pp.costo)}</DataCell>
                                                {allowedPriceFields.map(f => {
                                                    const ch = pCh[f.key];
                                                    const m  = calcMargin(pp[f.key], pp.costo);
                                                    return (
                                                        <DataCell key={f.key} align="right" className={ch ? xk.pricingCellChanged : ''}>
                                                            <div className="flex flex-col items-end gap-0.5">
                                                                <span className={`text-body-sm font-semibold ${ch ? xk.pricingValueChanged : xk.pricingValueNormal}`}>
                                                                    {fmtP(pp[f.key])}
                                                                </span>
                                                                {ch && (
                                                                    <div className="flex flex-col items-end gap-0.5">
                                                                        <span className={`text-micro line-through whitespace-nowrap ${xk.pricingOldValue}`}>
                                                                            {fmtP(ch.anterior)}
                                                                        </span>
                                                                        <span className="text-micro text-content-3">
                                                                            {fechaTexto(ch.detected_at, { month: 'short', day: 'numeric' })}
                                                                        </span>
                                                                    </div>
                                                                )}
                                                                {f.key !== 'precio_7' && <MarginPct pct={m} />}
                                                            </div>
                                                        </DataCell>
                                                    );
                                                })}
                                                <DataCell align="center">
                                                    <Badge variant={pp.activo !== false ? 'success' : 'neutral'} size="sm" uppercase={false}>
                                                        {pp.activo !== false ? 'Activa' : 'Inactiva'}
                                                    </Badge>
                                                </DataCell>
                                            </DataRow>
                                        );
                                    })}
                                </DataTable>
                            )}
                            {inactiveCount > 0 && !editandoPrecios && (
                                <Button variant="ghost" size="xs" icon={Eye} className="mt-2"
                                    onClick={() => setShowInactive(v => !v)}>
                                    {showInactive ? 'Ocultar inactivas' : `Mostrar ${inactiveCount} inactiva${inactiveCount !== 1 ? 's' : ''}`}
                                </Button>
                            )}
                        </div>
                    </div>

                    {/* ── Categoría | Cambios | Principios activos ── */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-5">

                        {/* Categoría */}
                        <div>
                            <p className={`${xk.sectionLabel} mb-2.5 flex items-center gap-1.5`}>
                                <Tag size={9} /> Categoría
                            </p>
                            <CategoryEditor
                                productId={product.id}
                                initial={product.tipo_medicamento}
                                categories={categories}
                                onCategoryCreated={onCategoryCreated}
                                onCategoryUpdated={onCategoryUpdated}
                            />
                        </div>

                        {/* Cambios en el producto */}
                        <div>
                            <p className={`${xk.sectionLabel} mb-2.5 flex items-center gap-1.5`}>
                                <History size={9} /> Cambios en el producto
                            </p>
                            {prodLog.length === 0 ? (
                                <p className={`text-label ${xk.sinCambios}`}>Sin cambios registrados.</p>
                            ) : (
                                <div className={`rounded-xl px-3.5 py-3 space-y-1.5 ${xk.changelog}`}>
                                    {displayLog1.map((c, i) => (
                                        <div key={i} className="flex items-center gap-2 text-label flex-wrap">
                                            <span className={`font-mono text-caption shrink-0 px-1.5 py-0.5 rounded border ${xk.changelogDate}`}>
                                                {fechaTexto(c.detected_at, { month: 'short', day: 'numeric' })}
                                            </span>
                                            <span className={`font-semibold ${xk.changelogField}`}>{c.campo}</span>
                                            <span className={`line-through text-caption ${xk.changelogOld}`}>{c.valor_anterior || '—'}</span>
                                            <span className={`text-micro font-bold ${xk.changelogArrow}`}>→</span>
                                            <span className={`font-medium ${xk.changelogNew}`}>{c.valor_nuevo || '—'}</span>
                                        </div>
                                    ))}
                                    {olderLog1.length > 0 && (
                                        <Button variant="ghost" size="xs" className="mt-1.5"
                                            onClick={() => setShowAllLog(v => !v)}>
                                            {showAllLog ? 'Ver solo este mes' : `Ver ${olderLog1.length} cambio${olderLog1.length !== 1 ? 's' : ''} anterior${olderLog1.length !== 1 ? 'es' : ''}`}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Principios activos */}
                        <div>
                            <div className="flex items-center justify-between mb-2.5">
                                <p className={`${xk.sectionLabel} flex items-center gap-1.5`}>
                                    <FlaskConical size={9} /> Principios activos
                                </p>
                                {!PA_PRESETS.includes(product.principio_activo) && (
                                    <Button
                                        size="xs"
                                        aria-pressed={showSrs}
                                        variant="secondary"
                                        tone={showSrs ? 'brand' : null}
                                        soft
                                        icon={Search}
                                        onClick={() => setShowSrs(v => !v)}
                                    >
                                        SRS
                                    </Button>
                                )}
                            </div>
                            {principiosNoCargaron ? (
                                <Notice variant="danger" icon={AlertTriangle}>
                                    <span>No se pudieron cargar los principios activos.</span>
                                    <Button variant="ghost" size="sm" onClick={() => onReintentarPrincipios?.(product.id)}>Reintentar</Button>
                                </Notice>
                            ) : (
                                <PrincipiosEditor
                                    productId={product.id}
                                    initial={principles}
                                    onSaved={(saved, text) => onPrinciplesUpdated(product.id, saved, text)}
                                />
                            )}
                            {showSrs && !PA_PRESETS.includes(product.principio_activo) && (
                                <div className={`mt-3 border-t ${xk.srsDivider} pt-3`}>
                                    <SrsBuscadorWidget initialQuery={product.nombre} />
                                </div>
                            )}
                        </div>
                    </div>

                    {/* ── Historial de compras ── */}
                    <div>
                        <p className={`${xk.sectionLabel} mb-2.5 flex items-center gap-1.5`}>
                            <Package size={9} /> Historial de compras
                        </p>
                        <PurchaseHistorySection purchases={data?.purchases || []} canSeeCosts={canSeeCosts} comoPanel={comoPanel} />
                    </div>

                    {/* ── Historial de precios ── */}
                    <div>
                        <p className={`${xk.sectionLabel} mb-2.5 flex items-center gap-1.5`}>
                            <History size={9} /> Historial de precios
                        </p>
                        <PriceHistorySection history={data?.precioHistory || []} allowedPriceFields={allowedPriceFields} comoPanel={comoPanel} canSeeCosts={canSeeCosts} />
                    </div>

                    {/* ── Cerrar (todo autoguarda: foto, devolutivo, categoría y principios) ── */}
                    <div className={`border-t ${xk.divider} pt-4 flex items-center justify-end gap-2`}>
                        <Button variant="ghost" size="sm" className={xk.btnCancel} onClick={onClose}>Cerrar</Button>
                    </div>

                </div>
    );

    // El menú de contexto de la foto y el visor cuelgan del documento, así que
    // viajan igual en los dos envases.
    const flotantes = (
        <>
        </>
    );

    if (sinFila) return <>{cuerpo}{flotantes}</>;

    return (
        <>
        <tr className={xk.container}>
            <td colSpan={5} className="px-0 py-0">{cuerpo}</td>
        </tr>
        {flotantes}
        </>
    );
}

// ── TabCatalogo ───────────────────────────────────────────────────────────────

export default function TabCatalogo({
    searchTerm        = '',
    filterActivo      = 'activos',
    setFilterActivo,
    filterLab         = null,
    setFilterLab,
    filterCategoria   = null,
    setFilterCategoria,
    labOptions        = [],
    catOptions        = [],
    onCategoryCreated = null,
}) {
    const { maxPriceLevel, hasPermission } = useAuth();
    const canSeeCosts = hasPermission('productos_ver_costos');
    const allowedPriceFields = useMemo(() => nivelesVisibles(maxPriceLevel), [maxPriceLevel]);


    // ── Theme tokens ────────────────────────────────────────────────────────────
    const tk = {
        rowExpanded: 'bg-brand/[0.05]',
        textStrong: 'text-content',
        textMid: 'text-content-3',
        textInactive: 'text-content-3 line-through decoration-content-3',
        avatarBg: 'bg-brand/[0.07]',
        avatarIcon: 'text-brand-text/50',
        filterPill: 'bg-surface-card border-divider shadow-[var(--shadow-glow-brand)]',
        filterDivider: 'bg-surface-card-hover',
        filterBtn: 'text-content-3 hover:text-content-2 hover:bg-surface-card-hover',
        totalText: 'text-content-3',
    };

    const branches = useStaff(s => s.branches);

    const [products, setProducts]     = useState([]);
    const [total, setTotal]           = useState(0);
    const [sonParecidos, setSonParecidos] = useState(false);
    const [busquedaTopada, setBusquedaTopada] = useState(false);
    const [loading, setLoading]       = useState(false);
    const [loadError, setLoadError]   = useState(null);
    const loadRef = useRef(0);
    const [page, setPage]             = useState(1);
    const [pageSize, setPageSize]     = useState(25);
    const [expandedId, setExpandedId] = useState(null);
    // El corte y la resolución de la fila abierta salen del canónico: son las
    // mismas doce vistas con detalle expandible, y el corte tiene que coincidir
    // con el que `DataTable` usa para elegir ficha o tabla.
    const { enTelefono, abierto: productoAbierto } = useExpedienteMovil(products, expandedId);
    const [expandedCache, setExpandedCache] = useState({});
    const [loadingExpandedId, setLoadingExpandedId] = useState(null);
    const productoEnPanel = useMemo(() => products.find(p => p.id === expandedId) ?? null, [products, expandedId]);
    const [verReglaLab, setVerReglaLab] = useState(false);
    // El resumen de precios por laboratorio (2026-12-19): sin laboratorio
    // filtrado, lista los que tienen precios propios por revisar. Elegir uno
    // lo filtra y abre sus precios en «Por revisar».
    const [verResumenPrecios, setVerResumenPrecios] = useState(false);
    const [seccionPrecios, setSeccionPrecios] = useState('regla');
    const nombreLabFiltrado = labOptions.find(o => String(o.value) === String(filterLab))?.label ?? 'el laboratorio';

    // Margin filter (controlled by stat cards in body)
    const [filterMargin, setFilterMargin] = useState('all');
    const [filterNuevos, setFilterNuevos] = useState(false);
    const [filterModificados, setFilterModificados] = useState(false);

    // Modificados stats (products with changelog entries this month)
    const [modificadosStats, setModificadosStats] = useState(null);
    const [modificadosLoading, setModificadosLoading] = useState(false);

    // Sort
    const [sortField, setSortField] = useState('nombre');
    const [sortDir,   setSortDir]   = useState('asc');

    // Per-row indicators
    const [changedIds,      setChangedIds]      = useState(new Set());
    const [marginMap,       setMarginMap]        = useState({});
    // specialLossMap: product_id → Set of keys ('premium', 'precio_7') with price < cost
    const [specialLossMap,  setSpecialLossMap]   = useState({});

    const [showEnriquecer, setShowEnriquecer] = useState(false);
    const [creandoProducto, setCreandoProducto] = useState(false);

    // Margin stats (loaded once, used for stat cards)
    const [marginStats,       setMarginStats]       = useState(null);
    const [statsLoading,      setStatsLoading]      = useState(false);
    const [productStats,      setProductStats]      = useState(null);
    const [productStatsLoading, setProductStatsLoading] = useState(false);

    // Prefetch
    const prefetchTimerRef = useRef(null);
    const prefetchingRef   = useRef(new Set());

    // ── Load margin stats (re-runs when price level access changes) ────────
    useEffect(() => {
        let cancelled = false;
        setStatsLoading(true);

        // La cuenta paginada vive en el núcleo (`fetchIdsPorMargen`), la misma del teléfono.
        const marginCheckFields = allowedPriceFields.filter(f => f.key !== 'precio_7' && f.key !== 'premium');
        fetchIdsPorMargen(marginCheckFields)
            .then(({ perdida, bajo }) => { if (!cancelled) { setMarginStats({ perdidaIds: perdida, bajoIds: bajo }); setStatsLoading(false); } })
            .catch(() => { if (!cancelled) { setMarginStats({ perdidaIds: new Set(), bajoIds: new Set(), error: true }); setStatsLoading(false); } });
        return () => { cancelled = true; };
    }, [allowedPriceFields]);

    // ── Load product counts (activos + inactivos + nuevos este mes) ───────────
    useEffect(() => {
        setProductStatsLoading(true);
        const now = new Date();
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
        fetchProductCounts(startOfMonth).then(([{ count: activos }, { count: inactivos }, { count: nuevos }]) => {
            setProductStats({ activos: activos ?? 0, inactivos: inactivos ?? 0, nuevos: nuevos ?? 0 });
        }).catch(() => setProductStats({ error: true }))
            .finally(() => setProductStatsLoading(false));
    }, []);

    // ── Load products modified this month (via changelogs) ────────────────
    useEffect(() => {
        let cancelled = false;
        setModificadosLoading(true);
        const now = new Date();
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
        // Núcleo (`fetchIdsModificadosDesde`), el mismo del teléfono.
        fetchIdsModificadosDesde(startOfMonth, CHANGELOG_HIDDEN)
            .then((ids) => { if (!cancelled) { setModificadosStats({ ids, count: ids.size }); setModificadosLoading(false); } })
            .catch(() => { if (!cancelled) { setModificadosStats({ ids: new Set(), count: 0, error: true }); setModificadosLoading(false); } });
        return () => { cancelled = true; };
    }, []);

    // ── loadProducts ────────────────────────────────────────────────────────
    const loadProducts = useCallback(async (q, pg, ps, fa, bids, lab, cat, sField, sDir, fNuevos, modBids = null) => {
        const rid = ++loadRef.current;
        setLoading(true);
        setLoadError(null);
        try {
            // Crudo: la base aplica la regla del portal. `normSearch` borraba
            // el punto y «2.5» llegaba como «25».
            const term = q.trim() || null;
            const fNuevosIso = fNuevos
                ? new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()
                : null;

            // Combine margin bids and modificados bids (intersection if both active)
            let effectiveBids = bids;
            if (modBids !== null) {
                if (effectiveBids !== null) {
                    const modSet = new Set(modBids);
                    effectiveBids = effectiveBids.filter(id => modSet.has(id));
                } else {
                    effectiveBids = modBids;
                }
            }
            if (effectiveBids !== null && effectiveBids.length === 0) {
                if (rid === loadRef.current) { setProducts([]); setTotal(0); setBusquedaTopada(false); setLoading(false); }
                return;
            }

            const { data, count, error, aproximado, topado } = await fetchProductsList({
                search: term, page: pg, pageSize: ps, filterActivo: fa, laboratorioId: lab, categoria: cat,
                filterNuevos: fNuevosIso, effectiveBids, sortField: sField, sortDir: sDir,
            });
            if (rid !== loadRef.current) return;
            if (error) throw error;
            const rows = data || [];
            setProducts(rows);
            setTotal(count || 0);
            setSonParecidos(!!aproximado);
            setBusquedaTopada(!!topado);

            if (rows.length > 0) {
                const ids = rows.map(r => r.id);
                // Las marcas de la fila: núcleo (`fetchIndicadoresDeCatalogo`), las mismas de la app.
                const marginCheckFields = allowedPriceFields.filter(f => f.key !== 'precio_7' && f.key !== 'premium');
                const ind = await fetchIndicadoresDeCatalogo(ids, marginCheckFields, CHANGELOG_HIDDEN);
                if (rid !== loadRef.current) return;
                setChangedIds(ind.cambiados);
                const mm = ind.margen;
                const slm = ind.perdidaEspecial;
                setMarginMap(mm);
                setSpecialLossMap(slm);
            } else {
                setChangedIds(new Set());
                setMarginMap({});
                setSpecialLossMap({});
            }
        } catch (e) {
            if (rid !== loadRef.current) return;
            console.error('loadProducts error:', JSON.stringify(e));
            setLoadError(mensajeAmigable(e, 'Error al cargar productos'));
        } finally {
            if (rid === loadRef.current) setLoading(false);
        }
    }, [allowedPriceFields]);

    // Reset page on filter/sort changes
    useEffect(() => { setPage(1); }, [searchTerm, pageSize, filterActivo, filterMargin, filterNuevos, filterModificados, filterLab, filterCategoria, sortField]);

    // Los «modificados este mes» sólo cuentan con su filtro puesto. Antes el
    // efecto dependía de `modificadosStats` siempre, así que cuando ese conteo
    // terminaba de cargar (después de la primera página) la lista entera y sus
    // marcas se pedían otra vez sin que nada hubiera cambiado: medido el
    // 2026-11-10, cuatro lecturas repetidas al entrar al catálogo.
    const modificadosDelFiltro = filterModificados ? modificadosStats : null;

    // Trigger load — normal (no margin filter). marginStats/statsLoading intentionally
    // excluded from deps to prevent reloading the list when stats finish loading.
    useEffect(() => {
        if (filterMargin !== 'all') return;
        if (filterModificados && !modificadosDelFiltro) return;
        const modBids = filterModificados ? [...(modificadosDelFiltro?.ids ?? [])] : null;
        const t = setTimeout(() =>
            loadProducts(searchTerm, page, pageSize, filterActivo, null, filterLab, filterCategoria, sortField, sortDir, filterNuevos, modBids),
            50
        );
        return () => clearTimeout(t);
    }, [searchTerm, page, pageSize, filterActivo, filterMargin, filterNuevos, filterModificados, modificadosDelFiltro, filterLab, filterCategoria, sortField, sortDir, loadProducts]);

    // Trigger load — margin filter active. Waits for stats to be ready.
    useEffect(() => {
        if (filterMargin === 'all') return;
        if (statsLoading || marginStats === null) return;
        if (filterModificados && !modificadosDelFiltro) return;
        const bids = filterMargin === 'perdida' ? [...(marginStats.perdidaIds || [])]
                                                : [...(marginStats.bajoIds    || [])];
        const modBids = filterModificados ? [...(modificadosDelFiltro?.ids ?? [])] : null;
        const t = setTimeout(() =>
            loadProducts(searchTerm, page, pageSize, filterActivo, bids, filterLab, filterCategoria, sortField, sortDir, filterNuevos, modBids),
            50
        );
        return () => clearTimeout(t);
    }, [searchTerm, page, pageSize, filterActivo, filterMargin, filterNuevos, filterModificados, modificadosDelFiltro, marginStats, statsLoading, filterLab, filterCategoria, sortField, sortDir, loadProducts]);

    // ── Sort handler ────────────────────────────────────────────────────────
    const handleSort = useCallback((field) => {
        if (field === sortField) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
        else { setSortField(field); setSortDir('asc'); }
        setPage(1);
    }, [sortField]);

    // ── Prefetch ────────────────────────────────────────────────────────────
    const prefetchRow = useCallback((productId) => {
        if (expandedCache[productId] || prefetchingRef.current.has(productId)) return;
        prefetchTimerRef.current = setTimeout(async () => {
            prefetchingRef.current.add(productId);
            try {
                const results = await fetchProductDetail(productId, PRICE_SELECT, canSeeCosts);
                const firstErr = results.find(r => r.error)?.error;
                if (firstErr) console.error('prefetchRow failed:', firstErr.message);
                const [{ data: precios }, { data: changelog }, { data: prodLog }, { data: principles }, { data: purchases }, { data: precioHistory }] = results;
                setExpandedCache(c => ({ ...c, [productId]: { precios: precios || [], changelog: changelog || [], prodLog: prodLog || [], principles: principles || [], principlesError: !!results[3]?.error, purchases: purchases || [], precioHistory: precioHistory || [] } }));
            } catch { /* silent */ }
        }, 120);
    }, [expandedCache, canSeeCosts]);

    const cancelPrefetch = useCallback(() => { clearTimeout(prefetchTimerRef.current); }, []);

    const toggleRow = useCallback(async (productId) => {
        cancelPrefetch();
        if (expandedId === productId) { setExpandedId(null); return; }
        setExpandedId(productId);
        if (expandedCache[productId]) return;
        setLoadingExpandedId(productId);
        prefetchingRef.current.add(productId);
        try {
            const results = await fetchProductDetail(productId, PRICE_SELECT, canSeeCosts);
            const firstErr = results.find(r => r.error)?.error;
            if (firstErr) console.error('toggleRow: expand product failed:', firstErr.message);
            const [{ data: precios }, { data: changelog }, { data: prodLog }, { data: principles }, { data: purchases }, { data: precioHistory }] = results;
            setExpandedCache(c => ({ ...c, [productId]: { precios: precios || [], changelog: changelog || [], prodLog: prodLog || [], principles: principles || [], principlesError: !!results[3]?.error, purchases: purchases || [], precioHistory: precioHistory || [] } }));
        } catch (e) {
            console.error('TabCatalogo.jsx: ', e);
            useToastStore.getState().showToast('No se pudo abrir el detalle', 'El detalle del producto no cargó. Intenta de nuevo.', 'error');
        } finally { setLoadingExpandedId(null); }
    }, [expandedId, expandedCache, cancelPrefetch, canSeeCosts]);

    // Tras guardar precios, la ficha vuelve a leer su detalle (precios,
    // cambios e historial) para mostrar lo nuevo.
    const recargarDetalle = useCallback(async (productId) => {
        try {
            const results = await fetchProductDetail(productId, PRICE_SELECT, canSeeCosts);
            const firstErr = results.find(r => r.error)?.error;
            if (firstErr) { console.error('recargarDetalle:', firstErr.message); return; }
            const [{ data: precios }, { data: changelog }, { data: prodLog }, { data: principles }, { data: purchases }, { data: precioHistory }] = results;
            setExpandedCache(c => ({ ...c, [productId]: { precios: precios || [], changelog: changelog || [], prodLog: prodLog || [], principles: principles || [], principlesError: !!results[3]?.error, purchases: purchases || [], precioHistory: precioHistory || [] } }));
        } catch (e) { console.error('recargarDetalle:', e); }
    }, [canSeeCosts]);

    const handlePhotoUpdated = useCallback((productId, url) => {
        setProducts(ps => ps.map(p => p.id === productId ? { ...p, foto_url: url } : p));
    }, []);

    const handlePrinciplesUpdated = useCallback((productId, saved, text) => {
        setExpandedCache(c => ({ ...c, [productId]: { ...(c[productId] || {}), principles: saved, principlesError: false } }));
        setProducts(ps => ps.map(p => p.id === productId ? { ...p, principio_activo: text } : p));
    }, []);

    // Releer sólo los principios cuando su lectura falló (2026-11-23): el editor
    // no se ofrece sin ellos, porque guardar reemplaza la lista entera.
    const handleReintentarPrincipios = useCallback(async (productId) => {
        try {
            const principles = await fetchPrincipiosDeProducto(productId);
            setExpandedCache(c => ({ ...c, [productId]: { ...(c[productId] || {}), principles, principlesError: false } }));
        } catch (e) {
            console.error('TabCatalogo: principios', e);
            useToastStore.getState().showToast('No se pudieron cargar los principios activos', mensajeAmigable(e, 'Intenta de nuevo.'), 'error');
        }
    }, []);

    const handleCategoryUpdated = useCallback((productId, cat) => {
        setProducts(ps => ps.map(p => p.id === productId ? { ...p, tipo_medicamento: cat } : p));
    }, []);

    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    const selectedLab = labOptions.find(o => o.value === String(filterLab));
    const labW = selectedLab ? Math.max(185, Math.min(260, 90 + selectedLab.label.length * 7)) : 185;
    const catW = filterCategoria ? Math.max(165, Math.min(220, 90 + filterCategoria.length * 7)) : 165;
    const resetFilters = () => {
        setFilterLab?.(null); setFilterCategoria?.(null); setFilterActivo?.('activos');
    };

    return (
        <div className="px-4 lg:px-5 py-4 flex flex-col gap-4">

            {showEnriquecer && (
                <Suspense fallback={null}>
                    <SrsEnriquecerModal onClose={() => setShowEnriquecer(false)} />
                </Suspense>
            )}
            {creandoProducto && (
                <Suspense fallback={null}>
                    <FichaDeProducto onCerrar={() => setCreandoProducto(false)}
                        onGuardado={(f) => { if (f?.id) setExpandedId(f.id); }} />
                </Suspense>
            )}

            {/* ── Stats + filter pill row ──
                Nota: el wrapper de stat cards NO lleva flex-1/min-w-0 a
                propósito — con flex-1 siempre reclama el espacio "sobrante"
                en vez de envolver como bloque cuando no cabe junto al
                cluster de filtros (a 1024px el cluster de filtros ocupa
                ~500px, dejando solo ~330px al wrapper, forzando 1 card por
                fila). Sin flex-1, su ancho preferido hace que flex-wrap del
                padre lo baje a su propia línea completa cuando no cabe —
                corrige 1024×768 sin romper 1440px (auditoría responsive T4,
                2026-07-23). */}
            <div className="flex items-start gap-3 flex-wrap">
                {/* Stat cards */}
                {/* `min-w-0` sólo bajo lg, y las dos mitades importan.
                    Un flex-item trae `min-width: auto`, o sea que se niega a
                    bajar del ancho mínimo de su contenido: en un iPhone 13 este
                    envoltorio medía **724px** dentro de un padre de 342, así que
                    el carril se cortaba y su flecha quedaba a +370px del borde —
                    inalcanzable con el pulgar. No lo delataba nada porque
                    `GlassViewLayout` recorta con `overflow-x-hidden`: la página
                    NO scrollea de lado, el contenido simplemente desaparece.
                    Y `lg:min-w-[auto]` devuelve el comportamiento de escritorio
                    a propósito — el ancho preferido de este envoltorio es lo que
                    hace que el `flex-wrap` del padre lo baje a su propia línea a
                    1024px (auditoría responsive T4, ver la nota de arriba). */}
                <div className="flex items-center gap-3 flex-wrap min-w-0 lg:min-w-[auto]">
                    <MarginStatCards
                        stats={marginStats}
                        loading={statsLoading}
                        filterMargin={filterMargin}
                        onFilter={(id) => setFilterMargin(prev => prev === id ? 'all' : id)}
                        productStats={productStats}
                        productStatsLoading={productStatsLoading}
                        filterNuevos={filterNuevos}
                        onFilterNuevos={() => setFilterNuevos(v => !v)}
                        filterModificados={filterModificados}
                        onFilterModificados={() => setFilterModificados(v => !v)}
                        modificadosStats={modificadosStats}
                        modificadosLoading={modificadosLoading}
                    />
                </div>

                {/* §17 — píldora escrita a mano y `hidden lg:flex`: bajo 1024px
                    esta pestaña no tenía ningún filtro ni el botón de SRS.
                    "Activos / Todos" era un uno-de-N escrito a mano dentro de la
                    píldora: es `SegmentedControl`.
                    `ml-auto` y no un espaciador `flex-1`: con el espaciador, al
                    envolver a otra línea se quedaba en la primera y el grupo
                    aparecía a la izquierda. */}
                <div className="flex flex-col items-end gap-2 shrink-0 ml-auto">
                    <FilterBar
                        onClear={resetFilters}
                        activeCount={[filterLab !== null, filterCategoria !== null, filterActivo === 'todos'].filter(Boolean).length}
                    >
                        <FilterBar.Section active={filterActivo === 'todos'}
                            onClear={() => setFilterActivo?.('activos')} label="estado">
                            <SegmentedControl
                                size="sm"
                                tone="success"
                                label="Estado del producto"
                                value={filterActivo}
                                onChange={v => setFilterActivo?.(v)}
                                options={[{ value: 'activos', label: 'Activos' }, { value: 'todos', label: 'Todos' }]}
                            />
                        </FilterBar.Section>

                        <FilterBar.Section active={filterLab !== null} onClear={() => setFilterLab?.(null)} label="laboratorio">
                            <div style={{ width: labW + 'px' }} className="transition-all duration-[var(--dur-base)]">
                                <LiquidSelect
                                    value={filterLab ? String(filterLab) : ''}
                                    onChange={v => setFilterLab?.(v ? parseInt(v) : null)}
                                    options={labOptions}
                                    placeholder="Laboratorio"
                                    icon={Building2}
                                    compact bare
                                />
                            </div>
                        </FilterBar.Section>

                        <FilterBar.Section active={filterCategoria !== null} onClear={() => setFilterCategoria?.(null)} label="categoría">
                            <div style={{ width: catW + 'px' }} className="transition-all duration-[var(--dur-base)]">
                                <LiquidSelect
                                    value={filterCategoria || ''}
                                    onChange={v => setFilterCategoria?.(v || null)}
                                    options={catOptions}
                                    placeholder="Categoría"
                                    icon={Tag}
                                    compact bare
                                />
                            </div>
                        </FilterBar.Section>
                    </FilterBar>

                    {/* Acción, fuera de la barra de filtros (§17) */}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        {filterLab && hasPermission('productos_editar_precios') && (
                            <Button variant="secondary" icon={Percent} onClick={() => { setSeccionPrecios('regla'); setVerReglaLab(true); }}>Precios del laboratorio</Button>
                        )}
                        {!filterLab && hasPermission('productos_editar_precios') && (
                            <Button variant="secondary" icon={Percent} onClick={() => setVerResumenPrecios(true)}>Precios por laboratorio</Button>
                        )}
                        <Button tone="chart-3" icon={FlaskConical} onClick={() => setShowEnriquecer(true)}>Enriquecer SRS</Button>
                        {hasPermission('productos_editar_datos') && (
                            <Button icon={PackagePlus} onClick={() => setCreandoProducto(true)}>Nuevo producto</Button>
                        )}
                    </div>
                </div>
            </div>

            {/* ── Table ── */}
            {sonParecidos && !loadError && <AvisoParecidos texto={searchTerm} className="mb-3" />}
            {busquedaTopada && !loadError && (
                <Notice variant="info" className="mb-3">
                    La búsqueda tiene más de 1,000 coincidencias y se muestran las 1,000 más parecidas.
                    Escribe algo más preciso para ver el resto.
                </Notice>
            )}
            {loadError ? (
                <div className="rounded-2xl border border-danger/30 bg-danger/10 shadow-sm py-16 text-center">
                    <AlertTriangle size={28} className="opacity-40 mx-auto mb-3 text-danger-text" />
                    <p className="text-body-lg font-semibold text-danger-text mb-1">Error al cargar productos</p>
                    <p className="text-label text-danger-text mb-4">{loadError}</p>
                    <Button variant="destructive" onClick={() => { const bids = filterMargin === 'all' ? null : filterMargin === 'perdida' ? [...(marginStats?.perdidaIds||[])] : [...(marginStats?.bajoIds||[])]; loadProducts(searchTerm, page, pageSize, filterActivo, bids, filterLab, filterCategoria, sortField, sortDir, filterNuevos); }}>Reintentar</Button>
                </div>
            ) : (
                <DataTable
                    columns={[
                        { key: 'nombre',    label: 'Producto',    sortable: true },
                        { key: 'lab',       label: 'Laboratorio', sortable: true, hideBelow: 'md' },
                        { key: 'categoria', label: 'Categoría',   sortable: true, hideBelow: 'lg' },
                        { key: 'activo',    label: 'Estado',      sortable: true, hideBelow: 'sm' },
                        { key: '_expand',   label: '',             className: 'w-10' },
                    ]}
                    /* El toque de la fila SÍ va a un destino: en escritorio
                       expande la fila, y en el teléfono abre el expediente a
                       pantalla completa (el `ModalShell` de más abajo). Por eso
                       `usarAccionDeFila` y no la hoja genérica: acá el contenido
                       que importa —precios, presentaciones, historiales— no está
                       en las cuatro columnas, está en el panel. */
                    movil={{ usarAccionDeFila: true }}
                    sortKey={sortField}
                    sortDir={sortDir}
                    onSort={handleSort}
                    loading={loading}
                    skeletonRows={8}
                    empty={{ icon: Package, message: 'Sin productos' }}
                >
                    {products.map((p, index) => {
                        const isExpanded    = expandedId === p.id;
                        const isLoadingThis = loadingExpandedId === p.id;
                        const hasChanges    = changedIds.has(p.id);
                        const worstM        = marginMap[p.id];
                        const mInfo         = worstM !== undefined ? marginLabel(worstM) : null;
                        const isInactive    = !p.activo && filterActivo === 'todos';
                        const specLoss      = specialLossMap[p.id];
                        return (
                            <React.Fragment key={p.id}>
                                <DataRow
                                    index={index}
                                    onClick={() => toggleRow(p.id)}
                                    onMouseEnter={() => prefetchRow(p.id)}
                                    onMouseLeave={cancelPrefetch}
                                    className={isExpanded ? tk.rowExpanded : isInactive ? 'opacity-50' : ''}
                                >
                                    <DataCell>
                                        <div className="flex items-center gap-3.5">
                                            {p.foto_url
                                                ? <FotoMiniatura src={p.foto_url} lado={44} className="w-11 h-11 rounded-2xl object-cover shrink-0 shadow-sm" />
                                                : <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${tk.avatarBg}`}><Package size={16} className={tk.avatarIcon} /></div>
                                            }
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    {/* `min-w-0 truncate`: es un item flex, y un
                                                        item flex no encoge por debajo de su
                                                        contenido salvo que se le diga. Sin eso, un
                                                        nombre largo se salía de la ficha. */}
                                                    <span className={`min-w-0 truncate text-body-lg font-semibold leading-snug ${isInactive ? tk.textInactive : tk.textStrong}`}>{p.nombre}</span>
                                                    {mInfo && <Badge variant={mInfo.variante} size="sm" className="shrink-0" uppercase={false}
                                                        icon={worstM < 0 ? ShieldAlert : TrendingDown}>{mInfo.label}</Badge>}
                                                    {specLoss && [...specLoss].map(k => (
                                                        <Badge key={k} variant="chart-4" size="sm" icon={TrendingDown} uppercase={false}>Pérd. {specialLossLabel(k)}</Badge>
                                                    ))}
                                                    {hasChanges && <Badge variant="warning" size="sm" icon={AlertTriangle} uppercase={false}>cambios</Badge>}
                                                    {!p.devolutivo && <Badge title="No devolutivo. No se puede devolver al proveedor." variant="warning" size="sm" icon={Ban} uppercase={false}>ND</Badge>}
                                                </div>
                                                {p.principio_activo && <p className="text-caption flex items-center gap-1 mt-0.5 text-chart-3-text"><FlaskConical size={8} className="shrink-0" /><span className="truncate max-w-[240px]">{p.principio_activo}</span></p>}
                                            </div>
                                        </div>
                                    </DataCell>
                                    <DataCell hideBelow="md"><span className={`text-label ${tk.textMid}`}>{p.laboratorios?.nombre || '—'}</span></DataCell>
                                    <DataCell hideBelow="lg">
                                        <div className="flex flex-wrap gap-1">
                                            {p.tipo_medicamento && <Badge variant="chart-1" size="sm" uppercase={false}>{p.tipo_medicamento}</Badge>}
                                            {p.es_antibiotico   && <Badge variant="danger" size="sm" uppercase={false}>Bajo Receta</Badge>}
                                            {p.requiere_receta  && <Badge variant="danger" size="sm" uppercase={false}>Receta</Badge>}
                                            {!p.tipo_medicamento && !p.es_antibiotico && !p.requiere_receta && <span className="text-label text-content-3">—</span>}
                                        </div>
                                    </DataCell>
                                    <DataCell hideBelow="sm">
                                        <Badge variant={p.activo ? 'success' : 'neutral'} size="sm">
                                            {p.activo ? 'Activo' : 'Inactivo'}
                                        </Badge>
                                    </DataCell>
                                    <DataCell className="w-10 text-center">
                                        {isLoadingThis
                                            ? <LoadingState variant="inline" />
                                            : <ChevronDown size={13} className={`transition-transform duration-[var(--dur-base)] mx-auto ${isExpanded ? 'rotate-180 text-chart-1-text' : tk.textMid}`} />
                                        }
                                    </DataCell>
                                </DataRow>
                            </React.Fragment>
                        );
                    })}
                </DataTable>
            )}

            {/* ── En escritorio, el producto se abre en un panel de costado ──
                Pedido del usuario (2026-12-07): «que no abra ahí, sino en un
                modal a un lado». Antes la fila se expandía dentro de la tabla y
                empujaba la lista hacia abajo; de costado la lista queda a la
                vista y se pasa de un producto a otro sin perder el lugar. Es el
                MISMO `ExpandedProductRow`, con `enModal`. */}
            <LiquidModal open={!!expandedId && !enTelefono && !!productoEnPanel} deCostado maxWidth="max-w-6xl"
                onClose={() => setExpandedId(null)} ariaLabel={productoEnPanel?.nombre ?? 'Producto'}>
                {productoEnPanel && (
                    <>
                        <LiquidModal.Header icono={Package} tono="brand" titulo={productoEnPanel.nombre}
                            subtitulo={productoEnPanel.laboratorios?.nombre} onClose={() => setExpandedId(null)} />
                        <LiquidModal.Body relleno={false}>
                            <ExpandedProductRow
                                enModal
                                product={productoEnPanel}
                                data={expandedCache[productoEnPanel.id]}
                                loadingRow={loadingExpandedId === productoEnPanel.id && !expandedCache[productoEnPanel.id]}
                                branches={branches}
                                onPhotoUpdated={handlePhotoUpdated}
                                onPrinciplesUpdated={handlePrinciplesUpdated}
                                onReintentarPrincipios={handleReintentarPrincipios}
                                onCategoryUpdated={handleCategoryUpdated}
                                onPreciosGuardados={recargarDetalle}
                                onClose={() => setExpandedId(null)}
                                categories={catOptions.map(o => o.value)}
                                onCategoryCreated={onCategoryCreated}
                            />
                        </LiquidModal.Body>
                    </>
                )}
            </LiquidModal>

            {/* La regla de precios del laboratorio filtrado (2026-12-07). */}
            <LiquidModal open={!!verReglaLab && !!filterLab} onClose={() => setVerReglaLab(false)} maxWidth="max-w-4xl"
                ariaLabel="Precios del laboratorio">
                <LiquidModal.Header icono={Percent} tono="brand" titulo={`Precios de ${nombreLabFiltrado}`}
                    subtitulo="Cada lista, un porcentaje menos que el Regular" onClose={() => setVerReglaLab(false)} />
                <LiquidModal.Body>
                    {filterLab && <PreciosDelLaboratorio key={`${filterLab}-${seccionPrecios}`} laboratorioId={filterLab} nombre={nombreLabFiltrado} inicial={seccionPrecios} />}
                </LiquidModal.Body>
            </LiquidModal>

            <LiquidModal open={verResumenPrecios} onClose={() => setVerResumenPrecios(false)} maxWidth="max-w-4xl"
                ariaLabel="Precios por laboratorio">
                <LiquidModal.Header icono={Percent} tono="brand" titulo="Precios por laboratorio"
                    subtitulo="Margen mínimo y precios propios por revisar" onClose={() => setVerResumenPrecios(false)} />
                <LiquidModal.Body>
                    {verResumenPrecios && (
                        <ResumenDePreciosPorLaboratorio onElegir={(f) => {
                            setVerResumenPrecios(false);
                            setFilterLab?.(Number(f.laboratorio_id));
                            setSeccionPrecios(f.por_revisar > 0 ? 'excepciones' : 'regla');
                            setVerReglaLab(true);
                        }} />
                    )}
                </LiquidModal.Body>
            </LiquidModal>

            {/* El expediente, con el envase canónico: `ExpedienteMovil` pone
                el `ModalShell` a pantalla completa, su barra y el corte. Acá
                queda sólo lo que es de esta vista — qué panel se monta. */}
            <ExpedienteMovil
                abierto={productoAbierto}
                onClose={() => setExpandedId(null)}
                titulo={productoAbierto?.nombre}
                /* ── La hoja, aunque el contenido sea largo (2026-08-08) ──────
                   Acá decía `variante="pantalla"` con este motivo: «siete
                   secciones y tres historiales no son un detalle corto, son una
                   pantalla». El razonamiento es bueno y aun así se cambia, porque
                   el usuario pidió lo contrario para TODO el móvil: que se
                   adapten al contenido y se cierren con el dedo.

                   No hay conflicto real: la hoja canónica crece con lo que tiene
                   y a partir de `88dvh` scrollea por dentro, así que un
                   expediente largo la abre casi llena igual. Lo que se gana es el
                   asa, el gesto para cerrarla y la vista de atrás asomando, que
                   es lo que dice «esto se cierra y volvés donde estabas». */
            >
                {(prod) => (
                    <ExpandedProductRow
                        comoPanel
                        product={prod}
                        data={expandedCache[prod.id]}
                        loadingRow={loadingExpandedId === prod.id && !expandedCache[prod.id]}
                        branches={branches}
                        onPhotoUpdated={handlePhotoUpdated}
                        onPrinciplesUpdated={handlePrinciplesUpdated}
                        onReintentarPrincipios={handleReintentarPrincipios}
                        onCategoryUpdated={handleCategoryUpdated}
                        onClose={() => setExpandedId(null)}
                        categories={catOptions.map(o => o.value)}
                        onCategoryCreated={onCategoryCreated}
                    />
                )}
            </ExpedienteMovil>

            {/* ── Pagination ── */}
            {!loading && total > 0 && (
                <TablePagination
                    pageSize={pageSize}
                    onPageSizeChange={setPageSize}
                    page={page}
                    totalPages={totalPages}
                    onPageChange={setPage}
                    total={total}
                />
            )}
        </div>
    );
}
