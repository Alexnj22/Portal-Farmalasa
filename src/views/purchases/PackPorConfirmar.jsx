// Un pack de Diszasa por decidir (2026-12-04): ¿se separa o se vende así?, o uno
// que cambió desde la última vez. Se pregunta antes de cargarlo.

import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import { guardarParticion } from '@nucleo/data/cargarCompra';
import { preguntaDePack } from '@nucleo/utils/cargaDeCompra';

export default function PackPorConfirmar({ renglon, emisorNit, documentId, proveedor, puedeEditar, onCambio, onGuardado }) {
    const [guardando, setGuardando] = useState(false);
    const [error, setError] = useState('');

    const q = preguntaDePack(renglon);

    const guardar = async () => {
        setGuardando(true); setError('');
        const { error: e } = await guardarParticion({
            emisorNit, llave: renglon.llave, partes: q.partes,
            descripcion: renglon.descripcion, precio: renglon.costo,
            contexto: { proveedor, descripcion: renglon.descripcion, documento: documentId, confirmado: true },
        });
        setGuardando(false);
        if (e) { setError(e); return; }
        onGuardado();
    };

    return (
        <Notice variant="warning" icon={AlertTriangle} className="mt-2">
            <b>{q.titulo}</b> {q.texto}
            {error && <span className="block mt-1 font-bold">{error}</span>}
            {puedeEditar && (
                <span className="mt-2 flex items-center gap-2 flex-wrap">
                    <Button size="xs" loading={guardando} onClick={guardar}>{q.guardar}</Button>
                    <Button size="xs" variant="secondary" disabled={guardando} onClick={onCambio}>{q.separar}</Button>
                </span>
            )}
        </Notice>
    );
}
