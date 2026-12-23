// Conteo de inventario → Estantes: los de una sucursal, con su etiqueta para
// pegar. Al contar se escanea la etiqueta y lo contado queda en ese estante.
// Agregar es escribir y Enter: la zona se queda y el nombre avanza solo. Un
// estante no se borra, porque lo ya contado lo nombra: se deja de usar.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Eye, EyeOff, LayoutGrid, Pencil, Plus, Printer } from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import LiquidSelect from '../../components/common/LiquidSelect';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import { EmptyState, LoadingState } from '../../components/common/StateViews';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { useEstantes } from '@nucleo/hooks/useEstantes';
import { fetchBranchIdsConInventario } from '@nucleo/data/conteoInventario';
import { ZONAS_COMUNES } from '@nucleo/utils/capturaPorZonas';
import { estantesPorZona, etiquetaDeEstante, faltaEnEstante, imprimirEtiquetas, nombreSiguiente, ordenSiguiente, porImprimir, anotarImpresos } from '@nucleo/utils/estantes';
import { imprimirDocumento } from '@nucleo/utils/imprimirDiferido';
import { formatQty } from '@nucleo/utils/formatNumber';

function Estante({ e, estantes, puede, ocupado, onGuardar, onImprimir }) {
    const [f, setF] = useState(null);   // lo que se está cambiando
    const [error, setError] = useState('');
    const guardar = async () => {
        const falta = faltaEnEstante(f, estantes, e.id);
        if (falta) { setError(falta.texto); return; }
        const r = await onGuardar(e, f);
        if (r.error) setError(r.error); else setF(null);
    };
    const tecla = (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); guardar(); } else if (ev.key === 'Escape') { ev.stopPropagation(); setF(null); }
    };
    if (f) {
        return (
            <li className="py-3 border-t border-divider first:border-t-0 space-y-3">
                <div className="flex flex-wrap items-end gap-2">
                    <PortalInput className="flex-1 min-w-24" name={`zona-${e.id}`} label="Zona" value={f.zona} maxLength={60} autoComplete="off" onChange={(ev) => { setF({ ...f, zona: ev.target.value }); setError(''); }} onKeyDown={tecla} />
                    <PortalInput className="flex-1 min-w-24" autoFocus name={`nombre-${e.id}`} label="Estante" value={f.nombre} maxLength={60} autoComplete="off" onChange={(ev) => { setF({ ...f, nombre: ev.target.value }); setError(''); }} onKeyDown={tecla} />
                    <Button loading={ocupado} disabled={ocupado} onClick={guardar}>Guardar</Button>
                    <Button variant="ghost" disabled={ocupado} onClick={() => setF(null)}>Cancelar</Button>
                </div>
                {error && <Notice variant="danger">{error}</Notice>}
            </li>
        );
    }
    return (
        <li className="flex items-center gap-3 py-2 border-t border-divider first:border-t-0">
            <div className="flex-1 min-w-0">
                <p className={`text-body font-bold truncate ${e.activa ? 'text-content' : 'text-content-3'}`}>{e.nombre}</p>
                <p className="text-label text-content-3 tabular-nums">{e.productos ? `${formatQty(e.productos)} ${Number(e.productos) === 1 ? 'producto' : 'productos'}` : 'Sin productos'}</p>
            </div>
            {!e.activa && <Badge size="sm" variant="neutral" uppercase={false}>Sin usar</Badge>}
            <span className="flex">
                {e.activa && <Button variant="ghost" icon={Printer} iconOnly aria-label={`Imprimir la etiqueta de ${e.nombre}`} title="Imprimir etiqueta" disabled={ocupado} onClick={() => onImprimir([e])} />}
                {puede && <Button variant="ghost" icon={Pencil} iconOnly aria-label={`Cambiar ${e.nombre}`} title="Cambiar" disabled={ocupado} onClick={() => { setError(''); setF({ zona: e.zona, nombre: e.nombre }); }} />}
                {puede && <Button variant="ghost" icon={e.activa ? EyeOff : Eye} iconOnly aria-label={`${e.activa ? 'Dejar de usar' : 'Volver a usar'} ${e.nombre}`} title={e.activa ? 'Dejar de usar' : 'Volver a usar'} disabled={ocupado} onClick={() => onGuardar(e, { activa: !e.activa })} />}
            </span>
        </li>
    );
}

