// La Tienda en la bienvenida (2026-12-22, pedido del usuario: «que sea visible y
// mucho más bonito el ir a la tienda sin registrarse»). Las fotos son de los
// productos destacados y llegan con la misma consulta que dice si la compra sin
// cuenta está encendida (lib/invitado.js): no se pide nada más.
import { Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import FotoProducto from './FotoProducto';
import Icono from './Icono';
import Presionable from './Presionable';
import { useTema } from '../tema/tema';

const COLUMNAS = 4;
const ALTO = 92;
const HUECO = 10;
// Cada columna empieza a otra altura, como una estantería que sigue fuera de la tarjeta.
const VACIAS = ['pills.fill', 'leaf.fill', 'heart.fill', 'drop.fill', 'cross.case.fill'];
const SUBE = [-46, -14, -58, -26];

export default function PortadaTienda({ productos, alTocar }) {
  const t = useTema();
  return (
    <Presionable onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}); alTocar(); }}
      accessibilityRole="button" accessibilityLabel="Entra a la tienda, sin registrarte"
      style={({ pressed }) => ({ borderRadius: 28, overflow: 'hidden', transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <LinearGradient colors={t.oscuro ? ['#6E1A6E', '#43104A'] : ['#A3259F', '#741A78']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}>
        <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden aria-hidden
          style={{ height: 172, overflow: 'hidden', flexDirection: 'row', gap: HUECO, paddingHorizontal: HUECO }}>
          {Array.from({ length: COLUMNAS }, (_, c) => (
            <View key={c} style={{ flex: 1, gap: HUECO, marginTop: SUBE[c] }}>
              {[0, 1, 2].map((fila) => {
                const p = productos.length ? productos[(fila * COLUMNAS + c) % productos.length] : null;
                // Sin fotos todavía (primera vez, o sin señal) queda el estante vacío, del mismo tamaño.
                return p ? <FotoProducto key={fila} id={p.id} nombre={p.nombre} foto={p.foto} alto={ALTO} radio={16} />
                  : (
                    <View key={fila} style={{ height: ALTO, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' }}>
                      <Icono sf={VACIAS[(fila * COLUMNAS + c) % VACIAS.length]} respaldo="" tam={30} color="rgba(255,255,255,0.55)" />
                    </View>
                  );
              })}
            </View>
          ))}
        </View>
        <View style={{ padding: 20, paddingTop: 18, gap: 14 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: '#FFFFFF', fontSize: 24, lineHeight: 29, fontWeight: '900' }}>Entra a la tienda, sin registrarte</Text>
            <Text style={{ color: '#FFFFFF', fontSize: 15, lineHeight: 21 }}>Mira precios y ofertas, paga en línea y retira en tu sucursal.</Text>
          </View>
          <View style={{ minHeight: 50, borderRadius: 999, backgroundColor: '#FFFFFF', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
            <Icono sf="bag.fill" respaldo="" tam={19} color="#741A78" />
            <Text style={{ color: '#741A78', fontSize: 17, fontWeight: '800' }}>Ver la tienda</Text>
          </View>
        </View>
      </LinearGradient>
    </Presionable>
  );
}
