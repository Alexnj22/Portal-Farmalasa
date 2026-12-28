import { useMemo, useState } from 'react';
import { Download, Package } from 'lucide-react';
import { leerProductosDelHistorico } from '@nucleo/data/historico';
import { ESTADOS_DE_LIGA, GRUPOS_POR_CONFIRMAR, csvDeProductosPorLigar, productosPorLigar, textoDeUnidad } from '@nucleo/utils/historico';
import { exportCsv } from '@nucleo/utils/csvExport';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { useLectura } from '@nucleo/hooks/useLectura';
import Badge from '../../components/common/Badge';
import FilterBar from '../../components/common/FilterBar';
import LecturaFallida from '../../components/common/LecturaFallida';
import TablePagination from '../../components/common/TablePagination';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import ModalLiga from './ModalLiga';

const COLS = [
    { key: 'nombre', label: 'Producto' },
    { key: 'producto', label: 'Producto del catálogo' },
    { key: 'estado', label: 'Estado', align: 'center' },
    { key: 'unidades', label: 'Al mes', align: 'right', hideBelow: 'md' },
    { key: 'venta', label: 'Venta al mes', align: 'right' },
    { key: 'costo', label: 'Costo', align: 'right', hideBelow: 'lg' },
    { key: 'compra', label: 'Última compra', hideBelow: 'xl' },
];

// Lo que no está en el catálogo no lleva las dos columnas de la liga: cabe la compra.
const COLS_SIN_PRODUCTO = COLS.filter((c) => !['producto', 'estado'].includes(c.key)).map((c) => (c.key === 'compra' ? { ...c, hideBelow: 'lg' } : c));
const SIN_PRODUCTO = ['sin_producto'];

/** `pestana`: lo que falta confirmar, o lo que no está en el catálogo. */
export default function TabProductos({ pestana, texto, version, onCambio }) {
    const confirmar = pestana === 'confirmar';
    const lectura = useLectura(leerProductosDelHistorico, [version]);
    const { data: filas, error, cargando } = lectura;
    const [grupo, setGrupo] = useState('por_confirmar');
    const [cuales, setCuales] = useState('con');
    const [tam, setTam] = useState(50);
    const [abierto, setAbierto] = useState(null);
    const clave = [grupo, cuales, texto, tam].join('|');
    const [pagina, setPagina] = useState({ clave, page: 1 });

    const estados = confirmar ? GRUPOS_POR_CONFIRMAR.find((g) => g.value === grupo).estados : SIN_PRODUCTO;
    const lista = useMemo(() => productosPorLigar(filas, { estados, con: cuales, texto }), [filas, estados, cuales, texto]);
    const totalPages = Math.max(1, Math.ceil(lista.length / tam));
    // Al confirmar el último de una página, ésa ya no existe.
    const page = pagina.clave === clave ? Math.min(pagina.page, totalPages) : 1;
    const descargar = {
        key: 'exportar', icon: Download, label: 'Descargar', soloIcono: true, principal: false, disabled: !lista.length,
        onClick: () => { const c = csvDeProductosPorLigar(lista); exportCsv(c.headers, c.rows, `datos_anteriores_${confirmar ? grupo : 'sin_producto'}.csv`, 'datos_anteriores'); },
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-end">
                <FilterBar onClear={() => { setGrupo('por_confirmar'); setCuales('con'); }} acciones={[descargar]}
                    activeCount={[confirmar && grupo !== 'por_confirmar', cuales !== 'con'].filter(Boolean).length}>
                    {confirmar && (
                        <FilterBar.Section active={grupo !== 'por_confirmar'} onClear={() => setGrupo('por_confirmar')} label="estado">
                            <FilterBar.Opciones value={grupo} onChange={(v) => setGrupo(v || 'por_confirmar')} options={GRUPOS_POR_CONFIRMAR} />
                        </FilterBar.Section>
                    )}
                    <FilterBar.Section active={cuales !== 'con'} onClear={() => setCuales('con')} label="venta">
                        <FilterBar.Opciones value={cuales} onChange={(v) => setCuales(v || 'con')}
                            options={[{ value: 'con', label: 'Con venta' }, { value: 'todos', label: 'Todos' }]} />
                    </FilterBar.Section>
                </FilterBar>
            </div>
            {error && <LecturaFallida lectura={lectura}>No se pudieron cargar los productos.</LecturaFallida>}
            {!error && <div className="text-label text-content-3 font-medium px-1">
                {cargando && !filas ? 'Cargando…' : `${formatQty(lista.length)} producto${lista.length !== 1 ? 's' : ''}`}
            </div>}

            <DataTable columns={confirmar ? COLS : COLS_SIN_PRODUCTO} loading={cargando && !filas} error={error} minWidth="760px"
                movil={{ usarAccionDeFila: true, ancla: 'venta', apilada: true }}
                empty={{ icon: Package, message: 'Sin productos con ese filtro' }}>
                {lista.slice((page - 1) * tam, page * tam).map((f, i) => {
                    const e = ESTADOS_DE_LIGA[f.estado];
                    const ligado = f.product_id && f.estado !== 'sin_producto';
                    return (
                        <DataRow key={f.id} index={i} onClick={() => setAbierto(f)}>
                            <DataCell>
                                <span className="block font-semibold text-content">{f.nombre}</span>
                                <span className="block text-caption text-content-3 tabular-nums">{f.codigo || (f.vigente ? 'Sin código' : 'Nombre que ya no se usaba')}</span>
                            </DataCell>
                            {confirmar && (
                                <DataCell>
                                    {ligado ? (
                                        <>
                                            <span className="block text-content-2">{f.producto}</span>
                                            <span className="block text-caption text-content-3">{textoDeUnidad(f.factor)}</span>
                                        </>
                                    ) : <span className="text-content-3">—</span>}
                                </DataCell>
                            )}
                            {confirmar && <DataCell align="center"><Badge variant={e.tono} size="sm" uppercase={false}>{e.label}</Badge></DataCell>}
                            <DataCell align="right" hideBelow="md"><span className="tabular-nums text-content-2">{formatQty(f.unidades_mes, { decimalesMax: 1 })}</span></DataCell>
                            <DataCell align="right"><span className="tabular-nums font-bold text-content">{formatMoney(f.venta_mes)}</span></DataCell>
                            <DataCell align="right" hideBelow="lg"><span className="tabular-nums text-content-2">{Number(f.costo) ? formatMoney(f.costo) : '—'}</span></DataCell>
                            <DataCell hideBelow={confirmar ? 'xl' : 'lg'}>
                                <span className="block text-content-2 tabular-nums">{fechaNumerica(f.ultima_compra, { vacio: '—' })}</span>
                                {f.proveedor && <span className="block max-w-[190px] truncate text-caption text-content-3" title={f.proveedor}>{f.proveedor}</span>}
                            </DataCell>
                        </DataRow>
                    );
                })}
            </DataTable>
            {lista.length > 0 && (
                <TablePagination page={page} totalPages={totalPages} onPageChange={(n) => setPagina({ clave, page: n })}
                    pageSize={tam} onPageSizeChange={setTam} total={lista.length} unit="productos" />
            )}
            {abierto && <ModalLiga producto={abierto} onCerrar={() => setAbierto(null)} onListo={() => { setAbierto(null); onCambio(); }} />}
        </div>
    );
}
