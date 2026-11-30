import React, { useEffect, useMemo, useState } from 'react';
import { ClipboardList, Scale, CheckCircle2, Clock } from 'lucide-react';
import LiquidModal from '../common/LiquidModal';
import Badge from '../common/Badge';
import Notice from '../common/Notice';
import SegmentedControl from '../common/SegmentedControl';
import { SkeletonText } from '../common/StateViews';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { formatQty } from '@nucleo/utils/formatNumber';
import { fetchInformeDeGrupo, VEREDICTOS, explicarVeredicto } from '@nucleo/data/consultasExistencia';

/**
 * El informe de un pedido de varios productos (2026-11-30).
 *
 * Por producto: la diferencia del conteo de origen (p. ej. el de Bodega), lo
 * que contó cada sucursal, qué parece haber pasado (cruce, no salió de Bodega,
 * diferencia de Bodega) y los ajustes de inventario desde que empezó el conteo.
 * Lo decide la base (`consulta_existencia_grupo_informe`); aquí sólo se pinta.
 * Mientras una sucursal no termina, su diferencia no se muestra.
 */

const FILTROS = [
    { value: 'todos', label: 'Todos' },
    { value: 'explicado', label: 'Cruce o no salió' },
    { value: 'bodega', label: 'De Bodega' },
    { value: 'revisar', label: 'Revisar' },
    { value: 'pendiente', label: 'Falta contar' },
];

const pasaFiltro = (p, f) => f === 'todos'
    || (f === 'explicado' && (p.veredicto === 'cruce' || p.veredicto === 'no_salio'))
    || p.veredicto === f;

function textoDeSala(s) {
    if (s.estado === 'PENDIENTE') return 'Por contar';
    if (s.estado === 'RECONTAR') return 'Recontando';
    if (!s.diferencia) return 'Cuadra';
    return `${s.diferencia < 0 ? 'Faltan' : 'Sobran'} ${s.texto ?? formatQty(Math.abs(s.diferencia))}`;
}

function tonoDeSala(s) {
    if (s.estado === 'PENDIENTE' || s.estado === 'RECONTAR') return 'neutral';
    if (!s.diferencia) return 'success';
    return s.diferencia < 0 ? 'danger' : 'warning';
}

function Producto({ p }) {
    const v = VEREDICTOS[p.veredicto] ?? VEREDICTOS.revisar;
    return (
        <li data-surface="card" className="px-3.5 py-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <p className="text-body-sm font-black text-content">{p.nombre}</p>
                    {p.bodega_texto && (
                        <p className="text-label font-bold text-content-2">
                            En Bodega {p.bodega < 0 ? 'faltan' : 'sobran'} {p.bodega_texto}
                        </p>
                    )}
                </div>
                <Badge size="sm" uppercase={false} variant={v.variant}>{v.texto}</Badge>
            </div>
            <p className="text-label text-content-2">{explicarVeredicto(p)}</p>
            <ul className="flex flex-wrap gap-1.5" aria-label="Lo que contó cada sucursal">
                {(p.salas ?? []).map((s) => (
                    <li key={s.sala}>
                        <Badge size="sm" uppercase={false} variant={tonoDeSala(s)}>{s.sala}: {textoDeSala(s)}</Badge>
                    </li>
                ))}
            </ul>
            {p.ajustes?.length > 0 && (
                <div className="border-t border-divider pt-2 space-y-1">
                    <p className="text-micro font-black text-content-3 uppercase tracking-widest">Ajustes de inventario</p>
                    <ul className="space-y-0.5">
                        {p.ajustes.map((a, i) => (
                            <li key={i} className="flex flex-wrap items-center gap-1.5 text-label text-content-2">
                                <Scale size={13} className="text-content-3" aria-hidden="true" />
                                <span className="font-bold">{a.tipo}</span>
                                <span>· {a.sucursal ?? 'Sucursal'} · {fechaNumerica(a.fecha)}</span>
                                {a.cantidad != null && <span>· {formatQty(a.cantidad)} {String(a.presentacion ?? '').toLowerCase()}</span>}
                                <Badge size="sm" uppercase={false} variant={a.aplicado ? 'success' : 'neutral'}>
                                    {a.aplicado ? 'Aplicado' : a.estado === 'REJECTED' ? 'Rechazado' : 'Sin aplicar'}
                                </Badge>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </li>
    );
}

export default function InformeGrupoExistencia({ grupo, onCerrar }) {
    const [informe, setInforme] = useState(null);
    const [error, setError] = useState(null);
    const [filtro, setFiltro] = useState('todos');

    useEffect(() => {
        let vivo = true;
        fetchInformeDeGrupo(grupo.id).then(({ data, error: e }) => {
            if (!vivo) return;
            if (e) setError(mensajeAmigable(e)); else setInforme(data);
        });
        return () => { vivo = false; };
    }, [grupo.id]);

    const productos = useMemo(() => informe?.productos ?? [], [informe]);
    const cuenta = useMemo(() => Object.fromEntries(FILTROS.map((f) => [f.value, productos.filter((p) => pasaFiltro(p, f.value)).length])), [productos]);
    const visibles = useMemo(() => productos.filter((p) => pasaFiltro(p, filtro)), [productos, filtro]);
    const terminado = Boolean(informe?.grupo?.cerrado_at);

    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-4xl" ariaLabel="Informe del pedido de conteo">
            <LiquidModal.Header icono={ClipboardList} titulo={`Conteo de ${formatQty(grupo.productos)} productos`}
                subtitulo={`Pedido el ${fechaNumerica(grupo.created_at)} · ${formatQty(grupo.contados)} de ${formatQty(grupo.conteos)} conteos hechos`}
                onClose={onCerrar} />
            <LiquidModal.Body>
                <div className="space-y-3">
                    {error && <Notice variant="danger">{error}</Notice>}
                    {!error && !informe && <SkeletonText lines={6} />}
                    {informe && (
                        <>
                            <Notice variant={terminado ? 'success' : 'info'} icon={terminado ? CheckCircle2 : Clock}>
                                {terminado
                                    ? 'Todas las sucursales terminaron de contar.'
                                    : 'Las sucursales todavía están contando. Lo que falta sale como «Por contar».'}
                            </Notice>
                            <SegmentedControl label="Qué productos ver" tone="brand" value={filtro} onChange={setFiltro}
                                options={FILTROS.map((f) => ({ value: f.value, label: `${f.label} · ${formatQty(cuenta[f.value] ?? 0)}` }))} />
                            {visibles.length === 0 ? (
                                <p className="py-8 text-center text-body-sm font-bold text-content-3">No hay productos aquí.</p>
                            ) : (
                                <ul className="grid gap-2">
                                    {visibles.map((p) => <Producto key={p.erp_product_id} p={p} />)}
                                </ul>
                            )}
                        </>
                    )}
                </div>
            </LiquidModal.Body>
        </LiquidModal>
    );
}
