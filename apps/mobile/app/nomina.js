// Nómina, NATIVO — `PayrollView`: las quincenas con su estado y su fecha de
// pago (se elige tocando la tarjeta del período), los cuatro totales del
// portal (salario ordinario A, extras y otros B, deducciones y total a pagar),
// el aviso de horas sin aprobar del período, y cada persona con su cargo y su
// líquido. Tocar a alguien abre su boleta (`boleta/[id]`).
//
// Acciones que ya viven acá, con la MISMA función del store que el portal
// (`updatePayrollPeriodStatus`) y con confirmación: Aprobar (borrador con
// renglones) y Marcar pagada (aprobada). «Todas las boletas» arma el MISMO
// papel del portal (`documentoDeBoletas`) en un PDF para compartir o imprimir,
// y lo mismo la planilla impresa —global, o de una sala desde «Papeles» en su
// encabezado— (`documentoDePlanilla`),
// y se anota como egreso.
//
// También, con la llave de aprobar o editar la nómina: abrir una quincena
// (`nomina/periodo`), Generar / Regenerar con `generatePayrollEntries` (con
// confirmación y avisando antes las horas sin aprobar; regenerar respeta las
// filas ya editadas, como en el portal), editar la fila de una persona
// (mantener presionada → `nomina/fila/[id]`) y el CSV del banco
// (`csvDelBanco`, el MISMO texto que baja el portal; sin la llave de aprobar
// las cuentas salen como ****).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActionSheetIOS, Alert, ScrollView, Share, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { File, Paths } from 'expo-file-system';
import { router, Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { fetchUnapprovedTimesheetsCount } from '@nucleo/data/payroll';
import { registrarEgreso } from '@nucleo/data/egreso';
import { leerPermisoAguinaldo } from '@nucleo/data/aguinaldo';
import { ESTADO_PLANILLA, advertenciasDePlanilla, cobraPorServicios, csvDelBanco, extrasDeLaFila, filasDeLaQuincena, ordenDeCargo, pendienteDeTH, rotuloDePeriodo, totalesDePlanilla } from '@nucleo/utils/planilla';
import { documentoDeBoletas } from '@nucleo/utils/boletaDePapel';
import { documentoDePlanilla } from '@nucleo/utils/planillaDePapel';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable, mensajeSiHay } from '@nucleo/utils/errorMessages';
import { ordenDeSala } from '@nucleo/constants/erp';
import { plural } from '@nucleo/utils/plural';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { BotonGrande, Cargando, Vacio } from '../componentes/formulario/Piezas';
import { Pildora } from '../componentes/avisos/Piezas';
import Kpi, { FilaDeKpis } from '../componentes/inicio/Kpi';
import AjustesDePlanilla from '../componentes/nomina/AjustesDePlanilla';
import Avatar from '../componentes/Avatar';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';
import { colorDeVariante } from '../componentes/colorDeVariante';
import { compartirPdf, imprimirPapel } from '../componentes/pdf';
import { fallo, listo, trabajando } from '../componentes/Progreso';
import { MAYUSCULAS } from '../tema/mayusculas';

const r2 = (n) => parseFloat((Number(n) || 0).toFixed(2));
const ESTADOS = [
  { id: 'ALL', label: 'Todos los estados' }, { id: 'DRAFT', label: 'Borrador' },
  { id: 'APPROVED', label: 'Aprobada' }, { id: 'PAID', label: 'Pagada' },
];

