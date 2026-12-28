// Quiénes vendieron en el histórico de sólo consulta — el gemelo de
// `VendedoresHistoricos.jsx` del portal. No son fichas de empleados: sólo el
// nombre con que vendieron, y desde y hasta cuándo.
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Stack } from 'expo-router';
import { leerVendedoresHistoricos } from '@nucleo/data/historico';
import { vendedoresDelHistorico } from '@nucleo/utils/historico';
import { fechaNumerica, hoySV } from '@nucleo/utils/fecha';
import { useLectura } from '@nucleo/hooks/useLectura';
import Refrescar from '../Refrescar';
import { FiltrosActivos, MenuDeFiltros } from '../Filtros';
import { BARRA_FIJA } from '../PilaDePestana';
import { Aviso, Cargando, Vacio } from '../formulario/Piezas';
import { Fallo, Renglon, Tarjeta } from '../historico/Piezas';

const DESDE_EL_PRINCIPIO = '2000-01-01';

export default function VendedoresHistoricos({ historico, grupos }) {
  const [texto, setTexto] = useState('');
  const { data, error, cargando, reintentar } = useLectura(() => leerVendedoresHistoricos(historico.id, DESDE_EL_PRINCIPIO, hoySV()), [historico.id]);
  const lista = vendedoresDelHistorico(data, texto.trim());
  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Personal',
        headerSearchBarOptions: { placeholder: 'Nombre del vendedor', hideWhenScrolling: false, onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto('') },
      }} />
      <MenuDeFiltros grupos={grupos} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 10, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={cargando && !!data} onRefresh={reintentar} />}>
        <FiltrosActivos grupos={grupos} />
        <View style={{ marginHorizontal: 16 }}><Aviso tono="nota" texto="Histórico de sólo consulta: los nombres con que vendieron. No son fichas de empleados." /></View>
        {cargando && !data ? <Cargando /> : null}
        {error && !cargando ? <Fallo texto="No se pudo cargar la lista de vendedores." /> : null}
        {lista.map((v) => <Tarjeta key={v.id}><Renglon fuerte titulo={v.nombre} detalle={`Vendió del ${fechaNumerica(v.primera)} al ${fechaNumerica(v.ultima)}`} /></Tarjeta>)}
        {!error && data && !lista.length ? <Vacio>{texto.trim() ? 'Nadie con ese nombre' : 'Sin vendedores'}</Vacio> : null}
      </ScrollView>
    </>
  );
}
