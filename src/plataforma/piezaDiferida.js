import { useEffect, useState } from 'react';

/*
 * Piezas de pantalla que se bajan cuando hacen falta y no al entrar (2026-12-24).
 *
 * `React.lazy` no sirve para las dos de aquí: guarda el fallo para siempre y lo
 * lanza al dibujar, así que un tropiezo de red tumbaba la vista entera.
 */

const deFondo = new WeakSet();
const listas = new WeakMap();

/** ¿Falló algo que nadie pidió? Entonces no se avisa de una versión nueva (`main.jsx`). */
export const esFalloDeFondo = (error) => Boolean(error) && typeof error === 'object' && deFondo.has(error);

/** Una pieza que nadie pidió (un aviso): si no llega, `null` y el portal sigue. Nunca lanza. */
export async function traerDeFondo(importar) {
    try {
        return (await importar()).default ?? null;
    } catch (error) {
        if (error && typeof error === 'object') deFondo.add(error);
        console.warn('No se pudo traer una pieza de fondo', error);
        return null;
    }
}

/**
 * Una pieza que la persona abrió. `importar` tiene que ser siempre la misma
 * función. Devuelve `{ Pieza, fallo, reintentar }`; ya traída, sale al primer
 * dibujo.
 */
export function usePiezaDiferida(importar) {
    const [estado, setEstado] = useState(() => ({ Pieza: listas.get(importar) ?? null, fallo: false }));
    const [intento, setIntento] = useState(0);
    const falta = !estado.Pieza;
    useEffect(() => {
        if (!falta) return undefined;
        let vivo = true;
        importar().then((m) => {
            listas.set(importar, m.default);
            if (vivo) setEstado({ Pieza: m.default, fallo: false });
        }).catch((error) => {
            console.error('No se pudo traer una pieza', error);
            if (vivo) setEstado({ Pieza: null, fallo: true });
        });
        return () => { vivo = false; };
    }, [importar, intento, falta]);
    const reintentar = () => { setEstado({ Pieza: null, fallo: false }); setIntento((n) => n + 1); };
    return { ...estado, reintentar };
}
