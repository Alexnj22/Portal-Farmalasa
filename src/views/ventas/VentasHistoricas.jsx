import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Download, Eye, EyeOff, FileText, Package, Star, TrendingUp, Trophy, Users } from 'lucide-react';
import { leerProductosHistoricos, leerResumenHistorico, leerVendedoresHistoricos, leerVentaHistorica, leerVentasHistoricas } from '@nucleo/data/historico';
import { csvDeProductosHistoricos, csvDeVendedoresHistoricos, csvDeVentasHistoricas } from '@nucleo/utils/historico';
import { filtrar } from '@nucleo/utils/busqueda';
import { exportCsv } from '@nucleo/utils/csvExport';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { hora12 } from '@nucleo/utils/hora';
import { mesEnCurso, montoPrivado, periodoAnterior, diasDelRango, variacionPorDia } from '@nucleo/utils/ventasPeriodo';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import Badge from '../../components/common/Badge';
import CarrilCards from '../../components/common/CarrilCards';
import ExpedienteMovil from '../../components/common/ExpedienteMovil';
import FilterBar from '../../components/common/FilterBar';
import IconoEnCaja from '../../components/common/IconoEnCaja';
import Notice from '../../components/common/Notice';
import PeriodPicker from '../../components/common/PeriodPicker';
import StatCard from '../../components/common/StatCard';
import TablePagination from '../../components/common/TablePagination';
import { SkeletonText } from '../../components/common/StateViews';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import { useExpedienteMovil } from '../../components/common/usarExpediente';

const TOPE_DE_DESCARGA = 500;
const PANEL = 'px-5 py-4 bg-gradient-to-br from-chart-1/10 via-surface-card to-surface-card-hover';
const unidades = (n) => formatQty(n, { decimalesMax: 2 });
const nombreDeArchivo = (que, fini, ffin) => `${que}_${fini}_${ffin}.csv`;

/** Lee y guarda sólo la última respuesta: cambiar el período no mezcla dos. */
function useLectura(leer, deps) {
    const [estado, setEstado] = useState({ data: null, error: null, cargando: true });
    useEffect(() => {
        let vivo = true;
        setEstado((e) => ({ ...e, cargando: true })); // eslint-disable-line react-hooks/set-state-in-effect -- otro período, otra lectura
        leer().then(({ data, error }) => { if (vivo) setEstado({ data: error ? null : data, error, cargando: false }); });
        return () => { vivo = false; };
    }, deps); // eslint-disable-line react-hooks/exhaustive-deps -- las dependencias las da quien llama
    return estado;
}

/**
 * El histórico de sólo consulta: la misma pantalla, con su propia lectura. Sólo para ver y descargar; aquí no hay nada que escriba.
 */
