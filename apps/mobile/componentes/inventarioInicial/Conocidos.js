import { Text, View } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from './piel/Formulario';
import { Rotulo } from './piel/carga';

// Lo que ya tenemos guardado, a un toque.
export default function Conocidos({ titulo, opciones, onElegir }) {
  if (!opciones.length) return null;
  return (
    <View style={{ gap: 6 }}>
      <Rotulo>{titulo}</Rotulo>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {opciones.map((o) => (
          <Pressable key={o.k} onPress={onElegir ? () => onElegir(o.valor) : undefined} disabled={!onElegir} accessibilityRole="button"
            style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 22, backgroundColor: colorSistema.acentoTinte, opacity: pressed ? 0.6 : 1 })}>
            <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{o.texto}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
