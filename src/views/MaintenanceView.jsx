import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Wrench, Clock, Lock, Unlock } from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar from '../components/common/ViewTabBar';
import Notice from '../components/common/Notice';
import Badge from '../components/common/Badge';
import Switch from '../components/common/Switch';
import LiquidSelect from '../components/common/LiquidSelect';
import PortalInput from '../components/common/PortalInput';
import Button from '../components/common/Button';
import ConfirmModal from '../components/common/ConfirmModal';
import { EmptyState, LoadingState } from '../components/common/StateViews';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import { MODULE_INFO } from '../components/common/catalogos/permisos';
import { smartFilter } from '@nucleo/utils/searchUtils';
import { fetchLockableModules, lockModule, unlockModule } from '@nucleo/data/moduleLocks';
import { fetchTrasladoSwitch, setTrasladoSwitch } from '@nucleo/data/trasladoSwitch';
import { fetchCobroPorSucursal, setCobroEncendido } from '@nucleo/data/cobroInterruptor';
import AvisoDelPortal from '../components/mantenimiento/AvisoDelPortal';
import PosDeTarjeta from '../components/mantenimiento/PosDeTarjeta';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { hora12 } from '@nucleo/utils/hora';
import { HORAS_DE_CANDADO, horasDelCandado, rotuloDeInterruptor, tiempoRestante, faltaParaCobrar, detalleDeCobro } from '@nucleo/utils/mantenimiento';

/**
 * Sistema › Mantenimiento — poner un módulo en solo lectura para el resto.
 *
 * Lista TODOS los módulos bloqueables con un switch cada uno; al encenderlo el
 * candado queda puesto y la fila revela sus dos cuadros (motivo y duración), que
 * son el estado del candado y se editan en vivo. Sin botón de "poner en
 * mantenimiento" ni modal: el switch ES la acción.
 *
 * Los nombres y las descripciones salen del registro de Permisos
 * (constants/permissionModules.js), no de las etiquetas del menú: ahí
 * `staff_list` es "Listado" y acá tiene que decir "Listado de personal".
 */

// El servidor acota a [1, 24] igual (LEAST/GREATEST en lock_module); esto es para
// no escribir el número a mano.
const HORAS = HORAS_DE_CANDADO;   // núcleo (`mantenimiento`), las mismas de la app

const info = (key) => MODULE_INFO[key] || { label: key, desc: '', group: 'Otros' };

// Los interruptores de mercadería, su rótulo, lo que falta del candado y sus
// horas: `mantenimiento` (núcleo, lo mismo de la app).
const rotulo = rotuloDeInterruptor;
const hora = (iso) => hora12(iso);
const restante = tiempoRestante;
const horasDe = horasDelCandado;

