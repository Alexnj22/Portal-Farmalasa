import { useEffect, useRef } from 'react';
import Button from '../../components/common/Button';
import LiquidSelect from '../../components/common/LiquidSelect';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { entraEn } from '@nucleo/utils/cargaDeCompra';
import { teclaSuelta } from '@nucleo/utils/teclaSuelta';

/* En qué presentación entra, y por qué. Después de elegir otra se revisa de nuevo. */
export default function EntraEn({ sim, puedeEditar, onElegir }) {
    const e = entraEn(sim);
    // La tecla se resuelve un instante después: contesta la pregunta de ese momento.
    const contestarRef = useRef(null), tecleoRef = useRef(null);
    useEffect(() => {
        const precio = e?.pregunta?.precio;
        contestarRef.current = precio != null && puedeEditar ? queda => onElegir({ precio, queda }) : null;
        tecleoRef.current ??= teclaSuelta(['s', 'n'], k => contestarRef.current?.(k === 's'));
    });
    if (!e) return null;
    if (e.pregunta) {
        const contestar = queda => puedeEditar && onElegir({ precio: e.pregunta.precio, queda });
        // S y N sueltas contestan; Enter no, ni lo que escribe un lector de códigos.
        const tecla = ev => {
            if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) tecleoRef.current?.(ev.key);
        };
        return (
            <div role="group" tabIndex={-1} data-pregunta-de-precio aria-label={e.motivo} onKeyDown={tecla}
                className="mt-3 pt-3 border-t border-divider flex flex-wrap items-center gap-x-4 gap-y-2 outline-none">
                <p className="min-w-[14rem] flex-1 text-body font-bold text-content">{e.motivo}</p>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" disabled={!puedeEditar} title="Tecla S" onClick={() => contestar(true)}>Sí, o algunas</Button>
                    <Button size="sm" variant="secondary" disabled={!puedeEditar} title="Tecla N" onClick={() => contestar(false)}>No, ninguna</Button>
                </div>
            </div>
        );
    }
    return (
        <div className="mt-3 pt-3 border-t border-divider grid gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] sm:items-end">
            <div className="min-w-0">
                <p className={rotuloCampo('text-content-3', { denso: true })}>Entra en</p>
                <LiquidSelect compact clearable={false} disabled={!puedeEditar} ariaLabel="Presentación en que entra"
                    placeholder="Elige la presentación" value={e.valor} options={e.opciones}
                    onChange={v => { if (v && v !== e.valor) onElegir({ id: v }); }} />
            </div>
            <p className="text-label font-bold sm:pb-1.5 text-content-2">{e.motivo}</p>
        </div>
    );
}
