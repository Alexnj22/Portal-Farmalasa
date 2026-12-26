// Conteo de inventario → Precios por lote: los lotes de productos con dos
// precios, para decir cuál trae impreso la caja. Un botón por precio; «Otro» lo
// decide quien aprueba conteos, que también puede devolver uno ya confirmado. Se puede hacer entero con el teclado: al
// contestar, el foco pasa al siguiente.
import React, { useMemo, useRef, useState } from 'react';
import { Building2, CheckCircle2, ScanBarcode } from 'lucide-react';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Button from '../../components/common/Button';
import LiquidSelect from '../../components/common/LiquidSelect';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import { EmptyState, LoadingState } from '../../components/common/StateViews';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { usePreciosPorConfirmar, useSucursalesConLotes } from '@nucleo/hooks/usePreciosPorConfirmar';
import { motivoDeDevolver, otroPrecio } from '@nucleo/utils/preciosPorConfirmar';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { formatMoney } from '@nucleo/utils/formatNumber';

const detalle = (x) => [`Lote ${x.lote}`, x.vence ? `Vence ${fechaNumerica(x.vence)}` : null, x.presentacion].filter(Boolean).join(' · ');

function Otro({ x, ocupado, conNota = true, boton, onEnviar, onCerrar }) {
    const [f, setF] = useState({ precio: '', nota: '' });
    const [error, setError] = useState('');
    const poner = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setError(''); };
    const enviar = () => {
        const r = otroPrecio(f);
        if (r.error || (!conNota && !r.precio)) { setError(r.error ?? 'Revisa el precio.'); return; }
        onEnviar(r.precio, r.nota);
    };
    const tecla = (e) => { if (e.key === 'Enter') { e.preventDefault(); enviar(); } else if (e.key === 'Escape') { e.stopPropagation(); onCerrar(); } };
    return (
        <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-end gap-2">
                <PortalInput autoFocus className="w-32" name={`precio-${x.lote_id}`} label="Precio" inputMode="decimal" autoComplete="off" value={f.precio} onChange={poner('precio')} onKeyDown={tecla} />
                {conNota && <PortalInput className="flex-1 min-w-40" name={`nota-${x.lote_id}`} label="Nota" placeholder="La caja no trae precio" maxLength={200} autoComplete="off" value={f.nota} onChange={poner('nota')} onKeyDown={tecla} />}
                <Button loading={ocupado} disabled={ocupado} onClick={enviar}>{boton}</Button>
                <Button variant="ghost" disabled={ocupado} onClick={onCerrar}>Cancelar</Button>
            </div>
            {error && <Notice variant="danger">{error}</Notice>}
        </div>
    );
}

function Quien({ persona, texto }) {
    return (
        <div className="flex items-center gap-2 mt-1 text-label text-content-2">
            {persona && <AvatarConEstado emp={{ id: persona.id, name: persona.nombre, photo: persona.photo_url }} px={28} mostrarChip={false} pendientes={false} />}
            <span>{[persona && shortEmployeeName({ name: persona.nombre }), texto].filter(Boolean).join(': ')}</span>
        </div>
    );
}

function Confirmado({ x, ocupado, bloqueado, onDevolver }) {
    const [abierto, setAbierto] = useState(false);
    const [motivo, setMotivo] = useState('');
    const [error, setError] = useState('');
    const enviar = () => {
        const r = motivoDeDevolver(motivo);
        if (r.error) { setError(r.error); return; }
        onDevolver(x, r.motivo);
    };
    const tecla = (e) => { if (e.key === 'Enter') { e.preventDefault(); enviar(); } else if (e.key === 'Escape') { e.stopPropagation(); setAbierto(false); } };
    return (
        <li data-lote={x.lote_id} className="py-3 border-t border-divider first:border-t-0 space-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex-1 min-w-56">
                    <p className="text-body font-bold text-content">{x.producto}</p>
                    <p className="text-label text-content-3 tabular-nums">{detalle(x)}</p>
                    <Quien persona={x.contestado_por} texto={formatMoney(x.precio)} />
                </div>
                {!abierto && <Button variant="ghost" disabled={bloqueado} onClick={() => setAbierto(true)}>Devolver a pendiente</Button>}
            </div>
            {abierto && (
                <div className="space-y-2 pt-1">
                    <p className="text-label text-content-2">{`${formatMoney(x.precio)} deja de valer en todas las sucursales y ${x.sucursal} lo revisa otra vez. Lo que ya se contó en un conteo no cambia.`}</p>
                    <div className="flex flex-wrap items-end gap-2">
                        <PortalInput autoFocus className="flex-1 min-w-40" name={`motivo-${x.lote_id}`} label="Motivo" placeholder="Se tocó el precio equivocado" maxLength={200} autoComplete="off" value={motivo} onChange={(e) => { setMotivo(e.target.value); setError(''); }} onKeyDown={tecla} />
                        <Button loading={ocupado} disabled={ocupado} onClick={enviar}>Devolver</Button>
                        <Button variant="ghost" disabled={ocupado} onClick={() => setAbierto(false)}>Cancelar</Button>
                    </div>
                    {error && <Notice variant="danger">{error}</Notice>}
                </div>
            )}
        </li>
    );
}

