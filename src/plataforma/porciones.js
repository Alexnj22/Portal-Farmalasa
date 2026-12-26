import { leerEstadoVersion, revisarVersion } from '@nucleo/utils/versionNueva';
import { direccionDeReintento, marcarAtendido } from './piezaDiferida';

/*
 * Una parte del store que se baja aparte (2026-12-25). Si no llega:
 *  - se puede volver a intentar: la segunda vez va con otra dirección, porque
 *    Chrome guarda el fallo de la primera y ni sale a la red;
 *  - no sale el diálogo que pide actualizar, que se llevaría lo escrito: se
 *    pregunta si de verdad hay otra versión y se dice.
 */
const VERSION_NUEVA = 'El portal tiene una versión nueva. Actualiza la página e intenta de nuevo.';

// Con señal y aun así la segunda vez tampoco llega: falló un archivo del que ésta
// depende, y ése el navegador no lo vuelve a pedir hasta actualizar la página.
const HAY_QUE_ACTUALIZAR = 'El portal no terminó de cargar. Actualiza la página e intenta de nuevo.';
const paraLaPersona = (texto) => Object.assign(new Error(texto), { userFacing: true });

const buscar = (m, nombre) => m[nombre]
    ?? Object.values(m).find((v) => v?.[Symbol.toStringTag] === 'Module' && v[nombre])?.[nombre];

export function bajarPorcion(importar, nombre, { otraVez = (url) => import(/* @vite-ignore */ url) } = {}) {
    let fallo = null;
    let intento = 0;
    return async () => {
        const url = fallo && direccionDeReintento(fallo, ++intento);
        try {
            const crear = buscar(await (url ? otraVez(url) : importar()), nombre);
            if (!crear) throw new Error(`falta ${nombre}`);
            fallo = null;
            return crear;
        } catch (error) {
            fallo = fallo ?? error;
            marcarAtendido(error);
            const publicada = await revisarVersion({ forzar: true }).catch(() => null);
            if (leerEstadoVersion().hay) throw paraLaPersona(VERSION_NUEVA);
            if (url && publicada) throw paraLaPersona(HAY_QUE_ACTUALIZAR);
            throw error;
        }
    };
}
