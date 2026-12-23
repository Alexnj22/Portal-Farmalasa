// Lo que la app no puede resolver sola lo ve la farmacia por teléfono
// (2026-12-22, decisión del usuario: un DUI no puede tener dos cuentas).
import { Linking, Platform, Text, View } from 'react-native';
import { BotonSistema, colorSistema } from './sistema';
import { navegar } from '../lib/navegar';
import { useTema } from '../tema/tema';

export const TELEFONO_FARMACIA = '2301-0013';

export default function LlamarFarmacia({ mensaje }) {
  const t = useTema();
  // Un servidor que todavía no manda el número habla de «soporte»: se dice a quién llamar.
  const texto = String(mensaje ?? '').includes(TELEFONO_FARMACIA) ? mensaje : `No pudimos registrar ese DUI. Comunícate con la farmacia al ${TELEFONO_FARMACIA}.`;
  return (
    <View accessibilityLiveRegion="polite" style={{ paddingHorizontal: 16, paddingVertical: 14, gap: 12 }}>
      <Text selectable style={{ fontSize: 15, lineHeight: 21, fontWeight: '600', color: colorSistema.rojo }}>{texto}</Text>
      {/* En la computadora no se puede llamar: el número grande, para leerlo y copiarlo. */}
      {Platform.OS === 'web' ? <Text selectable style={{ fontSize: 24, fontWeight: '800', color: colorSistema.texto, fontVariant: ['tabular-nums'] }}>{TELEFONO_FARMACIA}</Text> : null}
      <BotonSistema etiqueta={`Llamar al ${TELEFONO_FARMACIA}`} color={t.color.magenta}
        alTocar={() => Linking.openURL(`tel:${TELEFONO_FARMACIA.replace(/\D/g, '')}`).catch(() => {})} />
      <BotonSistema etiqueta="Ya soy cliente" variante="outlined" color={t.color.magenta} alTocar={() => navegar('/entrar')} />
    </View>
  );
}
