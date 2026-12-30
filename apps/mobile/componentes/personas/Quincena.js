// La QUINCENA de la Auditoría de tiempos (la vista principal del portal): el
// paso de período, las cuatro tarjetas (Empleados / Horas regulares / Extra /
// Ausencias), los turnos extra declarados que esperan respuesta y cada persona,
// agrupada por sala con el subtotal de horas, con su franja (regular, extra,
// nocturnas, tardanza, ausencias) y cuántos días están aprobados.
//
// Acciones con las funciones del portal: «Aprobar todo» por persona
// (`approveTimesheetsBulk`) y Confirmar / Rechazar con motivo un turno extra
// (`resolverTurnoExtra`). «Cerrar quincena» aprueba todos los días que
// quedan sin aprobar (`closeQuincenaTimesheets`, la del portal) de las personas
// que se ven —la sala elegida, o todas—: pide escribir CERRAR, porque desde ahí
// la planilla se arma con esas horas. La suma sale del núcleo
// (`resumenDeQuincena`).
//
// Igual que el portal: un turno extra declarado se puede CONFIRMAR tal cual,
// EDITAR las horas antes de aplicarlo, o RECHAZAR con motivo —también el que
// no declaró horario, que sólo marcó entrada—. Con `time_audit_descargar`, la
// quincena se exporta en CSV (mismas columnas del portal, anotada como salida
// de datos), y una quincena pasada y cerrada ofrece «Ver planilla».
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { avisoAsistenciaSinLeer, agruparMarcasPorDia, approveTimesheetsBulk, closeQuincenaTimesheets, fetchAsistenciaPorResolver, fetchPendientesDeQuincena, marcarMarcajesRevisados, fetchPendingShiftExceptions, fetchQuincenaTimesheets, resolverTurnoExtra, textoDePendientes } from '@nucleo/data/attendanceAudit';
import { fmtTimeCSTStr, getCurrentQuincenaStart, getQuincenaEnd, motivoDeAlerta, nextQuincena, prevQuincena } from '@nucleo/utils/quincena';
import { resumenDeQuincena, RESUMEN_VACIO, ROTULO_MARCA } from '@nucleo/utils/auditoriaDeTiempos';
import { DECISIONES_DEL_DIA, decidirDiasSinMarca, faltaDecidirElDia } from '@nucleo/data/recalculoDeHoras';
import { autorizarHorasExtra, decidirHorasExtra } from '@nucleo/data/payroll';
import { DECISION_EXTRA } from '@nucleo/utils/reglasDePago';
import { quienAutorizo, textoDeHorasDeMas } from '@nucleo/utils/textoDeHorasExtra';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { ordenDeCargo } from '@nucleo/utils/planilla';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaTexto } from '@nucleo/utils/fecha';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { ordenDeSala } from '@nucleo/constants/erp';
import { colorSistema } from '../Formulario';
import { MARCA, FONDO_CONTROL } from '../inicio/marca';
import Kpi, { FilaDeKpis } from '../inicio/Kpi';
import { Aviso, BotonGrande, Cargando } from '../formulario/Piezas';
import Avatar from '../Avatar';
import Vidrio from '../Vidrio';
import { fallo, listo } from '../Progreso';
import { compartirCsv } from '../fiscal/csv';
import DiasPorDecidir from './DiasPorDecidir';
import Hora from './Hora';
import { Encabezado, PasoDePeriodo, PildoraDeCargo } from './Piezas';

const h = (n) => `${(Number(n) || 0).toFixed(1)} h`;

