// El fondo de TODA la app (usuario, 2026-09-30: «el fondo aurora debe servir
// para toda la app»): manchas suaves con los colores del logo —verde y
// magenta— y el azul y el violeta de la marca, sobre un fondo casi neutro. Es
// lo que le da personalidad de Farmalasa a una app hecha con controles del
// sistema, y lo que hace que el vidrio de iOS se vea: el vidrio sin nada
// detrás es gris.
//
// Los colores salen de los tokens del portal (`src/index.css` → tokens.json):
// `--logo-green`, `--logo-magenta`, `--brand`, `--brand-purple`.
import { Platform, StyleSheet, useColorScheme, View } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { colorSistema } from './Formulario';
import { MARCA } from './marca';
import { papel } from './papel';
import { usePreferenciaDeTema } from './preferencia';

const MANCHAS = [
  { id: 'verde', color: '#8EC30F', cx: '12%', cy: '8%', r: '55%' },
  { id: 'magenta', color: '#981D97', cx: '92%', cy: '18%', r: '60%' },
  // color-fijo: copia del archivo que DEFINE este color en la app, sólo para este módulo.
  { id: 'azul', color: '#0052CC', cx: '85%', cy: '78%', r: '65%' },
  { id: 'violeta', color: MARCA.violeta, cx: '8%', cy: '70%', r: '55%' },
];

// En Android no hay aurora: el fondo es la SUPERFICIE de Material 3 (sólida,
// clara u oscura), como cualquier app de Android. La aurora es lenguaje de
// iOS —el vidrio la necesita detrás— y en Android, además, obligaba a componer
// pantallas translúcidas en cada transición (2026-10-12, «en Android es lenta
// y las transiciones no las hace bien»; «adapta todo a los elementos nativos
// de Android»).
export default function Aurora() {
  const oscuro = useColorScheme() === 'dark';
  if (Platform.OS === 'android') {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colorSistema.fondo }]} />;
  }
  // Papel y Sólido (la línea Mostrador, 2026-11-19): el fondo es el PAPEL
  // liso, sin manchas — como el portal, que con Mostrador apaga orbes y ondas.
  // La aurora queda para quien eligió Liquid Glass (el vidrio la necesita).
  const estilo = usePreferenciaDeTema((s) => s.estilo);
  if (estilo !== 'vidrio') {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: papel(oscuro).fondo }]} />;
  }
  const base = oscuro ? '#08070D' : '#F3F2F8';
  const fuerza = oscuro ? 0.42 : 0.30;
  // En Android, el SVG de pantalla completa se volvía a pintar en la CPU cada
  // vez que algo se movía encima (las pantallas son transparentes): como
  // textura de la GPU se pinta una vez (2026-10-09, «es lento»).
  return (
    <View pointerEvents="none" renderToHardwareTextureAndroid style={[StyleSheet.absoluteFill, { backgroundColor: base }]}>
      <Svg width="100%" height="100%">
        <Defs>
          {MANCHAS.map((m) => (
            <RadialGradient key={m.id} id={m.id} cx={m.cx} cy={m.cy} r={m.r} gradientUnits="userSpaceOnUse">
              <Stop offset="0" stopColor={m.color} stopOpacity={fuerza} />
              <Stop offset="1" stopColor={m.color} stopOpacity={0} />
            </RadialGradient>
          ))}
        </Defs>
        {MANCHAS.map((m) => <Rect key={m.id} x="0" y="0" width="100%" height="100%" fill={`url(#${m.id})`} />)}
      </Svg>
    </View>
  );
}
