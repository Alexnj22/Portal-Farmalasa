// Las zonas de un conteo en el portal: la lista con su avance y quién está en
// cada una, y el formulario para agregarlas o quitarlas (sólo quien dirige).
import React, { useRef, useState } from 'react';
import { X, CheckCircle2 } from 'lucide-react';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { guardarZonasDelConteo } from '@nucleo/data/conteoPorZonas';
import { ZONAS_COMUNES, avanceDeConteo, zonasParaGuardar } from '@nucleo/utils/capturaPorZonas';

const ESTADO = {
    LISTA: { texto: 'Terminada', variante: 'success' },
    CONTANDO: { texto: 'Contando', variante: 'info' },
};

export function BarraDeAvance({ avance, etiqueta }) {
    if (avance?.pct == null) return null;
    return (
        <div role="progressbar" aria-label={etiqueta} aria-valuenow={avance.pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 rounded-full bg-divider overflow-hidden">
            <div className="h-full rounded-full bg-brand" style={{ width: `${avance.pct}%` }} />
        </div>
    );
}

/** La lista: a la izquierda en la computadora, arriba si la pantalla es angosta. */
export function ListaDeZonas({ zonas, activaId, tomando, enEspera, bloqueada, onAbrir }) {
    return (
        <ul className="flex lg:flex-col gap-2 overflow-x-auto lg:overflow-visible pb-1 lg:pb-0">
            {zonas.map((z) => {
                const e = ESTADO[z.estado];
                const activa = z.id === activaId;
                const espera = enEspera(z.id);
                const avance = avanceDeConteo(z.contados, z.esperados);
                return (
                    <li key={z.id} className="shrink-0 w-56 lg:w-auto">
                        <button type="button" disabled={bloqueada || !!tomando} aria-current={activa ? 'true' : undefined} onClick={() => onAbrir(z)}
                            data-surface="card"
                            className={`w-full min-h-[var(--tap-min)] p-3 text-left space-y-2 transition-colors active:scale-[0.97] disabled:cursor-not-allowed ${activa ? 'outline outline-2 outline-brand' : 'hover:bg-surface-card-hover'}`}>
                            <span className="flex items-center justify-between gap-2">
                                <span className="text-body font-bold text-content truncate">{z.nombre}</span>
                                {tomando === z.id ? <Badge size="sm" variant="neutral" uppercase={false}>Abriendo…</Badge> : e && <Badge size="sm" variant={e.variante} uppercase={false}>{e.texto}</Badge>}
                            </span>
                            <span className="flex items-center justify-between gap-2">
                                <span className="text-label text-content-3 tabular-nums">{avance.texto}{espera ? ` · ${espera} por enviar` : ''}</span>
                                <span className="flex -space-x-2">
                                    {(z.personas ?? []).slice(0, 3).map((p) => (
                                        <AvatarConEstado key={p.id} emp={{ id: p.id, name: p.nombre, photo: p.photo_url }} px={20} mostrarChip={false} pendientes={false} />
                                    ))}
                                </span>
                            </span>
                            <BarraDeAvance avance={avance} etiqueta={`Avance de ${z.nombre}`} />
                        </button>
                    </li>
                );
            })}
        </ul>
    );
}

export function EditarZonas({ conteoId, zonas, onCerrar, onGuardado }) {
    const [filas, setFilas] = useState(() => zonas.map((z) => ({ id: z.id, nombre: z.nombre, contados: z.contados })));
    const [nueva, setNueva] = useState('');
    const [error, setError] = useState('');
    const [guardando, setGuardando] = useState(false);
    const cajaRef = useRef(null);
    const agregar = (nombre) => {
        if (nombre.trim()) setFilas((x) => [...x, { nombre: nombre.trim() }]);
        setNueva(''); setError('');
        cajaRef.current?.querySelector('[data-campo="nueva"]')?.focus();
    };
    const libres = ZONAS_COMUNES.filter((n) => !filas.some((z) => z.nombre.trim().toLowerCase() === n.toLowerCase()));
    const guardar = async () => {
        const lista = zonasParaGuardar(nueva.trim() ? [...filas, { nombre: nueva }] : filas);
        if (!lista.length) { setError('Agrega al menos una zona.'); return; }
        setGuardando(true);
        const r = await guardarZonasDelConteo(conteoId, lista);
        setGuardando(false);
        if (r.error) { setError(r.error); return; }
        onGuardado(r);
    };
    return (
        <section ref={cajaRef} data-surface="card" aria-label="Zonas del conteo" className="p-4 md:p-5 space-y-4 max-w-2xl"
            onKeyDown={(e) => { if (e.key === 'Escape' && !guardando) onCerrar(); }}>
            <div>
                <TituloDeSeccion nivel="tarjeta">Zonas del conteo</TituloDeSeccion>
                <p className="text-label text-content-3">Los lugares donde se va a contar.</p>
            </div>
            {filas.length > 0 && (
                <ul className="space-y-2">
                    {filas.map((z, i) => (
                        <li key={z.id ?? `n${i}`} className="flex items-center gap-2">
                            <PortalInput className="flex-1" aria-label={`Zona ${i + 1}`} value={z.nombre} maxLength={40} onChange={(e) => { const v = e.target.value; setFilas((x) => x.map((y, j) => (j === i ? { ...y, nombre: v } : y))); }} />
                            <Button variant="ghost" icon={X} iconOnly disabled={Number(z.contados) > 0} aria-label={`Quitar ${z.nombre}`}
                                title={Number(z.contados) > 0 ? 'Ya tiene productos contados' : 'Quitar'} onClick={() => setFilas((x) => x.filter((_, j) => j !== i))} />
                        </li>
                    ))}
                </ul>
            )}
            <PortalInput autoFocus data-campo="nueva" name="zona-nueva" label="Otra zona" placeholder="Escríbela y presiona Enter" value={nueva} maxLength={40} autoComplete="off"
                onChange={(e) => setNueva(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (nueva.trim()) agregar(nueva); else guardar(); } }} />
            {libres.length > 0 && (
                <div className="flex flex-wrap gap-2">
                    {libres.map((n) => <Button key={n} variant="secondary" size="sm" onClick={() => agregar(n)}>{n}</Button>)}
                </div>
            )}
            {error && <Notice variant="danger">{error}</Notice>}
            <div className="flex gap-2">
                <Button icon={CheckCircle2} loading={guardando} disabled={guardando} onClick={guardar}>Guardar</Button>
                <Button variant="ghost" disabled={guardando} onClick={onCerrar}>Cancelar</Button>
            </div>
        </section>
    );
}
