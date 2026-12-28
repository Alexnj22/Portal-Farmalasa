// El Mín/Máx calculado con el histórico, en la app — el gemelo de
// `MinMaxHistorico.jsx` del portal, con las mismas tres listas y las mismas
// cuentas (`utils/historico`). Sólo se mira: no cambia el de ninguna sucursal.
import { useMemo, useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { leerMinMaxHistorico, leerProductosDelHistorico } from '@nucleo/data/historico';
import { useLectura } from '@nucleo/hooks/useLectura';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import { useAuth } from '@nucleo/context/AuthContext';
import {
  LISTAS_DE_MINMAX, buscarEnMinMax, costoDelMaximo, csvDeMinMaxHistorico, dondeSeVende, esRecomendado, listasDeMinMax, notaDeMinMax, sucursalDeReferencia,
} from '@nucleo/utils/historico';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import Refrescar from '../Refrescar';
import { FiltrosActivos, MenuDeFiltros } from '../Filtros';
import FijoArriba from '../FijoArriba';
import Segmentos from '../Segmentos';
import { BARRA_FIJA } from '../PilaDePestana';
import { colorSistema } from '../Formulario';
import { Aviso, Cargando, Vacio } from '../formulario/Piezas';
import { Pildora } from '../avisos/Piezas';
import { Desplegado, Fallo, Linea, Renglon, Tarjeta, tocar } from '../historico/Piezas';
import { fallo } from '../Progreso';
import { compartirCsv } from '../fiscal/csv';
import { MARCA } from '../inicio/marca';

// En el segmentado no cabe «Agregar de los nuestros»; el nombre entero va en la línea de abajo.
const CORTO = { agregar: 'Por agregar' };
const LISTAS = LISTAS_DE_MINMAX.map((l) => ({ id: l.value, label: CORTO[l.value] || l.label }));
const cifra = (n) => (n == null ? '—' : formatQty(n));

export default function Historico({ historico, grupoSucursal }) {
  const puedeDescargar = useAuth().hasPermission('minmax_descargar');
  const [cual, setCual] = useState('si');
  const [texto, setTexto] = useState('');
  const busqueda = useTextoRebotado(texto).trim();
  const [abierto, setAbierto] = useState(null);
  const { data, error, cargando, reintentar } = useLectura(async () => {
    const [minmax, productos] = await Promise.all([leerMinMaxHistorico(), leerProductosDelHistorico()]);
    return { data: listasDeMinMax(minmax.data, productos.data), error: minmax.error || productos.error };
  }, [historico.id]);
  const lista = useMemo(() => buscarEnMinMax(data?.[cual] || [], busqueda), [data, cual, busqueda]);
  const suma = (de) => lista.reduce((a, f) => a + (Number(de(f)) || 0), 0);
  // No entran en el costo: se dice, para que el total no parezca completo.
  const sinCosto = lista.filter((f) => Number(f.max) > 0 && !Number(f.costo)).length;

  const descargar = async () => {
    if (!lista.length) return;
    try {
      const { headers, rows } = csvDeMinMaxHistorico(lista, cual);
      await compartirCsv({ headers, rows, nombre: `minmax_historico_${cual}`, modulo: 'minmax' });
    } catch (e) { fallo('No se pudo descargar', mensajeAmigable(e)); }
  };

  const encabezado = (
    <View style={{ gap: 10, paddingTop: 12, paddingBottom: 10 }}>
      <FiltrosActivos grupos={grupoSucursal} />
      <View style={{ marginHorizontal: 16 }}><Aviso tono="nota" texto="Histórico de sólo consulta. No cambia el Mín/Máx de ninguna sucursal." /></View>
      {cargando && !data ? <Cargando /> : null}
      {error && !cargando ? <Fallo texto="No se pudieron cargar los productos." /> : null}
      {data ? (
        <Linea>
          {[
            `${formatQty(lista.length)} producto${lista.length === 1 ? '' : 's'}${cual === 'agregar' ? ' de los nuestros' : ''}`,
            cual === 'agregar' ? `${formatQty(lista.filter(esRecomendado).length)} recomendados` : `venden ${formatMoney(suma((f) => f.venta_mes))} al mes`,
            `llenar el máximo cuesta ${formatMoney(suma(costoDelMaximo))} sin IVA`,
            sinCosto ? `${formatQty(sinCosto)} sin costo conocido` : null,
          ].filter(Boolean).join(' · ')}
        </Linea>
      ) : null}
    </View>
  );

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Mín/Máx',
        headerSearchBarOptions: { placeholder: 'Producto o laboratorio', hideWhenScrolling: false, onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto('') },
      }} />
      <MenuDeFiltros grupos={grupoSucursal} extra={puedeDescargar && lista.length ? { icono: 'square.and.arrow.up', etiqueta: 'Descargar la lista', onPress: descargar } : null} />
      <FijoArriba><Segmentos activa={cual} onCambiar={setCual} opciones={LISTAS} /></FijoArriba>
      <FlatList key={cual} data={lista} keyExtractor={(f) => String(f.id)} ListHeaderComponent={encabezado} extraData={abierto}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag" initialNumToRender={12} windowSize={9}
        contentContainerStyle={{ paddingBottom: 48 }} ItemSeparatorComponent={Separador}
        refreshControl={<Refrescar refreshing={cargando && !!data} onRefresh={reintentar} />}
        ListEmptyComponent={cargando || error ? null : <Vacio>{busqueda ? 'Ningún producto con esa búsqueda' : 'Sin productos'}</Vacio>}
        renderItem={({ item: f }) => <Producto f={f} cual={cual} abierto={abierto === f.id} onTocar={tocar(() => setAbierto((x) => (x === f.id ? null : f.id)))} />} />
    </>
  );
}

