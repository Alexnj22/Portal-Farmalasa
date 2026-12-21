import React, { useState } from 'react';
import { Search } from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import FilterBar from '../../components/common/FilterBar';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { SkeletonText } from '../../components/common/StateViews';
import { useSrsDeInventario } from '@nucleo/hooks/useSrsDeInventario';
import { avisoDeSrs, cuentaDeSrs, ordenarSrs, trozosDeSrs } from '@nucleo/utils/inventarioInicial';

const A_LA_VISTA = 8;
const textoDeCosa = (t) => t ?? '';

/**
 * Si el producto tiene registro en la SRS (2026-12-16). Todo pasa dentro de una
 * sola tarjeta —buscando, resultados, nada, sin conexión— para que la pantalla
 * no salte. Con `sola` (el catálogo no tiene nada con ese texto) la tarjeta está
 * siempre y la búsqueda sale sin tocar el botón; sin `sola`, empieza en un botón.
 * `acciones` va a la derecha del título; `lista` es la de `useListaConTeclado`
 * del campo donde se escribe, para recorrerla con flechas y Enter.
 */
export default function BuscarEnSrs({ texto, sola = false, acciones = null, lista = null, onElegir }) {
    const { visto, buscando, puede, buscar } = useSrsDeInventario(texto, { sola });
    const [abierto, setAbierto] = useState({ texto: '', todos: false, lab: '' });
    const mio = abierto.texto === texto ? abierto : { todos: false, lab: '' };
    const cambiar = (c) => setAbierto({ todos: false, lab: '', ...mio, ...c, texto });

    if (!sola && !visto) {
        if (!puede) return null;
        return <Button size="sm" variant="secondary" icon={Search} loading={buscando} onClick={buscar}>{buscando ? 'Buscando en la SRS…' : 'Buscar en la SRS'}</Button>;
    }

    const todos = visto?.resultados ?? [];
    const labs = [...new Set(todos.map((r) => r.lab).filter(Boolean))];
    const { exactos, otros } = ordenarSrs(mio.lab ? todos.filter((r) => r.lab === mio.lab) : todos, texto);
    const filas = [...exactos, ...otros];
    const visibles = mio.todos ? filas : filas.slice(0, A_LA_VISTA);
    const aviso = visto && avisoDeSrs(visto, texto);
    const titulo = sola ? (todos.length ? 'No está en tu catálogo. Esto hay en la SRS' : 'No está en tu catálogo') : 'En la SRS';

    return (
        <section data-surface="card" aria-live="polite" aria-busy={buscando || undefined} className="rounded-2xl">
            <div className="flex items-center gap-2 px-5 pt-4 pb-1">
                <div className="min-w-0 flex-1">
                    <TituloDeSeccion>{titulo}</TituloDeSeccion>
                    {todos.length > 0 && <span className="text-body-sm text-content-3 tabular-nums">{cuentaDeSrs(todos)}</span>}
                </div>
                {sola && !buscando && puede && (!visto || visto.error) && <Button size="sm" variant="secondary" icon={Search} onClick={buscar}>Buscar en la SRS</Button>}
                {acciones}
            </div>
            <div className="@container/srs px-5 pb-3">
            {(aviso || labs.length > 1) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
                    {aviso && <p className={`text-body-sm ${todos.length ? 'text-content-3' : 'text-content-2'}`}>{aviso}</p>}
                    {labs.length > 1 && (
                        <div className="flex flex-wrap gap-1" role="group" aria-label="Laboratorio">
                            {labs.map((l) => <FilterBar.Chip key={l} tone="brand" active={mio.lab === l} onToggle={() => cambiar({ lab: mio.lab === l ? '' : l })}>{textoDeCosa(l)}</FilterBar.Chip>)}
                        </div>
                    )}
                </div>
            )}
            {buscando && <div className="py-1"><p className="pb-1 text-body-sm text-content-3">Buscando en la SRS…</p><SkeletonText lines={2} /></div>}
            {!!visibles.length && (
                <div {...(lista?.contenedor ?? { role: 'listbox', 'aria-label': 'En la SRS' })} className="grid gap-x-6 @3xl/srs:grid-cols-2">
                    {visibles.map((r, i) => (
                        <React.Fragment key={`${r.noregistro}-${i}`}>
                            {i === exactos.length && exactos.length > 0 && <p className="pt-2 text-micro font-semibold text-content-3 @3xl/srs:col-span-2">Otros con «{visto.usado.split(' ')[0]}»</p>}
                            <button type="button" role="option" aria-selected={false} onClick={() => onElegir(r)} title="Usar este" data-interactive=""
                                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-hover">
                                <span className="min-w-0 flex-1">
                                    <span className="block text-body-sm font-semibold leading-snug text-content">
                                        {trozosDeSrs(textoDeCosa(r.nombre.toUpperCase()), texto).map((x, j) => (x.si ? <mark key={j} className="bg-transparent text-brand-text">{x.t}</mark> : <React.Fragment key={j}>{x.t}</React.Fragment>))}
                                    </span>
                                    {r.lab && <span className="block truncate text-micro text-content-3">{textoDeCosa(r.lab)}</span>}
                                </span>
                                <span className="flex shrink-0 items-center gap-2 text-micro text-content-3 tabular-nums">
                                    {!r.activo && <Badge size="sm" variant="danger" uppercase={false}>Registro inactivo</Badge>}
                                    {r.noregistro && `Reg. ${r.noregistro}`}
                                </span>
                            </button>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {filas.length > A_LA_VISTA && !mio.todos && (
                <div className="flex justify-center"><Button size="sm" variant="ghost" onClick={() => cambiar({ todos: true })}>Ver más ({filas.length - A_LA_VISTA})</Button></div>
            )}
        </div>
        </section>
    );
}
