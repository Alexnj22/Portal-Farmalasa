import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, PackageCheck } from 'lucide-react';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
import SegmentedControl from '../../components/common/SegmentedControl';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { SkeletonText } from '../../components/common/StateViews';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { hora12 } from '@nucleo/utils/hora';
import { fechaNumerica } from '@nucleo/utils/fecha';
import {
    GRUPOS, TIPO_DE_HISTORIA, accionesDe, avanceEnCaja, cuantoTarda, dineroDe, esperaElCierre, estadoEnCaja, grupoDe, loQueSeCierra, primeroDelInicial, productos, textoDeDinero, unidades,
} from '@nucleo/utils/ajusteEnCaja';
import LineasDelAjuste from './LineasDelAjuste';
import PasosDelInicial from './PasosDelInicial';
import { AutorizarAjuste, AutorizarPrimero, CerrarSinAplicar, ConfirmarPrimero, ReintentarProducto, ReintentarTodos, RevertirAjuste } from './DialogosDelAjuste';

const cuando = (v) => `${fechaNumerica(v)} · ${hora12(v)}`;
const TANDA = 12;

/** Aprobar y corregir la caja son dos pasos: cuál va y cuál falta. */
function Pasos({ fase }) {
    const segundo = { nada: 'No hay nada que autorizar', autorizar: 'Falta autorizar', aplicando: 'Autorizado, aplicándose', problemas: 'Autorizado, con productos por resolver', listo: 'Terminado' }[fase];
    const hecho = fase === 'listo' || fase === 'nada';
    const paso = (n, titulo, detalle, ok) => (
        <li className="flex items-center gap-2 min-w-0" aria-current={ok ? undefined : 'step'}>
            <span aria-hidden="true" className={`w-7 h-7 shrink-0 rounded-full flex items-center justify-center text-caption font-black border ${ok ? 'bg-success/10 border-success/30 text-success-text' : 'bg-brand/10 border-brand/25 text-brand-text'}`}>
                {ok ? <Check size={14} strokeWidth={3} /> : n}
            </span>
            <span className="min-w-0">
                <span className="block text-body-sm font-bold text-content">{titulo}</span>
                <span className="block text-caption text-content-3">{detalle}</span>
            </span>
        </li>
    );
    return (
        <ol aria-label="Pasos del ajuste" className="flex flex-wrap gap-x-8 gap-y-2">
            {paso(1, 'Conteo aprobado', 'No cambia la caja', true)}
            {paso(2, 'Corregir la caja', segundo, hecho)}
        </ol>
    );
}

/**
 * El ajuste en la caja de un conteo ya aprobado (2026-12-23): se autoriza con
 * los totales a la vista, se sigue el avance y se resuelve lo que falló. Lo
 * aplica `aplicar-conteo-caja` en segundo plano; esto se refresca solo mientras
 * quede algo en cola. Qué se ofrece lo dice `utils/ajusteEnCaja` y lo decide la
 * base.
 */
