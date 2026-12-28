import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useBusqueda } from '@nucleo/hooks/useBusqueda';
import Badge from '../components/common/Badge';
import { SkeletonText } from '../components/common/StateViews';
import { ShoppingCart, Package, ChevronDown, ChevronRight, Users, AlertTriangle, MonitorCheck } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar      from '../components/common/ViewTabBar';
import { DataTable, DataRow, DataCell } from '../components/common/DataTable';
import TablePagination from '../components/common/TablePagination';
import LiquidSelect from '../components/common/LiquidSelect';
import PeriodPicker from '../components/common/PeriodPicker';
import Button from '../components/common/Button';
import FilterBar from '../components/common/FilterBar';
import {
    fetchPurchaseReceiptItems, fetchPurchaseReceiptsPage, fetchProductPurchaseSummaryPage,
    fetchSuppliersBasic, fetchUnlinkedPurchaseReceiptsCount, fetchCargadasDesdePortal, fetchIdsDesdePortal,
} from '@nucleo/data/compras';
import { useHistoricos } from '@nucleo/hooks/useHistoricos';
import SeccionDeHistorico from '../components/common/SeccionDeHistorico';
import AvatarConEstado from '../components/common/AvatarConEstado';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { useAuth } from '@nucleo/context/AuthContext';
import ExpedienteMovil from '../components/common/ExpedienteMovil';
import { useExpedienteMovil } from '../components/common/usarExpediente';
import { fechaNumerica, ultimosDias } from '@nucleo/utils/fecha';
import { fechaHora12 } from '@nucleo/utils/hora';

// La usan pocos cargos: baja sólo al elegir un histórico.
const ComprasHistoricas = lazy(() => import('./purchases/ComprasHistoricas'));

// ── Constants ─────────────────────────────────────────────────────────────────

const PAGE_SIZE = 50;
// «Facturas de Sala» estuvo acá como tercera pestaña durante unas horas
// (v2.487.0) y salió a vista propia el mismo día, `/facturas-sala`: contesta
// otra pregunta —qué tomó cada sala y si terminó cargada— con su propio período
// y su propio permiso. Compras contesta qué compró Bodega y a qué costo.
const TABS = [
    { key: 'facturas',  label: 'Facturas'  },
    { key: 'productos', label: 'Productos' },
];

// El filtro «cómo entró» de las facturas: lo que se cargó con «Cargar en
// Bodega» contra lo que Bodega cargó a mano en el sistema.
const ORIGENES = [
    { value: 'portal', label: 'Desde el portal' },
    { value: 'mano',   label: 'A mano' },
];

const FACTURA_COLS = [
    { key: 'fecha',     label: 'Fecha',      align: 'left'   },
    { key: 'proveedor', label: 'Proveedor',  align: 'left'   },
    { key: 'estado',    label: 'Estado',     align: 'center', hideBelow: 'md' },
    { key: 'items',     label: 'Productos',  align: 'center' },
    { key: 'subtotal',  label: 'Subtotal',   align: 'right',  hideBelow: 'md' },
    { key: 'iva',       label: 'IVA',        align: 'right',  hideBelow: 'lg' },
    { key: 'total',     label: 'Total',      align: 'right'  },
    { key: 'expand',    label: '',           align: 'center' },
];

