// Antes de quitar un feriado, o de cambiarle el día o las sucursales (`cambio`): qué dice la ley, a cuántos afecta y por qué se
// quita. El gemelo del diálogo del portal (`schedule-tabs/components/QuitarFeriado.jsx`),
// con los mismos textos. Sólo Talento Humano; la base lo vuelve a comprobar todo.
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { feriadoPorQuitar } from '@nucleo/data/system';
import { useStaffStore } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { motivoCompleto, resumenDelCambio, textoDeQuitarFeriado } from '@nucleo/utils/quitarFeriado';
import ConAurora from '../ConAurora';
import EncabezadoDeHoja from '../EncabezadoDeHoja';
import { colorSistema } from '../Formulario';
import { MARCA } from '../inicio/marca';
import { fallo, listo } from '../Progreso';
import { Aviso, BotonGrande, Campo, Cargando, Seccion } from './Piezas';

export default function QuitarFeriado({ feriado, cambio = null, onCerrar, onListo }) {
  const deleteHoliday = useStaffStore((s) => s.deleteHoliday);
  const updateHoliday = useStaffStore((s) => s.updateHoliday);
  const sucursales = useStaffStore((s) => s.branches);
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(null);
  const [motivo, setMotivo] = useState('');
  const [quitando, setQuitando] = useState(false);

  useEffect(() => {
    let vigente = true;
    feriadoPorQuitar(feriado.id)
      .then((d) => vigente && setDatos(d))
      .catch((e) => vigente && setError(mensajeAmigable(e, 'No se pudo consultar el feriado. Intenta de nuevo.')));
    return () => { vigente = false; };
  }, [feriado.id]);

  const texto = datos && textoDeQuitarFeriado(datos, cambio && resumenDelCambio(cambio, sucursales));
  const cerrar = () => { if (!quitando) onCerrar(); };
  const quitar = async () => {
    setQuitando(true);
    try {
      if (cambio) await updateHoliday(feriado.id, cambio, motivo.trim());
      else await deleteHoliday(feriado.id, motivo.trim());
      listo(cambio ? 'Feriado cambiado' : 'Feriado quitado', feriado.name); onCerrar(); onListo?.();
    } catch (e) { fallo(cambio ? 'No se cambió el feriado' : 'No se quitó el feriado', mensajeAmigable(e, 'Intenta de nuevo.')); setQuitando(false); }
  };
  const letra = { color: colorSistema.texto, fontSize: 15, lineHeight: 21 };

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!quitando} onRequestClose={cerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo={cambio ? 'Cambiar feriado' : 'Quitar feriado'} onCerrar={cerrar} />
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? undefined : 'height'} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 48 }} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled">
            {error ? <Aviso tono="freno" texto={error} /> : !texto ? <Cargando /> : (
              <>
                <Seccion titulo={feriado.name}>
                  <Text style={{ ...letra, fontWeight: '700' }}>{texto.cuando}</Text>
                  <Text style={{ ...letra, color: colorSistema.texto2 }}>{[texto.repite, texto.personas].filter(Boolean).join(' ')}</Text>
                </Seccion>
                {texto.frenado ? <Aviso tono="freno" texto={texto.frenado} /> : (
                  <>
                    <Aviso tono="freno" texto={texto.titulo} />
                    <Seccion titulo={cambio ? 'Donde deje de ser asueto' : 'Qué pasa si lo quitas'}>
                      {texto.consecuencias.map((c) => (
                        <View key={c} style={{ flexDirection: 'row', gap: 8, paddingVertical: 3 }}>
                          <Text style={letra}>•</Text>
                          <Text style={{ ...letra, flex: 1 }}>{c}</Text>
                        </View>
                      ))}
                    </Seccion>
                    <Seccion titulo={cambio ? 'Por qué se cambia' : 'Por qué se quita'}>
                      <Campo value={motivo} onChangeText={setMotivo} placeholder={cambio ? 'Ej: la fecha estaba mal' : 'Ej: se registró dos veces'} accessibilityLabel={cambio ? 'Por qué se cambia' : 'Por qué se quita'} />
                    </Seccion>
                    <BotonGrande texto={cambio ? (quitando ? 'Cambiando…' : 'Cambiar feriado') : (quitando ? 'Quitando…' : 'Quitar feriado')} color={MARCA.rojo} onPress={quitar} deshabilitado={quitando || !motivoCompleto(motivo)} />
                  </>
                )}
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}
