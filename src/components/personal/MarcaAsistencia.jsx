import { useState } from 'react';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { hoySV } from '@nucleo/utils/fecha';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { marcaAsistenciaAlFinal, textoDeMarcaAsistencia } from '@nucleo/utils/marcaAsistencia';
import Button from '../common/Button';
import LiquidDatePicker from '../common/LiquidDatePicker';
import PortalInput from '../common/PortalInput';
import Switch from '../common/Switch';

/**
 * ¿La persona marca asistencia? (2026-12-23) Se guarda aparte de la ficha: lo
 * escribe sólo `poner_marca_asistencia`, que comprueba el permiso y lo anota.
 */
export default function MarcaAsistencia({ empleadoId }) {
    const emp = useStaffStore((s) => (s.employees || []).find((e) => String(e.id) === String(empleadoId)));
    const poner = useStaffStore((s) => s.ponerMarcaAsistencia);
    const showToast = useToastStore((s) => s.showToast);
    const [cambio, setCambio] = useState(null); // { marca, motivo, desde }
    const [guardando, setGuardando] = useState(false);
    if (!emp) return null;

    const marca = marcaAsistenciaAlFinal(emp);
    const faltaMotivo = cambio && !cambio.marca && !cambio.motivo.trim();
    const guardar = async () => {
        setGuardando(true);
        try {
            await poner(empleadoId, { ...cambio, desde: cambio.desde || hoySV() });
            setCambio(null);
            showToast('Guardado', 'Quedó anotado en la bitácora.', 'success');
        } catch (e) {
            console.error('No se pudo cambiar si marca asistencia:', e);
            showToast('No se guardó', mensajeAmigable(e, 'Intenta de nuevo.'), 'error');
        } finally { setGuardando(false); }
    };

    return (
        <div className="mt-4 pt-4 border-t border-divider space-y-3">
            <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                    <p className="text-body-sm font-black text-content">Marca asistencia</p>
                    <p className="text-caption font-medium text-content-3 leading-snug">{textoDeMarcaAsistencia(emp)}</p>
                </div>
                <Switch checked={cambio ? cambio.marca : marca} label="Marca asistencia" disabled={guardando}
                    onChange={(v) => setCambio(v === marca ? null : { marca: v, motivo: '', desde: hoySV() })} />
            </div>
            {cambio && (
                <div data-surface="card" className="p-4 space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {!cambio.marca && (
                            <PortalInput label="Por qué no marca" value={cambio.motivo} required placeholder="Ej. Por su tipo de contrato"
                                onChange={(e) => setCambio((c) => ({ ...c, motivo: e.target.value }))} />
                        )}
                        <div className="relative z-tabs">
                            <label className={rotuloCampo('text-content-3')}>Desde</label>
                            <LiquidDatePicker value={cambio.desde} onChange={(d) => setCambio((c) => ({ ...c, desde: d }))} />
                        </div>
                    </div>
                    <div className="flex justify-end gap-2">
                        <Button variant="secondary" disabled={guardando} onClick={() => setCambio(null)}>Cancelar</Button>
                        <Button disabled={guardando || faltaMotivo} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar asistencia'}</Button>
                    </div>
                </div>
            )}
        </div>
    );
}
