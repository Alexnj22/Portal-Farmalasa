// Ingreso en vacaciones, NATIVO — el «Ingreso en Vacaciones» de la ficha del
// portal (`FormVacationRecall`): alguien que está de vacaciones viene a
// trabajar un día. Se eligen la fecha (dentro del período), la entrada,
// la salida, el almuerzo y el motivo; las horas de ese día quedan como horas DEBIDAS a su favor. Se
// guarda con `vacationRecallEmployee`, la misma del portal; las reglas, en el
// núcleo (`reingresoYRecontratacion`).
import { useMemo, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { COMO_SE_CUENTA_EL_INGRESO, faltaParaIngreso, horasDelIngreso, HORAS_DE_INGRESO, ingresoFueraDelPeriodo, textoDeIngresoAutorizado, textoDePrevisto, vacacionEnCurso } from '@nucleo/utils/reingresoYRecontratacion';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Seccion, PantallaSinDato } from '../../componentes/formulario/Piezas';
import Fecha from '../../componentes/formulario/Fecha';
import Hora from '../../componentes/personas/Hora';
import Conmutador from '../../componentes/Interruptor';
import { MARCA } from '../../componentes/inicio/marca';
import { fallo, listo, trabajando } from '../../componentes/Progreso';
import { volver } from '../../componentes/volver';

const larga = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'long', year: 'numeric' }) : '—');

function Renglon({ rotulo, children }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 44 }}>
      <Text style={{ color: colorSistema.texto, fontSize: 16 }}>{rotulo}</Text>
      {children}
    </View>
  );
}

export default function IngresoEnVacaciones() {
  const { id } = useLocalSearchParams();
  const { hasPermission } = useAuth();
  const empleados = useStaffStore((s) => s.employees);
  const registrar = useStaffStore((s) => s.vacationRecallEmployee);
  const emp = useMemo(() => (empleados || []).find((e) => String(e.id) === String(id)), [empleados, id]);
  const [f, setF] = useState({ ...HORAS_DE_INGRESO, recall_date: hoySV(), recall_reason: '' });
  const [enviando, setEnviando] = useState(false);
  if (!emp) return <PantallaSinDato texto="No se encontró a esta persona." />;

  const vac = vacacionEnCurso(emp, hoySV());
  const inicio = vac?.date; const fin = vac?.metadata?.endDate;
  const fuera = ingresoFueraDelPeriodo(f.recall_date, inicio, fin);

  const horas = horasDelIngreso(f);
  const puedeHorarios = !!hasPermission?.('schedules', 'can_edit');
  const poner = (k) => (v) => setF((p) => ({ ...p, [k]: v }));
  const falta = faltaParaIngreso(f, vac);

  const guardar = () => Alert.alert('¿Autorizar el ingreso?', `${shortEmployeeName(emp)} trabaja el ${larga(f.recall_date)}. ${textoDePrevisto(horas)}${COMO_SE_CUENTA_EL_INGRESO}`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Autorizar', onPress: async () => {
      setEnviando(true); trabajando('Registrando…');
      try {
        const r = await registrar(emp.id, f);
        listo('Ingreso autorizado', `${shortEmployeeName(emp)}: ${textoDeIngresoAutorizado(r)}`);
        volver(`/empleado/${emp.id}`);
      } catch (e) { fallo('No se registró', mensajeAmigable(e, 'Error al registrar el ingreso.')); }
      finally { setEnviando(false); }
    } },
  ]);

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Ingreso en vacaciones', headerLargeTitle: false }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 60 }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled">
          <Aviso tono="cuidado" texto={vac ? 'Esta persona está de vacaciones. Las horas que trabaje ese día quedan como horas debidas a su favor.' : 'Esta persona no está de vacaciones hoy.'} />
          <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{shortEmployeeName(emp)}</Text>
          {vac ? <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{`Vacaciones: ${larga(inicio)} → ${larga(fin)}`}</Text> : null}
          <Seccion titulo="Fecha de ingreso">
            <Renglon rotulo="Trabaja el"><Fecha valor={f.recall_date} desde={inicio} hasta={fin} onCambiar={poner('recall_date')} /></Renglon>
            {fuera ? <Aviso tono="cuidado" texto={`La fecha debe estar dentro del período de vacaciones (${larga(inicio)} – ${larga(fin)}).`} /> : null}
          </Seccion>
          <Seccion titulo="Horas">
            <Renglon rotulo="Entra"><Hora valor={f.recall_start} onCambiar={poner('recall_start')} /></Renglon>
            <Renglon rotulo="Sale"><Hora valor={f.recall_end} onCambiar={poner('recall_end')} /></Renglon>
            <Renglon rotulo="Almuerzo"><Conmutador value={f.recall_lunch} onValueChange={poner('recall_lunch')} /></Renglon>
            {f.recall_lunch ? (
              <>
                <Renglon rotulo="Sale a almorzar"><Hora valor={f.recall_lunch_start} onCambiar={poner('recall_lunch_start')} /></Renglon>
                <Renglon rotulo="Regresa"><Hora valor={f.recall_lunch_end} onCambiar={poner('recall_lunch_end')} /></Renglon>
              </>
            ) : null}
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{`${textoDePrevisto(horas)}${COMO_SE_CUENTA_EL_INGRESO}`}</Text>
          </Seccion>
          <Seccion titulo="Motivo">
            <Campo value={f.recall_reason} onChangeText={(t) => setF((p) => ({ ...p, recall_reason: t }))} style={{ minHeight: 80 }}
              placeholder="Ej.: urgencia operativa, cobertura de sucursal, evento especial…" />
          </Seccion>
          {!puedeHorarios ? <Aviso tono="freno" texto="Autorizar un ingreso cambia el horario de ese día. Necesitas permiso para editar Horarios." /> : null}
          {vac && f.recall_start && f.recall_end && f.recall_reason.trim() && falta ? <Aviso tono="freno" texto={falta} /> : null}
          <BotonGrande texto={enviando ? 'Registrando…' : 'Autorizar el ingreso'} color={MARCA.ambar} deshabilitado={!!falta || !puedeHorarios || enviando} onPress={guardar} />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