const PRODUCTO_COLS = [
    { key: 'producto',  label: 'Producto',          align: 'left'   },
    { key: 'ultima',    label: 'Última compra',     align: 'center' },
    { key: 'facturas',  label: 'Veces comprado',    align: 'center', hideBelow: 'md' },
    { key: 'unidades',  label: 'Unidades',          align: 'right',  hideBelow: 'md' },
    { key: 'avg_cost',  label: 'Costo promedio',    align: 'right',  hideBelow: 'lg' },
    { key: 'last_cost', label: 'Último costo',      align: 'right'  },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

const fmt$ = (n) => formatMoney(n || 0);
const fmtNum = (n) => formatQty(n || 0, { decimalesMax: 2 });
const fmtDate = (d) => fechaNumerica(d, { vacio: '—' });

// Cuánto cambió el último costo contra la compra anterior. Sube = rojo (el
// margen se achica), baja = verde. Menos de medio punto no se marca.
function CambioDeCosto({ actual, anterior }) {
    const a = Number(actual), b = Number(anterior);
    if (!(a > 0) || !(b > 0)) return null;
    const pct = ((a - b) / b) * 100;
    if (Math.abs(pct) < 0.5) return <span className="block text-micro text-content-3">igual que la anterior</span>;
    const sube = pct > 0;
    return (
        <span className={`block text-micro font-semibold tabular-nums ${sube ? 'text-danger-text' : 'text-success-text'}`}>
            {sube ? '▲' : '▼'} {Math.abs(pct).toFixed(1)}% · antes {fmt$(b)}
        </span>
    );
}

// ── ItemsExpand ───────────────────────────────────────────────────────────────

// Quién la cargó desde el portal y cuándo. Foto + nombre corto, como todo
// «quién lo hizo» del portal.
function CargadaDesdePortal({ carga }) {
    if (!carga) return null;
    const cuando = fechaHora12(carga.cargada_el, { day: '2-digit', month: '2-digit', year: 'numeric' });
    return (
        <div className="flex items-center gap-2 flex-wrap text-label text-content-2 mb-2">
            <MonitorCheck size={14} className="text-info-text shrink-0" />
            <span>Cargada desde el portal por</span>
            <AvatarConEstado emp={{ id: carga.employee_id, name: carga.empleado }} px={20} marco="" />
            <span className="font-semibold text-content">{shortEmployeeName(carga.empleado)}</span>
            <span className="text-content-3 tabular-nums">· {cuando}</span>
            {carga.estado === 'sin_verificar' && (
                <Badge variant="warning" size="sm" uppercase={false}>sin comprobar</Badge>
            )}
        </div>
    );
}

function ItemsExpand({ receiptId, carga, comoPanel = false }) {
    const { hasPermission } = useAuth();
    const canVerMontos = hasPermission('compras_ver_montos');
    const [items,   setItems]   = useState(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let cancelled = false;
        fetchPurchaseReceiptItems(receiptId)
            .then(({ data }) => {
                if (!cancelled) { setItems(data || []); setLoading(false); }
            });
        return () => { cancelled = true; };
    }, [receiptId]);

    if (loading) return (
        <div className="px-6 py-4"><SkeletonText lines={3} /></div>
    );
    if (!items?.length) return (
        <div className="px-6 py-4 text-label text-content-3">Sin productos registrados.</div>
    );

    // ── En el teléfono, una lista y no una tabla ───────────────────────────
    // Ocho columnas (#, id, descripción, cantidad, unitario, total, lote y
    // vencimiento) piden ~700px. Dentro de un expediente que ya ocupa la
    // pantalla entera, deslizar de lado para leer un ítem es exactamente lo que
    // el expediente venía a sacar — el usuario lo dijo así: «sigue en modo
    // tabla, no es adaptado a móvil». Cada ítem pasa a ser un bloque con la
    // descripción arriba y el total de línea a la derecha, que es el par por el
    // que se abre el detalle de una compra.
    if (comoPanel) return (
        <div className="flex flex-col px-3 py-2">
            <CargadaDesdePortal carga={carga} />
            {items.map((it) => {
                const lote = it.lote && it.lote !== 'GENERICO' ? it.lote : null;
                return (
                    <div key={it.linea_num} className="py-2.5 border-b border-divider last:border-b-0">
                        <div className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0 text-body-sm font-bold text-content">
                                {it.descripcion || `Producto ${it.erp_product_id}`}
                            </span>
                            {canVerMontos && (
                                <span className="shrink-0 text-body font-black tabular-nums text-content">
                                    {fmt$(it.total_linea)}
                                </span>
                            )}
                        </div>
                        <div className="mt-1 flex items-center gap-2 flex-wrap text-caption text-content-3">
                            <span className="tabular-nums">{formatQty(it.cantidad)} u.</span>
                            {canVerMontos && <span className="tabular-nums">× {fmt$(it.precio_unitario)}</span>}
                            {lote && <span>lote {lote}</span>}
                            {it.fecha_vencimiento && <span className="tabular-nums">vence {it.fecha_vencimiento}</span>}
                        </div>
                    </div>
                );
            })}
        </div>
    );

    // Encabezado y celda se filtran con la MISMA condición: filtrar uno solo
    // deja las columnas corridas bajo títulos que no les corresponden. Con
    // `DataTable` esa condición vive UNA vez acá y otra en la fila, en vez de
    // repetirse en un `<th>` y un `<td>` que nadie garantiza que sigan juntos.
    const COLS = [
        { key: 'linea',  label: '#' },
        { key: 'id',     label: 'ID Producto' },
        { key: 'desc',   label: 'Descripción' },
        { key: 'cant',   label: 'Cant.', align: 'center' },
        ...(canVerMontos ? [
            { key: 'unit',  label: 'P. Unit.',    align: 'right' },
            { key: 'total', label: 'Total', align: 'right' },
        ] : []),
        { key: 'lote',   label: 'Lote',        align: 'center', hideBelow: 'md' },
        { key: 'vence',  label: 'Vencimiento', align: 'center', hideBelow: 'md' },
    ];

    return (
        <div className="px-4 py-3">
            <CargadaDesdePortal carga={carga} />
            {/* `movil={false}` con su motivo: en el teléfono esta rama NO se
                dibuja. `ExpedienteMovil` monta el mismo componente con
                `comoPanel`, que sale arriba en bloques —es el diseño que pidió
                el usuario: «sigue en modo tabla, no es adaptado a móvil»— así que
                el modo ficha de `DataTable` acá sería una tercera forma de lo
                mismo, compitiendo con la que él aprobó. */}
            <DataTable columns={COLS} movil={false} minWidth="700px">
                {items.map((it, i) => {
                    const lote = it.lote && it.lote !== 'GENERICO' ? it.lote : null;
                    return (
                        <DataRow key={it.linea_num} index={i}>
                            <DataCell className="text-content-3 tabular-nums">{it.linea_num}</DataCell>
                            <DataCell className="text-content-3 tabular-nums font-mono">{it.erp_product_id ?? '—'}</DataCell>
                            <DataCell className="text-content-2 font-medium">{it.descripcion || '—'}</DataCell>
                            <DataCell align="center" className="text-content-2 tabular-nums">{fmtNum(it.cantidad)}</DataCell>
                            {canVerMontos && <DataCell align="right" className="text-content-2 tabular-nums">{fmt$(it.precio_unitario)}</DataCell>}
                            {canVerMontos && <DataCell align="right" className="font-semibold text-content tabular-nums">{fmt$(it.total_linea)}</DataCell>}
                            <DataCell align="center" hideBelow="md" className="text-content-3">
                                {lote
                                    ? <Badge variant="chart-3" uppercase={false}>{lote}</Badge>
                                    : <span className="text-content-3">—</span>
                                }
                            </DataCell>
                            <DataCell align="center" hideBelow="md" className="text-content-3">
                                {fmtDate(it.fecha_vencimiento)}
                            </DataCell>
                        </DataRow>
                    );
                })}
            </DataTable>
        </div>
    );
}

