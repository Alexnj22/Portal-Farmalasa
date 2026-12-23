import { useEffect, useRef } from 'react';

/**
 * El lector de códigos escribe donde esté el foco. Con un producto abierto en el
 * conteo, escanear otra caja dejaba su código en «Cuántos hay» y el Enter del
 * lector lo guardaba (2026-12-23). Esto reconoce la ráfaga y se queda con su
 * Enter: no guarda, no elige un lote y no aprieta el botón que tenga el foco.
 *
 * Se mide con `timeStamp` (cuándo se apretó), no con cuándo se atiende: en una
 * computadora lenta las teclas del lector se atienden espaciadas.
 *
 *   alEmpezar()     primera tecla de cada tanda, antes de que escriba: guarda cómo estaba.
 *   alLeer(codigo)  fue el lector: regresa a como estaba y avisa.
 */
const HUECO_MAXIMO_MS = 50;
// Una persona no sostiene seis teclas a menos de 50 ms, ni tres a menos de 20
// (hay códigos internos así de cortos).
const esDelLector = (teclas, hueco) => teclas >= 6 || (teclas >= 3 && hueco <= 20);
const SIN_ENTER_MS = 150;     // hay lectores que no mandan Enter

export default function useRafagaDelLector(activo, { alEmpezar, alLeer }) {
    const avisos = useRef({ alEmpezar, alLeer });
    useEffect(() => { avisos.current = { alEmpezar, alLeer }; });
    useEffect(() => {
        if (!activo) return undefined;
        let codigo = ''; let ultima = -Infinity; let mayor = 0; let espera = null;
        const entregar = () => { const c = codigo; codigo = ''; clearTimeout(espera); avisos.current.alLeer(c); };
        const alTeclear = (e) => {
            const seguida = e.timeStamp - ultima <= HUECO_MAXIMO_MS && !e.repeat;
            if (e.key === 'Enter') {
                if (seguida && esDelLector(codigo.length, mayor)) { e.preventDefault(); e.stopPropagation(); entregar(); }
                codigo = ''; clearTimeout(espera);
                return;
            }
            if (e.key?.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;   // Shift y compañía no cortan la tanda
            if (seguida) mayor = Math.max(mayor, e.timeStamp - ultima); else { codigo = ''; mayor = 0; avisos.current.alEmpezar(); }
            codigo += e.key; ultima = e.timeStamp;
            clearTimeout(espera);
            if (esDelLector(codigo.length, mayor)) espera = setTimeout(entregar, SIN_ENTER_MS);
        };
        document.addEventListener('keydown', alTeclear, true);
        return () => { document.removeEventListener('keydown', alTeclear, true); clearTimeout(espera); };
    }, [activo]);
}
