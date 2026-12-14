// Invitación a encender los avisos y a recibir promociones (2026-11-27).
//
// Medido ese día: de 54 clientes con sesión, sólo 10 tenían avisos y 8
// aceptaban promociones. La guía de bienvenida ofrece los avisos UNA vez y
// casi todos la pasaban; 38 nunca respondieron lo de promociones (entraron con
// una ficha que ya existía). Decisión del usuario: pedirlo al entrar.
//
// Reglas para no molestar:
//   · Como mucho 3 veces y con 7 días entre una y otra (`almacen`, por teléfono).
//   · Avisos: no a quien los apagó a propósito en este teléfono (CLAVE_AVISOS = '0').
//   · Promociones: sólo a quien nunca respondió (null). Un «no» se respeta.
//   · Nunca a la sesión de código: el servidor no le deja encender avisos.
//   · En el navegador, sólo si puede recibirlos y el permiso no está negado.
// Promociones nace encendida y un solo botón activa todo (2026-12-14, pedido
// del usuario). Nada se guarda hasta tocarlo: quien ignora la tarjeta o toca
// «Ahora no» sigue sin haber respondido.
import { useEffect, useState } from 'react';
import { Alert, Linking, Platform, Text, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Haptics from 'expo-haptics';
import { Boton, Tarjeta, Texto, Titulo } from './ui';
import { FilaInterruptor, colorSistema } from './sistema';
import Presionable from './Presionable';
import { leer, guardar } from '../lib/almacen';
import { activarAvisos, CLAVE_AVISOS, estadoAvisosWeb } from '../lib/avisos';
import { useSesion } from '../lib/sesion';
import { useAceptacion } from '../lib/aceptacion';
import { useTema } from '../tema/tema';

// «_2» (2026-12-14, aprobado por el usuario): la tarjeta de un solo botón empieza
// su cuenta de nuevo. A quien ya aceptó las dos cosas no le sale igual.
const CLAVE = 'invitacion_avisos_2';
const VECES = 3;
const ESPERA = 7 * 86_400_000;

/**
 * La guía ya preguntó lo mismo (2026-12-14): la tarjeta no sale en esta
 * apertura y espera sus 7 días, como si se hubiera mostrado.
 */
export function posponerInvitacion() {
  useAceptacion.setState({ preguntado: true });
  leer(CLAVE).then((r) => guardar(CLAVE, { veces: Number(r?.veces ?? 0) + 1, ultima: Date.now() }));
}

export default function InvitacionAvisos({ resumen, conCodigo, alGuardar }) {
  const t = useTema();
  const pedir = useSesion((s) => s.pedir);
  const [toca, setToca] = useState(false);
  const [apagadoAqui, setApagadoAqui] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [promos, setPromos] = useState(true);
  const [cerrada, setCerrada] = useState(false);

  const web = estadoAvisosWeb();
  const webPuede = !web || (web.soportado && web.permiso !== 'denied');
  const faltanAvisos = resumen?.acepta_avisos !== true && !apagadoAqui && webPuede;
  const faltanPromos = (resumen?.consentimiento?.promociones ?? null) === null;
  const hayQuePedir = !conCodigo && !!resumen && !resumen.pendiente && (faltanAvisos || faltanPromos);

  // ¿Le toca hoy? Se decide una vez por apertura, y se cuenta al mostrarla.
  useEffect(() => {
    let vivo = true;
    (async () => {
      const recordado = await SecureStore.getItemAsync(CLAVE_AVISOS).catch(() => null);
      if (!vivo) return;
      setApagadoAqui(recordado === '0');
      const r = (await leer(CLAVE)) ?? { veces: 0, ultima: 0 };
      if (!vivo) return;
      setToca(Number(r.veces) < VECES && Date.now() - Number(r.ultima) >= ESPERA);
    })();
    return () => { vivo = false; };
  }, []);

  // Con el reglamento por aceptar, esa pantalla pregunta esto mismo.
  const enLaGuia = useAceptacion((s) => s.pendiente || s.preguntado);
  const visible = toca && hayQuePedir && !cerrada && !enLaGuia;
  const [contada, setContada] = useState(false);
  useEffect(() => {
    if (!visible || contada) return;
    setContada(true);
    leer(CLAVE).then((r) => guardar(CLAVE, { veces: Number(r?.veces ?? 0) + 1, ultima: Date.now() }));
  }, [visible, contada]);

  if (!visible) return null;

  async function activar() {
    if (guardando) return;
    setGuardando(true);
    // Primero los avisos: en la web el permiso sólo se puede pedir dentro del toque.
    const a = faltanAvisos ? await activarAvisos(pedir) : { ok: true };
    const g = faltanPromos ? await pedir('permisos', { promociones: promos }) : { ok: true };
    setGuardando(false);
    if (a.ok || g?.ok) alGuardar?.();
    if (a.ok && g?.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setCerrada(true);
      return;
    }
    if (a.permiso && Platform.OS !== 'web') {
      // En iPhone, negado una vez, el sistema ya no vuelve a preguntar: a Ajustes.
      Alert.alert('Activa las notificaciones', 'Están apagadas para esta app. Enciéndelas en Ajustes.', [
        { text: 'Ahora no', style: 'cancel' },
        { text: 'Abrir Ajustes', onPress: () => { Linking.openSettings().catch(() => {}); } },
      ]);
    } else Alert.alert(a.error ? 'No se activaron las notificaciones' : 'No se guardó', a.error ?? g?.mensaje ?? 'Puedes cambiarlo después en Cuenta.');
  }

  return (
    <Tarjeta>
      <Titulo>No te pierdas nada</Titulo>
      <Texto nivel={2}>Te avisamos cuando ganes puntos, cuando tu reserva esté lista y cuando haya ofertas.</Texto>
      {faltanPromos ? (
        <View style={{ marginHorizontal: -16 }}>
          <FilaInterruptor titulo="Recibir promociones" detalle={resumen?.consentimiento?.textos?.promociones ?? 'Ofertas y descuentos para ti.'}
            valor={promos} alCambiar={setPromos} color={t.color.magenta} />
        </View>
      ) : null}
      <Boton alTocar={activar} cargando={guardando}>{faltanAvisos ? 'Activar notificaciones' : 'Guardar'}</Boton>
      <Presionable onPress={() => setCerrada(true)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Ahora no"
        style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colorSistema.texto2 }}>Ahora no</Text>
      </Presionable>
    </Tarjeta>
  );
}
