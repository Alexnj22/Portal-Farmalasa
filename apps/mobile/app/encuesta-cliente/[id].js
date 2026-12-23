// Una encuesta a clientes, NATIVO — sus resultados (`ResultadosEncuesta`): el
// NPS con su lectura, cuántos respondieron y por qué canal, promotores contra
// detractores, el puntaje de cada tema y el NPS de cada sucursal; y los
// comentarios abiertos más recientes. Antes de publicarse dice en qué estado
// está y qué sigue.
//
// Todo se cuenta en la base (`encuesta_cliente_resultados`) y la lectura del
// NPS sale del núcleo (`lecturaNps`), lo mismo del portal.
//
// Además, las acciones del ciclo (`CicloDeEncuesta`: enviar a revisión,
// aprobar, devolver, publicar, cerrar, nueva versión, archivar), lo que falta
// para enviarla, el comentario de la última devolución, la pregunta por
// pregunta con barras y el historial con quién hizo cada paso.
//
// También, como el portal: los resultados de UNA sucursal, el CSV de todas
// las respuestas, el resumen de los comentarios con IA (guardado para todos;
// se rehace sólo cuando entran comentarios nuevos), las rondas de la encuesta,
// y los accesos a Ajustes (`ajustes`) y al Avance con sus enlaces (`avance`).
// Y la lectura de Saly (`componentes/encuestas/LecturaDeSaly`) y dónde se
// hizo en campo, con su mapa (`componentes/encuestas/UbicacionesDeCampo`).
//
// Filtros (2026-11-20, gemelo del portal): sucursal, período, quién
// entrevistó y zona en el menú de filtros; una respuesta, tocándola en la
// gráfica. Los aplica la base (`encuesta_cliente_filtra`) para los
// resultados, los comentarios y el CSV. La lectura de Saly y el resumen son
// de la sucursal entera: con otro filtro puesto, no se rehacen.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import Indicador from '../../componentes/Indicador';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
  fetchComentarios, fetchEncuesta, fetchEventos, fetchLectura, fetchPersonas, fetchProblemas, fetchRespuestasParaExportar, fetchResultados, fetchResumen, fetchRondas,
  fetchUbicaciones, guardarLectura, guardarResumen, fetchAvance,
} from '@nucleo/data/encuestasClientes';
import { preguntarASaly } from '@nucleo/data/ia';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { hora12 } from '@nucleo/utils/hora';
import {
  CAMPO, archivoDeEncuesta, estadoDe, estadoDelResumen, lecturaNps, loteParaResumir, resumenDeCierre, tablaDeRespuestas,
  filtrosParaLaBase, metaDelFiltro, PERIODOS, rangoDePeriodo, porcionesDe, preguntasEnOrden,
} from '@nucleo/utils/encuestasClientes';
import { formatPct } from '@nucleo/utils/formatNumber';
import { fechaTexto } from '@nucleo/utils/fecha';
import Segmentos from '../../componentes/Segmentos';
import { FiltrosActivos, MenuDeFiltros } from '../../componentes/Filtros';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { Aviso, BotonGrande, Dato, Seccion, Cargando, Vacio } from '../../componentes/formulario/Piezas';
import { Pildora } from '../../componentes/avisos/Piezas';
import Kpi, { FilaDeKpis } from '../../componentes/inicio/Kpi';
import Vidrio from '../../componentes/Vidrio';
import { MARCA } from '../../componentes/inicio/marca';
import { colorDeVariante } from '../../componentes/colorDeVariante';
import CicloDeEncuesta from '../../componentes/encuestas/Ciclo';
import PreguntaPorPregunta from '../../componentes/encuestas/Distribucion';
import { compartirCsv } from '../../componentes/fiscal/csv';
import { fallo, trabajando, cerrarProgreso } from '../../componentes/Progreso';
import Tocable from '../../componentes/Tocable';
import LecturaDeSaly from '../../componentes/encuestas/LecturaDeSaly';
import UbicacionesDeCampo from '../../componentes/encuestas/UbicacionesDeCampo';
import { paqueteParaSaly } from '@nucleo/utils/encuestasLectura';

