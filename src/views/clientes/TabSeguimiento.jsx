import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Repeat, UserMinus, AlertTriangle, Phone, Download, Store, CalendarClock, DollarSign, Check } from 'lucide-react';
import FilterBar from '../../components/common/FilterBar';
import CarrilCards from '../../components/common/CarrilCards';
import StatCard from '../../components/common/StatCard';
import Badge from '../../components/common/Badge';
import Notice from '../../components/common/Notice';
import LiquidSelect from '../../components/common/LiquidSelect';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { exportCsv } from '@nucleo/utils/csvExport';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import {
    fetchSeguimientoDeClientes, cuandoLeToca, cadaCuanto, FILTROS_RECOMPRA, pasaFiltroRecompra, csvDeSeguimiento, LISTAS,
} from '@nucleo/data/clientesSeguimiento';

/**
 * Las dos listas para llamar a los clientes de una sucursal (2026-12-09):
 * «Le toca recomprar» y «Dejaron de venir». Lo decide la base
 * (`clientes_seguimiento`): con alcance de una sucursal sólo sale la propia, y
 * los montos sólo con `clientes_ver_montos`. El toque abre los datos del
 * cliente; el teléfono se toca para llamar.
 */

const COLS_RECOMPRA = [
    { key: 'cliente', label: 'Cliente', align: 'left', className: 'w-[220px]' },
    { key: 'productos', label: 'Qué compra', align: 'left', hideBelow: 'md' },
    { key: 'cuando', label: 'Le toca', align: 'left' },
    { key: 'monto', label: 'Al mes', align: 'right', hideBelow: 'lg' },
];
const COLS_PERDIDO = [
    { key: 'cliente', label: 'Cliente', align: 'left', className: 'w-[220px]' },
    { key: 'productos', label: 'Qué compraba', align: 'left', hideBelow: 'md' },
    { key: 'ultima', label: 'Última compra', align: 'left' },
    { key: 'otra', label: 'Ahora compra en', align: 'left', hideBelow: 'lg' },
    { key: 'monto', label: 'Compraba al mes', align: 'right', hideBelow: 'lg' },
];

function Telefono({ numero }) {
    if (!numero) return <span className="text-caption text-content-3">Sin teléfono</span>;
    return (
        <a href={`tel:${String(numero).replace(/[^\d+]/g, '')}`} onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 text-caption font-bold text-brand tabular-nums min-h-[var(--tap-min)] md:min-h-0 active:scale-[0.97]">
            <Phone size={12} aria-hidden="true" />{numero}
        </a>
    );
}

