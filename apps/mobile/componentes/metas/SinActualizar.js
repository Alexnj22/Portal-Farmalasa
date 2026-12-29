// La relectura falló y lo de antes sigue en pantalla: se dice, con su salida.
// Gemelo de `AvisoSinActualizar` del portal.
import { View } from 'react-native';
import { Aviso, BotonGrande } from '../formulario/Piezas';

export default function SinActualizar({ motivo, onReintentar, texto = 'No se pudo actualizar. Lo de abajo puede estar atrasado.', margen = 16 }) {
  if (!motivo) return null;
  return (
    <View style={{ marginHorizontal: margen, gap: 8 }}>
      <Aviso tono="cuidado" texto={texto} />
      <BotonGrande texto="Reintentar" borde onPress={onReintentar} />
    </View>
  );
}
