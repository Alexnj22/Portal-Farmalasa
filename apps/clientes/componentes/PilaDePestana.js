// Cada pestaña lleva su propia pila (la barra de título del sistema, con el
// título grande de iOS) y su propia AURORA detrás: la barra de pestañas de iOS
// pone un fondo negro detrás de cada una y tapa la aurora de la raíz.
// Mismo arreglo que la app del personal (apps/mobile/componentes/PilaDePestana.js).
//
// En iOS 26 el sistema ya difumina el borde al desplazar; un desenfoque propio
// encima se ve doble, así que sólo va en iOS anteriores.
//
// Android (2026-10-13): sin aurora. La pantalla y la barra de arriba son
// OPACAS, en la superficie de Material 3 (`colorSistema.fondo`): la barra es
// la «top app bar» chica de Material —título a la izquierda, 22 sp, flecha
// de volver—, sin títulos grandes ni transparencias.
import { Image, Platform, Text, useColorScheme, View } from 'react-native';
import { useBarraWeb } from './MargenWeb';
import { Stack } from 'expo-router';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import Aurora from './Aurora';
import Campana from './Campana';
import Presionable from './Presionable';
import { useSinCuenta } from '../lib/invitado';
import { navegar } from '../lib/navegar';
import { useTema } from '../tema/tema';
import { AlLado } from './MargenWeb';
import { colorSistema } from './sistema';
import { useVisible } from '../lib/visible';

const ANDROID = Platform.OS === 'android';
const IOS26 = Platform.OS === 'ios' && isLiquidGlassAvailable();
export const BARRA_NATIVA = Platform.OS === 'ios'
  ? {
      headerTransparent: true,
      ...(IOS26 ? {} : { headerBlurEffect: 'systemChromeMaterial' }),
      headerShadowVisible: false,
      headerLargeTitleShadowVisible: false,
      headerLargeStyle: { backgroundColor: 'transparent' },
    }
  : { headerShadowVisible: false, headerStyle: { backgroundColor: 'transparent' } };

/**
 * Android: la barra y el fondo de Material, opacos. Es función y no constante
 * porque los colores siguen el modo oscuro: quien la usa ya se repinta con
 * `useColorScheme`.
 */
// `principal` (2026-10-14, Material 3 Expressive): las pantallas raíz de cada
// pestaña llevan el título ENFATIZADO —Headline Small en peso fuerte, 26 sp—;
// las de adentro, el Title Large enfatizado (22 sp, medio).
export function barraAndroid(principal = false) {
  return {
    headerShadowVisible: false,
    headerStyle: { backgroundColor: colorSistema.fondo },
    headerTitleAlign: 'left',
    headerTitleStyle: principal
      ? { color: colorSistema.texto, fontSize: 26, fontWeight: '700' }
      : { color: colorSistema.texto, fontSize: 22, fontWeight: '500' },
    contentStyle: { backgroundColor: colorSistema.fondo },
  };
}

// `auroraQuieta` (Inicio, 2026-10-14, «se siente lento»): la aurora se dibuja
// una vez y no se anima. Detrás de una lista larga que se desplaza, cada
// cuadro de la aurora obligaba a recomponer todo lo translúcido de encima; y
// como las manchas se mueven tan lento, quieta se ve igual.
//
// (2026-10-15) Quieta en TODAS las pestañas, no sólo en el Inicio: cada una
// deja montada su aurora, y las demás —Tienda, Ofertas, Carrito, Cuenta— se
// redibujaban a 15 cuadros por segundo durante 20 s después de cada toque,
// detrás de listas que también se desplazan. Viva queda sólo la de la entrada
// (bienvenida, entrar, registro: app/_layout.js, `AuroraRaiz`), que no se
// desplaza. `auroraQuieta={false}` la vuelve a animar en una pestaña concreta.
// `sinBarra` (2026-10-20, Inicio): sin barra de título; la pantalla pone su
// propio encabezado (ver `Pantalla`).
// El encabezado de marca (2026-11-09): logo centrado y campana en cada pestaña.
// iOS pinta de azul (el tinte del sistema) una imagen dentro de la barra, así
// que el logo va en capas, cada una con su color explícito. El borde blanco lo
// hace legible también en modo oscuro.
// Horizontal (2026-11-10, opción «B»): «PUNTOS» y «Salud» en cursiva en una
// línea, armada con el mismo generador del vertical (no recortada de él: así
// ninguna letra sale mordida). Proporción 876×140. El vertical sigue en la
// bienvenida, el bloqueo y la pantalla de carga.
const CAPA_LOGO = { position: 'absolute', left: 0, top: 0, width: 169, height: 27 };
function LogoEncabezado() {
  return (
    <View accessible accessibilityRole="image" accessibilityLabel="Puntos Salud" style={{ width: 169, height: 27 }}>
      <Image source={require('../assets/logo-puntos-salud-horizontal-blanco.png')} resizeMode="contain" style={[CAPA_LOGO, { tintColor: '#FFFFFF' }]} />
      <Image source={require('../assets/logo-puntos-salud-horizontal-verde.png')} resizeMode="contain" style={[CAPA_LOGO, { tintColor: '#8EC30F' }]} />
      <Image source={require('../assets/logo-puntos-salud-horizontal-morado.png')} resizeMode="contain" style={[CAPA_LOGO, { tintColor: '#981D97' }]} />
    </View>
  );
}
// En la web el encabezado no le da margen a lo de los lados (en el teléfono sí):
// la campana quedaba pegada a la orilla (2026-11-14). Se alinea con la columna.
// Sin cuenta no hay bandeja (2026-12-22): la campana no pintaba nada, pero el
// iPhone dejaba su burbuja vacía en la barra. Ahí va «Entrar».
function Entrar() {
  const t = useTema();
  return (
    <Presionable onPress={() => navegar('/entrar')} hitSlop={6} accessibilityRole="button" accessibilityLabel="Entrar"
      style={({ pressed }) => ({ minWidth: 44, minHeight: 44, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.95 : 1 }] })}>
      <Text maxFontSizeMultiplier={1.3} style={{ color: t.color.magentaTexto, fontSize: 16, fontWeight: '700' }}>Entrar</Text>
    </Presionable>
  );
}
const AlaDerecha = () => (useSinCuenta() ? <Entrar /> : <Campana />);
const ENCABEZADO_MARCA = { headerTitle: () => <LogoEncabezado />, headerTitleAlign: 'center',
  headerRight: () => (Platform.OS === 'web' ? <AlLado lado="der"><AlaDerecha /></AlLado> : <AlaDerecha />) };

export default function PilaDePestana({ titulo, auroraQuieta = true, sinBarra = false }) {
  useColorScheme();
  const barraWeb = useBarraWeb();
  // La aurora de esta pestaña sólo se mueve mientras se ve.
  const visible = useVisible() && !auroraQuieta;
  if (ANDROID) {
    return (
      <View style={{ flex: 1, backgroundColor: colorSistema.fondo }}>
        <Stack screenOptions={barraAndroid(true)}>
          <Stack.Screen name="index" options={{ title: titulo, headerShown: !sinBarra, ...ENCABEZADO_MARCA }} />
        </Stack>
      </View>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      <Aurora activa={visible} />
      <Stack screenOptions={{ contentStyle: { backgroundColor: 'transparent' }, ...BARRA_NATIVA, ...barraWeb }}>
        <Stack.Screen name="index" options={{ title: titulo, headerShown: !sinBarra, ...ENCABEZADO_MARCA }} />
      </Stack>
    </View>
  );
}
