// Lo que se hace con lo elegido al revisar un conteo: recontar un lote (a
// ciegas, una cantidad por precio) o poner el motivo de una o varias
// diferencias. Enter pasa al campo que sigue y guarda; Esc vuelve a la lista.
import React, { useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import useRafagaDelLector from '@plataforma/useRafagaDelLector';
import { useFactorDePresentacion } from '@nucleo/hooks/useRevisionDeConteo';
import { formatQty } from '@nucleo/utils/formatNumber';
import { conSigno, loteDelRenglon, motivosPara, parteVacia, partesDelRecuento } from '@nucleo/utils/revisionConteo';

function Recuento({ fila, onGuardar, onCerrarProducto }) {
    const factor = useFactorDePresentacion(fila);
    const [partes, setPartes] = useState([parteVacia()]);
    const [nota, setNota] = useState('');
    const [error, setError] = useState('');
    const [guardando, setGuardando] = useState(false);
    const cajaRef = useRef(null);
    // Un código escaneado aquí no es una cantidad: lo escrito queda como estaba.
    const antesDelLector = useRef(null);
    useRafagaDelLector(true, {
        alEmpezar: () => { antesDelLector.current = { partes, nota }; },
        alLeer: () => {
            if (antesDelLector.current) { setPartes(antesDelLector.current.partes); setNota(antesDelLector.current.nota); }
            setError('Eso es un código de barras. Aquí escribe cuántos hay.');
        },
    });
    const enfocar = (k) => requestAnimationFrame(() => cajaRef.current?.querySelector(`[data-campo="${k}"]`)?.focus());
    const poner = (i, k, v) => { setPartes((x) => x.map((p, j) => (j === i ? { ...p, [k]: v } : p))); setError(''); };
    const guardar = async () => {
        if (guardando) return;
        const r = partesDelRecuento(partes, factor);
        if (r.falta) { setError(r.falta); enfocar(`cantidad-${r.i}`); return; }
        setGuardando(true);
        const g = await onGuardar(fila, r.partes, nota.trim());
        setGuardando(false);
        if (g.error) { setError(g.error); return; }
        // Si se volvió a mover sigue este mismo lote: hay que contarlo otra vez, no reenviar lo de antes.
        setPartes([parteVacia()]); setNota('');
    };
    const enter = (sigue) => (e) => { if (e.key === 'Enter') { e.preventDefault(); if (sigue) enfocar(sigue); else guardar(); } };
    return (
        <div ref={cajaRef} className="space-y-4">
            {partes.map((p, i) => (
                <div key={i} className="grid grid-cols-2 gap-3">
                    <PortalInput name={`recuento-cantidad-${i}`} data-campo={`cantidad-${i}`} data-primero={i === 0 ? '' : undefined} label="Cuántos hay" inputMode="numeric" maxLength={20} autoComplete="off"
                        value={p.cantidad} onChange={(e) => poner(i, 'cantidad', e.target.value.replace(/\D/g, ''))} onKeyDown={enter(factor && p.cantidad !== '' ? `precio-${i}` : null)} />
                    {factor ? (
                        <PortalInput name={`recuento-precio-${i}`} data-campo={`precio-${i}`} label="Precio impreso" prefix="$" inputMode="decimal" autoComplete="off"
                            value={p.precio} onChange={(e) => poner(i, 'precio', e.target.value.replace(/[^\d.,]/g, ''))} onKeyDown={enter(i < partes.length - 1 ? `cantidad-${i + 1}` : null)} />
                    ) : null}
                </div>
            ))}
            {factor ? <Button variant="ghost" size="sm" icon={Plus} onClick={() => { setPartes((x) => [...x, parteVacia()]); enfocar(`cantidad-${partes.length}`); }}>Hay con otro precio</Button> : null}
            <PortalInput name="recuento-nota" label="Nota (opcional)" value={nota} maxLength={200} autoComplete="off" onChange={(e) => setNota(e.target.value)} onKeyDown={enter(null)} />
            {error && <Notice variant="danger">{error}</Notice>}
            <div className="flex flex-wrap gap-2">
                <Button loading={guardando} disabled={guardando} onClick={guardar}>Guardar recuento</Button>
                {fila.tarea === 'A_MEDIAS' && <Button variant="secondary" disabled={guardando} onClick={() => onCerrarProducto(fila)}>No hay más: dejar en 0</Button>}
            </div>
        </div>
    );
}

function Motivo({ filas, motivos, onGuardar }) {
    const opciones = motivosPara(motivos, filas);
    const [marcado, setMarcado] = useState(0);
    const [elegido, setElegido] = useState(null);
    const [nota, setNota] = useState('');
    const [error, setError] = useState('');
    const [guardando, setGuardando] = useState(false);
    const notaRef = useRef(null);
    const m = opciones.find((x) => x.clave === elegido);
    const elegir = (i) => { setMarcado(i); setElegido(opciones[i].clave); setError(''); requestAnimationFrame(() => notaRef.current?.querySelector('input')?.focus()); };
    const teclas = (e) => {
        const paso = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (paso) { e.preventDefault(); setMarcado((i) => (i + paso + opciones.length) % opciones.length); } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); elegir(marcado); }
    };
    const guardar = async () => {
        if (guardando) return;
        if (!m) { setError('Elige el motivo.'); return; }
        if (m.pide_nota && !nota.trim()) { setError('Escribe una nota que explique la diferencia.'); notaRef.current?.querySelector('input')?.focus(); return; }
        setGuardando(true);
        const r = await onGuardar(filas, m.clave, nota.trim());
        setGuardando(false);
        if (r.error) setError(r.error);
    };
    if (!opciones.length) return <Notice variant="warning">Elegiste faltantes y sobrantes juntos. Atiéndelos por separado.</Notice>;
    return (
        <div className="space-y-4">
            <div role="radiogroup" aria-label="Motivo" tabIndex={0} data-primero="" onKeyDown={teclas} aria-activedescendant={`motivo-${marcado}`} style={{ outline: 'none' }} className="group grid gap-1.5">
                {opciones.map((x, i) => (
                    <button key={x.clave} id={`motivo-${i}`} type="button" role="radio" aria-checked={x.clave === elegido} tabIndex={-1} onClick={() => elegir(i)}
                        className={`min-h-[var(--tap-min)] px-4 py-2 rounded-xl border text-left text-body font-bold transition-colors active:scale-[0.97]
                            ${x.clave === elegido ? 'bg-brand/15 border-brand text-brand-text' : 'bg-surface-input border-border-input text-content hover:border-brand/40'}
                            ${i === marcado ? 'group-focus:outline group-focus:outline-2 group-focus:outline-brand' : ''}`}>
                        {x.nombre}
                    </button>
                ))}
            </div>
            <div ref={notaRef}>
                <PortalInput name="motivo-nota" label={m?.pide_nota ? 'Qué pasó' : 'Nota (opcional)'} value={nota} maxLength={200} autoComplete="off" onChange={(e) => { setNota(e.target.value); setError(''); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); guardar(); } }} />
            </div>
            {error && <Notice variant="danger">{error}</Notice>}
            <Button loading={guardando} disabled={guardando} onClick={guardar}>Guardar motivo</Button>
        </div>
    );
}

