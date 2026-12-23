import { useCallback, useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import Button from '../common/Button';
import ConfirmModal from '../common/ConfirmModal';
import LiquidSelect from '../common/LiquidSelect';
import PortalInput from '../common/PortalInput';
import { useToastStore } from '@nucleo/store/toastStore';
import { agregarPosDeTarjeta, fetchPosDeTarjeta, quitarPosDeTarjeta } from '@nucleo/data/posDeTarjeta';
import { BANCOS_DE_POS, motivoDePos, rotuloDePos } from '@nucleo/utils/posDeTarjeta';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';

const avisar = (texto, tono) => useToastStore.getState().showToast('POS de tarjeta', texto, tono);

/** Los POS con que cada sucursal cobra con tarjeta: verlos, agregar uno y quitarlo. */
export default function PosDeTarjeta({ sucursales, puedeEditar, onCambio }) {
    const [pos, setPos] = useState([]);
    const [nuevo, setNuevo] = useState(null);   // { branch_id, terminal, entidad }
    const [aQuitar, setAQuitar] = useState(null);
    const [ocupado, setOcupado] = useState(false);

    const recargar = useCallback(() => fetchPosDeTarjeta().then(({ pos: p, error }) => {
        if (error) avisar(mensajeAmigable(error), 'error'); else setPos(p);
    }), []);
    useEffect(() => { recargar(); }, [recargar]);

    const guardar = async (accion, listo) => {
        setOcupado(true);
        const { error } = await accion();
        if (error) avisar(mensajeAmigable(error), 'error');
        else { avisar(listo, 'success'); setNuevo(null); await recargar(); onCambio?.(); }
        setOcupado(false);
    };
    const agregar = () => {
        const motivo = motivoDePos(nuevo.terminal, nuevo.entidad);
        if (motivo) { avisar(motivo, 'warning'); return; }
        guardar(() => agregarPosDeTarjeta(nuevo.branch_id, nuevo.terminal, nuevo.entidad), 'POS agregado.');
    };

    return (<>
        <span className="text-micro font-semibold text-content-2 px-1 pt-2">POS de tarjeta</span>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {sucursales.map((s) => {
                const suyos = pos.filter((p) => Number(p.branch_id) === Number(s.branch_id));
                const abierto = nuevo?.branch_id === s.branch_id;
                return (
                    <div key={s.branch_id} data-surface="card" className="flex flex-col gap-2 px-4 py-3">
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-label font-medium text-content-1">{s.sucursal}</span>
                            {puedeEditar && !abierto && (
                                <Button size="sm" variant="ghost" icon={Plus} aria-label={`Agregar un POS en ${s.sucursal}`}
                                    onClick={() => setNuevo({ branch_id: s.branch_id, terminal: '', entidad: '' })}>Agregar</Button>
                            )}
                        </div>
                        {suyos.length ? suyos.map((p) => (
                            <div key={p.id} className="flex items-center justify-between gap-3">
                                <span className="text-caption text-content-2 tabular-nums">{rotuloDePos(p)}</span>
                                {puedeEditar && (
                                    <Button size="sm" variant="ghost" icon={X} disabled={ocupado}
                                        aria-label={`Quitar el POS ${rotuloDePos(p)}`} onClick={() => setAQuitar({ ...p, sucursal: s.sucursal })} />
                                )}
                            </div>
                        )) : !abierto && <span className="text-micro text-content-3">Sin POS registrado</span>}
                        {abierto && (
                            <div className="flex flex-col gap-2">
                                <PortalInput name="posTerminal" label="Número del POS" inputMode="numeric" value={nuevo.terminal}
                                    helperText="Los 8 dígitos que dice el voucher." placeholder="00000000"
                                    onChange={(e) => setNuevo({ ...nuevo, terminal: e.target.value.replace(/\D/g, '').slice(0, 8) })} />
                                <LiquidSelect label="Banco" value={nuevo.entidad} options={BANCOS_DE_POS} clearable={false}
                                    placeholder="Elige el banco" onChange={(v) => setNuevo({ ...nuevo, entidad: v || '' })} />
                                <div className="flex justify-end gap-2">
                                    <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setNuevo(null)}>Cancelar</Button>
                                    <Button size="sm" disabled={ocupado} onClick={agregar}>Guardar POS</Button>
                                </div>
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
        <ConfirmModal isOpen={Boolean(aQuitar)} onClose={() => setAQuitar(null)} confirmText="Quitar"
            title="¿Quitar este POS?"
            message={aQuitar ? `${aQuitar.sucursal} ya no podrá cobrar con ${rotuloDePos(aQuitar)}.` : ''}
            onConfirm={() => { const p = aQuitar; setAQuitar(null); guardar(() => quitarPosDeTarjeta(p.id), 'POS quitado.'); }} />
    </>);
}
