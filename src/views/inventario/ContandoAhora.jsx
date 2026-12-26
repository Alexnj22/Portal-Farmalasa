import React, { useState } from 'react';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Button from '../../components/common/Button';
import { useNombresEnVivo } from '@nucleo/hooks/useConteoEnVivo';
import { useStaffStore } from '@nucleo/store/staffStore';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';

// Contar entre varios: quién más está contando y qué tiene abierto cada quien.
// Gemela de `conteos/EnVivo` de la app. `conocido(id)`: el nombre de un producto
// que la pantalla ya tiene; los demás se piden una vez.
const MUCHOS = 4;   // desde aquí, sólo las fotos; el detalle, al tocar o pasar el cursor

export default function ContandoAhora({ vivo, conocido = null }) {
    const personas = useStaffStore((s) => s.employees);
    const nombreDe = useNombresEnVivo(vivo.otros, conocido);
    const [detalle, setDetalle] = useState(false);
    const n = vivo.otros.length;
    if (!n) return null;
    const persona = (id) => (personas ?? []).find((x) => x.id === id);
    if (n >= MUCHOS && !detalle) {
        const quienes = vivo.otros.map(({ quien, producto }) => [persona(quien) ? shortEmployeeName(persona(quien)) : 'Otra persona', producto && nombreDe(producto)].filter(Boolean).join(': '));
        return (
            <div className="flex items-center gap-3" title={quienes.join('\n')}>
                <span className="flex -space-x-2">
                    {vivo.otros.slice(0, 6).map(({ quien }) => <AvatarConEstado key={quien} emp={persona(quien) ?? { id: quien, name: '' }} px={28} mostrarChip={false} pendientes={false} />)}
                </span>
                <Button size="sm" variant="ghost" aria-expanded={false} onClick={() => setDetalle(true)}>{`${n} más contando`}</Button>
            </div>
        );
    }
    return (
        <ul className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Quién más está contando">
            {vivo.otros.map(({ quien, producto }) => {
                const e = persona(quien);
                const que = producto ? nombreDe(producto) : null;
                return (
                    <li key={quien} className="flex items-center gap-2 min-w-0 max-w-64">
                        {e && <AvatarConEstado emp={e} px={28} mostrarChip={false} pendientes={false} />}
                        <span className="min-w-0">
                            <span className="block text-label font-semibold text-content truncate">{e ? shortEmployeeName(e) : 'Otra persona'}</span>
                            {producto && <span className="block text-caption text-content-3 truncate">{que || 'Contando'}</span>}
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}
