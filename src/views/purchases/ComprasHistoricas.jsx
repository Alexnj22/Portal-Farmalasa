import { Fragment, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Package, ShoppingCart, Users } from 'lucide-react';
import { leerCompraHistorica, leerComprasHistoricas, leerProductosComprados } from '@nucleo/data/historico';
import { csvDeComprasHistoricas, csvDeProductosComprados, todasLasFilas } from '@nucleo/utils/historico';
import { exportCsv } from '@nucleo/utils/csvExport';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useLectura } from '@nucleo/hooks/useLectura';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import ExpedienteMovil from '../../components/common/ExpedienteMovil';
import FilterBar from '../../components/common/FilterBar';
import LiquidSelect from '../../components/common/LiquidSelect';
import Notice from '../../components/common/Notice';
import PeriodPicker from '../../components/common/PeriodPicker';
import SeccionDeHistorico from '../../components/common/SeccionDeHistorico';
import TablePagination from '../../components/common/TablePagination';
import { SkeletonText } from '../../components/common/StateViews';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import { useExpedienteMovil } from '../../components/common/usarExpediente';

const TAM = 50;
const fecha = (d) => fechaNumerica(d, { vacio: '—' });
const cantidad = (n) => formatQty(n || 0, { decimalesMax: 2 });

/** Compras del histórico de sólo consulta: la misma pantalla, con su propia lectura. */
export default function ComprasHistoricas({ pestana, ...props }) {
    return pestana === 'productos' ? <Productos {...props} /> : <Facturas {...props} />;
}

/** La descarga de lo que se ve, apagada mientras baja. */
function useDescargar(cuantas, bajar) {
    const [bajando, setBajando] = useState(false);
    return {
        key: 'exportar', icon: Download, label: 'Descargar', soloIcono: true, principal: false, disabled: !cuantas || bajando,
        onClick: async () => {
            setBajando(true);
            try {
                await bajar();
            } catch (e) {
                useToastStore.getState().showToast('No se descargó', mensajeAmigable(e, 'Intenta otra vez.'), 'error');
            } finally {
                setBajando(false);
            }
        },
    };
}

/** La página vuelve a 1 cuando cambia lo que se pide. */
function usePagina(clave) {
    const [estado, setEstado] = useState({ clave, page: 1 });
    return [estado.clave === clave ? estado.page : 1, (page) => setEstado({ clave, page })];
}

const Aviso = () => <Notice variant="info">Histórico de sólo consulta. No se suma con lo de Bodega.</Notice>;

const COLS_FACTURAS = [
    { key: 'fecha', label: 'Fecha' },
    { key: 'proveedor', label: 'Proveedor' },
    { key: 'items', label: 'Productos', align: 'center' },
    { key: 'total', label: 'Total', align: 'right', monto: true },
    { key: 'expand', label: '', align: 'center' },
];

