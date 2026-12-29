// Aguinaldo, NATIVO — `nomina/AguinaldoView` del portal: las boletas de
// aguinaldo firmadas, una por persona, para mostrarlas en una inspección.
// Se sube la foto o el PDF de la boleta, la base la lee y dice de quién es
// (`claro`: por DUI, o un nombre que gana sin duda); si no está segura, se
// elige a la persona. Todo lo leído se puede corregir antes de guardar. Si la
// persona ya tenía su boleta del año, se pregunta antes de reemplazarla.
// Lo que le toca a cada quien lo calcula la base (`aguinaldo_esperado`): la
// lista lo muestra por persona —ingreso, antigüedad, rango, salario y monto—
// junto a lo que dice su boleta, y avisa si no coincide (`filaDeInspeccion`,
// la misma pieza del portal). Se comparte con la MISMA hoja del portal.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../../componentes/Tocable';
import Refrescar from '../../componentes/Refrescar';
import { Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useStaffStore } from '@nucleo/store/staffStore';
import { leerBoletaAguinaldo, subirBoletaAguinaldo, guardarBoletaAguinaldo, leerBoletasAguinaldo, leerAguinaldoEsperado, leerQuincena25Esperada } from '@nucleo/data/aguinaldo';
import { filaDeInspeccion, compararConBoleta, pagoDeLey, PAGOS_DE_LEY } from '@nucleo/utils/aguinaldoComparar';
import { registrarEgreso } from '@nucleo/data/egreso';
import { documentoDeAguinaldo } from '@nucleo/utils/aguinaldoDePapel';
import { soloPersonalEnPlanilla } from '@nucleo/utils/tipoDeFicha';
import { openStoredFile, getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { seccionesDeComprobantes, htmlDeComprobantes, esPdf } from '@nucleo/utils/aguinaldoComprobantes';
import { filtrar } from '@nucleo/utils/busqueda';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable, mensajeSiHay } from '@nucleo/utils/errorMessages';
import { BARRA_FIJA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Opciones, Seccion, Vacio, Cargando } from '../../componentes/formulario/Piezas';
import Fotos from '../../componentes/formulario/Fotos';
import Fecha from '../../componentes/formulario/Fecha';
import Segmentos from '../../componentes/Segmentos';
import FijoArriba from '../../componentes/FijoArriba';
import Avatar from '../../componentes/Avatar';
import { MARCA } from '../../componentes/inicio/marca';
import { leerComoArchivo } from '../../componentes/sucursal/elegirArchivo';
import { compartirPdf } from '../../componentes/pdf';
import { fallo, listo, trabajando } from '../../componentes/Progreso';
import { ordenDeSala, ordenarSucursales } from '@nucleo/constants/erp';

// Aguinaldo o Quincena 25: mismas boletas, otro `concepto` (2026-12-19).
const CONCEPTOS = Object.keys(PAGOS_DE_LEY);
const VACIO_FORM = { employeeId: '', monto: '', fechaPago: '', desde: '', hasta: '' };
const SEGMENTOS = [{ id: 'todos', label: 'Todos' }, { id: 'faltan', label: 'Faltan' }, { id: 'difieren', label: 'No coinciden' }];
const dinero = (v) => (v == null ? '—' : formatMoney(Number(v)));
const activo = (e) => e.status === 'ACTIVO' || e.status === 'ACTIVE';
const fecha = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'short' }) : '—');

function Persona({ emp, nombre, detalle, derecha, onPress }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 6 }}>
      <Avatar empleado={emp ?? { name: nombre }} tamano={36} pendientes={false} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{nombre}</Text>
        {detalle ? <Text numberOfLines={1} style={{ color: colorSistema.texto2, fontSize: 13 }}>{detalle}</Text> : null}
      </View>
      {derecha}
    </Pressable>
  );
}

