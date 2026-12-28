// Revisar la sala completa de Min·Máx, NATIVO — la tabla del portal
// (`TabMinMax` + `useMinMaxData`): todos los productos de una sala con su
// existencia (y su equivalente en la presentación principal), el MIN·MAX
// vigente y el borrador del cálculo; las tarjetas de costo; filtros por ABC,
// XYZ, alerta y estado (poca venta, regla de despacho, crítico A, ocultos y
// ajustes a mano); el orden por columna; y lo que cierra el ciclo del mes:
// PUBLICAR los borradores (todos, los filtrados o uno), DESCARTAR (uno o
// todos), RECALCULAR (la sala o todas), ocultar lo filtrado y restaurar los
// ocultos.
//
// Mantener presionado un producto abre lo que el portal pone en la fila: el
// historial, poner en 0 (un A o B pregunta antes), restaurar al calculado, el
// motivo del ajuste, publicar o descartar ese borrador, la regla de despacho,
// ocultar o mostrar y —en Bodega, con permiso— 0 en todas las salas.
//
// Las reglas son las del portal, en el núcleo (`revisionDeSala`: el filtro, el
// orden, los conteos, cuánto se lleva «Descartar», por qué se negó el cálculo,
// qué decir al publicar, qué se escribe al ocultar). El candado de
// mantenimiento lo respeta solo: `hasPermission` apaga la escritura mientras el
// módulo está tomado por otra persona.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, Alert, FlatList, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import {
  calcularMinMaxDeSala, calcularMinMaxDeTodasLasSalas, descartarBorradorDeFila, descartarBorradoresDeMinMax, fetchAjustesManuales,
  fetchAnalisisDeStock, fetchCostoEstimadoDelBorrador, fetchProveedorPrincipal, fetchResumenDeCostoDelInventario, fetchStockNetoPorSala,
  ocultarProductoMinMax, publicarMinMax, updateStockParams, updateStockParamsBulk, upsertStockParams, upsertStockParamsBulk,
} from '@nucleo/data/stockParams';
import { csvDeMinMax } from '@nucleo/utils/csvMinMax';
import { hoySV } from '@nucleo/utils/fecha';
import { compartirCsv } from '../componentes/fiscal/csv';
import {
  conteosDeEstadoDeLaSala, cuentaADescartar, estadoAjuste, filaPasaFiltros, filasParaOcultar, esPorAgregar, mensajeDePublicacion, nombreDeSala, nombreParaGuardar,
  motivoDeSaltoDelCalculo, ordenarFilasDeMinMax, ORDENES_DE_MINMAX,
} from '@nucleo/utils/revisionDeSala';
import { fmtMoney, formatUnits, hasDispatchRisk, parParaLaRegla, sortedPres, sugerenciaParaLaRegla } from '@nucleo/utils/minmaxTabla';
import { planDeGuardadoMinMax, planDePonerEnCeroMinMax, planDeRestaurarMinMax } from '@nucleo/utils/minmaxGuardar';
import { ALERTA_ETIQUETA, ESTADOS_DE_AJUSTE, ESTADOS_DE_STOCK, MOTIVO_AJUSTE } from '@nucleo/constants/minmax';
import { BRANCH_A_ERP, ERP_BODEGA, ERP_NAMES, ERP_ORDEN } from '@nucleo/constants/erp';
import { salaDelUsuario } from '@nucleo/utils/salaDelUsuario';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import { useHistoricos, useSalasExtraDeMinMax } from '@nucleo/hooks/useHistoricos';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatQty } from '@nucleo/utils/formatNumber';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, Cargando, Vacio } from '../componentes/formulario/Piezas';
import { Pildora } from '../componentes/avisos/Piezas';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import Vidrio from '../componentes/Vidrio';
import Kpi, { FilaDeKpis } from '../componentes/inicio/Kpi';
import Historico from '../componentes/minmax/Historico';
import { MARCA } from '../componentes/inicio/marca';
import { cerrarProgreso, fallo, listo, trabajando } from '../componentes/Progreso';

const COLOR_ALERTA = {
  out_of_stock: MARCA.rojo, below_min: MARCA.rojo, approaching: MARCA.ambar, ok: MARCA.verde,
  overstocked: MARCA.violetaClaro, get dead_stock() { return colorSistema.texto2; }, get no_data() { return colorSistema.texto2; },
};
const COLOR_AJUSTE = { get a_mano() { return colorSistema.texto2; }, en_conflicto: MARCA.ambar, volvio_a_moverse: MARCA.violetaClaro, respetado: MARCA.verde };
const ETIQUETA_AJUSTE = Object.fromEntries(ESTADOS_DE_AJUSTE.map((a) => [a.key, a.label]));

