// Un número del día, como un widget pequeño de iOS (pedido del usuario del
// 2026-09-30: «los elementos son como widgets, deben ser interactivos»):
// arriba el ícono y el rótulo —con «›» si abre algo—, el número grande, una
// línea de apoyo y, si la hay, una forma que se lee de un vistazo (la curva
// de ventas del día, la barra de cuántos llegaron). Si pide acción (`pide`),
// el número toma el color de estado. En vidrio sobre la aurora.
import { createContext, useContext } from 'react';
import { Platform, Text, View } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import { Host, Icon } from '@expo/ui';
import Vidrio from '../Vidrio';
import { colorSistema } from '../Formulario';
import { iconoDe } from '../../tema/iconos';
import IconoFijo from '../IconoFijo';

// Android: la onda de Material dentro de la tarjeta; iOS: la tarjeta se achica.
const ANDROID = Platform.OS === 'android';

// Si la lectura falló, un 0 en verde miente («Sin sello 0 · todo sellado»):
// la fila recibe `fallo` y cada tarjeta dice «—», en gris y sin apoyo (2026-12-22).
const Fallo = createContext(false);

export default function Kpi(props) {
  const fallo = useContext(Fallo);
  if (fallo) return <Tarjeta {...props} valor="—" apoyo={null} visual={null} pide={false} onPress={undefined} color="#8E8E93" />;
  // Sólo ESTA baldosa no se pudo leer: lo dice ella, y se puede abrir igual.
  if (props.fallo) return <Tarjeta {...props} valor="—" apoyo="No se pudo cargar" visual={null} pide={false} color="#8E8E93" />;
  return <Tarjeta {...props} />;
}

function Tarjeta({ icono, rotulo, valor, apoyo, color, pide = false, onPress, visual }) {
  return (
    <Pressable style={ANDROID ? { flex: 1, borderRadius: 16, overflow: 'hidden' } : { flex: 1 }} disabled={!onPress}
      android_ripple={ANDROID && onPress ? { color: 'rgba(127,127,127,0.20)', foreground: true } : undefined}
      onPress={onPress ? () => { Haptics.selectionAsync().catch(() => {}); onPress(); } : undefined}>
      {({ pressed }) => (
        // `flex: 1` en la tarjeta y en su interior: las dos de una fila miden lo
        // mismo aunque una traiga barra o apoyo y la otra no.
        <Vidrio radio={20} interactivo={!!onPress} style={ANDROID ? { flex: 1 } : { flex: 1, transform: [{ scale: pressed ? 0.97 : 1 }] }}>
          <View style={{ flex: 1, padding: 14, gap: 4, minHeight: 112 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
              <View style={{ width: 24, height: 24, borderRadius: 7, backgroundColor: `${color}2E`, alignItems: 'center', justifyContent: 'center' }}>
                <IconoFijo name={iconoDe(icono)} size={14} color={color} />
              </View>
              <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 13, fontWeight: '600' }} numberOfLines={2}>{rotulo}</Text>
              {onPress ? <Text style={{ color: colorSistema.texto2, fontSize: 17, fontWeight: '300', marginTop: -2 }}>›</Text> : null}
            </View>
            <Text style={{ color: pide ? color : colorSistema.texto, fontSize: 28, fontWeight: '800', letterSpacing: -0.6, fontVariant: ['tabular-nums'], marginTop: 6 }}
              numberOfLines={1} adjustsFontSizeToFit>{valor}</Text>
            {apoyo ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }} numberOfLines={2}>{apoyo}</Text> : null}
            {visual ? <View style={{ marginTop: 'auto', paddingTop: 6 }}>{visual}</View> : null}
          </View>
        </Vidrio>
      )}
    </Pressable>
  );
}

/** `fallo`: no se pudo leer y no hay datos de antes que mostrar. */
export function FilaDeKpis({ children, fallo = false }) {
  return (
    <Fallo.Provider value={Boolean(fallo)}>
      <View style={{ flexDirection: 'row', gap: 12, marginHorizontal: 16 }}>{children}</View>
    </Fallo.Provider>
  );
}

/** La curva del día: cuánto se vendió en cada hora, suavizada, con relleno. */
export function Curva({ valores = [], color, alto = 28 }) {
  const n = valores.length;
  if (n < 2 || !valores.some((v) => v > 0)) return null;
  const max = Math.max(...valores);
  const ancho = 100;
  const pts = valores.map((v, i) => [(i / (n - 1)) * ancho, alto - 2 - (v / max) * (alto - 4)]);
  const d = pts.reduce((acc, [x, y], i) => {
    if (!i) return `M${x},${y}`;
    const [px, py] = pts[i - 1];
    const cx = (px + x) / 2;
    return `${acc} C${cx},${py} ${cx},${y} ${x},${y}`;
  }, '');
  const id = `g${color.replace('#', '')}`;
  return (
    <Svg width="100%" height={alto} viewBox={`0 0 ${ancho} ${alto}`} preserveAspectRatio="none">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={color} stopOpacity="0.45" />
          <Stop offset="1" stopColor={color} stopOpacity="0" />
        </LinearGradient>
      </Defs>
      <Path d={`${d} L${ancho},${alto} L0,${alto} Z`} fill={`url(#${id})`} />
      <Path d={d} stroke={color} strokeWidth={1.6} fill="none" vectorEffect="non-scaling-stroke" />
    </Svg>
  );
}

/** Una barra de avance: `parte` de `total`. */
export function Avance({ parte = 0, total = 0, color }) {
  const pct = total > 0 ? Math.min(1, parte / total) : 0;
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: 'rgba(127,127,127,0.25)', overflow: 'hidden' }}>
      <View style={{ width: `${pct * 100}%`, height: '100%', borderRadius: 3, backgroundColor: color }} />
    </View>
  );
}
