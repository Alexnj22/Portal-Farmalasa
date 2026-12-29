import React, { useState } from 'react';
import { AlertTriangle, Power, RotateCw } from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import PromptModal from '../../components/common/PromptModal';
import { useToastStore } from '@nucleo/store/toastStore';
import { accionDeSucursal, estadoDeSucursal, pendientesDeSucursal, useAjustesDeSucursal } from '@nucleo/hooks/useAjustesDeSucursal';

/** Los pedidos de una sucursal: en qué va, qué le falta y sus dos botones. La base decide quién los ve. */
export default function AjustesDeSucursal({ puede }) {
    const { filas, error, ocupada, cargar, reintentar, apagar } = useAjustesDeSucursal(puede);
    const [porApagar, setPorApagar] = useState(null);
    const avisar = (r, bien) => useToastStore.getState().showToast(r.error ? 'No se guardó' : 'Listo', r.error ?? r.detalle ?? bien, r.error ? 'error' : 'success');

    if (error) {
        return (
            <div className="px-2 pt-4">
                <Notice variant="danger" icon={AlertTriangle} action={<Button size="sm" variant="secondary" onClick={cargar}>Reintentar</Button>}>{error}</Notice>
            </div>
        );
    }
    if (!filas.length) return null;

    return (
        <div className="px-2 pt-4 flex flex-col gap-3">
            {filas.map((s) => {
                const estado = estadoDeSucursal(s);
                const accion = accionDeSucursal(s);
                const faltan = pendientesDeSucursal(s);
                return (
                    <div key={s.branch_id} data-surface="card" className="p-4 flex flex-wrap items-center gap-x-4 gap-y-3">
                        <div className="flex-1 min-w-[220px]">
                            <div className="flex items-center gap-2 flex-wrap">
                                <p className="text-body-lg font-bold text-content">{s.nombre || `Sucursal ${s.branch_id}`}</p>
                                <Badge variant={estado.tono} dot>{estado.texto}</Badge>
                            </div>
                            {faltan.map((t) => <p key={t} className="text-body-sm text-content-2 mt-1">{t}</p>)}
                        </div>
                        {s.puede_reintentar && (
                            <Button size="sm" icon={s.estado === 'apagada' ? Power : RotateCw} loading={ocupada === s.branch_id} disabled={ocupada !== null}
                                onClick={async () => avisar(await reintentar(s.branch_id), accion.listo)}>{accion.texto}</Button>
                        )}
                        {s.puede_apagar && (
                            <Button size="sm" variant="secondary" icon={Power} loading={ocupada === s.branch_id} disabled={ocupada !== null}
                                onClick={() => setPorApagar(s)}>Apagar</Button>
                        )}
                    </div>
                );
            })}
            <PromptModal isOpen={!!porApagar} onClose={() => setPorApagar(null)} required destructive isProcessing={ocupada !== null}
                title={`¿Apagar ${porApagar?.nombre || 'la sucursal'}?`}
                message="Deja de recibir pedidos y sus productos salen del Mín/Máx de Bodega."
                placeholder="Escribe el motivo" confirmText="Apagar"
                onConfirm={async (motivo) => {
                    const r = await apagar(porApagar.branch_id, motivo);
                    avisar(r, 'La sucursal quedó apagada.');
                    if (!r.error) setPorApagar(null); // si falló, el motivo sigue ahí
                }} />
        </div>
    );
}