export default function VentasHistoricas({ pestana, historico, searchTerm, filterBranch, setFilterBranch, branchOptions, monthRange, setMonthRange, privacyMode, setPrivacyMode }) {
    const { hasPermission } = useAuth();
    const verCards = hasPermission('ventas_ver_cards');
    const [fini, ffin] = monthRange.split('|');
    const { prevFini, prevFfin } = periodoAnterior(fini, ffin);
    const ahora = useLectura(() => leerResumenHistorico(historico.id, fini, ffin), [historico.id, fini, ffin]);
    const antes = useLectura(() => leerResumenHistorico(historico.id, prevFini, prevFfin), [historico.id, prevFini, prevFfin]);
    const [descarga, setDescarga] = useState(null);
    const [bajando, setBajando] = useState(false);
    const descargar = async () => {
        setBajando(true);
        try {
            await descarga?.();
        } catch (e) {
            useToastStore.getState().showToast('No se descargó', mensajeAmigable(e, 'Intenta otra vez.'), 'error');
        } finally {
            setBajando(false);
        }
    };

    const mes = mesEnCurso();
    const porDefecto = `${mes.fini}|${mes.ffin}`;
    const otroPeriodo = monthRange !== porDefecto;
    const a = ahora.data, b = antes.data;
    const delta = (x, y) => (y > 0 ? variacionPorDia(x, diasDelRango(fini, ffin), y, diasDelRango(prevFini, prevFfin)) : null);
    const ticket = (r) => (r?.ventas > 0 ? r.total / r.ventas : 0);
    const Contenido = { ventas: ListaDeVentas, vendedores: Vendedores, productos: Productos }[pestana];

    return (
        <div className="p-5 md:p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                {verCards && (
                    <CarrilCards className="flex-1" ariaLabel="Resumen de ventas" fallo={!!ahora.error}>
                        {[
                            { label: 'Facturas', value: formatQty(a?.ventas || 0), icon: FileText, iconBg: 'bg-chart-1/10', iconCls: 'text-chart-1-text', valueCls: 'text-chart-1-text', delta: a && b ? delta(a.ventas, b.ventas) : null },
                            { label: 'Total ventas', value: formatMoney(a?.total || 0), icon: TrendingUp, iconBg: 'bg-success/10', iconCls: 'text-success-text', valueCls: 'text-success-text', delta: a && b ? delta(a.total, b.total) : null },
                            { label: 'Ticket Prom.', value: formatMoney(ticket(a)), icon: Star, iconBg: 'bg-chart-8/10', iconCls: 'text-chart-8-text', valueCls: 'text-content-2', delta: ticket(a) && ticket(b) ? ((ticket(a) - ticket(b)) / ticket(b)) * 100 : null },
                            { label: 'Vendedores', value: formatQty(a?.vendedores || 0), icon: Users, iconBg: 'bg-chart-1/10', iconCls: 'text-chart-1-text', valueCls: 'text-chart-1-text' },
                        ].map((c) => <StatCard key={c.label} {...c} oculto={privacyMode} tono="warning" />)}
                    </CarrilCards>
                )}
                <div className={`flex justify-end min-w-0 ${verCards ? '' : 'lg:flex-1'}`}>
                    <FilterBar
                        onClear={() => { setFilterBranch(''); setMonthRange(porDefecto); }}
                        activeCount={1 + (otroPeriodo ? 1 : 0)}
                        acciones={[
                            { key: 'exportar', icon: Download, label: 'Descargar', soloIcono: true, principal: false, disabled: !descarga || privacyMode || bajando, onClick: descargar },
                            { key: 'privacidad', icon: privacyMode ? EyeOff : Eye, label: privacyMode ? 'Mostrar montos' : 'Ocultar montos', soloIcono: true, activo: privacyMode, principal: false, onClick: () => setPrivacyMode((v) => !v) },
                        ]}
                    >
                        <FilterBar.Section active onClear={() => setFilterBranch('')} label="sucursal">
                            <FilterBar.Sucursal ancho="200px" value={filterBranch} onChange={setFilterBranch} options={branchOptions} />
                        </FilterBar.Section>
                        <FilterBar.Section active={otroPeriodo} onClear={() => setMonthRange(porDefecto)} label="fecha">
                            <PeriodPicker value={monthRange} onChange={setMonthRange} />
                        </FilterBar.Section>
                    </FilterBar>
                </div>
            </div>

            <Notice variant="info">Histórico de sólo consulta. No se suma en «Todas».</Notice>

            <Contenido historico={historico} fini={fini} ffin={ffin} texto={searchTerm} privado={privacyMode} setDescarga={setDescarga} />
        </div>
    );
}

/** La descarga de la pestaña abierta: la pone quien tiene las filas y la quita al irse. */
function useDescarga(setDescarga, listo, descargar) {
    useEffect(() => {
        setDescarga(() => (listo ? descargar : null));
        return () => setDescarga(null);
    }, [setDescarga, listo, descargar]);
}

const COLS_VENTAS = [
    { key: 'fecha', label: 'Fecha', sortable: true },
    { key: 'numero', label: 'Número', sortable: true },
    { key: 'vendedor', label: 'Vendedor', sortable: true },
    { key: 'total', label: 'Total', align: 'right', sortable: true },
];

