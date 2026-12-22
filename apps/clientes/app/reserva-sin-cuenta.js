// Reservar sin cuenta (2026-12-21): nombres, apellidos, DUI y teléfono, y al
// pago. El DUI lo pide el reglamento de reservas (cláusula 2): la persona queda
// registrada como cliente, sin cuenta de la app, y con él usa su saldo a favor.
// Llega del Carrito con la sucursal ya elegida (que tiene todo).
//
// El orden importa: 1) el servidor crea la reserva y devuelve su token; 2) el
// token se guarda en el llavero; 3) recién entonces se abre el pago. Si no se
// supo en qué quedó, la próxima vez va con la misma clave (lib/envioInvitado),
// y con una reserva por pagar no se crea otra: se paga ésa en Mis reservas.
import { useEffect, useRef, useState } from 'react';
import { Alert, Modal, Platform, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { BotonSistema, colorSistema, FilaCampo, FilaTexto, Formulario, Grupo } from '../componentes/sistema';
import { Aviso, Boton } from '../componentes/ui';
import Presionable from '../componentes/Presionable';
import BarraTeclado from '../componentes/BarraTeclado';
import CondicionesReserva from '../componentes/CondicionesReserva';
import { llamar } from '../lib/api';
import { sinBloquear } from '../lib/bloqueo';
import { useCarrito } from '../lib/carrito';
import { idDispositivo } from '../lib/dispositivo';
import { documentoEscrito, dolares, telefonoEscrito, telefonoValido } from '../lib/formato';
import { duiValido } from '../lib/fiscal';
import { useSinCuenta } from '../lib/invitado';
import { nombreProducto } from '../lib/catalogo';
import { navegar } from '../lib/navegar';
import { pideRegistro, precioFinal, textoPromocion } from '../lib/precioTuyo';
import { abrirPago, estadoDeVuelta } from '../lib/pagoEnLinea';
import { recordarAceptadas, yaAcepto } from '../lib/condicionesInvitado';
import { enviarReserva, envioResuelto } from '../lib/envioInvitado';
import { huellaDeItems, nombreLimpio, nombreSirve, sinResolver } from '../lib/reservaInvitada';
import { useReservasInvitado } from '../lib/reservasInvitado';
import { useTema } from '../tema/tema';
import AireArriba from '../componentes/AireArriba';

const SIN_ESPACIO = 'Tu teléfono no pudo guardar la reserva. No se cobró nada. Libera espacio e intenta de nuevo.';
const SIN_LEER = 'No hicimos otra reserva ni se cobró nada. Cierra la app y ábrela de nuevo. Si sigue igual, entra a Mis reservas.';
const SIN_SENAL = 'Revisa tu conexión e intenta de nuevo.';
const IOS = Platform.OS === 'ios';
const BARRA_DUI = 'reserva-dui';

const totalDe = (items) => items.reduce((n, x) => n + precioFinal(x) * x.cantidad, 0);

/** Pide los precios de hoy. Si alguno cambió, devuelve el aviso: se paga sólo después de verlo. */
async function revisarPrecios() {
  const antes = useCarrito.getState().items;
  const r = await llamar('invitado_existencias', { ids: [...new Set(antes.map((x) => x.id))], items: antes.map((x) => ({ id: x.id, factor: Number(x.factor) || 1 })) });
  if (!r?.ok) return null;
  const cambiaron = useCarrito.getState().ponerPrecios(r.precios);
  if (useCarrito.getState().items.some(pideRegistro)) return 'Un producto de tu carrito no se vende sin cuenta. Quítalo del carrito o regístrate para comprarlo.';
  if (!cambiaron) return null;
  const [de, a] = [dolares(totalDe(antes)), dolares(totalDe(useCarrito.getState().items))];
  return de === a ? 'Cambió el precio de un producto. Revísalo y toca «Pagar» otra vez.' : `El precio cambió de ${de} a ${a}. Si estás de acuerdo, toca «Pagar» otra vez.`;
}

export default function ReservaSinCuenta() {
  const t = useTema();
  const { sala, nombre: nombreSala } = useLocalSearchParams();
  const sinCuenta = useSinCuenta();
  const items = useCarrito((s) => s.items);
  // El precio Público, o el de la promoción; el servidor lo vuelve a calcular.
  const total = totalDe(items);
  const [f, setF] = useState({ nombres: '', apellidos: '', documento: '', telefono: '' });
  // `soloLeer`: abiertas desde la línea junto a «Pagar», sin botón de aceptar.
  const [terminos, setTerminos] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);
  const tocando = useRef(false);
  const apellidosRef = useRef(null);
  const duiRef = useRef(null);
  const telRef = useRef(null);
  const cambiar = (k) => (v) => setF((x) => ({ ...x, [k]: v }));

  // Quien entró a su cuenta con esta pantalla abierta reserva desde el Carrito.
  useEffect(() => { if (!sinCuenta && router.canGoBack()) router.back(); }, [sinCuenta]);

  const telMalo = f.telefono.replace(/\D/g, '').length === 8 && !telefonoValido(f.telefono);
  const duiMalo = f.documento.replace(/\D/g, '').length === 9 && !duiValido(f.documento);
  const listo = nombreSirve(f.nombres) && nombreSirve(f.apellidos) && duiValido(f.documento) && telefonoValido(f.telefono) && !!sala && items.length > 0;

  const irAMisReservas = (titulo, texto) => Alert.alert(titulo, texto,
    [{ text: 'Cerrar', style: 'cancel' }, { text: 'Mis reservas', onPress: () => navegar('/reservas-sin-cuenta') }]);

  // Con la marca, Mis reservas ofrece la salida.
  const sinLeer = () => { useReservasInvitado.setState({ noSeLeyo: true }); irAMisReservas('No pudimos leer tus reservas', SIN_LEER); };

  /** Pide las condiciones vigentes; sin ellas dice por qué y devuelve null. */
  const pedirCondiciones = async () => {
    const r = await llamar('reserva_terminos');
    if (r?.ok && r.version) return r;
    setError(r?.mensaje ?? SIN_SENAL);
    return null;
  };

  const leerCondiciones = async () => {
    if (tocando.current) return;
    tocando.current = true;
    setError(null);
    try { const r = await pedirCondiciones(); if (r) setTerminos({ ...r, soloLeer: true }); } finally { tocando.current = false; }
  };

  // La primera compra en este teléfono enseña las condiciones; las siguientes
  // van directo al pago con la versión que ya se aceptó.
  const alTocarPagar = async () => {
    if (!listo || tocando.current) return;
    tocando.current = true;
    let aceptada = null;
    setError(null); setEnviando(true);
    try {
      const { fallo } = await useReservasInvitado.getState().refrescar();
      if (!useReservasInvitado.getState().listo) { sinLeer(); return; }
      if (sinResolver(useReservasInvitado.getState().lista)) {
        irAMisReservas('Ya tienes una reserva sin terminar', fallo ? 'No pudimos revisar si ya está pagada. Mírala en Mis reservas antes de hacer otra.' : 'Si ya la pagaste, espera un minuto. Si no, págala en Mis reservas.');
        return;
      }
      const cambio = await revisarPrecios();
      if (cambio) { setError(cambio); return; }
      const r = await pedirCondiciones();
      if (!r) return;
      if (await yaAcepto(r.version)) aceptada = r.version;
      else setTerminos(r);
    } finally { setEnviando(false); tocando.current = false; }
    if (aceptada) await pagar(aceptada);
  };

  const aceptarYPagar = async () => {
    const { version } = terminos;
    if (tocando.current) return;
    await recordarAceptadas(version);
    await pagar(version);
  };

  const pagar = async (version) => {
    if (tocando.current) return;
    tocando.current = true;
    setTerminos(null); setError(null); setEnviando(true);
    try {
      const envio = await enviarReserva({
        nombres: nombreLimpio(f.nombres), apellidos: nombreLimpio(f.apellidos), documento: f.documento, telefono: f.telefono.replace(/\D/g, ''),
        branch_id: Number(sala), items: items.map((x) => ({ id: x.id, factor: Number(x.factor) || 1, cantidad: x.cantidad })),
        total_esperado: Math.round(total * 100) / 100, acepta_terminos: version,
      }, await idDispositivo());
      if (envio.estado === 'sin_confirmar') { setError('No pudimos confirmarlo. Toca «Pagar» otra vez: no se repite la reserva.'); return; }
      if (envio.estado === 'sin_leer') { sinLeer(); return; }
      if (envio.estado === 'sin_espacio') { setError(SIN_ESPACIO); return; }
      if (envio.motivo === 'terminos') {
        // Cambiaron mientras compraba: se enseñan las nuevas.
        const nuevas = await pedirCondiciones();
        if (nuevas) setTerminos(nuevas);
        return;
      }
      if (envio.estado !== 'creada') { setError((await revisarPrecios()) ?? envio.mensaje ?? SIN_SENAL); return; }
      const { r } = envio;

      // Sin el token guardado, quien paga no tendría cómo ver su código: no se cobra.
      const guardada = await useReservasInvitado.getState().agregar({ token: r.token, pedido: r.pedido, compra: envio.mismaCompra ? huellaDeItems(items) : null });
      if (!guardada) { setError(SIN_ESPACIO); return; }
      await envioResuelto();
      // Ya estaba hecha: se revisa ahí, quizá ya está pagada.
      if (envio.anterior) { irAMisReservas('Ya tenías una reserva', 'La anterior sí se hizo. Revísala en Mis reservas antes de hacer otra.'); return; }
      if (!r.pago?.url) { irAMisReservas('No pudimos abrir el pago', 'Tu reserva quedó guardada. Ábrela en Mis reservas.'); return; }

      let vuelta = null;
      let abrio = true;
      try { vuelta = estadoDeVuelta(await sinBloquear(() => abrirPago(r.pago.url, 'puntossalud://reservas'))); } catch { abrio = false; }
      // n1co avisa al servidor por su lado: se le da unos segundos. Con
      // `pendiente` (rechazado o cancelado) no hace falta esperar.
      let reserva = null;
      for (let i = 0; abrio && i < (vuelta === 'pendiente' ? 1 : 5); i++) {
        if (i) await new Promise((ok) => setTimeout(ok, 2000));
        reserva = (await useReservasInvitado.getState().refrescar(r.token)).reserva;
        if (reserva && reserva.estado !== 'por_pagar') break;
      }
      const pagada = !!reserva && reserva.estado !== 'por_pagar';
      if (pagada || vuelta === 'recibido') {
        // Pagada, o la página dijo que se recibió y falta la confirmación: el
        // carrito se vacía igual, para no invitar a pagarlo dos veces.
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        useCarrito.getState().vaciar();
        router.replace('/reservas-sin-cuenta');
        return;
      }
      irAMisReservas(abrio ? 'No vemos tu pago todavía' : 'No pudimos abrir el pago',
        abrio ? 'Si ya pagaste, espera un minuto y revisa Mis reservas. No pagues otra vez.' : 'Tu reserva quedó guardada. Págala en Mis reservas.');
    } finally { setEnviando(false); tocando.current = false; }
  };

  return (
    <>
      <Formulario>
        <Grupo titulo="Quién reserva" pie={duiMalo ? 'Revisa tu DUI: ese número no es válido.' : telMalo ? 'Revisa tu teléfono: empieza con 2, 6 o 7.' : 'Con estos datos te registramos como cliente.'}>
          <FilaCampo placeholder="Nombres" value={f.nombres} onChangeText={cambiar('nombres')} autoCapitalize="words" autoCorrect={false}
            textContentType="givenName" autoComplete="given-name" returnKeyType="next" blurOnSubmit={false}
            onSubmitEditing={() => apellidosRef.current?.focus()} />
          <FilaCampo ref={apellidosRef} placeholder="Apellidos" value={f.apellidos} onChangeText={cambiar('apellidos')} autoCapitalize="words" autoCorrect={false}
            textContentType="familyName" autoComplete="family-name" returnKeyType="next" blurOnSubmit={false}
            onSubmitEditing={() => duiRef.current?.focus()} />
          <FilaCampo ref={duiRef} placeholder="DUI" accessibilityLabel="DUI" value={f.documento} autoCorrect={false}
            keyboardType="number-pad" autoComplete="off" textContentType="none" inputAccessoryViewID={IOS ? BARRA_DUI : undefined}
            returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => telRef.current?.focus()}
            onChangeText={(v) => cambiar('documento')(documentoEscrito(v))} />
          <FilaCampo ref={telRef} placeholder="Teléfono" accessibilityLabel="Teléfono" value={f.telefono} keyboardType="phone-pad"
            textContentType="telephoneNumber" autoComplete="tel" blurOnSubmit={Platform.OS !== 'web'} onSubmitEditing={Platform.OS === 'web' ? alTocarPagar : undefined}
            onChangeText={(v) => cambiar('telefono')(telefonoEscrito(v))} />
        </Grupo>
        {IOS ? <BarraTeclado id={BARRA_DUI} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={() => telRef.current?.focus()} /> : null}
        <Presionable onPress={() => navegar('/legal?doc=privacidad')} accessibilityRole="link"
          style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', marginHorizontal: 32 }}>
          <Text style={{ fontSize: 14, lineHeight: 20, color: colorSistema.texto, fontWeight: '700', textDecorationLine: 'underline' }}>Aviso de privacidad</Text>
        </Presionable>
        <Grupo titulo="Tu reserva" pie="Pagas en línea con tarjeta. Al pagar te damos el código para retirar. Consulta tu reserva en Mis reservas o presenta el código en la sucursal.">
          <FilaTexto>{items.length === 1 ? '1 producto' : `${items.length} productos`}{nombreSala ? ` · Retiras en ${nombreSala}` : ''}</FilaTexto>
          {items.filter(textoPromocion).map((x) => <FilaTexto key={`${x.id}|${x.factor}`}>{nombreProducto(x.nombre)} · {textoPromocion(x)}{x.cantidad > 1 ? ` × ${x.cantidad}` : ''}</FilaTexto>)}
          <FilaTexto style={{ fontWeight: '800' }}>Total {dolares(total)}</FilaTexto>
        </Grupo>
        {error ? <View accessibilityLiveRegion="polite"><Aviso>{error}</Aviso></View> : null}
        {/* En la web no se apaga al enviar (`tocando` frena el doble toque): apagado pierde el foco del teclado. */}
        <BotonSistema etiqueta={enviando ? 'Un momento…' : `Pagar ${dolares(total)}`} alTocar={alTocarPagar} deshabilitado={!listo || (enviando && Platform.OS !== 'web')} color={t.color.magenta} />
        {/* `Presionable` y no un texto con toque: en la web, Enter sólo abre lo primero. */}
        <Presionable onPress={leerCondiciones} accessibilityRole="link" accessibilityLabel="Al pagar aceptas las condiciones de la reserva. Leerlas"
          style={{ minHeight: 44, justifyContent: 'center', marginHorizontal: 32 }}>
          <Text style={{ fontSize: 14, lineHeight: 20, textAlign: 'center', color: colorSistema.texto2 }}>
            Al pagar aceptas las <Text style={{ color: colorSistema.texto, fontWeight: '700', textDecorationLine: 'underline' }}>condiciones de la reserva</Text>.
          </Text>
        </Presionable>
      </Formulario>
      <Modal visible={!!terminos} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setTerminos(null)}>
        <View style={{ flex: 1, backgroundColor: colorSistema.fondo }}>
          <AireArriba />
          <CondicionesReserva terminos={terminos} resumen={{ total, sala: nombreSala, pago: 'en_linea', sinCuenta: true }} alCerrar={() => setTerminos(null)}
            verReglamento={() => { setTerminos(null); navegar('/legal?doc=reservas'); }}>
            {terminos?.soloLeer ? null : <Boton alTocar={aceptarYPagar}>{`Aceptar y pagar ${dolares(total)}`}</Boton>}
          </CondicionesReserva>
        </View>
      </Modal>
    </>
  );
}