// A quién es la boleta: primero los que la base propone, después la búsqueda.
function ElegirPersona({ elegida, onElegir, candidatos, empleados }) {
  const [q, setQ] = useState('');
  const porId = useMemo(() => new Map(empleados.map((e) => [String(e.id), e])), [empleados]);
  const actual = elegida ? porId.get(String(elegida)) : null;
  if (actual) {
    return (
      <Persona emp={actual} nombre={shortEmployeeName(actual)} detalle="Toca para cambiar" onPress={() => onElegir('')} />
    );
  }
  const propuestos = candidatos.map((c) => porId.get(String(c.employee_id))).filter(Boolean).slice(0, 3);
  const vistos = q.trim() ? filtrar(q, empleados, (e) => [e.name]).resultados.slice(0, 6) : [];
  return (
    <View style={{ gap: 4 }}>
      {propuestos.map((e) => (
        <Persona key={e.id} emp={e} nombre={shortEmployeeName(e)} detalle="¿Es esta persona?" onPress={() => onElegir(String(e.id))} />
      ))}
      <Campo multiline={false} value={q} onChangeText={setQ} placeholder="Busca por nombre" />
      {vistos.map((e) => (
        <Persona key={e.id} emp={e} nombre={shortEmployeeName(e)} onPress={() => { onElegir(String(e.id)); setQ(''); }} />
      ))}
    </View>
  );
}

