// Antes de cerrar el inventario inicial: lo contado que quedó sin costo o sin
// descuentos (gemela de `inventarioInicial/AntesDeCerrar.jsx` del portal).
// Avisa y deja completar cada producto; nunca impide cerrar. Sólo la abre
// quien dirige, que es quien ve los costos.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Modal, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { porCompletarEnInventarioInicial } from '@nucleo/data/inventarioInicial';
import { cuentaPorCompletar, quienApruebaInicial, textoDeLoQueFalta } from '@nucleo/utils/inventarioInicial';
import { filtrar } from '@nucleo/utils/busqueda';
import { formatQty } from '@nucleo/utils/formatNumber';
import { Presionable as Pressable } from '../Tocable';
import CompletarProducto from './CompletarProducto';
import ConAurora from './piel/ConAurora';
import EncabezadoDeHoja from './piel/EncabezadoDeHoja';
import { colorSistema } from './piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando, Vacio } from './piel/Piezas';
import { Pildora } from './piel/PiezasDeAviso';
import { MARCA } from './piel/marca';

export default function AntesDeCerrar({ inventarioId, permisos = null, repetidos = 0, puedeCambiarPrecio, onCerrar, onCerrarInventario }) {
  const [productos, setProductos] = useState(null);
  const [error, setError] = useState(null);
  const [texto, setTexto] = useState('');
  const [elegido, setElegido] = useState(null);

  const leer = useCallback(async () => {
    const r = await porCompletarEnInventarioInicial(inventarioId);
    setError(r.error);
    // Si falla al releer, la lista que ya estaba se queda.
    setProductos((x) => (r.error ? x ?? [] : r.productos));
  }, [inventarioId]);
  useEffect(() => { leer(); }, [leer]);

  const visibles = useMemo(() => (texto.trim() ? filtrar(texto, productos ?? [], (p) => [p.nombre]).resultados : productos ?? []), [texto, productos]);

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo="Antes de cerrar" onCerrar={onCerrar} />
        {!productos ? <Cargando /> : (
          <>
            <FlatList data={visibles} keyExtractor={(p) => String(p.id)} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
              style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 20 }}
              ListHeaderComponent={(
                <View style={{ gap: 12, paddingTop: 12, paddingBottom: 10 }}>
                  <Aviso texto={quienApruebaInicial(permisos)} />
                  {error ? <Aviso tono="cuidado" texto={`No se pudo revisar si falta algo. ${error}`} /> : null}
                  {error ? <BotonGrande texto="Intentar de nuevo" borde onPress={leer} /> : null}
                  {repetidos ? <Aviso tono="cuidado" texto={`${repetidos === 1 ? 'Un producto lo contaron' : `${repetidos} productos los contaron`} varias personas. Revísalo en «Revisar» antes de cerrar.`} /> : null}
                  {productos.length ? <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '600' }}>{cuentaPorCompletar(productos)}</Text> : null}
                  {productos.length ? <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>Toca un producto para completarlo. También puedes cerrar así.</Text> : null}
                  {productos.length > 8 ? <Campo multiline={false} value={texto} onChangeText={setTexto} placeholder="Buscar producto" autoCorrect={false} clearButtonMode="while-editing" /> : null}
                </View>
              )}
              ListEmptyComponent={error ? null : texto.trim() ? <Vacio enSeccion titulo="Nada coincide con la búsqueda." />
                : repetidos ? null : <Vacio tono="bien" titulo="Todo está completo" detalle="Lo contado tiene costo y descuentos." />}
              renderItem={({ item: p, index }) => (
                <Pressable onPress={() => { Haptics.selectionAsync().catch(() => {}); setElegido(p); setTexto(''); }} accessibilityRole="button"
                  accessibilityLabel={`${p.nombre}. ${textoDeLoQueFalta(p).join('. ')}`} accessibilityHint="Completar"
                  style={({ pressed }) => ({ minHeight: 56, paddingVertical: 10, gap: 6, borderTopWidth: index ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{p.nombre}</Text>
                    <Text style={{ color: colorSistema.texto2, fontSize: 18 }}>›</Text>
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    {textoDeLoQueFalta(p).map((t) => <Pildora key={t} texto={t} color={MARCA.ambar} />)}
                    <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{`${formatQty(p.unidades)} ${p.unidades === 1 ? 'unidad' : 'unidades'}`}</Text>
                  </View>
                </Pressable>
              )} />
            <View style={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: 34, gap: 8, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
              <Text style={{ color: colorSistema.texto2, fontSize: 14, textAlign: 'center' }}>Al cerrar ya no se podrá contar. Se puede volver a abrir.</Text>
              <BotonGrande texto={productos.length || repetidos ? 'Cerrar así' : 'Cerrar inventario'} onPress={onCerrarInventario} />
            </View>
          </>
        )}
        {elegido ? (
          <CompletarProducto inventarioId={inventarioId} producto={elegido} puedeCambiarPrecio={puedeCambiarPrecio}
            onCerrar={() => setElegido(null)} onGuardado={() => { setElegido(null); leer(); }} />
        ) : null}
      </ConAurora>
    </Modal>
  );
}
