// El histórico de sólo consulta de Ventas en la app — el gemelo de
// `VentasHistoricas.jsx` del portal: las facturas, los vendedores y los
// productos del período, con su propia lectura. Aquí no hay nada que escriba.
// Tocar una factura muestra sus productos; tocar a un vendedor, sus días.
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { leerProductosHistoricos, leerResumenHistorico, leerVendedoresHistoricos, leerVentaHistorica, leerVentasHistoricas } from '@nucleo/data/historico';
import { useLectura } from '@nucleo/hooks/useLectura';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import { diasDelRango, montoPrivado, periodoAnterior, variacionPorDia } from '@nucleo/utils/ventasPeriodo';
import { filtrar } from '@nucleo/utils/busqueda';
import { fechaTexto } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { hora12 } from '@nucleo/utils/hora';
import { Presionable as Pressable } from '../Tocable';
import Refrescar from '../Refrescar';
import { FiltrosActivos, MenuDeFiltros } from '../Filtros';
import FijoArriba from '../FijoArriba';
import Segmentos from '../Segmentos';
import { BARRA_FIJA } from '../PilaDePestana';
import { colorSistema } from '../Formulario';
import RangoDeFechas from '../formulario/RangoDeFechas';
import { Aviso, BotonGrande, Cargando, Vacio } from '../formulario/Piezas';
import { Pildora } from '../avisos/Piezas';
import Kpi, { FilaDeKpis } from '../inicio/Kpi';
import Vidrio from '../Vidrio';
import { MARCA } from '../inicio/marca';
import { TrasLaTransicion } from '../trasLaTransicion';

const POR_PAGINA = 30;
const conSigno = (pct) => (pct == null ? null : `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}% por día`);
const dia = (f) => fechaTexto(f, { day: 'numeric', month: 'short', year: '2-digit' });
const PISTA = { facturas: 'Número, vendedor o producto', vendedores: 'Nombre del vendedor', productos: 'Producto o laboratorio' };

const ORDENES = {
  facturas: [{ id: 'fecha|desc', label: 'Más recientes' }, { id: 'fecha|asc', label: 'Más antiguas' }, { id: 'total|desc', label: 'Total mayor' },
    { id: 'total|asc', label: 'Total menor' }, { id: 'vendedor|asc', label: 'Vendedor' }, { id: 'numero|desc', label: 'Número' }],
  productos: [{ id: 'total|desc', label: 'Más venta' }, { id: 'unidades|desc', label: 'Más unidades' }, { id: 'ventas|desc', label: 'Más facturas' }, { id: 'nombre|asc', label: 'Nombre (A–Z)' }],
};

export default function Historico({ historico, vista, vistas, setVista, gruposComunes, fini, ffin, periodo, rango, setRango, rangoTexto, verCifras, privado, setPrivado }) {
  const [texto, setTexto] = useState('');
  const busqueda = useTextoRebotado(texto, 350).trim();
  const [ordenes, setOrdenes] = useState({ facturas: 'fecha|desc', productos: 'total|desc' });
  const [vuelta, setVuelta] = useState(0);
  const { prevFini, prevFfin } = periodoAnterior(fini, ffin);
  const ahora = useLectura(() => leerResumenHistorico(historico.id, fini, ffin), [historico.id, fini, ffin, vuelta]);
  const antes = useLectura(() => leerResumenHistorico(historico.id, prevFini, prevFfin), [historico.id, prevFini, prevFfin, vuelta]);
  const a = ahora.data, b = antes.data;
  const dias = diasDelRango(fini, ffin), diasAntes = diasDelRango(prevFini, prevFfin);
  const contra = (x, y) => (y > 0 ? conSigno(variacionPorDia(x, dias, y, diasAntes)) : null);

  const grupos = [
    ...gruposComunes,
    ...(ORDENES[vista] ? [{ id: 'ordenar', titulo: 'Ordenar', activa: ordenes[vista], porDefecto: ORDENES[vista][0].id,
      onCambiar: (v) => setOrdenes((o) => ({ ...o, [vista]: v })), opciones: ORDENES[vista] }] : []),
  ];
  const Contenido = { facturas: Facturas, vendedores: Vendedores, productos: Productos }[vista];

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Ventas',
        headerSearchBarOptions: { placeholder: PISTA[vista], hideWhenScrolling: false, onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto('') },
      }} />
      <MenuDeFiltros grupos={grupos} extra={{ icono: privado ? 'eye' : 'eye.slash', etiqueta: privado ? 'Mostrar montos' : 'Ocultar montos', onPress: () => setPrivado((v) => !v) }} />
      {vistas.length > 1 ? <FijoArriba><Segmentos activa={vista} onCambiar={setVista} opciones={vistas} /></FijoArriba> : null}
      <TrasLaTransicion>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 12, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={vuelta > 0 && ahora.cargando} onRefresh={() => setVuelta((n) => n + 1)} />}>
        <FiltrosActivos grupos={grupos} />
        {periodo === 'rango' ? <RangoDeFechas desde={rango.desde} hasta={rango.hasta} onCambiar={setRango} /> : null}
        <Text style={{ color: colorSistema.texto2, fontSize: 14, marginHorizontal: 20, textTransform: fini === ffin ? 'capitalize' : 'none' }}>{rangoTexto}</Text>
        <View style={{ marginHorizontal: 16 }}><Aviso tono="nota" texto="Histórico de sólo consulta. No se suma en «Todas»." /></View>
        {verCifras && !privado ? (
          <>
            <FilaDeKpis fallo={!!ahora.error}>
              <Kpi icono="TrendingUp" rotulo="Total" valor={formatMoney(a?.total || 0, { decimales: 0 })} color={MARCA.verde} apoyo={a && b ? contra(a.total, b.total) : null} />
              <Kpi icono="Receipt" rotulo="Facturas" valor={formatQty(a?.ventas || 0)} color={MARCA.azul} apoyo={a && b ? contra(a.ventas, b.ventas) : null} />
            </FilaDeKpis>
            <FilaDeKpis fallo={!!ahora.error}>
              <Kpi icono="ShoppingCart" rotulo="Ticket promedio" valor={formatMoney(a?.ventas ? a.total / a.ventas : 0)} color={MARCA.violeta}
                apoyo={b?.ventas ? `antes ${formatMoney(b.total / b.ventas)}` : null} />
              <Kpi icono="Users" rotulo="Vendedores" valor={formatQty(a?.vendedores || 0)} color={MARCA.azul} />
            </FilaDeKpis>
          </>
        ) : null}
        <Contenido key={`${fini}|${ffin}|${ordenes[vista]}|${busqueda}|${vuelta}`} historico={historico} fini={fini} ffin={ffin} busqueda={busqueda} orden={ordenes[vista]} privado={privado} />
      </ScrollView>
      </TrasLaTransicion>
    </>
  );
}

