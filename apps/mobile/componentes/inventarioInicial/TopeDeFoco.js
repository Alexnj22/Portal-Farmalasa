// Android: va al principio y al final de un deslizable con campos para escribir.
//
// Al enfocar un campo, Android pregunta cuál hay hacia abajo y cuál hacia arriba.
// Si en el deslizable no hay otro, React Native lo busca recorriendo la pantalla
// mientras puede estarse pintando, y la app se cierra (28-dic-2026,
// `findNextFocusableElement`). Estos campos invisibles hacen que siempre haya
// uno. Nadie debe quedarse en ellos: si el foco les llega, lo sueltan.
import { useRef } from 'react';
import { Platform, TextInput, View } from 'react-native';

export default function TopeDeFoco({ arriba = false }) {
  const campo = useRef(null);
  if (Platform.OS !== 'android') return null;
  return (
    <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: 0, right: 0, height: 1, opacity: 0, ...(arriba ? { top: 0 } : { bottom: 0 }) }}>
      <TextInput ref={campo} showSoftInputOnFocus={false} caretHidden onFocus={() => campo.current?.blur()} style={{ height: 1, padding: 0 }} />
    </View>
  );
}