export default function MaintenanceView() {
    const { moduleLocks, refreshModuleLocks, rolePerms, isModuleLocked } = useAuth();

    const [bloqueables, setBloqueables] = useState([]);
    const [cargando,    setCargando]    = useState(true);
    const [busy,        setBusy]        = useState(null);   // module_key en vuelo
    const [aLiberar,    setALiberar]    = useState(null);
    const [buscar,      setBuscar]      = useState('');

    // Motivo mientras se escribe; se guarda al salir del campo o con Enter.
    const [motivoDraft, setMotivoDraft] = useState({});
    const motivoRef = useRef({});

    // Un tick por minuto para que el "faltan 28 min" no quede congelado.
    const [, setTick] = useState(0);
    useEffect(() => {
        const t = setInterval(() => setTick(n => n + 1), 60000);
        return () => clearInterval(t);
    }, []);

    useEffect(() => {
        let vivo = true;
        fetchLockableModules().then(({ data, error }) => {
            if (!vivo) return;
            if (error) useToastStore.getState().showToast('Mantenimiento', mensajeAmigable(error), 'error');
            setBloqueables((data || []).map(m => m.module_key));
            setCargando(false);
        });
        return () => { vivo = false; };
    }, []);

    // ── Pausa del traslado de pedidos ────────────────────────────────────────
    // Va acá y no en el candado de módulos porque frena OTRA cosa: el candado
    // detiene personas, esto detiene el movimiento automático de mercadería.
    const [traslado,     setTraslado]     = useState([]);
    const [trasladoBusy, setTrasladoBusy] = useState(null);

    const recargarTraslado = useCallback(() => (
        fetchTrasladoSwitch().then(({ data, error }) => {
            if (error) useToastStore.getState().showToast('Traslados', mensajeAmigable(error), 'error');
            else setTraslado(data || []);
        })
    ), []);
    useEffect(() => { recargarTraslado(); }, [recargarTraslado]);

    const alternarTraslado = useCallback(async (accion, pausar) => {
        setTrasladoBusy(accion);
        const { error } = await setTrasladoSwitch(accion, pausar, null);
        if (error) useToastStore.getState().showToast('Traslados', mensajeAmigable(error), 'error');
        else {
            useToastStore.getState().showToast(
                pausar ? 'Movimiento en pausa' : 'Movimiento reanudado',
                pausar ? rotulo(accion).pausa : rotulo(accion).reanuda,
                pausar ? 'warning' : 'success',
            );
            await recargarTraslado();
        }
        setTrasladoBusy(null);
    }, [recargarTraslado]);

    const envioPausado = traslado.find(t => t.accion === 'enviar')?.pausado ?? false;

    // ── El cobro desde el portal, por sucursal (2026-12-11) ──────────────────
    // Encender pide confirmar: desde ese momento la caja cobra desde el portal.
    const [cobro, setCobro] = useState([]);
    const [cobroBusy, setCobroBusy] = useState(null);
    const [porEncender, setPorEncender] = useState(null);
    const recargarCobro = useCallback(() => fetchCobroPorSucursal().then(({ sucursales, error }) => {
        if (error) useToastStore.getState().showToast('Cobro', mensajeAmigable(error), 'error');
        else setCobro(sucursales);
    }), []);
    useEffect(() => { recargarCobro(); }, [recargarCobro]);
    const cambiarCobro = useCallback(async (s, encender) => {
        setCobroBusy(s.branch_id); setPorEncender(null);
        const { error } = await setCobroEncendido(s.branch_id, encender, null);
        if (error) useToastStore.getState().showToast('Cobro', mensajeAmigable(error), 'error');
        else useToastStore.getState().showToast(s.sucursal, encender ? 'Ya cobra desde el portal.' : 'Ya no cobra desde el portal.', 'success');
        await recargarCobro();
        setCobroBusy(null);
    }, [recargarCobro]);

    const activos = useMemo(() => {
        const ahora = new Date();
        const m = {};
        for (const l of Object.values(moduleLocks || {})) {
            if (new Date(l.expires_at) > ahora) m[l.module_key] = l;
        }
        return m;
    }, [moduleLocks]);

    // Se muestran TODOS los bloqueables, también los que no puedo editar: saber
    // que existen y quién los tiene tomados es parte de "¿qué hay bloqueado?".
    // Agrupados como en Permisos.
    const grupos = useMemo(() => {
        const filtrados = buscar.trim()
            ? smartFilter(buscar, bloqueables, k => [info(k).label, info(k).desc, k], { orden: 'relevancia' }).results
            : bloqueables;
        const porGrupo = new Map();
        for (const key of filtrados) {
            const g = info(key).group;
            if (!porGrupo.has(g)) porGrupo.set(g, []);
            porGrupo.get(g).push(key);
        }
        for (const arr of porGrupo.values()) arr.sort((a, b) => info(a).label.localeCompare(info(b).label, 'es'));
        return [...porGrupo.entries()];
    }, [bloqueables, buscar]);

    const totalFiltrado = grupos.reduce((n, [, ks]) => n + ks.length, 0);
    const totalActivos  = Object.keys(activos).length;

    // `MODULE_LOCK_ON` / `MODULE_LOCK_OFF` los anotan `lockModule` y
    // `unlockModule`; acá sólo se dice qué se estaba editando.
    const aplicar = useCallback(async (key, { reason, hours }, contexto = {}) => {
        setBusy(key);
        const { error } = await lockModule(key, reason ?? null, hours ?? 4, contexto);
        setBusy(null);
        if (error) { useToastStore.getState().showToast(info(key).label, mensajeAmigable(error), 'error'); return false; }
        refreshModuleLocks();
        return true;
    }, [refreshModuleLocks]);

    const encender = useCallback(async (key) => {
        const ok = await aplicar(key, { hours: 4 });
        if (!ok) return;
        useToastStore.getState().showToast(info(key).label, 'En mantenimiento. Los demás quedan en solo lectura.', 'success');
        // El motivo se escribe en el cuadro que acaba de aparecer.
        setTimeout(() => motivoRef.current[key]?.focus(), 80);
    }, [aplicar]);

    const apagar = useCallback(async () => {
        const key = aLiberar;
        setALiberar(null);
        if (!key) return;
        setBusy(key);
        const { error } = await unlockModule(key);
        setBusy(null);
        if (error) { useToastStore.getState().showToast(info(key).label, mensajeAmigable(error), 'error'); return; }
        useToastStore.getState().showToast(info(key).label, 'Mantenimiento terminado. Ya se puede editar.', 'success');
        setMotivoDraft(d => ({ ...d, [key]: undefined }));
        refreshModuleLocks();
    }, [aLiberar, refreshModuleLocks]);

    const guardarMotivo = useCallback(async (key, lock) => {
        const nuevo = (motivoDraft[key] ?? '').trim();
        if (nuevo === (lock.reason ?? '')) return;
        await aplicar(key, { reason: nuevo || null, hours: Number(horasDe(lock)) }, { edit: 'motivo' });
    }, [motivoDraft, aplicar]);

    const cambiarHoras = useCallback(async (key, lock, horas) => {
        await aplicar(key, { reason: lock.reason ?? null, hours: Number(horas) }, { edit: 'duracion' });
    }, [aplicar]);

    const filtersContent = (
        <ViewTabBar
            tabs={[]}
            showSearch
            searchValue={buscar}
            onSearchChange={setBuscar}
            placeholder="Buscar módulo…"
        />
    );

    return (
        <GlassViewLayout icon={Wrench} title="Mantenimiento" transparentBody filtersContent={filtersContent}>

            {/* El límite del candado, dicho donde se toma la decisión. */}
            <Notice variant="warning" icon={Wrench}>
                <strong>El candado frena a las personas.</strong> Las actualizaciones automáticas de
                facturas, existencias y productos siguen corriendo. Solo el recálculo mensual de
                Mín/Máx se detiene.
            </Notice>

            {/* La franja de aviso del portal. Va primera porque es lo que se
                enciende ANTES de tocar nada más: avisar y después trabajar. */}
            <AvisoDelPortal />

            {/* Pausa del traslado de pedidos. Es lo único de esta pantalla que
                detiene un proceso, así que va arriba y aparte del candado. */}
            <div className="flex flex-col gap-2.5 pt-1">
                <span className="text-micro font-black uppercase tracking-widest text-content-2 px-1">
                    Movimiento de mercadería
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {traslado.map(t => (
                        <div key={t.accion} data-surface="card"
                            className="flex items-start justify-between gap-3 px-4 py-3">
                            <div className="min-w-0">
                                <span className="text-label font-medium text-content-1 block">
                                    {rotulo(t.accion).titulo}
                                </span>
                                <span className="text-micro text-content-3 block mt-0.5">
                                    {rotulo(t.accion).detalle}
                                </span>
                                {t.pausado && (
                                    <Badge variant="warning" size="sm" uppercase={false} className="mt-1.5">
                                        En pausa desde {hora(t.cambiado_at)}
                                    </Badge>
                                )}
                            </div>
                            <Switch
                                checked={t.pausado}
                                disabled={trasladoBusy === t.accion}
                                onChange={v => alternarTraslado(t.accion, v)}
                                aria-label={`Pausar: ${rotulo(t.accion).titulo}`}
                            />
                        </div>
                    ))}
                </div>

                {cobro.length > 0 && (<>
                    <span className="text-micro font-semibold text-content-2 px-1 pt-2">
                        Cobro desde el portal
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {cobro.map(c => {
                            const falta = faltaParaCobrar(c);
                            return (
                                <div key={c.branch_id} data-surface="card"
                                    className="flex items-start justify-between gap-3 px-4 py-3">
                                    <div className="min-w-0">
                                        <span className="text-label font-medium text-content-1 block">{c.sucursal}</span>
                                        <span className={`text-micro block mt-0.5 ${falta.length ? 'text-warning-text' : 'text-content-3'}`}>
                                            {detalleDeCobro(c)}
                                        </span>
                                        {c.encendido && (
                                            <Badge variant="success" size="sm" uppercase={false} className="mt-1.5">
                                                Cobrando{c.cambiado_at ? ` desde ${hora(c.cambiado_at)}` : ''}
                                            </Badge>
                                        )}
                                    </div>
                                    <Switch
                                        checked={Boolean(c.encendido)}
                                        disabled={cobroBusy === c.branch_id}
                                        onChange={v => (v ? setPorEncender(c) : cambiarCobro(c, false))}
                                        aria-label={`Cobrar desde el portal en ${c.sucursal}`}
                                    />
                                </div>
                            );
                        })}
                    </div>
                </>)}
                {cobro.length > 0 && <PosDeTarjeta sucursales={cobro} puedeEditar={Boolean(rolePerms?.maintenance?.can_edit)} onCambio={recargarCobro} />}
                <ConfirmModal isOpen={Boolean(porEncender)} onClose={() => setPorEncender(null)}
                    onConfirm={() => porEncender && cambiarCobro(porEncender, true)}
                    isDestructive={false} confirmText="Encender"
                    title={`¿Cobrar desde el portal en ${porEncender?.sucursal ?? ''}?`}
                    message={porEncender && faltaParaCobrar(porEncender).length
                        ? `Desde ahora la caja de ${porEncender.sucursal} cobra desde el portal. Ojo: ${faltaParaCobrar(porEncender).join(', ').toLowerCase()}.`
                        : `Desde ahora la caja de ${porEncender?.sucursal ?? ''} cobra desde el portal. Se puede apagar en cualquier momento.`} />

                {/* El orden importa y por eso se dice acá, no en un manual. */}
                {envioPausado && (
                    <Notice variant="warning" icon={Clock}>
                        <strong>Lo que ya salió sigue en camino.</strong> Está fuera de bodega y
                        todavía no llega a la sucursal. Deja la recepción abierta para poder cerrarlo.
                        Si también la pausas, esa mercadería no podrá entrar a ninguna sucursal.
                    </Notice>
                )}
            </div>

            {cargando ? (
                <LoadingState variant="content" label="Cargando módulos…" />
            ) : !totalFiltrado ? (
                <EmptyState
                    icon={Wrench}
                    compact
                    title="Sin resultados"
                    subtitle={`Prueba con otro término. Hay ${bloqueables.length} módulos que se pueden poner en mantenimiento.`}
                />
            ) : (
                <div className="flex flex-col gap-5 pt-1">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-caption text-content-3">
                            {totalFiltrado} de {bloqueables.length} módulos bloqueables
                        </span>
                        {totalActivos > 0 && <Badge variant="warning" size="sm">{totalActivos} en mantenimiento</Badge>}
                    </div>

                    {grupos.map(([grupo, keys]) => (
                        <div key={grupo} className="flex flex-col gap-2.5">
                            <span className="text-micro font-black uppercase tracking-widest text-content-2 px-1">{grupo}</span>

                            {/* Rejilla: 3 columnas en escritorio, 1 en teléfono. La tarjeta
                                activa necesita cuerpo propio para el comentario y las horas —
                                en fila quedaban apretados contra el switch. */}
                            <div className="grid gap-3 grid-cols-1 md:grid-cols-2 xl:grid-cols-3 items-start">
                                {keys.map(key => {
                                    const meta   = info(key);
                                    const lock   = activos[key];
                                    const activo = !!lock;
                                    // isModuleLocked es false cuando el titular soy yo.
                                    const esMio  = activo && !isModuleLocked(key);
                                    const puedo  = !!rolePerms?.[key]?.can_edit;
                                    const Icono  = meta.icon || Lock;

                                    return (
                                        <div key={key} data-surface="card"
                                            className={`p-3.5 flex flex-col gap-3 ${activo ? 'border border-warning/40' : ''}`}>

                                            <div className="flex items-start gap-2.5">
                                                <div className={`shrink-0 mt-0.5 w-8 h-8 rounded-xl flex items-center justify-center border
                                                    ${activo ? 'bg-warning/10 border-warning/40' : 'bg-surface-card-hover border-border-card'}`}>
                                                    <Icono size={15} className={activo ? 'text-warning-text' : 'text-content-3'} />
                                                </div>
                                                <div className="flex-1 min-w-0 flex flex-col gap-1">
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className="text-body-sm font-black text-content leading-tight">{meta.label}</span>
                                                        {activo && <Badge variant="warning" size="sm">En mantenimiento</Badge>}
                                                        {esMio  && <Badge variant="info"    size="sm">Tuyo</Badge>}
                                                    </div>
                                                    {meta.desc && <p className="text-caption text-content-3 leading-snug">{meta.desc}</p>}
                                                </div>
                                                <div className="shrink-0">
                                                    <Switch
                                                        checked={activo}
                                                        disabled={busy === key || (!puedo && !activo)}
                                                        onChange={activo ? () => setALiberar(key) : () => encender(key)}
                                                        label={activo
                                                            ? `Terminar el mantenimiento de ${meta.label}`
                                                            : `Poner ${meta.label} en mantenimiento`}
                                                    />
                                                </div>
                                            </div>

                                            {!activo && !puedo && (
                                                <Badge variant="neutral" size="sm" className="self-start">Sin permiso para bloquear</Badge>
                                            )}

                                            {/* Los dos cuadros del candado: aparecen al encender y son su
                                                estado — se editan sobre el candado ya puesto. */}
                                            {activo && (
                                                <>
                                                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_7.5rem] gap-2">
                                                        <div className="flex flex-col gap-1 min-w-0">
                                                            <span className="text-micro font-black uppercase tracking-widest text-content-3">Comentario</span>
                                                            <PortalInput
                                                                ref={el => { motivoRef.current[key] = el; }}
                                                                value={motivoDraft[key] ?? lock.reason ?? ''}
                                                                onChange={e => setMotivoDraft(d => ({ ...d, [key]: e.target.value }))}
                                                                onBlur={() => guardarMotivo(key, lock)}
                                                                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                                                placeholder="¿En qué estás trabajando?"
                                                                aria-label={`Comentario del mantenimiento de ${meta.label}`}
                                                                readOnly={!esMio}
                                                                compact
                                                            />
                                                        </div>
                                                        <div className="flex flex-col gap-1">
                                                            <span className="text-micro font-black uppercase tracking-widest text-content-3">Duración</span>
                                                            <LiquidSelect
                                                                value={horasDe(lock)}
                                                                onChange={h => cambiarHoras(key, lock, h)}
                                                                options={HORAS}
                                                                icon={Clock}
                                                                clearable={false}
                                                                compact
                                                                disabled={!esMio}
                                                                ariaLabel={`Duración del mantenimiento de ${meta.label}`}
                                                            />
                                                        </div>
                                                    </div>

                                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                                        <span className="text-caption text-content-2 tabular-nums min-w-0">
                                                            {lock.locked_by_name} · vence {hora(lock.expires_at)} · {restante(lock.expires_at)}
                                                        </span>
                                                        {!esMio && (
                                                            <Button variant="ghost" size="sm" icon={Unlock}
                                                                onClick={() => setALiberar(key)}>Terminar</Button>
                                                        )}
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <ConfirmModal
                isOpen={!!aLiberar}
                title={`Terminar el mantenimiento de ${info(aLiberar).label}`}
                message="Todos pueden volver a guardar de inmediato."
                confirmText="Terminar"
                isDestructive={false}
                isProcessing={busy === aLiberar}
                onConfirm={apagar}
                onClose={() => setALiberar(null)}
            />
        </GlassViewLayout>
    );
}