function Tarjeta({ onPress, children }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed && onPress ? 0.98 : 1 }] })}>
      <Vidrio radio={20} interactivo={!!onPress}><View style={{ padding: 14, gap: 6 }}>{children}</View></Vidrio>
    </Pressable>
  );
}

function Renglon({ titulo, detalle, monto, fuerte = false }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: colorSistema.texto, fontSize: fuerte ? 16 : 14, fontWeight: fuerte ? '700' : '500' }} numberOfLines={2}>{titulo}</Text>
        {detalle ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }} numberOfLines={2}>{detalle}</Text> : null}
      </View>
      <Text style={{ color: fuerte ? MARCA.verde : colorSistema.texto, fontSize: fuerte ? 18 : 14, fontWeight: fuerte ? '800' : '600', fontVariant: ['tabular-nums'] }}>{monto}</Text>
    </View>
  );
}

const Desplegado = ({ children }) => <View style={{ gap: 10, marginTop: 6, paddingTop: 10, borderTopWidth: 1, borderTopColor: colorSistema.separador }}>{children}</View>;
const Fallo = ({ texto }) => <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={texto} /></View>;
const tocar = (hacer) => () => { Haptics.selectionAsync().catch(() => {}); hacer(); };

function Facturas({ historico, fini, ffin, busqueda, orden, privado }) {
  const [col, sentido] = orden.split('|');
  const [pagina, setPagina] = useState(1);
  const [filas, setFilas] = useState([]);
  const [abierta, setAbierta] = useState(null);
  const { data, error, cargando } = useLectura(() => leerVentasHistoricas({ branchId: historico.id, fini, ffin, texto: busqueda, orden: col, asc: sentido === 'asc',
    limite: POR_PAGINA, salto: (pagina - 1) * POR_PAGINA }), [historico.id, pagina]);
  useEffect(() => {
    if (!data?.filas) return;
    // Por número: una página que llega dos veces no se repite en la lista.
    setFilas((antes) => { const ya = new Set(antes.map((v) => v.id)); return [...antes, ...data.filas.filter((v) => !ya.has(v.id))]; });   // eslint-disable-line react-hooks/set-state-in-effect -- suma la página que llegó
  }, [data]);
  const cuantas = data?.cuantas || 0;

  return (
    <>
      {error ? <Fallo texto="No se pudieron cargar las ventas." /> : null}
      {filas.map((v) => (
        <Tarjeta key={v.id} onPress={tocar(() => setAbierta((x) => (x === v.id ? null : v.id)))}>
          <Renglon fuerte titulo={`#${v.numero}`} monto={montoPrivado(formatMoney(v.total), privado)}
            detalle={[dia(v.fecha), v.hora ? hora12(v.hora) : null, v.vendedor].filter(Boolean).join(' · ')} />
          {abierta === v.id ? <DetalleDeVenta id={v.id} privado={privado} /> : null}
        </Tarjeta>
      ))}
      {cargando ? <Cargando /> : null}
      {!cargando && filas.length < cuantas ? <View style={{ marginHorizontal: 16 }}><BotonGrande texto="Ver más" borde onPress={() => setPagina((p) => p + 1)} /></View> : null}
      {!cargando && !error && !cuantas ? <Vacio>{busqueda ? 'Nada con esa búsqueda' : 'Sin ventas en este período'}</Vacio> : null}
    </>
  );
}

