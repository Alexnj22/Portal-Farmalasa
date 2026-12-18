import React from 'react';
import { Flame, Megaphone } from 'lucide-react';
import Button from './Button';
import Badge from './Badge';
import { destinoDelComunicado, imagenDelComunicado } from '@nucleo/utils/misComunicados';
import { fechaTexto } from '@nucleo/utils/fecha';
import ContenidoDeAviso from './ContenidoDeAviso';

/**
 * El aviso fijo como lo ve el personal en pantalla completa. Vive aparte para
 * que la vista previa del editor pinte EXACTAMENTE esta tarjeta y no una copia
 * (usuario, 2026-12-18: «una vista previa, para ver que se visualice bien»).
 *
 * @param {{ aviso: object, cuenta?: string, textoDelBoton?: string, onEntendido?: () => void, ocupado?: boolean, alto?: string }} p
 */
export default function TarjetaDeAvisoFijo({ aviso: a, cuenta = 'Tienes un aviso', textoDelBoton = 'Entendido', onEntendido, ocupado = false, alto = 'max-h-[90dvh]' }) {
    const urgente = a.priority === 'URGENT';
    const imagen = imagenDelComunicado(a);
    return (
        <div data-surface="modal" data-tono={urgente ? 'danger' : undefined} className={`flex flex-col ${alto}`}>
            <div className="px-7 pt-7 pb-4 flex flex-col gap-1">
                <p className="text-caption font-black uppercase tracking-widest text-content-3">{cuenta}</p>
                <div className="flex flex-wrap items-center gap-2 mt-2">
                    {urgente
                        ? <Badge variant="danger" tone="solid" icon={Flame}>Urgente</Badge>
                        : <Badge variant="info" icon={Megaphone}>Aviso</Badge>}
                    <Badge variant="chart-4">{destinoDelComunicado(a)}</Badge>
                    {a.date && <span className="text-label text-content-3">{fechaTexto(a.date, { day: '2-digit', month: 'short', year: 'numeric' })}</span>}
                </div>
                <h3 className="text-title font-black leading-tight tracking-tight text-content mt-3">{a.title}</h3>
            </div>
            <div className="px-7 overflow-y-auto flex flex-col gap-4">
                {imagen && <img src={imagen} alt={a.title} className="w-full max-h-72 object-contain rounded-2xl" />}
                <ContenidoDeAviso aviso={a} className="text-content-2" />
            </div>
            <div className="px-7 pt-5 pb-7">
                <Button onClick={onEntendido} disabled={ocupado || !onEntendido} className="w-full">{textoDelBoton}</Button>
            </div>
        </div>
    );
}