export default function Nomina() {
  const { user, getScope, hasPermission } = useAuth();
  const sucursales = useStaffStore((s) => s.branches);
  const empleados = useStaffStore((s) => s.employees);
  const periodos = useStaffStore((s) => s.payrollPeriods);
  const filasLeidas = useStaffStore((s) => s.payrollEntries);
  const cargando = useStaffStore((s) => s.isLoadingPayroll);
  const errorPeriodos = useStaffStore((s) => s.payrollError);
  const errorFilas = useStaffStore((s) => s.payrollEntriesError);
  const generandoDe = useStaffStore((s) => s.generandoPlanillaDe);
  const fetchPayrollPeriods = useStaffStore((s) => s.fetchPayrollPeriods);
  const fetchPayrollEntries = useStaffStore((s) => s.fetchPayrollEntries);
  const updatePayrollPeriodStatus = useStaffStore((s) => s.updatePayrollPeriodStatus);
  const generatePayrollEntries = useStaffStore((s) => s.generatePayrollEntries);
  const puedeVerCuentas = !!hasPermission?.('payroll', 'can_approve');
  const todas = getScope?.('payroll') === 'ALL';
  const puedeDescargar = !!hasPermission?.('payroll_descargar');
  // Las boletas las ve sólo quien ve toda la red: lo dice la base, como en el portal.
  const tieneModuloAguinaldo = !!hasPermission?.('aguinaldo', 'can_view');
  const [puedeVerAguinaldo, setPuedeVerAguinaldo] = useState(false);
  useEffect(() => {
    if (!tieneModuloAguinaldo) return undefined;
    let vivo = true;
    leerPermisoAguinaldo().then((p) => { if (vivo) setPuedeVerAguinaldo(p.ver); });
    return () => { vivo = false; };
  }, [tieneModuloAguinaldo]);
  // Crear una quincena exige EDITAR (la policy de payroll_periods pide can_edit).
  const puedeEditar = !!hasPermission?.('payroll', 'can_edit');
  const puedeDecidir = !!(hasPermission?.('payroll', 'can_approve') || hasPermission?.('payroll', 'can_edit'));
  const [periodoId, setPeriodoId] = useState(null);
  const [estadoFiltro, setEstadoFiltro] = useState('ALL');
  const [salaElegida, setSala] = useState('ALL');
  const sala = todas ? salaElegida : String(user?.branchId ?? '');
  const [texto, setTexto] = useState('');
  const [recargando, setRecargando] = useState(false);
  const [sinAprobar, setSinAprobar] = useState(null);
  // Sin esa lectura no se sabe si quedan horas por aprobar: se dice.
  const [horasSinLeer, setHorasSinLeer] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => { fetchPayrollPeriods(); }, [fetchPayrollPeriods]);
  const lista = useMemo(() => [...(periodos || [])]
    .filter((p) => estadoFiltro === 'ALL' || (p.status || 'DRAFT') === estadoFiltro)
    .sort((a, b) => String(b.start_date).localeCompare(String(a.start_date))), [periodos, estadoFiltro]);
  const periodo = lista.find((p) => p.id === periodoId) ?? lista[0] ?? null;
  // Manda la quincena que trae cada fila, no la elegida en pantalla.
  const entradas = useMemo(() => filasDeLaQuincena(filasLeidas, periodo?.id), [filasLeidas, periodo?.id]);
  useEffect(() => { if (periodo?.id) fetchPayrollEntries(periodo.id); }, [periodo?.id, fetchPayrollEntries]);

  // Las horas sin aprobar del período: si las hay, la planilla se armaría
  // sobre un dato que nadie revisó (el mismo aviso que el portal).
  useEffect(() => {
    if (!periodo?.start_date || !periodo?.end_date) { setSinAprobar(null); return undefined; }
    let vivo = true;
    setSinAprobar(null);
    setHorasSinLeer(false);
    fetchUnapprovedTimesheetsCount(periodo.start_date, periodo.end_date).then(({ count, error }) => {
      if (!vivo) return;
      if (error) mensajeAmigable(error); // avisa a Soporte
      setHorasSinLeer(!!error);
      setSinAprobar(error ? null : count ?? 0);
    });
    return () => { vivo = false; };
  }, [periodo?.id, periodo?.start_date, periodo?.end_date]);

  // La ficha VIVA de cada persona (cargo y sueldo): la copia pegada a la fila
  // puede haberse armado antes de que el arranque trajera los salarios.
  const fichaPorId = useMemo(() => new Map((empleados || []).map((e) => [String(e.id), e])), [empleados]);
  const conFicha = useMemo(() => (entradas || []).map((e) => ({ ...e, employee: { ...(e.employee || {}), ...(fichaPorId.get(String(e.employee_id)) || {}) } })), [entradas, fichaPorId]);

  const nombreSala = (id) => (sucursales || []).find((b) => String(b.id) === String(id))?.name ?? 'Sin sucursal';
  const visibles = useMemo(() => conFicha
    .filter((e) => sala === 'ALL' || String(e.employee?.branchId ?? e.employee?.branch_id ?? e.branch_id) === sala)
    .filter((e) => !texto.trim() || tokenMatch(texto.trim(), e.employee?.name, e.employee?.code)), [conFicha, sala, texto]);
  const t = totalesDePlanilla(visibles);
  const totalB = visibles.reduce((s, e) => s + r2(e.subtotal_b), 0);
  const totalA = visibles.reduce((s, e) => s + r2(e.subtotal_a), 0);
  const porSala = useMemo(() => {
    const m = new Map();
    for (const e of visibles) { const k = String(e.employee?.branchId ?? e.employee?.branch_id ?? e.branch_id ?? ''); if (!m.has(k)) m.set(k, []); m.get(k).push(e); }
    return [...m.entries()].sort((a, b) => ordenDeSala(Number(a[0])) - ordenDeSala(Number(b[0])))
      .map(([k, l]) => [k, l.sort((x, y) => ordenDeCargo(x.employee) - ordenDeCargo(y.employee))]);
  }, [visibles]);
  const grupos = [
    { id: 'estado', titulo: 'Estado', activa: estadoFiltro, porDefecto: 'ALL', onCambiar: (v) => { setEstadoFiltro(v); setPeriodoId(null); }, opciones: ESTADOS },
    ...(todas ? [{ id: 'sala', titulo: 'Sucursal', activa: salaElegida, porDefecto: 'ALL', onCambiar: setSala,
      opciones: [{ id: 'ALL', label: 'Todas' }, ...[...(sucursales || [])].sort((a, b) => ordenDeSala(a.id) - ordenDeSala(b.id)).map((b) => ({ id: String(b.id), label: b.name }))] }] : []),
  ];
  const estadoKey = periodo?.status || 'DRAFT';
  const estado = ESTADO_PLANILLA[estadoKey] ?? null;
  const conRenglones = (entradas || []).length > 0;
  // Mientras se genera, sus filas están a medias: ni papeles ni aprobar.
  const armandose = generandoDe != null && generandoDe === periodo?.id;

  const recargar = useCallback(async () => {
    setRecargando(true);
    // Las dos a la vez: si se elige otra quincena mientras tanto, gana la otra.
    await Promise.all([fetchPayrollPeriods(), periodo?.id ? fetchPayrollEntries(periodo.id) : null]);
    setRecargando(false);
  }, [fetchPayrollPeriods, fetchPayrollEntries, periodo?.id]);

  const cambiarEstado = (status) => {
    const aprobar = status === 'APPROVED';
    // Con horas sin aprobar la base no la deja aprobar: se dice antes de tocar.
    if (aprobar && sinAprobar > 0) {
      fallo('Falta aprobar horas', `Hay ${sinAprobar} hoja${sinAprobar === 1 ? '' : 's'} de horas sin aprobar en este período.`);
      return;
    }
    const aviso = `¿Seguro que quieres ${aprobar ? 'aprobar' : 'marcar como pagada'} «${periodo.name || rotuloDePeriodo(periodo.start_date, periodo.end_date)}»?`;
    Alert.alert(aprobar ? 'Aprobar planilla' : 'Marcar como pagada', aviso, [
      { text: 'Cancelar', style: 'cancel' },
      { text: aprobar ? 'Aprobar' : 'Marcar pagada', onPress: async () => {
        setOcupado(true);
        trabajando(aprobar ? 'Aprobando…' : 'Marcando como pagada…');
        try {
          await updatePayrollPeriodStatus(periodo.id, status);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          listo('Listo', `Planilla ${aprobar ? 'aprobada' : 'marcada como pagada'}.`);
          await fetchPayrollPeriods();
        } catch (e) {
          fallo('No se pudo actualizar el estado', mensajeAmigable(e, 'Intenta de nuevo.'));
        } finally { setOcupado(false); }
      } },
    ]);
  };

  // Generar (o regenerar) la planilla del período. Escribe todas las filas:
  // confirmación siempre, y si hay horas sin aprobar se avisa ANTES, porque
  // la planilla saldría armada sobre un dato que nadie revisó.
  const generar = () => {
    if (!puedeEditar) return;
    const re = conRenglones;
    const nombre = periodo.name || rotuloDePeriodo(periodo.start_date, periodo.end_date);
    const alcance = sala === 'ALL' ? 'todas las sucursales' : nombreSala(sala);
    const avisoHoras = sinAprobar > 0 ? `\n\nHay ${sinAprobar} hoja${sinAprobar === 1 ? '' : 's'} de horas sin aprobar en este período.` : horasSinLeer ? '\n\nNo se pudo revisar si quedan horas sin aprobar.' : '';
    Alert.alert(re ? 'Regenerar la planilla' : 'Generar la planilla',
      `«${nombre}», ${alcance}. ${re ? 'Se recalculan las filas que no se editaron a mano.' : 'Se arma una fila por persona con sus horas aprobadas.'}${avisoHoras}`, [
        { text: 'Cancelar', style: 'cancel' },
        { text: re ? 'Regenerar' : 'Generar', style: sinAprobar > 0 ? 'destructive' : 'default', onPress: async () => {
          setOcupado(true);
          trabajando(re ? 'Regenerando…' : 'Generando…');
          try {
            const r = await generatePayrollEntries(periodo.id, sala === 'ALL' ? null : sala);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            const revisar = advertenciasDePlanilla(r);
            if (revisar) listo('Planilla generada con advertencias', revisar);
            else listo('Planilla generada', nombre);
          } catch (e) {
            fallo('No se pudo generar', mensajeAmigable(e, 'Intenta de nuevo.'));
          } finally { setOcupado(false); }
        } },
      ]);
  };

  // El CSV del banco: el mismo texto del portal (`csvDelBanco`), compartido
  // con la hoja del sistema y anotado como la salida más sensible que es.
  const csvBanco = async () => {
    if (!visibles.length || !periodo) return;
    try {
      const nombre = `planilla-banco-${String(periodo.name || rotuloDePeriodo(periodo.start_date, periodo.end_date)).replace(/[\\/:*?"<>|]+/g, '-')}.csv`;
      const f = new File(Paths.cache, nombre);
      if (f.exists) f.delete();
      f.create();
      f.write(csvDelBanco(visibles, { cuentasVisibles: puedeVerCuentas, periodo }));
      const r = await Share.share({ url: f.uri, title: nombre });
      if (r.action === Share.sharedAction) {
        registrarEgreso('planilla_banco', { formato: 'csv', filas: visibles.length, detalle: { periodo: periodo.name || null, cuentas_visibles: puedeVerCuentas, via: 'app' } });
      }
    } catch (e) { fallo('No se pudo armar el CSV', mensajeSiHay(e, '')); }
  };

  const papeles = () => {
    Haptics.selectionAsync().catch(() => {});
    const deSala = sala !== 'ALL';
    ActionSheetIOS.showActionSheetWithOptions(
      { options: ['Todas las boletas', deSala ? 'Planilla de la sucursal' : 'Planilla global', 'CSV del banco', 'Cancelar'], cancelButtonIndex: 3 },
      (i) => {
        if (i === 0) boletas(visibles, sala === 'ALL' ? null : sala);
        else if (i === 1) planilla(visibles, deSala ? sala : undefined);
        else if (i === 2) csvBanco();
      },
    );
  };

  // Un papel (boletas o planilla): compartir el PDF o mandarlo a AirPrint, y
  // anotarlo como salida de datos.
  const repartir = (html, nombre, filas, salaK, que) => {
    const anotar = (formato) => registrarEgreso('nomina', { formato, filas, detalle: { periodo: periodo.id, sala: salaK ?? null, papel: que, via: 'app' } });
    ActionSheetIOS.showActionSheetWithOptions(
      { title: nombre, options: ['Compartir PDF', 'Imprimir', 'Cancelar'], cancelButtonIndex: 2 },
      async (i) => {
        try {
          if (i === 0) { if (await compartirPdf({ html: html(), nombre })) anotar('pdf'); }
          else if (i === 1) { if (await imprimirPapel(html())) anotar('impresion'); }
        } catch (e) { fallo('No se pudo armar el papel', mensajeSiHay(e, '')); }
      },
    );
  };
  const boletas = (lista, salaK) => {
    if (!lista.length || !periodo) return;
    Haptics.selectionAsync().catch(() => {});
    repartir(() => documentoDeBoletas(lista, periodo, sucursales || []),
      `Boletas ${salaK ? `${nombreSala(salaK)} ` : ''}${rotuloDePeriodo(periodo.start_date, periodo.end_date)}`, lista.length, salaK, 'boletas');
  };
  // La planilla impresa del portal (`documentoDePlanilla`): global, o de una
  // sala (`salaK` = su id; '' = «Otras áreas»).
  const planilla = (lista, salaK) => {
    if (!lista.length || !periodo) return;
    Haptics.selectionAsync().catch(() => {});
    const opciones = salaK === undefined ? {} : { sala: (sucursales || []).find((b) => String(b.id) === String(salaK)) || null };
    repartir(() => documentoDePlanilla(lista, periodo, sucursales || [], opciones),
      `Planilla ${salaK === undefined ? 'global' : nombreSala(salaK)} ${rotuloDePeriodo(periodo.start_date, periodo.end_date)}`, lista.length, salaK, 'planilla');
  };
  const papelesDeSala = (k, l) => {
    Haptics.selectionAsync().catch(() => {});
    ActionSheetIOS.showActionSheetWithOptions(
      { title: nombreSala(k), options: ['Boletas de la sucursal', 'Planilla de la sucursal', 'Cancelar'], cancelButtonIndex: 2 },
      (i) => { if (i === 0) boletas(l, k); else if (i === 1) planilla(l, k); },
    );
  };

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_NATIVA, title: 'Nómina', headerLargeTitle: true,
        headerSearchBarOptions: {
          placeholder: 'Nombre o código', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto(''),
        },
      }} />
      <MenuDeFiltros grupos={grupos} extra={puedeDescargar && conRenglones && !armandose ? { icono: 'printer', etiqueta: 'Boletas y banco', onPress: papeles }
        : puedeEditar ? { icono: 'plus', etiqueta: 'Nueva quincena', onPress: () => router.push('/nomina/periodo') } : null} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 12, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={recargar} />}>
        <FiltrosActivos grupos={grupos} />

        {/* Las quincenas, como la columna «Períodos» del portal: estado y pago. */}
        {lista.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, gap: 10 }}>
            {lista.slice(0, 24).map((p) => {
              const activo = p.id === periodo?.id;
              const e = ESTADO_PLANILLA[p.status || 'DRAFT'] ?? ESTADO_PLANILLA.DRAFT;
              return (
                <Pressable key={p.id} onPress={() => { Haptics.selectionAsync().catch(() => {}); setPeriodoId(p.id); }}
                  style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.97 : 1 }] })}>
                  <Vidrio radio={16} interactivo tinte={activo ? `${MARCA.azul}59` : undefined}>
                    <View style={{ padding: 12, width: 190, gap: 4 }}>
                      <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '700' }}>{p.name || rotuloDePeriodo(p.start_date, p.end_date)}</Text>
                      <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{p.pay_date ? `Pago: ${fechaTexto(p.pay_date, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Sin fecha de pago'}</Text>
                      <View style={{ flexDirection: 'row' }}><Pildora texto={e.label} color={colorDeVariante(e.variante)} /></View>
                    </View>
                  </Vidrio>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {periodo ? (
          <View style={{ marginHorizontal: 20, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 18, fontWeight: '800' }}>{periodo.name || rotuloDePeriodo(periodo.start_date, periodo.end_date)}</Text>
              {estado ? <Pildora texto={estado.label} color={colorDeVariante(estado.variante)} /> : null}
            </View>
            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
              {[`${fechaTexto(periodo.start_date, { day: 'numeric', month: 'short' })} → ${fechaTexto(periodo.end_date, { day: 'numeric', month: 'short', year: 'numeric' })}`,
                periodo.pay_date ? `pago ${fechaTexto(periodo.pay_date, { day: 'numeric', month: 'short' })}` : null].filter(Boolean).join(' · ')}
            </Text>
          </View>
        ) : null}

        {periodo && sinAprobar > 0 ? (
          <Pressable onPress={() => router.push('/auditoria-de-tiempos')} style={{ marginHorizontal: 16 }}>
            <Vidrio radio={16} tinte="rgba(247,144,9,0.18)">
              <View style={{ padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ flex: 1, color: MARCA.ambar, fontSize: 14, fontWeight: '700' }}>
                  {`${sinAprobar} hoja${sinAprobar === 1 ? '' : 's'} de horas sin aprobar en este período`}
                </Text>
                <Text style={{ color: MARCA.ambar, fontSize: 13, fontWeight: '600' }}>Revisar ›</Text>
              </View>
            </Vidrio>
          </Pressable>
        ) : null}

        {periodo && estadoKey === 'DRAFT' ? <AjustesDePlanilla empleados={empleados} puedeEditar={puedeEditar} usuarioId={user?.id} version={entradas} /> : null}

        {/* Las boletas de aguinaldo firmadas: su propia pantalla (2026-12-18). */}
        {puedeVerAguinaldo ? <Pressable onPress={() => { Haptics.selectionAsync().catch(() => {}); router.push('/nomina/aguinaldo'); }} style={{ marginHorizontal: 16 }}
          accessibilityRole="button" accessibilityLabel="Aguinaldo">
          <Vidrio radio={16}>
            <View style={{ minHeight: 44, paddingHorizontal: 14, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>Aguinaldo</Text>
              <Text style={{ color: MARCA.azulClaro, fontSize: 13, fontWeight: '600' }}>Boletas ›</Text>
            </View>
          </Vidrio>
        </Pressable> : null}

        {periodo && conRenglones ? (
          <>
            <FilaDeKpis>
              <Kpi icono="Landmark" rotulo="Sal. ordinario" valor={formatMoney(totalA)} color={MARCA.azulClaro} apoyo="subtotal A" />
              <Kpi icono="TrendingUp" rotulo="Extras / Otros" valor={formatMoney(totalB)} color={MARCA.violetaClaro} apoyo="subtotal B" />
            </FilaDeKpis>
            <FilaDeKpis>
              <Kpi icono="DollarSign" rotulo="Deducciones" valor={formatMoney(t.descuentos)} color={MARCA.rojo} apoyo="ISSS, AFP, renta y otros" />
              <Kpi icono="Wallet" rotulo="Total a pagar" valor={formatMoney(t.liquido)} color={MARCA.verde} apoyo={`${t.personas} persona${t.personas === 1 ? '' : 's'}`} />
            </FilaDeKpis>
          </>
        ) : null}

        {/* Sólo en borrador: regenerar una aprobada cambiaba sus montos sin
            que nadie la volviera a aprobar (auditoría 2026-10-21). */}
        {/* Generar escribe `payroll_entries`: la misma llave `can_edit` que el portal. */}
        {/* Hasta terminar de leer no se sabe si ya está armada. */}
        {periodo && puedeEditar && estadoKey === 'DRAFT' && !errorFilas && (!cargando || conRenglones || ocupado || armandose) ? (
          <View style={{ marginHorizontal: 16 }}>
            <BotonGrande texto={conRenglones ? 'Regenerar la planilla' : 'Generar la planilla'} borde color={MARCA.azulClaro} onPress={generar} deshabilitado={ocupado} />
          </View>
        ) : null}

        {periodo && conRenglones && !armandose && ((estadoKey === 'DRAFT' && puedeVerCuentas) || (estadoKey === 'APPROVED' && puedeDecidir)) ? (
          <View style={{ marginHorizontal: 16 }}>
            {estadoKey === 'DRAFT'
              ? <BotonGrande texto="Aprobar planilla" color={MARCA.verde} onPress={() => cambiarEstado('APPROVED')} deshabilitado={ocupado} />
              : <BotonGrande texto="Marcar como pagada" onPress={() => cambiarEstado('PAID')} deshabilitado={ocupado} />}
          </View>
        ) : null}

        {(cargando && !(entradas || []).length) || periodos == null ? <Cargando /> : porSala.map(([k, l]) => (
          <View key={k} style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: 20, marginTop: 4 }}>
              <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 13, fontWeight: '600', textTransform: MAYUSCULAS, letterSpacing: 0.4 }}>
                {`${nombreSala(k)} · ${formatMoney(l.reduce((s, e) => s + Number(e.net_pay || 0), 0))}`}
              </Text>
              {puedeDescargar && !armandose ? (
                <Pressable hitSlop={8} onPress={() => papelesDeSala(k, l)} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}>
                  <Text style={{ color: MARCA.azulClaro, fontSize: 14, fontWeight: '700' }}>Papeles</Text>
                </Pressable>
              ) : null}
            </View>
            <View style={{ marginHorizontal: 16 }}>
              <Vidrio radio={20}>
                <View style={{ padding: 12, gap: 10 }}>
                  {l.map((e, i) => (
                    <Pressable key={e.id} onPress={() => { Haptics.selectionAsync().catch(() => {}); router.push({ pathname: '/boleta/[id]', params: { id: String(e.id) } }); }}
                      onLongPress={puedeDecidir && estadoKey !== 'PAID' ? () => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); router.push({ pathname: '/nomina/fila/[id]', params: { id: String(e.id) } }); } : undefined}
                      delayLongPress={350}
                      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, paddingTop: i ? 10 : 0, opacity: pressed ? 0.7 : 1 })}>
                      <Avatar empleado={e.employee ?? { name: '?' }} tamano={36} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{e.employee?.name ? shortEmployeeName(e.employee) : 'Sin datos'}</Text>
                        {e.employee?.role ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{e.employee.role}</Text> : null}
                        <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>
                          {[plural(e.days_worked ?? '—', 'día', 'días'), extrasDeLaFila(e) ? `extras ${formatMoney(extrasDeLaFila(e))}` : null, `desc. ${formatMoney(e.total_deductions)}`].filter(Boolean).join(' · ')}
                        </Text>
                        {e.status === 'EDITED' ? <Text style={{ color: MARCA.ambar, fontSize: 11, fontWeight: '700' }}>Editada</Text> : null}
                        {cobraPorServicios(e) ? <Text style={{ color: colorSistema.texto2, fontSize: 11, fontWeight: '700' }}>Por servicios</Text> : null}
                        {pendienteDeTH(e) ? <Text style={{ color: MARCA.rojo, fontSize: 11, fontWeight: '700' }}>{pendienteDeTH(e)}</Text> : null}
                      </View>
                      <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(e.net_pay)}</Text>
                    </Pressable>
                  ))}
                </View>
              </Vidrio>
            </View>
          </View>
        ))}
        {errorPeriodos ? <Vacio icono="AlertTriangle" titulo="No se pudo cargar la planilla" detalle={mensajeAmigable(errorPeriodos)} accion={{ texto: 'Volver a intentar', onPress: recargar }} />
          : errorFilas && periodo ? <Vacio icono="AlertTriangle" titulo="No se pudo cargar esta planilla" detalle={mensajeAmigable(errorFilas)} accion={{ texto: 'Volver a intentar', onPress: recargar }} /> : null}
        {periodos && !periodo && !errorPeriodos ? <Vacio>{estadoFiltro === 'ALL' ? 'Todavía no hay planillas' : 'Ninguna planilla en ese estado'}</Vacio> : null}
        {periodo && !cargando && !visibles.length && !errorFilas ? <Vacio>Esta planilla todavía no tiene personas</Vacio> : null}
        {puedeDecidir && periodo ? (
          <View style={{ marginHorizontal: 16, marginTop: 8, gap: 10 }}>
            {conRenglones && estadoKey !== 'PAID' ? <Text style={{ color: colorSistema.texto2, fontSize: 12, textAlign: 'center' }}>Mantén presionada a una persona para editar su fila.</Text> : null}
            {puedeEditar ? <BotonGrande texto="Nueva quincena" borde color={MARCA.azulClaro} onPress={() => router.push('/nomina/periodo')} /> : null}
          </View>
        ) : null}
      </ScrollView>
    </>
  );
}
