import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FlaskConical, History, Scale } from 'lucide-react';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import PortalInput from '../../components/common/PortalInput';
import SegmentedControl from '../../components/common/SegmentedControl';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import {
    confirmarExcepcion, guardarMargenMinimo, leerExcepciones, leerHistorialDePrecios,
    leerMargenMinimo, leerPropuestaPorLaboratorio,
} from '@nucleo/data/preciosLaboratorio';
import { reglaDePrecios } from '@nucleo/data/precios';
import { fetchNombresDeProductos } from '@nucleo/data/compras';
import { NIVELES_DE_PRECIO } from '@nucleo/utils/preciosDeProducto';
import { fechaTexto } from '@nucleo/utils/fecha';
import { hora12 } from '@nucleo/utils/hora';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { ReglaDePreciosLaboratorio } from './EditorDePrecios';
import { textoLegible } from '@nucleo/utils/errorMessages';

// Precios por laboratorio (2026-12-19). Decisiones del usuario:
//  · el margen mínimo «solo avisa» (10 % por defecto, se cambia con motivo);
//  · lo que no sigue a su laboratorio queda como «excepción por revisar», y se
//    confirma con un motivo o se alinea, con vista previa;
//  · todo queda en un historial de quién hizo qué.
// Vive DENTRO del catálogo, como la regla del laboratorio (pedido del usuario
// del 2026-12-07): el resumen se abre desde el catálogo y cada laboratorio
// abre su ventana de precios. La base es `src/data/preciosLaboratorio.js`;
// alinear es la acción `regla` de `precios-catalogo` con la regla vacía.

const NIVELES = NIVELES_DE_PRECIO.filter((n) => n.key !== 'vineta' && n.key !== 'precio_7');
const REGLA_VACIA = Object.fromEntries(NIVELES.map((n) => [n.key, null]));

/** «Público 5 % · Preferente 10 %», sólo los niveles con valor. */
function textoDeRegla(r) {
    if (!r) return '';
    return NIVELES.filter((n) => r[n.key] != null && r[n.key] !== '')
        .map((n) => `${n.label} ${Number(r[n.key])} %`).join(' · ');
}

const quien = (id, empleados) => empleados.find((e) => e.id === id) || (id ? { id } : null);

// ── El margen mínimo ────────────────────────────────────────────────────────

function MargenMinimo() {
    const [margen, setMargen] = useState(null);
    const [error, setError] = useState(null);
    const [editando, setEditando] = useState(false);
    const [valor, setValor] = useState('');
    const [motivo, setMotivo] = useState('');
    const [guardando, setGuardando] = useState(false);

    const leer = useCallback(() => {
        leerMargenMinimo().then(({ data, error: e }) => { setMargen(data); setError(e); });
    }, []);
    useEffect(() => { leer(); }, [leer]);

    const guardar = async () => {
        const n = Number(String(valor).replace(',', '.'));
        setGuardando(true);
        const r = await guardarMargenMinimo(n, motivo.trim() || null);
        setGuardando(false);
        if (!r.ok) { setError(textoLegible(r.error)); return; }
        useStaff.getState().appendAuditLog('PRECIOS_MARGEN_MINIMO', '1', { antes: margen?.margen_minimo, despues: n, motivo });
        setEditando(false); setMotivo(''); leer();
    };

    return (
        <div data-surface="card" className="p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
                <Scale size={18} className="text-content-3" aria-hidden />
                <div className="flex-1 min-w-0">
                    <p className="m-0 text-body font-bold text-content">
                        Margen mínimo {margen ? `${Number(margen.margen_minimo)} %` : '…'}
                    </p>
                    <p className="m-0 text-body-sm text-content-3">Sólo avisa. Bajo el costo sí frena.</p>
                </div>
                {!editando && margen && (
                    <Button variant="secondary" size="sm" onClick={() => { setValor(String(margen.margen_minimo)); setEditando(true); }}>
                        Cambiar
                    </Button>
                )}
            </div>
            {editando && (
                <div className="grid grid-cols-1 sm:grid-cols-[8rem_1fr_auto] gap-3 items-end">
                    <PortalInput name="margenMinimo" label="Margen (%)" inputMode="decimal" value={valor}
                        onChange={(e) => setValor(e.target.value)} placeholder="10" />
                    <PortalInput name="margenMotivo" label="Por qué (opcional)" value={motivo} maxLength={200}
                        onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: lo pidió gerencia" />
                    <div className="flex gap-2">
                        <Button variant="secondary" onClick={() => setEditando(false)}>Cancelar</Button>
                        <Button variant="primary" loading={guardando} disabled={String(valor).trim() === ''} onClick={guardar}>Guardar</Button>
                    </div>
                </div>
            )}
            {error && <Notice variant="danger" compact icon={AlertTriangle}>{error}</Notice>}
        </div>
    );
}

