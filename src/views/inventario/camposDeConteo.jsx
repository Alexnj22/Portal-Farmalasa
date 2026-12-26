import React from 'react';
import { inputHoverClass } from '@nucleo/utils/inputStyles';

/**
 * Los dos envoltorios de campo del Conteo de inventario.
 *
 * Vivían dentro de `ConteoDetailView` y salieron el 2026-08-23, cuando el alta
 * manual se llevó a su propio archivo para poder diferirla: `Campo` sólo lo usa
 * ese formulario y `CajaFecha` lo usan los dos, así que dejarlos donde estaban
 * habría obligado a importar la vista desde el formulario —o a duplicarlos, que
 * es como se desincronizan—.
 *
 * Lo descubrió una prueba, no el compilador: mover el formulario de archivo dejó
 * `Campo`, `CajaFecha` y `FlaskConical` sin definir, y ni el build ni ESLint lo
 * vieron. Sólo se ve al renderizar (ver `tests/unit/altaManualDeConteo.test.jsx`).
 */

export function Campo({ label, children }) {
    return (
        <div className="flex flex-col gap-1 min-w-0">
            <span className="text-micro font-black uppercase tracking-widest text-content-3 ml-1">{label}</span>
            {children}
        </div>
    );
}

export function CajaFecha({ inerte, titulo, children }) {
    return (
        <div
            role="group"
            title={titulo}
            aria-disabled={inerte || undefined}
            className={`bg-surface-card rounded-2xl border border-divider shadow-sm flex items-center
                h-[max(40px,var(--tap-min))] px-1.5 ${inputHoverClass}
                ${inerte ? 'opacity-60 pointer-events-none' : ''}`}
        >
            {children}
        </div>
    );
}

/**
 * Debajo del campo de lote (2026-11-28): los lotes que el sistema ya tiene de
 * este producto, para tocar en vez de escribir, y el aviso «¿Es el lote X?»
 * cuando lo escrito difiere de uno de ellos en una letra (la «L» del lote
 * impreso, un dígito comido). Escrito mal, al aprobar se crea un lote que no
 * existe. La regla vive en `loteParecido` (gemela de la base).
 */
export function SugerenciaDeLote({ valor, conocidos, parecido, onUsar }) {
    const escrito = String(valor ?? '').trim().toUpperCase();
    const otros = (conocidos ?? []).filter((c) => String(c).toUpperCase() !== escrito);
    if (!parecido && (!otros.length || escrito)) return null;
    return (
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
            {parecido ? (
                <button type="button" onClick={() => onUsar(parecido)}
                    className="text-label font-bold text-warning-text underline underline-offset-2 min-h-[var(--tap-min)] text-left">
                    ¿Es el lote {parecido}? Toca para usarlo.
                </button>
            ) : (
                <>
                    <span className="text-micro text-content-3">Lotes de este producto:</span>
                    {otros.slice(0, 6).map((c) => (
                        <button key={c} type="button" onClick={() => onUsar(c)} data-interactive
                            className="text-label font-bold text-content rounded-full border border-border-card bg-surface-2 px-2.5 py-1 active:scale-[0.97]">
                            {c}
                        </button>
                    ))}
                </>
            )}
        </div>
    );
}
