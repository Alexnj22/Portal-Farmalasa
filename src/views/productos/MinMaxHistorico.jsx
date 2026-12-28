import { useMemo, useState } from 'react';
import { Download, Gauge } from 'lucide-react';
import { leerMinMaxHistorico, leerProductosDelHistorico } from '@nucleo/data/historico';
import {
    LISTAS_DE_MINMAX, buscarEnMinMax, costoDelMaximo, csvDeMinMaxHistorico, dondeSeVende, esRecomendado, listasDeMinMax, notaDeMinMax, sucursalDeReferencia,
} from '@nucleo/utils/historico';
import { exportCsv } from '@nucleo/utils/csvExport';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { useLectura } from '@nucleo/hooks/useLectura';
import { useAuth } from '@nucleo/context/AuthContext';
import Badge from '../../components/common/Badge';
import FilterBar from '../../components/common/FilterBar';
import LecturaFallida from '../../components/common/LecturaFallida';
import Notice from '../../components/common/Notice';
import SeccionDeHistorico from '../../components/common/SeccionDeHistorico';
import TablePagination from '../../components/common/TablePagination';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';

const num = 'tabular-nums text-content-2';
const cifra = (n) => <span className="tabular-nums font-bold text-content">{n == null ? '—' : formatQty(n)}</span>;

/** Cada columna una vez: su título y su celda. */
const COL = {
    unidades: { label: 'Al mes', align: 'right', hideBelow: 'md', celda: (f) => <span className={num}>{formatQty(f.unidades_mes, { decimalesMax: 1 })}</span> },
    venta: { label: 'Venta al mes', align: 'right', hideBelow: 'md', celda: (f) => <span className={num}>{formatMoney(f.venta_mes)}</span> },
    min: { label: 'Mín', align: 'right', celda: (f) => cifra(f.min) },
    max: { label: 'Máx', align: 'right', celda: (f) => cifra(f.max) },
    referencia: { label: 'Mín/Máx como en', align: 'right', hideBelow: 'xl', celda: (f) => (f.max_referencia == null ? <span className={num}>—</span> : (
        <>
            <span className={num}>{formatQty(f.min_referencia)} / {formatQty(f.max_referencia)}</span>
            <span className="block text-caption text-content-3">{sucursalDeReferencia(f)}</span>
        </>
    )) },
    comoEn: { label: 'Mín/Máx como en', hideBelow: 'md', celda: (f) => <span className="text-content-2">{sucursalDeReferencia(f)}</span> },
    sucursales: { label: 'Se vende bien en', align: 'right', hideBelow: 'md', celda: (f) => <span className={num}>{dondeSeVende(f)}</span> },
    costo: { label: 'Costo', align: 'right', hideBelow: 'lg', celda: (f) => <span className={num}>{Number(f.costo) ? formatMoney(f.costo) : '—'}</span> },
    compra: { label: 'Última compra', hideBelow: 'lg', celda: (f) => (
        <>
            <span className={'block ' + num}>{fechaNumerica(f.ultima_compra, { vacio: '—' })}</span>
            {f.proveedor && <span className="block max-w-[190px] truncate text-caption text-content-3" title={f.proveedor}>{f.proveedor}</span>}
        </>
    ) },
    costoMax: { label: 'Costo del máximo', align: 'right', hideBelow: 'xl', celda: (f) => <span className={num}>{f.max == null || !Number(f.costo) ? '—' : formatMoney(costoDelMaximo(f))}</span> },
};
const COLUMNAS = {
    si: ['unidades', 'venta', 'min', 'max', 'referencia', 'costoMax'],
    no: ['unidades', 'venta', 'min', 'max', 'costo', 'compra', 'costoMax'],
    agregar: ['min', 'max', 'comoEn', 'sucursales', 'costoMax'],
};

