import React, { useEffect, useMemo, useState } from 'react';
import { Tag, AlertTriangle, CheckCircle2, Clock, FlaskConical, Package } from 'lucide-react';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import PortalInput from '../../components/common/PortalInput';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import {
    verPrecios, vistaPreviaPrecios, guardarPrecios, reglaDePrecios, reglaDeLaboratorio,
} from '@nucleo/data/precios';
import { NIVELES_DE_PRECIO, conPremiumGuardado } from '@nucleo/utils/preciosDeProducto';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
// Precios desde el portal (2026-12-07). Decisiones del usuario: las listas van
// por laboratorio o por producto (el producto gana), ningún precio deja
// pérdida, y quien tiene el permiso los cambia directo. La cuenta y la
// validación las hace el servidor; esto pide la vista previa y muestra lo que
// contesta.
//
// Vive DENTRO del catálogo, no en una pestaña aparte (pedido del usuario el
// mismo día): `EditorDePrecios` reemplaza la tabla de precios en la ficha del
// producto, y `ReglaDePreciosLaboratorio` se abre desde el filtro de
// laboratorio.

const LISTAS = NIVELES_DE_PRECIO.filter((n) => n.key !== 'precio_7');
const CON_REGLA = LISTAS.filter((n) => n.key !== 'vineta');
// ── Por producto ────────────────────────────────────────────────────────────

/**
 * Los precios de un producto, editables. `onGuardado` avisa para que la ficha
 * relea; `onCerrar` vuelve a la tabla de solo lectura.
 */