// ── TabFacturas ───────────────────────────────────────────────────────────────

function TabFacturas({
    periodo, setPeriodo, periodoInicial,
    suppliers, supplierId, setSupplierId, sinProveedor, setSinProveedor,
    unlinkedCount, searchTerm, opciones, setElegido,
}) {
    const [dateStart, dateEnd] = periodo.split('|');
    const { hasPermission } = useAuth();
    // Canon 2026-08-03: en Compras el monto es una columna más — el historial
    // (fecha, proveedor, estado, ítems) se lee igual sin ver cuánto costó.
    const canVerMontos = hasPermission('compras_ver_montos');
    const cols = useMemo(
        () => (canVerMontos ? FACTURA_COLS : FACTURA_COLS.filter(c => !['subtotal', 'iva', 'total'].includes(c.key))),
        [canVerMontos]);
    const [rows,      setRows]      = useState([]);
    const [loading,   setLoading]   = useState(false);
    const [page,      setPage]      = useState(1);
    const [total,     setTotal]     = useState(0);
    const [expandedId, setExpandedId] = useState(null);
    // Las compras de la página que se cargaron con «Cargar en Bodega».
    const [delPortal, setDelPortal] = useState({});
    // Cómo entró: '' todas · 'portal' · 'mano'.
    const [origen, setOrigen] = useState('');
    // El detalle de la factura vive en un `<tr colSpan>` hermano, que en el
    // teléfono no se pinta: `DataTable` ahí dibuja fichas. Va al expediente.
    const { enTelefono, abierto } = useExpedienteMovil(rows, expandedId);

    // Dos búsquedas seguidas pueden volver al revés: la vieja pisaría a la nueva.
    const [noCargo, setNoCargo] = useState(false);
    const vigente = useRef(0);
    const load = useCallback(async () => {
        const turno = ++vigente.current;
        setLoading(true);
        setNoCargo(false);
        setExpandedId(null);
        const from = (page - 1) * PAGE_SIZE;
        const to   = from + PAGE_SIZE - 1;

        let idsPortal = null;
        if (origen) {
            const { ids, error } = await fetchIdsDesdePortal();
            if (error) console.warn('[compras] no se pudo leer qué entró desde el portal:', error.message);
            idsPortal = ids;
        }
        const { data, count, error: e } = await fetchPurchaseReceiptsPage({ from, to, dateStart, dateEnd, sinProveedor, supplierId, searchTerm, origen, idsPortal });
        if (turno !== vigente.current) return;
        if (e) console.error('[compras] no se pudo leer la lista:', e.message);
        setNoCargo(Boolean(e));
        setRows(data || []);
        setTotal(count || 0);
        setLoading(false);
        const { porCompra, error } = await fetchCargadasDesdePortal((data || []).map(r => r.erp_purchase_id));
        if (error) console.warn('[compras] no se pudo leer qué entró desde el portal:', error.message);
        if (turno === vigente.current) setDelPortal(porCompra);
    }, [dateStart, dateEnd, supplierId, sinProveedor, searchTerm, page, origen]);

    // Reset page when filters change
    useEffect(() => { setPage(1); }, [dateStart, dateEnd, supplierId, sinProveedor, searchTerm, origen]); // eslint-disable-line react-hooks/set-state-in-effect
    useEffect(() => { load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial/recarga al cambiar filtros

    const totalPages = Math.ceil(total / PAGE_SIZE);

    const provName = (row) =>
        row.suppliers?.nombre || row.proveedor || '—';

    const estadoBadge = (estado) => {
        if (!estado || estado === 'VIGENTE')
            return <Badge variant="success" uppercase={false}>Vigente</Badge>;
        return <Badge variant="danger" uppercase={false}>{estado}</Badge>;
    };

    return (
        <div className="flex flex-col gap-4">
            {/* Aviso global: facturas sin proveedor */}
            {unlinkedCount > 0 && (
                <Button
                    size="sm"
                    tone="warning"
                    icon={AlertTriangle}
                    onClick={() => { setSinProveedor(v => !v); setSupplierId(''); }}
                >
                    {unlinkedCount} factura{unlinkedCount !== 1 ? 's' : ''} sin proveedor vinculado
                    <span className="ml-1 text-caption font-bold underline">{sinProveedor ? 'Ver todas' : 'Filtrar'}</span>
                </Button>
            )}

            {/* Filter pill — vive en el body, no en el header (regla §17 DESIGN.md) */}
            <div className="flex justify-end">
                <FilterBar
                    onClear={() => { setSupplierId(''); setSinProveedor(false); setOrigen(''); setPeriodo(periodoInicial); }}
                    activeCount={[supplierId, sinProveedor, origen, periodo !== periodoInicial].filter(Boolean).length}
                >
                    {opciones.length > 0 && <SeccionDeHistorico placeholder="Bodega" valor="" onChange={setElegido} opciones={opciones} />}
                    {/* 3 · tiempo — esta vista no tiene ámbito ni entidad antes */}
                    <FilterBar.Section active={periodo !== periodoInicial} onClear={() => setPeriodo(periodoInicial)} label="período">
                        <PeriodPicker value={periodo} onChange={setPeriodo} />
                    </FilterBar.Section>

                    {/* 2 · entidad */}
                    <FilterBar.Section active={!!supplierId} onClear={() => setSupplierId('')} label="proveedor">
                        <Users size={12} className="text-content-3 shrink-0" />
                        <div className="w-[180px]">
                            <LiquidSelect
                                value={sinProveedor ? '' : supplierId}
                                onChange={val => { setSupplierId(val); setSinProveedor(false); }}
                                disabled={sinProveedor}
                                options={suppliers.map(s => ({ value: s.id, label: s.nombre }))}
                                placeholder="Proveedores"
                                compact bare
                            />
                        </div>
                    </FilterBar.Section>

                    <FilterBar.Section active={!!origen} onClear={() => setOrigen('')} label="cómo entró">
                        <div className="w-[150px]">
                            <LiquidSelect
                                value={origen}
                                onChange={val => setOrigen(val || '')}
                                options={ORIGENES}
                                placeholder="Cómo entró"
                                compact bare
                            />
                        </div>
                    </FilterBar.Section>
                </FilterBar>
            </div>

            {/* Summary line */}
            <div className="text-label text-content-3 font-medium px-1">
                {loading ? 'Cargando…' : `${total.toLocaleString('es-SV')} factura${total !== 1 ? 's' : ''}`}
            </div>

            <DataTable columns={cols} loading={loading} error={noCargo} /* La inferencia toma la primera columna como identidad, y acá esa
                   es la fecha: la ficha decía «05/08/2026 · $2.00 · JOSE…». A una
                   lista de compras se entra buscando a QUIÉN se le compró. */
                /* `apilada`: la celda del proveedor es una fila horizontal
                   —aviso de «sin vincular», nombre y número— sin nada que pueda
                   encoger, así que en la mitad izquierda se recortaba: medido,
                   77px en 9 de 51 tarjetas. Ver §32.9. */
                movil={{ usarAccionDeFila: true, identidad: 'proveedor', ancla: 'total', apilada: true }}
                empty={{ icon: ShoppingCart, message: 'Sin facturas en el período' }}>
                {rows.map((row, i) => (
                    <React.Fragment key={row.id}>
                        <DataRow index={i} aria-expanded={expandedId === row.id} onClick={() => setExpandedId(expandedId === row.id ? null : row.id)}>
                            <DataCell>
                                <span className="font-semibold text-content-2 tabular-nums">{fmtDate(row.fecha)}</span>
                            </DataCell>
                            <DataCell>
                                <div className="flex items-center gap-1.5">
                                    {!row.supplier_id && (
                                        <AlertTriangle size={12} className="text-warning shrink-0" title="Proveedor sin vincular" />
                                    )}
                                    <span className="text-content font-medium text-body-sm">{provName(row)}</span>
                                    {!row.supplier_id && (
                                        <span className="text-micro font-mono text-content-3">#{row.erp_purchase_id}</span>
                                    )}
                                    {delPortal[row.erp_purchase_id] && (
                                        <Badge variant="info" size="sm" uppercase={false}
                                            title={`Cargada desde el portal por ${shortEmployeeName(delPortal[row.erp_purchase_id].empleado)}`}>
                                            <MonitorCheck size={11} className="mr-1 inline" />Desde el portal
                                        </Badge>
                                    )}
                                </div>
                                {row.documento_numero && (
                                    <span className="block text-micro font-mono text-content-3 truncate">
                                        {row.documento_tipo ? `${row.documento_tipo} · ` : ''}{row.documento_numero}
                                    </span>
                                )}
                            </DataCell>
                            <DataCell align="center" hideBelow="md">{estadoBadge(row.estado)}</DataCell>
                            <DataCell align="center">
                                <span className="tabular-nums text-content-2">{row.purchase_receipt_items?.length ?? '—'}</span>
                            </DataCell>
                            {canVerMontos && (
                                <>
                                    <DataCell align="right" hideBelow="md">
                                        <span className="tabular-nums text-content-2 text-label">{fmt$(row.subtotal)}</span>
                                    </DataCell>
                                    <DataCell align="right" hideBelow="lg">
                                        <span className="tabular-nums text-content-3 text-label">{fmt$(row.iva)}</span>
                                    </DataCell>
                                    <DataCell align="right">
                                        <span className="tabular-nums font-bold text-content">{fmt$(row.total)}</span>
                                    </DataCell>
                                </>
                            )}
                            <DataCell align="center">
                                {/* Era un `<button>` SIN onClick: recibía el foco, se anunciaba
                                    como botón y no hacía nada al pulsar Enter. Ahora es lo que
                                    siempre fue —el indicador de la fila— y quien abre es la
                                    fila, que ya responde al teclado. */}
                                <span aria-hidden="true" className="inline-flex text-content-3 group-hover:text-brand-text transition-colors p-1 rounded-lg">
                                    {expandedId === row.id
                                        ? <ChevronDown size={14} strokeWidth={2.5} />
                                        : <ChevronRight size={14} strokeWidth={2.5} />
                                    }
                                </span>
                            </DataCell>
                        </DataRow>
                        {expandedId === row.id && !enTelefono && (
                            <tr>
                                <td colSpan={cols.length} className="p-0">
                                    <ItemsExpand receiptId={row.id} carga={delPortal[row.erp_purchase_id]} />
                                </td>
                            </tr>
                        )}
                    </React.Fragment>
                ))}
            </DataTable>

            {/* El detalle de la factura, a pantalla completa en el teléfono. */}
            <ExpedienteMovil
                abierto={abierto}
                onClose={() => setExpandedId(null)}
                titulo={abierto?.proveedor || 'Factura de compra'}
                subtitulo={abierto?.fecha}
            >
                {(row) => <ItemsExpand receiptId={row.id} carga={delPortal[row.erp_purchase_id]} comoPanel />}
            </ExpedienteMovil>

            {totalPages > 1 && (
                <TablePagination page={page} totalPages={totalPages} onPageChange={setPage} total={total} pageSize={PAGE_SIZE} />
            )}
        </div>
    );
}

// ── TabProductos ──────────────────────────────────────────────────────────────

function TabProductos({ searchTerm, opciones, setElegido }) {
    const { hasPermission } = useAuth();
    const canVerMontos = hasPermission('compras_ver_montos');
    const cols = useMemo(
        () => (canVerMontos ? PRODUCTO_COLS : PRODUCTO_COLS.filter(c => !['avg_cost', 'last_cost'].includes(c.key))),
        [canVerMontos]);
    const [rows,    setRows]    = useState([]);
    const [loading, setLoading] = useState(false);
    const [page,    setPage]    = useState(1);
    const [total,   setTotal]   = useState(0);

    const [noCargo, setNoCargo] = useState(false);
    const vigente = useRef(0);
    const load = useCallback(async () => {
        const turno = ++vigente.current;
        setLoading(true);
        setNoCargo(false);
        const from = (page - 1) * PAGE_SIZE;
        const to   = from + PAGE_SIZE - 1;

        const { data, count, error: e } = await fetchProductPurchaseSummaryPage(from, to, searchTerm);
        if (turno !== vigente.current) return;
        if (e) console.error('[compras] no se pudo leer la lista:', e.message);
        setNoCargo(Boolean(e));
        setRows(data || []);
        setTotal(count || 0);
        setLoading(false);
    }, [searchTerm, page]);

    useEffect(() => { setPage(1); }, [searchTerm]); // eslint-disable-line react-hooks/set-state-in-effect -- resetea paginación al cambiar búsqueda
    useEffect(() => { load(); }, [load]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial/recarga al cambiar filtros

    const totalPages = Math.ceil(total / PAGE_SIZE);

    return (
        <div className="flex flex-col gap-4">
            {opciones.length > 0 && (
                <div className="flex justify-end">
                    <FilterBar activeCount={0}><SeccionDeHistorico placeholder="Bodega" valor="" onChange={setElegido} opciones={opciones} /></FilterBar>
                </div>
            )}
            <div className="text-label text-content-3 font-medium px-1">
                {loading ? 'Cargando…' : `${total.toLocaleString('es-SV')} producto${total !== 1 ? 's' : ''} comprados por Bodega · el más reciente primero`}
            </div>

            <DataTable columns={cols} loading={loading} error={noCargo}
                movil={{ identidad: 'producto', ancla: 'last_cost' }}
                empty={{ icon: Package, message: 'Sin productos con historial de compras' }}>
                {rows.map((row, i) => (
                    <DataRow key={row.erp_product_id} index={i}>
                        <DataCell>
                            <span className="block font-semibold text-content text-body-sm">{row.nombre || `Producto ${row.erp_product_id}`}</span>
                            <span className="block text-micro text-content-3 truncate">
                                <span className="font-mono tabular-nums">#{row.erp_product_id}</span>
                                {row.ultimo_proveedor && <> · {row.ultimo_proveedor}</>}
                            </span>
                        </DataCell>
                        <DataCell align="center">
                            <span className="tabular-nums text-content-2 font-medium text-label">{fmtDate(row.last_purchase_date)}</span>
                            <span className="block text-micro text-content-3 tabular-nums">desde {fmtDate(row.first_purchase_date)}</span>
                        </DataCell>
                        <DataCell align="center" hideBelow="md">
                            <span className="tabular-nums text-content-2">{row.total_receipts}</span>
                        </DataCell>
                        <DataCell align="right" hideBelow="md">
                            <span className="tabular-nums text-content-2 text-label">{fmtNum(row.total_units_received)}</span>
                        </DataCell>
                        {canVerMontos && (
                            <>
                                <DataCell align="right" hideBelow="lg">
                                    <span className="tabular-nums text-content-3 text-label">{fmt$(row.avg_cost)}</span>
                                </DataCell>
                                <DataCell align="right">
                                    <span className="tabular-nums font-bold text-content text-label">{fmt$(row.latest_cost)}</span>
                                    <CambioDeCosto actual={row.latest_cost} anterior={row.costo_anterior} />
                                </DataCell>
                            </>
                        )}
                    </DataRow>
                ))}
            </DataTable>

            {totalPages > 1 && (
                <TablePagination page={page} totalPages={totalPages} onPageChange={setPage} total={total} pageSize={PAGE_SIZE} />
            )}
        </div>
    );
}

// ── ComprasView ───────────────────────────────────────────────────────────────

export default function ComprasView() {
    const { hasPermission } = useAuth();
    const [searchParams, setSearchParams] = useSearchParams();
    const rawTab    = searchParams.get('tab');
    // Mismo patrón que el resto del portal: la pestaña por defecto es la primera
    // PERMITIDA, no `facturas` fijo.
    const allowedTabs = TABS.filter(t => hasPermission(`compras_tab_${t.key}`));
    const activeTab = allowedTabs.some(t => t.key === rawTab)
        ? rawTab
        : (allowedTabs[0]?.key ?? 'facturas');
    const setActiveTab = (tab) => setSearchParams(p => { p.set('tab', tab); return p; });

    const [search, setSearch, busqueda] = useBusqueda();

    const periodoInicial = ultimosDias(30);
    const [periodo, setPeriodo] = useState(periodoInicial);

    // El histórico de sólo consulta cambia la lectura completa.
    const [elegido, setElegido] = useState('');
    const { opciones, historica } = useHistoricos(elegido, true);

    const [suppliers,     setSuppliers]     = useState([]);
    const [supplierId,    setSupplierId]    = useState('');
    const [sinProveedor,  setSinProveedor]  = useState(false);
    const [unlinkedCount, setUnlinkedCount] = useState(0);

    // Load supplier list + global unlinked count once
    useEffect(() => {
        fetchSuppliersBasic()
            .then(({ data, error }) => {
                if (error) { console.error('fetchSuppliersBasic:', error.message); return; }
                setSuppliers(data || []);
            });
        fetchUnlinkedPurchaseReceiptsCount()
            .then(({ count }) => setUnlinkedCount(count || 0));
    }, []);

    // filtersContent es SOLO tabs+búsqueda — una sola fila de header, igual
    // que FacturasCompraView/LaboratoriosView/PedidosView. El pill de fecha/
    // proveedor y el aviso de "sin proveedor" viven en el body, junto a la
    // tabla (regla §17 DESIGN.md — antes vivían aquí, hallazgo de la
    // auditoría UI/UX del menú, ver TabFacturas).
    const filtersContent = (
        <ViewTabBar
            tabs={allowedTabs}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            searchValue={search}
            onSearchChange={setSearch}
            showSearch
        />
    );

    if (!historica) {
        return (
            <GlassViewLayout icon={ShoppingCart} title="Compras (Bodega)" filtersContent={filtersContent}>
                {activeTab === 'facturas' && (
                    <TabFacturas
                        opciones={opciones} setElegido={setElegido}
                        periodo={periodo} setPeriodo={setPeriodo} periodoInicial={periodoInicial}
                        suppliers={suppliers}
                        supplierId={supplierId || null} setSupplierId={setSupplierId}
                        sinProveedor={sinProveedor} setSinProveedor={setSinProveedor}
                        unlinkedCount={unlinkedCount}
                        searchTerm={busqueda}
                    />
                )}
                {activeTab === 'productos' && (
                    <TabProductos searchTerm={busqueda} opciones={opciones} setElegido={setElegido} />
                )}
            </GlassViewLayout>
        );
    }

    return (
        <GlassViewLayout icon={ShoppingCart} title="Compras" filtersContent={filtersContent}>
            <Suspense fallback={<SkeletonText lines={6} />}>
                <ComprasHistoricas key={`${historica.id}-${activeTab}`} pestana={activeTab} historico={historica} searchTerm={busqueda}
                    elegido={elegido} setElegido={setElegido} opciones={opciones} CambioDeCosto={CambioDeCosto}
                    periodo={periodo} setPeriodo={setPeriodo} periodoInicial={periodoInicial} />
            </Suspense>
        </GlassViewLayout>
    );
}
