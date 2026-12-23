// Inventario, NATIVO — la vista del portal (`TabInventario.jsx`): lo que hay en
// una sala, producto por producto, con el lote, las unidades y lo que vence
// primero. Arriba, las mismas cuatro cifras (productos, vencidos, por vencer en
// seis meses e inversión), y las tarjetas de vencidos y por vencer filtran.
//
// Todo lo cuenta el servidor (`inventory_grouped`, de a 25) y la aritmética de
// unidades y vencimientos sale del núcleo (`inventarioDeSala`), así que el
// teléfono y el portal dicen el mismo número. Arranca en la sala de quien la
// abre; la sala, la categoría y el orden van en el menú de la barra.
//
// Tocar un producto despliega SUS lotes en ESA sala —los regulares y, aparte,
// los del área de vencidos— sin salir de la lista (`fetchInventoryDetail`, lo
// mismo que expande la fila del portal), con un enlace a la ficha completa y
// —con permiso de editar conteos— «Pedir que cuenten» (`consulta-existencia/nueva`).
// En Bodega, la tarjeta «Área vencidos» cuenta los productos que hay en esa
// ubicación y filtra. Debajo de las cifras, cuándo se actualizó la sala.
//
// Como el portal: filtro por laboratorio (`p_lab_id`), y el orden por
// laboratorio, producto, unidades o —con todas las salas— sucursal, en los dos
// sentidos.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import Indicador from '../componentes/Indicador';
import { router, Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { fetchLaboratoriosBasic } from '@nucleo/data/laboratorios';
import {
  fetchAllVencidosInventory, fetchExpiredInventoryCount, fetchInventarioAgrupado,
  fetchInventarioInversion, fetchInventarioProximosAVencer, fetchInventoryDetail, fetchInventorySyncLog, fetchProductCategories,
} from '@nucleo/data/inventarioTab';
import { desdeHace } from '@nucleo/utils/movimientoTexto';
import { buscarIdsDeProducto } from '@nucleo/data/busquedaProductos';
import { loteAMostrar, unidadesVencidasPorProducto, vencimientoDe } from '@nucleo/utils/inventarioDeSala';
import { BRANCH_A_ERP, ERP_BODEGA, ERP_NAMES, ERP_ORDEN } from '@nucleo/constants/erp';
import { salaDelUsuario } from '@nucleo/utils/salaDelUsuario';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { useMasAlFinal } from '../componentes/ListaPaginada';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Cargando, Vacio } from '../componentes/formulario/Piezas';
import { Pildora } from '../componentes/avisos/Piezas';
import Kpi, { FilaDeKpis } from '../componentes/inicio/Kpi';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';

const POR_PAGINA = 25;
// El color de cada franja de vencimiento; «lejos» no se pinta.
const FRANJA = { vencido: MARCA.rojo, pronto: MARCA.ambar, trimestre: MARCA.ambar, semestre: MARCA.violeta };
const fechaCorta = (f) => fechaTexto(String(f).slice(0, 10), { day: 'numeric', month: 'short', year: '2-digit' });

function Lotes({ titulo, filas, color }) {
  if (!filas?.length) return null;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: color ?? colorSistema.texto2, fontSize: 12, fontWeight: '800', letterSpacing: 0.4 }}>{titulo}</Text>
      {filas.map((l, i) => {
        const v = vencimientoDe(l.fecha_vencimiento);
        return (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '600' }}>{[l.presentacion, l.detalle].filter(Boolean).join(' · ') || '—'}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`Lote ${l.lote || '—'}`}</Text>
            </View>
            <Text style={{ color: v?.vencido ? MARCA.rojo : v && FRANJA[v.franja] ? FRANJA[v.franja] : colorSistema.texto2, fontSize: 13 }}>
              {l.fecha_vencimiento ? fechaCorta(l.fecha_vencimiento) : 'sin fecha'}
            </Text>
            <Text style={{ minWidth: 40, textAlign: 'right', color: colorSistema.texto, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{Number(l.cantidad).toLocaleString('es-SV')}</Text>
          </View>
        );
      })}
    </View>
  );
}

