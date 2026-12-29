import React, { useEffect, useMemo, useState } from 'react';
import { PackageCheck, RotateCcw, Undo2, XCircle } from 'lucide-react';
import LiquidModal from '../../components/common/LiquidModal';
import PieDeModal from '../../components/common/PieDeModal';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import Notice from '../../components/common/Notice';
import Checkbox from '../../components/common/Checkbox';
import PortalTextarea from '../../components/common/PortalTextarea';
import { SkeletonText } from '../../components/common/StateViews';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { MOTIVO_MINIMO, cuantoTarda, esperaElCierre, planDeReversion, productos, totalesDe, unidades } from '@nucleo/utils/ajusteEnCaja';
import LineasDelAjuste from './LineasDelAjuste';
import Totales from './TotalesDelAjuste';

// Sin marcar, el borde de la casilla se pierde en oscuro; aquí confirma algo delicado.
const CASILLA = '[&>input:not(:checked)+span]:border-content-3';

// Los cuatro diálogos del ajuste en la caja (2026-12-23): autorizar,
// reintentar, cerrar sin aplicar y revertir. Todos muestran qué se va a mover
// ANTES del botón, y el botón dice la cantidad.

/** Cuándo se aplica. Con la sucursal abierta y pocos productos se puede elegir ahora. */
function Cuando({ resumen, cuantos, ahora, onAhora }) {
    if (!resumen.abierta_ahora) {
        return <p className="text-body-sm text-content-2">La sucursal está cerrada. Empieza en cerca de un minuto y tarda {cuantoTarda(cuantos, resumen.por_minuto)}.</p>;
    }
    const cabe = cuantos > 0 && cuantos <= resumen.maximo_abierta;
    return (
        <div className="flex flex-col gap-2">
            <p className="text-body-sm text-content-2">
                {ahora && cabe ? 'Empieza en cerca de un minuto, con la sucursal abierta.'
                    : `La sucursal está abierta. Empieza cuando cierre y tarda ${cuantoTarda(cuantos, resumen.por_minuto)}.`}
            </p>
            {cabe ? (
                <Checkbox className={CASILLA} checked={ahora} onChange={onAhora} label="Aplicar ahora, con la sucursal abierta"
                    description="Úsalo sólo si nadie está vendiendo esos productos." />
            ) : resumen.maximo_abierta > 0 && (
                <p className="text-caption text-content-3">Con la sucursal abierta se aplican hasta {productos(resumen.maximo_abierta)}.</p>
            )}
        </div>
    );
}

function ListaCorta({ lista, conEstado }) {
    const VISIBLES = 6;
    return (
        <ul className="flex flex-col gap-2">
            {lista.slice(0, VISIBLES).map((m) => (
                <li key={m.id} className="flex flex-col gap-1 rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                    <span className="flex flex-wrap items-center gap-2">
                        <span className="text-body font-bold text-content">{m.producto ?? `Producto ${m.erp_product_id}`}</span>
                        {m.is_vencidos && <Badge variant="neutral" size="sm" uppercase={false}>Área de vencidos</Badge>}
                        {m.sentido === 'REVERSO' && <Badge variant="neutral" size="sm" uppercase={false}>Reversión</Badge>}
                    </span>
                    <LineasDelAjuste mov={m} conEstado={conEstado} />
                </li>
            ))}
            {lista.length > VISIBLES && <li className="text-caption text-content-3">Y {productos(lista.length - VISIBLES)} más.</li>}
        </ul>
    );
}

function Motivo({ valor, onCambiar, ejemplo, ...rest }) {
    return (
        <PortalTextarea name="motivo-del-ajuste" label="Motivo" value={valor} onChange={(e) => onCambiar(e.target.value)}
            placeholder={ejemplo} rows={2} maxLength={300}
            helperText={`${MOTIVO_MINIMO} letras o más`} {...rest} />
    );
}
const motivoVale = (m) => m.trim().length >= MOTIVO_MINIMO;

function Marco({ titulo, subtitulo, icono, tono, ocupado, onCerrar, onEnviar, pie, children }) {
    const cerrar = ocupado ? undefined : onCerrar;
    return (
        <LiquidModal open onClose={cerrar} maxWidth="max-w-2xl" ariaLabel={titulo} soloConBoton={ocupado}>
            <form className="flex flex-col min-h-0 flex-1" onSubmit={(e) => { e.preventDefault(); onEnviar(); }}>
                <LiquidModal.Header titulo={titulo} subtitulo={subtitulo} icono={icono} tono={tono} compacto onClose={cerrar} />
                <LiquidModal.Body className="flex flex-col gap-4">{children}</LiquidModal.Body>
                <PieDeModal>
                    <Button variant="ghost" disabled={ocupado} onClick={onCerrar}>Cancelar</Button>
                    {pie}
                </PieDeModal>
            </form>
        </LiquidModal>
    );
}