function Cifra({ valor, rotulo, color }) {
  return (
    <View style={{ alignItems: 'center', minWidth: 54 }}>
      <Text style={{ color: color ?? colorSistema.texto, fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{valor}</Text>
      <Text style={{ color: colorSistema.texto2, fontSize: 10, fontWeight: '600' }}>{rotulo}</Text>
    </View>
  );
}

// Una marca con alerta o una corrección pedida: quién, qué día, qué pasó y su botón.
function TarjetaPorRevisar({ emp, dia, lineas, accion, onAccion, ocupado = false }) {
  return (
    <View style={{ marginHorizontal: 16 }}>
      <Vidrio radio={20}>
        <View style={{ padding: 12, gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {emp ? <Avatar empleado={emp} tamano={36} /> : null}
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{emp ? shortEmployeeName(emp) : 'Empleado'}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{fechaTexto(dia, { weekday: 'long', day: 'numeric', month: 'long' })}</Text>
              {lineas.map((l, i) => <Text key={i} style={{ color: colorSistema.texto2, fontSize: 13 }}>{l}</Text>)}
            </View>
          </View>
          {accion ? (
            <Pressable disabled={ocupado} onPress={onAccion} accessibilityRole="button"
              style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 18, borderRadius: 22, justifyContent: 'center', backgroundColor: `${MARCA.ambar}2E`, opacity: ocupado ? 0.5 : pressed ? 0.7 : 1 })}>
              <Text style={{ color: MARCA.ambar, fontSize: 14, fontWeight: '700' }}>{accion}</Text>
            </Pressable>
          ) : null}
        </View>
      </Vidrio>
    </View>
  );
}

export default function Quincena({ empleados, sucursales, puedeEditar, puedeDescargar = false, usuario, onRecargar, salaNombre = null }) {
  const vePlanilla = useAuth().hasPermission('payroll');
  const [inicio, setInicio] = useState(() => getCurrentQuincenaStart());
  const fin = getQuincenaEnd(inicio);
  const [leidas, setTs] = useState(null);
  // Manda el día que trae cada fila: las de otra quincena no se aprueban aquí.
  const ts = useMemo(() => leidas && leidas.filter((t) => t.work_date >= inicio && t.work_date <= fin), [leidas, inicio, fin]);
  const turno = useRef(0);
  const [turnosExtra, setTurnosExtra] = useState([]);
  // Lo que no se pudo leer: `{ horas, turnos, resolver }`.
  const [sinLeer, setSinLeer] = useState({});
  const anotarLectura = useCallback((que, error) => {
    if (error) mensajeAmigable(error); // avisa a Soporte
    setSinLeer((prev) => (!!prev[que] === !!error ? prev : { ...prev, [que]: !!error }));
  }, []);
  const [ocupado, setOcupado] = useState(null);
  const [editando, setEditando] = useState(null); // { id, inicio, fin }

  const cargar = useCallback(async () => {
    const este = ++turno.current;
    const [{ data, error }, extra] = await Promise.all([
      fetchQuincenaTimesheets(inicio, fin),
      fetchPendingShiftExceptions().catch(() => null),
    ]);
    if (este !== turno.current) return; // ya se eligió otra
    anotarLectura('horas', error);
    anotarLectura('turnos', extra === null ? new Error('No se pudieron leer los turnos extra') : null);
    setTs(data || []);
    setTurnosExtra((extra || []).filter((r) => { const d = r.metadata?.date; return d && d >= inicio && d <= fin; }));
  }, [inicio, fin, anotarLectura]);
  useEffect(() => { setTs(null); cargar(); }, [cargar]);
  useEffect(() => { if (onRecargar) onRecargar.current = cargar; }, [cargar, onRecargar]);

  const ids = useMemo(() => new Set((empleados || []).map((e) => String(e.id))), [empleados]);
  const { porPersona, total } = useMemo(() => resumenDeQuincena((ts || []).filter((t) => ids.has(String(t.employee_id)))), [ts, ids]);
  const porSala = useMemo(() => {
    const m = new Map();
    for (const e of [...(empleados || [])].sort((a, b) => ordenDeCargo(a) - ordenDeCargo(b))) {
      const k = String(e.branchId ?? e.branch_id ?? '');
      if (!m.has(k)) m.set(k, []);
      m.get(k).push({ e, r: porPersona.get(String(e.id)) || RESUMEN_VACIO });
    }
    return [...m.entries()].sort((a, b) => ordenDeSala(Number(a[0])) - ordenDeSala(Number(b[0])));
  }, [empleados, porPersona]);
  const nombreSala = (id) => (sucursales || []).find((b) => String(b.id) === String(id))?.name ?? 'Sin sucursal';
  const actual = inicio === getCurrentQuincenaStart();

  const aprobarTodo = async (e) => {
    const pendientes = (ts || []).filter((t) => String(t.employee_id) === String(e.id) && t.status !== 'APPROVED');
    if (!pendientes.length) return;
    // El freno del cierre (2026-11-23): lo pendiente de Talento Humano frena
    // aprobar. La base frena igual; esto lo dice antes y en palabras.
    const { data: pend, error: pendErr } = await fetchPendientesDeQuincena(inicio, fin, [e.id]);
    if (pendErr) { fallo('No se pudo revisar', mensajeAmigable(pendErr, 'Intenta de nuevo.')); return; }
    if (Number(pend?.total) > 0) { fallo('Falta resolver', `${shortEmployeeName(e)} tiene ${textoDePendientes(pend)}. Mira «Por revisar» aquí abajo. Lo demás se resuelve en Auditoría de tiempos del portal.`); return; }
    Alert.alert('Aprobar la quincena', `${pendientes.length} día${pendientes.length === 1 ? '' : 's'} de ${shortEmployeeName(e)} quedan aprobados.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Aprobar', onPress: async () => {
        setOcupado(e.id);
        const lista = pendientes.map((t) => t.id);
        const { error } = await approveTimesheetsBulk(lista, { employeeId: e.id, quincena: inicio });
        setOcupado(null);
        if (error) { fallo('No se pudo aprobar', mensajeAmigable(error, 'Intenta de nuevo.')); return; }
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setTs((prev) => (prev || []).map((t) => (lista.includes(t.id) ? { ...t, status: 'APPROVED' } : t)));
        listo('Aprobado', `${lista.length} día(s) de ${shortEmployeeName(e)}.`);
      } },
    ]);
  };

  // Lo que falta aprobar de las personas que se ven (no de otras salas).
  const sinAprobar = useMemo(() => (ts || []).filter((t) => ids.has(String(t.employee_id)) && t.status !== 'APPROVED'), [ts, ids]);
  const rotuloQuincena = `${fechaTexto(inicio, { day: 'numeric' })} – ${fechaTexto(fin, { day: 'numeric', month: 'long' })}`;
  // Lo que falta resolver de las personas que se ven: frena el cierre.
  const [pendientesQ, setPendientesQ] = useState(null);
  const [porResolver, setPorResolver] = useState({ marcas: [], correcciones: [] });
  const [vueltas, setVueltas] = useState(0);
  const idsVisibles = useMemo(() => [...ids], [ids]);
  // Lo pendiente de la quincena anterior no se dice bajo la nueva.
  useEffect(() => { setPendientesQ(null); setPorResolver({ marcas: [], correcciones: [] }); }, [inicio]);
  useEffect(() => {
    if (!idsVisibles.length) { setPendientesQ(null); return undefined; }
    let vivo = true;
    fetchPendientesDeQuincena(inicio, fin, idsVisibles).then(({ data }) => { if (vivo) setPendientesQ(data); });
    return () => { vivo = false; };
  }, [inicio, fin, idsVisibles, ts, vueltas]);
  // Las marcas con alerta y las correcciones sin resolver, de las que se ven.
  useEffect(() => {
    if (!idsVisibles.length) { setPorResolver({ marcas: [], correcciones: [] }); return undefined; }
    let vivo = true;
    fetchAsistenciaPorResolver(inicio, fin, idsVisibles).then(({ data, error }) => {
      if (!vivo) return;
      anotarLectura('resolver', error);
      setPorResolver(data ?? { marcas: [], correcciones: [] });
    });
    return () => { vivo = false; };
  }, [inicio, fin, idsVisibles, ts, vueltas, anotarLectura]);
  const porRevisar = useMemo(() => agruparMarcasPorDia(porResolver.marcas), [porResolver]);
  const revisar = async (g, e) => {
    setOcupado(g.clave);
    try {
      await marcarMarcajesRevisados(g.marcas, { employeeId: g.employee_id, date: g.dia, revisadoPor: usuario?.name });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      listo('Revisado', `${g.marcas.length === 1 ? '1 marcación' : `${g.marcas.length} marcaciones`} de ${shortEmployeeName(e)}.`);
    } catch (err) { fallo('No se pudo marcar como revisado', mensajeAmigable(err, 'Intenta de nuevo.')); }
    setOcupado(null);
    setVueltas((v) => v + 1);
  };
  // Las horas de más: pago o banco, y las que nadie autorizó. Las mismas listas
  // y textos del portal; una por una o varias a la vez.
  const appendAuditLog = useStaffStore((s) => s.appendAuditLog);
  const deLosQueSeVen = useMemo(() => (ts || []).filter((t) => ids.has(String(t.employee_id)) && t.status !== 'APPROVED'), [ts, ids]);
  // También las de un día ya aprobado: sin decidir, tampoco dejan cerrar la
  // quincena, y el portal las muestra (`PorDecidirPanel`).
  const extras = useMemo(() => (ts || []).filter((t) => ids.has(String(t.employee_id)) && Number(t.overtime_hours) > 0 && !t.extra_decision), [ts, ids]);
  const sinAutorizar = deLosQueSeVen.filter((t) => Number(t.extra_sin_autorizar_horas) > 0);
  // No marcó y en su sucursal no había equipo: no se sabe si faltó.
  const sinEquipo = deLosQueSeVen.filter(faltaDecidirElDia);
  const decidirDia = async (lista, accion) => {
    const { error, texto } = await decidirDiasSinMarca(lista, accion.id);
    if (error) { fallo('No se guardó', mensajeAmigable(error)); return false; }
    listo('Listo', texto);
    cargar();
    return true;
  };
  const decidirExtra = async (lista, accion) => {
    const { error } = await decidirHorasExtra(lista.map((d) => d.id), accion.id);
    if (error) { fallo('No se guardó', mensajeAmigable(error)); return false; }
    for (const d of lista) {
      await appendAuditLog('DECIDIR_HORAS_EXTRA', d.id, { employee_id: d.employee_id, fecha: d.work_date, horas: d.overtime_hours, decision: accion.id, regla: 'CT Art. 169/170', via: 'app' });
    }
    listo('Listo', accion.id === DECISION_EXTRA.PAGO ? 'Esas horas se pagan en la planilla.' : 'Esas horas van al banco de horas.');
    cargar();
    return true;
  };
  // El motivo es obligatorio y la base anota quién autorizó.
  const autorizar = (lista) => new Promise((resolve) => {
    Alert.prompt('Autorizar horas extra', 'El motivo queda guardado con tu nombre.', [
      { text: 'Cancelar', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Autorizar', onPress: async (motivo) => {
        if (!motivo?.trim()) { fallo('Falta el motivo', 'Escribe el motivo.'); resolve(false); return; }
        const { error } = await autorizarHorasExtra(lista.map((d) => d.id), motivo.trim());
        if (error) { fallo('No se guardó', mensajeAmigable(error)); resolve(false); return; }
        listo('Listo', 'Horas autorizadas. Ahora decide si se pagan o van al banco.');
        cargar();
        resolve(true);
      } },
    ]);
  });
  const cerrar = async () => {
    if (!sinAprobar.length) return;
    const { data: pend, error: pendErr } = await fetchPendientesDeQuincena(inicio, fin, idsVisibles);
    if (pendErr) { fallo('No se pudo revisar', mensajeAmigable(pendErr, 'Intenta de nuevo.')); return; }
    if (Number(pend?.total) > 0) { setPendientesQ(pend); fallo('No se puede cerrar', `Falta resolver ${textoDePendientes(pend)}. Mira «Por revisar» aquí abajo. Lo demás se resuelve en Auditoría de tiempos del portal.`); return; }
    const quien = salaNombre ? `de ${salaNombre}` : 'de todas las sucursales que ves';
    Alert.prompt('Cerrar la quincena',
      `Se aprueban ${sinAprobar.length} día${sinAprobar.length === 1 ? '' : 's'} sin aprobar ${quien} (${rotuloQuincena}). La planilla se arma con esas horas.\n\nEscribe CERRAR para confirmar.`, [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Cerrar quincena', style: 'destructive', onPress: async (txt) => {
          if (String(txt || '').trim().toUpperCase() !== 'CERRAR') { fallo('No se cerró', 'Escribe CERRAR para confirmar.'); return; }
          setOcupado('cerrar');
          const lista = sinAprobar.map((t) => t.id);
          // `CERRAR_QUINCENA` lo anota la función, igual que en el portal.
          const { error, aprobados } = await closeQuincenaTimesheets(lista, { quincena: inicio, new_value: `${lista.length} días aprobados ${quien}`, desde: 'app' });
          setOcupado(null);
          const listos = new Set(aprobados);
          if (listos.size) setTs((prev) => (prev || []).map((t) => (listos.has(t.id) ? { ...t, status: 'APPROVED' } : t)));
          if (error) { fallo(listos.size ? `Se aprobaron ${listos.size} de ${lista.length} días` : 'No se pudo cerrar', mensajeAmigable(error, 'Intenta de nuevo.')); return; }
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          listo('Quincena cerrada', `${lista.length} día(s) aprobados.`);
        } },
      ], 'plain-text');
  };

  // `horas` = { inicio, fin } cuando se editaron antes de aplicar; si no, las declaradas.
  const resolver = async (req, aprobar, motivo = '', horas = null) => {
    const m = req.metadata || {};
    setOcupado(req.id);
    try {
      const { error, yaResuelta } = await resolverTurnoExtra(req, aprobar, {
        confirmedStart: aprobar ? (horas?.inicio ?? m.declaredStart) : null, confirmedEnd: aprobar ? (horas?.fin ?? m.declaredEnd) : null,
        motivo, approverId: usuario?.id, approverName: usuario?.name,
      });
      if (error) throw error;
      setTurnosExtra((prev) => prev.filter((r) => r.id !== req.id));
      setEditando(null);
      if (yaResuelta) fallo('Ya estaba resuelta', 'Alguien la decidió antes.');
      else listo(aprobar ? 'Confirmado' : 'Rechazado', aprobar ? 'Turno extra aplicado al empleado.' : 'Solicitud rechazada.');
    } catch (err) {
      fallo('No se pudo resolver', mensajeAmigable(err, 'Intenta de nuevo.'));
    } finally { setOcupado(null); }
  };
  const rechazar = (req) => Alert.prompt('Rechazar el turno extra', 'Escribe el motivo para que sepa qué corregir.', [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Rechazar', style: 'destructive', onPress: (motivo) => {
      if (!String(motivo || '').trim()) { fallo('Falta el motivo', ''); return; }
      resolver(req, false, String(motivo).trim());
    } },
  ], 'plain-text');

  const aplicarEditado = (req) => {
    if (!editando?.inicio || !editando?.fin) { fallo('Faltan las horas', 'Elige la entrada y la salida.'); return; }
    resolver(req, true, '', { inicio: editando.inicio, fin: editando.fin });
  };

  // El mismo CSV del portal: una fila por persona que se ve, con su suma.
  const exportar = () => {
    const filas = porSala.flatMap(([k, lista]) => lista.map(({ e, r }) => [
      nombreSala(k), e.name || '', e.role || '—', r.regular.toFixed(1), r.overtime.toFixed(1), r.late, r.absent, r.approved, r.total,
    ]));
    compartirCsv({
      headers: ['Sucursal', 'Nombre', 'Cargo', 'Horas Regulares', 'Horas extra', 'Tardanzas (min)', 'Ausencias', 'Aprobados', 'Total días'],
      rows: filas, nombre: `quincena-${inicio}`, modulo: 'asistencia', detalle: { quincena: inicio },
    }).catch((e) => fallo('No se pudo exportar', mensajeAmigable(e)));
  };
  // Una quincena PASADA, con días y todo aprobado: como el portal, el atajo a la planilla.
  const pasada = inicio < getCurrentQuincenaStart();
  const quincenaCerrada = (ts || []).length > 0 && (ts || []).every((t) => t.status === 'APPROVED');

  return (
    <View style={{ gap: 12 }}>
      <PasoDePeriodo
        titulo={`${fechaTexto(inicio, { day: 'numeric' })} – ${fechaTexto(fin, { day: 'numeric', month: 'long', year: 'numeric' })}`}
        apoyo={actual ? 'Quincena actual' : null}
        onAtras={() => setInicio(prevQuincena(inicio))}
        onAdelante={() => setInicio(nextQuincena(inicio))} puedeAdelante={!actual} />

      {ts != null && avisoAsistenciaSinLeer(sinLeer) ? (
        <View style={{ marginHorizontal: 16, gap: 8 }}>
          <Aviso tono="freno" texto={avisoAsistenciaSinLeer(sinLeer)} />
          <BotonGrande texto="Volver a intentar" borde onPress={() => { setTs(null); cargar(); }} />
        </View>
      ) : null}
      {/* Sin las horas no se muestran ceros: parecería una quincena sin días. */}
      {ts == null ? <Cargando /> : sinLeer.horas ? null : (
        <>
          <FilaDeKpis>
            <Kpi icono="Users" rotulo="Empleados" valor={String((empleados || []).length)} color={MARCA.azulClaro} apoyo={`${total.approved} de ${total.total} días aprobados`} />
            <Kpi icono="Clock" rotulo="Horas regulares" valor={h(total.regular)} color={MARCA.verde} apoyo={total.nocturnal ? `${h(total.nocturnal)} nocturnas` : null} />
          </FilaDeKpis>
          <FilaDeKpis>
            <Kpi icono="TrendingUp" rotulo="Horas extra" valor={h(total.overtime)} color={MARCA.violetaClaro} apoyo={total.nocturnalOT ? `${h(total.nocturnalOT)} extra nocturnas` : null} />
            <Kpi icono="UserX" rotulo="Ausencias" valor={String(total.absent)} color={total.absent ? MARCA.rojo : colorSistema.texto2} apoyo={total.late ? `${total.late} min de tardanza` : 'sin tardanzas'} />
          </FilaDeKpis>

          {puedeEditar && total.total ? (
            <View style={{ marginHorizontal: 16 }}>
              {sinAprobar.length && Number(pendientesQ?.total) > 0 ? (
                <Text style={{ color: MARCA.rojo, fontSize: 14, fontWeight: '600', textAlign: 'center', marginBottom: 8 }}>
                  No puedes cerrar la quincena. Falta resolver {textoDePendientes(pendientesQ)}.
                </Text>
              ) : null}
              {sinAprobar.length
                ? <BotonGrande texto={ocupado === 'cerrar' ? 'Cerrando…' : `Cerrar quincena · ${sinAprobar.length} día${sinAprobar.length === 1 ? '' : 's'} sin aprobar`} color={MARCA.verde} onPress={cerrar} deshabilitado={!!ocupado} />
                : <Text style={{ color: MARCA.verde, fontSize: 15, fontWeight: '700', textAlign: 'center' }}>Quincena cerrada: todo aprobado</Text>}
            </View>
          ) : null}
          {vePlanilla && pasada && quincenaCerrada ? (
            <View style={{ marginHorizontal: 16 }}>
              <BotonGrande texto="Ver planilla" color={MARCA.verde} onPress={() => router.push('/nomina')} />
            </View>
          ) : null}
          {puedeDescargar && porSala.length ? (
            <Pressable onPress={exportar} accessibilityRole="button"
              style={({ pressed }) => ({ alignSelf: 'center', minHeight: 44, paddingHorizontal: 18, borderRadius: 22, justifyContent: 'center', backgroundColor: `${MARCA.azulClaro}2E`, opacity: pressed ? 0.7 : 1 })}>
              <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '700' }}>Exportar CSV</Text>
            </Pressable>
          ) : null}

          {porRevisar.length || porResolver.correcciones.length ? (
            <View style={{ gap: 8 }}>
              <Encabezado>{`Por revisar · ${porResolver.marcas.length + porResolver.correcciones.length}`}</Encabezado>
              {porRevisar.map((g) => {
                const emp = (empleados || []).find((x) => String(x.id) === String(g.employee_id));
                return (
                  <TarjetaPorRevisar key={g.clave} emp={emp} dia={g.dia}
                    lineas={g.marcas.map((m) => `${ROTULO_MARCA[m.type] ?? m.type} ${fmtTimeCSTStr(m.timestamp)} · ${motivoDeAlerta(m)}`)}
                    accion={puedeEditar ? (ocupado === g.clave ? '…' : 'Revisado') : null} ocupado={!!ocupado} onAccion={() => revisar(g, emp)} />
                );
              })}
              {porResolver.correcciones.map((c) => (
                <TarjetaPorRevisar key={c.id} emp={(empleados || []).find((x) => String(x.id) === String(c.employee_id))} dia={c.dia}
                  lineas={[`Pide corregir: ${c.marca || 'Marcación'} ${[c.hora_antes, c.hora_despues].filter(Boolean).join(' → ')}`, c.espera_al_jefe ? 'Espera a su jefe de sucursal' : null].filter(Boolean)}
                  accion="Ver solicitud" onAccion={() => router.push(`/solicitud/${c.id}`)} />
              ))}
            </View>
          ) : null}

          <DiasPorDecidir titulo="Sin equipo para marcar" dias={sinEquipo} detalle={(d) => fechaTexto(d.work_date, { weekday: 'long', day: 'numeric', month: 'long' })}
            texto="Di si trabajó o faltó. Si trabajó, cuentan las horas de su turno." puedeEditar={puedeEditar} usuarioId={usuario?.id} empleados={empleados}
            acciones={DECISIONES_DEL_DIA} onDecidir={decidirDia} />
          <DiasPorDecidir titulo="Horas de más" dias={extras} detalle={(d) => [textoDeHorasDeMas(d, d.overtime_hours, d.nocturnal_overtime_hours), quienAutorizo(d)].filter(Boolean).join(' · ')}
            texto="Decide si se pagan con su recargo o van al banco de horas." puedeEditar={puedeEditar} usuarioId={usuario?.id} empleados={empleados}
            acciones={[{ id: DECISION_EXTRA.PAGO, label: 'Pagar' }, { id: DECISION_EXTRA.BANCO, label: 'Al banco' }]} onDecidir={decidirExtra} />
          <DiasPorDecidir titulo="Horas sin autorizar" dias={sinAutorizar} detalle={(d) => textoDeHorasDeMas(d, d.extra_sin_autorizar_horas, d.extra_sin_autorizar_nocturna_horas)}
            texto="No se pagan ni frenan el cierre. Si hicieron falta, autorízalas." puedeEditar={puedeEditar} usuarioId={usuario?.id} empleados={empleados}
            acciones={[{ id: 'AUTORIZAR', label: 'Autorizar' }]} onDecidir={autorizar} />

          {turnosExtra.length ? (
            <View style={{ gap: 8 }}>
              <Encabezado>{`Turnos extra declarados · ${turnosExtra.length}`}</Encabezado>
              {turnosExtra.map((req) => {
                const m = req.metadata || {};
                const emp = (empleados || []).find((x) => String(x.id) === String(req.employee_id));
                return (
                  <View key={req.id} style={{ marginHorizontal: 16 }}>
                    <Vidrio radio={20} tinte="rgba(105,41,196,0.16)">
                      <View style={{ padding: 12, gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                          {emp ? <Avatar empleado={emp} tamano={36} /> : null}
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{emp ? shortEmployeeName(emp) : (m.employeeName || 'Empleado')}</Text>
                            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                              {[m.date ? fechaTexto(m.date, { weekday: 'long', day: 'numeric', month: 'long' }) : null,
                                m.declaredStart && m.declaredEnd ? `declara ${m.declaredStart} – ${m.declaredEnd}` : 'no declaró horario, sólo registró entrada',
                                m.pinOmitido ? 'sin PIN' : null].filter(Boolean).join(' · ')}
                            </Text>
                          </View>
                        </View>
                        {puedeEditar && editando?.id === req.id ? (
                          <View style={{ gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                              <Text style={{ color: colorSistema.texto2, fontSize: 14, width: 52 }}>Entra</Text>
                              <Hora valor={editando.inicio} onCambiar={(v) => setEditando((x) => ({ ...x, inicio: v }))} />
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                              <Text style={{ color: colorSistema.texto2, fontSize: 14, width: 52 }}>Sale</Text>
                              <Hora valor={editando.fin} onCambiar={(v) => setEditando((x) => ({ ...x, fin: v }))} />
                            </View>
                            <View style={{ flexDirection: 'row', gap: 10 }}>
                              <Pressable disabled={!!ocupado} onPress={() => aplicarEditado(req)}
                                style={({ pressed }) => ({ flex: 1, minHeight: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: MARCA.verde, opacity: ocupado ? 0.5 : pressed ? 0.8 : 1 })}>
                                <Text style={{ color: '#fff', fontSize: 14, fontWeight: '700' }}>{ocupado === req.id ? '…' : 'Aplicar'}</Text>
                              </Pressable>
                              <Pressable onPress={() => setEditando(null)}
                                style={({ pressed }) => ({ flex: 1, minHeight: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: FONDO_CONTROL, opacity: pressed ? 0.8 : 1 })}>
                                <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '700' }}>Cancelar</Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : puedeEditar ? (
                          <View style={{ flexDirection: 'row', gap: 10 }}>
                            {m.declaredStart && m.declaredEnd ? (
                              <>
                                <Pressable disabled={!!ocupado} onPress={() => resolver(req, true)}
                                  style={({ pressed }) => ({ flex: 1, minHeight: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: MARCA.verde, opacity: ocupado ? 0.5 : pressed ? 0.8 : 1 })}>
                                  <Text style={{ color: '#fff', fontSize: 14, fontWeight: '700' }}>Confirmar</Text>
                                </Pressable>
                                <Pressable disabled={!!ocupado} onPress={() => setEditando({ id: req.id, inicio: m.declaredStart, fin: m.declaredEnd })}
                                  style={({ pressed }) => ({ flex: 1, minHeight: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(105,41,196,0.22)', opacity: ocupado ? 0.5 : pressed ? 0.8 : 1 })}>
                                  <Text style={{ color: MARCA.violetaClaro, fontSize: 14, fontWeight: '700' }}>Editar</Text>
                                </Pressable>
                              </>
                            ) : null}
                            <Pressable disabled={!!ocupado} onPress={() => rechazar(req)}
                              style={({ pressed }) => ({ flex: 1, minHeight: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: MARCA.rojo, opacity: ocupado ? 0.5 : pressed ? 0.8 : 1 })}>
                              <Text style={{ color: MARCA.rojo, fontSize: 14, fontWeight: '700' }}>Rechazar</Text>
                            </Pressable>
                          </View>
                        ) : null}
                      </View>
                    </Vidrio>
                  </View>
                );
              })}
            </View>
          ) : null}

          {porSala.map(([k, lista]) => {
            const sub = lista.reduce((s, { r }) => ({ reg: s.reg + r.regular, ot: s.ot + r.overtime }), { reg: 0, ot: 0 });
            return (
              <View key={k} style={{ gap: 8 }}>
                <Encabezado>{`${nombreSala(k)} · ${h(sub.reg)}${sub.ot ? ` + ${h(sub.ot)} extra` : ''}`}</Encabezado>
                <View style={{ marginHorizontal: 16 }}>
                  <Vidrio radio={20}>
                    <View style={{ padding: 12, gap: 12 }}>
                      {lista.map(({ e, r }, i) => {
                        const todoAprobado = r.total > 0 && r.approved === r.total;
                        return (
                          <View key={e.id} style={{ gap: 8, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, paddingTop: i ? 12 : 0 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                              <Avatar empleado={e} tamano={36} />
                              <View style={{ flex: 1, gap: 2 }}>
                                <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{shortEmployeeName(e)}</Text>
                                <PildoraDeCargo cargo={e.role} />
                              </View>
                              <Text style={{ color: todoAprobado ? MARCA.verde : r.total ? MARCA.ambar : colorSistema.texto2, fontSize: 12, fontWeight: '700' }}>
                                {r.total ? (todoAprobado ? 'Aprobada' : `${r.approved}/${r.total} aprobados`) : 'Sin días'}
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                              <Cifra valor={h(r.regular)} rotulo="REGULAR" />
                              <Cifra valor={h(r.overtime)} rotulo="EXTRA" color={r.overtime ? MARCA.violetaClaro : undefined} />
                              <Cifra valor={h(r.nocturnal + r.nocturnalOT)} rotulo="NOCTURNAS" color={r.nocturnal + r.nocturnalOT ? MARCA.azulClaro : undefined} />
                              <Cifra valor={`${r.late}m`} rotulo="TARDANZA" color={r.late ? MARCA.ambar : undefined} />
                              <Cifra valor={String(r.absent)} rotulo="AUSENCIAS" color={r.absent ? MARCA.rojo : undefined} />
                            </View>
                            {puedeEditar && r.total && !todoAprobado ? (
                              <Pressable disabled={ocupado === e.id} onPress={() => aprobarTodo(e)}
                                style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 34, paddingHorizontal: 14, borderRadius: 17, justifyContent: 'center', backgroundColor: `${MARCA.verde}2E`, opacity: pressed ? 0.7 : 1 })}>
                                <Text style={{ color: MARCA.verde, fontSize: 14, fontWeight: '700' }}>{ocupado === e.id ? 'Aprobando…' : 'Aprobar todo'}</Text>
                              </Pressable>
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  </Vidrio>
                </View>
              </View>
            );
          })}
        </>
      )}
    </View>
  );
}
