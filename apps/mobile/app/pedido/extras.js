// Lo que llegó y NO venía en el pedido, NATIVO — la pantalla «Extras» del
// `RecepcionModal` del portal: buscar el producto, anotarlo con su
// presentación y cantidad, corregirlo o quitarlo.
//
// Cada extra se escribe EN EL MOMENTO (`agregarExtraAPedido`): nace como un
// renglón del pedido con `error_tipo = 'sobrante'`, así que aparece en
// Diferencias con sus dos salidas y reabrir la pantalla lo encuentra. Con una
// propuesta en curso, la cantidad es la que aceptó la otra parte: se muestra,
// no se toca. Las opciones y la lista salen del núcleo (`extrasDeRecepcion`).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../../componentes/Tocable';
import Indicador from '../../componentes/Indicador';
import { Stack, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { fetchPedidoItemsAll } from '@nucleo/data/pedidos';
import {
  actualizarExtraDePedido, agregarExtraAPedido, fetchLastDispatchInfo, fetchProductPreciosOpts, quitarExtraDePedido, searchAvailableProducts,
} from '@nucleo/data/recepcion';
import { extrasDeRenglones, opcionesDeExtra, opcionesDelCatalogo, tipoDeOpcion } from '@nucleo/utils/extrasDeRecepcion';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import { ERP_NAMES } from '@nucleo/constants/erp';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { Aviso, Campo, Ficha, Seccion, Cargando, exigeParametro } from '../../componentes/formulario/Piezas';
import { MARCA } from '../../componentes/inicio/marca';
import { fallo } from '../../componentes/Progreso';

// Si no se pueden leer las presentaciones, LANZA: con `[]` el extra se anotaba
// con factor 1 sin avisar (Revisión R17). El último despacho sí es opcional.
const opcionesDe = async (productId) => {
  const [{ data, error }, { data: ult }] = await Promise.all([
    Promise.resolve(fetchProductPreciosOpts(productId)),
    Promise.resolve(fetchLastDispatchInfo(productId)).catch(() => ({ data: [] })),
  ]);
  if (error) throw error;
  return opcionesDeExtra(opcionesDelCatalogo(data ?? []), ult?.[0] ?? null);
};

function Paso({ texto, onPress, deshabilitado }) {
  return (
    <Pressable disabled={deshabilitado} onPress={onPress}
      style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(127,127,127,0.18)', opacity: deshabilitado ? 0.3 : pressed ? 0.6 : 1 })}>
      <Text style={{ color: colorSistema.texto, fontSize: 22, fontWeight: '600' }}>{texto}</Text>
    </Pressable>
  );
}

function ExtrasDelPedido() {
  const { pedidoId, sucId, numero } = useLocalSearchParams();
  const suc = Number(sucId);
  const [renglones, setRenglones] = useState(null);
  const [extras, setExtras] = useState([]);
  const [opciones, setOpciones] = useState({});
  const [texto, setTexto] = useState('');
  const termino = useTextoRebotado(texto, 300).trim();
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(async () => {
    // Si la carga falla se DICE y no se pisa lo que había: con `[]` la
    // pantalla mostraba «sin extras» y parecía que no había nada anotado.
    let rows;
    try { rows = await fetchPedidoItemsAll(pedidoId, suc); } catch (e) { fallo('No se pudo cargar lo anotado', mensajeAmigable(e)); return; }
    setRenglones(rows ?? []);
    const ex = extrasDeRenglones(rows ?? []);
    setExtras(ex);
    const ops = {};
    try {
      await Promise.all(ex.map(async (e) => { ops[e.erp_product_id] = await opcionesDe(e.erp_product_id); }));
    } catch (e) { fallo('No se pudieron cargar las presentaciones', mensajeAmigable(e)); }
    setOpciones((o) => ({ ...o, ...ops }));
  }, [pedidoId, suc]);
  useEffect(() => { cargar(); }, [cargar]);

  const excluir = useMemo(() => [...(renglones ?? []).map((r) => r.erp_product_id), ...extras.map((e) => e.erp_product_id)], [renglones, extras]);
  useEffect(() => {
    if (termino.length < 2) { setResultados([]); return undefined; }
    let vivo = true;
    setBuscando(true);
    Promise.resolve(searchAvailableProducts(termino, excluir)).then(({ data }) => { if (vivo) setResultados((data ?? []).slice(0, 8)); })
      .catch(() => {}).finally(() => { if (vivo) setBuscando(false); });
    return () => { vivo = false; };
  }, [termino, excluir]);

  const agregar = async (prod) => {
    setOcupado(true);
    try {
      const ops = await opcionesDe(prod.id);
      const f = ops[0]?.factor ?? 1;
      // Se escribe ANTES de pintarlo: si la base lo rechaza (el producto sí venía,
      // o esta sala no es la que recibe), se dice ahora.
      const { data: id, error } = await agregarExtraAPedido({ pedidoId, sucursalId: suc, productId: prod.id, cantidad: 1, factor: f, tipo: ops[0]?.tipo ?? null, nota: null });
      if (error) throw error;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setOpciones((o) => ({ ...o, [prod.id]: ops }));
      setExtras((xs) => [...xs, { id: Number(id), erp_product_id: prod.id, nombre: prod.nombre, fPres: f, fQty: 1, nota: '', bloqueado: false }]);
      setTexto(''); setResultados([]);
    } catch (e) {
      fallo('No se pudo anotar', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };

  const escribir = async (e) => {
    // Sin las presentaciones del producto, `tipoDeOpcion` daría null y la
    // edición le borraría el tipo al extra: no se escribe y se dice.
    if (!opciones[e.erp_product_id]) { fallo('No se pudo guardar', 'Faltan las presentaciones de este producto. Vuelve a abrir el pedido.'); return; }
    const { error } = await actualizarExtraDePedido({ itemId: e.id, cantidad: e.fQty, factor: e.fPres, tipo: tipoDeOpcion(opciones[e.erp_product_id], e.fPres), nota: e.nota || null });
    if (error) fallo('No se pudo guardar', mensajeAmigable(error));
  };
  // Un respiro de 400 ms por extra, como el portal: tocar «+» cinco veces es
  // una escritura, no cinco que pueden llegar desordenadas. Al salir de la
  // pantalla lo pendiente se ESCRIBE, no se descarta (`asentarExtras` del
  // portal): antes el último toque antes de volver se perdía.
  const respiros = useRef({});
  const pendientes = useRef({});
  const escribirRef = useRef(escribir);
  escribirRef.current = escribir;
  useEffect(() => () => {
    const porEscribir = Object.values(pendientes.current);
    Object.values(respiros.current).forEach(clearTimeout);
    respiros.current = {}; pendientes.current = {};
    porEscribir.forEach((e) => { escribirRef.current(e); });
  }, []);
  const escribirYa = (e) => {
    clearTimeout(respiros.current[e.id]);
    delete respiros.current[e.id]; delete pendientes.current[e.id];
    return escribir(e);
  };
  const editar = (i, cambios, guardarYa = true) => {
    const e = { ...extras[i], ...cambios };
    setExtras((xs) => xs.map((x, j) => (j === i ? e : x)));
    pendientes.current[e.id] = e;
    clearTimeout(respiros.current[e.id]);
    delete respiros.current[e.id];
    // La nota se escribe al terminar de editarla; hasta entonces queda
    // pendiente para que salir de la pantalla no la pierda.
    if (!guardarYa) return;
    respiros.current[e.id] = setTimeout(() => {
      const porEscribir = pendientes.current[e.id];
      delete respiros.current[e.id]; delete pendientes.current[e.id];
      if (porEscribir) escribir(porEscribir);
    }, 400);
  };
  const quitar = (i) => Alert.alert('Quitar el extra', extras[i].nombre, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Quitar', style: 'destructive', onPress: async () => {
      const e = extras[i];
      clearTimeout(respiros.current[e.id]);
      delete respiros.current[e.id]; delete pendientes.current[e.id];
      const { error } = await quitarExtraDePedido(e.id);
      if (error) { fallo('No se pudo quitar', mensajeAmigable(error)); return; }
      setExtras((xs) => xs.filter((_, j) => j !== i));
    } },
  ]);

  if (renglones == null) return <><Stack.Screen options={{ ...BARRA_NATIVA, title: 'Llegó de más' }} /><Cargando /></>;

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Llegó de más', headerLargeTitle: false }} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
        <Text style={{ color: colorSistema.texto2, fontSize: 14, marginHorizontal: 4 }}>{`Pedido #${numero ?? ''} · ${ERP_NAMES[suc] ?? ''}`}</Text>
        <Aviso texto="Lo que llegó y no venía en el pedido. Queda como diferencia y se resuelve con Bodega." />
        <Seccion titulo="Agregar un producto">
          <Campo multiline={false} value={texto} onChangeText={setTexto} placeholder="Busca el producto" />
          {buscando ? <Indicador /> : resultados.map((p) => (
            <Pressable key={p.id} disabled={ocupado} onPress={() => agregar(p)} style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
              <Text style={{ color: colorSistema.texto, fontSize: 15 }}>{p.nombre}</Text>
            </Pressable>
          ))}
        </Seccion>
        {extras.length ? (
          <Seccion titulo={`Anotados · ${extras.length}`}>
            {extras.map((e, i) => (
              <View key={e.id} style={{ gap: 8, paddingVertical: 8, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{e.nombre}</Text>
                  {/* Se puede QUITAR mientras Bodega no contestó la propuesta
                      (`retirable`, núcleo; la base aplica la misma regla):
                      un extra anotado con el producto equivocado no queda trabado. */}
                  {!e.bloqueado || e.retirable !== false ? (
                    <Pressable onPress={() => quitar(i)} hitSlop={8} style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ color: MARCA.rojo, fontSize: 15, fontWeight: '600' }}>Quitar</Text>
                    </Pressable>
                  ) : null}
                </View>
                {e.bloqueado ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{e.retirable === false ? `${e.fQty} · Bodega ya contestó. No se puede quitar.` : `${e.fQty} · Ya tiene una propuesta en curso. Todavía se puede quitar.`}</Text> : (
                  <>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {(opciones[e.erp_product_id] ?? []).map((o) => (
                        <Ficha key={o.factor} texto={o.label} activa={e.fPres === o.factor} color={MARCA.azulClaro} onPress={() => editar(i, { fPres: o.factor })} />
                      ))}
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 13 }}>Cantidad que llegó</Text>
                      <Paso texto="−" deshabilitado={e.fQty <= 1} onPress={() => editar(i, { fQty: Math.max(1, e.fQty - 1) })} />
                      <Text style={{ width: 44, textAlign: 'center', color: colorSistema.texto, fontSize: 20, fontWeight: '800' }}>{e.fQty}</Text>
                      <Paso texto="+" onPress={() => editar(i, { fQty: e.fQty + 1 })} />
                    </View>
                    <Campo multiline={false} value={e.nota} placeholder="Nota (opcional)" onChangeText={(t) => editar(i, { nota: t }, false)} onEndEditing={() => escribirYa(pendientes.current[e.id] ?? extras[i])} />
                  </>
                )}
              </View>
            ))}
          </Seccion>
        ) : null}
      </ScrollView>
    </>
  );
}

export default exigeParametro(ExtrasDelPedido, 'pedidoId', { titulo: 'Pedido', texto: 'No se encontró el pedido.' });
