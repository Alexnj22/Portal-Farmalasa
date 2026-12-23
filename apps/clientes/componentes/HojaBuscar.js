// La hoja para elegir de una lista larga escribiendo (2026-12-22): el distrito
// del registro y la actividad económica del crédito fiscal. `buscar(texto)`
// contesta la lista, o una promesa de `{ datos }` o `{ error }` si la da el
// servidor.
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Platform, Text, TextInput, View } from 'react-native';
import Hoja from './Hoja';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icono from './Icono';
import Presionable from './Presionable';
import { colorSistema } from './sistema';
import { useTema } from '../tema/tema';

const WEB = Platform.OS === 'web';
/** Baja el teclado al abrir la hoja; en la web se perdería el foco. */
export const bajarTeclado = () => { if (!WEB) Keyboard.dismiss(); };

export default function HojaBuscar({ abierto, titulo, campo, vacio, elegido, buscar, alElegir, alCerrar }) {
  // En la web, el foco vuelve a donde estaba: sin esto, quien usa el teclado
  // empezaba otra vez desde arriba. Se anota al pintar: en un efecto ya lo
  // habría tomado el buscador.
  const antes = useRef(null);
  if (WEB && abierto && !antes.current) antes.current = document.activeElement;
  // `onDismiss`: mientras la hoja baja, la web no deja salir el foco de ella.
  const devolver = () => { const el = antes.current; antes.current = null; el?.focus?.(); };
  return (
    <Hoja visible={abierto} animationType="slide" presentationStyle="pageSheet" onRequestClose={alCerrar} onDismiss={devolver}>
      {abierto ? <Lista titulo={titulo} campo={campo} vacio={vacio} elegido={elegido} buscar={buscar} alCerrar={alCerrar}
        alElegir={(x) => { Haptics.selectionAsync().catch(() => {}); bajarTeclado(); alElegir(x); alCerrar(); }} /> : null}
    </Hoja>
  );
}

function Lista({ titulo, campo, vacio, elegido, buscar, alElegir, alCerrar }) {
  const t = useTema();
  const ins = useSafeAreaInsets();
  const [texto, setTexto] = useState('');
  const [r, setR] = useState(() => { const x = buscar(''); return Array.isArray(x) ? { datos: x } : { datos: [], nota: vacio }; });
  const [buscando, setBuscando] = useState(false);
  // Sólo vale la respuesta de lo último que se escribió.
  const turno = useRef(0);
  const reloj = useRef(null);
  useEffect(() => () => { turno.current = -1; clearTimeout(reloj.current); }, []);

  function escribir(v) {
    setTexto(v);
    const mio = ++turno.current;
    clearTimeout(reloj.current);
    const directo = buscar(v, true);
    if (Array.isArray(directo)) { setR({ datos: directo, nota: vacio }); setBuscando(false); return; }
    setBuscando(true);
    reloj.current = setTimeout(async () => {
      const x = await buscar(v);
      if (turno.current !== mio) return;
      setBuscando(false);
      setR(Array.isArray(x) ? { datos: x, nota: vacio } : { datos: x.datos ?? [], nota: x.error ?? x.nota ?? vacio });
    }, 300);
  }

  return (
    <View style={{ flex: 1, backgroundColor: colorSistema.fondo }}>
    <View style={[{ flex: 1, paddingTop: Platform.OS === 'ios' ? 12 : ins.top + 8 },
      WEB && { width: '100%', maxWidth: 560, alignSelf: 'center' }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 8 }}>
        <Text accessibilityRole="header" style={{ flex: 1, fontSize: 20, fontWeight: '800', color: colorSistema.texto }}>{titulo}</Text>
        <Presionable onPress={alCerrar} accessibilityRole="button" accessibilityLabel="Cerrar" style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icono sf="xmark" respaldo="×" tam={16} color={colorSistema.texto2} />
        </Presionable>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginVertical: 8, paddingHorizontal: 14, minHeight: 46, borderRadius: 23,
        backgroundColor: t.oscuro ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.06)' }}>
        <Icono sf="magnifyingglass" respaldo="⌕" tam={16} color={colorSistema.texto3} />
        <TextInput value={texto} onChangeText={escribir} autoFocus autoCorrect={false} placeholder={campo} placeholderTextColor={colorSistema.placeholder}
          accessibilityLabel={campo} returnKeyType="search" clearButtonMode="while-editing"
          // Con el teclado: si queda uno solo, Enter lo elige.
          onSubmitEditing={() => { if (!buscando && r.datos.length === 1) alElegir(r.datos[0]); }} blurOnSubmit={false}
          style={[{ flex: 1, fontSize: 17, color: colorSistema.texto, paddingVertical: 8 }, WEB && { outlineStyle: 'none' }]} />
        {buscando ? <ActivityIndicator size="small" /> : null}
      </View>
      <FlatList data={r.datos} keyExtractor={(x) => x.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={16}
        contentContainerStyle={{ paddingBottom: ins.bottom + 24 }}
        ItemSeparatorComponent={() => <View style={{ height: 0.5, marginLeft: 20, backgroundColor: colorSistema.separador }} />}
        ListEmptyComponent={buscando ? null : <Text accessibilityLiveRegion="polite" style={{ padding: 20, fontSize: 15, color: colorSistema.texto2 }}>{r.nota ?? vacio}</Text>}
        renderItem={({ item: x }) => (
          <Presionable onPress={() => alElegir(x)} accessibilityRole="button" accessibilityState={{ selected: x.id === elegido }} accessibilityLabel={[x.nombre, x.donde].filter(Boolean).join(', ')}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingHorizontal: 20, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 17, color: colorSistema.texto }}>{x.nombre}</Text>
              {x.donde ? <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{x.donde}</Text> : null}
            </View>
            {x.id === elegido ? <Icono sf="checkmark" respaldo="✓" tam={16} color={t.color.magentaTexto} /> : null}
          </Presionable>
        )} />
    </View>
    </View>
  );
}
