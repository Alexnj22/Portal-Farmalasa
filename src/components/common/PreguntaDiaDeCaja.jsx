import { useEffect, useState } from 'react';
import { instalarPreguntaDeDia } from '@nucleo/utils/preguntaDiaDeCaja';
import { dialogoDiferido } from '@nucleo/utils/dialogoDiferido';

const ConfirmModal = dialogoDiferido(() => import('./ConfirmModal'));

/* Una sola vez, en `App`: la pregunta la hace `src/data/bolsas.js` desde
 * cualquier pantalla que mueva dinero. Cerrarla sin contestar es «No». */
export default function PreguntaDiaDeCaja() {
    const [p, setP] = useState(null);
    useEffect(() => instalarPreguntaDeDia((datos) => new Promise((listo) => setP({ ...datos, listo }))), []);
    const contestar = (si) => { p?.listo(si); setP((a) => (a ? { ...a, listo: () => {}, cerrada: true } : a)); };
    return (
        <ConfirmModal isOpen={!!p && !p.cerrada} title={p?.titulo} message={p?.texto} isDestructive={false}
            confirmText="Sí, fue hoy" cancelText="No" onConfirm={() => contestar(true)} onClose={() => contestar(false)} />
    );
}
