// Contar entre varios: quién más está contando y qué tiene abierto cada quien.
// La misma tira en los tres conteos (inicial, por zonas y la lista de siempre).
import { useState } from 'react';
import { Alert, Platform, ScrollView, Text, View } from 'react-native';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useNombresEnVivo } from '@nucleo/hooks/useConteoEnVivo';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import Avatar from '../Avatar';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../inventarioInicial/piel/Formulario';

/** «Ya lo contó otra persona». El orden es siempre Sumar, Corregir, No contarlo: Android lee los botones al revés. */
export function preguntarRepetido(titulo, detalle, { sumar, corregir, no }) {
  const botones = [sumar, corregir, no && { ...no, style: 'cancel' }].filter(Boolean);
  Alert.alert(titulo, detalle, Platform.OS === 'android' ? botones.reverse() : botones);
}

const MUCHOS = 4;   // desde aquí, sólo las fotos; el detalle, al tocar

/** `conocido(id)`: el nombre de un producto que la pantalla ya tiene; los demás se piden una vez. */
export default function EnVivo({ vivo, conocido = null }) {
  const personas = useStaffStore((s) => s.employees) ?? [];
  const nombreDe = useNombresEnVivo(vivo.otros, conocido);
  const [detalle, setDetalle] = useState(false);
  const n = vivo.otros.length;
  if (!n) return null;
  if (n >= MUCHOS && !detalle) {
    return (
      <Pressable onPress={() => setDetalle(true)} accessibilityRole="button" accessibilityLabel={`${n} más contando. Ver quién y qué producto`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
        <View style={{ flexDirection: 'row' }}>
          {vivo.otros.slice(0, 6).map(({ quien }, i) => (
            <View key={quien} style={{ marginLeft: i ? -8 : 0 }}><Avatar empleado={personas.find((x) => x.id === quien) ?? { id: quien, name: '' }} tamano={32} pendientes={false} /></View>
          ))}
        </View>
        <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '600' }}>{`${n} más contando`}</Text>
      </Pressable>
    );
  }
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14 }} accessibilityLabel="Quién más está contando">
      {vivo.otros.map(({ quien, producto }) => {
        const e = personas.find((x) => x.id === quien);
        return (
          <View key={quien} accessible style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: vivo.otros.length > 1 ? 220 : 330, minHeight: 40 }}>
            <Avatar empleado={e ?? { id: quien, name: '' }} tamano={32} pendientes={false} />
            <View style={{ flexShrink: 1 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '600' }} numberOfLines={1}>{e ? shortEmployeeName(e) : 'Otra persona'}</Text>
              {producto ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }} numberOfLines={1}>{nombreDe(producto) ?? 'Contando'}</Text> : null}
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}
