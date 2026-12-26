import React, { useEffect, useState } from 'react';
import { traerDeFondo } from '../../plataforma/piezaDiferida';

/**
 * La barra de la meta de hoy, bajada después de entrar a Efectivo (2026-12-26).
 * Sólo informa: si no llega no se dibuja, igual que cuando la meta no se lee.
 */
export default function MetaDelDiaDiferida(props) {
    const [pieza, setPieza] = useState(null);
    useEffect(() => {
        let vivo = true;
        traerDeFondo(() => import('./MetaDelDia')).then((Meta) => { if (vivo && Meta) setPieza({ Meta }); });
        return () => { vivo = false; };
    }, []);
    return pieza ? <pieza.Meta {...props} /> : null;
}
