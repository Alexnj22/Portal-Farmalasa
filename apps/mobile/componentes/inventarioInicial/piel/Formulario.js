// El formulario agrupado del sistema — como Ajustes en iPhone —, armado con
// piezas de React Native y los COLORES DEL SISTEMA (`PlatformColor`), no con
// los del portal: fondo agrupado, filas, separadores y texto cambian solos con
// el modo oscuro, igual que cualquier app de iOS.
//
// Por qué no el `FieldGroup` de @expo/ui con campos adentro (medido el
// 2026-09-29): su `TextInput` avisaba el cambio una tecla tarde —el usuario
// salía «prueba» con la pantalla diciendo «pruebas»— y un `TextInput` de
// React Native metido en sus filas no recibía los toques. Acá el campo es el
// `TextInput` de React Native, que ES el campo del sistema (UITextField /
// EditText), y los controles de @expo/ui (botón, selector, interruptor) van en
// su propio `Host`, que es la forma documentada de mezclarlos.
import { Children, forwardRef, isValidElement, useState } from 'react';
import { Appearance, Platform, PlatformColor, ScrollView, Text, TextInput, View } from 'react-native';
import { Icon } from '@expo/ui';
import { paletaDe } from './material';
import { Presionable } from '../../Tocable';
import IconoFijo from './IconoFijo';
import Vidrio from './Vidrio';
import { MAYUSCULAS } from '../../../tema/mayusculas';
import { MARCA } from './marca';
import { dinamico } from './papel';

const ios = Platform.OS === 'ios';
// Fuera de iPhone, cada color se lee como GETTER y devuelve el del modo ACTUAL
// del teléfono (claro u oscuro) — lo mismo que hace Puntos Salud
// (apps/clientes/componentes/sistema.js). Medido en el emulador el 2026-10-08:
//  - hex fijos (hasta entonces) eran de modo claro: en oscuro, texto casi
//    negro sobre la aurora oscura;
//  - `PlatformColor('?android:attr/…')` dejó el login SIN texto;
//  - y `PlatformColor` en general no sirve en Android porque los componentes
//    nativos de @expo/ui (Icon, Switch…) no aceptan ese objeto como color.
// Con un hex por modo, cualquier componente lo entiende.
const oscuro = () => Appearance.getColorScheme() === 'dark';
const COLORES = {
  // nombre: [color de iOS, claro, oscuro]
  // Fuera de iPhone: las superficies de Material 3 (fondo y tarjeta).
  fondo: ['systemGroupedBackground', '#F5F4F9', '#131218'],
  fila: ['secondarySystemGroupedBackground', '#FFFFFF', '#211F26'],
  texto: ['label', '#1C1B1F', '#F2F2F7'],
  texto2: ['secondaryLabel', '#49454F', '#CAC4D0'],
  placeholder: ['placeholderText', '#79747E', '#938F99'],
  separador: ['separator', 'rgba(60,60,67,0.29)', 'rgba(84,84,88,0.6)'],
  rojo: ['systemRed', '#B3261E', '#FF453A'],
  verde: ['systemGreen', '#1B873F', '#30D158'],
  naranja: ['systemOrange', '#B26A00', '#FF9F0A'],
  // color-fijo: copia del archivo que DEFINE este color en la app, sólo para este módulo.
  acento: ['link', '#0052CC', '#0A84FF'],
  // El contenedor de un campo relleno de Material 3 (en iPhone no se usa).
  relleno: ['tertiarySystemFill', '#E6E0E9', '#36343B'],
};
export const colorSistema = {
  separadorClaro: 'rgba(127,127,127,0.25)',   // para SVG, que no lee colores del sistema
};
// Android: fondo, tarjetas, texto, separador y acento salen de la paleta del
// sistema (Material You, tema/material.js); rojo, verde y naranja son
// semánticos y se quedan fijos. Sin paleta (falla rara), los fijos de arriba.
const DE_LA_PALETA = { fondo: 'surfaceContainerLow', fila: 'surfaceContainerLowest', texto: 'onSurface', texto2: 'onSurfaceVariant',
  placeholder: 'outline', separador: 'outlineVariant', acento: 'primary', relleno: 'surfaceContainerHighest' };
const deAndroid = (k, claro, noche) => () => {
  const o = oscuro();
  const p = DE_LA_PALETA[k] ? paletaDe(o) : null;
  return (p && p[DE_LA_PALETA[k]]) || (o ? noche : claro);
};
// iPhone: la línea Mostrador (Papel, tema/papel.js) en vez de los grises del
// sistema. Siguen siendo colores DINÁMICOS (`DynamicColorIOS`): el sistema los
// cambia solos de claro a oscuro, igual que los `PlatformColor` de antes, y
// las piezas de @expo/ui los aceptan. Lo que no está en la tabla sigue con el
// color del sistema.
const DE_PAPEL = { fondo: 'fondo', fila: 'superficie', texto: 'tinta', texto2: 'tinta2', placeholder: 'tinta3',
  separador: 'linea', rojo: 'error', verde: 'exito', naranja: 'aviso', acento: 'marcaTexto', relleno: 'hundida' };
