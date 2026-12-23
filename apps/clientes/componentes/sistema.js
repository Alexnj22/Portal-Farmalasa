// Las piezas CANÓNICAS del sistema, las mismas de la app del personal
// (apps/mobile/componentes/Formulario.js): formulario agrupado como Ajustes,
// colores del sistema (`PlatformColor`) que siguen solos el modo oscuro, el
// campo de texto del sistema (UITextField) y el botón nativo de @expo/ui.
//
// Por qué el `TextInput` de React Native y no el de @expo/ui: medido en la app
// del personal el 2026-09-29, el de @expo/ui avisaba el cambio una tecla tarde.
// El de React Native ES el UITextField del sistema.
import { Children, forwardRef, isValidElement } from 'react';
import { Appearance, KeyboardAvoidingView, Platform, PlatformColor, ScrollView, Text, TextInput, View } from 'react-native';
import { Host, Switch } from '@expo/ui';
import BotonNativo from './BotonNativo';
import Vidrio from './Vidrio';
import Icono from './Icono';
import Presionable from './Presionable';
import { useTema } from '../tema/tema';

const ios = Platform.OS === 'ios';
const android = Platform.OS === 'android';
// Android (2026-10-13): la escala de Material 3 — Body Large (16) en las filas
// y en los campos, filas de 56 dp, y el título del grupo como subtítulo de
// lista (Title Small, en el color de la marca, sin mayúsculas).
const FILA = android ? { fontSize: 16, alto: 56 } : { fontSize: 17, alto: 52 };
const oscuro = () => Appearance.getColorScheme() === 'dark';

// En iPhone, los colores del sistema (`PlatformColor`) cambian solos con el
// modo oscuro. Fuera de iPhone no hay un equivalente que sirva en web, así que
// se leen como GETTERS: cada render pide el del modo actual (antes eran fijos
// de modo claro y el título salía negro sobre la aurora oscura).
const respaldo = (claro, noche) => () => (oscuro() ? noche : claro);
// `texto2` y `texto3` NO usan `secondaryLabel`/`tertiaryLabel`: ésos son
// TRANSLÚCIDOS (60% y 30% de opacidad), pensados para fondo liso. Sobre vidrio
// y aurora de color se lavaban hasta no leerse (probado en TestFlight el
// 2026-10-06: «muchos textos cuesta verlos»). Sólidos y más oscuros, con
// contraste ≥ 4.5:1 sobre el vidrio en los dos modos.
const COLORES = {
  texto: ['label', respaldo('#1C1B1F', '#F2F2F7')],
  texto2: [null, respaldo('#2E2A33', '#E4E2EA')],
  texto3: [null, respaldo('#4A4552', '#BDB9C6')],
  placeholder: ['placeholderText', respaldo('#79747E', 'rgba(235,235,245,0.36)')],
  separador: ['separator', respaldo('rgba(60,60,67,0.29)', 'rgba(84,84,88,0.6)')],
  rojo: ['systemRed', respaldo('#B3261E', '#FF453A')],
  naranja: ['systemOrange', respaldo('#B26A00', '#FF9F0A')],
  // Las superficies de Material 3 para Android (2026-10-13), las mismas de la
  // app del personal (apps/mobile/componentes/Formulario.js): el FONDO de cada
  // pantalla (surface), la TARJETA (surfaceContainerLowest/High), la barra de
  // abajo y las hojas (surfaceContainer), y el contorno de un campo o una
  // ficha (outline / outlineVariant). En iPhone no se usan: allá manda la
  // aurora con su vidrio.
  fondo: [null, respaldo('#F5F4F9', '#131218')],
  superficie: [null, respaldo('#FFFFFF', '#211F26')],
  superficieAlta: [null, respaldo('#F3EDF7', '#2B2930')],
  barra: [null, respaldo('#FFFFFF', '#1D1B22')],
  contorno: [null, respaldo('#79747E', '#938F99')],
  contornoSuave: [null, respaldo('#CAC4D0', '#49454F')],
};
export const colorSistema = {};
for (const [k, [nativo, web]] of Object.entries(COLORES)) {
  Object.defineProperty(colorSistema, k, { enumerable: true, get: ios && nativo ? () => PlatformColor(nativo) : web });
}

// El teclado se acomoda ENCOGIENDO la vista (KeyboardAvoidingView), no con
// `automaticallyAdjustKeyboardInsets`: ése reemplaza el margen de arriba que
// pone la barra transparente, y al tocar el primer campo todo el formulario
// subía y quedaba escondido bajo el título (Unirme y Entrar, 2026-10-06).
// `pie` (2026-11-09): fuera del desplazamiento; queda siempre a la vista, sobre el teclado.
export function Formulario({ children, contentContainerStyle, pie = null, refLista = null, ...props }) {
  return (
    // Android también con 'padding' (2026-11-09): la app va de borde a borde y la
    // ventana ya no se encoge sola con el teclado; sin esto, el botón quedaba debajo.
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView ref={refLista} style={{ flex: 1 }}
        contentContainerStyle={[{ paddingVertical: 20, gap: 24, width: '100%', maxWidth: 560, alignSelf: 'center' }, contentContainerStyle]}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentInsetAdjustmentBehavior="automatic" {...props}>
        {children}
      </ScrollView>
      {pie}
    </KeyboardAvoidingView>
  );
}