export function EditorDePrecios({ producto, onGuardado, onCerrar }) {
    const [datos, setDatos] = useState(null);
    const [error, setError] = useState(null);
    // Lo que escribió quien edita: { [id_presentacion]: { regular, manuales: { lista: valor } } }
    const [edicion, setEdicion] = useState({});
    const [previa, setPrevia] = useState(null);
    const [guardando, setGuardando] = useState(false);
    const [resultado, setResultado] = useState(null);

    const cargar = async () => {
        setError(null); setEdicion({}); setPrevia(null);
        const { data, error: e } = await verPrecios(producto.id);
        if (e) { setError(e); return; }
        setDatos(data);
    };
    useEffect(() => {
        let vivo = true;
        verPrecios(producto.id).then(({ data, error: e }) => {
            if (!vivo) return;
            if (e) setError(e); else setDatos(data);
        });
        return () => { vivo = false; };
    }, [producto.id]);

    const cambios = useMemo(() => Object.entries(edicion).map(([id, c]) => ({
        id_presentacion: Number(id),
        ...(c.regular !== undefined && c.regular !== '' ? { regular: Number(c.regular) } : {}),
        manuales: Object.fromEntries(Object.entries(c.manuales ?? {}).filter(([, v]) => v !== '').map(([l, v]) => [l, Number(v)])),
    })), [edicion]);

    // La vista previa se pide sola al escribir (con una pausa corta).
    useEffect(() => {
        if (!cambios.length) { setPrevia(null); return undefined; } // eslint-disable-line react-hooks/set-state-in-effect -- sin cambios no hay vista previa
        const t = setTimeout(async () => {
            const { data, error: e } = await vistaPreviaPrecios(producto.id, cambios);
            if (e) setError(e); else { setError(null); setPrevia(data); }
        }, 350);
        return () => clearTimeout(t);
    }, [producto, cambios]);

    const regla = datos?.regla?.efectiva ?? {};
    const filas = previa?.presentaciones ?? datos?.presentaciones?.map((p) => ({ ...p, antes: p.precios, despues: p.precios })) ?? [];
    const hallazgos = previa?.hallazgos ?? datos?.hallazgos ?? [];
    const bloquea = hallazgos.some((h) => h.nivel === 'bloquea');
    const hayCambios = (previa?.diferencias?.length ?? 0) > 0;

    const escribir = (id, lista, valor) => setEdicion((e) => {
        const actual = e[id] ?? {};
        return lista === 'vineta'
            ? { ...e, [id]: { ...actual, regular: valor } }
            : { ...e, [id]: { ...actual, manuales: { ...(actual.manuales ?? {}), [lista]: valor } } };
    });

    const guardar = async () => {
        setGuardando(true); setResultado(null);
        const { data, error: e } = await guardarPrecios(producto.id, cambios);
        setGuardando(false);
        if (e) { setError(e); if (data?.hallazgos) setPrevia(data); return; }
        useStaff.getState().appendAuditLog('PRECIOS_CAMBIO', String(producto.id), { nombre: producto.nombre, precios: data.diferencias?.length ?? 0 });
        setResultado(data);
        await cargar();
        onGuardado?.();
    };

    return (
        <div className="space-y-4">
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}

            {resultado?.guardado && (
                <Notice variant="success" icon={CheckCircle2}>
                    Precios guardados.
                    {resultado.erp && !resultado.erp.enviado && ' Las cajas los reciben en unos minutos.'}
                </Notice>
            )}

            {datos?.pendientes?.length > 0 && (
                <Notice variant="warning" icon={Clock}>
                    Hay {datos.pendientes.length} precio(s) de este producto que las cajas todavía no tienen. Se reintenta solo cada 10 minutos.
                </Notice>
            )}

            {!datos && !error && <p className="text-label text-content-3">Cargando precios…</p>}
            {!datos && error && (
                <div className="flex justify-end"><Button variant="ghost" onClick={() => onCerrar?.()}>Volver</Button></div>
            )}

            {datos && (
                <>
                    <ReglaVigente regla={datos.regla} />
                    {/* `movil={false}` con su motivo: es una planilla de captura
                        (presentación × lista), no un registro por fila. Sólo se
                        abre en escritorio: en el teléfono la ficha no ofrece
                        «Cambiar precios». */}
                    <DataTable dense loading={false} plano minWidth="720px" movil={false}
                        columns={[
                            { key: 'pres', label: 'Presentación', align: 'left' },
                            { key: 'costo', label: 'Costo', align: 'right' },
                            ...LISTAS.map((n) => ({ key: n.key, label: n.label, align: 'right' })),
                        ]}
                        empty={{ icon: Package, message: 'El producto no tiene presentaciones activas' }}>
                        {filas.map((p, i) => (
                            <DataRow key={p.id_presentacion} index={i}>
                                <DataCell>
                                    <div className="font-medium">{p.descripcion}</div>
                                    <div className="text-caption text-content-3">{p.factor} unidad{p.factor === 1 ? '' : 'es'}</div>
                                </DataCell>
                                <DataCell align="right" className="tabular-nums">{p.costo ? formatMoney(p.costo) : '—'}</DataCell>
                                {LISTAS.map((n) => {
                                    const conRegla = n.key !== 'vineta' && regla[n.key] != null;
                                    const ed = edicion[p.id_presentacion];
                                    const escrito = n.key === 'vineta' ? ed?.regular : ed?.manuales?.[n.key];
                                    const cambio = Math.abs((p.despues?.[n.key] ?? 0) - (p.antes?.[n.key] ?? 0)) > 0.00005;
                                    const enPerdida = hallazgos.some((h) => h.nivel === 'bloquea' && h.id_presentacion === p.id_presentacion && h.lista === n.key);
                                    return (
                                        <DataCell key={n.key} align="right" className="tabular-nums">
                                            {conRegla ? (
                                                <div className={enPerdida ? 'text-danger-text font-semibold' : cambio ? 'font-semibold text-brand-text' : ''}>
                                                    {formatMoney(p.despues?.[n.key])}
                                                    <div className="text-caption text-content-3">−{regla[n.key]}%</div>
                                                </div>
                                            ) : (
                                                <PortalInput type="number" name={`${p.id_presentacion}-${n.key}`}
                                                    value={escrito ?? ''} placeholder={String(p.antes?.[n.key] ?? '')}
                                                    hasError={enPerdida}
                                                    onChange={(ev) => escribir(p.id_presentacion, n.key, ev.target.value)} />
                                            )}
                                        </DataCell>
                                    );
                                })}
                            </DataRow>
                        ))}
                    </DataTable>

                    {hallazgos.length > 0 && (
                        <div className="space-y-2">
                            {hallazgos.map((h, i) => (
                                <Notice key={i} variant={h.nivel === 'bloquea' ? 'danger' : 'warning'} icon={AlertTriangle}>{h.mensaje}</Notice>
                            ))}
                        </div>
                    )}

                    <div className="flex justify-end gap-2">
                        <Button variant="ghost" disabled={guardando} onClick={() => { setEdicion({}); setPrevia(null); onCerrar?.(); }}>
                            {cambios.length ? 'Descartar' : 'Listo'}
                        </Button>
                        <Button variant="primary" loading={guardando} disabled={!hayCambios || bloquea} onClick={guardar}>
                            Guardar precios
                        </Button>
                    </div>
                </>
            )}
        </div>
    );
}

function ReglaVigente({ regla }) {
    const listas = CON_REGLA.filter((n) => regla?.efectiva?.[n.key] != null);
    if (!listas.length) {
        return <Notice variant="neutral" icon={Tag}>Este producto no tiene regla: cada lista se escribe a mano.</Notice>;
    }
    return (
        <div className="flex flex-wrap items-center gap-2 text-body text-content-2">
            <span>Regla:</span>
            {listas.map((n) => (
                <Badge key={n.key} variant={regla.producto?.[n.key] != null ? 'info' : 'neutral'}>
                    {n.label} −{regla.efectiva[n.key]}%{regla.producto?.[n.key] != null ? '' : ' (laboratorio)'}
                </Badge>
            ))}
        </div>
    );
}

// ── Por laboratorio ─────────────────────────────────────────────────────────

const REGLA_VACIA = Object.fromEntries(CON_REGLA.map((n) => [n.key, '']));