function Facturas({ historico, searchTerm, elegido, setElegido, opciones, periodo, setPeriodo, periodoInicial }) {
    const [dateStart, dateEnd] = periodo.split('|');
    const verMontos = useAuth().hasPermission('compras_ver_montos');
    const cols = COLS_FACTURAS.filter((c) => verMontos || !c.monto);
    const [proveedor, setProveedor] = useState('');
    const [abiertaId, setAbiertaId] = useState(null);
    const clave = [dateStart, dateEnd, searchTerm, proveedor].join('|');
    const [page, setPage] = usePagina(clave);
    const pedir = (limite, salto) => leerComprasHistoricas({ branchId: historico.id, fini: dateStart, ffin: dateEnd, texto: searchTerm, proveedor, limite, salto });
    const { data, error, cargando } = useLectura(() => pedir(TAM, (page - 1) * TAM), [historico.id, clave, page]);
    const filas = (data?.filas || []).map((f) => ({ ...f, id: f.compra }));
    const cuantas = data?.cuantas || 0;
    const { enTelefono, abierto } = useExpedienteMovil(filas, abiertaId);
    const descargar = useDescargar(verMontos && cuantas, async () => {
        const c = csvDeComprasHistoricas(await todasLasFilas(pedir, cuantas));
        exportCsv(c.headers, c.rows, `compras_${dateStart}_${dateEnd}.csv`, 'compras');
    });

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-end">
                <FilterBar onClear={() => { setElegido(''); setProveedor(''); setPeriodo(periodoInicial); }}
                    activeCount={1 + (proveedor ? 1 : 0) + (periodo !== periodoInicial ? 1 : 0)} acciones={[descargar]}>
                    <SeccionDeHistorico placeholder="Bodega" valor={elegido} onChange={setElegido} opciones={opciones} />
                    <FilterBar.Section active={periodo !== periodoInicial} onClear={() => setPeriodo(periodoInicial)} label="período">
                        <PeriodPicker value={periodo} onChange={setPeriodo} />
                    </FilterBar.Section>
                    <FilterBar.Section active={!!proveedor} onClear={() => setProveedor('')} label="proveedor">
                        <Users size={12} className="text-content-3 shrink-0" />
                        <div className="w-[180px]">
                            <LiquidSelect value={proveedor} onChange={(v) => setProveedor(v || '')} options={(data?.proveedores || []).map((p) => ({ value: p, label: p }))} placeholder="Proveedores" compact bare />
                        </div>
                    </FilterBar.Section>
                </FilterBar>
            </div>
            <Aviso />
            <div className="text-label text-content-3 font-medium px-1">
                {cargando ? 'Cargando…' : `${formatQty(cuantas)} factura${cuantas !== 1 ? 's' : ''}${verMontos ? ` · ${formatMoney(data?.suma || 0)}` : ''}`}
            </div>
            <DataTable columns={cols} loading={cargando && !filas.length} error={error}
                movil={{ usarAccionDeFila: true, identidad: 'proveedor', ancla: 'total', apilada: true }}
                empty={{ icon: ShoppingCart, message: 'Sin facturas en el período' }}>
                {filas.map((f, i) => {
                    const abierta = abiertaId === f.id;
                    return (
                        <Fragment key={f.id}>
                            <DataRow index={i} aria-expanded={abierta} onClick={() => setAbiertaId(abierta ? null : f.id)}>
                                <DataCell><span className="font-semibold text-content-2 tabular-nums">{fecha(f.fecha)}</span></DataCell>
                                <DataCell>
                                    <span className="block text-content font-medium text-body-sm">{f.proveedor || '—'}</span>
                                    <span className="block text-micro font-mono text-content-3">#{f.compra}</span>
                                </DataCell>
                                <DataCell align="center"><span className="tabular-nums text-content-2">{f.productos}</span></DataCell>
                                {verMontos && <DataCell align="right"><span className="tabular-nums font-bold text-content">{formatMoney(f.total)}</span></DataCell>}
                                <DataCell align="center">
                                    <span aria-hidden="true" className="inline-flex text-content-3 group-hover:text-brand-text transition-colors p-1 rounded-lg">
                                        {abierta ? <ChevronDown size={14} strokeWidth={2.5} /> : <ChevronRight size={14} strokeWidth={2.5} />}
                                    </span>
                                </DataCell>
                            </DataRow>
                            {abierta && !enTelefono && (
                                <tr><td colSpan={cols.length} className="p-0"><div className="px-4 py-3"><Detalle historico={historico} compra={f.compra} verMontos={verMontos} /></div></td></tr>
                            )}
                        </Fragment>
                    );
                })}
            </DataTable>
            <ExpedienteMovil abierto={abierto} onClose={() => setAbiertaId(null)} titulo={abierto?.proveedor || 'Factura de compra'} subtitulo={abierto?.fecha}>
                {(f) => <Detalle historico={historico} compra={f.compra} verMontos={verMontos} />}
            </ExpedienteMovil>
            {cuantas > TAM && <TablePagination page={page} totalPages={Math.ceil(cuantas / TAM)} onPageChange={setPage} total={cuantas} pageSize={TAM} />}
        </div>
    );
}

const COLS_DETALLE = [
    { key: 'desc', label: 'Descripción' },
    { key: 'cant', label: 'Cant.', align: 'center' },
    { key: 'unit', label: 'P. Unit.', align: 'right', monto: true },
    { key: 'total', label: 'Total', align: 'right', monto: true },
];

