import React, { useCallback, useId, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import Checkbox from '../../components/common/Checkbox';
import Popover from '../../components/common/Popover';
import useAnclaje from '@plataforma/useAnclaje';

/**
 * Un filtro donde se eligen VARIAS opciones (2026-12-09, pedido del usuario:
 * zonas y lugares de campo, varios a la vez). Se ve como un `LiquidSelect` —el
 * mismo campo, el mismo ícono a la izquierda— y abre un panel con casillas.
 *
 * `options`: `[{ value, label }]`; `value`: la lista elegida; `onChange(lista)`.
 */
export default function FiltroDeVarios({ options, value, onChange, placeholder, icon: Icon, ariaLabel, plural }) {
    const [abierto, setAbierto] = useState(false);
    const cerrar = useCallback(() => setAbierto(false), []);
    const id = useId();
    const { btnRef, caja } = useAnclaje(abierto, cerrar, id);
    const elegidos = new Set(value);
    const marcar = (v, si) => onChange(si ? [...value, v] : value.filter((x) => x !== v));
    const texto = value.length === 0 ? placeholder
        : value.length === 1 ? (options.find((o) => o.value === value[0])?.label ?? placeholder)
            : `${value.length} ${plural}`;

    return (
        <>
            <div className="relative group w-full">
                {Icon && (
                    <div className={`absolute left-4 w-8 h-8 top-1/2 -translate-y-1/2 rounded-xl flex items-center justify-center z-base pointer-events-none
                        ${abierto ? 'text-white bg-brand shadow-sm' : 'bg-surface-card-hover text-brand-text border border-border-card shadow-sm'}`}>
                        <Icon size={15} strokeWidth={2.5} />
                    </div>
                )}
                <button ref={btnRef} type="button" data-surface="input" onClick={() => setAbierto((v) => !v)}
                    aria-expanded={abierto} aria-haspopup="dialog" aria-label={ariaLabel}
                    className={`w-full min-h-[max(40px,var(--tap-min))] flex items-center gap-2 ${Icon ? 'pl-[3.5rem]' : 'pl-4'} pr-10
                        text-body font-bold text-left outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand
                        ${abierto ? 'outline-solid outline-1 outline-offset-[-1px] outline-brand/60' : ''}
                        ${value.length ? 'text-content' : 'text-content-3'}`}>
                    <span className="flex-1 min-w-0 truncate" title={texto}>{texto}</span>
                </button>
                {value.length > 0 ? (
                    <button type="button" onClick={() => onChange([])} aria-label={`Quitar ${ariaLabel.toLowerCase()}`}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-content-3 hover:text-content hover:bg-surface-card-hover">
                        <X size={14} strokeWidth={2.5} />
                    </button>
                ) : (
                    <ChevronDown size={14} strokeWidth={2.5} aria-hidden="true"
                        className={`absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-content-3 transition-transform duration-[var(--dur-base)] ${abierto ? 'rotate-180' : ''}`} />
                )}
            </div>
            <Popover abierto={abierto} caja={caja} id={id} ariaLabel={ariaLabel} lado="izquierda"
                className="w-[300px] max-h-[360px] overflow-y-auto p-2 flex flex-col">
                {options.map((o) => (
                    <Checkbox key={o.value} size="sm" checked={elegidos.has(o.value)} label={o.label}
                        onChange={(si) => marcar(o.value, si)}
                        className="px-2 py-1.5 rounded-xl hover:bg-surface-card-hover" />
                ))}
            </Popover>
        </>
    );
}
