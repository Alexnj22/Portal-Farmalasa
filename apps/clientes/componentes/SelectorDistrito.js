// La fila «Distrito» del registro y su hoja para buscarlo (2026-12-21). Son
// 262: se escribe el nombre y se toca. Debajo de cada uno va el municipio y el
// departamento, porque hay nombres repetidos («San Lorenzo»).
import { useMemo, useState } from 'react';
import { FlatList, Keyboard, Modal, Platform, Text, TextInput, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icono from './Icono';
import Presionable from './Presionable';
import { colorSistema } from './sistema';
import { useTema } from '../tema/tema';
import { buscarDistritos } from '../lib/distritos';

export default function SelectorDistrito({ valor, alCambiar }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <>
      <Presionable onPress={() => { Keyboard.dismiss(); Haptics.selectionAsync().catch(() => {}); setAbierto(true); }} accessibilityRole="button"
        accessibilityLabel={valor ? `Distrito, ${valor.nombre}, ${valor.donde}` : 'Distrito, elige el tuyo'}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10, opacity: pressed ? 0.6 : 1 })}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 17, color: valor ? colorSistema.texto : colorSistema.placeholder }}>{valor?.nombre ?? 'Distrito donde vives'}</Text>
          {valor ? <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{valor.donde}</Text> : null}
        </View>
        <Icono sf="chevron.right" respaldo="›" tam={13} color={colorSistema.texto3} />
      </Presionable>
      <Modal visible={abierto} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setAbierto(false)}>
        {abierto ? <Lista elegido={valor?.id} alCerrar={() => setAbierto(false)}
          alElegir={(x) => { Haptics.selectionAsync().catch(() => {}); alCambiar(x); setAbierto(false); }} /> : null}
      </Modal>
    </>
  );
}

function Lista({ elegido, alElegir, alCerrar }) {
  const t = useTema();
  const ins = useSafeAreaInsets();
  const [texto, setTexto] = useState('');
  const datos = useMemo(() => buscarDistritos(texto), [texto]);
  return (
    <View style={[{ flex: 1, backgroundColor: colorSistema.fondo, paddingTop: Platform.OS === 'ios' ? 12 : ins.top + 8 },
      Platform.OS === 'web' && { width: '100%', maxWidth: 560, alignSelf: 'center' }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 8 }}>
        <Text accessibilityRole="header" style={{ flex: 1, fontSize: 20, fontWeight: '800', color: colorSistema.texto }}>¿En qué distrito vives?</Text>
        <Presionable onPress={alCerrar} accessibilityRole="button" accessibilityLabel="Cerrar" style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icono sf="xmark" respaldo="×" tam={16} color={colorSistema.texto2} />
        </Presionable>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginVertical: 8, paddingHorizontal: 14, minHeight: 46, borderRadius: 23,
        backgroundColor: t.oscuro ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.06)' }}>
        <Icono sf="magnifyingglass" respaldo="⌕" tam={16} color={colorSistema.texto3} />
        <TextInput value={texto} onChangeText={setTexto} autoFocus autoCorrect={false} placeholder="Busca tu distrito" placeholderTextColor={colorSistema.placeholder}
          accessibilityLabel="Busca tu distrito" returnKeyType="search" clearButtonMode="while-editing"
          style={[{ flex: 1, fontSize: 17, color: colorSistema.texto, paddingVertical: 8 }, Platform.OS === 'web' && { outlineStyle: 'none' }]} />
      </View>
      <FlatList data={datos} keyExtractor={(x) => x.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={16}
        contentContainerStyle={{ paddingBottom: ins.bottom + 24 }}
        ItemSeparatorComponent={() => <View style={{ height: 0.5, marginLeft: 20, backgroundColor: colorSistema.separador }} />}
        ListEmptyComponent={<Text style={{ padding: 20, fontSize: 15, color: colorSistema.texto2 }}>No encontramos ese distrito. Prueba con el nombre de tu municipio.</Text>}
        renderItem={({ item: x }) => (
          <Presionable onPress={() => alElegir(x)} accessibilityRole="button" accessibilityState={{ selected: x.id === elegido }} accessibilityLabel={`${x.nombre}, ${x.donde}`}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingHorizontal: 20, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 17, color: colorSistema.texto }}>{x.nombre}</Text>
              <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{x.donde}</Text>
            </View>
            {x.id === elegido ? <Icono sf="checkmark" respaldo="✓" tam={16} color={t.color.magentaTexto} /> : null}
          </Presionable>
        )} />
    </View>
  );
}