const EVENTO = {
  creada: 'creó la encuesta', enviada: 'la envió a revisión', aprobada: 'la aprobó', rechazada: 'la devolvió con cambios',
  publicada: 'la publicó', cerrada: 'la cerró', archivada: 'la archivó', duplicada: 'la creó como copia',
};

const CANAL = { qr: 'QR', kiosco: 'tablet', entrevista: 'entrevista' };

export default function EncuestaCliente() {
  const { id } = useLocalSearchParams();
  const [encuesta, setEncuesta] = useState(null);
  const [datos, setDatos] = useState(null);
  const [comentarios, setComentarios] = useState(null);
  const [vista, setVista] = useState('resultados');
  const [error, setError] = useState(null);

  const [sala, setSala] = useState(null);
  const [periodo, setPeriodo] = useState('todo');
  const [entrevistador, setEntrevistador] = useState('');
  const [zona, setZona] = useState('');
  const [respuesta, setRespuesta] = useState(null); // { pregunta, valor }
  const [avance, setAvance] = useState(null);
  const [rondas, setRondas] = useState([]);
  const [resumen, setResumen] = useState(null);
  const [resumiendo, setResumiendo] = useState(false);
  const [lecturaSaly, setLecturaSaly] = useState(null);
  const [leyendo, setLeyendo] = useState(false);
  const [problemas, setProblemas] = useState([]);
  const [eventos, setEventos] = useState([]);
  const [personas, setPersonas] = useState({});

  const clave = JSON.stringify(filtrosParaLaBase({ ...rangoDePeriodo(periodo), entrevistador, zona, ...(respuesta || {}) }));
  const filtros = useMemo(() => JSON.parse(clave), [clave]);
  const conFiltros = !!filtros;
  // Sólo pinta la última carga pedida: al cambiar rápido de filtro, una
  // respuesta lenta de la anterior no queda bajo el filtro nuevo.
  const vigente = useRef(0);
  const cargar = useCallback(() => {
    const n = (vigente.current += 1);
    fetchEncuesta(id).then((e) => {
      setEncuesta(e || false);
      if (e && ['publicada', 'cerrada', 'archivada'].includes(e.estado)) {
        fetchResultados(id, sala, filtros).then((d) => { if (n === vigente.current) setDatos(d); })
          .catch((x) => setError(mensajeAmigable(x, 'No se pudieron cargar los resultados.')));
        fetchComentarios(id, sala, filtros).then((c) => { if (n === vigente.current) setComentarios(c); }).catch(() => setComentarios([]));
        fetchAvance(id).then(setAvance).catch(() => setAvance(null));
        fetchRondas(id).then(setRondas).catch(() => setRondas([]));
        fetchResumen(id, sala).then(setResumen).catch(() => setResumen(null));
        fetchLectura(id, sala).then(setLecturaSaly).catch(() => setLecturaSaly(null));
      }
      if (e?.estado === 'borrador') fetchProblemas(id).then(setProblemas).catch(() => setProblemas([]));
      fetchEventos(id).then(async (ev) => {
        setEventos(ev || []);
        try { setPersonas(await fetchPersonas((ev || []).map((x) => x.autor_id))); } catch { /* el historial se pinta sin caras */ }
      }).catch(() => setEventos([]));
    }).catch((x) => { setError(mensajeAmigable(x, 'No se pudo cargar la encuesta.')); setEncuesta(false); });
  }, [id, sala, filtros]);
  useEffect(() => { cargar(); }, [cargar]);
  // Al volver de diseñar las preguntas, «Falta para enviarla» se relee.
  const primera = useRef(true);
  useFocusEffect(useCallback(() => {
    if (primera.current) { primera.current = false; return; }
    cargar();
  }, [cargar]));

  // Tras una acción: la copia nueva se abre; si no, se relee ésta.
  const hecho = (r) => {
    if (typeof r === 'string' && r !== String(id)) { router.replace({ pathname: '/encuesta-cliente/[id]', params: { id: r } }); return; }
    // El estado que devuelve la base se pinta ya, como en el portal; la relectura completa el resto.
    if (typeof r?.estado === 'string') setEncuesta((e) => (e ? { ...e, estado: r.estado } : e));
    cargar();
  };
  const devuelta = encuesta?.estado === 'borrador' ? eventos.find((e) => e.tipo === 'rechazada' || e.tipo === 'enviada') : null;

  // ── Resultados de una sucursal, CSV y resumen con IA (como el portal) ──
  // Las opciones de cada filtro vienen contadas sobre TODA la encuesta.
  const opciones = datos?.filtros;
  const salasConRespuestas = opciones?.sucursales || [];
  const cambiar = (fn) => (v) => { setDatos(null); fn(v); };
  const numeroDe = useMemo(() => Object.fromEntries(preguntasEnOrden(encuesta?.cuestionario).map((q) => [q.id, q.numero])), [encuesta?.cuestionario]);
  const preguntaDe = datos?.por_pregunta?.find((q) => q.id === respuesta?.pregunta);
  const textoDeRespuesta = preguntaDe ? porcionesDe(preguntaDe).find((c) => c.clave === respuesta.valor)?.label : null;
  const grupos = [
    { id: 'sala', titulo: 'Sucursal', activa: sala == null ? '' : String(sala), porDefecto: '', onCambiar: cambiar((v) => setSala(v ? Number(v) : null)),
      opciones: [{ id: '', label: 'Todas' }, ...salasConRespuestas.map((x) => ({ id: String(x.branch_id), label: x.nombre }))] },
    { id: 'periodo', titulo: 'Fecha', activa: periodo, porDefecto: 'todo', onCambiar: cambiar(setPeriodo),
      opciones: PERIODOS.map((x) => ({ id: x.id, label: x.label })) },
    { id: 'entrevistador', titulo: 'Quién entrevistó', activa: entrevistador, porDefecto: '', onCambiar: cambiar(setEntrevistador),
      opciones: (opciones?.entrevistadores || []).length > 1
        ? [{ id: '', label: 'Todos' }, ...opciones.entrevistadores.map((x) => ({ id: x.id, label: `${shortEmployeeName(x.nombre)} (${x.respuestas})` }))] : [] },
    { id: 'zona', titulo: 'Zona', activa: zona, porDefecto: '', onCambiar: cambiar(setZona),
      opciones: (opciones?.zonas || []).length ? [{ id: '', label: 'Todas' }, ...opciones.zonas.map((x) => ({ id: x.id, label: `${x.nombre} (${x.respuestas})` }))] : [] },
    // La respuesta se elige tocándola en la gráfica: una sola opción, así que
    // no sale en el menú, sólo como ficha para quitarla.
    { id: 'respuesta', titulo: 'Respuesta', activa: respuesta ? 'si' : '', porDefecto: '', onCambiar: cambiar(() => setRespuesta(null)),
      opciones: respuesta ? [{ id: 'si', label: textoDeRespuesta ? `«${textoDeRespuesta}»` : 'Una respuesta' }] : [] },
  ];
  const filtrarPorRespuesta = (pregunta, valor) => { setDatos(null); setRespuesta(valor == null ? null : { pregunta, valor }); };
  const meta = encuesta ? metaDelFiltro(encuesta, avance, { branchId: sala, zona }) : null;
  const exportar = async () => {
    trabajando('Armando el archivo…');
    try {
      // Lo mismo que se ve: la base aplica la sucursal y los filtros.
      const filas = await fetchRespuestasParaExportar(encuesta.id, sala, filtros);
      const { headers, rows } = tablaDeRespuestas(encuesta.cuestionario, filas,
        { fechaHora: (f) => `${fechaTexto(f, { day: '2-digit', month: '2-digit', year: 'numeric' })} ${hora12(f)}` });
      cerrarProgreso();
      const nombre = [encuesta.nombre, sala != null ? nombreDelFiltro : null, conFiltros ? 'filtrado' : null].filter(Boolean).join('-');
      await compartirCsv({ headers, rows, nombre: archivoDeEncuesta(nombre), modulo: 'encuestas_clientes' });
    } catch (e) { fallo('No se pudo exportar', mensajeAmigable(e, 'Intenta de nuevo.')); }
  };
  const resumir = async () => {
    setResumiendo(true); trabajando('Resumiendo con IA…');
    try {
      const { data, error: e } = await preguntarASaly({ action: 'analyze-customer-survey', payload: { encuesta: encuesta.nombre, comments: loteParaResumir(comentarios) } });
      if (e) throw e;
      if (!data?.aiSummary) throw new Error('La IA no devolvió un resumen.');
      await guardarResumen(encuesta.id, sala, data.aiSummary, comentarios[0]?.created_at);
      setResumen(await fetchResumen(encuesta.id, sala));
      cerrarProgreso();
    } catch (e) { fallo('No se pudo resumir', mensajeAmigable(e, 'Intenta de nuevo.')); }
    setResumiendo(false);
  };
  const estResumen = estadoDelResumen(resumen);

  // La LECTURA de Saly (como el portal, 2026-11-07): los números ya contados
  // más los cruces entre preguntas (núcleo, `paqueteParaSaly`), y ella dice qué
  // significan y qué hacer. Se guarda y todos ven la misma.
  const nombreDelFiltro = sala == null ? 'todas las sucursales'
    : (salasConRespuestas.find((x) => Number(x.branch_id) === sala)?.nombre || 'esta sucursal');
  const leerResultados = async () => {
    setLeyendo(true);
    try {
      const enCampo = sala === CAMPO;
      const [filas, ubic] = await Promise.all([
        fetchRespuestasParaExportar(encuesta.id, sala),
        (sala == null || enCampo) && (datos?.por_canal?.campo || 0) > 0 ? fetchUbicaciones(encuesta.id).catch(() => null) : null,
      ]);
      const paquete = paqueteParaSaly({
        encuesta, datos, filas, comentarios: comentarios || [], lugares: ubic?.por_lugar || [], filtro: sala != null ? nombreDelFiltro : null,
      });
      const { data, error: e } = await preguntarASaly({ action: 'analyze-customer-survey-results', payload: { datos: paquete } });
      if (e) throw e;
      if (!data?.aiSummary) throw new Error('Salvi no devolvió la lectura.');
      await guardarLectura(encuesta.id, sala, data.aiSummary, filas.length);
      setLecturaSaly(await fetchLectura(encuesta.id, sala));
    } catch (e) { fallo('Salvi no pudo leer los resultados', mensajeAmigable(e, 'Intenta de nuevo.')); }
    setLeyendo(false);
  };

  const est = encuesta ? estadoDe(encuesta.estado) : null;
  const nps = datos?.nps;
  const lectura = nps ? lecturaNps(nps.puntaje) : null;
  const pct = (n) => (nps?.respuestas ? (n / nps.respuestas) * 100 : 0);

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: encuesta?.nombre ?? 'Encuesta', headerLargeTitle: false }} />
      <MenuDeFiltros grupos={grupos} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 12, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic">
        {encuesta == null ? <Cargando /> : !encuesta ? (
          <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={error || 'Esa encuesta no existe o no tienes acceso.'} /></View>
        ) : (
          <>
            <View style={{ marginHorizontal: 20, gap: 6 }}>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                <Pildora texto={est.label} color={colorDeVariante(est.variant)} />
                {encuesta.version > 1 ? <Pildora texto={`v${encuesta.version}`} color={MARCA.violeta} /> : null}
              </View>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${resumenDeCierre(encuesta, encuesta.sucursales || [], fechaTexto)}. ${est.texto}`}</Text>
            </View>
            {error ? <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={error} /></View> : null}
            {devuelta?.tipo === 'rechazada' && devuelta.comentario ? (
              <View style={{ marginHorizontal: 16 }}>
                <Aviso tono="cuidado" texto={`Devuelta por ${personas[devuelta.autor_id]?.name ? shortEmployeeName(personas[devuelta.autor_id].name) : 'gerencia'}: ${devuelta.comentario}`} />
              </View>
            ) : null}
            {encuesta.estado === 'borrador' && problemas.length ? (
              <View style={{ marginHorizontal: 16 }}>
                <Seccion titulo="Falta para enviarla">
                  {problemas.map((p) => <Text key={p} style={{ color: colorSistema.texto, fontSize: 14 }}>{`• ${p}`}</Text>)}
                </Seccion>
              </View>
            ) : null}
            <View style={{ marginHorizontal: 16, gap: 8 }}>
              <BotonGrande texto={encuesta.estado === 'borrador' ? 'Diseñar las preguntas' : 'Ver las preguntas'} borde color={MARCA.azulClaro}
                onPress={() => router.push({ pathname: '/encuesta-cliente/disenar', params: { id: String(encuesta.id) } })} />
              <BotonGrande texto="Vista previa: así la ve el cliente" borde color={MARCA.azulClaro}
                onPress={() => router.push({ pathname: '/encuesta-cliente/vista', params: { id: String(encuesta.id) } })} />
              <BotonGrande texto={encuesta.estado === 'borrador' ? 'Ajustes: canales, sucursales, fechas e incentivo' : 'Ver los ajustes'} borde color={MARCA.azulClaro}
                onPress={() => router.push({ pathname: '/encuesta-cliente/ajustes', params: { id: String(encuesta.id) } })} />
              {['publicada', 'cerrada'].includes(encuesta.estado) ? (
                <BotonGrande texto="Avance, enlaces e incentivos" borde color={MARCA.azulClaro}
                  onPress={() => router.push({ pathname: '/encuesta-cliente/avance', params: { id: String(encuesta.id) } })} />
              ) : null}
            </View>
            <CicloDeEncuesta encuesta={encuesta} sinProblemas={!problemas.length} onHecho={hecho} />
            {!['publicada', 'cerrada', 'archivada'].includes(encuesta.estado) ? (
              <View style={{ marginHorizontal: 16 }}><Aviso texto="Los resultados aparecen cuando la encuesta se publica y empieza a recibir respuestas." /></View>
            ) : !datos && !error ? <Cargando /> : datos && !datos.total ? (
              <>
                <FiltrosActivos grupos={grupos} />
                <Vacio titulo={conFiltros || sala != null ? 'No hay respuestas con estos filtros.' : 'Todavía no hay respuestas.'} />
              </>
            ) : datos ? (
              <>
                <FiltrosActivos grupos={grupos} />
                <View style={{ marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                  <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 13 }}>
                    {conFiltros || sala != null ? `Viendo ${datos.total} de ${datos.total_encuesta} respuestas.` : ''}
                  </Text>
                  <Tocable onPress={exportar} hitSlop={8} style={{ minHeight: 36, justifyContent: 'center' }}>
                    <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600' }}>{conFiltros || sala != null ? 'Exportar lo filtrado' : 'Exportar CSV'}</Text>
                  </Tocable>
                </View>
                {/* seccion-en-linea: paneles de una ficha de detalle, debajo de su encabezado (como un perfil del iPhone); fijos arriba quedarían antes del nombre (2026-11-12) */}
                <Segmentos activa={vista} onCambiar={setVista} opciones={[{ id: 'resultados', label: 'Resultados' }, { id: 'comentarios', label: 'Comentarios' }]} />
                {vista === 'resultados' ? (
                  <>
                    <FilaDeKpis>
                      <Kpi icono="Users" rotulo="Respuestas" valor={String(datos.total)} color={MARCA.azul}
                        apoyo={conFiltros || sala != null ? `de ${datos.total_encuesta} en total` : Object.entries(datos.por_canal || {}).map(([c, n]) => `${n} ${CANAL[c] ?? c}`).join(' · ')} />
                      {meta?.meta ? (
                        <Kpi icono="Target" rotulo="Meta" valor={formatPct(Math.min(100, (meta.respuestas / meta.meta) * 100), { decimales: 0 })}
                          color={meta.respuestas >= meta.meta ? MARCA.verde : MARCA.azulClaro} apoyo={`${meta.respuestas} de ${meta.meta}`} />
                      ) : null}
                    </FilaDeKpis>
                    <FilaDeKpis>
                      {nps.respuestas > 0 ? (
                        <Kpi icono="Gauge" rotulo="NPS" valor={String(nps.puntaje ?? '—')} color={colorDeVariante(lectura.variant)} apoyo={lectura.label} />
                      ) : null}
                      <Kpi icono="MessageSquareText" rotulo="Con comentario" valor={String(datos.con_texto ?? 0)} color={MARCA.violeta}
                        apoyo={datos.total ? `${formatPct(((datos.con_texto ?? 0) / datos.total) * 100, { decimales: 0 })} escribió algo` : ''} />
                    </FilaDeKpis>
                    {conFiltros ? (
                      <View style={{ marginHorizontal: 16 }}><Aviso texto={`La lectura de Salvi es de ${nombreDelFiltro}. Quita los filtros para verla.`} /></View>
                    ) : (
                      <LecturaDeSaly lectura={lecturaSaly} nombre={nombreDelFiltro} leyendo={leyendo} onActualizar={leerResultados} />
                    )}
                    {nps.respuestas > 0 ? (
                      <Seccion alBorde titulo="Recomendación">
                        <View style={{ flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden', backgroundColor: colorSistema.separador }}>
                          <View style={{ width: `${pct(nps.promotores)}%`, backgroundColor: MARCA.verde }} />
                          <View style={{ width: `${pct(nps.pasivos)}%`, backgroundColor: MARCA.ambar }} />
                          <View style={{ width: `${pct(nps.detractores)}%`, backgroundColor: MARCA.rojo }} />
                        </View>
                        <Dato rotulo="Promotores (9-10)" valor={`${nps.promotores} · ${formatPct(pct(nps.promotores), { decimales: 0 })}`} />
                        <Dato rotulo="Pasivos (7-8)" valor={`${nps.pasivos} · ${formatPct(pct(nps.pasivos), { decimales: 0 })}`} />
                        <Dato rotulo="Detractores (0-6)" valor={`${nps.detractores} · ${formatPct(pct(nps.detractores), { decimales: 0 })}`} />
                      </Seccion>
                    ) : null}
                    {datos.por_dimension?.length ? (
                      <Seccion alBorde titulo="Por tema (0 a 100)">
                        {datos.por_dimension.map((d, i) => (
                          <View key={d.clave} style={{ gap: 4, paddingTop: i ? 8 : 0 }}>
                            <View style={{ flexDirection: 'row' }}>
                              <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 14 }}>{d.nombre}</Text>
                              <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '700' }}>{d.puntaje ?? '—'}</Text>
                            </View>
                            <View style={{ height: 6, borderRadius: 3, backgroundColor: colorSistema.separador, overflow: 'hidden' }}>
                              <View style={{ width: `${Math.max(0, Math.min(100, d.puntaje || 0))}%`, height: 6, backgroundColor: MARCA.azulClaro }} />
                            </View>
                            <Text style={{ color: colorSistema.texto2, fontSize: 11 }}>{`${d.respuestas} respuesta(s)`}</Text>
                          </View>
                        ))}
                      </Seccion>
                    ) : null}
                    {datos.por_sucursal?.length > 1 && datos.por_sucursal.some((s) => s.nps != null) ? (
                      <Seccion alBorde titulo="NPS por sucursal">
                        {datos.por_sucursal.map((s, i) => (
                          <View key={s.branch_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: i ? 8 : 0 }}>
                            <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 14 }}>{s.nombre}</Text>
                            <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{`${s.respuestas} resp.`}</Text>
                            <Pildora texto={String(s.nps ?? '—')} color={colorDeVariante(lecturaNps(s.nps).variant)} />
                          </View>
                        ))}
                      </Seccion>
                    ) : null}
                    {(sala == null || sala === CAMPO) && (datos.por_canal?.campo || 0) > 0 ? (
                      <UbicacionesDeCampo encuestaId={encuesta.id} zonas={encuesta.zonas_campo} />
                    ) : null}
                    {datos.por_pregunta?.some((p) => p.tipo !== 'texto') ? (
                      <Seccion alBorde titulo="Pregunta por pregunta">
                        <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>Toca una respuesta para ver sólo a quienes la eligieron.</Text>
                        <PreguntaPorPregunta preguntas={datos.por_pregunta} numeroDe={numeroDe} filtro={filtros} onFiltrar={filtrarPorRespuesta} />
                      </Seccion>
                    ) : null}
                  </>
                ) : (
                  <View style={{ marginHorizontal: 16, gap: 8 }}>
                    {comentarios?.length >= 3 ? (
                      <Vidrio radio={16}>
                        <View style={{ padding: 12, gap: 6 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                            <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>Resumen de los comentarios</Text>
                            <Tocable disabled={!estResumen.puede || resumiendo || conFiltros} onPress={resumir} hitSlop={8} style={{ minHeight: 36, justifyContent: 'center', opacity: !estResumen.puede || resumiendo || conFiltros ? 0.45 : 1 }}>
                              <Text style={{ color: MARCA.violetaClaro, fontSize: 14, fontWeight: '700' }}>{resumiendo ? 'Resumiendo…' : estResumen.boton}</Text>
                            </Tocable>
                          </View>
                          {conFiltros ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>Quita los filtros para resumir.</Text> : null}
                          {estResumen.ayuda ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{estResumen.ayuda}</Text> : null}
                          {resumen?.texto ? (
                            <>
                              <Text style={{ color: colorSistema.texto, fontSize: 14 }}>{String(resumen.texto).replace(/\*\*/g, '')}</Text>
                              <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>
                                {`Resumen de ${resumen.comentarios_n} comentario(s) · ${fechaTexto(resumen.generado_at, { day: 'numeric', month: 'short' })} ${hora12(resumen.generado_at)}${resumen.nuevos > 0 ? ` · ${resumen.nuevos} nuevo(s) desde entonces` : ''}`}
                              </Text>
                            </>
                          ) : null}
                        </View>
                      </Vidrio>
                    ) : null}
                    {comentarios == null ? <Indicador /> : comentarios.length ? comentarios.slice(0, 100).map((c, i) => (
                      <Vidrio key={c.id ?? i} radio={16}>
                        <View style={{ padding: 12, gap: 4 }}>
                          <Text style={{ color: colorSistema.texto, fontSize: 15 }}>{c.texto ?? ''}</Text>
                          <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{[c.pregunta, c.sucursal, c.nps != null ? `NPS ${c.nps}` : null, c.created_at ? fechaTexto(String(c.created_at).slice(0, 10), { day: 'numeric', month: 'short' }) : null].filter(Boolean).join(' · ')}</Text>
                        </View>
                      </Vidrio>
                    )) : <Aviso texto="Nadie dejó comentarios." />}
                  </View>
                )}
              </>
            ) : null}
            {rondas.length > 1 ? (
              <View style={{ marginHorizontal: 16 }}>
                <Seccion titulo="Rondas de esta encuesta">
                  {rondas.map((r, i) => (
                    <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: i ? 8 : 0 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: r.id === encuesta.id ? '700' : '400' }}>{`v${r.version} · ${r.nombre}`}</Text>
                        <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{[r.fecha_inicio ? fechaTexto(r.fecha_inicio, { day: 'numeric', month: 'short', year: 'numeric' }) : null, estadoDe(r.estado).label, `${r.respuestas} resp.`].filter(Boolean).join(' · ')}</Text>
                      </View>
                      <Pildora texto={`NPS ${r.nps ?? '—'}`} color={colorDeVariante(lecturaNps(r.nps).variant)} />
                    </View>
                  ))}
                </Seccion>
              </View>
            ) : null}
            {eventos.length ? (
              <View style={{ marginHorizontal: 16 }}>
                <Seccion titulo="Historial">
                  {eventos.map((e, i) => {
                    const quien = personas[e.autor_id];
                    return (
                      <View key={e.id ?? i} style={{ gap: 2, paddingTop: i ? 8 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                        <Text style={{ color: colorSistema.texto, fontSize: 14 }}>
                          <Text style={{ fontWeight: '700' }}>{quien?.name ? shortEmployeeName(quien.name) : 'Sistema'}</Text>{` ${EVENTO[e.tipo] || e.tipo}`}
                        </Text>
                        {e.comentario ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`«${e.comentario}»`}</Text> : null}
                        <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{`${fechaTexto(e.created_at, { day: 'numeric', month: 'short', year: 'numeric' })} · ${hora12(e.created_at)}`}</Text>
                      </View>
                    );
                  })}
                </Seccion>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </>
  );
}