// ── El resumen: todos los laboratorios ──────────────────────────────────────

/**
 * Los laboratorios con reglas por producto: cuántas están por revisar, y su
 * regla o la que se propone (la más común entre sus productos).
 * `onElegir({ laboratorio_id, laboratorio })` abre sus precios.
 */
export function ResumenDePreciosPorLaboratorio({ onElegir }) {
    const [filas, setFilas] = useState(null);
    const [error, setError] = useState(null);
    const [ver, setVer] = useState('por_revisar');

    useEffect(() => {
        let vivo = true;
        leerPropuestaPorLaboratorio().then(({ data, error: e }) => {
            if (!vivo) return;
            setFilas(data ?? []); setError(e);
        });
        return () => { vivo = false; };
    }, []);

    const pendientes = useMemo(() => (filas ?? []).filter((f) => f.por_revisar > 0), [filas]);
    const vista = ver === 'por_revisar' ? pendientes : (filas ?? []);
    const totalPorRevisar = pendientes.reduce((s, f) => s + Number(f.por_revisar || 0), 0);

    return (
        <div className="flex flex-col gap-4">
            <MargenMinimo />
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="m-0 text-body text-content-2">
                    {filas === null ? 'Leyendo…'
                        : `${totalPorRevisar} ${totalPorRevisar === 1 ? 'producto' : 'productos'} con precio propio por revisar, en ${pendientes.length} ${pendientes.length === 1 ? 'laboratorio' : 'laboratorios'}.`}
                </p>
                <SegmentedControl size="sm" label="Ver" value={ver} onChange={setVer}
                    options={[{ value: 'por_revisar', label: 'Por revisar' }, { value: 'todos', label: 'Todos' }]} />
            </div>
            <DataTable error={error} dense loading={filas === null}
                columns={[
                    { key: 'lab', label: 'Laboratorio' },
                    { key: 'revisar', label: 'Por revisar', align: 'right' },
                    { key: 'regla', label: 'Regla del laboratorio' },
                ]}
                empty={{ icon: CheckCircle2, message: ver === 'por_revisar' ? 'Nada por revisar' : 'Ningún laboratorio con precios propios' }}
                movil={{ usarAccionDeFila: true, identidad: 'lab', ancla: 'revisar' }}>
                {vista.map((f, i) => (
                    <DataRow key={f.laboratorio_id} index={i} onClick={() => onElegir?.(f)}>
                        <DataCell>
                            <p className="m-0 font-bold text-content">{f.laboratorio ?? `Laboratorio ${f.laboratorio_id}`}</p>
                            <p className="m-0 text-micro text-content-3">
                                {`${f.productos} con precio propio${f.confirmadas ? ` · ${f.confirmadas} confirmados` : ''}`}
                            </p>
                        </DataCell>
                        <DataCell align="right">
                            {f.por_revisar > 0 ? <Badge tone="warning">{f.por_revisar}</Badge> : <span className="text-content-3">0</span>}
                        </DataCell>
                        <DataCell>
                            {f.regla ? <span className="text-body-sm text-content">{textoDeRegla(f.regla) || 'Sin porcentajes'}</span>
                                : <span className="text-body-sm text-content-3">{`Sin regla${textoDeRegla(propuestaComoRegla(f.propuesta)) ? ` · se propone ${textoDeRegla(propuestaComoRegla(f.propuesta))}` : ''}`}</span>}
                        </DataCell>
                    </DataRow>
                ))}
            </DataTable>
        </div>
    );
}

