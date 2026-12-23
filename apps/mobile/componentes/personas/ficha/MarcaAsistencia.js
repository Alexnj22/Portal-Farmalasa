// ¿La persona marca asistencia? Gemelo de `components/personal/MarcaAsistencia`
// del portal: se guarda aparte de la ficha, lo escribe sólo
// `poner_marca_asistencia` y queda anotado.
import { useState } from 'react';
import { Alert } from 'react-native';
import { useStaffStore } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { hoySV } from '@nucleo/utils/fecha';
import { marcaAsistenciaAlFinal, textoDeMarcaAsistencia } from '@nucleo/utils/marcaAsistencia';
import { BotonGrande, Seccion } from '../../formulario/Piezas';
import { CampoFecha, Interruptor } from '../Formulario';
import { CampoConRotulo } from './Piezas';

export default function MarcaAsistencia({ empleadoId }) {
  const emp = useStaffStore((s) => (s.employees || []).find((e) => String(e.id) === String(empleadoId)));
  const poner = useStaffStore((s) => s.ponerMarcaAsistencia);
  const [cambio, setCambio] = useState(null); // { marca, motivo, desde }
  const [guardando, setGuardando] = useState(false);
  if (!emp) return null;

  const marca = marcaAsistenciaAlFinal(emp);
  const guardar = async () => {
    setGuardando(true);
    try {
      await poner(empleadoId, { ...cambio, desde: cambio.desde || hoySV() });
      setCambio(null);
    } catch (e) {
      console.error('No se pudo cambiar si marca asistencia:', e);
      Alert.alert('No se guardó', mensajeAmigable(e, 'Intenta de nuevo.'));
    } finally { setGuardando(false); }
  };

  return (
    <Seccion titulo="Asistencia">
      <Interruptor primero titulo="Marca asistencia" detalle={textoDeMarcaAsistencia(emp)} valor={cambio ? cambio.marca : marca} deshabilitado={guardando}
        onCambiar={(v) => setCambio(v === marca ? null : { marca: v, motivo: '', desde: hoySV() })} />
      {cambio ? (
        <>
          {!cambio.marca ? (
            <CampoConRotulo rotulo="Por qué no marca" requerido value={cambio.motivo} placeholder="Ej. Por su tipo de contrato"
              onChangeText={(t) => setCambio((c) => ({ ...c, motivo: t }))} />
          ) : null}
          <CampoFecha rotulo="Desde" requerido valor={cambio.desde} desde={hoySV()} onCambiar={(d) => setCambio((c) => ({ ...c, desde: d }))} />
          <BotonGrande texto={guardando ? 'Guardando…' : 'Guardar asistencia'} deshabilitado={guardando || (!cambio.marca && !cambio.motivo.trim())} onPress={guardar} />
        </>
      ) : null}
    </Seccion>
  );
}
