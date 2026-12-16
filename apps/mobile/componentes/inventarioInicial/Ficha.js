// Una ficha de filtro que se enciende y se apaga; varias a la vez.
import { Text } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from './piel/Formulario';
import { MARCA } from './piel/marca';

export default function Ficha({ texto, activa, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!activa }}
      style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 22, borderWidth: 1,
        borderColor: activa ? MARCA.azulClaro : colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ color: activa ? MARCA.azulClaro : colorSistema.texto, fontSize: 15, fontWeight: activa ? '700' : '500' }}>{activa ? `✓ ${texto}` : texto}</Text>
    </Pressable>
  );
}