export default function TabSeguimiento({ lista, openModal }) {
    const { hasPermission } = useAuth();
    const canEdit = hasPermission('clientes', 'can_edit');
    const esRecompra = lista === 'recompras';

    const [sala, setSala] = useState(null);
    const [filtro, setFiltro] = useState('toca');
    const [datos, setDatos] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const clave = `${lista}|${sala}`;
    const [claveVista, setClaveVista] = useState(clave);
    if (clave !== claveVista) { setClaveVista(clave); setLoading(true); setError(''); }

    const recibir = useCallback(({ data, error: e }) => {
        if (e) setError(mensajeAmigable(e)); else setDatos(data);
        setLoading(false);
    }, []);
    const cargar = useCallback(async () => {
        setLoading(true); setError('');
        recibir(await fetchSeguimientoDeClientes(lista, sala));
    }, [lista, sala, recibir]);

    useEffect(() => {
        let vivo = true;
        fetchSeguimientoDeClientes(lista, sala).then((r) => { if (vivo) recibir(r); });
        return () => { vivo = false; };
    }, [lista, sala, recibir]);

    const filas = useMemo(() => datos?.filas ?? [], [datos]);
    const hoy = datos?.hoy;
    const montos = Boolean(datos?.montos);
    const visibles = useMemo(
        () => (esRecompra ? filas.filter((f) => pasaFiltroRecompra(f, filtro, hoy)) : filas),
        [filas, filtro, hoy, esRecompra]);
    const cuenta = useMemo(() => {
        const c = { toca: 0, semana: 0, atrasado: 0, todos: filas.length };
        if (esRecompra) filas.forEach((f) => { const k = cuandoLeToca(f, hoy).clave; if (k in c) c[k] += 1; });
        return c;
    }, [filas, hoy, esRecompra]);
    const ventaMes = useMemo(() => filas.reduce((s, f) => s + (Number(f.monto_mes) || 0), 0), [filas]);
    const enOtra = useMemo(() => filas.filter((f) => f.ahora_en?.length).length, [filas]);
    const nombreSala = (datos?.salas ?? []).find((s) => s.id === datos?.sala)?.name ?? '';

    const abrirFicha = useCallback((fila) => {
        openModal?.('editCliente', { id: fila.customer_id, nombre: fila.nombre, canEdit, onSaved: cargar });
        useStaff.getState().appendAuditLog('CLIENTES_VER_FICHA', String(fila.customer_id),
            { nombre: fila.nombre, desde: lista });
    }, [openModal, canEdit, cargar, lista]);

    const descargar = useCallback(() => {
        const { headers, rows } = csvDeSeguimiento(lista, visibles, montos);
        const archivo = `${esRecompra ? 'le-toca-recomprar' : 'dejaron-de-venir'}-${nombreSala.toLowerCase().replace(/\s+/g, '-')}.csv`;
        exportCsv(headers, rows, archivo, 'clientes');
        useStaff.getState().appendAuditLog('CLIENTES_DESCARGAR_SEGUIMIENTO', String(datos?.sala ?? ''),
            { lista, sucursal: nombreSala, filas: rows.length });
    }, [lista, visibles, montos, esRecompra, nombreSala, datos]);

    const pildora = (
        <FilterBar onClear={() => setFiltro('toca')} activeCount={esRecompra && filtro !== 'toca' ? 1 : 0}
            acciones={filas.length ? [{ key: 'csv', icon: Download, label: 'Descargar', onClick: descargar }] : undefined}>
            {(datos?.salas?.length ?? 0) > 1 && (
                <FilterBar.Section active={false} label="sucursal">
                    <div style={{ width: '170px' }}>
                        <LiquidSelect value={datos?.sala ?? ''} onChange={(v) => v && setSala(Number(v))}
                            options={datos.salas.map((s) => ({ value: s.id, label: s.name }))}
                            placeholder="Sucursal" icon={Store} compact bare />
                    </div>
                </FilterBar.Section>
            )}
            {esRecompra && FILTROS_RECOMPRA.map((f) => (
                <FilterBar.Chip key={f.value} active={filtro === f.value} tone="brand"
                    onToggle={() => setFiltro(f.value)}>
                    {f.label} ({cuenta[f.value] ?? 0})
                </FilterBar.Chip>
            ))}
        </FilterBar>
    );

    return (
        <div className="p-5 md:p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                <CarrilCards fallo={error && !datos} className="flex-1" ariaLabel={`Resumen de ${LISTAS[lista].titulo.toLowerCase()}`}>
                    <StatCard icon={esRecompra ? Repeat : UserMinus} label={esRecompra ? 'Clientes que recompran' : 'Dejaron de venir'}
                        value={filas.length.toLocaleString('es-SV')} sub={nombreSala} loading={loading} />
                    {esRecompra ? (
                        <StatCard icon={CalendarClock} label="Le toca ya" value={cuenta.toca.toLocaleString('es-SV')}
                            iconBg="bg-warning/10" iconCls="text-warning"
                            sub={`${cuenta.semana.toLocaleString('es-SV')} esta semana`} loading={loading} />
                    ) : (
                        <StatCard icon={Store} label="Compran en otra sucursal" value={enOtra.toLocaleString('es-SV')}
                            sub="Siguen siendo clientes" loading={loading} />
                    )}
                    {montos && (
                        <StatCard icon={DollarSign} label={esRecompra ? 'Compran al mes' : 'Compraban al mes'}
                            value={formatMoney(ventaMes)} loading={loading} />
                    )}
                </CarrilCards>
                <div className="flex justify-end min-w-0">{pildora}</div>
            </div>

            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}

            <Notice variant="info">
                {esRecompra
                    ? 'Clientes que compran el mismo producto cada mes. Llámalos antes de que se les acabe y apártales lo que llevan.'
                    : 'Clientes que venían seguido y no compran aquí desde hace 3 meses. Llámalos para saber por qué y ofréceles volver.'}
                {' '}Toca el teléfono para llamar. Si el cliente no acepta mensajes, pídele permiso antes de escribirle.
            </Notice>

            <DataTable error={error} columns={(esRecompra ? COLS_RECOMPRA : COLS_PERDIDO).filter((c) => montos || c.key !== 'monto')}
                loading={loading} minWidth="320px"
                /* El toque abre los datos del cliente: sin `usarAccionDeFila`
                   ganaría la hoja genérica. `apilada`: la primera celda es un
                   bloque (nombre + teléfono), no sólo un nombre. */
                movil={{ usarAccionDeFila: true, apilada: true }}
                empty={{ icon: Check, message: esRecompra ? 'No hay clientes en este grupo' : 'Nadie dejó de venir',
                    subtext: esRecompra ? 'Prueba con otro filtro.' : 'Todos los clientes frecuentes siguen comprando aquí.' }}>
                {visibles.map((f, i) => {
                    const c = esRecompra ? cuandoLeToca(f, hoy) : null;
                    return (
                        <DataRow key={f.customer_id} index={i} onClick={() => abrirFicha(f)}>
                            <DataCell>
                                <div className="min-w-0">
                                    <div className="truncate text-content-1 font-bold">{f.nombre}</div>
                                    <div className="flex flex-wrap items-center gap-x-2">
                                        <Telefono numero={f.telefono} />
                                        {f.acepta_mensajes && <span className="text-caption text-success">Acepta mensajes</span>}
                                    </div>
                                </div>
                            </DataCell>
                            <DataCell>
                                <ul className="space-y-0.5 min-w-0">
                                    {(f.productos ?? []).slice(0, 3).map((p, k) => (
                                        <li key={k} className="text-caption text-content-2 truncate">
                                            {p.nombre}
                                            <span className="text-content-3">
                                                {esRecompra ? ` · ${cadaCuanto(p.intervalo_dias)}` : ` · ${p.veces} ${p.veces === 1 ? 'vez' : 'veces'}`}
                                            </span>
                                        </li>
                                    ))}
                                    {(f.productos?.length ?? 0) > 3 && (
                                        <li className="text-caption text-content-3">y {f.productos.length - 3} más</li>
                                    )}
                                </ul>
                            </DataCell>
                            {esRecompra ? (
                                <DataCell>
                                    <Badge size="sm" uppercase={false} variant={c.variant}>{c.texto}</Badge>
                                    <div className="text-caption text-content-3">Última: {fechaNumerica(f.ultima)}</div>
                                </DataCell>
                            ) : (
                                <>
                                    <DataCell>
                                        <span className="text-caption text-content-2 tabular-nums">{fechaNumerica(f.ultima)}</span>
                                        <div className="text-caption text-content-3">{f.compras} compras</div>
                                    </DataCell>
                                    <DataCell>
                                        {f.ahora_en?.length
                                            ? <Badge size="sm" uppercase={false} variant="info">{f.ahora_en.join(', ')}</Badge>
                                            : <span className="text-caption text-content-3">En ninguna nuestra</span>}
                                    </DataCell>
                                </>
                            )}
                            {montos && (
                                <DataCell align="right">
                                    <span className="tabular-nums text-content-1">{formatMoney(f.monto_mes)}</span>
                                </DataCell>
                            )}
                        </DataRow>
                    );
                })}
            </DataTable>
        </div>
    );
}
