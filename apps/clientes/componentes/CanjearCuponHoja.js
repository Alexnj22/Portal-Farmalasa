// Canjear el código de un cupón de regalo (2026-11-30). Se reparte un solo
// código para todos (la primera vez, el miércoles 2-dic de 5 a 10 p. m.); al
// escribirlo, la cuenta recibe un cupón con raspable que descubre los puntos.
// La base decide todo (`puntos_canjear_codigo`, acción `cupon_codigo`): la
// ventana, una vez por persona y quién puede recibir puntos. Aquí sólo se
// escribe el código y se muestra lo que la base contesta.
import { useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Text, TextInput, View } from 'react-native';
import Hoja from './Hoja';
import Presionable from './Presionable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import Icono from './Icono';
import { colorSistema } from './sistema';
import { Boton, RADIO } from './ui';
import { useSesion } from '../lib/sesion';
import { suave, useTema } from '../tema/tema';
import AireArriba from './AireArriba';

const limpiar = (v) => String(v ?? '').replace(/\s/g, '').toUpperCase();

export default function CanjearCuponHoja({ alCerrar, alCanjear }) {
  const t = useTema();
  const ins = useSafeAreaInsets();
  const pedir = useSesion((s) => s.pedir);
  const [codigo, setCodigo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);
  // El candado es una REF: dos toques antes del siguiente render no mandan dos veces.
  const enviandoYa = useRef(false);
  const superficie = t.oscuro ? '#1E1B24' : '#FFFFFF';
  const escrito = limpiar(codigo);

  const canjear = async () => {
    if (enviandoYa.current || !escrito) return;
    enviandoYa.current = true;
    let r;
    try {
      setEnviando(true); setError(null);
      r = await pedir('cupon_codigo', { codigo: escrito });
    } finally { enviandoYa.current = false; setEnviando(false); }
    if (!r?.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      setError(r?.sinConfirmar ? 'No sabemos si se usó. Revisa tus puntos antes de intentarlo de nuevo.'
        : r?.mensaje ?? 'Revisa tu conexión e intenta de nuevo.');
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    alCanjear?.(r);
  };

  return (
    <Hoja visible animationType="slide" presentationStyle="pageSheet" onRequestClose={alCerrar}>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colorSistema.fondo }} behavior="padding">
        <AireArriba />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 18 }}>
          <Text style={{ flex: 1, fontSize: 20, fontWeight: '800', color: colorSistema.texto }}>Usar un cupón</Text>
          <Presionable onPress={alCerrar} hitSlop={12} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: colorSistema.texto }}>Cancelar</Text>
          </Presionable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: ins.bottom + 24, gap: 14 }} keyboardShouldPersistTaps="handled">
          <View style={{ backgroundColor: superficie, borderRadius: RADIO.medio, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View style={{ width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: suave(t.color.magenta, t.oscuro ? 0.26 : 0.11) }}>
              <Icono sf="ticket.fill" respaldo="🎟" tam={22} color={t.color.magentaTexto} />
            </View>
            <Text style={{ flex: 1, fontSize: 15, lineHeight: 21, color: colorSistema.texto2 }}>
              Escribe el código que te dimos. Te sale un cupón para raspar con tu premio.
            </Text>
          </View>
          <TextInput value={codigo} onChangeText={(v) => { setCodigo(v); setError(null); }}
            placeholder="Código del cupón" placeholderTextColor={colorSistema.texto3}
            autoCapitalize="characters" autoCorrect={false} autoComplete="off" autoFocus
            returnKeyType="done" onSubmitEditing={canjear} maxLength={40}
            accessibilityLabel="Código del cupón"
            style={{ minHeight: 56, borderRadius: 16, paddingHorizontal: 16, fontSize: 20, fontWeight: '800', letterSpacing: 2, textAlign: 'center',
              color: colorSistema.texto, backgroundColor: superficie, borderWidth: 1.5, borderColor: error ? t.color.peligro : escrito ? t.color.magenta : 'transparent' }} />
          {error ? <Text style={{ fontSize: 14, lineHeight: 20, color: t.color.peligroTexto, textAlign: 'center' }}>{error}</Text> : null}
          {enviando ? <ActivityIndicator style={{ marginVertical: 8 }} />
            : <Boton alTocar={canjear} deshabilitado={!escrito}>Usar cupón</Boton>}
        </ScrollView>
      </KeyboardAvoidingView>
    </Hoja>
  );
}