function ListaDeVentas({ historico, fini, ffin, texto, privado, setDescarga }) {
    const [orden, setOrden] = useState({ col: 'fecha', asc: false });
    const [page, setPage] = useState(1);
    const [tam, setTam] = useState(50);
    const [abiertaId, setAbiertaId] = useState(null);
    const clave = `${fini}|${ffin}|${texto}|${orden.col}|${orden.asc}|${tam}`;
    const [vista, setVista] = useState(clave);
    // Otro filtro empieza en la primera página, en la misma pasada: no se pide la 7 de una lista de 2.
    if (vista !== clave) { setVista(clave); setPage(1); setAbiertaId(null); }
    const pedir = (limite, salto) => leerVentasHistoricas({ branchId: historico.id, fini, ffin, texto, orden: orden.col, asc: orden.asc, limite, salto });
    const { data, error, cargando } = useLectura(() => pedir(tam, (page - 1) * tam), [historico.id, clave, page]);
    const filas = data?.filas || [];
    const cuantas = data?.cuantas || 0;
    const { enTelefono, abierto } = useExpedienteMovil(filas, abiertaId);

    const descargar = useMemo(() => async () => {
        const { showToast } = useToastStore.getState();
        const todas = [];
        for (let salto = 0; salto < cuantas; salto += TOPE_DE_DESCARGA) {
            const r = await leerVentasHistoricas({ branchId: historico.id, fini, ffin, texto, orden: orden.col, asc: orden.asc, limite: TOPE_DE_DESCARGA, salto });
            if (r.error) { showToast('No se descargó', mensajeAmigable(r.error, 'Intenta otra vez.'), 'error'); return; }
            todas.push(...r.data.filas);
        }
        const c = csvDeVentasHistoricas(todas);
        exportCsv(c.headers, c.rows, nombreDeArchivo('ventas', fini, ffin), 'ventas');
    }, [historico.id, fini, ffin, texto, orden, cuantas]);
    useDescarga(setDescarga, cuantas > 0, descargar);

    return (
        <>
            <DataTable columns={COLS_VENTAS} loading={cargando && !filas.length} error={error} skeletonRows={10} minWidth="560px"
                sortKey={orden.col} sortDir={orden.asc ? 'asc' : 'desc'}
                onSort={(col) => setOrden((o) => ({ col, asc: o.col === col ? !o.asc : false }))}
                movil={{ identidad: 'numero', ancla: 'total', chips: ['fecha', 'vendedor'], usarAccionDeFila: true }}
                empty={{ icon: TrendingUp, message: texto ? 'Sin resultados' : 'Sin ventas en este período' }}>
                {filas.map((v, i) => {
                    const abierta = abiertaId === v.id;
                    return (
                        <Fragment key={v.id}>
                            <DataRow index={i} onClick={() => setAbiertaId(abierta ? null : v.id)} className={abierta ? 'bg-chart-1/10' : ''}>
                                <DataCell>
                                    <p className="text-body-sm font-bold text-content-2">{v.fecha}</p>
                                    {v.hora && <p className="text-caption text-content-3">{hora12(v.hora)}</p>}
                                </DataCell>
                                <DataCell><span className="font-mono text-label font-black text-content-3">#{v.numero}</span></DataCell>
                                <DataCell><span className="text-label text-content-2">{v.vendedor || '—'}</span></DataCell>
                                <DataCell align="right">
                                    <div className="flex items-center justify-end gap-2">
                                        <p className="text-body font-black text-content">{montoPrivado(formatMoney(v.total), privado)}</p>
                                        <ChevronDown size={12} className={`hidden lg:inline transition-transform duration-[var(--dur-base)] shrink-0 ${abierta ? 'rotate-180 text-chart-1-text' : 'text-content-3'}`} />
                                    </div>
                                </DataCell>
                            </DataRow>
                            {abierta && !enTelefono && (
                                <tr className="border-t border-chart-1/30"><td colSpan={COLS_VENTAS.length} className={PANEL}><DetalleDeVenta venta={v} privado={privado} /></td></tr>
                            )}
                        </Fragment>
                    );
                })}
            </DataTable>
            <ExpedienteMovil abierto={abierto} onClose={() => setAbiertaId(null)} titulo={abierto ? `Venta #${abierto.numero}` : 'Venta'} subtitulo={abierto ? `${abierto.fecha} · ${abierto.vendedor || ''}` : undefined}>
                {(v) => <DetalleDeVenta venta={v} privado={privado} />}
            </ExpedienteMovil>
            {cuantas > 0 && (
                <TablePagination page={page} totalPages={Math.max(1, Math.ceil(cuantas / tam))} onPageChange={setPage}
                    pageSize={tam} onPageSizeChange={setTam} total={cuantas} unit={texto ? 'resultados' : 'ventas'} />
            )}
        </>
    );
}

const COLS_DETALLE = [
    { key: 'producto', label: 'Producto' },
    { key: 'cant', label: 'Cant.', align: 'right' },
    { key: 'unit', label: 'P. Unit.', align: 'right', hideBelow: 'sm' },
    { key: 'total', label: 'Total', align: 'right' },
];

