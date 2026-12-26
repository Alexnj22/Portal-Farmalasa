// El código por WhatsApp al entrar desde un teléfono nuevo (2026-11-11).
//
// Lo muestran Entrar y Registro cuando el servidor contesta `pide_codigo`. El
// servidor decide cuándo hace falta (fila `clientes_codigo_whatsapp` de
// security_config y las llaves de WhatsApp en `app-clientes`): mientras esté
// apagado, esta pantalla no aparece nunca. Viaja en el build de la tienda a
// propósito — una instalación nueva arranca con el código del build, no con la
// actualización por aire, y sin este paso no podría entrar.
//
// «Mis datos» (2026-12-22) lo usa para confirmar el número nuevo: con `comprobar`
// el código va en la misma acción del cambio y no por `verificar_entrada`.
//
// Quien llama hace lo mismo que con una entrada normal al recibir el token:
// `alVerificado(r)` recibe la misma respuesta que `entrar`.
//
// Seis casillas (2026-12-25): son un dibujo. Encima hay UN solo campo, invisible,
// así que pegar, borrar y la sugerencia del teléfono son las del sistema.
import { useEffect, useRef, useState } from 'react';
import { Image, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import * as Clipboard from 'expo-clipboard';
import * as Device from 'expo-device';
import * as Haptics from 'expo-haptics';
import { BotonSistema, colorSistema, Formulario } from './sistema';
import IconoWhatsapp from './IconoWhatsapp';
import Presionable from './Presionable';
import { llamar } from '../lib/api';
import { codigoPegado, DURA_SEGUNDOS, enMinutos, leerCampo, queTieneElCodigo } from '../lib/codigoEscrito';
import { plataforma } from '../lib/sesion';
import { idDispositivo } from '../lib/dispositivo';
import { useTema } from '../tema/tema';

const LUGARES = [0, 1, 2, 3, 4, 5];
const SIN_CODIGO = { texto: 'No hay un código copiado. Cópialo del mensaje de WhatsApp.', otro: false, malo: false };

/** Un enlace de texto con blanco de dedo de 44. */
function Enlace({ children, alTocar, deshabilitado = false }) {
  const t = useTema();
  return (
    <Presionable onPress={alTocar} disabled={deshabilitado} accessibilityRole="button"
      style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' }}>
      <Text style={{ fontSize: 16, fontWeight: deshabilitado ? '400' : '600', color: deshabilitado ? colorSistema.texto2 : t.color.magentaTexto, textAlign: 'center', fontVariant: ['tabular-nums'] }}>{children}</Text>
    </Presionable>
  );
}

function Casillas({ codigo, enfocado, malo, apagadas }) {
  const t = useTema();
  const activa = Math.min(codigo.length, 5);
  return (
    <View style={{ flexDirection: 'row', gap: 8 }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden>
      {LUGARES.map((i) => {
        const aqui = enfocado && i === activa && !apagadas;
        return (
          <View key={i} style={{
            flex: 1, height: 62, borderRadius: Platform.OS === 'android' ? 12 : 16, alignItems: 'center', justifyContent: 'center',
            marginLeft: i === 3 ? 8 : 0, backgroundColor: colorSistema.superficie, opacity: apagadas ? 0.55 : 1,
            borderWidth: aqui || malo ? 2 : 1, borderColor: malo ? colorSistema.rojo : aqui ? t.color.magentaTexto : colorSistema.contorno,
          }}>
            {codigo[i] ? (
              <Text maxFontSizeMultiplier={1.2} style={{ fontSize: 30, fontWeight: '700', color: colorSistema.texto, fontVariant: ['tabular-nums'] }}>{codigo[i]}</Text>
            ) : aqui ? <View style={{ width: 2, height: 28, borderRadius: 1, backgroundColor: t.color.magentaTexto }} /> : null}
          </View>
        );
      })}
    </View>
  );
}

export default function PasoCodigoWhatsapp({ reto, telefono, segundos = 60, extra = null, alVerificado, alReenviar, alVolver, comprobar, alSoporte = null,
  titulo = 'Confirma que eres tú', motivo = 'Es tu primera vez en este teléfono.', boton = 'Entrar', volver = 'Cambiar número' }) {
  const t = useTema();
  const quieto = useReducedMotion();
  const [codigo, setCodigo] = useState('');
  const [error, setError] = useState(null); // { texto, otro, malo }
  const [ocupado, setOcupado] = useState(null); // 'comprobando' | 'reenviando'
  const [enfocado, setEnfocado] = useState(false);
  // Con la hora y no contando de uno en uno: al ir a WhatsApp a leer el código,
  // la app se queda quieta y la cuenta se atrasaba.
  const [desde, setDesde] = useState(() => Date.now());
  const [ahora, setAhora] = useState(() => Date.now());
  const campo = useRef(null);
  const enCurso = useRef(false);
  const fallos = useRef(0);
  const dx = useSharedValue(0);
  const mover = useAnimatedStyle(() => ({ transform: [{ translateX: dx.value }] }));

  // Código nuevo (reenviado): se empieza otra vez.
  useEffect(() => {
    setCodigo(''); setError(null); setDesde(Date.now()); setAhora(Date.now()); fallos.current = 0;
    campo.current?.focus();
  }, [reto]);
  useEffect(() => { const id = setInterval(() => setAhora(Date.now()), 1000); return () => clearInterval(id); }, []);
  const pasaron = Math.max(0, (ahora - desde) / 1000);
  const espera = Math.ceil(segundos - pasaron);
  const queda = DURA_SEGUNDOS - pasaron;
  const vencido = queda <= 0;
  // Al vencer se quita lo escrito y el aviso anterior: ya no vienen al caso.
  useEffect(() => { if (vencido) { setCodigo(''); setError(null); } }, [vencido]);
  const otro = Boolean(error?.otro) || vencido;
  const aviso = error?.texto ?? (vencido ? 'El código venció. Pide otro.' : null);

  async function verificar(valor = codigo) {
    if (valor.length !== 6 || enCurso.current || otro) return;
    enCurso.current = true;
    setError(null);
    setOcupado('comprobando');
    const r = comprobar ? await comprobar(valor) : await llamar('verificar_entrada', {
      reto, codigo: valor, id_dispositivo: await idDispositivo(),
      plataforma, dispositivo: Device.modelName ?? null, ...(extra ?? {}),
    });
    if (r?.ok && (comprobar || r.token)) { await alVerificado(r); return; }
    enCurso.current = false;
    // Unirme: el DUI que ya tiene cuenta se sabe recién aquí; se dice junto a él.
    if (alSoporte && r?.motivo === 'soporte') { alSoporte(r); return; }
    const que = queTieneElCodigo(r, { fallos: fallos.current, vencido: Date.now() - desde >= DURA_SEGUNDOS * 1000 });
    if (que.malo) {
      fallos.current += 1;
      setCodigo('');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      if (!quieto) dx.value = withSequence(...[-8, 8, -5, 5, 0].map((x) => withTiming(x, { duration: 55 })));
    }
    setOcupado(null);
    setError(que);
    // Si ya no sirve no hay nada que escribir: se guarda el teclado.
    if (que.otro && Platform.OS !== 'web') campo.current?.blur(); else campo.current?.focus();
  }

  async function reenviar() {
    if (enCurso.current || (espera > 0 && !otro)) return;
    enCurso.current = true;
    setOcupado('reenviando');
    const msg = await alReenviar();
    enCurso.current = false;
    setOcupado(null);
    if (msg) setError({ texto: msg, otro, malo: false });
  }

  function escribir(v) {
    if (enCurso.current || otro) return;
    const limpio = leerCampo(v, codigo);
    if (limpio === null) { setError(SIN_CODIGO); return; }
    setCodigo(limpio);
    if (limpio) setError(null);
    // Pegado o escrito entero: se comprueba solo.
    if (limpio.length === 6 && limpio !== codigo) verificar(limpio);
  }

  async function pegar() {
    const limpio = codigoPegado(await Clipboard.getStringAsync().catch(() => ''));
    campo.current?.focus();
    if (enCurso.current || otro) return;
    if (!limpio) { setError(SIN_CODIGO); return; }
    setCodigo(limpio); setError(null);
    verificar(limpio);
  }

  // El servidor no manda otro antes del minuto, tampoco si éste ya no sirve.
  const frenado = espera > 0;
  return (
    <Formulario contentContainerStyle={{ maxWidth: 440, paddingHorizontal: 16, paddingTop: 6, gap: 10 }}>
      <Image source={require('../assets/logo-farmacias.png')} resizeMode="contain" accessibilityLabel="Farmacias La Popular y La Salud"
        style={{ width: 207, height: 28, alignSelf: 'center', ...(t.oscuro ? { tintColor: '#FFFFFF' } : null) }} />
      <View style={{ alignItems: 'center' }}>
        <Text accessibilityRole="header" style={{ fontSize: 24, lineHeight: 30, fontWeight: '700', color: colorSistema.texto, textAlign: 'center' }}>{titulo}</Text>
        {/* Quién lo manda va arriba: con el teclado abierto, lo de abajo no se ve. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 }}>
          <IconoWhatsapp tam={30} />
          <Text style={{ flexShrink: 1, fontSize: 16, lineHeight: 22, color: colorSistema.texto2 }}>
            <Text style={{ fontWeight: '600', color: colorSistema.texto }}>Farmacia La Salud</Text>
            {' te mandó un código por WhatsApp al '}
            <Text style={{ fontWeight: '600', color: colorSistema.texto, fontVariant: ['tabular-nums'] }}>{telefono ?? 'teléfono que registraste'}</Text>
          </Text>
        </View>
        <Enlace alTocar={alVolver} deshabilitado={Boolean(ocupado)}>{volver}</Enlace>
      </View>

      <Animated.View style={mover}>
        <Casillas codigo={codigo} enfocado={enfocado} malo={Boolean(error?.malo) && !codigo} apagadas={otro} />
        <TextInput
          ref={campo}
          autoFocus
          caretHidden
          accessibilityLabel="Código de WhatsApp, 6 números"
          accessibilityHint={aviso ?? undefined}
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
          value={codigo}
          onChangeText={escribir}
          onSubmitEditing={() => verificar()}
          onFocus={() => setEnfocado(true)}
          onBlur={() => setEnfocado(false)}
          selectionColor="transparent"
          underlineColorAndroid="transparent"
          style={[StyleSheet.absoluteFill, { color: 'transparent', fontSize: 16, paddingHorizontal: 12, backgroundColor: 'transparent' },
            // En Android el texto transparente se ve igual: se esconde el campo entero.
            Platform.OS === 'android' && { opacity: 0.01 },
            Platform.OS === 'web' && { outlineStyle: 'none', caretColor: 'transparent', cursor: 'text' }]}
        />
      </Animated.View>

      <View>
        <Text accessibilityLiveRegion={aviso ? 'assertive' : 'none'} role={aviso ? 'alert' : undefined}
          style={{ fontSize: 15, lineHeight: 21, minHeight: 21, fontWeight: aviso ? '600' : '400', textAlign: 'center', color: aviso ? colorSistema.rojo : colorSistema.texto2, fontVariant: ['tabular-nums'] }}>
          {aviso ?? `El código vence en ${enMinutos(queda)}`}
        </Text>
        {otro ? (
          // Ya no hay nada que escribir: pedir otro es lo que sigue, aquí mismo.
          <View style={{ marginTop: 14, marginHorizontal: -16 }}>
            <BotonSistema etiqueta={ocupado === 'reenviando' ? 'Mandando…' : frenado ? `Mandar otro código en ${enMinutos(espera)}` : 'Mandar otro código'}
              alTocar={reenviar} deshabilitado={frenado || Boolean(ocupado)} color={t.color.magenta} />
          </View>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' }}>
            <Enlace alTocar={pegar} deshabilitado={Boolean(ocupado)}>Pegar código</Enlace>
            <Enlace alTocar={reenviar} deshabilitado={frenado || Boolean(ocupado)}>
              {ocupado === 'reenviando' ? 'Mandando…' : frenado ? `Mandar otro en ${enMinutos(espera)}` : 'Mandar otro código'}
            </Enlace>
          </View>
        )}
        {/* Aquí y no al pie: con el teclado ya abierto, en Android quedaba tapado.
            Se comprueba solo al completar los seis; el botón es para repetir sin señal. */}
        {otro ? null : (
          <View style={{ marginTop: 6, marginHorizontal: -16 }}>
            <BotonSistema etiqueta={ocupado === 'comprobando' ? 'Comprobando…' : boton} alTocar={() => verificar()}
              deshabilitado={codigo.length !== 6 || Boolean(ocupado)} color={t.color.magenta} />
          </View>
        )}
      </View>

      <Text style={{ fontSize: 13, lineHeight: 18, color: colorSistema.texto2, textAlign: 'center' }}>
        {motivo ? `${motivo} ` : ''}No compartas el código.
      </Text>
    </Formulario>
  );
}