function SubirBoleta({ empleados, boletas, esperadoPorId, onGuardada, concepto }) {
  const P = pagoDeLey(concepto);
  const ANIO = P.anio;
  const [fotos, setFotos] = useState([]);
  const [leyendo, setLeyendo] = useState(false);
  const [leido, setLeido] = useState(null);
  const [form, setForm] = useState(VACIO_FORM);
  const [guardando, setGuardando] = useState(false);
  const cambiar = (k) => (v) => setForm((x) => ({ ...x, [k]: v }));

  const leer = async (nuevas) => {
    setFotos(nuevas); setLeido(null); setForm(VACIO_FORM);
    const f = nuevas[0];
    if (!f) return;
    setLeyendo(true);
    try {
      const r = await leerBoletaAguinaldo(f, concepto);
      setLeido(r);
      const c = r.candidatos ?? [];
      setForm({
        employeeId: r.claro && c[0] ? String(c[0].employee_id) : '',
        monto: r.leido?.monto != null ? String(r.leido.monto) : '',
        fechaPago: r.leido?.fecha_pago ?? '', desde: r.leido?.periodo_desde ?? '', hasta: r.leido?.periodo_hasta ?? '',
      });
    } catch (e) {
      // Leer es ayuda: si falla, se llena a mano.
      setLeido({ leido: {}, claro: false, candidatos: [], error: mensajeAmigable(e) });
    } finally { setLeyendo(false); }
  };

  const montoValido = Number(form.monto) > 0;
  // Lo leído contra lo calculado, antes de guardar. No frena: avisa en qué difiere.
  const choque = useMemo(() => {
    const e = form.employeeId ? esperadoPorId?.get(String(form.employeeId)) : null;
    if (!e || !montoValido) return null;
    const l = leido?.leido ?? {};
    // Con promedio de extras en la boleta, el monto con extras lo calcula la
    // base al guardar: aquí no se recalcula, se comparan días y salarios.
    const conPromedio = l.promedio_extras != null;
    return compararConBoleta(
      { monto: conPromedio ? null : e.calculo?.monto, dias: e.calculo?.dias,
        salario_mensual: e.calculo?.salario_mensual, salario_diario: e.calculo?.salario_diario },
      { monto: l.total ?? Number(form.monto), dias: l.dias, salario_mensual: l.salario_mensual, salario_diario: l.salario_diario },
    );
  }, [form.employeeId, form.monto, montoValido, leido, esperadoPorId]);
  // Se avisa ANTES de guardar; la confirmación al guardar sigue siendo la que decide.
  const yaTiene = form.employeeId ? (boletas ?? []).find((b) => String(b.employee_id) === form.employeeId) : null;
  const listoParaGuardar = fotos.length > 0 && form.employeeId && montoValido && form.fechaPago && !leyendo && !guardando;

  const guardar = async (reemplazar = false, urlYaSubida = null) => {
    setGuardando(true);
    trabajando(reemplazar ? 'Reemplazando la boleta…' : 'Guardando la boleta…');
    try {
      let url = urlYaSubida;
      if (!url) {
        const archivo = await leerComoArchivo(fotos[0], `${concepto}-${ANIO}`);
        if (!archivo) { setGuardando(false); fallo('No se pudo leer el archivo', ''); return; }
        url = await subirBoletaAguinaldo(form.employeeId, ANIO, archivo, concepto);
      }
      const { data, error } = await guardarBoletaAguinaldo({
        anio: ANIO, employeeId: form.employeeId, monto: Number(form.monto), fechaPago: form.fechaPago,
        desde: form.desde, hasta: form.hasta, archivoUrl: url, reemplazar,
        leido: leido?.leido ?? null, nombreArchivo: fotos[0]?.nombre ?? null, concepto,
      });
      if (error) throw error;
      const emp = empleados.find((e) => String(e.id) === String(form.employeeId));
      const quien = shortEmployeeName(emp) || 'Esta persona';
      if (data?.ya_tenia && !data?.ok) {
        setGuardando(false);
        fallo('Ya tiene su boleta', '');
        Alert.alert(`${quien} ya tiene su boleta de ${ANIO}`, 'Si sigues, la boleta guardada se reemplaza por esta.', [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Reemplazar', style: 'destructive', onPress: () => guardar(true, url) },
        ]);
        return;
      }
      useStaffStore.getState().appendAuditLog(`${P.auditoria}_BOLETA_${reemplazar ? 'REEMPLAZADA' : 'GUARDADA'}`,
        String(form.employeeId), { anio: ANIO, monto: Number(form.monto), concepto, via: 'app' });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      listo('Boleta guardada', `${quien}, ${formatMoney(Number(form.monto))}`);
      setFotos([]); setLeido(null); setForm(VACIO_FORM);
      onGuardada();
    } catch (e) {
      fallo('No se pudo guardar', mensajeAmigable(e) || '');
    } finally { setGuardando(false); }
  };

  const candidatos = leido?.candidatos ?? [];
  return (
    <Seccion titulo="Subir boleta" pie="Foto o PDF de la boleta firmada. Se lee sola y puedes corregir lo que haga falta.">
      <Fotos fotos={fotos} onCambiar={leer} max={1} pdf documento />
      {leyendo ? <Aviso tono="nota" texto="Leyendo la boleta…" /> : null}
      {leido && !leyendo ? (
        <View style={{ gap: 10 }}>
          {leido.error ? <Aviso tono="cuidado" texto={`${leido.error} Llena los datos a mano.`} /> : null}
          {leido.leido?.nombre ? (
            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`La boleta dice: ${leido.leido.nombre}`}</Text>
          ) : null}
          {!form.employeeId && candidatos.length > 1 ? <Aviso tono="cuidado" texto="El nombre se parece a más de una persona. Elige cuál es." /> : null}
          {!form.employeeId && candidatos.length === 0 && !leido.error ? <Aviso tono="nota" texto="No encontramos a quién es. Búscalo por nombre." /> : null}
          <ElegirPersona elegida={form.employeeId} onElegir={cambiar('employeeId')} candidatos={candidatos} empleados={empleados} />
          {yaTiene ? <Aviso tono="cuidado" texto={`${yaTiene.nombre_corto || 'Esta persona'} ya tiene su boleta de ${ANIO} (${formatMoney(Number(yaTiene.monto))}). Si guardas, se reemplaza.`} /> : null}
          <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Monto</Text>
          <Campo multiline={false} value={form.monto} keyboardType="decimal-pad" placeholder="0.00"
            onChangeText={(t) => cambiar('monto')(t.replace(/[^\d.]/g, ''))} />
          <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Fecha de pago</Text>
          <Fecha valor={form.fechaPago} onCambiar={cambiar('fechaPago')} />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Período desde</Text>
              <Fecha valor={form.desde} onCambiar={cambiar('desde')} />
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Período hasta</Text>
              <Fecha valor={form.hasta} onCambiar={cambiar('hasta')} />
            </View>
          </View>
          {choque && !choque.coincide ? (
            <Aviso tono="cuidado" texto={`No coincide con lo calculado: ${choque.diferencias.map((d) => `${d.texto.toLowerCase()} ${d.dinero ? formatMoney(d.boleta) : d.boleta} (calculado ${d.dinero ? formatMoney(d.esperado) : d.esperado})`).join('; ')}. Revisa la boleta antes de guardar.`} />
          ) : choque?.coincide ? <Aviso texto="Coincide con lo calculado." /> : null}
          <BotonGrande texto="Guardar" deshabilitado={!listoParaGuardar} onPress={() => guardar(false)} />
        </View>
      ) : null}
    </Seccion>
  );
}

