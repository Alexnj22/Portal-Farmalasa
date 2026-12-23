// «Para ver esto, entra con tu DUI y teléfono» (2026-10-19). A esta pantalla
// la manda la guardia de app/_layout.js cuando una sesión de CÓDIGO intenta
// abrir algo que pide los dos datos de la ficha (SOLO_COMPLETA), o una con el
// DUI por confirmar algo que espera a la sucursal (CON_DUI_VISTO).
import { Stack } from 'expo-router';
import MuestraTuDui from '../componentes/MuestraTuDui';
import SoloConDocumento from '../componentes/SoloConDocumento';
import { Pantalla } from '../componentes/ui';
import { useDuiPorConfirmar } from '../lib/cuenta';
import { useConCodigo } from '../lib/sesion';

export default function Completar() {
  const conCodigo = useConCodigo();
  const duiPorConfirmar = useDuiPorConfirmar();
  if (conCodigo || !duiPorConfirmar) return <SoloConDocumento />;
  return (
    <Pantalla conPestanas={false} conBurbuja={false}>
      <Stack.Screen options={{ title: 'Muestra tu DUI' }} />
      <MuestraTuDui detalle="También se abren tus compras, tus facturas, tus datos y el chat con la farmacia." />
    </Pantalla>
  );
}