function Detalle({ historico, compra, verMontos }) {
    const { data, error, cargando } = useLectura(() => leerCompraHistorica(historico.id, compra), [historico.id, compra]);
    if (cargando) return <SkeletonText lines={3} />;
    return (
        <DataTable columns={COLS_DETALLE.filter((c) => verMontos || !c.monto)} error={error} movil={{ identidad: 'desc', ancla: 'total', chips: ['cant'] }}
            empty={{ icon: Package, message: 'Sin productos registrados' }}>
            {(data || []).map((l, i) => (
                <DataRow key={l.numero} index={i}>
                    <DataCell>
                        <span className="block text-content-2 font-medium">{l.descripcion}</span>
                        {l.codigo && <span className="block text-micro font-mono text-content-3">{l.codigo}</span>}
                    </DataCell>
                    <DataCell align="center" className="text-content-2 tabular-nums">{cantidad(l.cantidad)}</DataCell>
                    {verMontos && <DataCell align="right" className="text-content-2 tabular-nums">{formatMoney(l.costo)}</DataCell>}
                    {verMontos && <DataCell align="right" className="font-semibold text-content tabular-nums">{formatMoney(l.total)}</DataCell>}
                </DataRow>
            ))}
        </DataTable>
    );
}

const COLS_PRODUCTOS = [
    { key: 'producto', label: 'Producto' },
    { key: 'ultima', label: 'Última compra', align: 'center' },
    { key: 'facturas', label: 'Veces comprado', align: 'center', hideBelow: 'md' },
    { key: 'unidades', label: 'Unidades', align: 'right', hideBelow: 'md' },
    { key: 'avg_cost', label: 'Costo promedio', align: 'right', hideBelow: 'lg', monto: true },
    { key: 'last_cost', label: 'Último costo', align: 'right', monto: true },
];

function Productos({ historico, searchTerm, elegido, setElegido, opciones, CambioDeCosto }) {
    const verMontos = useAuth().hasPermission('compras_ver_montos');
    const [page, setPage] = usePagina(searchTerm);
    const pedir = (limite, salto) => leerProductosComprados({ branchId: historico.id, texto: searchTerm, limite, salto });
    const { data, error, cargando } = useLectura(() => pedir(TAM, (page - 1) * TAM), [historico.id, searchTerm, page]);
    const filas = data?.filas || [];
    const cuantas = data?.cuantas || 0;
    const descargar = useDescargar(verMontos && cuantas, async () => {
        const c = csvDeProductosComprados(await todasLasFilas(pedir, cuantas));
        exportCsv(c.headers, c.rows, 'productos_comprados.csv', 'compras');
    });

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-end">
                <FilterBar onClear={() => setElegido('')} activeCount={1} acciones={[descargar]}>
                    <SeccionDeHistorico placeholder="Bodega" valor={elegido} onChange={setElegido} opciones={opciones} />
                </FilterBar>
            </div>
            <Aviso />
            <div className="text-label text-content-3 font-medium px-1">
                {cargando ? 'Cargando…' : `${formatQty(cuantas)} producto${cuantas !== 1 ? 's' : ''} · el más reciente primero`}
            </div>
            <DataTable columns={COLS_PRODUCTOS.filter((c) => verMontos || !c.monto)} loading={cargando && !filas.length} error={error}
                movil={{ identidad: 'producto', ancla: 'last_cost' }} empty={{ icon: Package, message: 'Sin productos con historial de compras' }}>
                {filas.map((p, i) => (
                    <DataRow key={p.id} index={i}>
                        <DataCell>
                            <span className="block font-semibold text-content text-body-sm">{p.nombre}</span>
                            <span className="block text-micro text-content-3 truncate">{[p.codigo, p.proveedor].filter(Boolean).join(' · ')}</span>
                        </DataCell>
                        <DataCell align="center">
                            <span className="tabular-nums text-content-2 font-medium text-label">{fecha(p.ultima)}</span>
                            <span className="block text-micro text-content-3 tabular-nums">desde {fecha(p.primera)}</span>
                        </DataCell>
                        <DataCell align="center" hideBelow="md"><span className="tabular-nums text-content-2">{p.veces}</span></DataCell>
                        <DataCell align="right" hideBelow="md"><span className="tabular-nums text-content-2 text-label">{cantidad(p.unidades)}</span></DataCell>
                        {verMontos && <DataCell align="right" hideBelow="lg"><span className="tabular-nums text-content-3 text-label">{formatMoney(p.costo_promedio || 0)}</span></DataCell>}
                        {verMontos && (
                            <DataCell align="right">
                                <span className="tabular-nums font-bold text-content text-label">{formatMoney(p.ultimo_costo || 0)}</span>
                                <CambioDeCosto actual={p.ultimo_costo} anterior={p.costo_anterior} />
                            </DataCell>
                        )}
                    </DataRow>
                ))}
            </DataTable>
            {cuantas > TAM && <TablePagination page={page} totalPages={Math.ceil(cuantas / TAM)} onPageChange={setPage} total={cuantas} pageSize={TAM} />}
        </div>
    );
}
