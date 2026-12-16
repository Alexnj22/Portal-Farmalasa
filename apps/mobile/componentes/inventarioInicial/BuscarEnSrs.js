// Si un producto tiene registro en la SRS, gemelo de `BuscarEnSrs` del portal:
// todo en una tarjeta, con su título propio para no confundirlo con lo nuestro.
// `sola`: el catálogo no tiene nada con ese texto, y sale sin tocar el botón.
// `acciones`: lo que se puede hacer sin elegir uno (crear desde cero, contar ya).
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSrsDeInventario } from '@nucleo/hooks/useSrsDeInventario';
import { avisoDeSrs, cuentaDeSrs, ordenarSrs, trozosDeSrs } from '@nucleo/utils/inventarioInicial';
import { Presionable as Pressable } from '../Tocable';
import Indicador from '../Indicador';
import { colorSistema } from './piel/Formulario';
import { BotonGrande, Seccion } from './piel/Piezas';
import { MARCA } from './piel/marca';
import Ficha from './Ficha';

const A_LA_VISTA = 5;

export default function BuscarEnSrs({ texto, sola = false, onElegir }) {
  const { visto, buscando, puede, buscar } = useSrsDeInventario(texto, { sola });
  const [abierto, setAbierto] = useState({ texto: '', todos: false, lab: '' });
  const mio = abierto.texto === texto ? abierto : { todos: false, lab: '' };
  const cambiar = (c) => setAbierto({ todos: false, lab: '', ...mio, ...c, texto });

  if (!sola && !visto) {
    if (!puede) return null;
    return <BotonGrande texto={buscando ? 'Buscando en la SRS…' : 'Buscar en la SRS'} borde deshabilitado={buscando} onPress={buscar} />;
  }
  const todos = visto?.resultados ?? [];
  const labs = [...new Set(todos.map((r) => r.lab).filter(Boolean))];
  const { exactos, otros } = ordenarSrs(mio.lab ? todos.filter((r) => r.lab === mio.lab) : todos, texto);
  const filas = [...exactos, ...otros];
  const visibles = mio.todos ? filas : filas.slice(0, A_LA_VISTA);
  const aviso = visto ? avisoDeSrs(visto, texto) : null;
  const tenue = { color: colorSistema.texto2, fontSize: 14 };

  return (
    <Seccion titulo={sola ? (todos.length ? 'No está en tu catálogo. Esto hay en la SRS' : 'No está en tu catálogo') : 'En la SRS'}>
      {todos.length ? <Text style={tenue}>{cuentaDeSrs(todos)}</Text> : null}
      {aviso ? <Text style={tenue}>{aviso}</Text> : null}
      {buscando ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 }}><Indicador /><Text style={tenue}>Buscando en la SRS…</Text></View> : null}
      {sola && !buscando && puede && (!visto || visto.error) ? <BotonGrande texto="Buscar en la SRS" borde onPress={buscar} /> : null}
      {labs.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
          {labs.map((l) => <Ficha key={l} texto={l} activa={mio.lab === l} onPress={() => cambiar({ lab: mio.lab === l ? '' : l })} />)}
        </ScrollView>
      ) : null}
      {visibles.map((r, i) => (
        <View key={`${r.noregistro}-${i}`}>
          {i === exactos.length && exactos.length ? <Text style={{ ...tenue, fontWeight: '600', paddingTop: 10 }}>{`Otros con «${visto.usado.split(' ')[0]}»`}</Text> : null}
          <Pressable onPress={() => onElegir(r)} accessibilityRole="button" accessibilityHint="Usar este"
            style={({ pressed }) => ({ minHeight: 48, justifyContent: 'center', paddingVertical: 6,
              borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>
              {trozosDeSrs(r.nombre, texto).map((x, j) => <Text key={j} style={x.si ? { color: MARCA.azulClaro } : null}>{x.t}</Text>)}
            </Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
              {[r.lab, r.forma, r.noregistro && `Reg. ${r.noregistro}`].filter(Boolean).join(' · ')}
              {r.activo ? null : <Text style={{ color: MARCA.rojo, fontWeight: '700' }}> · Registro inactivo</Text>}
            </Text>
          </Pressable>
        </View>
      ))}
      {filas.length > A_LA_VISTA && !mio.todos ? <BotonGrande texto={`Ver más (${filas.length - A_LA_VISTA})`} borde onPress={() => cambiar({ todos: true })} /> : null}
    </Seccion>
  );
}
