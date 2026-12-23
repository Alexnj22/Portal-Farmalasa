import { CalendarClock } from 'lucide-react';
import { filasDeProximosDias, PIE_DEL_HORARIO } from '@nucleo/utils/sucursales';

/** A qué hora abre y cierra la sucursal hoy y los seis días que siguen. */
export default function HorarioDeLosProximosDias({ dias }) {
    const filas = filasDeProximosDias(dias);
    if (!filas.length) return null;
    return (
        <section data-surface="row" className="p-4 mb-6 space-y-3" aria-label="Horario de los próximos días">
            <h4 className="flex items-center gap-2 text-label font-black uppercase tracking-widest text-content-2">
                <CalendarClock size={14} aria-hidden="true" className="text-content-3" /> Horario de los próximos días
            </h4>
            <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-3">
                {filas.map((f) => (
                    <li key={f.fecha}>
                        <p className="text-caption text-content-3">{f.dia}{f.nota && ` · ${f.nota}`}</p>
                        <p className={`text-body-sm font-bold tabular-nums ${f.abre ? 'text-content' : 'text-danger-text'}`}>{f.horas}</p>
                    </li>
                ))}
            </ul>
            <p className="text-caption text-content-3">{PIE_DEL_HORARIO}</p>
        </section>
    );
}