const Separador = () => <View style={{ height: 10 }} />;

function Producto({ f, cual, abierto, onTocar }) {
  const nota = notaDeMinMax(f);
  const recomendado = f.origen === 'referencia' && esRecomendado(f);
  const porConfirmar = f.estado === 'por_confirmar' && !f.product_id;
  const costo = Number(f.costo) ? formatMoney(f.costo) : 'Sin costo conocido';
  const datos = [
    cual !== 'agregar' && ['Venta al mes', formatMoney(f.venta_mes)],
    cual === 'si' && f.max_referencia != null && [`Mín/Máx como en ${sucursalDeReferencia(f)}`, `${formatQty(f.min_referencia)} / ${formatQty(f.max_referencia)}`],
    ['Costo', costo],
    f.max != null && Number(f.costo) > 0 && ['Costo del máximo', formatMoney(costoDelMaximo(f))],
    cual === 'no' && f.proveedor && ['Último proveedor', f.proveedor],
    cual === 'no' && f.ultima_compra && ['Última compra', fechaNumerica(f.ultima_compra)],
  ].filter(Boolean);
  return (
    <Tarjeta onPress={onTocar}>
      <Renglon fuerte titulo={f.nombre} monto={`${cifra(f.min)} / ${cifra(f.max)}`} bajo="Mín / Máx"
        detalle={[f.laboratorio, f.codigo, f.por && `En el histórico: ${f.por}`].filter(Boolean).join(' · ')} />
      <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
        {cual === 'agregar' ? `Como en ${sucursalDeReferencia(f)} · se vende bien en ${dondeSeVende(f)}` : `${formatQty(f.unidades_mes, { decimalesMax: 1 })} unidades al mes`}
      </Text>
      {nota ? <Text style={{ color: MARCA.ambar, fontSize: 13, fontWeight: '600' }}>{nota}</Text> : null}
      {recomendado || porConfirmar ? (
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {recomendado ? <Pildora texto="Recomendado" color={MARCA.verde} /> : null}
          {porConfirmar ? <Pildora texto="Por confirmar" color={MARCA.ambar} /> : null}
        </View>
      ) : null}
      {abierto ? (
        <Desplegado>
          {datos.map(([rotulo, valor]) => (
            <View key={rotulo} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
              <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 14 }}>{rotulo}</Text>
              <Text style={{ flexShrink: 1, textAlign: 'right', color: colorSistema.texto, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{valor}</Text>
            </View>
          ))}
        </Desplegado>
      ) : null}
    </Tarjeta>
  );
}
