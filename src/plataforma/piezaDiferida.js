import { useEffect, useRef, useState } from 'react';
import { marcarVersionNueva } from '@nucleo/utils/versionNueva';

/*
 * Piezas de pantalla que se bajan cuando hacen falta y no al entrar (2026-12-24).
 *
 * `React.lazy` no sirve para las dos de aquí: guarda el fallo para siempre y lo
 * lanza al dibujar, así que un tropiezo de red tumbaba la vista entera.
 */

const deFondo = new WeakSet();
const listas = new WeakMap();

/** Quien pidió la pieza ya se ocupa de su fallo. */
export const marcarAtendido = (error) => { if (error && typeof error === 'object') deFondo.add(error); };

/** ¿El fallo ya está atendido? Entonces no se avisa de una versión nueva (`main.jsx`). */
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

/*
 * Pedirla otra vez con la misma dirección no sirve: Chrome guarda el fallo y ni
 * sale a la red (medido 2026-12-24). La dirección viene en el mensaje del error;
 * con un `?r=` al final es otra para el navegador y el mismo archivo.
 */
export function direccionDeReintento(error, intento, origen = globalThis.location?.origin) {
    const url = String(error?.message ?? '').match(/https?:\/\/\S+?\.js(?=$|[?\s])/)?.[0];
    return url && origen && url.startsWith(`${origen}/`) ? `${url}?r=${intento}` : null;
}
/** Compilada, la pieza puede venir junto con otras: entonces va dentro, como un módulo aparte. */
export const moduloDe = (m) => (m.default ? m
    : Object.values(m).find((v) => v?.[Symbol.toStringTag] === 'Module' && v.default)) ?? null;
const traerOtraVez = async (importar, error, intento) => {
    const url = direccionDeReintento(error, intento);
    if (!url) return importar();
    return moduloDe(await import(/* @vite-ignore */ url)) ?? importar();
};

/**
 * Una pieza que la persona abrió. `importar` tiene que ser siempre la misma
 * función. Devuelve `{ Pieza, fallo, reintentar }`; ya traída, sale al primer
 * dibujo.
 */
export function usePiezaDiferida(importar) {
    const [estado, setEstado] = useState(() => ({ Pieza: listas.get(importar) ?? null, fallo: false }));
    const [intento, setIntento] = useState(0);
    const falta = !estado.Pieza;
    const ultimo = useRef(null);
    useEffect(() => {
        if (!falta) return undefined;
        let vivo = true;
        (intento ? traerOtraVez(importar, ultimo.current, intento) : importar()).then((m) => {
            listas.set(importar, m.default);
            if (vivo) setEstado({ Pieza: m.default, fallo: false });
        }).catch((error) => {
            console.error('No se pudo traer una pieza', error);
            ultimo.current = error;
            // El primer fallo se resuelve ahí mismo, con «Reintentar». Si se repite,
            // puede que la pieza ya no exista: sale el de versión nueva. Se marca
            // aquí porque el `?r=` lo pide el navegador y Vite no se entera del fallo.
            if (intento) marcarVersionNueva({ bloqueado: true });
            else if (error && typeof error === 'object') deFondo.add(error);
            if (vivo) setEstado({ Pieza: null, fallo: true });
        });
        return () => { vivo = false; };
    }, [importar, intento, falta]);
    const reintentar = () => { setEstado({ Pieza: null, fallo: false }); setIntento((n) => n + 1); };
    return { ...estado, reintentar };
}
