/* Una lista de días que esperan la misma decisión, uno por uno o varios a la vez
 * (2026-12-23): con 50 personas, un clic por día no alcanza antes del cierre.
 * Con teclado: Tab llega a la casilla y Espacio la marca. Lo propio no se
 * decide: la base lo rechaza y aquí no se ofrece. */
import React, { useState } from 'react';
import Button from '../common/Button';
import Checkbox from '../common/Checkbox';
import TituloDeSeccion from '../common/TituloDeSeccion';

/** El nombre del grupo primero, y debajo qué hacer con él. */
export const TituloDeGrupo = ({ titulo, children }) => (
    <div className="flex-1 min-w-[220px]">
        <TituloDeSeccion nivel="tarjeta">{titulo}</TituloDeSeccion>
        <p className="text-caption text-content-2 mt-0.5">{children}</p>
    </div>
);

export default function DiasPorDecidir({ titulo, texto, dias, detalle, acciones, onDecidir, canEdit, userId, Persona }) {
    const [elegidos, setElegidos] = useState(() => new Set());
    const [ocupado, setOcupado] = useState(null);
    if (!dias.length) return null;

    const propio = (d) => String(d.employee_id) === String(userId);
    const elegibles = dias.filter(d => !propio(d)).map(d => d.id);
    // Lo que ya se decidió sale de la lista: aquí sólo cuenta lo que sigue en ella.
    const marcados = elegibles.filter(id => elegidos.has(id));
    const alternar = (id) => setElegidos(prev => { const s = new Set(prev); if (!s.delete(id)) s.add(id); return s; });
    const decidir = async (ids, accion) => {
        setOcupado(ids.length === 1 ? ids[0] : 'varios');
        const bien = await onDecidir(dias.filter(d => ids.includes(d.id)), accion);
        setOcupado(null);
        if (bien) setElegidos(new Set());
    };

    return (
        <div className="divide-y divide-warning/20 border-t border-warning/20 first:border-t-0">
            <div className="px-5 pt-3 pb-2 flex flex-wrap items-center gap-3 justify-between">
                <TituloDeGrupo titulo={titulo}>{texto}</TituloDeGrupo>
                {canEdit && elegibles.length > 1 && (
                    <Checkbox size="sm" label={marcados.length ? `${marcados.length} de ${elegibles.length}` : 'Elegir todos'}
                        checked={marcados.length === elegibles.length} indeterminate={marcados.length > 0 && marcados.length < elegibles.length}
                        onChange={() => setElegidos(marcados.length === elegibles.length ? new Set() : new Set(elegibles))} />
                )}
                {canEdit && marcados.length > 0 && (
                    <div className="flex gap-2">
                        {acciones.map(a => (
                            <Button key={a.id} size="sm" loading={ocupado === 'varios'} onClick={() => decidir(marcados, a)}>{a.label} ({marcados.length})</Button>
                        ))}
                    </div>
                )}
            </div>
            {dias.map(d => (
                <div key={d.id} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                        {canEdit && elegibles.length > 1 && !propio(d) && (
                            <Checkbox size="sm" checked={elegidos.has(d.id)} onChange={() => alternar(d.id)} aria-label="Elegir este día" />
                        )}
                        <div className="flex flex-col gap-0.5 min-w-0">
                            <Persona id={d.employee_id} />
                            <span className="text-caption text-content-2">{detalle(d)}</span>
                        </div>
                    </div>
                    {canEdit && (propio(d)
                        ? <span className="text-caption text-content-3">Es tuyo. Lo decide otra persona.</span>
                        : (
                            <div className="flex gap-2">
                                {acciones.map(a => (
                                    <Button key={a.id} size="sm" variant="secondary" disabled={ocupado !== null} onClick={() => decidir([d.id], a)}>{a.label}</Button>
                                ))}
                            </div>
                        ))}
                </div>
            ))}
        </div>
    );
}
