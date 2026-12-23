import { useState } from 'react';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { PROPIETARIO, preguntaDePropietario } from '@nucleo/utils/propietario';
import ConfirmModal from '../common/ConfirmModal';
import Switch from '../common/Switch';

/**
 * «Es el propietario» y «Sale en la planilla» (2026-12-23). Se guarda aparte de
 * la ficha: lo escribe sólo `marcar_propietario`, que comprueba el permiso y lo
 * anota. La ve quien edita salarios.
 */
export default function EsPropietario({ empleadoId }) {
    const { hasPermission } = useAuth();
    const emp = useStaffStore((s) => (s.employees || []).find((e) => String(e.id) === String(empleadoId)));
    const marcar = useStaffStore((s) => s.marcarPropietario);
    const showToast = useToastStore((s) => s.showToast);
    const [preguntando, setPreguntando] = useState(false);
    const [guardando, setGuardando] = useState(false);
    if (!emp || !hasPermission('staff_salary', 'can_edit')) return null;

    const es = emp.es_propietario === true;
    const enPlanilla = emp.sale_en_planilla !== false;
    const guardar = async (cambio) => {
        setGuardando(true);
        try {
            await marcar(empleadoId, cambio);
            showToast('Guardado', 'Quedó anotado en la bitácora.', 'success');
        } catch (e) {
            console.error('No se pudo cambiar la marca de propietario:', e);
            showToast('No se guardó', mensajeAmigable(e, 'Intenta de nuevo.'), 'error');
        } finally { setGuardando(false); setPreguntando(false); }
    };
    const pregunta = preguntaDePropietario(shortEmployeeName(emp), es);
    const fila = (titulo, detalle, checked, onChange) => (
        <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
                <p className="text-body-sm font-black text-content">{titulo}</p>
                <p className="text-caption font-medium text-content-3 leading-snug">{detalle}</p>
            </div>
            <Switch checked={checked} label={titulo} disabled={guardando} onChange={onChange} />
        </div>
    );

    return (
        <div className="mt-4 pt-4 border-t border-divider space-y-3">
            {fila(PROPIETARIO.titulo, PROPIETARIO.detalle, es, () => setPreguntando(true))}
            {es && fila(PROPIETARIO.planilla, PROPIETARIO.detallePlanilla, enPlanilla, (v) => guardar({ propietario: true, enPlanilla: v }))}
            {preguntando && (
                <ConfirmModal isOpen onClose={() => !guardando && setPreguntando(false)}
                    onConfirm={() => guardar({ propietario: !es, enPlanilla: false })}
                    title={pregunta.titulo} message={pregunta.texto} confirmText={pregunta.boton}
                    isDestructive={false} isProcessing={guardando} />
            )}
        </div>
    );
}