/** `propuesta[nivel] = { valor, siguen }` → `{ nivel: valor }`. */
function propuestaComoRegla(propuesta) {
    if (!propuesta) return null;
    return Object.fromEntries(NIVELES.map((n) => [n.key, propuesta[n.key]?.valor ?? null]));
}

// ── Un laboratorio: regla, excepciones e historial ──────────────────────────

/**
 * La ventana de precios de un laboratorio. `inicial` elige la sección con
 * que abre ('regla' | 'excepciones' | 'historial').
 */
export function PreciosDelLaboratorio({ laboratorioId, nombre, inicial = 'regla' }) {
    const [seccion, setSeccion] = useState(inicial);
    const [resumen, setResumen] = useState(null);
    const [version, setVersion] = useState(0);
    const releer = () => setVersion((v) => v + 1);

    useEffect(() => {
        let vivo = true;
        leerPropuestaPorLaboratorio(Number(laboratorioId)).then(({ data }) => {
            if (vivo) setResumen((data ?? [])[0] ?? null);
        });
        return () => { vivo = false; };
    }, [laboratorioId, version]);

    const porRevisar = Number(resumen?.por_revisar ?? 0);
    return (
        <div className="flex flex-col gap-4">
            <SegmentedControl size="sm" label="Sección" value={seccion} onChange={setSeccion}
                options={[
                    { value: 'regla', label: 'Regla' },
                    { value: 'excepciones', label: porRevisar ? `Por revisar (${porRevisar})` : 'Excepciones' },
                    { value: 'historial', label: 'Historial' },
                ]} />
            {seccion === 'regla' && (
                <ReglaDePreciosLaboratorio laboratorioId={laboratorioId} nombre={nombre}
                    propuesta={resumen?.regla ? null : resumen?.propuesta} />
            )}
            {seccion === 'excepciones' && (
                <ExcepcionesDelLaboratorio laboratorioId={laboratorioId} reglaDelLab={resumen?.regla ?? null} onCambio={releer} />
            )}
            {seccion === 'historial' && <HistorialDelLaboratorio laboratorioId={laboratorioId} />}
        </div>
    );
}

function ExcepcionesDelLaboratorio({ laboratorioId, reglaDelLab, onCambio }) {
    const [ver, setVer] = useState('por_revisar');
    const [filas, setFilas] = useState(null);
    const [error, setError] = useState(null);
    const [version, setVersion] = useState(0);

    useEffect(() => {
        let vivo = true;
        leerExcepciones(Number(laboratorioId), ver).then(({ data, error: e }) => {
            if (!vivo) return;
            setFilas(data ?? []); setError(e);
        });
        return () => { vivo = false; };
    }, [laboratorioId, ver, version]);

    const hecho = () => { setVersion((v) => v + 1); onCambio?.(); };

    return (
        <div className="flex flex-col gap-3">
            <Notice variant="info" icon={FlaskConical}>
                {reglaDelLab
                    ? `Estos productos tienen su propio precio y no siguen la regla del laboratorio (${textoDeRegla(reglaDelLab) || 'sin porcentajes'}). Confírmalo con un motivo, o alinéalo a la regla.`
                    : 'Estos productos tienen su propio precio. El laboratorio todavía no tiene regla: guárdala en «Regla» antes de alinear.'}
            </Notice>
            <SegmentedControl size="sm" label="Ver" value={ver} onChange={(v) => { setFilas(null); setVer(v); }}
                options={[{ value: 'por_revisar', label: 'Por revisar' }, { value: 'confirmada', label: 'Confirmados' }]} />
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
            {filas === null ? <div className="skeleton h-24 rounded-xl" />
                : filas.length === 0 ? (
                    <Notice variant="success" compact icon={CheckCircle2}>
                        {ver === 'por_revisar' ? 'Nada por revisar en este laboratorio.' : 'Ningún precio propio confirmado.'}
                    </Notice>
                ) : (
                    <div className="flex flex-col gap-2">
                        {filas.map((x) => (
                            <Excepcion key={x.id} fila={x} reglaDelLab={reglaDelLab} onHecho={hecho} />
                        ))}
                    </div>
                )}
        </div>
    );
}

