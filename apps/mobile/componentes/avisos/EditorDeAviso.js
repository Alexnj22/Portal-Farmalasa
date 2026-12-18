// El texto del aviso con formato, en la app (2026-12-18). Gemelo de
// `src/components/avisos/EditorDeAviso.jsx`: las mismas marcas
// (`@nucleo/utils/contenidoDeAviso`), una barra que las pone sobre lo
// seleccionado, fotos al bucket `avisos` y la vista previa con el MISMO
// pintor que usa quien lo recibe.
import { useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as Haptics from 'expo-haptics';
import { Presionable as Pressable } from '../Tocable';
import { Campo } from '../formulario/Piezas';
import { colorSistema } from '../Formulario';
import { MARCA } from '../inicio/marca';
import { TONOS, LIMITES } from '@nucleo/utils/contenidoDeAviso';
import { subirFotoDeAviso } from '@nucleo/data/system';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';

const colorDeTono = (k) => ({ danger: MARCA.rojo, warning: MARCA.ambar, success: MARCA.verde, info: MARCA.azulClaro, neutral: colorSistema.texto2 }[k]);

function Boton({ etiqueta, onPress, children, deshabilitado }) {
  return (
    <Pressable onPress={() => { Haptics.selectionAsync().catch(() => {}); onPress(); }} disabled={deshabilitado}
      accessibilityRole="button" accessibilityLabel={etiqueta} hitSlop={4}
      style={({ pressed }) => ({ minWidth: 44, minHeight: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', borderRadius: 10,
        opacity: deshabilitado ? 0.4 : 1, backgroundColor: pressed ? colorSistema.relleno : 'transparent', transform: [{ scale: pressed ? 0.96 : 1 }] })}>
      {children}
    </Pressable>
  );
}

const LADO_MAXIMO = 1600;

export default function EditorDeAviso({ texto, onTexto, fotos, onFotos, employeeId, deshabilitado }) {
  const sel = useRef({ start: texto.length, end: texto.length });
  const [subiendo, setSubiendo] = useState(false);

  const envolver = (antes, despues) => {
    const { start, end } = sel.current;
    const elegido = texto.slice(start, end) || 'texto';
    onTexto(texto.slice(0, start) + antes + elegido + despues + texto.slice(end));
    // La selección guardada queda sobre lo que se acaba de marcar: sin esto, el
    // siguiente botón insertaba en la posición vieja (visto en el simulador).
    const desde = start + antes.length;
    sel.current = { start: desde, end: desde + elegido.length };
  };
  const marcarRenglon = (marca) => {
    const { start } = sel.current;
    const desde = texto.lastIndexOf('\n', start - 1) + 1;
    const linea = texto.slice(desde);
    onTexto(linea.startsWith(marca) ? texto.slice(0, desde) + linea.slice(marca.length) : texto.slice(0, desde) + marca + linea);
  };
  const agregarFoto = async () => {
    if (fotos.length >= LIMITES.fotos) { Alert.alert('Ya tiene todas las fotos', `Un aviso lleva hasta ${LIMITES.fotos} fotos.`); return; }
    const permiso = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permiso.granted) { Alert.alert('Sin permiso', 'La app necesita tus fotos para elegir una.'); return; }
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.7, selectionLimit: 1 });
    const a = r.canceled ? null : r.assets?.[0];
    if (!a) return;
    setSubiendo(true);
    try {
      // Siempre JPEG: el iPhone entrega HEIC aunque se pida calidad, y el portal y
      // el marcador (Chrome) no lo pintan (visto en pruebas, 2026-12-18). De paso
      // baja el lado mayor a ${LADO_MAXIMO} px: una foto de cámara pesaba 2.8 MB.
      let op = ImageManipulator.manipulate(a.uri);
      if (Math.max(a.width || 0, a.height || 0) > LADO_MAXIMO) {
        op = op.resize((a.width || 0) >= (a.height || 0) ? { width: LADO_MAXIMO } : { height: LADO_MAXIMO });
      }
      const hecha = await (await op.renderAsync()).saveAsync({ compress: 0.8, format: SaveFormat.JPEG });
      const body = await (await fetch(hecha.uri)).arrayBuffer();
      const ruta = await subirFotoDeAviso(employeeId, { body, contentType: 'image/jpeg' });
      // Con lo que hay AL TERMINAR, no con lo del inicio: la subida tarda y lo
      // escrito en el medio se perdía (Revisión, 2026-12-18). El campo además
      // queda quieto mientras sube, así que el número de la foto no cambia.
      const n = fotos.length + 1;
      onFotos((f) => [...f, ruta]);
      onTexto((t) => `${t.replace(/\s*$/, '')}${t.trim() ? '\n\n' : ''}[foto ${n}]`);
    } catch (e) {
      Alert.alert('No se pudo subir la foto', mensajeAmigable(e));
    }
    setSubiendo(false);
  };

  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
        <Boton etiqueta="Negrita" onPress={() => envolver('**', '**')} deshabilitado={deshabilitado || subiendo}>
          <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '800' }}>B</Text>
        </Boton>
        <Boton etiqueta="Título" onPress={() => marcarRenglon('# ')} deshabilitado={deshabilitado || subiendo}>
          <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>Título</Text>
        </Boton>
        <Boton etiqueta="Lista" onPress={() => marcarRenglon('- ')} deshabilitado={deshabilitado || subiendo}>
          <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>Lista</Text>
        </Boton>
        {TONOS.map((t) => (
          <Boton key={t.key} etiqueta={`Color ${t.nombre}`} onPress={() => envolver(`{${t.nombre}:`, '}')} deshabilitado={deshabilitado || subiendo}>
            <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: colorDeTono(t.key) }} />
          </Boton>
        ))}
        <Boton etiqueta="Agregar foto" onPress={agregarFoto} deshabilitado={deshabilitado || subiendo || fotos.length >= LIMITES.fotos}>
          <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '700' }}>{subiendo ? 'Subiendo…' : 'Foto'}</Text>
        </Boton>
      </View>
      <Campo value={texto} onChangeText={onTexto} placeholder="Mensaje" style={{ minHeight: 120 }} editable={!deshabilitado && !subiendo}
        onSelectionChange={(e) => { sel.current = e.nativeEvent.selection; }} />
      <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{'Selecciona una palabra y elige negrita o un color. **negrita** · {rojo:texto} · # Título · - lista'}</Text>
    </View>
  );
}
