// Revisar y aprobar un conteo (2026-12-23). A la izquierda lo que hay que
// atender; a la derecha, lo que se hace con lo elegido: recontar o poner el
// motivo. Todo con el teclado: flechas, Enter entra, Enter guarda y pasa solo
// al que sigue. Gemela de `apps/mobile/app/conteo/revision.js`.
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, ChevronLeft, ClipboardCheck, Clock, ShieldCheck } from 'lucide-react';
import GlassViewLayout from '../../components/GlassViewLayout';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import ConfirmModal from '../../components/common/ConfirmModal';
import LiquidTooltip from '../../components/common/LiquidTooltip';
import Notice from '../../components/common/Notice';
import PromptModal from '../../components/common/PromptModal';
import { EmptyState, LoadingState } from '../../components/common/StateViews';
import AtenderRenglon from './AtenderRenglon';
import VencidosPorApartar from './VencidosPorApartar';
import { useAuth } from '@nucleo/context/AuthContext';
import { useRevisionDeConteo } from '@nucleo/hooks/useRevisionDeConteo';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatQty } from '@nucleo/utils/formatNumber';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { PORQUE_NO_APRUEBA, TAREA, conSigno, esVencido, esperandoVentas, loteDelRenglon } from '@nucleo/utils/revisionConteo';

const AjusteAntesDeAprobar = lazy(() => import('./AjusteAntesDeAprobar'));
const TONO = { RECONTAR: 'warning', A_MEDIAS: 'warning', MOTIVO: 'neutral' };

function Fila({ f, i, activa, marcada, conMarca, onElegir, onMarcar }) {
    return (
        <li id={`fila-${i}`} role="option" aria-selected={activa} onClick={() => onElegir(i)}
            className={`scroll-mt-28 scroll-mb-10 flex items-center gap-3 min-h-[var(--tap-min)] px-3 py-2.5 rounded-xl cursor-pointer ${activa ? 'bg-brand/10 group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-brand' : 'hover:bg-surface-card-hover'}`}>
            {conMarca && (
                <span className="w-6 shrink-0 flex justify-center">
                    {f.tarea === 'MOTIVO' && (
                        <button type="button" role="checkbox" aria-checked={marcada} tabIndex={-1} aria-label={`Elegir ${f.producto}`} onClick={(e) => { e.stopPropagation(); onMarcar(f); }}
                            className={`w-5 h-5 rounded-md border flex items-center justify-center active:scale-[0.97] ${marcada ? 'bg-brand border-brand text-white' : 'border-border-input bg-surface-input'}`}>
                            {marcada && <Check size={14} strokeWidth={3} />}
                        </button>
                    )}
                </span>
            )}
            <span className="flex-1 min-w-0">
                <span className="block text-body font-bold text-content line-clamp-2">{f.producto}</span>
                <span className="block text-label text-content-3">{loteDelRenglon(f)}</span>
            </span>
            {esVencido(f) && <Badge size="sm" variant="danger" uppercase={false}>Vencido</Badge>}
            {f.tarea === 'MOTIVO'
                ? <span className={`text-body-xl font-black tabular-nums ${f.diferencia < 0 ? 'text-danger-text' : 'text-success-text'}`}>{conSigno(f.diferencia)}</span>
                : <Badge size="sm" variant={TONO[f.tarea]} uppercase={false}>{TAREA[f.tarea].rotulo}</Badge>}
        </li>
    );
}