function Excepcion({ fila: x, reglaDelLab, onHecho }) {
    const puedeAlinear = !!reglaDelLab;
    const [modo, setModo] = useState(null); // null | 'confirmar' | 'alinear'
    const [motivo, setMotivo] = useState(x.motivo ?? '');
    const [previa, setPrevia] = useState(null);
    const [trabajando, setTrabajando] = useState(false);
    const [error, setError] = useState(null);
    const nombre = x.products?.nombre ?? `Producto ${x.product_id}`;

    const confirmar = async () => {
        setTrabajando(true); setError(null);
        const r = await confirmarExcepcion(x.id, motivo.trim());
        setTrabajando(false);
        if (!r.ok) { setError(textoLegible(r.error)); return; }
        useStaff.getState().appendAuditLog('PRECIOS_EXCEPCION_CONFIRMAR', String(x.product_id), { nombre, motivo: motivo.trim() });
        onHecho();
    };
    const verAlinear = async () => {
        setModo('alinear'); setTrabajando(true); setError(null); setPrevia(null);
        const { data, error: e } = await reglaDePrecios({ product_id: x.product_id }, REGLA_VACIA, false);
        setTrabajando(false);
        if (e) setError(e); else setPrevia(data);
    };
    const alinear = async () => {
        setTrabajando(true); setError(null);
        const { data, error: e } = await reglaDePrecios({ product_id: x.product_id }, REGLA_VACIA, true);
        setTrabajando(false);
        if (e) { setError(e); return; }
        useStaff.getState().appendAuditLog('PRECIOS_EXCEPCION_ALINEAR', String(x.product_id), { nombre, antes: textoDeRegla(x), cambian: data?.cambian });
        onHecho();
    };

    return (
        <div data-surface="card" className="p-3 flex flex-col gap-2">
            <div className="flex flex-wrap items-start gap-3">
                <div className="flex-1 min-w-0">
                    <p className="m-0 font-bold text-content truncate">{nombre}</p>
                    <p className="m-0 text-body-sm text-content-2">{textoDeRegla(x) || 'Sin porcentajes'}</p>
                    {x.excepcion_estado === 'confirmada' && x.motivo && (
                        <p className="m-0 text-body-sm text-content-3">{`Motivo: ${x.motivo}`}</p>
                    )}
                </div>
                {modo === null && (
                    <div className="flex gap-2">
                        {x.excepcion_estado !== 'confirmada' && (
                            <Button variant="secondary" size="sm" onClick={() => setModo('confirmar')}>Confirmar</Button>
                        )}
                        <Button variant="secondary" size="sm" disabled={!puedeAlinear} onClick={verAlinear}>Alinear</Button>
                    </div>
                )}
            </div>
            {modo === 'confirmar' && (
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-end">
                    <PortalInput name={`motivo-${x.id}`} label="Por qué lleva otro precio" value={motivo} maxLength={200}
                        onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: precio de la competencia en la zona" />
                    <div className="flex gap-2">
                        <Button variant="secondary" onClick={() => setModo(null)}>Cancelar</Button>
                        <Button variant="primary" loading={trabajando} disabled={motivo.trim().length < 3} onClick={confirmar}>Confirmar</Button>
                    </div>
                </div>
            )}
            {modo === 'alinear' && (
                <div className="flex flex-col gap-2">
                    {trabajando && !previa && <div className="skeleton h-10 rounded-xl" />}
                    {previa && (
                        <Notice variant={previa.saltados?.length ? 'warning' : 'info'} compact>
                            {previa.saltados?.length
                                ? `Con la regla del laboratorio quedaría con pérdida, así que no se puede alinear: ${previa.saltados[0].motivo}`
                                : previa.cambian
                                    ? `Toma la regla del laboratorio (${textoDeRegla(reglaDelLab) || 'sin porcentajes'}) y sus precios cambian.`
                                    : 'Toma la regla del laboratorio y sus precios quedan igual.'}
                        </Notice>
                    )}
                    <div className="flex justify-end gap-2">
                        <Button variant="secondary" onClick={() => { setModo(null); setPrevia(null); }}>Cancelar</Button>
                        <Button variant="primary" loading={trabajando && !!previa} disabled={!previa || !!previa.saltados?.length} onClick={alinear}>
                            Alinear
                        </Button>
                    </div>
                </div>
            )}
            {error && <Notice variant="danger" compact icon={AlertTriangle}>{error}</Notice>}
        </div>
    );
}

