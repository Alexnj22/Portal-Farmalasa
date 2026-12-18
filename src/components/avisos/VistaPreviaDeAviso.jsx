import React from 'react';
import { Monitor, Smartphone, Bell } from 'lucide-react';
import IconoEnCaja from '../common/IconoEnCaja';
import SegmentedControl from '../common/SegmentedControl';
import TarjetaDeAvisoFijo from '../common/TarjetaDeAvisoFijo';
import ContenidoDeAviso from '../common/ContenidoDeAviso';
import { textoPlanoDe } from '@nucleo/utils/contenidoDeAviso';

/**
 * La vista previa del editor (usuario, 2026-12-18: «una vista previa, para ver
 * que se visualice bien, tanto en móvil como en escritorio»). Pinta el aviso
 * con la MISMA tarjeta y el MISMO pintor de bloques que ve el personal, y se
 * actualiza mientras se escribe.
 *  · Escritorio: la pantalla completa (si es fijo) y la campana.
 *  · Teléfono: el ancho de un teléfono, ~390 px.
 */
function EnLaCampana({ aviso }) {
    const texto = aviso.contenido ? textoPlanoDe(aviso.contenido) : aviso.message;
    return (
        <div data-surface="card" className="flex items-start gap-3 p-3">
            <IconoEnCaja tamano="sm" forma="circulo" tono="brand" className="mt-0.5"><Bell size={15} aria-hidden="true" /></IconoEnCaja>
            <div className="min-w-0">
                <p className="truncate text-body-sm font-semibold text-content">{aviso.title || 'Sin título'}</p>
                <p className="line-clamp-2 text-caption text-content-3">{texto}</p>
            </div>
        </div>
    );
}

export default function VistaPreviaDeAviso({ aviso, modo, onModo }) {
    const vacio = !aviso.title?.trim() && !aviso.message?.trim() && !aviso.contenido;
    return (
        <section className="flex flex-col gap-3" aria-label="Vista previa del aviso">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-label font-semibold text-content-2">Vista previa</p>
                <SegmentedControl size="sm" label="Vista previa en" value={modo} onChange={onModo}
                    options={[{ value: 'escritorio', label: 'Escritorio', icon: Monitor }, { value: 'telefono', label: 'Teléfono', icon: Smartphone }]} />
            </div>
            {vacio ? (
                <p className="text-body-sm text-content-3">Escribe el título y el aviso para verlo aquí.</p>
            ) : modo === 'telefono' ? (
                <div className="mx-auto w-[390px] max-w-full overflow-hidden rounded-3xl border-[6px] border-border-card bg-surface-base p-2">
                    {aviso.fijo
                        ? <TarjetaDeAvisoFijo aviso={aviso} alto="max-h-[70dvh]" />
                        : (
                            <div className="flex flex-col gap-2 p-3">
                                <p className="text-caption text-content-3">No sale en pantalla: llega como notificación y queda en Mis avisos.</p>
                                <div data-surface="card" className="flex flex-col gap-2 p-4">
                                    <p className="text-body font-semibold text-content">{aviso.title}</p>
                                    <ContenidoDeAviso aviso={aviso} className="text-content-2" />
                                </div>
                            </div>
                        )}
                </div>
            ) : (
                <div className="flex flex-col gap-3">
                    {aviso.fijo
                        ? (
                            <>
                                <p className="text-caption text-content-3">Así sale en pantalla completa al entrar, hasta que le den «Entendido».</p>
                                <div className="mx-auto w-full max-w-2xl"><TarjetaDeAvisoFijo aviso={aviso} alto="max-h-[70vh]" /></div>
                            </>
                        )
                        : <p className="text-caption text-content-3">No sale en pantalla: sólo en la campana y en Mis avisos.</p>}
                    <p className="text-caption text-content-3">En la campana:</p>
                    <div className="max-w-sm"><EnLaCampana aviso={aviso} /></div>
                </div>
            )}
        </section>
    );
}
