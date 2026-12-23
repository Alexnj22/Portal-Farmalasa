// La hoja que tapa la pantalla. En la app es el Modal de siempre; en la web se
// queda dentro de la columna (Hoja.web.js). `columna` sólo le sirve a la web.
import { Modal, Platform, View } from 'react-native';
import { useSafeAreaFrame } from 'react-native-safe-area-context';

// Android crea el Modal con el alto de la pantalla SIN las barras del sistema y
// lo corrige al dibujarlo. Si esa corrección no llega, abajo queda una franja
// con la pantalla de atrás y el final de la hoja se corta (medido 2026-12-23 en
// el encargo: 2200 px de 2400). El mínimo es el alto real de la ventana.
function AltoCompleto({ children }) {
  const { height } = useSafeAreaFrame();
  return <View style={{ flex: 1, minHeight: height }}>{children}</View>;
}

// eslint-disable-next-line no-unused-vars
export default function Hoja({ columna, children, ...resto }) {
  return <Modal {...resto}>{Platform.OS === 'android' ? <AltoCompleto>{children}</AltoCompleto> : children}</Modal>;
}
