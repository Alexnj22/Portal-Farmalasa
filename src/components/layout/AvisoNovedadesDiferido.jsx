import React, { useEffect, useState } from 'react';
import { traerDeFondo } from '../../plataforma/piezaDiferida';

/**
 * La pantalla «Hay novedades» se baja después de entrar (2026-12-24): traía al
 * arranque el texto de todas las novedades para mostrarlas una vez por quincena.
 *
 * Si no llega, no pasa nada y nada queda como visto: sale la próxima vez que
 * entre. Si llega cuando la persona ya empezó a usar el portal, tampoco sale,
 * porque tapa la pantalla y se lleva a Novedades lo que estaba haciendo.
 */
export default function AvisoNovedadesDiferido(props) {
    const { empId, hasPermission } = props;
    const toca = Boolean(empId) && Boolean(hasPermission?.('novedades', 'can_view'));
    const [pieza, setPieza] = useState(null);
    const [enUso, setEnUso] = useState(false);

    useEffect(() => {
        if (!toca) return undefined;
        let vivo = true;
        traerDeFondo(() => import('./AvisoNovedades')).then((Aviso) => { if (vivo && Aviso) setPieza({ Aviso }); });
        return () => { vivo = false; };
    }, [toca]);

    useEffect(() => {
        const empezo = () => setEnUso(true);
        const como = { capture: true, once: true };
        window.addEventListener('pointerdown', empezo, como);
        window.addEventListener('keydown', empezo, como);
        return () => {
            window.removeEventListener('pointerdown', empezo, como);
            window.removeEventListener('keydown', empezo, como);
        };
    }, []);

    if (!toca || !pieza) return null;
    return <pieza.Aviso {...props} enUso={enUso} />;
}
