// Mis documentos, NATIVO — «Mis documentos» del portal
// (`EmployeeDocumentsView`): los papeles de mi expediente y los que viajan con
// mis solicitudes (incapacidades, constancias, permisos), en una sola lista.
// La lista, las pestañas y el filtro salen del núcleo (`misDocumentos`), los
// mismos del portal. Tocar uno lo abre con una URL firmada al momento
// (`openStoredFile`): los buckets son privados y una firmada guardada vence.
//
// Como el portal, cada ficha trae sus datos —vigencia o período, días,
// guardado o solicitado, emitido, vence, versiones anteriores
// (`datosDelDocumento`)— y si vence pronto, el vencimiento ocupa el lugar del
// estado. En el menú: estado y período; el período trae los atajos del portal
// (este mes, mes anterior, 3 y 6 meses) y «Elegir fechas…», que abre el desde
// y el hasta para mirar cualquier tramo del pasado. Debajo de la nota de quien
// pidió va la RESPUESTA de quien resolvió (`approver_note`): en un rechazo es lo
// único que hay para leer.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { Stack, useLocalSearchParams, useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCambiosPorContestar } from '@nucleo/hooks/useCambiosPorContestar';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { fetchOwnApprovalRequests } from '@nucleo/data/employeeSelfService';
import {
  datosDelDocumento, documentosDelExpediente, ESTADO_DOC, filtrarDocumentos, pestanasDeDocumentos, ROTULO_CONSTANCIA, ROTULO_TIPO_DOC, solicitudesConDocumento,
} from '@nucleo/utils/misDocumentos';
import { grupoDeCategoria, nombreDelIconoDeCategoria } from '@nucleo/utils/documentosDelExpediente';
import { getExpiryBadge } from '@nucleo/utils/documentExpiry';
import { openStoredFile } from '@nucleo/utils/storageFiles';
import { correrMes, fechaTexto, hoySV, mesSV, rangoDelMes, sumarDias } from '@nucleo/utils/fecha';
import Fecha from '../componentes/formulario/Fecha';
import MisSolicitudes from '../componentes/personas/MisSolicitudes';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Pildora } from '../componentes/avisos/Piezas';
import { Chip } from '../componentes/inicio/Widget';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';
import { fallo } from '../componentes/Progreso';
import { Aviso, BotonGrande, Cargando, Vacio } from '../componentes/formulario/Piezas';
import { MAYUSCULAS } from '../tema/mayusculas';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
// Un día de calendario (`issue_date`) se lee tal cual; un instante (`created_at`)
// en la hora de El Salvador — cortarlo a 10 caracteres daba el día UTC.
const fecha = (f) => (f ? fechaTexto(String(f).length > 10 ? f : String(f).slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' }) : null);
const ICONO_TIPO = { DISABILITY: ['Stethoscope', MARCA.rojo], get CERTIFICATE() { return ['FileCheck', MARCA.azulClaro]; }, VACATION: ['Palmtree', MARCA.verde],
  PERMIT: ['FileText', MARCA.ambar], SHIFT_CHANGE: ['RefreshCw', MARCA.violeta], get EXPEDIENTE() { return ['FolderOpen', MARCA.azul]; } };
const COLOR_ESTADO = { get EN_EXPEDIENTE() { return MARCA.azul; }, APPROVED: MARCA.verde, PENDING: MARCA.ambar, REJECTED: MARCA.rojo, get CANCELLED() { return colorSistema.texto2; } };
const COLOR_VENCE = { danger: MARCA.rojo, warning: MARCA.ambar };

// El período elegido como [desde, hasta] (AAAA-MM-DD, '' = sin tope).
function rangoDelPeriodo(periodo, libreDesde, libreHasta) {
  if (periodo === 'todo') return ['', ''];
  if (periodo === 'mes') return rangoDelMes(mesSV());
  if (periodo === 'anterior') return rangoDelMes(correrMes(mesSV(), -1));
  if (periodo === 'libre') return [libreDesde || '', libreHasta || ''];
  return [sumarDias(hoySV(), -Number(periodo)), ''];
}

export default function MisDocumentos() {
  const { user } = useAuth();
  const empleados = useStaffStore((s) => s.employees);
  const fetchRequests = useStaffStore((s) => s.fetchRequests);
  const { cuantos: porContestar, contar } = useCambiosPorContestar(user?.id);
  // Al volver de contestar una, el número ya cambió.
  useFocusEffect(useCallback(() => { contar(); }, [contar]));
  const [solicitudes, setSolicitudes] = useState(null);
  const [sinLeer, setSinLeer] = useState(false);
  const { tab } = useLocalSearchParams();
  const [pestana, setPestana] = useState(tab === 'SOLICITUDES' ? 'SOLICITUDES' : 'ALL');
  const [texto, setTexto] = useState('');
  const [estado, setEstado] = useState('');
  const [periodo, setPeriodo] = useState('todo');
  const [libreDesde, setLibreDesde] = useState(() => sumarDias(hoySV(), -30));
  const [libreHasta, setLibreHasta] = useState(() => hoySV());
  const [recargando, setRecargando] = useState(false);

  const cargar = useCallback(async () => {
    if (!user?.id) return;
    const filas = await fetchOwnApprovalRequests(user.id).catch(() => null);
    setSinLeer(filas === null);
    setSolicitudes((antes) => (filas === null ? antes ?? [] : solicitudesConDocumento(filas)));
  }, [user?.id]);
  useEffect(() => { cargar(); }, [cargar]);

  const yo = (empleados || []).find((e) => String(e.id) === String(user?.id));
  const todos = useMemo(() => [...documentosDelExpediente(yo), ...(solicitudes || [])], [yo, solicitudes]);
  const pestanas = useMemo(() => pestanasDeDocumentos(todos, porContestar), [todos, porContestar]);
  const activa = pestanas.some((t) => t.key === pestana) ? pestana : 'ALL';
  const enSolicitudes = activa === 'SOLICITUDES';
  const [desde, hasta] = rangoDelPeriodo(periodo, libreDesde, libreHasta);
  const visibles = useMemo(() => filtrarDocumentos(todos, { pestana: activa, busqueda: texto, estado, desde, hasta }), [todos, activa, texto, estado, desde, hasta]);
  const grupos = [
    { id: 'estado', titulo: 'Estado', activa: estado, porDefecto: '', onCambiar: setEstado,
      opciones: [{ id: '', label: 'Todos' }, ...Object.entries(ESTADO_DOC).map(([k, v]) => ({ id: k, label: v }))] },
    { id: 'periodo', titulo: 'Período', activa: periodo, porDefecto: 'todo', onCambiar: setPeriodo,
      opciones: [{ id: 'todo', label: 'Todo' }, { id: 'mes', label: 'Este mes' }, { id: 'anterior', label: 'Mes anterior' },
        { id: '90', label: 'Últimos 3 meses' }, { id: '180', label: 'Últimos 6 meses' }, { id: '365', label: 'Último año' },
        { id: 'libre', label: periodo === 'libre' ? `${fecha(libreDesde)} – ${fecha(libreHasta)}` : 'Elegir fechas…' }] },
  ];

  const abrir = async (d) => {
    if (!d.meta?.docUrl) return;
    Haptics.selectionAsync().catch(() => {});
    try { await openStoredFile(d.meta.docUrl); } catch (e) { fallo('No se pudo abrir el documento', mensajeAmigable(e)); }
  };

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Mis documentos',
        headerSearchBarOptions: enSolicitudes ? undefined : {
          placeholder: 'Buscar un documento', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto(''),
        },
      }} />
      {enSolicitudes ? null : <MenuDeFiltros grupos={grupos} />}
      {/* Fijo arriba al desplazar (2026-11-11). */}
      {pestanas.length > 1 ? (
        <FijoArriba>
          <Segmentos activa={activa} onCambiar={setPestana}
            opciones={pestanas.map((t) => ({ id: t.key, label: `${t.label.replace('Del expediente', 'Expediente')}${t.key === 'SOLICITUDES' && t.cuenta ? ` (${t.cuenta})` : ''}` }))} />
        </FijoArriba>
      ) : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 12, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await (enSolicitudes ? Promise.all([fetchRequests({ soloMiasId: String(user?.id ?? '') }), contar()]) : cargar()); setRecargando(false); }} />}>
        {enSolicitudes ? <MisSolicitudes /> : <>
        <FiltrosActivos grupos={grupos} />
        {periodo === 'libre' ? (
          <View style={{ marginHorizontal: 16 }}>
            <Vidrio radio={20}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 12, flexWrap: 'wrap' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Desde</Text>
                  <Fecha valor={libreDesde} hasta={libreHasta} onCambiar={setLibreDesde} />
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Hasta</Text>
                  <Fecha valor={libreHasta} desde={libreDesde} hasta={hoySV()} onCambiar={setLibreHasta} />
                </View>
              </View>
            </Vidrio>
          </View>
        ) : null}
        {solicitudes == null ? <Cargando /> : visibles.map((d) => {
          const exp = d.type === 'EXPEDIENTE';
          const [icono, color] = exp ? [nombreDelIconoDeCategoria(d.meta?.categoria), MARCA.azul] : (ICONO_TIPO[d.type] ?? ['FileText', colorSistema.texto2]);
          const titulo = exp ? (d.meta?.nombre || 'Documento') : d.type === 'CERTIFICATE'
            ? (ROTULO_CONSTANCIA[d.meta?.certificateType] ?? 'Constancia') : (ROTULO_TIPO_DOC[d.type] ?? 'Documento');
          const sub = exp ? (grupoDeCategoria(d.meta?.categoria) || 'Del expediente') : d.note;
          const vence = getExpiryBadge(d.meta?.expiryDate);
          const datos = datosDelDocumento(d, { fmtDate: (f) => fecha(f), fmtInstante: (f) => fecha(f), vence });
          return (
            <Pressable key={d.id} onPress={() => abrir(d)} disabled={!d.meta?.docUrl}
              style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
              <Vidrio radio={20} interactivo={!!d.meta?.docUrl}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 }}>
                  <Chip icono={icono} color={color} tamano={40} />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{titulo}</Text>
                    {sub ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }} numberOfLines={2}>{sub}</Text> : null}
                    {d.approver_note ? (
                      <Text style={{ color: colorSistema.texto, fontSize: 13 }} numberOfLines={3}>
                        <Text style={{ fontWeight: '800', color: colorSistema.texto2 }}>RESPUESTA · </Text>{d.approver_note}
                      </Text>
                    ) : null}
                    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                      {/* Como el portal: si vence pronto, el vencimiento ocupa el lugar del estado. */}
                      {vence ? <Pildora texto={vence.label} color={COLOR_VENCE[vence.variant] ?? MARCA.ambar} />
                        : <Pildora texto={ESTADO_DOC[d.status] ?? d.status} color={COLOR_ESTADO[d.status] ?? colorSistema.texto2} />}
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4, marginTop: 2 }}>
                      {datos.map((x) => (
                        <View key={x.rotulo}>
                          <Text style={{ color: colorSistema.texto2, fontSize: 11, fontWeight: '600', textTransform: MAYUSCULAS, letterSpacing: 0.3 }}>{x.rotulo}</Text>
                          <Text style={{ color: x.tono === 'danger' ? MARCA.rojo : x.tono ? MARCA.ambar : colorSistema.texto, fontSize: 13, fontWeight: '600' }}>{x.valor}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                </View>
              </Vidrio>
            </Pressable>
          );
        })}
        {sinLeer ? (
          <View style={{ marginHorizontal: 16, gap: 8 }}>
            <Aviso tono="freno" texto="No se pudieron cargar los documentos de tus solicitudes." />
            <BotonGrande texto="Volver a intentar" borde onPress={cargar} />
          </View>
        ) : null}
        {solicitudes && !visibles.length && !sinLeer ? (
          <Vacio titulo={texto || estado || periodo !== 'todo' ? 'Ningún documento con esos filtros' : 'Todavía no tienes documentos'} detalle={!texto ? 'Aquí aparecen los papeles de tu expediente y los de tus solicitudes.' : undefined} />
        ) : null}
        </>}
      </ScrollView>
    </>
  );
}
