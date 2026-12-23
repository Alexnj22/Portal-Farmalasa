// Enviar facturas por correo (2026-10-09). Una hoja con los correos que el
// cliente ya usó —el de su ficha primero—, un campo para uno nuevo y el botón
// de enviar. Los correos guardados viven en el SERVIDOR (`app_cliente_correos`,
// acción `correos_lista`): así siguen ahí al cambiar de teléfono. Se guardan
// solos al enviar; mantener presionado uno (o el ícono de basura) lo quita.
//
// El envío lo hace la función (`facturas_enviar`): valida que las facturas
// sean de esta cuenta, el correo y los topes (30 facturas, 10 correos al día).
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, ScrollView, Text, TextInput, View } from 'react-native';
import Hoja from './Hoja';
import Presionable from './Presionable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import Icono from './Icono';
import { colorSistema } from './sistema';
import { Boton, RADIO, Seccion } from './ui';
import { useSesion } from '../lib/sesion';
import { suave, useTema } from '../tema/tema';
import AireArriba from './AireArriba';

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const limpiar = (v) => String(v ?? '').trim().toLowerCase();

/** `ids`: lo que se envía (ids de factura o «muestra-N»); `resumen`: el rótulo de arriba. */
export default function EnviarCorreoHoja({ ids, resumen, alCerrar, alEnviar }) {
  const t = useTema();
  const ins = useSafeAreaInsets();
  const pedir = useSesion((s) => s.pedir);
  const [correos, setCorreos] = useState(null);
  const [elegido, setElegido] = useState(null);
  const [nuevo, setNuevo] = useState('');
  const [tocadoNuevo, setTocadoNuevo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);
  const [hecho, setHecho] = useState(null);
  const campo = useRef(null);
  // Del token del sistema (2026-11-04), no un hex a mano: el mismo tono.
  const fondo = colorSistema.fondo;
  // El candado del envío es una REF (2026-11-04): con el estado, dos toques
  // antes del siguiente render mandaban el correo dos veces. Se toma en la
  // primera línea y se suelta en `finally`, como el carrito.
  const enviandoYa = useRef(false);
  const superficie = t.oscuro ? '#1E1B24' : '#FFFFFF';

  useEffect(() => {
    let vivo = true;
    pedir('correos_lista').then((r) => {
      if (!vivo) return;
      const lista = r?.ok ? r.correos ?? [] : [];
      setCorreos(lista);
      if (lista.length) setElegido(lista[0].correo);
    });
    return () => { vivo = false; };
  }, [pedir]);

  const escrito = limpiar(nuevo);
  const usandoNuevo = escrito.length > 0;
  const nuevoValido = CORREO.test(escrito) && escrito.length <= 254;
  const destino = usandoNuevo ? (nuevoValido ? escrito : null) : elegido;

  const elegir = (c) => { Haptics.selectionAsync().catch(() => {}); setElegido(c); setNuevo(''); setTocadoNuevo(false); setError(null); };

  const borrar = (c) => {
    if (c.de_ficha) { Alert.alert('Es tu correo registrado', 'Para cambiarlo, pídelo en tu sucursal.'); return; }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    Alert.alert('¿Quitar este correo?', `${c.correo} ya no aparecerá en la lista.`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Quitar', style: 'destructive', onPress: async () => {
          const r = await pedir('correo_borrar', { correo: c.correo });
          if (!r?.ok) { Alert.alert('No se pudo quitar', r?.mensaje ?? 'Revisa tu conexión e intenta de nuevo.'); return; }
          setCorreos((l) => (l ?? []).filter((x) => x.correo !== c.correo));
          if (elegido === c.correo) setElegido(null);
        },
      },
    ]);
  };

  const enviar = async () => {
    if (enviandoYa.current) return;
    if (!destino) { setTocadoNuevo(true); setError(usandoNuevo ? 'Ese correo no parece válido.' : 'Elige o escribe un correo.'); return; }
    enviandoYa.current = true;
    let r;
    try {
      setEnviando(true); setError(null);
      r = await pedir('facturas_enviar', { ids, correo: destino });
    } finally { enviandoYa.current = false; setEnviando(false); }
    // Sin respuesta (lib/api, 2026-11-04): pudo haber salido. Se dice para no
    // mandarlo dos veces a ciegas.
    if (r?.sinConfirmar) {
      setError('No sabemos si se envió. Revisa tu correo en unos minutos antes de intentarlo de nuevo.');
      return;
    }
    if (!r?.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      setError(r?.mensaje ?? 'Revisa tu conexión e intenta de nuevo.');
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setHecho(r);
    alEnviar?.(r);
  };

  const n = ids.length;
  return (
    <Hoja visible animationType="slide" presentationStyle="pageSheet" onRequestClose={alCerrar}>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: fondo }} behavior="padding">
        <AireArriba />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 18 }}>
          <Text style={{ flex: 1, fontSize: 20, fontWeight: '800', color: colorSistema.texto }}>{hecho ? '¡Enviado!' : 'Enviar por correo'}</Text>
          <Presionable onPress={alCerrar} hitSlop={12} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: colorSistema.texto }}>{hecho ? 'Listo' : 'Cancelar'}</Text>
          </Presionable>
        </View>
        {hecho ? (
          <View style={{ padding: 18, gap: 14, alignItems: 'center' }}>
            <View style={{ width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: suave(t.color.verde, 0.25) }}>
              <Icono sf="paperplane.fill" respaldo="✓" tam={28} color={t.color.verdeTexto} />
            </View>
            <Text style={{ fontSize: 17, fontWeight: '700', color: colorSistema.texto, textAlign: 'center' }}>{hecho.correo}</Text>
            <Text style={{ fontSize: 15, lineHeight: 21, color: colorSistema.texto2, textAlign: 'center' }}>
              {hecho.cantidad === 1 ? 'Te enviamos la factura' : `Te enviamos ${hecho.cantidad} facturas`}
              {hecho.modo === 'enlaces' ? ' con enlaces para descargarlas (valen 7 días).' : ' con su PDF y su JSON adjuntos.'}
              {' '}Si no lo ves en unos minutos, revisa la carpeta de correo no deseado.
            </Text>
            <View style={{ alignSelf: 'stretch' }}><Boton alTocar={alCerrar}>Listo</Boton></View>
          </View>
        ) : (
          <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: ins.bottom + 24, gap: 14 }} keyboardShouldPersistTaps="handled">
            <View style={{ backgroundColor: superficie, borderRadius: RADIO.medio, padding: 16, gap: 4 }}>
              <Text style={{ fontSize: 17, fontWeight: '800', color: colorSistema.texto }}>{n === 1 ? '1 factura' : `${n} facturas`}</Text>
              {resumen ? <Text style={{ fontSize: 14, color: colorSistema.texto2 }}>{resumen}</Text> : null}
              <Text style={{ fontSize: 13, color: colorSistema.texto3, marginTop: 4 }}>Cada una va con su PDF y su archivo JSON.</Text>
            </View>

            {correos === null ? <ActivityIndicator style={{ marginVertical: 12 }} /> : correos.length ? (
              <>
                <Seccion>Tus correos</Seccion>
                <View style={{ backgroundColor: superficie, borderRadius: RADIO.medio, overflow: 'hidden' }}>
                  {correos.map((c, i) => {
                    const activo = !usandoNuevo && elegido === c.correo;
                    return (
                      <View key={c.correo}>
                        {i > 0 ? <View style={{ height: 0.5, backgroundColor: colorSistema.separador, marginLeft: 50 }} /> : null}
                        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                          <Presionable onPress={() => elegir(c.correo)} onLongPress={() => borrar(c)} accessibilityRole="radio" accessibilityState={{ selected: activo }}
                            style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 52, opacity: pressed ? 0.6 : 1 })}>
                            <Icono sf={activo ? 'checkmark.circle.fill' : 'circle'} respaldo={activo ? '●' : '○'} tam={22} color={activo ? t.color.magenta : colorSistema.texto3} />
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text style={{ fontSize: 15, fontWeight: activo ? '700' : '500', color: colorSistema.texto }}>{c.correo}</Text>
                              {c.de_ficha ? <Text style={{ fontSize: 12, color: colorSistema.texto3 }}>El registrado</Text> : null}
                            </View>
                          </Presionable>
                          {!c.de_ficha ? (
                            <Presionable onPress={() => borrar(c)} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Quitar ${c.correo}`}
                              style={({ pressed }) => ({ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
                              <Icono sf="trash" respaldo="×" tam={16} color={colorSistema.texto3} />
                            </Presionable>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                </View>
              </>
            ) : null}

            <Seccion>{correos?.length ? 'Otro correo' : 'Correo'}</Seccion>
            <TextInput ref={campo} value={nuevo} onChangeText={(v) => { setNuevo(v); setError(null); }} onBlur={() => setTocadoNuevo(true)}
              placeholder="nombre@correo.com" placeholderTextColor={colorSistema.texto3}
              keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress"
              returnKeyType="send" onSubmitEditing={enviar} maxLength={254}
              accessibilityLabel="Escribe un correo"
              style={{ minHeight: 52, borderRadius: 16, paddingHorizontal: 14, fontSize: 16, color: colorSistema.texto, backgroundColor: superficie,
                borderWidth: 1.5, borderColor: usandoNuevo && tocadoNuevo && !nuevoValido ? t.color.peligro : usandoNuevo ? t.color.magenta : 'transparent' }} />
            {usandoNuevo && tocadoNuevo && !nuevoValido ? (
              <Text style={{ fontSize: 13, color: t.color.peligroTexto, marginLeft: 4 }}>Revisa el correo: falta algo (por ejemplo, la @ o el dominio).</Text>
            ) : usandoNuevo ? (
              <Text style={{ fontSize: 13, color: colorSistema.texto3, marginLeft: 4 }}>Lo guardamos para la próxima vez.</Text>
            ) : null}

            {error ? <Text style={{ fontSize: 14, color: t.color.peligroTexto }}>{error}</Text> : null}
            {enviando ? <ActivityIndicator style={{ marginVertical: 8 }} />
              : <Boton alTocar={enviar} deshabilitado={!destino}>{n === 1 ? 'Enviar factura' : `Enviar ${n} facturas`}</Boton>}
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </Hoja>
  );
}
