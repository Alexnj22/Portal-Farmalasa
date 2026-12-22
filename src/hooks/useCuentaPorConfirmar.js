import { useEffect, useState } from 'react';
import { fetchCuentaPorConfirmar } from '../data/duiVisto';

/**
 * La cuenta de la app de un cliente, o `null` si no tiene. Es un dato de
 * apoyo: si no se puede leer, la pantalla sigue como si no la tuviera.
 * `vuelta` la vuelve a pedir.
 */
export default function useCuentaPorConfirmar(customerId, vuelta = 0) {
    const [leida, setLeida] = useState(/** @type {{ de: any, cuenta: any }} */ ({ de: null, cuenta: null }));
    useEffect(() => {
        if (!customerId) return undefined;
        let vivo = true;
        fetchCuentaPorConfirmar(customerId)
            .then((cuenta) => { if (vivo) setLeida({ de: customerId, cuenta }); })
            .catch((e) => {
                console.error('useCuentaPorConfirmar:', e);
                if (vivo) setLeida({ de: customerId, cuenta: null });
            });
        return () => { vivo = false; };
    }, [customerId, vuelta]);
    // La del cliente anterior no se muestra sobre el nuevo.
    return leida.de === customerId ? leida.cuenta : null;
}
