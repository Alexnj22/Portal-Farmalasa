// Las zonas de un conteo: quién está en cada una y cuánto lleva. Tocar una la
// toma y empieza a contar; varias personas pueden estar en la misma. Quien
// dirige las arma aquí mismo.
import { useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { guardarZonasDelConteo } from '@nucleo/data/conteoPorZonas';
import { ZONAS_COMUNES, avanceDeConteo, zonasParaGuardar } from '@nucleo/utils/capturaPorZonas';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { Presionable as Pressable } from '../../Tocable';
import Avatar from '../../Avatar';
import ConAurora from '../../inventarioInicial/piel/ConAurora';
import EncabezadoDeHoja from '../../inventarioInicial/piel/EncabezadoDeHoja';
import Vidrio from '../../inventarioInicial/piel/Vidrio';
import IconoFijo from '../../inventarioInicial/piel/IconoFijo';
import { iconoDe } from '../../../tema/iconos';
import { colorSistema } from '../../inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo, Ficha } from '../../inventarioInicial/piel/Piezas';
import { Rotulo } from '../../inventarioInicial/piel/carga';
import { Pildora } from '../../inventarioInicial/piel/PiezasDeAviso';
import { MARCA } from '../../inventarioInicial/piel/marca';

const ESTADO = { PENDIENTE: ['Sin empezar', () => colorSistema.texto2], CONTANDO: ['Contando', () => MARCA.ambar], LISTA: ['Terminada', () => MARCA.verde] };

export function BarraDeAvance({ pct }) {
  if (pct == null) return null;
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: colorSistema.separador, overflow: 'hidden' }}>
      <View style={{ width: `${pct}%`, height: 6, backgroundColor: pct >= 100 ? MARCA.verde : MARCA.azulClaro }} />
    </View>
  );
}

export function TarjetaDeZona({ zona, enEspera = 0, ocupada, onPress }) {
  const [texto, color] = ESTADO[zona.estado] ?? ESTADO.PENDIENTE;
  const avance = avanceDeConteo(zona.contados, zona.esperados);
  const personas = zona.personas ?? [];
  return (
    <Pressable onPress={onPress} disabled={ocupada} accessibilityRole="button" accessibilityLabel={`${zona.nombre}, ${texto}, ${avance.texto}`}
      style={({ pressed }) => ({ opacity: ocupada ? 0.6 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <Vidrio radio={20} interactivo>
        <View style={{ padding: 16, gap: 10, minHeight: 76 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 18, fontWeight: '700' }}>{zona.nombre}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 15, fontVariant: ['tabular-nums'] }}>{[avance.texto, enEspera ? `${enEspera} por enviar` : null].filter(Boolean).join(' · ')}</Text>
            </View>
            <Pildora texto={ocupada ? 'Abriendo…' : texto} color={color()} />
          </View>
          <BarraDeAvance pct={avance.pct} />
          {personas.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              {personas.map((p) => (
                <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Avatar empleado={{ id: p.id, name: p.nombre, photo: p.photo_url }} tamano={24} pendientes={false} />
                  <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{shortEmployeeName(p.nombre)}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      </Vidrio>
    </Pressable>
  );
}

/** Armar las zonas: nombres sugeridos a un toque, y escribir los demás. Quien dirige. */
export function EditarZonas({ conteoId, zonas, onCerrar, onGuardado }) {
  const [filas, setFilas] = useState(() => (zonas ?? []).map((z) => ({ id: z.id, nombre: z.nombre, contados: z.contados })));
  const [nueva, setNueva] = useState('');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const agregar = (nombre) => { if (nombre.trim()) setFilas((x) => [...x, { nombre }]); setNueva(''); setError(''); };
  const libres = ZONAS_COMUNES.filter((n) => !filas.some((z) => z.nombre.trim().toLowerCase() === n.toLowerCase()));
  const guardar = async () => {
    const lista = zonasParaGuardar(nueva.trim() ? [...filas, { nombre: nueva }] : filas);
    if (!lista.length) { setError('Agrega al menos una zona.'); return; }
    setGuardando(true);
    const r = await guardarZonasDelConteo(conteoId, lista);
    setGuardando(false);
    if (r.error) { setError(r.error); return; }
    onGuardado(r);
  };
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!guardando} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo="Zonas del conteo" subtitulo="Los lugares donde se cuenta" ocupado={guardando} onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
            {filas.map((z, i) => (
              <View key={z.id ?? `n${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Campo multiline={false} value={z.nombre} maxLength={40} accessibilityLabel={`Zona ${i + 1}`}
                    onChangeText={(v) => setFilas((x) => x.map((y, j) => (j === i ? { ...y, nombre: v } : y)))} />
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel={`Quitar ${z.nombre}`}
                  onPress={() => (Number(z.contados) > 0
                    ? Alert.alert('No se puede quitar', `${z.nombre} ya tiene productos contados.`)
                    : setFilas((x) => x.filter((_, j) => j !== i)))}
                  style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                  <IconoFijo name={iconoDe('X')} size={20} color={colorSistema.texto2} />
                </Pressable>
              </View>
            ))}
            <Campo multiline={false} value={nueva} onChangeText={setNueva} maxLength={40} placeholder="Otra zona" onSiguiente={() => agregar(nueva)} />
            {libres.length ? (
              <View style={{ gap: 8 }}>
                <Rotulo>Agregar</Rotulo>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{libres.map((n) => <Ficha key={n} texto={n} onPress={() => agregar(n)} />)}</View>
              </View>
            ) : null}
            {error ? <Aviso tono="freno" texto={error} /> : null}
            <BotonGrande texto={guardando ? 'Guardando…' : 'Guardar'} deshabilitado={guardando} onPress={guardar} />
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}