export default function RevisionDeConteoView() {
    const { id: conteoId } = useParams();
    const navigate = useNavigate();
    const { hasPermission } = useAuth();
    const { showToast } = useToastStore();
    const { datos, error, filas, falta, listo, cargar, recontar, motivar, cerrarProducto } = useRevisionDeConteo(conteoId);
    const fetchConteoDetalle = useStaffStore((s) => s.fetchConteoDetalle);
    const aprobarConteo = useStaffStore((s) => s.aprobarConteoInventario);
    const puedeAtender = hasPermission('conteo_inventario', 'can_approve') || hasPermission('conteo_inventario_recontar');
    const [conteo, setConteo] = useState(null);
    const [sinConteo, setSinConteo] = useState('');
    const [activaId, setActivaId] = useState(null);
    const [marcadas, setMarcadas] = useState(() => new Set());
    const [aprobando, setAprobando] = useState(false);
    const [cerrar, setCerrar] = useState(null);
    const [ocupado, setOcupado] = useState(false);
    const listaRef = useRef(null);
    const cabezaRef = useRef(null);

    const leerConteo = useCallback(() => fetchConteoDetalle(conteoId).then((c) => { setConteo(c); setSinConteo(''); }).catch((e) => setSinConteo(mensajeAmigable(e))), [conteoId, fetchConteoDetalle]);
    useEffect(() => { leerConteo(); }, [leerConteo]);

    const activa = Math.max(0, filas.findIndex((f) => f.item_id === activaId));
    const actual = filas[activa] ?? null;
    // Lo marcado que ya se atendió no cuenta.
    const elegidas = useMemo(() => filas.filter((f) => f.tarea === 'MOTIVO' && marcadas.has(f.item_id)), [filas, marcadas]);
    const conMarca = puedeAtender && filas.filter((f) => f.tarea === 'MOTIVO').length > 1;
    const paraAtender = elegidas.length ? elegidas : actual ? [actual] : [];

    const alPanel = () => requestAnimationFrame(() => document.querySelector('[data-panel] [data-primero]')?.focus());
    const aLaLista = useCallback(() => requestAnimationFrame(() => listaRef.current?.focus({ preventScroll: true })), []);
    const hayFilas = filas.length > 0;
    // Al quedar vacía se vuelve arriba: ahí está «Aprobar».
    useEffect(() => { if (hayFilas) aLaLista(); else cabezaRef.current?.scrollIntoView({ block: 'end' }); }, [hayFilas, aLaLista]);
    const mover = (i) => { setActivaId(filas[i].item_id); document.getElementById(`fila-${i}`)?.scrollIntoView({ block: 'nearest' }); };
    const marcar = (f) => setMarcadas((x) => { const n = new Set(x); if (!n.delete(f.item_id)) n.add(f.item_id); return n; });
    const enLista = (e) => {
        if (e.target !== listaRef.current) return;
        const paso = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (paso) { e.preventDefault(); mover((activa + paso + filas.length) % filas.length); } else if (e.key === ' ' && conMarca && actual?.tarea === 'MOTIVO') { e.preventDefault(); marcar(actual); } else if (e.key === 'Enter') { e.preventDefault(); alPanel(); }
    };

    // Al guardar, lo atendido sale de la lista y queda elegido el que sigue.
    const hecho = (hechas) => {
        const ids = new Set(hechas.map((f) => f.item_id));
        const sigue = filas.slice(activa).find((f) => !ids.has(f.item_id)) ?? filas.find((f) => !ids.has(f.item_id));
        setActivaId(sigue?.item_id ?? null);
        setMarcadas(new Set());
    };
    const guardarRecuento = async (fila, partes, nota) => {
        const r = await recontar(fila, partes, nota);
        if (r.error) return r;
        const d = r.datos?.diferencia;
        showToast('Recuento guardado', r.datos?.por_recontar ? 'Se volvió a mover. Hay que recontarlo otra vez.' : d ? `Diferencia: ${conSigno(d)}` : 'Cuadra.', r.datos?.por_recontar ? 'warning' : 'success');
        // Arriba quedan los otros lotes de ese producto: se siguen de una vez.
        setActivaId(null); setMarcadas(new Set()); alPanel();
        return r;
    };
    const guardarMotivo = async (hechas, motivo, nota) => {
        const r = await motivar(hechas, motivo, nota);
        if (r.error) return r;
        showToast('Motivo guardado', hechas.length === 1 ? hechas[0].producto : `${hechas.length} productos`, 'success');
        hecho(hechas); alPanel();
        return r;
    };
    const confirmarCierre = async () => {
        setOcupado(true);
        const r = await cerrarProducto(cerrar);
        setOcupado(false); setCerrar(null);
        if (r.error) showToast('No se pudo cerrar', r.error, 'error'); else { showToast('Producto cerrado', cerrar.producto, 'success'); hecho([cerrar]); }
        aLaLista();
    };
    const aprobar = async (nota) => {
        setOcupado(true);
        try {
            await aprobarConteo(conteoId, nota);
            showToast('Conteo aprobado', conteo?.aplica_en_caja ? 'Falta autorizar lo que va a la caja.' : 'Queda cerrado y firmado', 'success');
            navigate(`/conteo-inventario/${conteoId}`);
        } catch (e) {
            showToast('No se aprobó', mensajeAmigable(e), 'error');
            cargar();
        }
        setOcupado(false); setAprobando(false);
    };

    const enRevision = datos?.estado === 'FINALIZADO';
    const noAprueba = enRevision ? PORQUE_NO_APRUEBA[datos?.no_aprueba_porque] : null;

    return (
        <GlassViewLayout icon={ClipboardCheck} title="Revisar el conteo">
            <div className="px-2 py-4 pb-28 md:p-6 lg:p-8 space-y-4">
                {!datos ? (
                    error ? <div className="space-y-3"><Notice variant="danger">{error}</Notice><Button variant="secondary" onClick={cargar}>Intentar de nuevo</Button></div> : <LoadingState label="Cargando el conteo" />
                ) : (<>
                    <header ref={cabezaRef} data-surface="card" className="px-4 py-3 space-y-3">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <Button variant="ghost" icon={ChevronLeft} onClick={() => navigate(`/conteo-inventario/${conteoId}`)}>Volver</Button>
                            <div className="flex-1 min-w-0">
                                <h2 className="text-body-xl font-black text-content truncate">{conteo?.branches?.name ?? 'Conteo'}</h2>
                                <p className="text-label text-content-3 tabular-nums">{!enRevision ? 'Este conteo no está por aprobar.' : filas.length ? `${formatQty(filas.length)} por atender` : listo ? 'Listo para aprobar' : 'Todavía no se puede aprobar'}</p>
                            </div>
                            <div className="flex -space-x-2">
                                {(datos.personas ?? []).slice(0, 6).map((p) => (
                                    <LiquidTooltip key={p.id} content={`${shortEmployeeName(p.nombre)}: ${formatQty(p.contados)} contados`}>
                                        <AvatarConEstado emp={{ id: p.id, name: p.nombre, photo: p.photo_url }} px={36} mostrarChip={false} />
                                    </LiquidTooltip>
                                ))}
                            </div>
                            {enRevision && datos.puede_aprobar && <Button tone="success" icon={ShieldCheck} disabled={!listo || ocupado || !conteo} onClick={() => setAprobando(true)}>Aprobar</Button>}
                        </div>
                        {/* Sin filas, lo que falta es lo principal y va en grande abajo. */}
                        {enRevision && ((hayFilas && falta.length > 0) || noAprueba) && (
                            <ul className="text-body text-content-2 space-y-0.5" aria-label="Falta para aprobar">
                                {hayFilas && falta.map((x) => <li key={x.clave}>{x.texto}</li>)}
                                {noAprueba && <li>{noAprueba}</li>}
                            </ul>
                        )}
                    </header>
                    {error && <Notice variant="danger">{error}</Notice>}
                    {/* Sin leerlo no se sabe si va a la caja: no se aprueba a ciegas. */}
                    {sinConteo && !conteo && <Notice variant="danger" action={<Button size="sm" variant="secondary" onClick={leerConteo}>Intentar de nuevo</Button>}>{`No se pudo leer el conteo, y sin eso no se aprueba. ${sinConteo}`}</Notice>}
                    {enRevision && (hayFilas ? (
                        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] items-start">
                            <section data-surface="card" className="p-3 md:p-4" aria-label="Por atender">
                                <ul ref={listaRef} role="listbox" tabIndex={0} aria-label="Productos por atender" aria-activedescendant={`fila-${activa}`} onKeyDown={enLista}
                                    style={{ outline: 'none' }} className="group space-y-0.5">
                                    {filas.map((f, i) => (
                                        <Fila key={f.item_id} f={f} i={i} activa={i === activa} marcada={marcadas.has(f.item_id)} conMarca={conMarca}
                                            onElegir={(n) => { mover(n); if (puedeAtender) alPanel(); }} onMarcar={marcar} />
                                    ))}
                                </ul>
                                <p className="pt-3 px-3 text-caption text-content-3">{`Flechas para moverte. Enter para atenderlo.${conMarca ? ' Espacio elige varios para el mismo motivo.' : ''}`}</p>
                            </section>
                            {puedeAtender && actual && (
                                <AtenderRenglon key={paraAtender.map((f) => f.item_id).join()} filas={paraAtender} motivos={datos.motivos} pierdeAprobar={datos.puede_aprobar} onRecontar={guardarRecuento} onMotivo={guardarMotivo}
                                    onCerrarProducto={setCerrar} onSalir={aLaLista} />
                            )}
                        </div>
                    ) : (
                        <EmptyState compact icon={falta.length ? Clock : ShieldCheck} title={falta.length ? falta[0].texto : 'Todo revisado'}
                            subtitle={falta.length ? [...falta.slice(1).map((x) => x.texto), esperandoVentas(datos) ? 'Si algo se vendió mientras se contaba, aparecerá aquí para recontarlo.' : null].filter(Boolean).join(' ') : datos.puede_aprobar ? 'Ya puedes aprobarlo.' : 'Falta que otra persona lo apruebe.'} />
                    ))}
                    <VencidosPorApartar conteoId={conteoId} />
                </>)}
            </div>
            <ConfirmModal isOpen={!!cerrar} title="¿Cerrar el producto?" message={`${cerrar?.producto ?? ''}: los lotes que no recontaste quedan en 0.`} confirmText="Dejar en 0 y cerrar" isDestructive isProcessing={ocupado}
                onClose={() => { setCerrar(null); aLaLista(); }} onConfirm={confirmarCierre} />
            {aprobando && conteo?.aplica_en_caja && (
                <Suspense fallback={null}><AjusteAntesDeAprobar open conteoId={conteoId} busy={ocupado} onClose={() => setAprobando(false)} onConfirm={aprobar} /></Suspense>
            )}
            <PromptModal isOpen={aprobando && !!conteo && !conteo.aplica_en_caja} onClose={() => setAprobando(false)} onConfirm={aprobar} title="Aprobar conteo" message="Queda cerrado y firmado."
                placeholder="Nota (opcional)" confirmText="Aprobar" cancelText="Cancelar" isProcessing={ocupado} />
        </GlassViewLayout>
    );
}
