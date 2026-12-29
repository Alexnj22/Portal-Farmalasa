import { useCallback, useEffect, useRef, useState } from 'react';
import { mensajeAmigable } from '../utils/errorMessages';

/**
 * @typedef {{ clave: string|null, datos: any, error: string|null, sinActualizar: string|null }} Estado
 * @typedef {object} Opciones
 * @property {string} [clave]
 * @property {number} [vuelta]
 * @property {string | ((err: any) => string)} [fallo]
 * @property {(datos: any, antes: any) => void} [alLlegar]
 */

/** @type {Estado} */
const NADA = { clave: null, datos: null, error: null, sinActualizar: null };

/**
 * Una carga que, al releer, no quita lo que ya está en pantalla.
 *
 * `clave` dice DE QUÉ son los datos (el mes, la sucursal): si cambia, es otra
 * cosa y `cargando` pide el esqueleto. `vuelta` es «algo se guardó»: se relee
 * con la lista puesta, y si esa relectura falla la lista sigue ahí y
 * `sinActualizar` trae el motivo. Sin esto, confirmar una meta cambiaba la
 * lista entera por el esqueleto y la página se iba arriba.
 *
 * `alLlegar(datos, antes)` corre junto con cada lectura buena; `antes` es la
 * anterior de la MISMA clave, o `null`.
 *
 * @param {() => Promise<any>} pedir
 * @param {Opciones} [opciones]
 */
export function useCargaEnSuSitio(pedir, { clave = '', vuelta = 0, fallo, alLlegar } = {}) {
    const [estado, setEstado] = useState(NADA);
    const [intento, setIntento] = useState(0);
    const ultima = useRef(NADA);
    const vivas = useRef(/** @type {Opciones & { pedir: () => Promise<any> }} */ ({ pedir, alLlegar, fallo, clave }));
    const turno = useRef(0);
    useEffect(() => { vivas.current = { pedir, alLlegar, fallo, clave }; });

    useEffect(() => {
        const mio = ++turno.current;
        const vigente = () => turno.current === mio;
        const poner = (e) => { ultima.current = e; setEstado(e); };
        const anterior = () => (ultima.current.clave === clave && !ultima.current.error ? ultima.current : null);
        // Otra lectura en camino: el aviso de la anterior ya no dice nada.
        if (ultima.current.sinActualizar) poner({ ...ultima.current, sinActualizar: null });
        vivas.current.pedir().then((datos) => {
            if (!vigente()) return;
            vivas.current.alLlegar?.(datos, anterior()?.datos ?? null);
            poner({ clave, datos, error: null, sinActualizar: null });
        }).catch((err) => {
            if (!vigente()) return;
            const motivo = typeof vivas.current.fallo === 'function' ? vivas.current.fallo(err) : mensajeAmigable(err, vivas.current.fallo);
            const previa = anterior();
            poner(previa ? { ...previa, sinActualizar: motivo } : { ...NADA, clave, error: motivo });
        });
        return () => { turno.current += 1; };
    }, [clave, vuelta, intento]);

    // Reintentar se nota: el aviso se quita mientras lee. Tras un error de la
    // primera carga no hay lista que cuidar y vuelve el esqueleto.
    const releer = useCallback(() => {
        const e = ultima.current;
        if (e.error || e.sinActualizar) { ultima.current = e.error ? NADA : { ...e, sinActualizar: null }; setEstado(ultima.current); }
        setIntento((n) => n + 1);
    }, []);

    // Lo que devolvió la propia escritura ya es lo último: vale más que una
    // lectura que venía en camino. Si ya se está viendo otra clave, no la toca.
    const poner = useCallback((datos) => {
        if (vivas.current.clave !== clave) return;
        turno.current += 1;
        ultima.current = { clave, datos, error: null, sinActualizar: null };
        setEstado(ultima.current);
    }, [clave]);

    const mia = estado.clave === clave ? estado : NADA;
    return { datos: mia.datos, cargando: mia.clave === null, error: mia.error, sinActualizar: mia.sinActualizar, releer, poner };
}
