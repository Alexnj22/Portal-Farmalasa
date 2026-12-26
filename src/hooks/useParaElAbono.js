// Lo que hay que saber ANTES de cobrar un crédito, para el portal
// (`CuentasPorCobrarView`) y la app (`cobrar-credito`): las otras cuentas del
// cliente y la lista de POS. `null` es que no se pudo leer: ahí se dice, y no
// se cobra con un papel que podría cubrir cuentas que no se están viendo.
import { useCallback, useEffect, useState } from 'react';
import { fetchCreditosDelCliente, fetchPosProveedores } from '../data/creditos';

const VACIO = Object.freeze([]);
const oNulo = (p) => Promise.resolve(p).catch((e) => { console.error('para el abono:', e?.message || e); return null; });

export default function useParaElAbono(creditoId) {
    const [vuelta, setVuelta] = useState(0);
    const [leido, setLeido] = useState(/** @type {{ de: string | null, credito: any, cuentas: any, pos: any }} */ ({ de: null, credito: null, cuentas: null, pos: null }));
    const de = `${creditoId}|${vuelta}`;
    useEffect(() => {
        let vivo = true;
        Promise.all([oNulo(fetchCreditosDelCliente(creditoId)), oNulo(fetchPosProveedores())])
            .then(([cuentas, pos]) => { if (vivo) setLeido({ de, credito: creditoId, cuentas, pos }); });
        return () => { vivo = false; };
    }, [creditoId, de]);
    const releer = useCallback(() => setVuelta((n) => n + 1), []);
    const listo = leido.de === de;
    /* Mientras se vuelve a intentar vale lo último leído de ESTE crédito: lo que
     * faltó sigue faltando y el aviso se queda en su sitio. Si se quita, lo de
     * abajo sube y el segundo toque cae en otro botón. */
    const vale = leido.credito === creditoId;
    return {
        leyendo: !listo, releyendo: !listo && vale, releer,
        hermanos: (vale && leido.cuentas) || VACIO, cuentasLeidas: vale && !!leido.cuentas,
        posDisponibles: (vale && leido.pos) || VACIO, posLeidos: vale && !!leido.pos,
    };
}