function DetalleDeVenta({ id, privado }) {
  const { data, error, cargando } = useLectura(() => leerVentaHistorica(id), [id]);
  if (cargando) return <Cargando />;
  if (error) return <Aviso tono="freno" texto="No se pudieron cargar los productos." />;
  return (
    <Desplegado>
      {(data || []).map((l) => (
        <View key={l.orden} style={{ gap: 4 }}>
          <Renglon titulo={l.descripcion} monto={montoPrivado(formatMoney(l.total), privado)}
            detalle={`${formatQty(l.cantidad, { decimalesMax: 2 })} × ${montoPrivado(formatMoney(l.precio), privado)}`} />
          {l.servicio ? <View style={{ flexDirection: 'row' }}><Pildora texto="Servicio" color={colorSistema.texto2} /></View> : null}
        </View>
      ))}
    </Desplegado>
  );
}

function Vendedores({ historico, fini, ffin, busqueda, privado }) {
  const { data, error, cargando } = useLectura(() => leerVendedoresHistoricos(historico.id, fini, ffin), [historico.id]);
  const [abierto, setAbierto] = useState(null);
  const todos = useMemo(() => (data || []).map((v, i) => ({ ...v, puesto: i + 1 })), [data]);
  const lista = useMemo(() => (busqueda ? filtrar(busqueda, todos, (v) => [v.nombre]).resultados : todos), [todos, busqueda]);
  if (cargando) return <Cargando />;
  if (error) return <Fallo texto="No se pudo cargar la lista de vendedores." />;
  return (
    <>
      {lista.map((v) => (
        <Tarjeta key={v.id} onPress={privado ? undefined : tocar(() => setAbierto((x) => (x === v.id ? null : v.id)))}>
          <Renglon fuerte titulo={`${v.puesto}. ${v.nombre}`} monto={montoPrivado(formatMoney(v.total, { decimales: 0 }), privado)}
            detalle={`${formatQty(v.ventas)} fact. · ticket ${montoPrivado(formatMoney(v.ventas ? v.total / v.ventas : 0), privado)}`} />
          {abierto === v.id && !privado ? (
            <Desplegado>{v.dias.map((d) => <Renglon key={d.fecha} titulo={dia(d.fecha)} detalle={`${formatQty(d.ventas)} fact.`} monto={formatMoney(d.total)} />)}</Desplegado>
          ) : null}
        </Tarjeta>
      ))}
      {!lista.length ? <Vacio>{busqueda ? 'Nadie con ese nombre' : 'Sin ventas en este período'}</Vacio> : null}
    </>
  );
}

function Productos({ historico, fini, ffin, busqueda, orden, privado }) {
  const [col, sentido] = orden.split('|');
  const { data, error, cargando } = useLectura(() => leerProductosHistoricos(historico.id, fini, ffin), [historico.id]);
  const [cuantos, setCuantos] = useState(40);
  const lista = useMemo(() => {
    const base = busqueda ? filtrar(busqueda, data || [], (p) => [p.nombre, p.codigo, p.laboratorio], { orden: 'original' }).resultados : data || [];
    const signo = sentido === 'asc' ? 1 : -1;
    return [...base].sort((x, y) => signo * (col === 'nombre' ? x.nombre.localeCompare(y.nombre, 'es') : x[col] - y[col]));
  }, [data, busqueda, col, sentido]);
  if (cargando) return <Cargando />;
  if (error) return <Fallo texto="No se pudieron cargar los productos." />;
  return (
    <>
      <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 20 }}>{`${formatQty(lista.length)} producto${lista.length === 1 ? '' : 's'}`}</Text>
      {lista.slice(0, cuantos).map((p) => (
        <Tarjeta key={p.id}>
          <Renglon fuerte titulo={p.nombre} monto={montoPrivado(formatMoney(p.total), privado)}
            detalle={[`${formatQty(p.unidades, { decimalesMax: 2 })} unidades`, `${formatQty(p.ventas)} fact.`, p.servicio ? 'Servicio' : p.laboratorio].filter(Boolean).join(' · ')} />
        </Tarjeta>
      ))}
      {lista.length > cuantos ? <View style={{ marginHorizontal: 16 }}><BotonGrande texto="Ver más" borde onPress={() => setCuantos((n) => n + 40)} /></View> : null}
      {!lista.length ? <Vacio>{busqueda ? 'Ningún producto con esa búsqueda' : 'Sin ventas en este período'}</Vacio> : null}
    </>
  );
}
