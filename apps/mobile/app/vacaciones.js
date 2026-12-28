// Vacaciones, NATIVO — el plan de vacaciones del año (`VacationPlanView`),
// para mirarlo en el teléfono: quién sale, cuándo, cuántos días y en qué
// estado, mes por mes; cuántos días lleva usados cada persona; y los cambios
// que esperan respuesta. La cuenta de días (un extremo con hora no es un día),
// los días usados y la lista salen del núcleo (`planDeVacaciones`), los mismos
// del portal.
//
// Las solicitudes de cambio se aprueban o rechazan acá (con motivo), por el
// mismo camino de Solicitudes personales (`decidirSolicitud`). Cada persona lleva su
// saldo del año (15 menos los días usados) y el comentario del plan, y el año
// entero se ve como una línea de tiempo por persona (el Gantt del portal).
// Con la llave de editar el plan: «Asignar vacaciones» (`vacaciones/plan`, con
// la elegibilidad y el saldo del portal) y, manteniendo presionado un plan
// planificado o confirmado, Editar, Confirmar y Cancelar — con las mismas
// funciones del portal (`updateVacationPlanStatus`, `deleteVacationPlan`).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActionSheetIOS, Alert, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { router, Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { diasUsadosPorPersona, ESTADO_PLAN, planesVisibles } from '@nucleo/utils/planDeVacaciones';
import { puedeDecidirSolicitud } from '@nucleo/utils/bandejaDeSolicitudes';
import { salaDelUsuario } from '@nucleo/utils/salaDelUsuario';
import { fechaTexto, hoySV, NOMBRES_DE_MES } from '@nucleo/utils/fecha';
import { hora12 } from '@nucleo/utils/hora';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { ordenDeSala } from '@nucleo/constants/erp';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Cargando, Vacio } from '../componentes/formulario/Piezas';
import { fallo, listo } from '../componentes/Progreso';
import { Pildora } from '../componentes/avisos/Piezas';
import Kpi, { FilaDeKpis } from '../componentes/inicio/Kpi';
import Avatar from '../componentes/Avatar';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';
import { GanttDelAnio, SolicitudesDeCambio } from '../componentes/personas/Vacaciones';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import { MAYUSCULAS } from '../tema/mayusculas';

import { mensajeAmigable, mensajeSiHay } from '@nucleo/utils/errorMessages';
const COLOR_PLAN = { get DRAFT() { return colorSistema.texto2; }, get PRE_APPROVED() { return MARCA.azulClaro; },
  get PLANNED() { return MARCA.azulClaro; }, CONFIRMED: MARCA.verde, get TAKEN() { return colorSistema.texto2; }, CANCELLED: MARCA.rojo };
const corta = (f) => fechaTexto(f, { day: 'numeric', month: 'short' });

