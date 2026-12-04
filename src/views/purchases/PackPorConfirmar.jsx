// Un pack que cambió desde la última vez que se separó (2026-12-04): Diszasa
// repite el código con otra cantidad adentro. Se pregunta antes de cargarlo.

import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import { guardarParticion } from '@nucleo/data/cargarCompra';
import { partesDePack, preguntaDePack } from '@nucleo/utils/cargaDeCompra';

export default function PackPorConfirmar({ renglon, emisorNit, documentId, proveedor, puedeEditar, onCambio, onGuardado }) {
    const [guardando, setGuardando] = useState(false);
    const [error, setError] = useState('');

    const esIgual = async () => {
        setGuardando(true); setError('');
        const { error: e } = await guardarParticion({
            emisorNit, llave: renglon.llave, partes: partesDePack(renglon),
            descripcion: renglon.descripcion, precio: renglon.costo,
            contexto: { proveedor, descripcion: renglon.descripcion, documento: documentId, confirmado: true },
        });
        setGuardando(false);
        if (e) { setError(e); return; }
        onGuardado();
    };

    return (
        <Notice variant="warning" icon={AlertTriangle} className="mt-2">
            <b>¿Sigue trayendo lo mismo?</b> {preguntaDePack(renglon)}
            {error && <span className="block mt-1 font-bold">{error}</span>}
            {puedeEditar && (
                <span className="mt-2 flex items-center gap-2 flex-wrap">
                    <Button size="xs" loading={guardando} onClick={esIgual}>Sí, trae lo mismo</Button>
                    <Button size="xs" variant="ghost" disabled={guardando} onClick={onCambio}>Cambió</Button>
                </span>
            )}
        </Notice>
    );
}
