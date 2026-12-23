// «Es el propietario» y «Sale en la planilla». Gemelo de
// `components/personal/EsPropietario` del portal: se guarda aparte de la ficha,
// lo escribe sólo `marcar_propietario` y queda anotado. La ve quien edita salarios.
import { useState } from 'react';
import { Alert } from 'react-native';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { PROPIETARIO, preguntaDePropietario } from '@nucleo/utils/propietario';
import { Seccion } from '../../formulario/Piezas';
import { Interruptor } from '../Formulario';

export default function EsPropietario({ empleadoId }) {
  const { hasPermission } = useAuth();
  const emp = useStaffStore((s) => (s.employees || []).find((e) => String(e.id) === String(empleadoId)));
  const marcar = useStaffStore((s) => s.marcarPropietario);
  const [guardando, setGuardando] = useState(false);
  if (!emp || !hasPermission?.('staff_salary', 'can_edit')) return null;

  const es = emp.es_propietario === true;
  const guardar = async (cambio) => {
    setGuardando(true);
    try {
      await marcar(empleadoId, cambio);
    } catch (e) {
      console.error('No se pudo cambiar la marca de propietario:', e);
      Alert.alert('No se guardó', mensajeAmigable(e, 'Intenta de nuevo.'));
    } finally { setGuardando(false); }
  };
  const preguntar = () => {
    const p = preguntaDePropietario(shortEmployeeName(emp), es);
    Alert.alert(p.titulo, p.texto, [
      { text: 'Cancelar', style: 'cancel' },
      { text: p.boton, onPress: () => guardar({ propietario: !es, enPlanilla: false }) },
    ]);
  };

  return (
    <Seccion titulo="Propietario">
      <Interruptor primero titulo={PROPIETARIO.titulo} detalle={PROPIETARIO.detalle} valor={es} deshabilitado={guardando} onCambiar={preguntar} />
      {es ? (
        <Interruptor titulo={PROPIETARIO.planilla} detalle={PROPIETARIO.detallePlanilla} valor={emp.sale_en_planilla !== false} deshabilitado={guardando}
          onCambiar={(v) => guardar({ propietario: true, enPlanilla: v })} />
      ) : null}
    </Seccion>
  );
}
