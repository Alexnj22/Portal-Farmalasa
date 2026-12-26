import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, CalendarClock, Download, Lock, PackageCheck, Send, Unlock } from 'lucide-react';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import LiquidTooltip from '../../components/common/LiquidTooltip';
import Notice from '../../components/common/Notice';
import CarrilCards from '../../components/common/CarrilCards';
import StatCard from '../../components/common/StatCard';
import FilterBar from '../../components/common/FilterBar';
import PromptModal from '../../components/common/PromptModal';
import { EmptyState } from '../../components/common/StateViews';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { smartFilter } from '@nucleo/utils/searchUtils';
import { exportCsv } from '@nucleo/utils/csvExport';
import { fechaTexto } from '@nucleo/utils/fecha';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { bloquearLote, fetchVencimientos } from '@nucleo/data/vencimientos';
import { ACCIONES, conteoDeVencimientos, listaDeVencimientos, queHacer } from '@nucleo/utils/vencimientos';
import { ERP_NAMES, ERP_ORDER, MI_ERP_POR_BRANCH } from './salasDeStock';

// Vencimientos por lote (paso 7 del plan de lotes, 2026-12-08). Qué lote hay
// que mandar a Bodega, devolver al proveedor, pasar a vencidos o sacar del
// estante, según la política de devolución de cada proveedor. Bloquear un lote
// lo saca de la preventa y de la caja.