/**
 * Paso 2: mandar a la caja lo aprobado. Se confirma con los MISMOS números que
 * se ven: si cambiaron, la base no lo acepta y acá salen los nuevos.
 */
export function AutorizarAjuste({ resumen, dinero, cambio, ocupado, onCerrar, onConfirmar }) {
    // Los números que se vieron al abrir: si la pantalla se refresca detrás, no
    // cambian solos. Con otros, quien llama lo monta de nuevo y avisa.
    const [t] = useState(resumen.por_autorizar);
    const [vale] = useState(dinero);
    const [ahora, setAhora] = useState(false);
    const yaMismo = ahora && resumen.abierta_ahora && t.productos <= resumen.maximo_abierta;
    return (
        <Marco titulo="Autorizar el ajuste en la caja" subtitulo="Paso 2 de 2. Esto sí cambia la existencia."
            icono={PackageCheck} tono="brand" ocupado={ocupado} onCerrar={onCerrar}
            onEnviar={() => onConfirmar(t, yaMismo)}
            pie={(
                <Button type="submit" tone="success" icon={PackageCheck} loading={ocupado} disabled={ocupado || !t.productos}>
                    {t.productos ? `Autorizar ${productos(t.productos)}` : 'Nada por autorizar'}
                </Button>
            )}>
            {cambio && <Notice variant="warning">Los totales cambiaron mientras los veías. Estos son los nuevos: revísalos y autoriza de nuevo.</Notice>}
            <Totales t={t} dinero={vale} />
            <Cuando resumen={resumen} cuantos={t.productos} ahora={ahora} onAhora={setAhora} />
        </Marco>
    );
}

/** El primer producto de un inventario inicial: se carga uno solo. */
export function AutorizarPrimero({ mov, ocupado, onCerrar, onConfirmar }) {
    const [m] = useState(mov);
    return (
        <Marco titulo="Cargar el primer producto" subtitulo="Esto sí cambia la existencia."
            icono={PackageCheck} tono="brand" ocupado={ocupado} onCerrar={onCerrar} onEnviar={() => onConfirmar(m.id)}
            pie={<Button type="submit" tone="success" icon={PackageCheck} loading={ocupado} disabled={ocupado}>Cargar este producto</Button>}>
            <ListaCorta lista={[m]} />
            <p className="text-body-sm text-content-2">Empieza en cerca de un minuto. Después míralo en la caja y confírmalo aquí. El resto espera.</p>
        </Marco>
    );
}

/** Alguien lo vio en la caja. Queda quién lo confirmó. */
export function ConfirmarPrimero({ mov, diferencias = [], ocupado, onCerrar, onConfirmar }) {
    const [m] = useState(mov);
    const [visto, setVisto] = useState(false);
    return (
        <Marco titulo="Confirmar el primer producto" subtitulo="Queda guardado quién lo confirmó."
            icono={PackageCheck} tono="brand" ocupado={ocupado} onCerrar={onCerrar} onEnviar={() => { if (visto) onConfirmar(m.id); }}
            pie={<Button type="submit" tone="success" icon={PackageCheck} loading={ocupado} disabled={ocupado || !visto}>Confirmar</Button>}>
            <ListaCorta lista={[m]} />
            {diferencias.length > 0 && (
                <Notice variant="warning">
                    <span className="block font-bold">Al comparar no quedó igual</span>
                    {diferencias.map((d) => <span key={d} className="block tabular-nums">{d}</span>)}
                </Notice>
            )}
            <Checkbox className={CASILLA} checked={visto} onChange={setVisto} label="Lo vi en la caja y está bien"
                description="La existencia, el lote y el vencimiento son éstos." />
            <p className="text-body-sm text-content-2">Si algo no es igual, no confirmes. Revierte ese producto y avisa a Soporte.</p>
        </Marco>
    );
}

