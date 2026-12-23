// «Entrar como Ana con Face ID» (2026-12-22, pedido del usuario): grande y
// arriba, y se queda ahí si se canceló o no lo reconoció. Lo de entrar con otra
// cuenta sigue abajo, con su propio botón.
import { Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import Icono from './Icono';
import Presionable from './Presionable';
import { useTema } from '../tema/tema';

export default function BotonBiometria({ biometria, rotulo, repetir = false, ocupado = false, alTocar }) {
  const t = useTema();
  const huella = biometria === 'huella' || biometria === 'Touch ID';
  const principal = ocupado ? 'Entrando…' : repetir ? 'Intentar de nuevo' : rotulo;
  return (
    <Presionable disabled={ocupado} onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); alTocar(); }}
      accessibilityRole="button" accessibilityLabel={repetir ? `Intentar de nuevo. ${rotulo}` : rotulo} accessibilityState={{ disabled: ocupado, busy: ocupado }}
      style={({ pressed }) => ({ marginHorizontal: 16, minHeight: 72, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 16,
        backgroundColor: t.color.magenta, opacity: ocupado ? 0.7 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <Icono sf={huella ? 'touchid' : 'faceid'} respaldo="" tam={34} color="#FFFFFF" />
      <View style={{ flex: 1 }}>
        <Text style={{ color: '#FFFFFF', fontSize: 18, lineHeight: 23, fontWeight: '800' }}>{principal}</Text>
        {repetir && !ocupado ? <Text style={{ color: '#FFFFFF', fontSize: 14, lineHeight: 19 }}>{rotulo}</Text> : null}
      </View>
    </Presionable>
  );
}
