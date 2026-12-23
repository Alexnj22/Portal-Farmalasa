// La barra sobre el teclado numérico (sólo iOS): un botón a la derecha, como
// la de los formularios del sistema.
import { InputAccessoryView, Pressable, Text, View } from 'react-native';
import { colorSistema } from './sistema';

export default function BarraTeclado({ id, etiqueta, color, alTocar }) {
  return (
    <InputAccessoryView nativeID={id}>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 8,
        backgroundColor: colorSistema.barra, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
        <Pressable onPress={alTocar} accessibilityRole="button" hitSlop={6}
          style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, opacity: pressed ? 0.5 : 1 })}>
          <Text style={{ fontSize: 17, fontWeight: '600', color }}>{etiqueta}</Text>
        </Pressable>
      </View>
    </InputAccessoryView>
  );
}
