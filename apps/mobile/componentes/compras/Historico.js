// El histórico de sólo consulta de Compras en la app — el gemelo de
// `ComprasHistoricas.jsx` del portal: las facturas con sus productos y el
// historial de cada producto, con su propia lectura. Aquí nada escribe.
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { leerCompraHistorica, leerComprasHistoricas, leerProductosComprados } from '@nucleo/data/historico';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import { fechaNumerica, fechaTexto } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import Refrescar from '../Refrescar';
import { FiltrosActivos, MenuDeFiltros } from '../Filtros';
import FijoArriba from '../FijoArriba';
import Segmentos from '../Segmentos';
import { BARRA_FIJA } from '../PilaDePestana';
import { colorSistema } from '../Formulario';
import { Aviso } from '../formulario/Piezas';
import { DetalleAbierto, ListaPorPaginas, Renglon, Tarjeta, tocar } from '../historico/Piezas';
import { MARCA } from '../inicio/marca';
import Periodo from './Periodo';

const cantidad = (n) => formatQty(n || 0, { decimalesMax: 2 });
const cuantos = (n, que) => `${formatQty(n)} ${que}${Number(n) === 1 ? '' : 's'}`;

export default function Historico({ historico, tab, pestanas, setTab, grupoSucursal, periodo, verMontos }) {
  const [texto, setTexto] = useState('');
  const busqueda = useTextoRebotado(texto, 350).trim();
  const [proveedor, setProveedor] = useState('');
  const [proveedores, setProveedores] = useState([]);
  const [vuelta, setVuelta] = useState(0);
  const facturas = tab === 'facturas';
  const grupos = [
    ...grupoSucursal,
    ...(facturas ? [{ id: 'prov', titulo: 'Proveedor', activa: proveedor, porDefecto: '', onCambiar: setProveedor,
      opciones: [{ id: '', label: 'Todos' }, ...proveedores.map((p) => ({ id: p, label: p }))] }] : []),
  ];
  const { desde, hasta } = periodo;
  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Compras',
        headerSearchBarOptions: { placeholder: facturas ? 'Proveedor, número o producto' : 'Producto o código', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto('') },
      }} />
      <MenuDeFiltros grupos={grupos} />
      {pestanas.length > 1 ? <FijoArriba><Segmentos activa={tab} onCambiar={setTab} opciones={pestanas} /></FijoArriba> : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 10, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={false} onRefresh={() => setVuelta((n) => n + 1)} />}>
        {facturas ? <Periodo {...periodo} /> : null}
        <FiltrosActivos grupos={grupos} />
        <View style={{ marginHorizontal: 16 }}><Aviso tono="nota" texto="Histórico de sólo consulta. No se suma con lo de Bodega." /></View>
        {facturas
          ? <Facturas key={[desde, hasta, busqueda, proveedor, vuelta].join('|')} historico={historico} desde={desde} hasta={hasta} busqueda={busqueda} proveedor={proveedor} setProveedores={setProveedores} verMontos={verMontos} />
          : <Productos key={[busqueda, vuelta].join('|')} historico={historico} busqueda={busqueda} verMontos={verMontos} />}
      </ScrollView>
    </>
  );
}

function Facturas({ historico, desde, hasta, busqueda, proveedor, setProveedores, verMontos }) {
  const [abierta, setAbierta] = useState(null);
  return (
    <ListaPorPaginas clave={(f) => f.compra} falla="No se pudieron cargar las facturas." vacio={busqueda ? 'Ninguna compra con esa búsqueda' : 'Sin facturas en el período'}
      resumen={(d) => [cuantos(d.cuantas, 'factura'), verMontos ? formatMoney(d.suma) : null].filter(Boolean).join(' · ')}
      onDatos={(d) => setProveedores(d.proveedores || [])}
      pedir={(limite, salto) => leerComprasHistoricas({ branchId: historico.id, fini: desde, ffin: hasta, texto: busqueda, proveedor, limite, salto })}>
      {(f) => (
        <Tarjeta key={f.compra} onPress={tocar(() => setAbierta((x) => (x === f.compra ? null : f.compra)))}>
          <Renglon fuerte titulo={f.proveedor || 'Sin proveedor'} monto={verMontos ? formatMoney(f.total) : null}
            detalle={[fechaTexto(f.fecha, { day: 'numeric', month: 'short', year: '2-digit' }), `N.º ${f.compra}`, cuantos(f.productos, 'producto')].join(' · ')} />
          {abierta === f.compra ? (
            <DetalleAbierto leer={() => leerCompraHistorica(historico.id, f.compra)} deps={[f.compra]} falla="No se pudieron cargar los productos.">
              {(lineas) => lineas.map((l) => (
                <Renglon key={l.numero} titulo={l.descripcion} monto={verMontos ? formatMoney(l.total) : null}
                  detalle={verMontos ? `${cantidad(l.cantidad)} × ${formatMoney(l.costo)}` : `${cantidad(l.cantidad)} unidades`} />
              ))}
            </DetalleAbierto>
          ) : null}
        </Tarjeta>
      )}
    </ListaPorPaginas>
  );
}

function CambioDeCosto({ actual, anterior }) {
  const a = Number(actual), b = Number(anterior);
  if (!(a > 0) || !(b > 0)) return null;
  const pct = ((a - b) / b) * 100;
  if (Math.abs(pct) < 0.5) return <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Igual que la anterior</Text>;
  return <Text style={{ color: pct > 0 ? MARCA.rojo : MARCA.verde, fontSize: 13, fontWeight: '600' }}>{`${pct > 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}% · antes ${formatMoney(b)}`}</Text>;
}

const Productos = ({ historico, busqueda, verMontos }) => (
  <ListaPorPaginas clave={(p) => p.id} falla="No se pudieron cargar los productos." vacio={busqueda ? 'Ningún producto con esa búsqueda' : 'Sin productos con historial de compras'}
    resumen={(d) => `${cuantos(d.cuantas, 'producto')} · el más reciente primero`}
    pedir={(limite, salto) => leerProductosComprados({ branchId: historico.id, texto: busqueda, limite, salto })}>
    {(p) => (
      <Tarjeta key={p.id}>
        <Renglon fuerte titulo={p.nombre} monto={verMontos ? formatMoney(p.ultimo_costo || 0) : null} detalle={[p.codigo, p.proveedor].filter(Boolean).join(' · ')} />
        <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
          {[`Última ${fechaNumerica(p.ultima)}`, `desde ${fechaNumerica(p.primera)}`, `comprado ${formatQty(p.veces)} ${Number(p.veces) === 1 ? 'vez' : 'veces'}`, `${cantidad(p.unidades)} unidades`,
            verMontos ? `promedio ${formatMoney(p.costo_promedio || 0)}` : null].filter(Boolean).join(' · ')}
        </Text>
        {verMontos ? <CambioDeCosto actual={p.ultimo_costo} anterior={p.costo_anterior} /> : null}
      </Tarjeta>
    )}
  </ListaPorPaginas>
);