/** Reintentar un producto. El que quedó por revisar exige confirmar que se miró. */
export function ReintentarProducto({ mov, resumen, ocupado, onCerrar, onConfirmar }) {
    const porRevisar = mov.estado === 'INCIERTO';
    const [revisado, setRevisado] = useState(false);
    const falta = totalesDe([mov], { soloFalta: true });
    return (
        <Marco titulo={mov.sentido === 'REVERSO' ? 'Reintentar la reversión' : 'Reintentar el producto'} subtitulo="Lo que ya se aplicó no se repite."
            icono={RotateCcw} tono={porRevisar ? 'warning' : 'brand'} ocupado={ocupado} onCerrar={onCerrar}
            onEnviar={() => { if (!porRevisar || revisado) onConfirmar(revisado); }}
            pie={(
                <Button type="submit" icon={RotateCcw} loading={ocupado} disabled={ocupado || (porRevisar && !revisado)}>Reintentar</Button>
            )}>
            <ListaCorta lista={[mov]} conEstado />
            {mov.error && <p className="text-body-sm text-content-2">{mov.error}</p>}
            <p className="text-body-sm text-content-2">
                Falta aplicar: entran <strong className="tabular-nums">{unidades(falta.entran)}</strong> y salen <strong className="tabular-nums">{unidades(falta.salen)}</strong>.
                {esperaElCierre(resumen, mov) ? ' Se aplica cuando cierre la sucursal.' : ' Se aplica en cerca de un minuto.'}
            </p>
            {porRevisar && (
                <Notice variant="warning">
                    <span className="block mb-2">Puede haberse aplicado una parte. Si reintentas sin revisar, puede entrar o salir dos veces.</span>
                    <Checkbox className={CASILLA} checked={revisado} onChange={setRevisado}
                        label="Ya revisé los movimientos de este producto y lo que falta no se aplicó" />
                </Notice>
            )}
        </Marco>
    );
}

/** Reintentar juntos los que fallaron. Los que hay que revisar van de uno en uno. */
export function ReintentarTodos({ lista, porRevisar, resumen, ocupado, avance, onCerrar, onConfirmar }) {
    const falta = totalesDe(lista, { soloFalta: true });
    return (
        <Marco titulo="Reintentar los que fallaron" subtitulo="Lo que ya se aplicó no se repite."
            icono={RotateCcw} tono="brand" ocupado={ocupado} onCerrar={onCerrar} onEnviar={onConfirmar}
            pie={(
                <Button type="submit" icon={RotateCcw} loading={ocupado} disabled={ocupado || !lista.length}>
                    {ocupado ? `Van ${avance} de ${lista.length}` : `Reintentar ${productos(lista.length)}`}
                </Button>
            )}>
            <Totales t={falta} />
            <p className="text-body-sm text-content-2">
                {resumen.abierta_ahora ? 'Se aplican cuando cierre la sucursal.' : `Empieza en cerca de un minuto y tarda ${cuantoTarda(lista.length, resumen.por_minuto)}.`}
            </p>
            {porRevisar > 0 && (
                <Notice variant="warning">{productos(porRevisar)} por revisar no {porRevisar === 1 ? 'entra' : 'entran'} aquí. Primero revisa sus movimientos y reinténtalo aparte.</Notice>
            )}
        </Marco>
    );
}

/** Cerrar sin aplicar: por conteo (lo que falta) o por productos. */
export function CerrarSinAplicar({ lista, titulo, ocupado, onCerrar, onConfirmar }) {
    const [motivo, setMotivo] = useState('');
    const inciertos = lista.filter((m) => m.estado === 'INCIERTO').length;
    const deAmbas = new Set(lista.map((m) => m.erp_product_id)).size < lista.length;
    const vale = motivoVale(motivo) && lista.length > 0;
    return (
        <Marco titulo={titulo} subtitulo="Lo que falta no se aplica en la caja. Lo ya aplicado se queda."
            icono={XCircle} tono="danger" ocupado={ocupado} onCerrar={onCerrar}
            onEnviar={() => { if (vale) onConfirmar(motivo.trim()); }}
            pie={(
                <Button type="submit" variant="destructive" loading={ocupado} disabled={ocupado || !vale}>
                    Cerrar {productos(lista.length)}
                </Button>
            )}>
            <Totales t={totalesDe(lista, { soloFalta: true })} entra="No entran" sale="No salen" />
            <ListaCorta lista={lista} conEstado={lista.some((m) => m.estado === 'ERROR' || m.estado === 'INCIERTO')} />
            {deAmbas && <p className="text-caption text-content-3">Un producto se cierra completo: también su área de vencidos y su reversión, si las tiene.</p>}
            {inciertos > 0 && (
                <Notice variant="warning">
                    {inciertos === 1 ? 'De uno no se sabe' : `De ${inciertos} no se sabe`} si se aplicó una parte. Revisa sus movimientos y corrígelos a mano. Después no se podrá revertir desde aquí.
                </Notice>
            )}
            <Motivo valor={motivo} onCambiar={setMotivo} ejemplo="Ej. Se volvió a contar y estaba bien" />
        </Marco>
    );
}

/**
 * Revertir lo aplicado: el conteo completo, algunos productos o uno solo.
 * Primero se lee qué se puede y qué no (la base no escribe nada al leer).
 */