function Agregar({ estantes, ocupado, onGuardar }) {
    const [f, setF] = useState({ zona: '', nombre: '' });
    const [error, setError] = useState('');
    const cajaRef = useRef(null);
    const enfocar = (k) => { const c = cajaRef.current?.querySelector(`[data-campo="${k}"]`); c?.focus(); c?.select?.(); };
    const zonas = useMemo(() => {
        const usadas = estantesPorZona(estantes).map((z) => z.zona);
        return [...usadas, ...ZONAS_COMUNES.filter((n) => !usadas.some((u) => u.trim().toLowerCase() === n.toLowerCase()))].slice(0, 8);
    }, [estantes]);
    const agregar = async () => {
        if (ocupado) return;
        const falta = faltaEnEstante(f, estantes);
        if (falta) { setError(falta.texto); enfocar(falta.campo); return; }
        const r = await onGuardar({ ...f, orden: ordenSiguiente(estantes, f.zona), activa: true });
        if (r.error) { setError(r.error); return; }
        setF({ zona: f.zona, nombre: nombreSiguiente(f.nombre) });
        requestAnimationFrame(() => enfocar('nombre'));
    };
    return (
        <section ref={cajaRef} data-surface="card" aria-label="Agregar un estante" className="p-4 md:p-5 space-y-3">
            <TituloDeSeccion nivel="tarjeta">Agregar un estante</TituloDeSeccion>
            <div className="flex flex-wrap items-end gap-2">
                <PortalInput className="flex-1 min-w-40" data-campo="zona" name="estante-zona" label="Zona" placeholder="Vitrina" value={f.zona} maxLength={60} autoComplete="off"
                    onChange={(e) => { setF({ ...f, zona: e.target.value }); setError(''); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); enfocar('nombre'); } }} />
                <PortalInput className="flex-1 min-w-40" data-campo="nombre" name="estante-nombre" label="Estante" placeholder="Estante 1" value={f.nombre} maxLength={60} autoComplete="off"
                    onChange={(e) => { setF({ ...f, nombre: e.target.value }); setError(''); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); agregar(); } }} />
                <Button icon={Plus} loading={ocupado} disabled={ocupado} onClick={agregar}>Agregar</Button>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Zonas">
                {zonas.map((n) => <Button key={n} variant="secondary" size="sm" onClick={() => { setF({ ...f, zona: n }); setError(''); enfocar('nombre'); }}>{n}</Button>)}
            </div>
            {error && <Notice variant="danger">{error}</Notice>}
        </section>
    );
}

