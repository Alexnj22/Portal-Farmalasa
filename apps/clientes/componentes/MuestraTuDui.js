// La cuenta con el DUI por confirmar (2026-12-22): se registró en la app y
// ninguna sucursal ha visto su DUI. Compra, pide crédito fiscal y ve sus
// reservas; los puntos ya se acumulan, pero se ven y se canjean después. Quien
// cierra lo demás es el servidor (`SIN_DUI_VISTO`); esto lo dice.
import { Text, View } from 'react-native';
import Icono from './Icono';
import { Boton, Tarjeta } from './ui';
import { colorSistema } from './sistema';
import { suave, useTema } from '../tema/tema';
import { navegar } from '../lib/navegar';

export default function MuestraTuDui({ detalle }) {
  const t = useTema();
  return (
    <Tarjeta estilo={{ gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 48, height: 48, borderRadius: 15, alignItems: 'center', justifyContent: 'center',
          backgroundColor: suave(t.color.magenta, t.oscuro ? 0.28 : 0.14) }}>
          <Icono sf="person.text.rectangle.fill" respaldo="" tam={22} color={t.color.magentaTexto} />
        </View>
        <Text accessibilityRole="header" style={{ flex: 1, fontSize: 18, fontWeight: '800', color: colorSistema.texto }}>Ya estás acumulando puntos</Text>
      </View>
      <Text style={{ fontSize: 16, lineHeight: 22, color: colorSistema.texto }}>Muestra tu DUI en cualquier sucursal para verlos y canjearlos.</Text>
      {detalle ? <Text style={{ fontSize: 14, lineHeight: 19, color: colorSistema.texto2 }}>{detalle}</Text> : null}
      <Boton alTocar={() => navegar('/sucursales')}>Ver sucursales</Boton>
    </Tarjeta>
  );
}