export function RevertirAjuste({ leer, resumen, unProducto = null, ocupado, onCerrar, onConfirmar }) {
    const [plan, setPlan] = useState(null);
    const [error, setError] = useState(null);
    const [vuelta, setVuelta] = useState(0);
    const [quitados, setQuitados] = useState(() => new Set());
    const [motivo, setMotivo] = useState('');
    const [ahora, setAhora] = useState(false);
    useEffect(() => {
        let vivo = true;
        leer().then((p) => { if (vivo) { setPlan(p); setError(null); } })
            .catch((e) => { if (vivo) setError(mensajeAmigable(e)); });
        return () => { vivo = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- se lee al abrir y al reintentar, no cuando la pantalla de atrás se refresca
    }, [vuelta]);

    const r = useMemo(() => {
        const lista = plan?.lista ?? [];
        return planDeReversion(lista, new Set(lista.map((p) => p.producto_id).filter((id) => !quitados.has(id))));
    }, [plan, quitados]);
    const vale = !!plan && motivoVale(motivo) && r.marcados.length > 0;
    const yaMismo = ahora && resumen.abierta_ahora && r.marcados.length <= resumen.maximo_abierta;
    const cambiar = (id) => setQuitados((q) => { const n = new Set(q); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    const todos = r.marcados.length === r.puede.length;

    return (
        <Marco titulo={unProducto ? 'Revertir el producto' : 'Revertir el ajuste'}
            subtitulo="Se hace el movimiento contrario en la caja. Una sola vez por producto."
            icono={Undo2} tono="danger" ocupado={ocupado} onCerrar={onCerrar}
            onEnviar={() => { if (vale) onConfirmar({ motivo: motivo.trim(), productos: r.ids, aunqueAbierta: yaMismo }); }}
            pie={(
                <Button type="submit" variant="destructive" icon={Undo2} loading={ocupado} disabled={ocupado || !vale}>
                    {r.marcados.length ? `Revertir ${productos(r.marcados.length)}` : 'Revertir'}
                </Button>
            )}>
            {error ? (
                <Notice variant="danger" action={<Button size="sm" variant="secondary" onClick={() => { setError(null); setVuelta((v) => v + 1); }}>Leer de nuevo</Button>}>{error}</Notice>
            ) : !plan ? (
                <SkeletonText lines={5} className="w-full" />
            ) : (
                <>
                    {r.puede.length === 0 ? (
                        <Notice variant="info">No hay nada que se pueda revertir.</Notice>
                    ) : (
                        <>
                            <Totales t={r.totales} />
                            <Cuando resumen={resumen} cuantos={r.marcados.length} ahora={ahora} onAhora={setAhora} />
                            <Motivo valor={motivo} onCambiar={setMotivo} ejemplo="Ej. Se contó en el estante equivocado" />
                            <p className="text-caption text-content-3">Los precios que fijó este conteo quedan por confirmar.</p>
                        </>
                    )}
                    {r.noPuede.length > 0 && (
                        <section aria-label="No se pueden revertir" className="flex flex-col gap-2">
                            <h4 className="text-body-sm font-bold text-content">No se {r.noPuede.length === 1 ? 'puede' : 'pueden'} revertir ({r.noPuede.length})</h4>
                            <ul className="flex flex-col gap-2">
                                {r.noPuede.map((p) => (
                                    <li key={`${p.producto_id}|${p.vencidos}`} className="rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                                        <p className="text-body font-bold text-content">{p.producto ?? `Producto ${p.producto_id}`}{p.vencidos ? ' · vencidos' : ''}</p>
                                        <p className="text-caption text-content-2">{p.porque}</p>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                    {r.puede.length > 0 && (
                        <section aria-label="Productos a revertir" className="flex flex-col gap-2">
                            {!unProducto && r.puede.length > 1 && (
                                <Checkbox className={CASILLA} checked={todos} indeterminate={!todos && r.marcados.length > 0}
                                    onChange={() => setQuitados(todos ? new Set(r.puede.map((p) => p.producto_id)) : new Set())}
                                    label={`Todos (${r.puede.length})`} />
                            )}
                            <ul className="flex flex-col gap-2">
                                {r.puede.map((p) => {
                                    const nombre = `${p.producto ?? `Producto ${p.producto_id}`}${p.vencidos ? ' · vencidos' : ''}`;
                                    return (
                                        <li key={`${p.producto_id}|${p.vencidos}`} className="flex flex-col gap-1 rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                                            {!unProducto && r.puede.length > 1
                                                ? <Checkbox className={CASILLA} checked={!quitados.has(p.producto_id)} onChange={() => cambiar(p.producto_id)} label={nombre} />
                                                : <p className="text-body font-bold text-content">{nombre}</p>}
                                            <LineasDelAjuste mov={p} />
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    )}
                </>
            )}
        </Marco>
    );
}