function Fila({ r, esBodega, porAgregar, sinAlerta, todoEnBorrador, onAbrir, onMantener }) {
  const pendiente = r.draft_status === 'pending';
  const cambia = pendiente && (r.draft_min !== r.effective_min || r.draft_max !== r.effective_max);
  const abc = r.draft_abc_class || r.abc_class;
  const ajuste = estadoAjuste(r);
  const regla = !esBodega && hasDispatchRisk(parParaLaRegla(r, esBodega).max, r.dispatch_pres_factor, r.dispatch_multiplo);
  const pres = r.presentations || [];
  const stock = Number(r.current_stock ?? 0);
  return (
    <Pressable onPress={onAbrir} onLongPress={onMantener} delayLongPress={350}
      style={({ pressed }) => ({ marginHorizontal: 16, marginBottom: 10, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <Vidrio radio={20} interactivo>
        <View style={{ padding: 12, gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
            <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{r.product_name}</Text>
            {abc ? <Pildora texto={abc} color={MARCA.violetaClaro} /> : null}
            {sinAlerta ? null : <Pildora texto={ALERTA_ETIQUETA[r.alert_status] ?? r.alert_status} color={COLOR_ALERTA[r.alert_status] ?? colorSistema.texto2} />}
          </View>
          {r.laboratorio_nombre ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{r.laboratorio_nombre}</Text> : null}
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' }}>
            <Text style={{ color: colorSistema.texto, fontSize: 14 }}>{`Hay ${formatQty(stock)}`}</Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{`Mín/Máx ${r.effective_min ?? 0} · ${r.effective_max ?? 0}`}</Text>
            {pendiente && (cambia || !todoEnBorrador) ? (
              <Text style={{ color: cambia ? MARCA.azulClaro : colorSistema.texto2, fontSize: 14, fontWeight: '700' }}>
                {cambia ? `→ ${r.draft_min ?? 0} · ${r.draft_max ?? 0}` : 'borrador sin cambio'}
              </Text>
            ) : null}
          </View>
          {stock > 0 && sortedPres(pres).length ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{`≈ ${formatUnits(stock, pres)}`}</Text> : null}
          {esBodega && (r.pub_min || r.pub_max) ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{`Σ sucursales ${(r.pub_min ?? 0).toLocaleString()} · ${(r.pub_max ?? 0).toLocaleString()}`}</Text> : null}
          {porAgregar || ajuste || regla || r.draft_status === 'sparse_data' ? (
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              {porAgregar ? <Pildora texto="Por agregar" color={MARCA.verde} /> : null}
              {ajuste ? <Pildora texto={r._manual_motivo ? `${ETIQUETA_AJUSTE[ajuste]} · ${MOTIVO_AJUSTE[r._manual_motivo]?.label ?? r._manual_motivo}` : ETIQUETA_AJUSTE[ajuste]} color={COLOR_AJUSTE[ajuste]} /> : null}
              {regla ? <Pildora texto="Regla de despacho" color={MARCA.ambar} /> : null}
              {r.draft_status === 'sparse_data' ? <Pildora texto={r.draft_data_days != null ? `${r.draft_data_days} ${r.draft_data_days === 1 ? 'día' : 'días'} de datos` : 'Poca venta'} color={MARCA.ambar} /> : null}
            </View>
          ) : null}
        </View>
      </Vidrio>
    </Pressable>
  );
}

/**
 * Con un histórico de sólo consulta elegido, la pantalla de siempre ni se
 * monta: ninguna de sus lecturas ni de sus acciones sale con ese número.
 */
export default function MinMaxSala() {
  const { getScope } = useAuth();
  const [elegido, setElegido] = useState('');
  // La caja de búsqueda es una sola para la pantalla y el histórico: al pasar de
  // uno al otro conserva lo escrito, así que el texto vive aquí.
  const [texto, setTexto] = useState('');
  const { opciones, historica } = useHistoricos(elegido, getScope?.('minmax') === 'ALL');
  const extras = useSalasExtraDeMinMax(getScope?.('minmax') === 'ALL');
  const [salaDeAntes, setSalaDeAntes] = useState(null);
  if (!historica) return <MinMaxDeSucursales historicos={opciones} extras={extras} onHistorico={(id, sala) => { setSalaDeAntes(sala); setElegido(id); }} salaInicial={salaDeAntes} texto={texto} setTexto={setTexto} />;
  const grupoSucursal = [{ id: 'sala', titulo: 'Sucursal', activa: HISTORICO + elegido, porDefecto: '',
    onCambiar: (v) => { if (v.startsWith(HISTORICO)) setElegido(v.slice(HISTORICO.length)); else { if (v) setSalaDeAntes(Number(v)); setElegido(''); } },
    opciones: [...ERP_ORDEN.map((e) => ({ id: String(e), label: ERP_NAMES[e] })), ...opcionesExtra(extras), ...opcionesDeHistorico(opciones, extras)] }];
  return <Historico key={historica.id} historico={historica} grupoSucursal={grupoSucursal} texto={texto} setTexto={setTexto} />;
}

// El número de un histórico no es el de una sucursal: se distinguen en la lista.
const HISTORICO = 'historico:';
const opcionesDeHistorico = (lista, extras) => lista.map((o) => ({ id: HISTORICO + o.value, label: extras.some((e) => String(e.branch_id) === o.value) ? `${o.label} · Histórico` : o.label }));
const opcionesExtra = (extras) => extras.map((e) => ({ id: String(e.erp), label: e.nombre }));

function MinMaxDeSucursales({ historicos, extras, onHistorico, salaInicial, texto, setTexto }) {
  const { sala: salaParam, abc: abcParam, xyz: xyzParam } = useLocalSearchParams();
  const { user, hasPermission, getScope, moduleLock } = useAuth();
  const todas = getScope?.('minmax') === 'ALL';
  const puede = hasPermission('minmax', 'can_edit');
  // Las mismas reglas del portal: «0 en todas las salas» lo tiene quien decide
  // sobre todas o quien recibió esa función sola.
  const puedeCeroEnTodas = puede && (todas || hasPermission('minmax_cero_en_todas'));
  const candado = moduleLock?.('minmax');
  const miErp = BRANCH_A_ERP[Number(salaDelUsuario(user))] ?? null;
  const [sala, setSala] = useState(salaInicial ?? (salaParam ? Number(salaParam) : (miErp ?? ERP_ORDEN[0])));
  const esBodega = Number(sala) === ERP_BODEGA;
  const nombreDe = (erp) => nombreDeSala(erp, extras);
  // Fuera de pedidos: no se recalcula ni suma a Bodega.
  const extra = extras.find((e) => e.erp === Number(sala)) || null;
  const porAgregar = useMemo(() => new Set(extra?.por_agregar || []), [extra]);
  const [filas, setFilas] = useState(null);
  const todoEnBorrador = !!extra && !filas?.some((r) => Number(r.pub_max) > 0);
  const [costo, setCosto] = useState(null);
  const [error, setError] = useState(null);
  const [vista, setVista] = useState('todos');
  const [abc, setAbc] = useState(abcParam ? String(abcParam) : 'all');
  const [xyz, setXyz] = useState(xyzParam ? String(xyzParam) : 'all');
  const [alerta, setAlerta] = useState('all');
  const [estado, setEstado] = useState('');
  const [orden, setOrden] = useState('');
  const busca = useTextoRebotado(texto).trim();
  const [ocupado, setOcupado] = useState(false);
  const [recargando, setRecargando] = useState(false);

  // Los ajustes a mano van aparte del análisis, igual que en el portal: con
  // ellos se sabe el estado de cada ajuste y su motivo.
  const cargar = useCallback(async () => {
    setError(null);
    const [{ data, error: e }, ajustesRes, costoRes, borradorRes] = await Promise.all([
      fetchAnalisisDeStock({ p_erp_sucursal_id: sala }),
      fetchAjustesManuales(sala).catch(() => ({ data: null })),
      fetchResumenDeCostoDelInventario({ p_erp_sucursal_id: sala }),
      fetchCostoEstimadoDelBorrador({ p_erp_sucursal_id: sala }),
    ]);
    if (e) { setError(mensajeAmigable(e)); setFilas([]); return; }
    // `fetchAllRows` devuelve null si no pudo leer: sin los ajustes cada fila
    // parecería «sin ajuste a mano», así que se dice en vez de pintar eso.
    if (ajustesRes?.data == null) { setError('No se pudieron leer los ajustes a mano. Intenta de nuevo.'); setFilas([]); return; }
    const ajustes = new Map((ajustesRes?.data || []).map((a) => [a.erp_product_id, a]));
    setFilas((data || []).map((r) => {
      const a = ajustes.get(r.erp_product_id);
      return {
        ...r, _erp_sucursal_id: sala,
        _manual_at: a?.manual_at ?? null, _manual_por: a?.manual_por ?? null, _manual_motivo: a?.manual_motivo ?? null,
        _manual_nota: a?.manual_nota ?? null, _manual_cliente_unidades: a?.manual_cliente_unidades ?? null,
        _manual_cliente_dias: a?.manual_cliente_dias ?? null, _ajuste_solicitud_id: a?.ajuste_solicitud_id ?? null,
      };
    }));
    setCosto({ resumen: costoRes?.data ?? null, borrador: borradorRes?.data ?? null });
  }, [sala]);
  useEffect(() => { setFilas(null); setCosto(null); setEstado(''); cargar(); }, [cargar]);
  // Al volver del motivo, del historial o de «0 en todas», lo que se escribió
  // allá tiene que verse acá. La primera vez no: ya cargó el efecto de arriba.
  const yaEnfocada = useRef(false);
  useFocusEffect(useCallback(() => {
    if (yaEnfocada.current) cargar(); else yaEnfocada.current = true;
  }, [cargar]));

  const ocultos = useMemo(() => new Set((filas || []).filter((r) => r.is_hidden).map((r) => r.erp_product_id)), [filas]);
  const conteos = useMemo(() => conteosDeEstadoDeLaSala(filas), [filas]);
  const filtros = {
    ocultos, soloOcultos: estado === 'ocultos', soloSinDatos: estado === 'sparse', riesgoDeDespacho: estado === 'riesgo',
    ajuste: estado.startsWith('ajuste:') ? estado.slice(7) : 'all',
    soloBorradores: vista === 'borradores', soloCambios: vista === 'cambios',
    abc: estado === 'criticoA' ? 'A' : abc, xyz, alerta, hayBusqueda: !!busca, porAgregar: estado === 'agregar' ? porAgregar : null,
  };
  const visibles = useMemo(() => {
    const base = (filas || [])
      .filter((r) => filaPasaFiltros(r, filtros))
      .filter((r) => estado !== 'criticoA' || ['out_of_stock', 'below_min'].includes(r.alert_status))
      .filter((r) => !busca || tokenMatch(busca, r.product_name, r.laboratorio_nombre));
    if (!orden) return base;
    const [clave, dir] = orden.split(':');
    return ordenarFilasDeMinMax(base, clave, dir);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filas, ocultos, vista, abc, xyz, alerta, estado, busca, orden, porAgregar]);
  const aDescartar = useMemo(() => cuentaADescartar(filas, sala), [filas, sala]);
  const hayFiltro = abc !== 'all' || xyz !== 'all' || alerta !== 'all' || (!!estado && estado !== 'ocultos') || !!busca;
  const idsFiltrados = useMemo(() => visibles.filter((r) => r.draft_status === 'pending').map((r) => r.erp_product_id), [visibles]);
  const alertas = useMemo(() => (filas || []).filter((r) => !ocultos.has(r.erp_product_id) && ['out_of_stock', 'below_min'].includes(r.alert_status)).length, [filas, ocultos]);

  const cuantosPorAgregar = extra ? (filas || []).filter((r) => !ocultos.has(r.erp_product_id) && esPorAgregar(r, porAgregar)).length : 0;
  const opcionesEstado = [
    { id: '', label: 'Todos' },
    ...(cuantosPorAgregar ? [{ id: 'agregar', label: `${cuantosPorAgregar} Por agregar` }] : []),
    ...(conteos.publicado && conteos.criticoA ? [{ id: 'criticoA', label: `${conteos.criticoA} Crítico A` }] : []),
    ...(conteos.sinDatos ? [{ id: 'sparse', label: `${conteos.sinDatos} Poca venta` }] : []),
    ...(!esBodega && conteos.riesgo ? [{ id: 'riesgo', label: `${conteos.riesgo} Regla de despacho` }] : []),
    ...(conteos.ocultos ? [{ id: 'ocultos', label: `${conteos.ocultos} Ocultos` }] : []),
    ...(conteos.ajustadas ? [{ id: 'ajuste:any', label: `${conteos.ajustadas} Ajustado a mano` }] : []),
    ...ESTADOS_DE_AJUSTE.filter((a) => conteos.ajustes[a.key]).map((a) => ({ id: `ajuste:${a.key}`, label: `${conteos.ajustes[a.key]} · ${a.label}` })),
  ];
  const grupos = [
    ...(todas ? [{ id: 'sala', titulo: 'Sucursal', activa: String(sala), porDefecto: String(miErp ?? ERP_ORDEN[0]), onCambiar: (v) => (v.startsWith(HISTORICO) ? onHistorico(v.slice(HISTORICO.length), sala) : setSala(Number(v))),
      opciones: [...ERP_ORDEN.map((e) => ({ id: String(e), label: nombreDe(e) })), ...opcionesExtra(extras), ...opcionesDeHistorico(historicos, extras)] }] : []),
    { id: 'estado', titulo: 'Estado', activa: estado, porDefecto: '', onCambiar: setEstado, opciones: opcionesEstado },
    { id: 'abc', titulo: 'ABC', activa: abc, porDefecto: 'all', onCambiar: setAbc, opciones: [{ id: 'all', label: 'Todas las clases' }, ...['A', 'B', 'C', 'D'].map((x) => ({ id: x, label: `Clase ${x}` }))] },
    { id: 'xyz', titulo: 'XYZ', activa: xyz, porDefecto: 'all', onCambiar: setXyz, opciones: [{ id: 'all', label: 'Toda variabilidad' }, ...['X', 'Y', 'Z'].map((x) => ({ id: x, label: x }))] },
    { id: 'alerta', titulo: 'Alerta', activa: alerta, porDefecto: 'all', onCambiar: setAlerta, opciones: [{ id: 'all', label: 'Todas' }, ...ESTADOS_DE_STOCK.map((e) => ({ id: e.key, label: e.label }))] },
    { id: 'orden', titulo: 'Ordenar', activa: orden, porDefecto: '', onCambiar: setOrden, opciones: [
      { id: '', label: 'Sin orden' },
      ...ORDENES_DE_MINMAX.flatMap((o) => [{ id: `${o.key}:asc`, label: `${o.label} ↑` }, { id: `${o.key}:desc`, label: `${o.label} ↓` }]),
    ] },
  ];

  const anotar = (accion, detalle) => useStaffStore.getState().appendAuditLog?.(accion, String(sala), { sucursal: nombreParaGuardar(sala), sucursal_id: sala, ...detalle, desde: 'app' });

  const publicar = async (ids) => {
    setOcupado(true);
    trabajando('Publicando…');
    try {
      const { data: res, error: e } = await publicarMinMax({ p_erp_sucursal_id: sala, ...(ids ? { p_erp_product_ids: ids } : {}) });
      if (e) throw e;
      anotar('MINMAX_PUBLISH', { published_count: res?.published, omitidas_por_ajuste_manual: res?.omitidas_por_ajuste_manual ?? 0, scope: ids ? 'selective' : 'all', product_ids: ids ?? null });
      const m = mensajeDePublicacion(res);
      listo(nombreDe(sala), m.texto);
      await cargar();
    } catch (e) { fallo('No se pudo publicar', mensajeAmigable(e)); } finally { setOcupado(false); }
  };
  const descartarTodo = async () => {
    setOcupado(true);
    try {
      const { data: count, error: e } = await descartarBorradoresDeMinMax({ p_erp_sucursal_id: sala });
      if (e) throw e;
      anotar('MINMAX_DISCARD_ALL', { count, borradores: aDescartar.borradores, sin_datos: aDescartar.sinDatos });
      listo(nombreDe(sala), `Se descartaron ${(count ?? 0).toLocaleString()} borradores`);
      await cargar();
    } catch (e) { fallo('No se pudo descartar', mensajeAmigable(e)); } finally { setOcupado(false); }
  };
  const recalcular = async () => {
    setOcupado(true);
    trabajando('Calculando la sucursal…');
    try {
      const { data: res, error: e } = await calcularMinMaxDeSala({ p_erp_sucursal_id: sala });
      if (e) throw e;
      const salto = motivoDeSaltoDelCalculo(res);
      // Con borradores sin revisar la base no recalcula: como el portal, se
      // ofrece descartarlos y recalcular en un solo paso.
      if (salto && res?.reason === 'branch_has_pending_drafts') { cerrarProgreso(); ofrecerDescartarYRecalcular(); return; }
      if (salto) { fallo(nombreDe(sala), salto); return; }
      listo(nombreDe(sala), `${(res?.rows ?? 0).toLocaleString()} borradores generados`);
      await cargar();
      setVista('cambios');
    } catch (e) {
      fallo(nombreDe(sala), /timeout|canceling statement/i.test(e?.message ?? '') ? 'El cálculo tardó demasiado. Intenta de nuevo en un momento.' : mensajeAmigable(e));
    } finally { setOcupado(false); }
  };
  const ofrecerDescartarYRecalcular = () => {
    const n = aDescartar?.borradores ?? 0;
    Alert.alert(n ? `${nombreDe(sala)} tiene ${n} borrador${n === 1 ? '' : 'es'} sin revisar` : `${nombreDe(sala)} tiene borradores sin revisar`,
      'Para recalcular, primero hay que descartarlos. Vuelven al Mín/Máx publicado y el cálculo nuevo crea los suyos. No se puede deshacer.',
      [{ text: 'Cancelar', style: 'cancel' }, { text: 'Descartar y recalcular', style: 'destructive', onPress: descartarYRecalcular }]);
  };
  // Dos llamadas, como el portal: el descarte es el mismo de «Descartar todo»,
  // con su bitácora (motivo: recalcular).
  const descartarYRecalcular = async () => {
    setOcupado(true);
    trabajando('Descartando borradores…');
    const { data: count, error: e } = await descartarBorradoresDeMinMax({ p_erp_sucursal_id: sala });
    if (e) { setOcupado(false); fallo('No se pudo descartar', mensajeAmigable(e)); return; }
    anotar('MINMAX_DISCARD_ALL', { count, motivo: 'recalcular' });
    await recalcular();
  };
  // Todas las salas, de a una: el recorrido es el del núcleo, el mismo del portal.
  const recalcularTodas = async () => {
    setOcupado(true);
    try {
      const r = await calcularMinMaxDeTodasLasSalas(ERP_ORDEN.filter((id) => id !== ERP_BODEGA),
        (i, total, id) => trabajando(`Calculando ${nombreDe(id)} (${i} de ${total})…`));
      const partes = [];
      if (r.saltadas.length) partes.push(`Con borradores sin revisar (no se recalcularon): ${r.saltadas.map((id) => nombreDe(id)).join(', ')}`);
      if (r.fallidas.length) partes.push(`Error en: ${r.fallidas.map((id) => nombreDe(id)).join(', ')}`);
      if (partes.length) fallo('Calcular', partes.join('. '));
      else listo('Todas', `${r.filas.toLocaleString()} borradores generados`);
      await cargar();
      setVista('cambios');
    } finally { setOcupado(false); }
  };
  const ocultarFiltrados = async () => {
    const ids = visibles.map((r) => r.erp_product_id);
    if (!ids.length) return;
    setOcupado(true);
    trabajando('Ocultando…');
    const { error: e } = await upsertStockParamsBulk(filasParaOcultar(ids, sala));
    setOcupado(false);
    if (e) { fallo('No se pudo ocultar', mensajeAmigable(e)); return; }
    anotar('MINMAX_HIDE_FILTERED', { count: ids.length });
    listo(nombreDe(sala), `Ocultó ${ids.length} producto${ids.length !== 1 ? 's' : ''}`);
    await cargar();
  };
  const restaurarOcultos = async () => {
    const ids = [...ocultos];
    if (!ids.length) return;
    setOcupado(true);
    trabajando('Restaurando…');
    const { error: e } = await updateStockParamsBulk(ids, sala, { is_hidden: false, updated_at: new Date().toISOString() });
    setOcupado(false);
    if (e) { fallo('No se pudo restaurar', mensajeAmigable(e)); return; }
    anotar('MINMAX_UNHIDE_ALL', { count: ids.length });
    listo(nombreDe(sala), `Volvieron ${ids.length} producto${ids.length !== 1 ? 's' : ''}`);
    setEstado('');
    await cargar();
  };
  const descartarUno = async (r) => {
    const { error: e } = await descartarBorradorDeFila(r);
    if (e) { fallo(r.product_name, mensajeAmigable(e)); return; }
    useStaffStore.getState().appendAuditLog?.('MINMAX_DISCARD_DRAFT', String(r.erp_product_id), {
      field: 'min+max', product: r.product_name, sucursal_id: sala, old_min: r.draft_min ?? 0, old_max: r.draft_max ?? 0,
      new_min: r.effective_min ?? 0, new_max: r.effective_max ?? 0, desde: 'app',
    });
    setFilas((x) => x.map((f) => (f.erp_product_id === r.erp_product_id ? { ...f, draft_status: 'none', draft_min: r.effective_min, draft_max: r.effective_max } : f)));
  };
  const ocultarUno = async (r) => {
    const { error: e } = await ocultarProductoMinMax(r.erp_product_id, sala, { product: r.product_name, desde: 'app' });
    if (e) { fallo('No se pudo ocultar', mensajeAmigable(e)); return; }
    listo('Oculto en la sucursal', r.product_name);
    await cargar();
  };
  // «Poner en 0» y «Restaurar al calculado», como el menú de la fila del
  // portal: qué se escribe lo decide el núcleo (`planDePonerEnCeroMinMax`,
  // `planDeRestaurarMinMax`), igual que `zeroOutRow` y `resetToCalc`.
  const ponerEnCero = async (r, confirmado = false) => {
    const plan = planDePonerEnCeroMinMax({ row: r, productId: r.erp_product_id, sucursalId: sala, hayPublicado: conteos.publicado });
    if (plan.confirmar && !confirmado) {
      Alert.alert('¿Poner 0 en un producto de alta rotación?',
        `${r.product_name} es clase ${r.draft_abc_class || r.abc_class} con ${Number(r.daily_velocity ?? 0).toFixed(1)} und/día. ¿Pones el Mín/Máx en 0?`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Poner 0', style: 'destructive', onPress: () => ponerEnCero(r, true) },
        ]);
      return;
    }
    trabajando('Guardando el Mín/Máx…');
    const { error: e } = await upsertStockParams(plan.payload);
    if (e) { fallo(r.product_name, mensajeAmigable(e)); return; }
    useStaffStore.getState().appendAuditLog?.(plan.accion, String(r.erp_product_id), { ...plan.detalle, product: r.product_name, desde: 'app' });
    listo(plan.tipo === 'borrador' ? 'Quedó en el borrador' : 'Mín/Máx en 0', `${r.product_name} · 0 · 0`);
    await cargar();
  };
  const restaurarUno = async (r) => {
    const plan = planDeRestaurarMinMax({ row: r, productId: r.erp_product_id, sucursalId: sala, hayPublicado: conteos.publicado });
    if (plan.sinCambio) { listo('Nada que restaurar', 'Bodega ya sigue la suma de las sucursales.'); return; }
    trabajando('Restaurando…');
    const { error: e } = plan.patch
      ? await updateStockParams(r.erp_product_id, sala, plan.patch)
      : await upsertStockParams(plan.payload);
    if (e) { fallo(r.product_name, mensajeAmigable(e)); return; }
    useStaffStore.getState().appendAuditLog?.(plan.accion, String(r.erp_product_id), { ...plan.detalle, product: r.product_name, desde: 'app' });
    listo('Restaurado', plan.tipo === 'bodega' ? 'Bodega vuelve a la suma de las sucursales.' : plan.tipo === 'limpiar' ? 'No hay valor calculado. Queda sin Mín/Máx.' : `Mín ${plan.min} · Máx ${plan.max} (calculado)${plan.tipo === 'borrador' ? ', en el borrador' : ''}`);
    await cargar();
  };
  const mostrarUno = async (r) => {
    const { error: e } = await updateStockParams(r.erp_product_id, sala, { is_hidden: false, updated_at: new Date().toISOString() });
    if (e) { fallo('No se pudo mostrar', mensajeAmigable(e)); return; }
    useStaffStore.getState().appendAuditLog?.('MINMAX_UNHIDE', String(r.erp_product_id), { sucursal_id: sala, desde: 'app' });
    listo('Vuelve a la sucursal', r.product_name);
    await cargar();
  };
  // La regla de despacho: el paquete, el MAX de hoy, y el número más chico que
  // destraba el producto (`sugerenciaParaLaRegla`, núcleo). Aceptar escribe por
  // el mismo camino que una edición (`planDeGuardadoMinMax`): en vivo o al
  // borrador según la sala.
  const reglaDeDespacho = (r) => {
    const factor = Number(r.dispatch_pres_factor || 0);
    const multiplo = Number(r.dispatch_multiplo ?? 1);
    const paquete = factor * multiplo;
    const { min: minHoy, max: maxHoy, esBorrador } = parParaLaRegla(r, esBodega);
    const sug = sugerenciaParaLaRegla(minHoy, maxHoy, factor, multiplo);
    const como = r.dispatch_tipo ? `${r.dispatch_tipo}${multiplo > 1 ? ` ×${multiplo}` : ''}` : `${paquete.toLocaleString()} und`;
    const texto = `Se despacha de a ${paquete.toLocaleString()} und (${como}).\n\nEl Máx ${esBorrador ? 'del borrador' : 'de hoy'} es ${maxHoy.toLocaleString()}. Aunque la sucursal quede en cero, no alcanza para pedir un paquete. El pedido redondea a cero y este producto nunca entra.`
      + (sug ? `\n\nSugerencia: ${minHoy} · ${maxHoy} → ${sug.minNuevo} · ${sug.maxNuevo}. ${sug.maxNuevo} es el Máx más chico que llega al 40% del paquete.` : '')
      + `\n\nSi no se pide de a ${paquete.toLocaleString()} unidades, cambia la regla en Pedidos → Reglas de despacho, no el Máx.`;
    Alert.alert(r.product_name, texto, [
      { text: 'Cerrar', style: 'cancel' },
      ...(sug && puede ? [{ text: 'Aceptar sugerencia', onPress: async () => {
        const plan = planDeGuardadoMinMax({ row: r, productId: r.erp_product_id, sucursalId: sala, min: String(sug.minNuevo), max: String(sug.maxNuevo), hayPublicado: conteos.publicado, confirmado: true });
        if (plan.sinCambio) return;
        if (plan.error) { fallo('No se puede guardar', plan.error); return; }
        trabajando('Guardando el Mín/Máx…');
        const { error: e } = await upsertStockParams(plan.payload);
        if (e) { fallo('No se pudo guardar', mensajeAmigable(e)); return; }
        useStaffStore.getState().appendAuditLog?.(plan.accion, String(r.erp_product_id), { ...plan.detalle, product: r.product_name, desde: 'app' });
        listo(plan.tipo === 'borrador' ? 'Quedó en el borrador' : 'Mín/Máx actualizado', `${sug.minNuevo} · ${sug.maxNuevo}`);
        await cargar();
      } }] : []),
    ]);
  };

  const menuDeFila = (r) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const borrador = r.draft_status === 'pending';
    const regla = !esBodega && hasDispatchRisk(parParaLaRegla(r, esBodega).max, r.dispatch_pres_factor, r.dispatch_multiplo);
    const params = { producto: String(r.erp_product_id), sala: String(sala), nombre: r.product_name };
    const opciones = [['Historial de cambios', 'hist']];
    // Las mismas condiciones del menú del portal (`RowActions`).
    if (puede && !esBodega && !r.is_dead_stock && r.alert_status !== 'no_data') opciones.push(['Poner en 0', 'cero1']);
    if (puede && (r.calc_min != null || borrador || r.has_manual)) opciones.push(['Restaurar al calculado', 'restaurar']);
    if (puede) opciones.push([r._manual_motivo ? 'Ver motivo del ajuste' : 'Poner motivo del ajuste', 'motivo']);
    if (puede && borrador && !esBodega) opciones.push(['Publicar este borrador', 'pub'], ['Descartar el borrador', 'desc']);
    if (regla) opciones.push(['Regla de despacho', 'regla']);
    if (puede && !esBodega) opciones.push([r.is_hidden ? 'Mostrar en la sucursal' : 'Ocultar en la sucursal', r.is_hidden ? 'mostrar' : 'ocultar']);
    if (esBodega && puedeCeroEnTodas) opciones.push(['0 en todas las sucursales', 'cero']);
    const destructivos = opciones.map((o, i) => (['cero1', 'desc', 'ocultar', 'cero'].includes(o[1]) ? i : -1)).filter((i) => i >= 0);
    ActionSheetIOS.showActionSheetWithOptions({
      title: r.product_name, options: [...opciones.map((o) => o[0]), 'Cancelar'],
      destructiveButtonIndex: destructivos, cancelButtonIndex: opciones.length,
    }, (i) => {
      const accion = opciones[i]?.[1];
      if (accion === 'hist') router.push({ pathname: '/minmax-historial', params });
      else if (accion === 'motivo') router.push({ pathname: '/minmax-motivo', params });
      else if (accion === 'regla') reglaDeDespacho(r);
      else if (accion === 'cero1') ponerEnCero(r);
      else if (accion === 'restaurar') restaurarUno(r);
      else if (accion === 'mostrar') mostrarUno(r);
      else if (accion === 'cero') router.push({ pathname: '/minmax-cero', params: { producto: params.producto, nombre: r.product_name, clase: r.draft_abc_class || r.abc_class || '', velocidad: String(r.daily_velocity ?? 0) } });
      else if (accion === 'pub') {
        Alert.alert('Publicar este borrador', `${r.product_name} pasa a ${r.draft_min ?? 0} · ${r.draft_max ?? 0} como Mín/Máx vigente de ${nombreDe(sala)}.`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Publicar', onPress: () => publicar([r.erp_product_id]) },
        ]);
      } else if (accion === 'desc') {
        Alert.alert('Descartar el borrador', `${r.product_name} vuelve a ${r.effective_min ?? 0} · ${r.effective_max ?? 0} y queda sin borrador.${extra ? ' El borrador no se puede recuperar.' : ''}`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Descartar', style: 'destructive', onPress: () => descartarUno(r) },
        ]);
      } else if (accion === 'ocultar') {
        Alert.alert('Ocultar en esta sucursal', `${r.product_name} deja de tener Mín/Máx en ${nombreDe(sala)} y no se le vuelve a calcular.`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Ocultar', style: 'destructive', onPress: () => ocultarUno(r) },
        ]);
      }
    });
  };

  // El CSV del portal (`csvDeMinMax`, núcleo); en Bodega lleva además el stock
  // neto de las salas y el proveedor principal, pedidos en tandas de 1000 ids.
  const exportar = async () => {
    trabajando('Armando el archivo…');
    try {
      const neto = {}; const proveedor = {};
      if (esBodega && visibles.length) {
        const ids = visibles.map((r) => r.erp_product_id);
        const tandas = []; for (let i = 0; i < ids.length; i += 1000) tandas.push(ids.slice(i, i + 1000));
        const [ns, sp] = await Promise.all([
          Promise.all(tandas.map((t) => fetchStockNetoPorSala({ p_product_ids: t }))),
          Promise.all(tandas.map((t) => fetchProveedorPrincipal({ p_product_ids: t }))),
        ]);
        ns.forEach((r) => (r.data ?? []).forEach((x) => { neto[x.erp_product_id] = x.net_stock; }));
        sp.forEach((r) => (r.data ?? []).forEach((x) => { proveedor[x.erp_product_id] = x.proveedor; }));
      }
      const { headers, filas: csv } = csvDeMinMax(visibles, nombreParaGuardar(sala), esBodega, neto, proveedor);
      cerrarProgreso();
      await compartirCsv({ headers, rows: csv, nombre: `minmax_${nombreParaGuardar(sala)}_${hoySV()}`, modulo: 'minmax', detalle: { sucursal: nombreParaGuardar(sala), sucursal_id: sala, bodega: esBodega } });
    } catch (e) { fallo('No se pudo exportar', mensajeAmigable(e)); }
  };

  const menuDeSala = () => {
    Haptics.selectionAsync().catch(() => {});
    const opciones = [];
    if (aDescartar.borradores) opciones.push([hayFiltro && idsFiltrados.length ? `Publicar lo filtrado (${idsFiltrados.length})` : `Publicar todo (${aDescartar.borradores})`, 'publicar']);
    // Sin recálculo, lo descartado no vuelve.
    if (aDescartar.total && !extra) opciones.push([`Descartar todo (${aDescartar.total})`, 'descartar']);
    if (!extra) opciones.push(['Recalcular la sucursal', 'recalcular']);
    if (todas && !extra) opciones.push(['Recalcular todas las sucursales', 'recalcularTodas']);
    if (hayFiltro && visibles.length && !esBodega) opciones.push([`Ocultar lo filtrado (${visibles.length})`, 'ocultarFiltrados']);
    if (estado === 'ocultos' && ocultos.size) opciones.push([`Restaurar ${ocultos.size} oculto${ocultos.size === 1 ? '' : 's'}`, 'restaurar']);
    if (todas) opciones.push(['Configuración y laboratorios', 'config']);
    opciones.push(['Matriz ABC·XYZ', 'matriz']);
    if (hasPermission('minmax_descargar')) opciones.push([`Exportar CSV (${visibles.length})`, 'csv']);
    const destructivos = opciones.map((o, i) => (['descartar', 'ocultarFiltrados'].includes(o[1]) ? i : -1)).filter((i) => i >= 0);
    ActionSheetIOS.showActionSheetWithOptions({
      title: nombreDe(sala), options: [...opciones.map((o) => o[0]), 'Cancelar'],
      destructiveButtonIndex: destructivos, cancelButtonIndex: opciones.length,
    }, (i) => {
      const accion = opciones[i]?.[1];
      if (accion === 'config') { router.push('/minmax-config'); return; }
      if (accion === 'csv') { exportar(); return; }
      if (accion === 'matriz') { router.push({ pathname: '/minmax-matriz', params: { sala: String(sala) } }); return; }
      if (accion === 'restaurar') { restaurarOcultos(); return; }
      if (accion === 'publicar') {
        const ids = hayFiltro && idsFiltrados.length ? idsFiltrados : null;
        Alert.alert('Publicar borradores', `${ids ? ids.length : aDescartar.borradores} borradores pasan a ser el Mín/Máx vigente de ${nombreDe(sala)}. Los que vienen de una solicitud aprobada no se tocan.`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Publicar', onPress: () => publicar(ids) },
        ]);
      } else if (accion === 'descartar') {
        Alert.alert('Descartar todo', `Se descartan ${aDescartar.borradores} borradores${aDescartar.sinDatos ? ` y ${aDescartar.sinDatos} productos sin ventas para calcular (vuelven solos)` : ''}. El Mín/Máx vigente no cambia.`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Descartar', style: 'destructive', onPress: descartarTodo },
        ]);
      } else if (accion === 'recalcular') {
        Alert.alert('Recalcular la sucursal', `Se calcula de nuevo el Mín/Máx de ${nombreDe(sala)} y queda como borrador para revisar.${aDescartar.borradores ? ' Primero hay que publicar o descartar los borradores que ya tiene.' : ''}`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Recalcular', onPress: recalcular },
        ]);
      } else if (accion === 'recalcularTodas') {
        Alert.alert('Recalcular todas las sucursales', 'Se generan nuevos borradores para todas las sucursales, de a una. Las que tienen borradores sin revisar se saltan. Bodega se arma sola al publicar.', [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Recalcular', onPress: recalcularTodas },
        ]);
      } else if (accion === 'ocultarFiltrados') {
        Alert.alert(`¿Ocultar ${visibles.length} producto${visibles.length !== 1 ? 's' : ''}?`, `Los productos filtrados en ${nombreDe(sala)} quedan ocultos y sin Mín/Máx. ${extra ? 'Puedes mostrarlos otra vez en el estado «Ocultos», pero su borrador no vuelve.' : 'Se revierte desde el estado «Ocultos».'}`, [
          { text: 'Cancelar', style: 'cancel' }, { text: 'Ocultar', style: 'destructive', onPress: ocultarFiltrados },
        ]);
      }
    });
  };

  // Las tarjetas de costo del portal (`CostCards` + `DraftCostCard`): en Bodega
  // no hay «útil» ni «excedente», y el techo es la suma de la red.
  const resumen = costo?.resumen;
  const borrador = costo?.borrador;
  const techo = (() => {
    if (!borrador) return null;
    const pubMax = Number(borrador.pub_max_cost ?? borrador.max_cost ?? 0);
    const effMax = Number(borrador.eff_max_cost ?? pubMax);
    const hay = Number(borrador.draft_count ?? 0) > 0;
    if (!pubMax && !effMax) return null;
    const delta = effMax - pubMax;
    return { valor: hay ? effMax : pubMax, apoyo: hay && Math.abs(delta) > 0.01 ? `Borrador ${delta >= 0 ? '+' : ''}${fmtMoney(delta)}` : 'Techo al Máx' };
  })();

  const encabezado = (
    <View style={{ gap: 12, paddingTop: 12, paddingBottom: 6 }}>
      <FiltrosActivos grupos={grupos} />
      {todas ? null : <Text style={{ color: colorSistema.texto2, fontSize: 14, marginHorizontal: 20 }}>{nombreDe(sala)}</Text>}
      {candado ? <View style={{ marginHorizontal: 16 }}><Aviso tono="cuidado" texto={`Mín/Máx está en mantenimiento${candado.locked_by_name ? ` (${candado.locked_by_name})` : ''}. Puedes mirar, pero no cambiar.`} /></View> : null}
      {extra ? <View style={{ marginHorizontal: 16 }}><Aviso tono="nota" texto="El Mín/Máx de esta sucursal no suma a Bodega ni se recalcula, y no se le generan pedidos." /></View> : null}
      {esBodega && filas ? (
        <View style={{ marginHorizontal: 16 }}>
          <Aviso tono={conteos.bodegaPendientes ? 'cuidado' : 'nota'} texto={`En Bodega, Mín/Máx = suma de las sucursales publicadas.${conteos.bodegaPendientes ? ` ${conteos.bodegaPendientes} pendiente${conteos.bodegaPendientes !== 1 ? 's' : ''} de que las sucursales publiquen.` : ''}`} />
        </View>
      ) : null}
      {filas ? (
        <FilaDeKpis fallo={error && !filas?.length}>
          <Kpi icono="FileText" rotulo="Borradores" valor={aDescartar.borradores.toLocaleString('es-SV')} color={MARCA.azulClaro}
            apoyo={aDescartar.sinDatos ? `${aDescartar.sinDatos} sin datos` : 'por revisar'} onPress={() => setVista(vista === 'borradores' ? 'todos' : 'borradores')} />
          <Kpi icono="AlertTriangle" rotulo="Sin existencia o baja" valor={alertas.toLocaleString('es-SV')} color={alertas ? MARCA.rojo : MARCA.verde}
            apoyo="productos" onPress={() => setAlerta(alerta === 'below_min' ? 'all' : 'below_min')} />
        </FilaDeKpis>
      ) : null}
      {resumen ? (
        <>
          <FilaDeKpis>
            <Kpi icono="DollarSign" rotulo="Inventario" valor={fmtMoney(Number(resumen.total_cost) || 0)} color={MARCA.azulClaro} apoyo="Existencia total" />
            <Kpi icono="Archive" rotulo="Sin movimiento" valor={fmtMoney(Number(resumen.dead_cost) || 0)} color={colorSistema.texto2} apoyo="Sin Mín/Máx" />
          </FilaDeKpis>
          {!esBodega || techo ? (
            <FilaDeKpis>
              {!esBodega ? <Kpi icono="TrendingUp" rotulo="Útil" valor={fmtMoney(Number(resumen.useful_cost) || 0)} color={MARCA.verde} apoyo="Bajo el Máx" /> : null}
              {!esBodega ? <Kpi icono="TrendingDown" rotulo="Excedente" valor={fmtMoney(Number(resumen.excess_cost) || 0)} color={MARCA.ambar} apoyo="Sobre el Máx" /> : null}
              {esBodega && techo ? <Kpi icono="Target" rotulo="Σ red al Máx" valor={fmtMoney(techo.valor)} color={MARCA.violetaClaro} apoyo={techo.apoyo} /> : null}
            </FilaDeKpis>
          ) : null}
          {!esBodega && techo ? (
            <FilaDeKpis>
              <Kpi icono="Target" rotulo="Catálogo al Máx" valor={fmtMoney(techo.valor)} color={MARCA.violetaClaro} apoyo={techo.apoyo} />
            </FilaDeKpis>
          ) : null}
        </>
      ) : null}
      {error ? <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={error} /></View> : null}
      {filas ? <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 20 }}>{`${visibles.length.toLocaleString('es-SV')} productos · mantén presionado uno para ver su historial${puede ? ', el motivo y sus acciones' : ''}`}</Text> : null}
    </View>
  );

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: todas ? `Mín/Máx · ${nombreDe(sala) ?? ''}` : 'Mín/Máx de la sucursal',
        headerSearchBarOptions: { placeholder: 'Producto o laboratorio', hideWhenScrolling: false, onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto('') },
      }} />
      <MenuDeFiltros grupos={grupos} extra={puede && filas ? { icono: 'ellipsis.circle', etiqueta: 'Acciones de la sucursal', onPress: ocupado ? () => {} : menuDeSala } : null} />
      <FijoArriba><Segmentos activa={vista} onCambiar={setVista} opciones={[{ id: 'todos', label: 'Todos' }, { id: 'borradores', label: 'Borradores' }, { id: 'cambios', label: 'Cambios' }]} /></FijoArriba>
      {filas == null ? <Cargando /> : (
        <FlatList data={visibles} keyExtractor={(r) => String(r.erp_product_id)} ListHeaderComponent={encabezado}
          contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag" initialNumToRender={20} windowSize={9}
          contentContainerStyle={{ paddingBottom: 48 }}
          refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}
          ListEmptyComponent={error ? null : <Vacio icono="Filtro" titulo="Ningún producto con este filtro" />}
          renderItem={({ item: r }) => (
            <Fila r={r} esBodega={esBodega} porAgregar={!!extra && esPorAgregar(r, porAgregar)} sinAlerta={!!extra} todoEnBorrador={todoEnBorrador}
              onAbrir={() => { Haptics.selectionAsync().catch(() => {}); router.push({ pathname: '/minmax-producto', params: { producto: String(r.erp_product_id), nombre: r.product_name } }); }}
              onMantener={() => menuDeFila(r)} />
          )} />
      )}
    </>
  );
}