const fecha = (iso) => (iso ? fechaTexto(iso, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const und = (n) => `${Number(n || 0).toLocaleString('es-SV')} ${Number(n) === 1 ? 'unidad' : 'unidades'}`;

const COLUMNAS = [
    { key: 'producto',   label: 'Producto' },
    { key: 'sucursal',   label: 'Sucursal', hideBelow: 'sm' },
    { key: 'existencia', label: 'Unidades', align: 'right' },
    { key: 'que',        label: 'Qué hacer' },
    { key: 'accion',     label: '', align: 'right' },
];

const FILTROS = ['todos', 'bloqueado', 'vencido', 'enviar', 'fuera_de_plazo', 'reportar', 'por_vencer'];

export default function TabVencimientos({ searchTerm = '' }) {
    const { user, getScope, hasPermission } = useAuth();
    const miErp = MI_ERP_POR_BRANCH[user?.branchId ?? user?.branch_id] ?? null;
    const veTodas = getScope('inventario') === 'ALL' || miErp == null;
    const puedeBloquear = hasPermission('inventario_bloquear_lote', 'can_edit');

    const [sala, setSala] = useState(veTodas ? 'todas' : String(miErp));
    const [filas, setFilas] = useState([]);
    const [cargando, setCargando] = useState(true);
    const [error, setError] = useState(null);
    const [filtro, setFiltro] = useState('todos');
    const [aBloquear, setABloquear] = useState(null);
    const [guardando, setGuardando] = useState(false);
    const [aviso, setAviso] = useState(null);
    const pedido = useRef(0);

    const pedir = useCallback(() => {
        const id = ++pedido.current;
        return fetchVencimientos(sala === 'todas' ? null : Number(sala))
            .then((d) => { if (id === pedido.current) { setFilas(d); setError(null); } })
            .catch((e) => { if (id === pedido.current) setError(mensajeAmigable(e)); })
            .finally(() => { if (id === pedido.current) setCargando(false); });
    }, [sala]);
    useEffect(() => { pedir(); }, [pedir]);
    const recargar = () => { setCargando(true); pedir(); };

    const lista = useMemo(() => listaDeVencimientos(filas), [filas]);
    const conteo = useMemo(() => conteoDeVencimientos(lista), [lista]);
    const visibles = useMemo(() => {
        let rows = filtro === 'todos' ? lista : lista.filter((f) => f.accion === filtro);
        if (searchTerm) rows = smartFilter(searchTerm, rows, (f) => [f.nombre, f.lote, f.sucursal]).results;
        return rows;
    }, [lista, filtro, searchTerm]);

    const cambiarBloqueo = async (fila, bloquear, motivo) => {
        setGuardando(true);
        try {
            await bloquearLote(fila.lote_id, bloquear, motivo);
            useStaff.getState().appendAuditLog(bloquear ? 'LOTE_BLOQUEADO' : 'LOTE_DESBLOQUEADO', null, {
                lote_id: fila.lote_id, lote: fila.lote, producto: fila.nombre, motivo: motivo ?? null,
            });
            setAviso({ variant: 'success', texto: bloquear ? `El lote ${fila.lote} quedó bloqueado en todas las sucursales.` : `El lote ${fila.lote} ya se puede vender.` });
            setABloquear(null);
            recargar();
        } catch (e) {
            setAviso({ variant: 'danger', texto: mensajeAmigable(e) });
        } finally {
            setGuardando(false);
        }
    };

    const exportar = () => {
        exportCsv(
            ['PRODUCTO', 'LOTE', 'VENCE', 'SUCURSAL', 'UNIDADES', 'QUE HACER', 'ANTES DE', 'PROVEEDOR', 'MESES DEVOLUCION'],
            visibles.map((f) => [
                f.nombre, f.lote, f.vence ?? '', f.sucursal, f.existencia, ACCIONES[f.accion].rotulo, f.limite ?? '',
                f.politica?.proveedor ?? '', f.politica?.meses_devolucion ?? '',
            ]),
            'vencimientos.csv', 'inventario');
    };

    const tarjeta = (k, icon, titulo) => (
        <StatCard key={k} icon={icon} label={titulo}
            value={(conteo[k]?.filas ?? 0).toLocaleString('es-SV')}
            sub={und(conteo[k]?.unidades)}
            active={filtro === k} onClick={() => setFiltro(filtro === k ? 'todos' : k)} />
    );

    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col lg:flex-row lg:items-start gap-3 min-w-0">
                <CarrilCards fallo={error && !filas.length} className="flex-1" ariaLabel="Resumen de vencimientos">
                    {tarjeta('enviar', Send, 'Enviar ya')}
                    {tarjeta('fuera_de_plazo', CalendarClock, 'Fuera de plazo')}
                    {tarjeta('vencido', Ban, 'Vencidos')}
                    {tarjeta('bloqueado', Lock, 'Bloqueados')}
                </CarrilCards>
                <div className="flex min-w-0">
                    <FilterBar acciones={[{
                        key: 'descargar', icon: Download, label: 'Descargar', rotulo: 'Descarga', soloIcono: true,
                        disabled: cargando || visibles.length === 0, onClick: exportar,
                    }]}>
                        <FilterBar.Section label="mostrar">
                            <FilterBar.Opciones label="Qué lotes se ven" value={filtro} onChange={setFiltro}
                                options={FILTROS.map((k) => ({
                                    value: k,
                                    label: k === 'todos' ? 'Todos' : `${ACCIONES[k].rotulo} · ${conteo[k]?.filas ?? 0}`,
                                }))} />
                        </FilterBar.Section>
                        {veTodas && (
                            <FilterBar.Section label="sucursal">
                                <FilterBar.Sucursal value={sala} onChange={(v) => { setCargando(true); setSala(v || 'todas'); }}
                                    options={[{ value: 'todas', label: 'Todas' }, ...ERP_ORDER.map((id) => ({ value: String(id), label: ERP_NAMES[id] }))]} />
                            </FilterBar.Section>
                        )}
                    </FilterBar>
                </div>
            </div>

            {error && (
                <Notice variant="danger" action={<Button variant="ghost" onClick={recargar}>Reintentar</Button>}>
                    No se pudo cargar la lista: {error}
                </Notice>
            )}
            {aviso && <Notice variant={aviso.variant}>{aviso.texto}</Notice>}

            {cargando && filas.length === 0 && <DataTable columns={COLUMNAS} loading skeletonRows={6} minWidth="760px" />}

            {!cargando && !error && visibles.length === 0 && (
                <EmptyState icon={PackageCheck}
                    title={searchTerm || filtro !== 'todos' ? 'Nada con ese filtro' : 'Nada por vencer'}
                    subtitle={searchTerm || filtro !== 'todos' ? 'Prueba quitando la búsqueda o mostrando todos.' : 'Ningún lote está cerca de su plazo de devolución.'} />
            )}

            {visibles.length > 0 && (
                <DataTable columns={COLUMNAS} minWidth="760px" movil={puedeBloquear ? { acciones: true } : undefined}>
                    {visibles.map((f) => {
                        const a = ACCIONES[f.accion];
                        return (
                            <DataRow key={`${f.lote_id}-${f.erp_sucursal_id}`} index={`${f.lote_id}-${f.erp_sucursal_id}`}>
                                <DataCell>
                                    <span className="text-body font-semibold text-content block leading-snug break-words">{f.nombre}</span>
                                    <span className="text-caption text-content-3">
                                        Lote <span className="font-semibold text-content-2">{f.lote}</span> · vence {fecha(f.vence)}
                                        {f.politica?.proveedor ? ` · ${f.politica.proveedor}` : ''}
                                    </span>
                                </DataCell>
                                <DataCell hideBelow="sm"><span className="text-body-sm text-content-2">{f.sucursal}</span></DataCell>
                                <DataCell align="right">
                                    <span className="text-body font-bold text-content-2 tabular-nums">{Number(f.existencia).toLocaleString('es-SV')}</span>
                                    {f.calculada && (
                                        <LiquidTooltip content="Lo que queda de este lote se calcula con las compras y los traslados. El conteo lo confirma.">
                                            <span className="block text-micro text-content-3" tabIndex={0}>aprox.</span>
                                        </LiquidTooltip>
                                    )}
                                </DataCell>
                                <DataCell>
                                    <Badge variant={a.tono} size="sm">{a.rotulo}</Badge>
                                    <span className="block text-caption text-content-2 leading-snug mt-0.5">
                                        {queHacer(f, f)}{f.limite && f.accion === 'enviar' ? ` Antes del ${fecha(f.limite)}.` : ''}
                                    </span>
                                    {f.bloqueado && f.bloqueo_motivo && <span className="block text-micro text-content-3">Motivo: {f.bloqueo_motivo}</span>}
                                </DataCell>
                                <DataCell align="right">
                                    {puedeBloquear && (f.bloqueado
                                        ? <Button size="sm" variant="ghost" icon={Unlock} disabled={guardando} onClick={() => cambiarBloqueo(f, false)}>Desbloquear</Button>
                                        : <Button size="sm" variant="ghost" icon={Lock} disabled={guardando} onClick={() => setABloquear(f)}>Bloquear</Button>)}
                                </DataCell>
                            </DataRow>
                        );
                    })}
                </DataTable>
            )}

            <PromptModal
                isOpen={!!aBloquear}
                onClose={() => setABloquear(null)}
                onConfirm={(motivo) => cambiarBloqueo(aBloquear, true, motivo)}
                title={aBloquear ? `Bloquear el lote ${aBloquear.lote}` : 'Bloquear lote'}
                message="El lote no se podrá vender ni trasladar en ninguna sucursal hasta que lo desbloquees."
                placeholder="Por qué se bloquea (retiro, vencido, dañado…)"
                confirmText="Bloquear"
                isProcessing={guardando}
                required
            />
        </div>
    );
}
