import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, IdCard } from 'lucide-react';
import Button from '../common/Button';
import IconoEnCaja from '../common/IconoEnCaja';
import AvatarConEstado from '../common/AvatarConEstado';
import { fetchCarnesSinEstrenar } from '@nucleo/data/carnes';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaTexto } from '@nucleo/utils/fecha';
import { clickable } from '@nucleo/utils/clickable';

/**
 * A quién se le dio un carné nuevo y todavía no lo ha usado. Mientras tanto le
 * sirve el anterior: esta lista es lo que falta entregar o estrenar.
 */
export default function CarnesSinEstrenar({ personas, onAbrir }) {
    const [lista, setLista] = useState([]);
    const [fallo, setFallo] = useState(false);
    const [abierto, setAbierto] = useState(false);
    useEffect(() => {
        let vivo = true;
        fetchCarnesSinEstrenar()
            .then(l => { if (vivo) { setLista(l); setFallo(false); } })
            .catch(() => { if (vivo) setFallo(true); });
        return () => { vivo = false; };
    }, []);
    const filas = useMemo(() => {
        const de = new Map((personas || []).map(e => [String(e.id), e]));
        return lista.map(c => ({ ...c, emp: de.get(String(c.employee_id)) })).filter(c => c.emp);
    }, [lista, personas]);

    if (fallo) return <p className="text-label font-medium text-content-3">No se pudo leer quién tiene un carné nuevo sin estrenar.</p>;
    if (!filas.length) return null;
    const aLaVista = abierto ? filas : filas.slice(0, 3);
    return (
        <div data-surface="card" data-franja="carnes" className="space-y-2 p-3.5">
            <div className="flex items-center gap-3">
                <IconoEnCaja tono="chart-9"><IdCard size={18} strokeWidth={2.5} /></IconoEnCaja>
                <div className="min-w-0">
                    <p className="text-label font-black text-content">
                        {filas.length === 1 ? '1 carné nuevo sin estrenar' : `${filas.length} carnés nuevos sin estrenar`}
                    </p>
                    <p className="text-micro font-medium text-content-3">El anterior sirve hasta que usen el nuevo.</p>
                </div>
            </div>
            <ul className="divide-y divide-divider">
                {aLaVista.map(({ emp, desde }) => (
                    <li key={emp.id} {...clickable(() => onAbrir(emp), { label: `Abrir el perfil de ${shortEmployeeName(emp)}` })}
                        className="flex min-h-[var(--tap-min)] items-center gap-3 py-2 active:scale-[0.99]">
                        <AvatarConEstado emp={emp} px={36} className="rounded-lg" />
                        <span className="min-w-0 flex-1 truncate text-body-sm font-bold text-content">{shortEmployeeName(emp)}</span>
                        <span className="shrink-0 text-micro font-medium text-content-3">Desde el {fechaTexto(desde, { day: 'numeric', month: 'short' })}</span>
                    </li>
                ))}
            </ul>
            {filas.length > 3 && (
                <Button variant="ghost" size="sm" icon={ChevronRight} onClick={() => setAbierto(v => !v)}>
                    {abierto ? 'Ver menos' : `Ver los ${filas.length}`}
                </Button>
            )}
        </div>
    );
}
