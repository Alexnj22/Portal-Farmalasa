import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, Layers } from 'lucide-react';
import Notice from '../../components/common/Notice';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { EmptyState } from '../../components/common/StateViews';
import { leerFamiliasEnPedido } from '@nucleo/data/familias';
import { ERP_NAMES } from '@nucleo/constants/erp';
import { formatQty } from '@nucleo/utils/formatNumber';

// Familias en Pedidos, modo OBSERVAR (etapa B, 2026-12-19). Por familia y
// sucursal: lo que pediría la familia al lado de lo que el pedido de hoy les
// manda a sus empaques. Sólo lectura: el pedido no cambia.
//
// Se lee AL ABRIR esta sección, no al entrar a Pedidos ni en cada render:
// `familia_pedido_observar` pesa como un pedido entero (contrato de Funciones,
// `src/data/familias.js`). Con sucursales elegidas, sólo ésas.

const n0 = (v) => formatQty(Math.round(Number(v) || 0));

export default function FamiliasEnObservacion({ sucursales }) {
    const [abierta, setAbierta] = useState(false);
    const [lectura, setLectura] = useState(null); // { para, data, error }
    const [leyendo, setLeyendo] = useState(false);
    const clave = [...(sucursales ?? [])].sort().join(',');

    // Cada lectura cuesta un pedido entero: nunca dos a la vez (abrir,
    // cerrar y reabrir rápido lanzaba otra), y una respuesta que llega para
    // otras sucursales se descarta. Con refs, no con estado: dos toques antes
    // del siguiente render verían el mismo `leyendo` viejo.
    const enVuelo = useRef(false);
    const claveActual = useRef(clave);
    useEffect(() => { claveActual.current = clave; }, [clave]);

    const leer = async () => {
        if (enVuelo.current) return;
        enVuelo.current = true;
        setLeyendo(true);
        const para = clave;
        const ids = sucursales?.length ? [...sucursales] : null;
        let data = null; let error = null;
        try {
            ({ data, error } = await leerFamiliasEnPedido(ids));
        } catch (e) {
            // Si la lectura lanza, la sección no se queda trabada.
            console.error('[familias] leer:', e?.message ?? e);
            error = 'No se pudo completar. Intenta de nuevo.';
        } finally {
            enVuelo.current = false;
            setLeyendo(false);
        }
        if (para !== claveActual.current) return;
        // La función devuelve `{ modo, familias: [...] }` (no un arreglo).
        const familias = Array.isArray(data?.familias) ? data.familias : Array.isArray(data) ? data : [];
        setLectura({ para, data: familias, error });
    };
    const alternar = () => {
        const abrir = !abierta;
        setAbierta(abrir);
        if (abrir && (!lectura || lectura.para !== clave)) leer();
    };

    // Sólo donde la familia y el pedido de hoy no dicen lo mismo, la mayor
    // diferencia primero.
    const filas = useMemo(() => (lectura?.data ?? [])
        .map((f) => ({ ...f, diferencia: Number(f.pediria_base || 0) - Number(f.pedido_hoy_base || 0) }))
        .filter((f) => Math.round(f.diferencia) !== 0)
        .sort((a, b) => Math.abs(b.diferencia) - Math.abs(a.diferencia)), [lectura]);
    // Sin lectura (se descartó una respuesta vieja) cuenta como vieja.
    const vieja = !lectura || lectura.para !== clave;

    return (
        <div data-surface="card" className="p-4 flex flex-col gap-3">
            <button type="button" onClick={alternar} aria-expanded={abierta}
                className="flex items-center justify-between gap-3 text-left min-h-[var(--tap-min)] active:scale-[0.99]">
                <span className="flex items-center gap-3 min-w-0">
                    <Layers size={18} className="text-content-3 shrink-0" aria-hidden />
                    <span className="min-w-0">
                        <TituloDeSeccion nivel="tarjeta">Familias</TituloDeSeccion>
                        <span className="block text-label text-content-3">
                            Lo que pediría cada familia al lado del pedido de hoy. No cambia el pedido.
                        </span>
                    </span>
                </span>
                <span className="flex items-center gap-2 shrink-0">
                    <Badge variant="info" size="sm" uppercase={false}>Observando</Badge>
                    {lectura && !lectura.error && <Badge variant="neutral" size="sm" uppercase={false}>{filas.length}</Badge>}
                    <ChevronDown size={18} className={`text-content-3 transition-transform duration-[var(--dur-base)] ${abierta ? 'rotate-180' : ''}`} aria-hidden />
                </span>
            </button>

            {abierta && (
                <>
                    {vieja && !leyendo && (
                        <Notice variant="info" compact>
                            <span className="flex flex-wrap items-center justify-between gap-2">
                                <span>Cambiaste las sucursales.</span>
                                <Button variant="secondary" size="sm" onClick={leer}>Ver con éstas</Button>
                            </span>
                        </Notice>
                    )}
                    {leyendo ? <div className="skeleton h-24 rounded-xl" />
                        : !lectura ? null
                        : lectura.error ? (
                            <Notice variant="danger" compact icon={AlertTriangle}>
                                <span className="flex flex-wrap items-center justify-between gap-2">
                                    <span>{lectura.error}</span>
                                    <Button variant="secondary" size="sm" onClick={leer}>Reintentar</Button>
                                </span>
                            </Notice>
                        )
                        : !lectura?.data?.length ? <EmptyState linea title="Todavía no hay familias confirmadas en estas sucursales" />
                        : !filas.length ? <EmptyState linea title="Las familias piden lo mismo que el pedido de hoy" />
                        : (
                            <ul className="m-0 p-0 list-none flex flex-col gap-2">
                                {filas.map((f) => (
                                    <li key={`${f.familia_id}-${f.erp_sucursal_id}`} className="rounded-xl border border-divider p-3 flex flex-col gap-1">
                                        <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                                            <span className="font-bold text-content">{f.nombre}</span>
                                            <span className="text-body-sm text-content-3">{ERP_NAMES[f.erp_sucursal_id] ?? `Sucursal ${f.erp_sucursal_id}`}</span>
                                        </span>
                                        <span className="text-body text-content-2 tabular-nums">
                                            {`La familia pediría ${n0(f.pediria_base)} · hoy van ${n0(f.pedido_hoy_base)} ${f.unidad_base}`}
                                            <span className={`ml-2 font-bold ${f.diferencia > 0 ? 'text-warning-text' : 'text-content-3'}`}>
                                                {`${f.diferencia > 0 ? '+' : ''}${n0(f.diferencia)}`}
                                            </span>
                                        </span>
                                        <span className="text-caption text-content-3 tabular-nums">
                                            {`Existencia ${n0(f.existencia_base)} · Mín/Máx ${n0(f.min_base)}/${n0(f.max_base)}`}
                                            {f.empaques?.length ? ` · ${f.empaques.map((e) => `${e.nombre}: ${n0(e.pedido_hoy)}`).join(', ')}` : ''}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                </>
            )}
        </div>
    );
}
