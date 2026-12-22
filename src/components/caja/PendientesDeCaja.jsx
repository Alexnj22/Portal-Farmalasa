import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Button from '../common/Button';
import Notice from '../common/Notice';
import TituloDeSeccion from '../common/TituloDeSeccion';
import DialogoResolver from './DialogoResolver';
import { usePendientesDeCaja } from '@nucleo/hooks/usePendientesDeCaja';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaHora12 } from '@nucleo/utils/hora';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { dondeSeResuelve, seResuelveAqui } from '@nucleo/utils/pendientesDeCaja';

/**
 * El dinero sin confirmar de la sucursal, en Efectivo › Hoy (2026-12-21).
 *
 * Es lo mismo que frena el corte y el cierre del día. Lo ve quien ve la caja;
 * el botón «Resolver» sólo le sale a administración, y lo decide la base.
 * `llevar` = el corte o el cierre se frenaron por esto: la lista se vuelve a leer,
 * la pantalla baja hasta aquí y se avisa con `onLlegado`. No dibuja nada si no hay ninguno.
 */
export default function PendientesDeCaja({ sala, recarga, llevar = false, onLlegado, onResuelto }) {
    const { filas, fallo, puede, recargar, lecturas } = usePendientesDeCaja(sala, recarga);
    const [resolviendo, setResolviendo] = useState(null);
    const caja = useRef(null);
    const desde = useRef(null); // la lectura que había cuando pidieron llevar aquí

    // Se espera una lectura NUEVA: lo que frenó puede no estar en la que se ve.
    useEffect(() => {
        if (!llevar) { desde.current = null; return; }
        if (desde.current === null) {
            desde.current = lecturas;
            if (lecturas) recargar();
            return;
        }
        if (lecturas <= desde.current) return;
        caja.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        onLlegado?.();
    }, [llevar, lecturas, recargar, onLlegado]);

    // Aparte de la lista: si la última fila se va al releer, el diálogo sigue.
    const dialogo = resolviendo && (
        <DialogoResolver
            fila={resolviendo}
            onClose={() => setResolviendo(null)}
            onReleer={recargar}
            onResuelto={() => { recargar(); onResuelto?.(); }}
        />
    );

    if (fallo && !filas.length) {
        return (
            <>
                <Notice variant="warning" icon={AlertTriangle}>No se pudo revisar si hay dinero sin confirmar.</Notice>
                {dialogo}
            </>
        );
    }
    if (!filas.length) return dialogo || null;

    return (
        <div ref={caja} data-surface="card" className="rounded-2xl p-4 md:p-5 space-y-3">
            <div>
                <TituloDeSeccion nivel="tarjeta">
                    {filas.length === 1 ? 'Un movimiento sin confirmar' : `${filas.length} movimientos sin confirmar`}
                </TituloDeSeccion>
                <p className="text-label font-semibold text-content-3 mt-0.5">
                    No se sabe si {filas.length === 1 ? 'pasó por la caja. Frena' : 'pasaron por la caja. Frenan'} el corte de su día.
                </p>
            </div>
            <ul className="divide-y divide-border-card">
                {filas.map((f) => {
                    const nota = dondeSeResuelve(f, puede);
                    return (
                        <li key={`${f.clase}-${f.id}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
                            <div className="min-w-0 flex-1 basis-56">
                                <p className="text-body-sm font-bold text-content">{f.concepto}</p>
                                <p className="text-label text-content-3">
                                    {[fechaHora12(f.registrado_at), f.registrado_por?.nombre ? shortEmployeeName(f.registrado_por.nombre) : null].filter(Boolean).join(' · ')}
                                </p>
                                {nota && <p className="text-label text-content-2">{nota}</p>}
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                                {f.monto != null && (
                                    <span className="text-body-sm font-black tabular-nums">
                                        {f.tipo === 'SALIDA' ? '−' : ''}{formatMoney(f.monto)}
                                    </span>
                                )}
                                {puede && seResuelveAqui(f) && (
                                    <Button size="sm" onClick={() => setResolviendo(f)}>Resolver</Button>
                                )}
                            </div>
                        </li>
                    );
                })}
            </ul>
            {dialogo}
        </div>
    );
}
