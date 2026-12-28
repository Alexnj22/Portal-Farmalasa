import { useMemo, useState } from 'react';
import { Download, Gauge } from 'lucide-react';
import { leerMinMaxHistorico } from '@nucleo/data/historico';
import { GRUPOS_POR_AGREGAR, costoDelMaximo, csvDeMinMaxHistorico, dondeSeVende, notaDeMinMax, porAgregar, sucursalDeReferencia } from '@nucleo/utils/historico';
import { exportCsv } from '@nucleo/utils/csvExport';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { useLectura } from '@nucleo/hooks/useLectura';
import FilterBar from '../../components/common/FilterBar';
import LecturaFallida from '../../components/common/LecturaFallida';
import TablePagination from '../../components/common/TablePagination';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import ModalMinMax from './ModalMinMax';

const COLS = [
    { key: 'nombre', label: 'Producto' },
    { key: 'min', label: 'Mín', align: 'right' },
    { key: 'max', label: 'Máx', align: 'right' },
    { key: 'referencia', label: 'Mín/Máx como en', align: 'right', hideBelow: 'md' },
    { key: 'costo', label: 'Costo del máximo', align: 'right', hideBelow: 'md' },
];
const numero = (n) => (n == null ? '—' : formatQty(n));

/** Los del catálogo que conviene tener, y los Mín/Máx que hay que poner o revisar. */
export default function TabPorAgregar({ texto, version, onCambio }) {
    const lectura = useLectura(leerMinMaxHistorico, [version]);
    const { data: filas, error, cargando } = lectura;
    const [grupo, setGrupo] = useState('agregar');
    const [tam, setTam] = useState(50);
    const [abierto, setAbierto] = useState(null);
    const clave = [grupo, texto, tam].join('|');
    const [pagina, setPagina] = useState({ clave, page: 1 });

    const lista = useMemo(() => porAgregar(filas, { grupo, texto }), [filas, grupo, texto]);
    const costo = useMemo(() => lista.reduce((a, f) => a + costoDelMaximo(f), 0), [lista]);
    const totalPages = Math.max(1, Math.ceil(lista.length / tam));
    const page = pagina.clave === clave ? Math.min(pagina.page, totalPages) : 1;
    const descargar = {
        key: 'exportar', icon: Download, label: 'Descargar', soloIcono: true, principal: false, disabled: !lista.length,
        onClick: () => { const c = csvDeMinMaxHistorico(lista, ['agregar', 'recomendados'].includes(grupo) ? 'agregar' : 'si'); exportCsv(c.headers, c.rows, `datos_anteriores_minmax_${grupo}.csv`, 'datos_anteriores'); },
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-end">
                <FilterBar onClear={() => setGrupo('agregar')} activeCount={grupo !== 'agregar' ? 1 : 0} acciones={[descargar]}>
                    <FilterBar.Section active={grupo !== 'agregar'} onClear={() => setGrupo('agregar')} label="grupo">
                        <FilterBar.Opciones value={grupo} onChange={(v) => setGrupo(v || 'agregar')} placeholder="Grupo" umbral={2} ancho="190px" options={GRUPOS_POR_AGREGAR} />
                    </FilterBar.Section>
                </FilterBar>
            </div>
            {error && <LecturaFallida lectura={lectura}>No se pudieron cargar los productos.</LecturaFallida>}
            {!error && <div className="text-label text-content-3 font-medium px-1">
                {cargando && !filas ? 'Cargando…' : `${formatQty(lista.length)} producto${lista.length !== 1 ? 's' : ''} · llenar el máximo cuesta ${formatMoney(costo)} sin IVA`}
            </div>}
            <DataTable columns={COLS} loading={cargando && !filas} error={error}
                movil={{ usarAccionDeFila: true, identidad: 'nombre', apilada: true, ancla: 'max' }}
                empty={{ icon: Gauge, message: 'Sin productos en este grupo' }}>
                {lista.slice((page - 1) * tam, page * tam).map((f, i) => {
                    const nota = notaDeMinMax(f) || (f.origen === 'referencia' ? `Se vende bien en ${dondeSeVende(f)}` : null);
                    return (
                        <DataRow key={f.id} index={i} onClick={() => setAbierto(f)}>
                            <DataCell>
                                <span className="block font-semibold text-content">{f.nombre}</span>
                                <span className="block text-caption text-content-3">
                                    {f.laboratorio}{f.laboratorio && nota ? ' · ' : ''}
                                    {nota && <span className={'font-semibold ' + (f.origen === 'referencia' && !f.revisar && f.max_corregido == null ? 'text-content-2' : 'text-warning-text')}>{nota}</span>}
                                </span>
                            </DataCell>
                            <DataCell align="right"><span className="tabular-nums font-bold text-content">{numero(f.min)}</span></DataCell>
                            <DataCell align="right"><span className="tabular-nums font-bold text-content">{numero(f.max)}</span></DataCell>
                            <DataCell align="right" hideBelow="md">
                                <span className="tabular-nums text-content-2">{f.max_referencia != null ? `${numero(f.min_referencia)} / ${numero(f.max_referencia)}` : '—'}</span>
                                {f.max_referencia != null && <span className="block text-caption text-content-3">{sucursalDeReferencia(f)}</span>}
                            </DataCell>
                            <DataCell align="right" hideBelow="md"><span className="tabular-nums text-content-2">{f.max == null ? '—' : formatMoney(costoDelMaximo(f))}</span></DataCell>
                        </DataRow>
                    );
                })}
            </DataTable>
            {lista.length > 0 && (
                <TablePagination page={page} totalPages={totalPages} onPageChange={(n) => setPagina({ clave, page: n })}
                    pageSize={tam} onPageSizeChange={setTam} total={lista.length} unit="productos" />
            )}
            {abierto && <ModalMinMax fila={abierto} onCerrar={() => setAbierto(null)} onListo={() => { setAbierto(null); onCambio(); }} />}
        </div>
    );
}
