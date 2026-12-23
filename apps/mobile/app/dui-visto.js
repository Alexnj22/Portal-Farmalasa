// «DUI visto», NATIVO (2026-12-22) — gemela de
// `src/components/clientes/DialogoDuiVisto.jsx`: la sucursal compara el DUI con
// el que el cliente escribió en la app y pregunta si el teléfono es suyo. Se
// abre desde su ficha, al entregar una reserva (`en=entrega` con su pedido) y
// al canjear puntos. Lo que se dice sale del núcleo (`utils/duiVisto`).
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { confirmarDuiVisto, fetchCuentaPorConfirmar, mensajeDeDuiVisto } from '@nucleo/data/duiVisto';
import { duiLegible, duiPorConfirmar, errorDeTelefonoNuevo, porQueNoSeConfirma, resultadoDeDuiVisto, telefonoLegible } from '@nucleo/utils/duiVisto';
import Indicador from '../componentes/Indicador';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Opciones, Seccion, exigeParametro } from '../componentes/formulario/Piezas';
import { dejarDuiVisto } from '../componentes/clientes/duiVisto';
import { MARCA } from '../componentes/inicio/marca';
import { avisar, cerrarProgreso, listo, trabajando } from '../componentes/Progreso';

function Numero({ texto }) {
  return <Text style={{ color: colorSistema.texto, fontSize: 26, fontWeight: '800', fontVariant: ['tabular-nums'] }} selectable>{texto}</Text>;
}

function DuiVisto() {
  const { id, nombre, en = 'ficha', pedido } = useLocalSearchParams();
  const [cuenta, setCuenta] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [esSuyo, setEsSuyo] = useState('');
  const [nuevo, setNuevo] = useState('');
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    fetchCuentaPorConfirmar(id)
      .then((c) => {
        if (!vivo) return;
        if (duiPorConfirmar(c)) setCuenta(c);
        else setError(porQueNoSeConfirma(c));
      })
      .catch((e) => { if (vivo) setError(mensajeDeDuiVisto(e)); })
      .finally(() => { if (vivo) setCargando(false); });
    return () => { vivo = false; };
  }, [id]);

  const problema = esSuyo === 'no' ? errorDeTelefonoNuevo(nuevo, cuenta?.telefono) : '';
  const puede = esSuyo === 'si' || (esSuyo === 'no' && !problema);

  const confirmar = async () => {
    setOcupado(true); setError(''); trabajando('Confirmando…');
    try {
      const r = await confirmarDuiVisto({ customerId: id, en, pedido: pedido || null, telefonoEsSuyo: esSuyo === 'si', telefonoNuevo: nuevo });
      const m = resultadoDeDuiVisto(r, { en });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      if (m.tipo === 'success') listo(m.titulo, m.texto); else avisar(m.titulo, m.texto);
      dejarDuiVisto({ de: id, customer_id: r?.customer_id ?? null });
      router.back();
    } catch (e) {
      cerrarProgreso();
      console.error('dui-visto: confirmar', e);
      setError(mensajeDeDuiVisto(e));
      setOcupado(false);
    }
  };

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'DUI visto' }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
          contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled">
          {cargando ? <Indicador /> : null}
          {cuenta ? (
            <>
              <Seccion titulo={nombre || 'Cliente'} pie="Si no es el mismo, no confirmes.">
                <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>Pide el DUI. El número tiene que ser este:</Text>
                <Numero texto={duiLegible(cuenta.dui_declarado)} />
              </Seccion>
              <Seccion titulo="¿Es este su teléfono?">
                <Numero texto={telefonoLegible(cuenta.telefono)} />
                <Opciones opciones={[{ id: 'si', label: 'Sí, es suyo' }, { id: 'no', label: 'No es suyo' }]} valor={esSuyo}
                  onCambiar={(v) => { setEsSuyo(v); setError(''); }} />
              </Seccion>
              {esSuyo === 'no' ? (
                <Seccion titulo="Su teléfono">
                  <Campo multiline={false} value={nuevo} keyboardType="phone-pad" placeholder="7777-7777" autoFocus maxLength={12}
                    accessibilityLabel="Su teléfono" onChangeText={(t) => setNuevo(t.replace(/[^\d-]/g, ''))} />
                  {nuevo && problema ? <Text style={{ color: MARCA.rojo, fontSize: 13 }}>{problema}</Text> : null}
                </Seccion>
              ) : null}
            </>
          ) : null}
          {error ? <Aviso tono="freno" texto={error} /> : null}
          {cuenta ? <BotonGrande texto={ocupado ? 'Un momento…' : 'Confirmar DUI'} color={MARCA.verde} deshabilitado={ocupado || !puede} onPress={confirmar} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}

export default exigeParametro(DuiVisto, 'id', { titulo: 'DUI visto', texto: 'No se encontró el cliente.' });