const deIos = (k, nativo) => () => (DE_PAPEL[k] ? dinamico(DE_PAPEL[k]) : PlatformColor(nativo));
for (const [k, [nativo, claro, noche]] of Object.entries(COLORES)) {
  Object.defineProperty(colorSistema, k, { enumerable: true, get: ios ? deIos(k, nativo) : deAndroid(k, claro, noche) });
}
// Los tres tonos de Papel que no tenían par en el sistema (iPhone): el texto
// de rótulos, la marca suave de lo elegido y el pozo de lo hundido.
if (ios) {
  for (const [k, token] of [['texto3', 'tinta3'], ['marcaSuave', 'marcaSuave'], ['hundida', 'hundida'], ['superficie', 'superficie']]) {
    Object.defineProperty(colorSistema, k, { enumerable: true, get: () => dinamico(token) });
  }
}
// El tinte del acento sobre vidrio: el azul de la marca en iPhone y el primario
// del sistema en Android (se lee al pintar, así sigue al color nuevo).
Object.defineProperty(colorSistema, 'acentoTinte', { enumerable: true, get: () => `${MARCA.azul}1F` });

export function Formulario({ children, contentContainerStyle, ...props }) {
  return (
    <ScrollView style={{ flex: 1 }}
      contentContainerStyle={[{ paddingVertical: 20, gap: 28 }, contentContainerStyle]}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets keyboardDismissMode="on-drag"
      contentInsetAdjustmentBehavior="automatic" {...props}>
      {children}
    </ScrollView>
  );
}

/** Un grupo de filas con esquinas redondeadas; `titulo` arriba y `pie` abajo, en gris. */
// `vidrio`: el grupo va sobre la aurora como superficie de vidrio. Es el
// default desde el 2026-10-01 (usuario: «si usamos canónico y vidrio, ¿por qué
// poner sólidos?»): todas las pantallas van sobre la aurora.
export function Grupo({ titulo, pie, children, vidrio = true }) {
  const filas = Children.toArray(children).filter(isValidElement);
  const contenido = filas.map((fila, i) => (
    <View key={fila.key ?? i}>
      {fila}
      {i < filas.length - 1 ? <View style={{ height: 0.5, backgroundColor: colorSistema.separador, marginLeft: 16 }} /> : null}
    </View>
  ));
  return (
    <View style={{ marginHorizontal: 16 }}>
      {titulo ? <Text style={ios ? { color: colorSistema.texto2, fontSize: 13, textTransform: MAYUSCULAS, marginLeft: 16, marginBottom: 6 }
        // Android: el subtítulo de lista de Material 3 — primario, 14, medio.
        : { color: colorSistema.acento, fontSize: 14, fontWeight: '500', marginLeft: 16, marginBottom: 8 }}>{titulo}</Text> : null}
      {vidrio
        ? <Vidrio radio={ios ? 28 : 16}>{contenido}</Vidrio>
        : <View style={{ backgroundColor: colorSistema.fila, borderRadius: ios ? 28 : 16, overflow: 'hidden' }}>{contenido}</View>}
      {pie ? <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 16, marginTop: 6 }}>{pie}</Text> : null}
    </View>
  );
}

/** Una fila con un campo de texto del sistema. */
export const FilaCampo = forwardRef(function FilaCampo({ style, ...props }, ref) {
  return (
    <TextInput ref={ref} placeholderTextColor={colorSistema.placeholder}
      style={[{ minHeight: 52, paddingHorizontal: 16, fontSize: 17, color: colorSistema.texto }, style]} {...props} />
  );
});

const ICONO_VER = Icon.select({ ios: 'eye', android: require('@expo/material-symbols/visibility.xml') });
const ICONO_OCULTAR = Icon.select({ ios: 'eye.slash', android: require('@expo/material-symbols/visibility_off.xml') });

/** Una fila de contraseña con el ojo para verla (2026-11-17, usuario: «no
 *  sale el ojo para ver las contraseñas»). Mismas props que `FilaCampo`; el
 *  `secureTextEntry` lo maneja ella. */
export const FilaClave = forwardRef(function FilaClave({ style, ...props }, ref) {
  const [ver, setVer] = useState(false);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <TextInput ref={ref} placeholderTextColor={colorSistema.placeholder} autoCapitalize="none" autoCorrect={false}
        style={[{ flex: 1, minHeight: 52, paddingLeft: 16, fontSize: 17, color: colorSistema.texto }, style]}
        {...props} secureTextEntry={!ver} />
      <Presionable onPress={() => setVer((v) => !v)} accessibilityRole="button"
        accessibilityLabel={ver ? 'Ocultar contraseña' : 'Ver contraseña'} hitSlop={6}
        style={({ pressed }) => ({ width: 48, minHeight: 52, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
        <IconoFijo name={ver ? ICONO_OCULTAR : ICONO_VER} size={20} color={colorSistema.texto2} />
      </Presionable>
    </View>
  );
});

/** Una fila de texto (una nota, un error). */
export function FilaTexto({ children, color, style }) {
  return (
    <View style={{ minHeight: 52, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 12 }}>
      <Text style={[{ fontSize: 17, color: color ?? colorSistema.texto }, style]}>{children}</Text>
    </View>
  );
}
