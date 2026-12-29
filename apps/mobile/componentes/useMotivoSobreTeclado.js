// El campo que va de último en una pantalla larga (el motivo), a la vista
// mientras se escribe. En Android el teclado lo tapaba junto con el botón de
// enviar; el iPhone ya lo resuelve con `automaticallyAdjustKeyboardInsets`.
//
//   const motivo = useMotivoSobreTeclado();
//   <ScrollView ref={motivo.lista} contentContainerStyle={{ paddingBottom: 48 + motivo.alto }}>
//     … <Campo {...motivo.campo} />
//
// La lista gana el alto del teclado y, un instante después, baja al final.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

export function useMotivoSobreTeclado() {
  const lista = useRef(null);
  const enfocado = useRef(false);
  const [alto, setAlto] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const a = Keyboard.addListener('keyboardDidShow', (e) => setAlto(e.endCoordinates?.height ?? 0));
    const b = Keyboard.addListener('keyboardDidHide', () => setAlto(0));
    return () => { a.remove(); b.remove(); };
  }, []);
  useEffect(() => {
    if (!alto || !enfocado.current) return undefined;
    const t = setTimeout(() => lista.current?.scrollToEnd({ animated: true }), 120);
    return () => clearTimeout(t);
  }, [alto]);
  const campo = useMemo(() => ({
    onFocus: () => { enfocado.current = true; },
    onBlur: () => { enfocado.current = false; },
  }), []);
  return { lista, alto, campo };
}