export default function AjusteEnCaja({ conteoId, puedeReintentar: puede }) {
    const fetchConteoCaja = useStaffStore((s) => s.fetchConteoCaja);
    const fetchResumen = useStaffStore((s) => s.fetchConteoCajaResumen);
    const autorizar = useStaffStore((s) => s.autorizarConteoCaja);
    const autorizarPrimero = useStaffStore((s) => s.autorizarPrimeroDelInicial);
    const confirmarPrimero = useStaffStore((s) => s.confirmarPrimeroDelInicial);
    const comparar = useStaffStore((s) => s.compararInicialConCaja);
    const seguir = useStaffStore((s) => s.seguirInicialConCaja);
    const descartar = useStaffStore((s) => s.descartarConteoCaja);
    const reintentar = useStaffStore((s) => s.reintentarConteoCaja);
    const revertir = useStaffStore((s) => s.revertirConteoCaja);
    const { showToast } = useToastStore();
    const [datos, setDatos] = useState(null); // { movs, resumen }
    const [error, setError] = useState(null);
    const [leyendo, setLeyendo] = useState(false);
    const [dialogo, setDialogo] = useState(null); // { tipo, … }
    const [ocupado, setOcupado] = useState(false);
    const [avanceDeTanda, setAvanceDeTanda] = useState(0);
    const [grupo, setGrupo] = useState('todos');
    const [visibles, setVisibles] = useState(TANDA);
    const vigente = useRef(0);

    const cargar = useCallback(async () => {
        const turno = ++vigente.current;
        setLeyendo(true);
        try {
            const [caja, resumen] = await Promise.all([fetchConteoCaja(conteoId), fetchResumen(conteoId)]);
            if (turno !== vigente.current) return null;
            const nuevo = { movs: caja?.movimientos ?? [], resumen };
            setDatos(nuevo); setError(null);
            return nuevo;
        } catch (e) {
            if (turno === vigente.current) setError(mensajeAmigable(e));
            return null;
        } finally { if (turno === vigente.current) setLeyendo(false); }
    }, [conteoId, fetchConteoCaja, fetchResumen]);
    useEffect(() => { cargar(); }, [cargar]);

    const movs = datos?.movs ?? [];
    const resumen = datos?.resumen;
    const a = avanceEnCaja(movs);
    // Comparando el primero no queda nada en cola, pero el resto está por seguir.
    const enCola = a.cola || primeroDelInicial(resumen?.inicial, movs)?.mirando;
    // Esperando el cierre no hay nada que mirar cada 15 s.
    const espera = esperaElCierre(resumen, movs.find((m) => m.estado === 'PENDIENTE'));
    const pausa = espera && !movs.some((m) => m.estado === 'APLICANDO') ? 60_000 : 15_000;
    useEffect(() => {
        if (!enCola) return undefined;
        // Sólo con la pestaña a la vista (2026-12-21): oculta, nadie mira el resultado.
        const t = setInterval(() => { if (document.visibilityState === 'visible') cargar(); }, pausa);
        return () => clearInterval(t);
    }, [enCola, pausa, cargar]);

    if (!datos) {
        return error
            ? <Notice variant="danger" action={<Button size="sm" variant="secondary" loading={leyendo} disabled={leyendo} onClick={cargar}>Leer de nuevo</Button>}>No se pudo leer el ajuste en la caja. {error}</Notice>
            : <SkeletonText lines={3} className="w-full" />;
    }

    const medidos = resumen.medidos_despues ?? [];
    // Un inventario inicial: el resto no se autoriza hasta confirmar el primero.
    const primero = primeroDelInicial(resumen.inicial, movs);
    const conAcciones = movs.map((m) => ({ m, acc: accionesDe(m, movs, medidos) }));
    const fallidos = conAcciones.filter(({ m, acc }) => m.estado === 'ERROR' && acc.reintentar).map(({ m }) => m);
    const porRevisar = conAcciones.filter(({ m, acc }) => m.estado === 'INCIERTO' && acc.reintentar).length;
    const sinTerminar = loQueSeCierra(movs);
    const conFallo = movs.filter((m) => m.estado === 'ERROR' || m.estado === 'INCIERTO');
    const revertibles = conAcciones.some(({ acc }) => acc.revertir);
    const cuenta = { todos: a.total, problema: a.problema, falta: a.falta, cola: a.cola, hecho: a.hecho, cerrado: a.cerrado };
    const grupos = GRUPOS.filter((g) => cuenta[g.value] > 0).map((g) => ({ value: g.value, label: `${g.label} (${cuenta[g.value]})` }));
    // El grupo elegido se puede vaciar solo mientras se aplica: se vuelve a todos.
    const activo = cuenta[grupo] > 0 ? grupo : 'todos';
    const lista = activo === 'todos' ? conAcciones : conAcciones.filter(({ m }) => grupoDe(m) === activo);
    const pct = a.mandados ? Math.round((a.terminados / a.mandados) * 100) : 0;

    const abrir = (d) => setDialogo(d);
    const cerrar = () => { setDialogo(null); setAvanceDeTanda(0); };
    /** Corre una acción, vuelve a leer y avisa. Con error, dice cuál y relee igual. */
    const hacer = async (accion, titulo, detalle = 'Queda en el historial del ajuste') => {
        setOcupado(true);
        try {
            const r = await accion();
            const espera = r && r.empieza_ya === false;
            showToast(titulo, espera ? 'Empieza cuando cierre la sucursal' : detalle, 'success');
            await cargar();
            cerrar();
        } catch (e) {
            const nuevo = await cargar();
            // Los números cambiaron: el diálogo sigue abierto con los nuevos.
            if (e?.codigo === 'TOTAL_CAMBIO' && nuevo?.resumen?.por_autorizar?.productos) { setDialogo({ tipo: 'autorizar', cambio: vigente.current }); return; }
            // Pasó a «por revisar» mientras se veía: se pide la confirmación.
            if (e?.codigo === 'REVISA_ANTES_DE_REINTENTAR' && nuevo) {
                const m = nuevo.movs.find((x) => x.id === dialogo?.id);
                if (m?.estado === 'INCIERTO' && dialogo?.tipo === 'reintentar') { showToast('Revisa antes de reintentar', mensajeAmigable(e), 'error'); return; }
            }
            showToast('No se hizo', mensajeAmigable(e), 'error');
            // Con lo escrito a medias (un motivo) el diálogo se queda.
            if (['YA_SE_REVIRTIO', 'NO_SE_PUEDE_REINTENTAR', 'NADA_POR_APLICAR', 'NADA_POR_REVERTIR', 'HAY_UN_CONTEO_MAS_NUEVO', 'CAMBIO_EL_PRIMER_PRODUCTO', 'YA_HAY_UN_PRIMER_PRODUCTO', 'NO_HAY_QUE_CONFIRMAR'].includes(e?.codigo)) cerrar();
        } finally { setOcupado(false); }
    };
    // De a uno: la base pide una autorización por producto. El que no se pueda
    // no frena a los demás, y se dice cuántos quedaron.
    const reintentarTodos = async () => {
        setOcupado(true);
        let bien = 0; let ultimo = null;
        for (const m of fallidos) {
            try { await reintentar(m.id); bien += 1; setAvanceDeTanda(bien); } catch (e) { ultimo = e; }
        }
        await cargar();
        setOcupado(false); cerrar();
        if (ultimo) showToast(`${bien} de ${fallidos.length} se reintentan`, mensajeAmigable(ultimo), 'error');
        else showToast('Reintentando', productos(bien), 'success');
    };

    const elegido = dialogo?.id ? movs.find((m) => m.id === dialogo.id) : null;
    const aCerrar = dialogo?.tipo === 'cerrar' ? loQueSeCierra(movs, dialogo.ids) : [];
    const t = resumen.por_autorizar;
    const dinero = dineroDe(movs.filter((m) => m.estado === 'POR_AUTORIZAR'));

    return (
        <section aria-label="Ajuste en la caja" className="flex flex-col gap-3">
            <Pasos fase={a.fase} />
            {error && (
                <Notice variant="warning" action={<Button size="sm" variant="secondary" loading={leyendo} disabled={leyendo} onClick={cargar}>Leer de nuevo</Button>}>
                    No se pudo actualizar. Lo de abajo puede estar atrasado.
                </Notice>
            )}

            {a.falta > 0 && (
                <Notice variant="warning" icon={PackageCheck}>
                    <span className="block font-bold">{productos(t.productos)} por autorizar. La caja todavía no cambió.</span>
                    <span className="block tabular-nums">Entran {unidades(t.entran)} y salen {unidades(t.salen)}.</span>
                    {dinero && <span className="block tabular-nums">{textoDeDinero(dinero)}</span>}
                    {!puede && <span className="block">Lo autoriza quien aprueba los conteos.</span>}
                </Notice>
            )}
            {resumen.inicial && (
                <PasosDelInicial inicial={resumen.inicial} primero={primero} puede={puede} ocupado={ocupado}
                    onAutorizar={() => abrir({ tipo: 'primero', mov: primero.mov })} onConfirmar={() => abrir({ tipo: 'confirmar', mov: primero.mov })}
                    onSeguir={() => hacer(() => seguir(conteoId), 'Quedó igual en la caja', 'La carga sigue con los demás')}
                    onComparar={() => hacer(() => comparar(conteoId), 'Se comparó con la caja', 'No se corrigió nada')} />
            )}
            {medidos.length > 0 && (
                <Notice variant="warning" action={puede && (
                    <Button size="sm" variant="secondary" onClick={() => abrir({ tipo: 'cerrar', ids: medidos, titulo: 'Cerrar los que ya se contaron de nuevo' })}>
                        Cerrar {medidos.length === 1 ? 'ese producto' : `esos ${medidos.length}`}
                    </Button>
                )}>
                    Otro conteo más nuevo ya midió {productos(medidos.length)}. {medidos.length === 1 ? 'Ciérralo' : 'Ciérralos'} sin aplicar{a.falta ? ' para poder autorizar el resto' : ''}.
                </Notice>
            )}
            {a.mandados > 0 && (
                <div className="flex flex-col gap-1.5" aria-live="polite">
                    <p className="text-body-sm text-content-2">
                        <strong className="tabular-nums text-content">{a.terminados} de {a.mandados}</strong> productos procesados.
                        {enCola > 0 && (espera
                            ? ' La sucursal está abierta. Lo que falta sigue cuando cierre.'
                            : ` Termina en ${cuantoTarda(enCola, resumen.por_minuto)}. Sigue solo aunque cierres esta pantalla.`)}
                        {!enCola && a.problema > 0 && ` ${productos(a.problema)} ${a.problema === 1 ? 'necesita' : 'necesitan'} que ${a.problema === 1 ? 'lo' : 'los'} revises.`}
                    </p>
                    <div className="h-2 rounded-full bg-content-3/20 overflow-hidden"
                        role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Avance del ajuste">
                        <div className="h-full rounded-full bg-brand transition-[width] duration-[var(--dur-slow)] motion-reduce:transition-none" style={{ width: `${pct}%` }} />
                    </div>
                </div>
            )}
            {a.fase === 'nada' && <Notice variant="success">No hay diferencias. La existencia ya estaba como se contó.</Notice>}
            {a.fase === 'listo' && a.hecho > 0 && !a.revertidos && !a.cerrado && (
                <Notice variant="success">La existencia quedó como se contó. Abajo está lo que entró y salió de cada lote.</Notice>
            )}

            {puede && movs.length > 0 && (
                <div className="flex flex-wrap gap-2">
                    {a.falta > 0 && !primero && (
                        <Button tone="success" icon={PackageCheck} disabled={medidos.length > 0} onClick={() => abrir({ tipo: 'autorizar' })}>
                            Autorizar {productos(t.productos)}
                        </Button>
                    )}
                    {fallidos.length > 1 && <Button variant="secondary" onClick={() => abrir({ tipo: 'reintentarTodos' })}>Reintentar los que fallaron</Button>}
                    {sinTerminar.length > 0 && <Button variant="secondary" onClick={() => abrir({ tipo: 'cerrar', ids: null, titulo: 'Cerrar lo que falta' })}>Cerrar lo que falta</Button>}
                    {conFallo.length > 1 && (
                        <Button variant="secondary" onClick={() => abrir({ tipo: 'cerrar', ids: conFallo.map((m) => m.erp_product_id), titulo: 'Cerrar los que tienen problema' })}>
                            Cerrar los que tienen problema
                        </Button>
                    )}
                    {revertibles && <Button variant="ghost" tone="danger" onClick={() => abrir({ tipo: 'revertir' })}>Revertir el ajuste</Button>}
                </div>
            )}

            {grupos.length > 2 && (
                <div><SegmentedControl size="sm" label="Qué productos ver" options={grupos} value={activo} onChange={(v) => { setGrupo(v); setVisibles(TANDA); }} /></div>
            )}
            {movs.length > 0 && (
                <ul className="flex flex-col gap-2" aria-label="Productos del ajuste">
                    {lista.slice(0, visibles).map(({ m, acc }) => {
                        const nombre = m.producto ?? `Producto ${m.erp_product_id}`;
                        const e = estadoEnCaja(m);
                        const problema = grupoDe(m) === 'problema';
                        return (
                            <li key={m.id} className="flex flex-col gap-1.5 rounded-lg border border-border-card bg-surface-card-hover px-3 py-2">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-body font-bold text-content">{nombre}</span>
                                    {m.is_vencidos && <Badge variant="neutral" size="sm" uppercase={false}>Área de vencidos</Badge>}
                                    <Badge variant={e.variant} size="sm" uppercase={false}>{e.label}</Badge>
                                    {m.estado === 'HECHO' && m.updated_at && (
                                        <span className="text-micro text-content-3 tabular-nums">{cuando(m.updated_at)}</span>
                                    )}
                                </div>
                                <LineasDelAjuste mov={m} conEstado={problema || m.estado === 'DESCARTADO'} />
                                {acc.aviso && <p className="text-caption font-semibold text-warning-text">{acc.aviso}</p>}
                                {problema && m.error && <p className="text-caption text-content-2">{m.error}</p>}
                                {puede && (acc.reintentar || acc.cerrar || acc.revertir) && (
                                    <div className="flex flex-wrap gap-2">
                                        {acc.reintentar && <Button size="sm" variant="secondary" aria-label={`Reintentar ${nombre}`} onClick={() => abrir({ tipo: 'reintentar', id: m.id })}>Reintentar</Button>}
                                        {acc.cerrar && <Button size="sm" variant="ghost" aria-label={`Cerrar sin aplicar ${nombre}`} onClick={() => abrir({ tipo: 'cerrar', ids: [m.erp_product_id], titulo: 'Cerrar el producto sin aplicar' })}>Cerrar sin aplicar</Button>}
                                        {acc.revertir && <Button size="sm" variant="ghost" aria-label={`Revertir ${nombre}`} onClick={() => abrir({ tipo: 'revertir', producto: m.erp_product_id })}>Revertir</Button>}
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
            {lista.length > visibles && (
                <div>
                    <Button size="sm" variant="ghost" onClick={() => setVisibles((v) => v + 50)}>
                        Ver más ({lista.length - visibles})
                    </Button>
                </div>
            )}

            {(resumen.historia ?? []).length > 0 && (
                <section aria-label="Historial del ajuste" className="flex flex-col gap-2">
                    <h4 className="text-body-sm font-bold text-content">Historial</h4>
                    <ul className="flex flex-col gap-2">
                        {resumen.historia.map((h, i) => (
                            <li key={`${h.at}-${i}`} className="flex items-start gap-2 text-caption text-content-2">
                                <AvatarConEstado emp={{ id: h.por?.id, name: h.por?.nombre }} px={28} marco="" />
                                <span className="min-w-0">
                                    <span className="block"><strong className="text-content">{shortEmployeeName({ nombre_corto: h.por?.nombre })}</strong> · {TIPO_DE_HISTORIA[h.tipo] ?? h.tipo} {productos(h.productos)}</span>
                                    <span className="block tabular-nums text-content-3">
                                        {cuando(h.at)} · {h.tipo === 'DESCARTAR' ? 'no entraron' : 'entran'} {h.entran} · {h.tipo === 'DESCARTAR' ? 'no salieron' : 'salen'} {h.salen}
                                    </span>
                                    {h.motivo && <span className="block">{h.motivo}</span>}
                                </span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {dialogo?.tipo === 'autorizar' && t.productos > 0 && (
                <AutorizarAjuste key={dialogo.cambio ?? 0} resumen={resumen} dinero={dinero} cambio={!!dialogo.cambio} ocupado={ocupado} onCerrar={cerrar}
                    onConfirmar={(tot, ahora) => hacer(() => autorizar(conteoId, tot, ahora), 'Ajuste autorizado')} />
            )}
            {dialogo?.tipo === 'primero' && (
                <AutorizarPrimero mov={dialogo.mov} ocupado={ocupado} onCerrar={cerrar}
                    onConfirmar={(id) => hacer(() => autorizarPrimero(conteoId, id), 'Primer producto autorizado')} />
            )}
            {dialogo?.tipo === 'confirmar' && (
                <ConfirmarPrimero mov={dialogo.mov} diferencias={primero?.detalles} ocupado={ocupado} onCerrar={cerrar}
                    onConfirmar={(id) => hacer(() => confirmarPrimero(conteoId, id), 'Primer producto confirmado', 'Ya puedes autorizar el resto')} />
            )}
            {dialogo?.tipo === 'reintentar' && elegido && (
                <ReintentarProducto mov={elegido} resumen={resumen} ocupado={ocupado} onCerrar={cerrar}
                    onConfirmar={(revisado) => hacer(() => reintentar(elegido.id, revisado), 'Se reintenta')} />
            )}
            {dialogo?.tipo === 'reintentarTodos' && (
                <ReintentarTodos lista={fallidos} porRevisar={porRevisar} resumen={resumen} ocupado={ocupado} avance={avanceDeTanda}
                    onCerrar={cerrar} onConfirmar={reintentarTodos} />
            )}
            {dialogo?.tipo === 'cerrar' && (
                <CerrarSinAplicar lista={aCerrar} titulo={dialogo.titulo} ocupado={ocupado} onCerrar={cerrar}
                    onConfirmar={(motivo) => hacer(() => descartar(conteoId, motivo, dialogo.ids), 'Cerrado sin aplicar')} />
            )}
            {dialogo?.tipo === 'revertir' && (
                <RevertirAjuste resumen={resumen} unProducto={dialogo.producto ?? null} ocupado={ocupado} onCerrar={cerrar}
                    leer={() => revertir(conteoId, { productos: dialogo.producto ? [dialogo.producto] : null })}
                    onConfirmar={(p) => hacer(() => revertir(conteoId, p), 'Reversión autorizada')} />
            )}
        </section>
    );
}