/** Grupo de filas como en Ajustes: título arriba y pie abajo, en gris; vidrio sobre la aurora. */
export function Grupo({ titulo, pie, children }) {
  // El título del grupo en Android, en el magenta de texto de los tokens
  // (2026-11-04; antes dos hex a mano, el mismo valor escrito otra vez).
  const t = useTema();
  const filas = Children.toArray(children).filter(isValidElement);
  return (
    <View style={{ marginHorizontal: 16 }}>
      {titulo ? (android
        ? <Text accessibilityRole="header" style={{ color: t.color.magentaTexto, fontSize: 14, fontWeight: '500', letterSpacing: 0.1, marginLeft: 16, marginBottom: 8 }}>{titulo}</Text>
        : <Text accessibilityRole="header" style={{ color: colorSistema.texto2, fontSize: 13, textTransform: 'uppercase', marginLeft: 16, marginBottom: 6 }}>{titulo}</Text>) : null}
      <Vidrio radio={ios ? 26 : 16}>
        {filas.map((fila, i) => (
          <View key={fila.key ?? i}>
            {fila}
            {i < filas.length - 1 ? <View style={{ height: 0.5, backgroundColor: colorSistema.separador, marginLeft: 16 }} /> : null}
          </View>
        ))}
      </Vidrio>
      {pie ? <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 16, marginTop: 6 }}>{pie}</Text> : null}
    </View>
  );
}

/**
 * Una fila con el campo de texto del sistema.
 *
 * 2026-11-04 (accesibilidad): el campo no tenía nombre propio — VoiceOver y
 * TalkBack lo leían por su texto de ejemplo, que desaparece en cuanto se
 * escribe algo, y quedaba «campo de texto» a secas. Ahora se anuncia con
 * `accessibilityLabel` si la pantalla lo da y, si no, con el placeholder.
 */
export const FilaCampo = forwardRef(function FilaCampo({ style, accessibilityLabel, ...props }, ref) {
  return (
    <TextInput ref={ref} placeholderTextColor={colorSistema.placeholder} accessibilityLabel={accessibilityLabel ?? props.placeholder}
      style={[{ minHeight: FILA.alto, paddingHorizontal: 16, fontSize: FILA.fontSize, color: colorSistema.texto },
        Platform.OS === 'web' && { outlineStyle: 'none' }, style]} {...props} />
  );
});

/**
 * El campo con su error debajo, en rojo (2026-12-22). La caja está siempre,
 * con error o sin él: si apareciera sólo con error, el campo se volvería a
 * crear y se perdería el teclado a media palabra.
 */
export const FilaCampoRevisada = forwardRef(function FilaCampoRevisada({ error, pista, ...props }, ref) {
  return (
    <View>
      <FilaCampo ref={ref} {...props} accessibilityHint={error ?? pista ?? props.accessibilityHint} />
      <MensajeDeCampo error={error} pista={pista} />
    </View>
  );
});

export function MensajeDeCampo({ error, pista }) {
  if (!error && !pista) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={{ fontSize: 14, lineHeight: 19, fontWeight: '600', color: error ? colorSistema.rojo : colorSistema.texto2, paddingHorizontal: 16, paddingBottom: 12, marginTop: -4 }}>{error ?? pista}</Text>
  );
}

/** Una fila de texto. */
export function FilaTexto({ children, color, style }) {
  return (
    <View style={{ minHeight: FILA.alto, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 12 }}>
      <Text style={[{ fontSize: FILA.fontSize, color: color ?? colorSistema.texto }, style]}>{children}</Text>
    </View>
  );
}

/** El botón del sistema, a lo ancho del grupo. `color` es el tinte (el magenta del logo). */
export function BotonSistema({ etiqueta, alTocar, variante = 'filled', deshabilitado = false, color }) {
  return (
    <View style={{ marginHorizontal: 16 }}>
      <BotonNativo etiqueta={etiqueta} alTocar={alTocar} variante={variante} deshabilitado={deshabilitado} color={color} />
    </View>
  );
}

/**
 * Una fila con interruptor del sistema, como las de Ajustes. iOS no tiene
 * casillas de verificación: un «sí / no» es un interruptor.
 */
/** Un documento que se acepta con el botón de la pantalla: marcado, y se toca para leerlo. */
export function FilaDocumento({ titulo, alLeer, color }) {
  return (
    <Presionable onPress={alLeer} accessibilityRole="link" accessibilityLabel={`${titulo}, aceptado. Leer`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: FILA.alto, opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ flex: 1, fontSize: FILA.fontSize, color: colorSistema.texto }}>{titulo}</Text>
      <Text style={{ fontSize: 15, fontWeight: '700', textDecorationLine: 'underline', color: colorSistema.texto2 }}>Leer</Text>
      <Icono sf="checkmark.circle.fill" respaldo="✓" tam={26} color={color} />
    </Presionable>
  );
}

export function FilaInterruptor({ titulo, detalle, valor, alCambiar, color }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: FILA.alto }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: FILA.fontSize, color: colorSistema.texto }}>{titulo}</Text>
        {detalle ? <Text style={{ fontSize: 13, lineHeight: 18, color: colorSistema.texto2 }}>{detalle}</Text> : null}
      </View>
      <Host matchContents seedColor={color}>
        <Switch value={!!valor} onValueChange={alCambiar} />
      </Host>
    </View>
  );
}