export default function AtenderRenglon({ filas, motivos, pierdeAprobar, onRecontar, onMotivo, onCerrarProducto, onSalir }) {
    const f = filas[0];
    const motivo = f.tarea === 'MOTIVO';
    return (
        <section data-panel data-surface="card" aria-label={motivo ? 'Poner el motivo' : 'Recontar'} className="p-4 md:p-5 space-y-4 lg:sticky lg:top-24"
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onSalir(); } }}>
            <div>
                <TituloDeSeccion nivel="tarjeta">{filas.length > 1 ? `${filas.length} diferencias` : f.producto}</TituloDeSeccion>
                <p className="text-label text-content-3">{filas.length > 1 ? 'El mismo motivo para todas.' : loteDelRenglon(f)}</p>
            </div>
            {motivo ? (<>
                {filas.length === 1 && <p className="text-body text-content-2 tabular-nums">{`Sistema ${formatQty(f.sistema)} · Físico ${formatQty(f.fisico)} · Diferencia ${conSigno(f.diferencia)}`}</p>}
                <Motivo filas={filas} motivos={motivos} onGuardar={onMotivo} />
            </>) : (<>
                <p className="text-body text-content-2">{f.tarea === 'A_MEDIAS' ? 'Ya recontaste otro lote de este producto. Recuenta también éste.' : 'Se movió mientras se contaba. Vuelve al estante y cuéntalo otra vez.'}</p>
                {pierdeAprobar && <Notice variant="info">Si lo recuentas tú, el conteo lo aprueba otra persona.</Notice>}
                <Recuento fila={f} onGuardar={onRecontar} onCerrarProducto={onCerrarProducto} />
            </>)}
        </section>
    );
}