export default function Vacaciones() {
  const { user, getScope, hasPermission } = useAuth();
  const sucursales = useStaffStore((s) => s.branches);
  const planes = useStaffStore((s) => s.vacationPlans);
  const errorPlanes = useStaffStore((s) => s.vacationError || s.vacationHeadersError);
  const errorCambios = useStaffStore((s) => s.vacationChangesError);
  const cargandoPlanes = useStaffStore((s) => s.isLoadingVacationPlans);
  const cambios = useStaffStore((s) => s.vacationChangeRequests);
  const fetchVacationPlans = useStaffStore((s) => s.fetchVacationPlans);
  const fetchVacationChangeRequests = useStaffStore((s) => s.fetchVacationChangeRequests);
  const updateVacationPlanStatus = useStaffStore((s) => s.updateVacationPlanStatus);
  const deleteVacationPlan = useStaffStore((s) => s.deleteVacationPlan);
  const encabezados = useStaffStore((s) => s.vacationHeaders);
  const generando = useStaffStore((s) => s.isGeneratingPlan);
  const fetchVacationHeaders = useStaffStore((s) => s.fetchVacationHeaders);
  const generateAIPlan = useStaffStore((s) => s.generateAIPlan);
  const avanzarPlan = useStaffStore((s) => s.avanzarPlan);
  const [vista, setVista] = useState('lista');
  const todas = getScope?.('vacation_plan') === 'ALL';
  const anioActual = Number(hoySV().slice(0, 4));
  const [anio, setAnio] = useState(anioActual);
  const [salaElegida, setSala] = useState('ALL');
  const [estado, setEstado] = useState('ALL');
  const [texto, setTexto] = useState('');
  const [recargando, setRecargando] = useState(false);
  const sala = todas ? salaElegida : String(user?.branchId || '');

  const cargar = useCallback(async () => {
    await Promise.all([fetchVacationHeaders(), fetchVacationPlans(anio, sala === 'ALL' ? null : sala), fetchVacationChangeRequests(anio)]);
  }, [anio, sala, fetchVacationHeaders, fetchVacationPlans, fetchVacationChangeRequests]);
  useEffect(() => { cargar(); }, [cargar]);

  const delAnio = useMemo(() => (planes || []).filter((p) => p.year === anio), [planes, anio]);
  const usados = useMemo(() => diasUsadosPorPersona(delAnio, anio), [delAnio, anio]);
  const { planes: visibles, aproximado } = useMemo(() => planesVisibles(delAnio, { estado, busqueda: texto }), [delAnio, estado, texto]);
  // Por mes de inicio, en orden de calendario.
  const porMes = useMemo(() => {
    const m = new Map();
    for (const p of [...visibles].sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))) {
      const k = Number(String(p.start_date).slice(5, 7));
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(p);
    }
    return [...m.entries()];
  }, [visibles]);
  const hoy = hoySV();
  const fuera = delAnio.filter((p) => !['CANCELLED', 'DRAFT'].includes(p.status) && p.start_date <= hoy && p.end_date >= hoy).length;
  const cambiosPendientes = (cambios || []).filter((c) => c.status === 'PENDING').length;

  const salas = useMemo(() => [...(sucursales || [])].sort((a, b) => ordenDeSala(a.id) - ordenDeSala(b.id)), [sucursales]);
  const grupos = [
    { id: 'anio', titulo: 'Año', activa: String(anio), porDefecto: String(anioActual), onCambiar: (v) => setAnio(Number(v)),
      opciones: [anioActual + 1, anioActual, anioActual - 1].map((a) => ({ id: String(a), label: String(a) })) },
    { id: 'estado', titulo: 'Estado', activa: estado, porDefecto: 'ALL', onCambiar: setEstado,
      opciones: [{ id: 'ALL', label: 'Todos' }, ...Object.entries(ESTADO_PLAN).map(([k, l]) => ({ id: k, label: l }))] },
    ...(todas ? [{ id: 'sala', titulo: 'Sucursal', activa: salaElegida, porDefecto: 'ALL', onCambiar: setSala,
      opciones: [{ id: 'ALL', label: 'Todas' }, ...salas.map((b) => ({ id: String(b.id), label: b.name }))] }] : []),
  ];

  const puedeEditar = hasPermission('vacation_plan', 'can_edit');
  // El encabezado del plan del año y sus dos acciones del portal: generar (o
  // rehacer) la propuesta (`generateAIPlan`) y pre-aprobarla para que la vean
  // los empleados o confirmarlo entero (`avanzarPlan`).
  const encabezado = (encabezados || []).find((h) => h.year === anio) || null;
  const sinConfirmar = delAnio.filter((p) => p.plan_header_id === encabezado?.id && p.status === 'PRE_APPROVED').length;
  const borradores = delAnio.filter((p) => p.status === 'DRAFT').length;
  const generar = () => Alert.alert(encabezado ? 'Rehacer la propuesta' : 'Generar la propuesta', `El portal propone las vacaciones de ${anio}. Lo que esté en borrador se reemplaza.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: encabezado ? 'Rehacer' : 'Generar', onPress: async () => {
      const r = await Promise.resolve(generateAIPlan(anio)).catch((e) => ({ success: false, error: mensajeSiHay(e) }));
      if (r?.success) { listo('Plan generado', `${r.count} vacaciones propuestas por el portal.`); cargar(); } else fallo('No se generó', r?.error || 'No se pudo generar el plan.');
    } },
  ]);
  const avanzar = async (a) => {
    const r = await Promise.resolve(avanzarPlan(encabezado.id, a)).catch((e) => ({ ok: false, error: e }));
    if (!r.ok) { fallo(a === 'CONFIRMED' ? 'No se confirmó' : 'No se pre-aprobó', mensajeAmigable(r.error)); return; }
    const n = r.cuantos === 1 ? '1 persona' : `${r.cuantos} personas`;
    listo(a === 'CONFIRMED' ? 'Plan confirmado' : 'Pre-aprobado', a === 'CONFIRMED' ? `Vacaciones confirmadas de ${n}.` : `Ya lo ven ${n}.`);
    cargar();
  };
  const preAprobar = () => Alert.alert('Pre-aprobar el plan', `Cada quien ve sus vacaciones de ${anio} y puede pedir otra fecha.`, [
    { text: 'Cancelar', style: 'cancel' }, { text: 'Pre-aprobar', onPress: () => avanzar('PRE_APPROVED') },
  ]);
  const confirmarPlan = () => Alert.alert(`Confirmar el plan ${anio}`, `Se confirman las vacaciones de ${sala !== 'ALL' ? 'todas las sucursales' : sinConfirmar === 1 ? '1 persona' : `${sinConfirmar} personas`} y a cada quien le llega su aviso.`, [
    { text: 'Cancelar', style: 'cancel' }, { text: 'Confirmar', onPress: () => avanzar('CONFIRMED') },
  ]);
  // Editar, confirmar o cancelar un plan, como los botones de la fila del
  // portal (confirmar, sólo lo pre-aprobado o planificado).
  const acciones = (p) => {
    if (!puedeEditar || !['DRAFT', 'PRE_APPROVED', 'PLANNED', 'CONFIRMED'].includes(p.status)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const quien = p.employee ? shortEmployeeName(p.employee) : 'esta persona';
    const ops = [['Editar', () => router.push({ pathname: '/vacaciones/plan', params: { id: String(p.id) } })]];
    if (['PRE_APPROVED', 'PLANNED'].includes(p.status)) ops.push(['Confirmar', async () => {
      const ok = await updateVacationPlanStatus(p.id, 'CONFIRMED');
      if (ok) { listo('Vacaciones confirmadas', quien); cargar(); } else fallo('No se confirmó', 'Las vacaciones siguen sin confirmar. Intenta de nuevo.');
    }]);
    ops.push(['Cancelar el plan', () => Alert.alert('Cancelar vacaciones', `Se cancela el plan de ${quien} (${corta(p.start_date)} – ${corta(p.end_date)}).`, [
      { text: 'No', style: 'cancel' },
      { text: 'Cancelar el plan', style: 'destructive', onPress: async () => {
        const ok = await deleteVacationPlan(p.id);
        if (ok) { listo('Plan cancelado', quien); cargar(); } else fallo('No se pudo cancelar el plan', '');
      } },
    ])]);
    ActionSheetIOS.showActionSheetWithOptions(
      { title: quien, options: [...ops.map((o) => o[0]), 'Cerrar'], cancelButtonIndex: ops.length, destructiveButtonIndex: ops.length - 1 },
      (i) => { if (i < ops.length) ops[i][1](); },
    );
  };

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Vacaciones',
        headerSearchBarOptions: {
          placeholder: 'Nombre o sucursal', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto(''),
        },
      }} />
      <MenuDeFiltros grupos={grupos} extra={puedeEditar ? { icono: 'plus', etiqueta: 'Asignar vacaciones', onPress: () => { Haptics.selectionAsync().catch(() => {}); router.push({ pathname: '/vacaciones/plan', params: { anio: String(anio) } }); } } : null} />
      {/* Fijo arriba al desplazar (2026-11-11). */}
      <FijoArriba>
        <Segmentos activa={vista} onCambiar={setVista} opciones={[{ id: 'lista', label: 'Por mes' }, { id: 'anio', label: 'El año' }]} />
      </FijoArriba>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 12, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        <FiltrosActivos grupos={grupos} />
        {errorPlanes ? (
          <Vacio icono="AlertTriangle" titulo="No se pudo cargar el plan de vacaciones" detalle={mensajeAmigable(errorPlanes)}
            accion={{ texto: 'Volver a intentar', onPress: cargar }} />
        ) : errorCambios ? (
          <View style={{ marginHorizontal: 16, gap: 8 }}>
            <Aviso tono="freno" texto="No se pudieron cargar los cambios de vacaciones que pidió el personal." />
            <BotonGrande texto="Volver a intentar" borde onPress={cargar} />
          </View>
        ) : null}
        {errorPlanes ? null : <>
        <FilaDeKpis>
          <Kpi icono="Palmtree" rotulo={`Planes ${anio}`} valor={String(delAnio.filter((p) => p.status !== 'CANCELLED').length)} color={MARCA.verde}
            apoyo={anio === anioActual ? `${fuera} de vacaciones hoy` : null} />
          <Kpi icono="RefreshCw" rotulo="Cambios pedidos" valor={errorCambios ? '—' : String(cambiosPendientes)} color={cambiosPendientes ? MARCA.ambar : MARCA.azul}
            apoyo={errorCambios ? 'no se pudo leer' : cambiosPendientes ? 'esperan respuesta' : 'ninguno pendiente'} />
        </FilaDeKpis>
        {puedeEditar ? (
          <View style={{ marginHorizontal: 16, gap: 8 }}>
            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
              {encabezado ? `Plan ${anio}: ${({ DRAFT: 'Borrador', PRE_APPROVED: 'Pre-aprobado · visible para empleados', CONFIRMED: 'Confirmado' })[encabezado.status] || encabezado.status}${encabezado.ai_generated ? ' · propuesto por el portal' : ''}` : `Plan ${anio}: sin plan generado`}
            </Text>
            {!encabezado || encabezado.status === 'DRAFT' ? (
              <BotonGrande texto={generando ? 'Generando…' : encabezado ? 'Rehacer la propuesta' : 'Generar la propuesta'} borde color={MARCA.violetaClaro} deshabilitado={generando} onPress={generar} />
            ) : null}
            {encabezado?.status === 'DRAFT' && borradores > 0 ? <BotonGrande texto="Pre-aprobar el plan" color={MARCA.azul} onPress={preAprobar} /> : null}
            {encabezado?.status === 'PRE_APPROVED' && sinConfirmar > 0 ? <BotonGrande texto="Confirmar el plan" color={MARCA.verde} onPress={confirmarPlan} /> : null}
          </View>
        ) : null}
        <SolicitudesDeCambio cambios={(cambios || []).filter((c) => c.status === 'PENDING')}
          puedeDecidir={(r) => puedeDecidirSolicitud(r, { miId: user?.id, miSala: salaDelUsuario(user), hasPermission, getScope })} miId={user?.id} alTerminar={cargar} />
        {vista === 'anio' ? <GanttDelAnio planes={visibles} anio={anio} colorDe={(st) => COLOR_PLAN[st] ?? colorSistema.texto2} /> : null}
        {aproximado && texto ? <View style={{ marginHorizontal: 16 }}><Aviso tono="nota" texto="No hay coincidencia exacta: se muestran nombres parecidos." /></View> : null}
        {cargandoPlanes && !delAnio.length ? <Cargando /> : vista === 'anio' ? null : porMes.map(([mes, lista]) => (
          <View key={mes} style={{ gap: 10 }}>
            <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600', textTransform: MAYUSCULAS, letterSpacing: 0.4, marginHorizontal: 20, marginTop: 4 }}>
              {`${NOMBRES_DE_MES[mes - 1]} · ${lista.length}`}
            </Text>
            {lista.map((p) => {
              const ahora = p.start_date <= hoy && p.end_date >= hoy && !['CANCELLED', 'DRAFT'].includes(p.status);
              return (
                <Pressable key={p.id} onLongPress={() => acciones(p)} delayLongPress={350} style={{ marginHorizontal: 16 }}>
                  <Vidrio radio={20} tinte={ahora ? 'rgba(18,183,106,0.14)' : undefined}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 }}>
                      <Avatar empleado={p.employee ?? { name: '?' }} tamano={36} />
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{p.employee ? shortEmployeeName(p.employee) : 'Sin datos'}</Text>
                        <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                          {[`${corta(p.start_date)}${p.start_time ? ` ${hora12(p.start_time)}` : ''} – ${corta(p.end_date)}${p.end_time ? ` ${hora12(p.end_time)}` : ''}`, sala === 'ALL' ? p.branch?.name : null].filter(Boolean).join(' · ')}
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                          <Pildora texto={ESTADO_PLAN[p.status] ?? p.status} color={COLOR_PLAN[p.status] ?? colorSistema.texto2} />
                          {ahora ? <Pildora texto="De vacaciones" color={MARCA.verde} /> : null}
                        </View>
                        {p.notes ? <Text style={{ color: colorSistema.texto2, fontSize: 12, fontStyle: 'italic' }}>{`“${p.notes}”`}</Text> : null}
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '800' }}>{p.days ?? '—'}</Text>
                        <Text style={{ color: colorSistema.texto2, fontSize: 11 }}>días</Text>
                        {(() => {
                          // El saldo del año: 15 menos lo usado (la cuenta del portal).
                          const usado = usados.get(String(p.employee_id)) || 0;
                          const resta = 15 - usado;
                          return <Text style={{ color: resta < 0 ? MARCA.rojo : resta === 0 ? colorSistema.texto2 : MARCA.verde, fontSize: 11, fontWeight: '700' }}>{`quedan ${resta}`}</Text>;
                        })()}
                      </View>
                    </View>
                  </Vidrio>
                </Pressable>
              );
            })}
          </View>
        ))}
        {!cargandoPlanes && !visibles.length ? (
          <Vacio>
            {texto ? 'Nadie con esa búsqueda' : `Sin vacaciones planificadas en ${anio}`}
          </Vacio>
        ) : null}
        {puedeEditar ? (
          <View style={{ marginHorizontal: 16, marginTop: 8, gap: 8 }}>
            <Text style={{ color: colorSistema.texto2, fontSize: 12, textAlign: 'center' }}>Mantén presionado un plan para editarlo, confirmarlo o cancelarlo.</Text>
          </View>
        ) : null}
        </>}
      </ScrollView>
    </>
  );
}
