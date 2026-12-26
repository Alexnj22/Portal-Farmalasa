// Lo que se hace con un renglón al revisar un conteo: recontarlo (a ciegas,
// una cantidad por precio) o poner el motivo de una o varias diferencias.
// Gemela de `AtenderRenglon` del portal. Al guardar pasa solo al que sigue.
import { useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useFactorDePresentacion } from '@nucleo/hooks/useRevisionDeConteo';
import { formatQty } from '@nucleo/utils/formatNumber';
import { conSigno, loteDelRenglon, motivosPara, parteVacia, partesDelRecuento } from '@nucleo/utils/revisionConteo';
import ConAurora from '../inventarioInicial/piel/ConAurora';
import EncabezadoDeHoja from '../inventarioInicial/piel/EncabezadoDeHoja';
import { colorSistema } from '../inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo, Opciones, Seccion } from '../inventarioInicial/piel/Piezas';
import { Rotulo } from '../inventarioInicial/piel/carga';
import { avisarFallo } from '../inventarioInicial/confirmar';

const GRANDE = { fontSize: 28, fontWeight: '700', minHeight: 60 };

function Recuento({ fila, onGuardar, onCerrarProducto, onOcupado }) {
  const factor = useFactorDePresentacion(fila);
  const [partes, setPartes] = useState([parteVacia()]);
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const campos = useRef({});
  const poner = (i, k, v) => { setPartes((x) => x.map((p, j) => (j === i ? { ...p, [k]: v } : p))); setError(''); };
  const correr = async (accion) => {
    setGuardando(true); onOcupado(true);
    const g = await accion();
    setGuardando(false); onOcupado(false);
    if (g.error) { avisarFallo(); setError(g.error); return; }
    // Si se volvió a mover sigue este mismo lote: hay que contarlo otra vez, no reenviar lo de antes.
    setPartes([parteVacia()]); setNota('');
  };
  const guardar = () => {
    const r = partesDelRecuento(partes, factor);
    if (r.falta) { setError(r.falta); campos.current[r.i]?.focus(); return; }
    correr(() => onGuardar(fila, r.partes, nota.trim()));
  };
  const cerrar = () => Alert.alert('¿Cerrar el producto?', `${fila.producto}: los lotes que no recontaste quedan en 0.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Dejar en 0 y cerrar', style: 'destructive', onPress: () => correr(() => onCerrarProducto(fila)) },
  ]);
  return (
    <View style={{ gap: 16 }}>
      {partes.map((p, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ flex: 1, gap: 4 }}>
            <Rotulo>Cuántos hay</Rotulo>
            <Campo multiline={false} ref={(r) => { campos.current[i] = r; }} autoFocus value={p.cantidad} keyboardType="number-pad" maxLength={20} accessibilityLabel="Cuántos hay"
              onChangeText={(v) => poner(i, 'cantidad', v.replace(/\D/g, ''))} onSiguiente={guardar} style={GRANDE} />
          </View>
          {factor ? (
            <View style={{ flex: 1, gap: 4 }}>
              <Rotulo>Precio impreso $</Rotulo>
              <Campo multiline={false} value={p.precio} keyboardType="decimal-pad" accessibilityLabel="Precio impreso"
                onChangeText={(v) => poner(i, 'precio', v.replace(/[^\d.,]/g, ''))} onSiguiente={guardar} style={GRANDE} />
            </View>
          ) : null}
        </View>
      ))}
      {factor ? <BotonGrande borde texto="Hay con otro precio" onPress={() => setPartes((x) => [...x, parteVacia()])} /> : null}
      <View style={{ gap: 4 }}>
        <Rotulo>Nota (opcional)</Rotulo>
        <Campo multiline={false} value={nota} maxLength={200} onChangeText={setNota} accessibilityLabel="Nota" />
      </View>
      {error ? <Aviso tono="freno" texto={error} /> : null}
      <BotonGrande texto={guardando ? 'Guardando…' : 'Guardar recuento'} deshabilitado={guardando} onPress={guardar} />
      {fila.tarea === 'A_MEDIAS' ? <BotonGrande borde texto="No hay más: dejar en 0" deshabilitado={guardando} onPress={cerrar} /> : null}
    </View>
  );
}

function Motivo({ filas, motivos, onGuardar, onOcupado }) {
  const opciones = motivosPara(motivos, filas);
  const [elegido, setElegido] = useState(null);
  const [nota, setNota] = useState('');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const notaRef = useRef(null);
  const m = opciones.find((x) => x.clave === elegido);
  const guardar = async () => {
    if (!m) { setError('Elige el motivo.'); return; }
    if (m.pide_nota && !nota.trim()) { setError('Escribe una nota que explique la diferencia.'); notaRef.current?.focus(); return; }
    setGuardando(true); onOcupado(true);
    const r = await onGuardar(filas, m.clave, nota.trim());
    setGuardando(false); onOcupado(false);
    if (r.error) { avisarFallo(); setError(r.error); }
  };
  if (!opciones.length) return <Aviso tono="cuidado" texto="Elegiste faltantes y sobrantes juntos. Atiéndelos por separado." />;
  return (
    <View style={{ gap: 16 }}>
      <Seccion titulo="Motivo">
        <Opciones opciones={opciones.map((x) => ({ id: x.clave, label: x.nombre }))} valor={elegido} onCambiar={(v) => { setElegido(v); setError(''); }} />
      </Seccion>
      <View style={{ gap: 4 }}>
        <Rotulo>{m?.pide_nota ? 'Qué pasó' : 'Nota (opcional)'}</Rotulo>
        <Campo ref={notaRef} value={nota} maxLength={200} onChangeText={(v) => { setNota(v); setError(''); }} accessibilityLabel="Nota" />
      </View>
      {error ? <Aviso tono="freno" texto={error} /> : null}
      <BotonGrande texto={guardando ? 'Guardando…' : 'Guardar motivo'} deshabilitado={guardando} onPress={guardar} />
    </View>
  );
}

/** `filas`: una por recontar, o una o varias sin motivo. `previo`: cómo quedó lo que se acaba de guardar. */
export default function HojaDeAtender({ filas, motivos, pierdeAprobar, previo, onRecontar, onMotivo, onCerrarProducto, onCerrar }) {
  const [ocupado, setOcupado] = useState(false);
  const f = filas[0];
  const clave = filas.map((x) => x.item_id).join();
  const varias = filas.length > 1;
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!ocupado} onRequestClose={ocupado ? undefined : onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo={varias ? `${filas.length} diferencias` : f.producto} subtitulo={varias ? 'El mismo motivo para todas' : loteDelRenglon(f)} ocupado={ocupado} onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView key={clave} contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
            {previo ? <Aviso texto={previo} /> : null}
            {f.tarea === 'MOTIVO' ? (<>
              {varias ? null : <Text style={{ color: colorSistema.texto, fontSize: 16, fontVariant: ['tabular-nums'] }}>{`Sistema ${formatQty(f.sistema)} · Físico ${formatQty(f.fisico)} · Diferencia ${conSigno(f.diferencia)}`}</Text>}
              <Motivo filas={filas} motivos={motivos} onGuardar={onMotivo} onOcupado={setOcupado} />
            </>) : (<>
              <Text style={{ color: colorSistema.texto, fontSize: 16 }}>{f.tarea === 'A_MEDIAS' ? 'Ya recontaste otro lote de este producto. Recuenta también éste.' : 'Se movió mientras se contaba. Vuelve al estante y cuéntalo otra vez.'}</Text>
              {pierdeAprobar ? <Aviso texto="Si lo recuentas tú, el conteo lo aprueba otra persona." /> : null}
              <Recuento fila={f} onGuardar={onRecontar} onCerrarProducto={onCerrarProducto} onOcupado={setOcupado} />
            </>)}
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}
