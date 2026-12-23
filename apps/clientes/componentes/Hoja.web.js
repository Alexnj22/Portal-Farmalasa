// En la computadora la hoja ocupaba toda la ventana (2026-12-23, «cuida que
// todo quede dentro del ancho»): va en la columna de la app, con la pantalla
// oscurecida a los lados. En un teléfono la columna es la ventana entera.
//
// `columna`: también una hoja transparente (historias, fotos) va en la
// columna. Sin ella, una transparente trae su propio velo y se deja como está.
import { Modal, useWindowDimensions, View } from 'react-native';
import { COLUMNA } from './MargenWeb';

export default function Hoja({ columna = false, transparent = false, animationType, children, ...resto }) {
  const { width } = useWindowDimensions();
  if (transparent && !columna) return <Modal transparent animationType={animationType} {...resto}>{children}</Modal>;
  // El mismo árbol a cualquier ancho: cambiar el tamaño de la ventana no borra lo escrito.
  return (
    <Modal transparent animationType={width > COLUMNA && animationType === 'slide' ? 'fade' : animationType} {...resto}>
      <View style={{ flex: 1, alignItems: 'center', backgroundColor: transparent ? 'rgba(0,0,0,0.92)' : 'rgba(0,0,0,0.45)' }}>
        <View style={{ flex: 1, width: '100%', maxWidth: COLUMNA, overflow: 'hidden', backgroundColor: transparent ? undefined : '#FFFFFF' }}>{children}</View>
      </View>
    </Modal>
  );
}