function DetalleDeVenta({ venta, privado }) {
    const { data, error, cargando } = useLectura(() => leerVentaHistorica(venta.id), [venta.id]);
    if (cargando) return <SkeletonText lines={2} />;
    return (
        <DataTable columns={COLS_DETALLE} error={error} movil={{ identidad: 'producto', ancla: 'total', chips: ['cant'] }} empty={{ icon: Package, message: 'Sin productos' }}>
            {(data || []).map((l, i) => (
                <DataRow key={l.orden} index={i}>
                    <DataCell>
                        <span className="text-label font-semibold text-content-2">{l.descripcion}</span>
                        {l.servicio && <Badge size="sm" className="ml-2">Servicio</Badge>}
                    </DataCell>
                    <DataCell align="right" className="text-caption font-bold whitespace-nowrap text-content-3">{unidades(l.cantidad)}u</DataCell>
                    <DataCell align="right" hideBelow="sm" className="text-caption whitespace-nowrap text-content-3">{montoPrivado(formatMoney(l.precio), privado)}</DataCell>
                    <DataCell align="right" className="text-label font-black whitespace-nowrap text-content-2">{montoPrivado(formatMoney(l.total), privado)}</DataCell>
                </DataRow>
            ))}
        </DataTable>
    );
}

const COLS_VENDEDORES = [
    { key: 'rank', label: '#' },
    { key: 'vendedor', label: 'Vendedor' },
    { key: 'facturas', label: 'Facturas', align: 'right' },
    { key: 'total', label: 'Total', align: 'right' },
    { key: 'ticket', label: 'Ticket Prom.', align: 'right', hideBelow: 'md' },
];
const TROFEOS = ['text-warning-text', 'text-content-3', 'text-warning-text'];

function Vendedores({ historico, fini, ffin, texto, privado, setDescarga }) {
    const { data, error, cargando } = useLectura(() => leerVendedoresHistoricos(historico.id, fini, ffin), [historico.id, fini, ffin]);
    const [abiertoId, setAbiertoId] = useState(null);
    const todos = useMemo(() => (data || []).map((v, i) => ({ ...v, puesto: i + 1 })), [data]);
    const filas = useMemo(() => (texto ? filtrar(texto, todos, (v) => [v.nombre]).resultados : todos), [todos, texto]);
    const suma = todos.reduce((s, v) => s + v.total, 0);
    const { enTelefono, abierto } = useExpedienteMovil(filas, abiertoId);
    const descargar = useMemo(() => () => {
        const c = csvDeVendedoresHistoricos(filas);
        exportCsv(c.headers, c.rows, nombreDeArchivo('vendedores', fini, ffin), 'ventas');
    }, [filas, fini, ffin]);
    useDescarga(setDescarga, filas.length > 0, descargar);

    return (
        <>
            <DataTable columns={COLS_VENDEDORES} loading={cargando && !data} error={error} skeletonRows={6} minWidth="520px"
                movil={{ identidad: 'vendedor', ancla: 'total', chips: ['facturas'], usarAccionDeFila: true }}
                empty={{ icon: Users, message: 'Sin vendedores en este período' }}>
                {filas.map((v, i) => {
                    const abierta = abiertoId === v.id;
                    return (
                        <Fragment key={v.id}>
                            <DataRow index={i} onClick={privado ? undefined : () => setAbiertoId(abierta ? null : v.id)} className={abierta ? 'bg-chart-1/10' : ''}>
                                <DataCell>{TROFEOS[v.puesto - 1] ? <Trophy size={15} className={TROFEOS[v.puesto - 1]} /> : <span className="text-body-sm text-content-3 font-bold">{v.puesto}</span>}</DataCell>
                                <DataCell>
                                    <div className="flex items-center gap-2.5">
                                        <IconoEnCaja tamano="sm" forma="circulo"><Users size={14} className="text-content-3" /></IconoEnCaja>
                                        <p className="font-semibold text-body">{v.nombre}</p>
                                    </div>
                                </DataCell>
                                <DataCell align="right" className="font-semibold text-body-sm">{formatQty(v.ventas)}</DataCell>
                                <DataCell align="right">
                                    <p className="font-black text-body">{montoPrivado(formatMoney(v.total), privado)}</p>
                                    <div className="mt-1 h-1 rounded-full bg-surface-card-hover"><div className="h-1 rounded-full bg-chart-1" style={{ width: privado || !suma ? '0%' : `${(v.total / suma) * 100}%` }} /></div>
                                </DataCell>
                                <DataCell align="right" hideBelow="md" className="text-body-sm">{montoPrivado(formatMoney(v.total / v.ventas), privado)}</DataCell>
                            </DataRow>
                            {abierta && !privado && !enTelefono && (
                                <tr className="border-t border-chart-1/30"><td colSpan={COLS_VENDEDORES.length} className={PANEL}><DiasDelVendedor dias={v.dias} /></td></tr>
                            )}
                        </Fragment>
                    );
                })}
            </DataTable>
            <ExpedienteMovil abierto={privado ? null : abierto} onClose={() => setAbiertoId(null)} titulo={abierto?.nombre || 'Vendedor'} subtitulo="Ventas por día">
                {(v) => <DiasDelVendedor dias={v.dias} />}
            </ExpedienteMovil>
        </>
    );
}