/** La regla de un laboratorio: porcentajes, «Ver qué cambia» y aplicar. */
/**
 * `propuesta` (opcional, `{ nivel: { valor, siguen } }`): si el laboratorio no
 * tiene regla, el formulario arranca con la regla más común de sus productos.
 */
export function ReglaDePreciosLaboratorio({ laboratorioId, nombre, propuesta = null }) {
    const lab = laboratorioId;
    const [regla, setRegla] = useState(REGLA_VACIA);
    const [previa, setPrevia] = useState(null);
    const [error, setError] = useState(null);
    const [trabajando, setTrabajando] = useState(false);
    const [hecho, setHecho] = useState(null);
    // Si el formulario arrancó con la propuesta y no con una regla guardada.
    const [desdePropuesta, setDesdePropuesta] = useState(false);
    const [guardada, setGuardada] = useState(null);

    useEffect(() => {
        let vivo = true;
        reglaDeLaboratorio(Number(lab))
            .then((r) => {
                if (!vivo) return;
                setGuardada(r);
                setDesdePropuesta(!r && !!propuesta);
                if (r) setRegla(Object.fromEntries(CON_REGLA.map((n) => [n.key, r[n.key] ?? ''])));
                else if (propuesta) setRegla(Object.fromEntries(CON_REGLA.map((n) => [n.key, propuesta[n.key]?.valor ?? ''])));
                else setRegla(REGLA_VACIA);
            })
            .catch((e) => { if (vivo) setError(mensajeAmigable(e)); });
        return () => { vivo = false; };
    }, [lab, propuesta]);

    const revisar = async () => {
        setTrabajando(true); setError(null); setHecho(null);
        const { data, error: e } = await reglaDePrecios({ laboratorio_id: Number(lab) }, conPremiumGuardado(regla, guardada), false);
        setTrabajando(false);
        if (e) setError(e); else setPrevia(data);
    };
    const aplicar = async () => {
        setTrabajando(true); setError(null);
        const { data, error: e } = await reglaDePrecios({ laboratorio_id: Number(lab) }, conPremiumGuardado(regla, guardada), true);
        setTrabajando(false);
        if (e) { setError(e); return; }
        useStaff.getState().appendAuditLog('PRECIOS_REGLA_LABORATORIO', String(lab), { nombre, regla, productos: data.cambian });
        setHecho(data); setPrevia(null);
    };

    return (
        <div className="space-y-4">
            <Notice variant="info" icon={FlaskConical}>
                Cada lista es un porcentaje menos que el Regular. Vale para todos los productos del laboratorio, salvo los que tienen su propia regla. Un producto que quedaría con pérdida no se cambia.
            </Notice>
            {desdePropuesta && (
                <Notice variant="warning" compact>
                    {`Este laboratorio no tiene regla. Se propone la más común entre sus productos con precio propio: ${CON_REGLA
                        .filter((n) => propuesta?.[n.key]?.valor != null)
                        .map((n) => `${n.label} ${propuesta[n.key].valor} % (la siguen ${propuesta[n.key].siguen})`).join(', ')}. Revísala antes de aplicar.`}
                </Notice>
            )}
            {(
                <>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                        {CON_REGLA.map((n) => (
                            <PortalInput key={n.key} type="number" name={n.key} label={`${n.label} (% menos)`}
                                value={regla[n.key]} placeholder="Sin regla"
                                onChange={(ev) => { setRegla((r) => ({ ...r, [n.key]: ev.target.value })); setPrevia(null); }} />
                        ))}
                    </div>
                    <div className="flex justify-end gap-2">
                        <Button variant="secondary" loading={trabajando && !previa} onClick={revisar}>Ver qué cambia</Button>
                        <Button variant="primary" loading={trabajando && !!previa} disabled={!previa?.cambian} onClick={aplicar}>
                            Aplicar a {previa?.cambian ?? 0} producto(s)
                        </Button>
                    </div>
                </>
            )}
            {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
            {previa && (
                <Notice variant={previa.saltados.length ? 'warning' : 'info'} icon={Tag}>
                    De {previa.productos} producto(s): {previa.cambian} cambian, {previa.sin_cambio} quedan igual
                    {previa.saltados.length > 0 && <>, y {previa.saltados.length} no se cambian porque quedarían con pérdida</>}.
                    {previa.saltados.length > 0 && (
                        <ul className="mt-2 list-disc pl-5 text-body">
                            {previa.saltados.slice(0, 15).map((s) => <li key={s.product_id}><span className="font-semibold">{s.nombre}</span> · {s.motivo}</li>)}
                            {previa.saltados.length > 15 && <li>y {previa.saltados.length - 15} más</li>}
                        </ul>
                    )}
                </Notice>
            )}
            {hecho && (
                <Notice variant="success" icon={CheckCircle2}>
                    Regla guardada. {hecho.cambian} producto(s) con precio nuevo.
                    {hecho.en_cola > 0 && ` Las cajas reciben los ${hecho.en_cola} restantes en los próximos minutos.`}
                </Notice>
            )}
        </div>
    );
}
