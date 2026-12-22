// El espacio de la barra de estado en las hojas (2026-12-21). En iOS una hoja
// (`pageSheet`, `presentation: 'modal'`) nace debajo de la barra; en Android
// ocupa toda la pantalla, y el título y «Cerrar» quedaban encima de la hora y
// la batería. Va como primer hijo de la hoja; `useAireArriba` es la misma
// medida para lo que se posiciona a mano.
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function useAireArriba() {
  const { top } = useSafeAreaInsets();
  return Platform.OS === 'android' ? top : 0;
}

export default function AireArriba() {
  const alto = useAireArriba();
  return alto ? <View style={{ height: alto }} /> : null;
}