function Fila({ x, revision = false, ocupado, bloqueado, onPrecio, onDevolver }) {
    const [otro, setOtro] = useState(false);
    const precios = revision ? (x.precio ? [Number(x.precio)] : []) : x.precios;
    return (
        <li data-lote={x.lote_id} className="py-3 border-t border-divider first:border-t-0 space-y-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex-1 min-w-56">
                    <p className="text-body font-bold text-content">{x.producto}</p>
                    <p className="text-label text-content-3 tabular-nums">{revision ? `${x.sucursal} · ${detalle(x)}` : detalle(x)}</p>
                    {revision && <Quien persona={x.contestado_por} texto={x.nota} />}
                    {!revision && x.devuelto_motivo && <Quien persona={x.devuelto_por} texto={`Revísalo otra vez. ${x.devuelto_motivo}`} />}
                </div>
                {!otro && (
                    <div className="flex flex-wrap gap-2" role="group" aria-label={`Precio de ${x.producto}, lote ${x.lote}`}>
                        {precios.map((p) => <Button key={p} variant="secondary" disabled={bloqueado} onClick={() => onPrecio(x, Number(p))}>{revision ? `Confirmar ${formatMoney(p)}` : formatMoney(p)}</Button>)}
                        <Button variant="ghost" disabled={bloqueado} onClick={() => setOtro(true)}>{revision ? 'Otro precio' : 'Otro'}</Button>
                        {revision && <Button variant="ghost" disabled={bloqueado} onClick={() => onDevolver(x)}>Que lo revisen otra vez</Button>}
                    </div>
                )}
            </div>
            {otro && <Otro x={x} ocupado={ocupado} conNota={!revision} boton={revision ? 'Confirmar' : 'Enviar a revisión'} onEnviar={(p, n) => onPrecio(x, p, n, true)} onCerrar={() => setOtro(false)} />}
        </li>
    );
}