const COLS_DIAS = [{ key: 'fecha', label: 'Fecha' }, { key: 'ventas', label: 'Facturas', align: 'right' }, { key: 'total', label: 'Total', align: 'right' }];

function DiasDelVendedor({ dias }) {
    return (
        <DataTable columns={COLS_DIAS} movil={{ identidad: 'fecha', ancla: 'total', chips: ['ventas'] }}>
            {dias.map((d, i) => (
                <DataRow key={d.fecha} index={i}>
                    <DataCell className="text-label text-content-2">{d.fecha}</DataCell>
                    <DataCell align="right" className="text-label text-content-3">{formatQty(d.ventas)}</DataCell>
                    <DataCell align="right" className="text-label font-black text-content-2">{formatMoney(d.total)}</DataCell>
                </DataRow>
            ))}
        </DataTable>
    );
}

const COLS_PRODUCTOS = [
    { key: 'nombre', label: 'Producto', sortable: true },
    { key: 'ventas', label: 'Facturas', align: 'right', sortable: true, hideBelow: 'md' },
    { key: 'unidades', label: 'Unidades', align: 'right', sortable: true },
    { key: 'total', label: 'Total', align: 'right', sortable: true },
];

function Productos({ historico, fini, ffin, texto, privado, setDescarga }) {
    const { data, error, cargando } = useLectura(() => leerProductosHistoricos(historico.id, fini, ffin), [historico.id, fini, ffin]);
    const [orden, setOrden] = useState({ col: 'total', asc: false });
    const [page, setPage] = useState(1);
    const [tam, setTam] = useState(50);
    const clave = `${fini}|${ffin}|${texto}|${orden.col}|${orden.asc}|${tam}`;
    const [vista, setVista] = useState(clave);
    if (vista !== clave) { setVista(clave); setPage(1); }
    const filas = useMemo(() => {
        const base = [...(texto ? filtrar(texto, data || [], (p) => [p.nombre, p.codigo, p.laboratorio], { orden: 'original' }).resultados : data || [])];
        const signo = orden.asc ? 1 : -1;
        return base.sort((x, y) => signo * (orden.col === 'nombre' ? x.nombre.localeCompare(y.nombre, 'es') : x[orden.col] - y[orden.col]));
    }, [data, texto, orden]);
    const descargar = useMemo(() => () => {
        const c = csvDeProductosHistoricos(filas);
        exportCsv(c.headers, c.rows, nombreDeArchivo('productos_vendidos', fini, ffin), 'ventas');
    }, [filas, fini, ffin]);
    useDescarga(setDescarga, filas.length > 0, descargar);

    return (
        <>
            <DataTable columns={COLS_PRODUCTOS} loading={cargando && !data} error={error} skeletonRows={10} minWidth="560px"
                sortKey={orden.col} sortDir={orden.asc ? 'asc' : 'desc'}
                onSort={(col) => setOrden((o) => ({ col, asc: o.col === col ? !o.asc : col === 'nombre' }))}
                movil={{ identidad: 'nombre', ancla: 'total', chips: ['unidades'] }}
                empty={{ icon: Package, message: texto ? 'Sin resultados' : 'Sin productos en este período' }}>
                {filas.slice((page - 1) * tam, page * tam).map((p, i) => (
                    <DataRow key={p.id} index={i}>
                        <DataCell>
                            <span className="block text-body-sm font-semibold text-content">{p.nombre}</span>
                            {p.servicio ? <Badge size="sm">Servicio</Badge> : (p.laboratorio || p.codigo) && <span className="block text-caption text-content-3">{[p.laboratorio, p.codigo].filter(Boolean).join(' · ')}</span>}
                        </DataCell>
                        <DataCell align="right" hideBelow="md" className="text-body-sm text-content-3">{formatQty(p.ventas)}</DataCell>
                        <DataCell align="right" className="text-body-sm font-semibold text-content-2">{unidades(p.unidades)}</DataCell>
                        <DataCell align="right" className="text-body font-black text-content">{montoPrivado(formatMoney(p.total), privado)}</DataCell>
                    </DataRow>
                ))}
            </DataTable>
            {filas.length > 0 && (
                <TablePagination page={page} totalPages={Math.max(1, Math.ceil(filas.length / tam))} onPageChange={setPage}
                    pageSize={tam} onPageSizeChange={setTam} total={filas.length} unit="productos" />
            )}
        </>
    );
}