const ACCIONES = {
    crear: 'Regla creada',
    cambiar: 'Regla cambiada',
    quitar: 'Alineado a la regla del laboratorio',
    excepcion_confirmada: 'Precio propio confirmado',
    excepcion_por_revisar: 'Marcado por revisar',
};

function cambiosDe(antes, despues) {
    const a = antes ?? {}; const d = despues ?? {};
    return NIVELES.filter((n) => (a[n.key] ?? null) !== (d[n.key] ?? null))
        .map((n) => {
            const antes = a[n.key] ?? null; const despues = d[n.key] ?? null;
            if (antes === null) return `${n.label} ${Number(despues)} %`;
            if (despues === null) return `${n.label} sin regla (antes ${Number(antes)} %)`;
            return `${n.label} ${Number(antes)} → ${Number(despues)} %`;
        }).join(' · ');
}

function HistorialDelLaboratorio({ laboratorioId }) {
    const [filas, setFilas] = useState(null);
    const [error, setError] = useState(null);
    const [nombres, setNombres] = useState(new Map());
    const empleados = useStaff((s) => s.employees) || [];

    useEffect(() => {
        let vivo = true;
        // Los nombres salen de `products` por los ids del historial, no de las
        // excepciones vivas: un producto ya alineado ya no tiene regla y
        // saldría como «Producto 1234».
        leerHistorialDePrecios({ laboratorioId: Number(laboratorioId) }).then(async (h) => {
            const ids = (h.data ?? []).map((x) => x.product_id).filter((x) => x != null);
            const mapa = ids.length ? await fetchNombresDeProductos(ids) : new Map();
            if (!vivo) return;
            setFilas(h.data ?? []); setError(h.error); setNombres(mapa);
        });
        return () => { vivo = false; };
    }, [laboratorioId]);

    if (error) return <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>;
    if (filas === null) return <div className="skeleton h-24 rounded-xl" />;
    if (!filas.length) return <Notice variant="info" compact icon={History}>Todavía no hay cambios anotados.</Notice>;
    return (
        <ol className="m-0 p-0 list-none flex flex-col gap-2">
            {filas.map((h) => {
                const emp = quien(h.por, empleados);
                const que = h.product_id ? (nombres.get(String(h.product_id)) ?? `Producto ${h.product_id}`) : 'Regla del laboratorio';
                const cambios = cambiosDe(h.antes, h.despues);
                return (
                    <li key={h.id} data-surface="card" className="p-3 flex items-start gap-3">
                        <AvatarConEstado emp={emp} px={28} marco="" />
                        <div className="flex-1 min-w-0">
                            <p className="m-0 text-body font-bold text-content">{`${ACCIONES[h.accion] ?? h.accion} · ${que}`}</p>
                            {cambios && <p className="m-0 text-body-sm text-content-2">{cambios}</p>}
                            {h.motivo && <p className="m-0 text-body-sm text-content-3">{`Motivo: ${h.motivo}`}</p>}
                            <p className="m-0 text-micro text-content-3">
                                {`${shortEmployeeName(emp)} · ${fechaTexto(h.created_at, { day: 'numeric', month: 'short', year: 'numeric' })}, ${hora12(h.created_at)}`}
                            </p>
                        </div>
                    </li>
                );
            })}
        </ol>
    );
}