export default function TabPreciosPorLote() {
    const { user, getScope } = useAuth();
    const { showToast } = useToastStore();
    const branches = useStaffStore((s) => s.branches);
    const soloLaSuya = getScope('conteo_inventario') !== 'ALL';
    const [elegida, setElegida] = useState(user?.branchId ? String(user.branchId) : '');
    const [texto, setTexto] = useState('');
    const [verConfirmados, setVerConfirmados] = useState(false);
    const [textoConfirmados, setTextoConfirmados] = useState('');
    const listaRef = useRef(null);
    const salas = useSucursalesConLotes(branches, user?.branchId, soloLaSuya);
    const opciones = useMemo(() => salas.map((b) => ({ value: String(b.id), label: b.name })), [salas]);
    const sucursal = opciones.some((o) => o.value === elegida) ? elegida : '';
    const { datos, pendientes, confirmados, error, guardando, cargar, contestar, resolver, devolver } = usePreciosPorConfirmar(sucursal ? Number(sucursal) : null, texto, textoConfirmados);
    const revision = datos?.en_revision ?? [];
    const totalConfirmados = datos?.confirmados?.length ?? 0;

    const alSiguiente = (lote) => {
        const i = pendientes.findIndex((p) => p.lote_id === lote);
        const sigue = pendientes[i + 1] ?? pendientes[i - 1];
        requestAnimationFrame(() => (sigue ? listaRef.current?.querySelector(`[data-lote="${sigue.lote_id}"] button`) : null)?.focus());
    };
    const responder = async (x, precio, nota) => {
        const r = await contestar(x.lote_id, precio, nota);
        if (r.error) { showToast('No se pudo guardar', r.error, 'error'); return; }
        showToast(r.estado === 'EN_REVISION' ? 'Enviado a revisión' : 'Precio confirmado', `${x.producto}, lote ${x.lote}${precio ? `: ${formatMoney(precio)}` : ''}.`, 'success');
        alSiguiente(x.lote_id);
    };
    const decidir = async (x, precio = null) => {
        const r = await resolver(x.lote_id, precio);
        if (r.error) showToast('No se pudo guardar', r.error, 'error');
        else showToast(precio ? 'Precio confirmado' : 'Vuelve a la lista de la sucursal', `${x.producto}, lote ${x.lote}${precio ? `: ${formatMoney(precio)}` : ''}.`, 'success');
    };
    const devolverUno = async (x, motivo) => {
        const r = await devolver(x.lote_id, Number(x.precio), motivo);
        if (r.error) showToast('No se pudo devolver', r.error, 'error');
        else showToast('Vuelve a la lista de la sucursal', `${x.producto}, lote ${x.lote}.`, 'success');
    };

    return (
        <div className="space-y-4">
            {!soloLaSuya && <div className="max-w-xs"><LiquidSelect value={sucursal || null} onChange={(v) => { setElegida(v || ''); setTexto(''); setTextoConfirmados(''); }} options={opciones} placeholder="Elige la sucursal" ariaLabel="Sucursal" icon={Building2} clearable={false} /></div>}
            {!sucursal ? <EmptyState compact icon={ScanBarcode} title="Elige una sucursal" subtitle="Cada una revisa sus propios lotes." />
                : error && !datos ? <div className="space-y-3"><Notice variant="danger">{error}</Notice><Button variant="secondary" onClick={cargar}>Intentar de nuevo</Button></div>
                    : !datos ? <LoadingState label="Cargando los lotes" /> : (<>
                        {revision.length > 0 && (
                            <section data-surface="card" aria-label="En revisión" className="p-4 md:p-5">
                                <TituloDeSeccion nivel="tarjeta">{`En revisión (${revision.length})`}</TituloDeSeccion>
                                {datos.puede_resolver
                                    ? <ul>{revision.map((x) => <Fila key={x.lote_id} x={x} revision ocupado={guardando === x.lote_id} bloqueado={guardando != null} onPrecio={(f, p) => decidir(f, p)} onDevolver={(f) => decidir(f)} />)}</ul>
                                    : <p className="text-body text-content-2 mt-1">Administración decide el precio de estos lotes.</p>}
                            </section>
                        )}
                        {datos.pendientes.length > 0 ? (
                            <section ref={listaRef} data-surface="card" aria-label="Por confirmar" className="p-4 md:p-5 space-y-3">
                                <div className="flex flex-wrap items-end justify-between gap-3">
                                    <div>
                                        <TituloDeSeccion nivel="tarjeta">¿Qué precio trae la caja?</TituloDeSeccion>
                                        <p className="text-label text-content-3 tabular-nums">{`${datos.hechos} de ${datos.total} lotes listos`}</p>
                                    </div>
                                    <PortalInput className="w-full sm:w-72" name="buscar-lote" label="Escanea o busca" icon={ScanBarcode} autoComplete="off" value={texto} onChange={(e) => setTexto(e.target.value)} />
                                </div>
                                {pendientes.length ? <ul>{pendientes.map((x) => <Fila key={x.lote_id} x={x} ocupado={guardando === x.lote_id} bloqueado={guardando != null} onPrecio={responder} />)}</ul>
                                    : <EmptyState compact icon={ScanBarcode} title="Sin coincidencias" subtitle="Ese producto no está en la lista: no necesita revisión." />}
                            </section>
                        ) : <EmptyState compact icon={CheckCircle2} title="Todo listo" subtitle="No hay lotes por confirmar en esta sucursal." />}
                        {totalConfirmados > 0 && (
                            <section data-surface="card" aria-label="Confirmados" className="p-4 md:p-5 space-y-3">
                                <div className="flex flex-wrap items-end justify-between gap-3">
                                    <TituloDeSeccion nivel="tarjeta">{`Confirmados (${totalConfirmados})`}</TituloDeSeccion>
                                    <Button variant="ghost" aria-expanded={verConfirmados} onClick={() => setVerConfirmados((v) => !v)}>{verConfirmados ? 'Ocultar' : 'Ver'}</Button>
                                </div>
                                {verConfirmados && (<>
                                    <PortalInput className="w-full sm:w-72" name="buscar-confirmado" label="Escanea o busca" icon={ScanBarcode} autoComplete="off" value={textoConfirmados} onChange={(e) => setTextoConfirmados(e.target.value)} />
                                    {confirmados.length ? <ul>{confirmados.map((x) => <Confirmado key={x.lote_id} x={x} ocupado={guardando === x.lote_id} bloqueado={guardando != null} onDevolver={devolverUno} />)}</ul>
                                        : <EmptyState compact icon={ScanBarcode} title="Sin coincidencias" subtitle="Ese lote no está confirmado en esta sucursal." />}
                                </>)}
                            </section>
                        )}
                    </>)}
        </div>
    );
}
