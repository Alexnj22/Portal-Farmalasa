// Android: va al final de un deslizable con campos para escribir.
//
// Al enfocar un campo, Android pregunta cuál sigue hacia abajo. Si en el
// deslizable no hay otro, React Native lo busca recorriendo la pantalla mientras
// puede estarse pintando, y la app se cierra (28-dic-2026, `findNextFocusableElement`).
// Este campo invisible hace que siempre haya uno. Nadie llega a él: «Siguiente»
// lo decide cada pantalla.
import { Platform, TextInput, View } from 'react-native';

export default function TopeDeFoco() {
  if (Platform.OS !== 'android') return null;
  return (
    <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={{ height: 1, opacity: 0 }}>
      <TextInput showSoftInputOnFocus={false} caretHidden style={{ height: 1, padding: 0 }} />
    </View>
  );
}