function Tarjeta({ g, conSala, vencidas, puedePedirConteo }) {
  const [abierta, setAbierta] = useState(false);
  const [lotes, setLotes] = useState(null);
  const unidades = Number(g.total_unidades) || 0;
  const venc = vencimientoDe(g.earliest_venc);
  const lote = loteAMostrar(g);
  const pres = g.presentaciones || [];
  const alternar = async () => {
    Haptics.selectionAsync().catch(() => {});
    setAbierta((a) => !a);
    if (lotes) return;
    try {
      const [{ data }, { data: venc2 }] = await Promise.all([
        fetchInventoryDetail(g.erp_sucursal_id, g.erp_product_id, false),
        fetchInventoryDetail(g.erp_sucursal_id, g.erp_product_id, true),
      ]);
      setLotes({ regulares: data || [], vencidos: venc2 || [] });
    } catch {
      setLotes({ regulares: [], vencidos: [], error: true });
    }
  };
  const ficha = () => {
    Haptics.selectionAsync().catch(() => {});
    router.push({ pathname: '/producto/[id]', params: { id: String(g.erp_product_id), nombre: g.descripcion } });
  };
  return (
    <Pressable onPress={alternar} style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <Vidrio radio={20} interactivo>
        <View style={{ padding: 14, gap: 8 }}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{g.descripcion || '—'}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                {[conSala ? ERP_NAMES[g.erp_sucursal_id] : null, g.laboratorio, lote !== '—' ? `Lote ${lote}` : null].filter(Boolean).join(' · ')}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ color: unidades ? (venc?.vencido ? MARCA.rojo : colorSistema.texto) : colorSistema.texto2, fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
                {unidades.toLocaleString('es-SV')}
              </Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{unidades === 1 ? 'unidad' : 'unidades'}</Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            {venc && FRANJA[venc.franja] ? (
              <Pildora color={FRANJA[venc.franja]}
                texto={venc.vencido ? `Venció ${fechaCorta(g.earliest_venc)}` : venc.franja === 'pronto' ? (venc.dias === 0 ? 'Vence hoy' : `Vence en ${venc.dias} d`) : `Vence ${fechaCorta(g.earliest_venc)}`} />
            ) : null}
            {vencidas ? <Pildora color={MARCA.rojo} texto={`${vencidas.toLocaleString('es-SV')} en vencidos`} /> : null}
            {g.es_antibiotico ? <Pildora color={MARCA.violeta} texto="Bajo Receta" /> : null}
            {pres.map((p) => <Pildora key={p} color={colorSistema.texto2} texto={p} />)}
          </View>
          {abierta ? (
            <View style={{ gap: 10, paddingTop: 8, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
              {lotes == null ? <Indicador /> : lotes.error ? <Aviso tono="freno" texto="No se pudieron cargar los lotes." /> : (
                <>
                  <Lotes titulo={`LOTES EN ${String(ERP_NAMES[g.erp_sucursal_id] ?? 'LA SUCURSAL').toUpperCase()}`} filas={lotes.regulares} />
                  <Lotes titulo="EN EL ÁREA DE VENCIDOS" filas={lotes.vencidos} color={MARCA.rojo} />
                  {!lotes.regulares.length && !lotes.vencidos.length ? <Vacio enSeccion>Sin lotes con existencia.</Vacio> : null}
                </>
              )}
              <Pressable onPress={ficha} hitSlop={8} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ color: colorSistema.acento, fontSize: 15, fontWeight: '600' }}>Ver los datos del producto ›</Text>
              </Pressable>
              {/* Como el panel del portal: pedirle a esta sucursal (o a otras) que lo cuenten. */}
              {puedePedirConteo ? (
                <Pressable hitSlop={8} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}
                  onPress={() => { Haptics.selectionAsync().catch(() => {}); router.push({ pathname: '/consulta-existencia/nueva', params: { producto: String(g.erp_product_id), nombre: g.descripcion, sala: String(g.erp_sucursal_id) } }); }}>
                  <Text style={{ color: colorSistema.acento, fontSize: 15, fontWeight: '600' }}>Pedir que cuenten ›</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </Vidrio>
    </Pressable>
  );
}

export default function Inventario() {
  const { user, hasPermission } = useAuth();
  const puedePedirConteo = hasPermission('conteo_inventario', 'can_edit');
  const miErp = BRANCH_A_ERP[Number(salaDelUsuario(user))] ?? null;
  const [sala, setSala] = useState(miErp == null ? 'todas' : String(miErp));
  const [vista, setVista] = useState('todo');
  const [categoria, setCategoria] = useState('todas');
  const [orden, setOrden] = useState('laboratorio:asc');
  const [lab, setLab] = useState('todos');
  const [labs, setLabs] = useState([]);
  const [areaVencidos, setAreaVencidos] = useState('no');
  const [texto, setTexto] = useState('');
  const busqueda = useTextoRebotado(texto, 350);
  const [pagina, setPagina] = useState(1);
  const [datos, setDatos] = useState({ filas: [], total: 0, parecidos: false });
  const [cifras, setCifras] = useState(null);
  const [vencidasPorProducto, setVencidas] = useState({});
  const [categorias, setCategorias] = useState([]);
  const [sincronias, setSincronias] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [recargando, setRecargando] = useState(false);
  const [error, setError] = useState(null);
  const pedido = useRef(0);

  const erp = sala === 'todas' ? null : Number(sala);
  const esBodega = erp === ERP_BODEGA;
  const enArea = esBodega && areaVencidos === 'si';
  const cat = categoria === 'todas' ? null : categoria;
  const q = busqueda.trim() || null;
  const labId = lab === 'todos' ? null : Number(lab);
  const [campoOrden, dirOrden] = orden.split(':');
  // «Sucursal» sólo tiene sentido con todas las salas: al elegir una, vuelve al laboratorio.
  useEffect(() => { if (erp != null && campoOrden === 'sucursal') setOrden('laboratorio:asc'); }, [erp, campoOrden]);

  useEffect(() => {
    fetchLaboratoriosBasic().then(({ data }) => setLabs((data || []).map((l) => ({ id: String(l.id), label: l.nombre })))).catch(() => {});
    fetchProductCategories().then(({ data }) => setCategorias((data || []).map((r) => r.nombre))).catch(() => {});
    fetchInventorySyncLog().then(({ data }) => setSincronias(data || [])).catch(() => {});
  }, []);
  useEffect(() => {
    let vivo = true;
    fetchAllVencidosInventory(erp).then((d) => { if (vivo) setVencidas(unidadesVencidasPorProducto(d)); }).catch(() => {});
    return () => { vivo = false; };
  }, [erp]);
  useEffect(() => { setPagina(1); }, [erp, vista, cat, orden, enArea, q, labId]);

  // Las cuatro cifras no dependen de la página ni de la vista.
  const cargarCifras = useCallback(async () => {
    const base = { p_erp_id: erp, p_lab_id: labId, p_categoria: cat, p_search: q };
    const [prox, inv, venc] = await Promise.all([
      fetchInventarioProximosAVencer(base), fetchInventarioInversion(base), fetchExpiredInventoryCount(erp, hoySV()),
    ]);
    setCifras({ proximos: Number(prox.data) || 0, inversion: Number(inv.data) || 0, vencidos: venc.count ?? 0, noCargo: !!(prox.error || inv.error || venc.error) });
  }, [erp, cat, q, labId]);
  useEffect(() => { cargarCifras().catch(() => setCifras(null)); }, [cargarCifras]);

  const cargar = useCallback(async () => {
    const yo = ++pedido.current;
    setCargando(true);
    try {
      const [{ data, error: e }, parecidos] = await Promise.all([
        fetchInventarioAgrupado({
          p_erp_id: erp, p_vencidos: vista === 'vencidos', p_proximos: vista === 'proximos', p_area_vencidos: enArea,
          p_lab_id: labId, p_categoria: cat, p_search: q, p_sort: campoOrden, p_sort_dir: dirOrden,
          p_limit: POR_PAGINA, p_offset: (pagina - 1) * POR_PAGINA,
        }),
        q ? buscarIdsDeProducto(q, { limite: 1, soloActivos: false }) : { aproximado: false },
      ]);
      if (yo !== pedido.current) return;   // llegó tarde: ya se pidió otra cosa
      if (e) throw e;
      const filas = data || [];
      setError(null);
      setDatos((d) => ({
        filas: pagina === 1 ? filas : [...d.filas, ...filas],
        total: filas.length ? Number(filas[0].total) : (pagina === 1 ? 0 : d.total),
        parecidos: !!parecidos?.aproximado && filas.length > 0,
      }));
    } catch {
      if (yo === pedido.current) setError('No se pudo cargar el inventario.');
    } finally {
      if (yo === pedido.current) setCargando(false);
    }
  }, [erp, vista, enArea, cat, q, campoOrden, dirOrden, labId, pagina]);
  useEffect(() => { cargar(); }, [cargar]);

  const recargar = async () => {
    setRecargando(true);
    await Promise.all([cargar(), cargarCifras().catch(() => {})]);
    setRecargando(false);
  };

  const grupos = [
    { id: 'sala', titulo: 'Sucursal', activa: sala, porDefecto: miErp == null ? 'todas' : String(miErp), onCambiar: setSala,
      opciones: [{ id: 'todas', label: 'Todas' }, ...ERP_ORDEN.map((id) => ({ id: String(id), label: ERP_NAMES[id] }))] },
    ...(esBodega ? [{ id: 'area', titulo: 'Ubicación', activa: areaVencidos, porDefecto: 'no', onCambiar: setAreaVencidos,
      opciones: [{ id: 'no', label: 'Toda la bodega' }, { id: 'si', label: 'Solo área de vencidos' }] }] : []),
    { id: 'lab', titulo: 'Laboratorio', activa: lab, porDefecto: 'todos', onCambiar: setLab,
      opciones: [{ id: 'todos', label: 'Todos' }, ...labs] },
    { id: 'categoria', titulo: 'Categoría', activa: categoria, porDefecto: 'todas', onCambiar: setCategoria,
      opciones: [{ id: 'todas', label: 'Todas' }, ...categorias.map((c) => ({ id: c, label: c }))] },
    { id: 'orden', titulo: 'Ordenar por', activa: orden, porDefecto: 'laboratorio:asc', onCambiar: setOrden,
      opciones: [
        ...(erp == null ? [{ id: 'sucursal:asc', label: 'Sucursal' }, { id: 'sucursal:desc', label: 'Sucursal, al revés' }] : []),
        { id: 'laboratorio:asc', label: 'Laboratorio, A → Z' }, { id: 'laboratorio:desc', label: 'Laboratorio, Z → A' },
        { id: 'descripcion:asc', label: 'Producto, A → Z' }, { id: 'descripcion:desc', label: 'Producto, Z → A' },
        { id: 'unidades:desc', label: 'Más unidades' }, { id: 'unidades:asc', label: 'Menos unidades' },
      ] },
  ];
  const quedan = datos.total > datos.filas.length;
  // Al llegar abajo pide la página siguiente sola; «Ver más» queda de respaldo.
  const alFinal = useMasAlFinal(() => setPagina((p) => p + 1), quedan && !cargando);
  // Cuándo se actualizó la sala (la última corrida buena del inventario). Con
  // todas las salas, la que más tiempo lleva sin actualizarse.
  const sincronia = (() => {
    const buenas = sincronias.filter((x) => x.success !== false);
    const ultimaDe = (id) => buenas.find((x) => Number(x.erp_sucursal_id) === Number(id));
    if (erp != null) return ultimaDe(erp);
    return ERP_ORDEN.map(ultimaDe).filter(Boolean).sort((a, b) => new Date(a.synced_at) - new Date(b.synced_at))[0];
  })();

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Inventario',
        headerSearchBarOptions: {
          placeholder: 'Producto, laboratorio o código', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto(''),
        },
      }} />
      <MenuDeFiltros grupos={grupos} />
      {/* Fijo arriba al desplazar (2026-11-11). */}
      <FijoArriba>
        <Segmentos activa={vista} onCambiar={setVista}
          opciones={[{ id: 'todo', label: 'Todo' }, { id: 'proximos', label: 'Por vencer' }, { id: 'vencidos', label: 'Vencidos' }]} />
      </FijoArriba>
      <ScrollView {...alFinal} style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 12, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={recargar} />}>
        <FiltrosActivos grupos={grupos} />
        {cifras ? (
          <>
            <FilaDeKpis fallo={cifras.noCargo}>
              <Kpi icono="AlertTriangle" rotulo="Vencidos" apoyo="por fecha" valor={cifras.vencidos.toLocaleString('es-SV')} color={MARCA.rojo}
                onPress={() => setVista('vencidos')} />
              <Kpi icono="CalendarClock" rotulo="Por vencer" apoyo="en 6 meses" valor={cifras.proximos.toLocaleString('es-SV')} color={MARCA.ambar}
                onPress={() => setVista('proximos')} />
            </FilaDeKpis>
            <FilaDeKpis fallo={cifras.noCargo || (error && !datos.filas.length)}>
              <Kpi icono="Boxes" rotulo="Productos" valor={datos.total.toLocaleString('es-SV')} color={MARCA.azul} />
              <Kpi icono="Wallet" rotulo="Inversión" apoyo="costo sin IVA" valor={formatMoney(cifras.inversion, { decimales: 0 })} color={MARCA.verde} />
            </FilaDeKpis>
            {esBodega ? (
              <FilaDeKpis>
                <Kpi icono="Archive" rotulo="Área de vencidos" apoyo="ubicación en Bodega" valor={Object.keys(vencidasPorProducto).length.toLocaleString('es-SV')} color={MARCA.rojo}
                  onPress={() => setAreaVencidos(areaVencidos === 'si' ? 'no' : 'si')} />
              </FilaDeKpis>
            ) : null}
          </>
        ) : null}
        {sincronia ? (
          <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 20 }}>
            {`${erp == null ? `La más vieja: ${ERP_NAMES[sincronia.erp_sucursal_id]} · ` : ''}actualizado ${desdeHace(sincronia.synced_at, Date.now())}${sincronia.items_count != null ? ` · ${Number(sincronia.items_count).toLocaleString('es-SV')} productos` : ''}`}
          </Text>
        ) : null}
        {datos.parecidos ? <View style={{ marginHorizontal: 16 }}><Aviso tono="nota" texto="No hay coincidencia exacta. Estos son productos parecidos." /></View> : null}
        {error ? <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={error} /></View> : null}
        {datos.filas.map((g) => {
          const k = `${g.erp_sucursal_id}_${g.erp_product_id}`;
          return <Tarjeta key={k} g={g} conSala={erp == null} vencidas={vencidasPorProducto[k] || 0} puedePedirConteo={puedePedirConteo} />;
        })}
        {cargando ? <Cargando /> : null}
        {!cargando && quedan ? <View style={{ marginHorizontal: 16 }}><BotonGrande texto="Ver más" borde onPress={() => setPagina((p) => p + 1)} /></View> : null}
        {!cargando && !datos.filas.length && !error ? (
          <Vacio titulo={vista === 'vencidos' ? 'Nada vencido' : vista === 'proximos' ? 'Nada vence en seis meses' : 'Sin productos'} tono={vista === 'vencidos' || vista === 'proximos' ? 'bien' : 'neutro'} />
        ) : null}
      </ScrollView>
    </>
  );
}
