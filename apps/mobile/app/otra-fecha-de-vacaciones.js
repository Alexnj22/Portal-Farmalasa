// Pedir otra fecha para las vacaciones propias, NATIVO — «Pedir otra fecha» de
// «Mis documentos». Se elige desde qué día y el motivo; los días son los mismos
// y completos. La responde Talento Humano. Qué se puede pedir lo decide la base.
import { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { fechaTexto, hoySV, sumarDias } from '@nucleo/utils/fecha';
import { AVISO_DE_CHOQUE, faltaParaOtraFecha, finDeLasMismas } from '@nucleo/utils/planDeVacaciones';
import { volver } from '../componentes/volver';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Seccion } from '../componentes/formulario/Piezas';
import Fecha from '../componentes/formulario/Fecha';
import { fallo, listo } from '../componentes/Progreso';

const larga = (f) => fechaTexto(f, { day: 'numeric', month: 'long', year: 'numeric' });

export default function OtraFechaDeVacaciones() {
  const { id, inicio: antes, fin, dias } = useLocalSearchParams();
  const { user } = useAuth();
  const createRequest = useStaffStore((s) => s.createRequest);
  const plan = { id: String(id), start_date: String(antes), end_date: String(fin), days: Number(dias) || 15 };
  const hoy = hoySV();
  const [inicio, setInicio] = useState('');
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const falta = faltaParaOtraFecha(plan, { inicio, motivo }, hoy);

  const enviar = async () => {
    if (falta || enviando) return;
    setEnviando(true);
    const r = await createRequest(user.id, 'VACATION_CHANGE', { vacation_plan_id: plan.id, requested_start: inicio }, motivo.trim());
    setEnviando(false);
    // El motivo que dio la base queda en el aviso del núcleo, que la app no dibuja.
    if (!r) { fallo('No se envió la solicitud', useToastStore.getState().message || 'Intenta de nuevo.'); return; }
    listo('Solicitud enviada', r.metadata?.choca ? `${AVISO_DE_CHOQUE} Puede que no se apruebe.` : 'La responde Talento Humano.');
    volver('/mis-documentos');
  };

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Pedir otra fecha', headerLargeTitle: false }} />
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 60 }}
          contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
          <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{`Ahora son del ${larga(plan.start_date)} al ${larga(plan.end_date)}.`}</Text>
          <Seccion titulo="Fecha nueva" pie={inicio ? `Hasta el ${larga(finDeLasMismas(plan, inicio))}, ${plan.days} días.` : null}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={{ color: colorSistema.texto, fontSize: 16 }}>Empezar el</Text>
              <Fecha valor={inicio || plan.start_date} desde={sumarDias(hoy, 1)} hasta={sumarDias(hoy, 730)} onCambiar={setInicio} />
            </View>
          </Seccion>
          <Seccion titulo="Motivo">
            <Campo value={motivo} onChangeText={setMotivo} placeholder="Por qué necesitas otra fecha" />
          </Seccion>
          {falta && (inicio || motivo) ? <Aviso tono="nota" texto={falta.texto} /> : null}
          <BotonGrande texto={enviando ? 'Enviando…' : 'Enviar'} onPress={enviar} deshabilitado={!!falta || enviando} />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