export default function Aguinaldo() {
  const employees = useStaffStore((s) => s.employees);
  const branches = useStaffStore((s) => s.branches);
  const [vista, setVista] = useState('todos');
  const [concepto, setConcepto] = useState('aguinaldo');
  const P = pagoDeLey(concepto);
  const ANIO = P.anio;
  const esQ25 = concepto === 'quincena25';
  const [lista, setLista] = useState(null);
  const [esperado, setEsperado] = useState(null);
  const [errorEsperado, setErrorEsperado] = useState(null);
  const [error, setError] = useState(null);
  const [sinAcceso, setSinAcceso] = useState(false);
  const [recargando, setRecargando] = useState(false);

  const turno = useRef(0);
  const cargar = useCallback(async () => {
    const este = ++turno.current;
    const [b, c] = await Promise.all([leerBoletasAguinaldo(ANIO, concepto), (esQ25 ? leerQuincena25Esperada : leerAguinaldoEsperado)(ANIO)]);
    if (este !== turno.current) return; // ya se eligió el otro pago
    setSinAcceso(Boolean(b.sinAcceso)); setError(b.sinAcceso ? null : b.error); setLista(b.data);
    setErrorEsperado(c.sinAcceso ? null : c.error); setEsperado(c.data ?? { filas: [], salieron: [] });
  }, [ANIO, concepto, esQ25]);
  useEffect(() => { setLista(null); setEsperado(null); cargar(); }, [cargar]);

  const empleados = useMemo(() => soloPersonalEnPlanilla(employees || []).filter(activo), [employees]);
  const porId = useMemo(() => new Map((employees || []).map((e) => [String(e.id), e])), [employees]);
  const sucursal = useCallback((id) => branches?.find((b) => String(b.id) === String(id))?.name ?? '', [branches]);
  const esperadoPorId = useMemo(() => new Map((esperado?.filas ?? []).map((f) => [String(f.employee_id), f])), [esperado]);
  const boletaPorId = useMemo(() => new Map((lista?.boletas ?? []).map((b) => [String(b.employee_id), b])), [lista]);

  // Una fila por empleado activo, como en el portal. Sin lo calculado, salen
  // de las boletas y los activos con lo calculado vacío.
  const filas = useMemo(() => {
    if (!lista) return [];
    const ids = esperado?.filas?.length ? esperado.filas.map((f) => String(f.employee_id)) : lista.activos;
    return ids.map((id) => {
      const e = porId.get(id);
      const base = esperadoPorId.get(id) ?? { employee_id: id, nombre_corto: e ? shortEmployeeName(e) : '—',
        nombre: e?.name, cargo: e?.role, branch_id: e?.branch_id ?? e?.branchId, sucursal: sucursal(e?.branch_id ?? e?.branchId), calculo: {} };
      return { ...filaDeInspeccion({ ...base, nombre: base.nombre ?? e?.name }, boletaPorId.get(id) ?? null), emp: e };
    }).sort((x, y) => ordenDeSala(x.sucursal) - ordenDeSala(y.sucursal) || String(x.nombre).localeCompare(String(y.nombre)));
  }, [lista, esperado, esperadoPorId, boletaPorId, porId, sucursal]);

  const faltan = filas.filter((f) => f.estado === 'falta');
  const difieren = filas.filter((f) => f.estado === 'difiere');
  const visibles = vista === 'faltan' ? faltan : vista === 'difieren' ? difieren : filas;
  const total = filas.filter((f) => f.estado !== 'no_lleva').length;
  const conBoleta = total - faltan.length;
  const avance = total ? conBoleta / total : 0;
  // Quién sube lo decide la base; un jefe ve sólo su sucursal (la lista ya viene recortada).
  const puedeEditar = lista?.puedeCargar === true;
  const deSucursal = lista?.alcance === 'sucursal';

  const compartir = async () => {
    // Sin permiso de Salario la base no manda el salario: la hoja no lleva sus columnas.
    const conSalario = esperado?.ve_salario === true;
    const html = documentoDeAguinaldo({ anio: ANIO, conBoleta, total, corte: esperado?.corte, filas, conSalario, titulo: P.titulo, conPeriodo: esQ25 });
    try {
      await compartirPdf({ html, nombre: `${concepto}-${ANIO}` });
      registrarEgreso('aguinaldo', { formato: 'pdf', filas: filas.length, detalle: { que: concepto, anio: ANIO, via: 'app' } });
    } catch (e) { fallo('No se pudo armar la lista', mensajeAmigable(e) || ''); }
  };

  // PDF de comprobantes por sucursal (2026-12-18), gemelo del portal: la misma
  // hoja del núcleo; aquí en HTML con las fotos FIRMADAS y compartida como PDF.
  const salasConFilas = useMemo(() => {
    const m = new Map();
    for (const f of filas) if (f.branch_id != null) m.set(String(f.branch_id), f.sucursal || '—');
    return ordenarSucursales(m, ([id]) => id).map(([id, label]) => ({ id, label }));
  }, [filas]);
  const [eligiendoSala, setEligiendoSala] = useState(false);
  const [salaPdf, setSalaPdf] = useState('todas');
  const [armando, setArmando] = useState(false);
  const pdfPorSucursal = async (sala) => {
    const secciones = seccionesDeComprobantes(filas, sala);
    if (!secciones.length) return;
    setArmando(true); trabajando('Armando el PDF…');
    try {
      const firmadas = new Map();
      for (const s of secciones) {
        for (const f of s.conBoleta) {
          if (esPdf(f.boleta.url)) continue;
          firmadas.set(String(f.employee_id), await getSignedFileUrl(f.boleta.url).catch(() => null));
        }
      }
      const html = htmlDeComprobantes({ anio: ANIO, secciones, firmadas, titulo: P.titulo });
      const nombre = secciones.length === 1 ? `${P.titulo} ${ANIO} ${secciones[0].nombre}` : `${P.titulo} ${ANIO} todas las sucursales`;
      listo('PDF listo', nombre);
      if (await compartirPdf({ html, nombre })) {
        registrarEgreso('aguinaldo', { formato: 'pdf', filas: secciones.reduce((n, s) => n + s.conBoleta.length + s.sinBoleta.length, 0),
          detalle: { que: 'comprobantes', concepto, anio: ANIO, sucursal: sala, via: 'app' } });
      }
    } catch (e) { fallo('No se pudo armar el PDF', mensajeAmigable(e) || ''); }
    setArmando(false); setEligiendoSala(false);
  };
  const alPedirPdf = () => {
    if (deSucursal || salasConFilas.length <= 1) pdfPorSucursal(deSucursal ? String(lista?.branchId ?? salasConFilas[0]?.id ?? 'todas') : 'todas');
    else setEligiendoSala((v) => !v);
  };

  const abrir = (url) => openStoredFile(url).catch((e) => fallo('No se pudo abrir la boleta', mensajeSiHay(e, '')));

  return (
    <>
      <Stack.Screen options={{ ...BARRA_FIJA, title: P.titulo }} />
      <FijoArriba>
        <Segmentos activa={vista} onCambiar={setVista}
          opciones={SEGMENTOS.map((s) => ({ ...s, label: `${s.label} ${{ todos: filas.length, faltan: faltan.length, difieren: difieren.length }[s.id]}` }))} />
      </FijoArriba>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 60 }}
          contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive"
          refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
          <Opciones valor={concepto} onCambiar={setConcepto}
            opciones={CONCEPTOS.map((k) => ({ id: k, label: `${PAGOS_DE_LEY[k].titulo} ${PAGOS_DE_LEY[k].anio}` }))} />
          {/* Sin acceso o con error no hay nada que contar: abajo se dice cuál. */}
          {sinAcceso || error ? null : (
            <View style={{ gap: 8 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '700' }}>
                {lista ? `${conBoleta} de ${total} empleados activos${deSucursal ? ' de tu sucursal' : ''} con boleta` : 'Leyendo las boletas…'}
              </Text>
              <View style={{ height: 8, borderRadius: 4, backgroundColor: colorSistema.separador, overflow: 'hidden' }}
                accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: total, now: conBoleta }}>
                <View style={{ height: 8, borderRadius: 4, width: `${Math.round(avance * 100)}%`, backgroundColor: MARCA.azul }} />
              </View>
              {esQ25 && esperado?.corte ? (
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`Se paga en enero de ${ANIO}. Cuenta los días hasta el ${fechaTexto(esperado.corte, { day: 'numeric', month: 'long', year: 'numeric' })}.`}</Text>
              ) : null}
            </View>
          )}

          {puedeEditar ? <SubirBoleta key={concepto} concepto={concepto} empleados={empleados} boletas={lista?.boletas} esperadoPorId={esperadoPorId} onGuardada={cargar} /> : null}

          {sinAcceso ? <Vacio titulo={`Sin acceso a las boletas de ${P.minuscula}`} /> : error ? (
            <Vacio titulo="No se pudieron leer las boletas" detalle={mensajeAmigable(error)}
              accion={<BotonGrande texto="Reintentar" onPress={cargar} />} />
          ) : lista === null ? <Cargando /> : visibles.length ? (
            <Seccion titulo={`${SEGMENTOS.find((x) => x.id === vista)?.label} · ${visibles.length}`}>
              {errorEsperado ? <Aviso tono="cuidado" texto="No se pudo calcular lo que le toca a cada quien. La lista de boletas sigue al día." /> : null}
              {visibles.map((f) => (
                <View key={f.employee_id} style={{ gap: 2 }}>
                  <Persona emp={f.emp} nombre={f.nombre}
                    detalle={[f.sucursal, f.fecha_ingreso ? `desde ${fecha(f.fecha_ingreso)}` : null, esQ25 ? f.periodo : f.antiguedad, f.contrato_desde ? `contrato ${fecha(f.contrato_desde)}` : null].filter(Boolean).join(' · ')}
                    onPress={f.boleta?.url ? () => abrir(f.boleta.url) : undefined}
                    derecha={(
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{dinero(f.calculado)}</Text>
                        <Text style={{ fontSize: 13, fontWeight: '600', color: f.estado === 'difiere' ? MARCA.rojo : f.estado === 'falta' ? MARCA.ambar : colorSistema.texto2 }}>
                          {f.estado === 'no_lleva' ? 'No lleva' : f.estado === 'falta' ? 'Falta' : f.estado === 'difiere' ? `Boleta ${dinero(f.boleta?.monto)}` : 'Coincide'}
                        </Text>
                      </View>
                    )} />
                  <Text style={{ color: colorSistema.texto2, fontSize: 13, marginLeft: 48 }}>
                    {[f.rango, f.salario_mensual != null ? `${formatMoney(Number(f.salario_mensual))} al mes` : null,
                      f.salario_diario != null ? `${formatMoney(Number(f.salario_diario))} al día` : null].filter(Boolean).join(' · ')}
                  </Text>
                  {f.estado === 'difiere' ? (
                    <Text style={{ color: MARCA.rojo, fontSize: 13, marginLeft: 48 }}>{`No coincide: ${f.diferencias.map((d) => d.texto.toLowerCase()).join(', ')}`}</Text>
                  ) : null}
                  {f.motivo ? <Text style={{ color: f.estado === 'no_lleva' ? colorSistema.texto2 : MARCA.ambar, fontSize: 13, marginLeft: 48 }}>{f.motivo}</Text> : null}
                </View>
              ))}
              <BotonGrande borde texto="Compartir la lista" onPress={compartir} />
              <BotonGrande borde texto={armando ? 'Armando el PDF…' : 'PDF por sucursal'} deshabilitado={armando || !filas.length} onPress={alPedirPdf} />
              {eligiendoSala ? (
                <>
                  <Opciones valor={salaPdf} onCambiar={setSalaPdf} opciones={[{ id: 'todas', label: 'Todas las sucursales' }, ...salasConFilas]} />
                  <BotonGrande texto="Armar y compartir" deshabilitado={armando} onPress={() => pdfPorSucursal(salaPdf)} />
                </>
              ) : null}
            </Seccion>
          ) : (
            <Vacio titulo={vista === 'faltan' ? 'Todos los empleados activos tienen su boleta'
              : vista === 'difieren' ? 'Todas las boletas coinciden con lo calculado' : 'Sin empleados activos'} />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