/** El Mín/Máx calculado con el histórico, en tres listas. Sólo se mira: no cambia el de ninguna sucursal. */
export default function MinMaxHistorico({ historico, searchTerm, elegido, setElegido, opciones }) {
    const puedeDescargar = useAuth().hasPermission('minmax_descargar');
    const [cual, setCual] = useState('si');
    const [tam, setTam] = useState(50);
    const clave = [cual, searchTerm, tam].join('|');
    const [pagina, setPagina] = useState({ clave, page: 1 });
    const page = pagina.clave === clave ? pagina.page : 1;

    const lectura = useLectura(async () => {
        const [minmax, productos] = await Promise.all([leerMinMaxHistorico(), leerProductosDelHistorico()]);
        return { data: listasDeMinMax(minmax.data, productos.data), error: minmax.error || productos.error };
    }, [historico.id]);
    const { data, error, cargando } = lectura;
    const lista = useMemo(() => buscarEnMinMax(data?.[cual] || [], searchTerm), [data, cual, searchTerm]);
    const suma = (de) => lista.reduce((a, f) => a + (Number(de(f)) || 0), 0);
    // No entran en el costo: se dice, para que el total no parezca completo.
    const sinCosto = lista.filter((f) => Number(f.max) > 0 && !Number(f.costo)).length;
    const columnas = COLUMNAS[cual].map((key) => ({ key, ...COL[key] }));

    const descargar = {
        key: 'exportar', icon: Download, label: 'Descargar', soloIcono: true, principal: false, disabled: !lista.length,
        onClick: () => { const c = csvDeMinMaxHistorico(lista, cual); exportCsv(c.headers, c.rows, `minmax_historico_${cual}.csv`, 'minmax'); },
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-end">
                <FilterBar onClear={() => setElegido('')} activeCount={1} acciones={puedeDescargar ? [descargar] : []}>
                    <SeccionDeHistorico placeholder="Sucursales" valor={elegido} onChange={setElegido} opciones={opciones} />
                    <FilterBar.Section label="lista">
                        <FilterBar.Opciones value={cual} onChange={(v) => setCual(v || 'si')} options={LISTAS_DE_MINMAX} />
                    </FilterBar.Section>
                </FilterBar>
            </div>
            <Notice variant="info">Histórico de sólo consulta. No cambia el Mín/Máx de ninguna sucursal.</Notice>
            {error && <LecturaFallida lectura={lectura}>No se pudieron cargar los productos.</LecturaFallida>}
            {!error && <div className="text-label text-content-3 font-medium px-1">
                {cargando ? 'Cargando…' : [
                    `${formatQty(lista.length)} producto${lista.length !== 1 ? 's' : ''}`,
                    cual === 'agregar' ? `${formatQty(lista.filter(esRecomendado).length)} recomendados` : `venden ${formatMoney(suma((f) => f.venta_mes))} al mes`,
                    `llenar el máximo cuesta ${formatMoney(suma(costoDelMaximo))} sin IVA`,
                    sinCosto && `${formatQty(sinCosto)} sin costo conocido`,
                ].filter(Boolean).join(' · ')}
            </div>}
            <DataTable key={cual} columns={[{ key: 'nombre', label: 'Producto' }, ...columnas]} loading={cargando} error={error}
                movil={{ identidad: 'nombre', apilada: true, ancla: 'max' }} empty={{ icon: Gauge, message: 'Sin productos' }}>
                {lista.slice((page - 1) * tam, page * tam).map((f, i) => (
                    <DataRow key={f.id} index={i}>
                        <DataCell><Producto f={f} /></DataCell>
                        {columnas.map((c) => <DataCell key={c.key} align={c.align} hideBelow={c.hideBelow}>{c.celda(f)}</DataCell>)}
                    </DataRow>
                ))}
            </DataTable>
            {lista.length > 0 && (
                <TablePagination page={page} totalPages={Math.max(1, Math.ceil(lista.length / tam))} onPageChange={(n) => setPagina({ clave, page: n })}
                    pageSize={tam} onPageSizeChange={setTam} total={lista.length} unit="productos" />
            )}
        </div>
    );
}

function Producto({ f }) {
    const nota = notaDeMinMax(f);
    const recomendado = f.origen === 'referencia' && esRecomendado(f);
    const detalle = [f.laboratorio, f.codigo, f.por && `En el histórico: ${f.por}`].filter(Boolean).join(' · ');
    return (
        <>
            <span className="block font-semibold text-content">{f.nombre}</span>
            {(detalle || recomendado) && (
                <span className="flex flex-wrap items-center gap-x-2 text-caption text-content-3">
                    {detalle}{recomendado && <Badge variant="success" size="sm" uppercase={false}>Recomendado</Badge>}
                </span>
            )}
            {nota && <span className="block text-caption font-semibold text-warning-text">{nota}</span>}
            {f.estado === 'por_confirmar' && !f.product_id && <Badge variant="warning" size="sm" uppercase={false}>Por confirmar</Badge>}
        </>
    );
}