export default function TabEstantes() {
    const { user, hasPermission, getScope } = useAuth();
    const { showToast } = useToastStore();
    const branches = useStaffStore((s) => s.branches);
    const puede = hasPermission('conteo_inventario', 'can_edit');
    const soloLaSuya = getScope('conteo_inventario') !== 'ALL';
    const [elegida, setElegida] = useState(user?.branchId ? String(user.branchId) : '');
    const [conInventario, setConInventario] = useState(null);
    useEffect(() => { if (!soloLaSuya) fetchBranchIdsConInventario().then(({ data, error: e }) => { if (e) console.error('[estantes] sucursales', e); else setConInventario(new Set((data || []).map((r) => String(r.branch_id)))); }); }, [soloLaSuya]);
    const opciones = useMemo(() => (branches ?? []).filter((b) => (soloLaSuya ? String(b.id) === elegida : !conInventario || conInventario.has(String(b.id))))
        .map((b) => ({ value: String(b.id), label: b.name })), [branches, soloLaSuya, elegida, conInventario]);
    // Quien trabaja en una oficina no tiene estantes propios: elige.
    const sucursal = opciones.some((o) => o.value === elegida) ? elegida : '';
    const nombre = opciones.find((o) => o.value === sucursal)?.label ?? '';
    const { estantes, error, guardando, cargar, guardar } = useEstantes(sucursal ? Number(sucursal) : null);
    const [imprimiendo, setImprimiendo] = useState(false);
    const [impresos, setImpresos] = useState([]);   // lo que ya salió mientras la pantalla está abierta
    const ocupado = guardando || imprimiendo;
    const zonas = useMemo(() => estantesPorZona(estantes), [estantes]);

    const cambiar = async (e, cambio) => {
        const r = await guardar(e, cambio);
        if (r.error && cambio.activa !== undefined) showToast('No se pudo guardar', r.error, 'error');
        return r;
    };
    // También la que sale sola: si era la última de su zona, el botón vuelve a ofrecerlas todas.
    const anotar = (lista, ids) => setImpresos((x) => anotarImpresos(x, lista, ids));
    const imprimir = async (lista) => {
        setImprimiendo(true);
        try {
            if (lista.length === 1) {
                const r = await imprimirDocumento(etiquetaDeEstante(lista[0], nombre), { sala: Number(sucursal), tituloDeCola: `Estante ${lista[0].zona} ${lista[0].nombre}` });
                if (r.ok) anotar(lista, [lista[0].id]);
                showToast(r.ok ? 'Etiqueta enviada' : 'No se pudo imprimir', r.detalle, r.ok ? 'success' : 'error');
                return;
            }
            // Varias van sólo a la caja: por el navegador saldría una ventana por etiqueta.
            const r = await imprimirEtiquetas(lista, nombre, (ticket, tituloDeCola) => imprimirDocumento(ticket, { sala: Number(sucursal), soloCola: true, tituloDeCola }));
            anotar(lista, r.ids);
            if (r.error) showToast(r.enviadas ? `Se enviaron ${r.enviadas} de ${lista.length}` : 'No se pudo imprimir', `${r.error.replace(/ Elige otra .*$/, '')} Puedes imprimirlas una por una en esta computadora.`, 'error');
            else showToast(`${r.enviadas} etiquetas enviadas`, r.faltan ? `Faltan ${r.faltan}. Cuando salgan éstas, vuelve a tocar el botón.` : `Salen en la caja de ${nombre}.`, r.faltan ? 'warning' : 'success');
        } catch (e) {
            console.error('[estantes] imprimir', e);
            showToast('No se pudo imprimir', 'Intenta de nuevo.', 'error');
        } finally { setImprimiendo(false); }
    };

    return (
        <div className="space-y-4">
            {!soloLaSuya && (
                <div className="max-w-xs"><LiquidSelect value={sucursal || null} onChange={(v) => setElegida(v || '')} options={opciones} placeholder="Elige la sucursal" ariaLabel="Sucursal" icon={Building2} clearable={false} /></div>
            )}
            {!sucursal ? <EmptyState compact icon={LayoutGrid} title="Elige una sucursal" subtitle="Cada una tiene sus propios estantes." />
                : error && !estantes ? <div className="space-y-3"><Notice variant="danger">{error}</Notice><Button variant="secondary" onClick={cargar}>Intentar de nuevo</Button></div>
                    : !estantes ? <LoadingState label="Cargando los estantes" /> : (<>
                        {puede && <Agregar key={sucursal} estantes={estantes} ocupado={ocupado} onGuardar={guardar} />}
                        {zonas.length ? (
                            <div className="grid gap-4 lg:grid-cols-2 items-start">
                                {zonas.map((z) => {
                                    const enUso = z.estantes.filter((e) => e.activa);
                                    const siguen = porImprimir(enUso, impresos);
                                    return (
                                        <section key={z.zona} data-surface="card" aria-label={z.zona} className="p-4 md:p-5">
                                            <div className="flex items-center justify-between gap-2 mb-1">
                                                <TituloDeSeccion nivel="tarjeta">{z.zona}</TituloDeSeccion>
                                                {enUso.length > 1 && <Button variant="secondary" size="sm" icon={Printer} disabled={ocupado} onClick={() => imprimir(siguen)}>{siguen.length === enUso.length ? `Imprimir ${enUso.length} etiquetas` : `Imprimir ${siguen.length === 1 ? 'la que falta' : `las ${siguen.length} que faltan`}`}</Button>}
                                            </div>
                                            <ul>{z.estantes.map((e) => <Estante key={e.id} e={e} estantes={estantes} puede={puede} ocupado={ocupado} onGuardar={cambiar} onImprimir={imprimir} />)}</ul>
                                        </section>
                                    );
                                })}
                            </div>
                        ) : <EmptyState compact icon={LayoutGrid} title="Sin estantes" subtitle={puede ? 'Agrega el primero y pega su etiqueta.' : 'Todavía no se agregan los de esta sucursal.'} />}
                    </>)}
        </div>
    );
}
