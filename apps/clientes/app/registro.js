// Unirse desde la app. No crea la ficha: deja un pre-registro que se completa
// en la primera compra en sala (ver el encabezado de `app-clientes`). Mientras
// tanto, la persona ya entra y ve las ofertas.
//
// Forma del sistema: formulario agrupado y los permisos como interruptores
// (iOS no tiene casillas de verificación).
import { useEffect, useRef, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { InputAccessoryView, Platform, Pressable, Text, View } from 'react-native';
import * as Device from 'expo-device';
import { BotonSistema, colorSistema, FilaCampo, FilaInterruptor, Formulario, Grupo } from '../componentes/sistema';
import { Aviso } from '../componentes/ui';
import { llamar } from '../lib/api';
import { plataforma, useSesion } from '../lib/sesion';
import { useTema } from '../tema/tema';
import { documentoEscrito, fechaDeNacimiento, telefonoEscrito, telefonoValido } from '../lib/formato';
import { duiValido } from '../lib/fiscal';
import FechaNacimiento from '../componentes/FechaNacimiento';
import { useBloqueo } from '../lib/bloqueo';
import { navegar } from '../lib/navegar';
import { idDispositivo } from '../lib/dispositivo';
import { nombreLimpio, nombreSirve } from '../lib/reservaInvitada';
import PasoCodigoWhatsapp from '../componentes/PasoCodigoWhatsapp';

// El teclado numérico de iOS no tiene tecla de «siguiente»: una barra encima
// pasa del DUI al teléfono y del teléfono al correo (2026-10-15).
const BARRA_DUI = 'registro-dui';
const BARRA_TEL = 'registro-tel';
const IOS = Platform.OS === 'ios';

export default function Registro() {
  const t = useTema();
  const abrir = useSesion((s) => s.abrir);
  const { ref } = useLocalSearchParams();
  const [f, setF] = useState({ nombres: '', apellidos: '', documento: '', telefono: '', email: '', fecha_nacimiento: '', referido: String(ref ?? '').toUpperCase().slice(0, 6) });
  const [programa, setPrograma] = useState(false);
  // Nace encendido (2026-12-14, pedido del usuario); se guarda al tocar «Unirme»
  // y quien no las quiera lo apaga ahí mismo.
  const [promos, setPromos] = useState(true);
  const [textos, setTextos] = useState(null);
  const [error, setError] = useState(null);
  const [soporte, setSoporte] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // Ya tenía ficha y entra desde un teléfono nuevo (2026-11-11): el servidor
  // pidió el código por WhatsApp. Con el interruptor apagado, nunca se llena.
  const [paso, setPaso] = useState(null);
  const cambiar = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const apellidosRef = useRef(null);
  const duiRef = useRef(null);
  const telRef = useRef(null);
  const correoRef = useRef(null);

  // Los textos de los permisos vienen del servidor: lo que se archiva como
  // prueba es el texto que la persona tuvo delante (Art. 27 c). Sin señal, se
  // dice y se puede reintentar: antes «Unirme» quedaba apagado sin explicación.
  const [sinTextos, setSinTextos] = useState(false);
  const pedirTextos = () => {
    setSinTextos(false);
    llamar('textos').then((r) => (r?.ok ? setTextos(r.textos) : setSinTextos(true)));
  };
  useEffect(() => { pedirTextos(); }, []);

  // '' = no la dio (es opcional); null = la escribió mal, y se dice.
  const nacimiento = fechaDeNacimiento(f.fecha_nacimiento);
  const fechaMala = nacimiento === null;

  const duiMalo = f.documento.replace(/\D/g, '').length === 9 && !duiValido(f.documento);
  const telMalo = f.telefono.replace(/\D/g, '').length === 8 && !telefonoValido(f.telefono);
  const listo = nombreSirve(f.nombres) && nombreSirve(f.apellidos) && duiValido(f.documento)
    && telefonoValido(f.telefono) && programa && !!textos && !fechaMala;

  const pedirRegistro = async () => llamar('registrar', {
    // Separados y obligatorios (2026-12-21), como en la caja. `nombre` junto va
    // también: es lo que lee un servidor que todavía no los separa.
    ...f, nombres: nombreLimpio(f.nombres), apellidos: nombreLimpio(f.apellidos),
    nombre: `${nombreLimpio(f.nombres)} ${nombreLimpio(f.apellidos)}`, fecha_nacimiento: nacimiento || null, acepta_programa: programa, acepta_promociones: promos,
    plataforma, dispositivo: Device.modelName ?? null, id_dispositivo: await idDispositivo(),
  });

  async function enviar() {
    if (!listo || enviando) return;
    setError(null);
    setSoporte(false);
    setEnviando(true);
    const r = await pedirRegistro();
    setEnviando(false);
    if (r?.ok && r.token) { useBloqueo.setState({ bloqueada: false }); await abrir(r.token); }
    // Ya tenía ficha y entra desde un teléfono nuevo: el código de WhatsApp.
    else if (r?.ok && r.pide_codigo) setPaso(r);
    else {
      setError(r?.mensaje ?? 'No se pudo completar el registro.');
      // Ese documento no se puede registrar desde acá (H9, 2026-10-22): lo
      // resuelve soporte. El contacto que la app ya tiene sin sesión es el
      // WhatsApp de cada sucursal.
      setSoporte(r?.motivo === 'soporte');
    }
  }

  if (paso) {
    return (
      <PasoCodigoWhatsapp reto={paso.reto} telefono={paso.telefono} segundos={paso.segundos_para_reenviar}
        alVerificado={async (r) => { useBloqueo.setState({ bloqueada: false }); await abrir(r.token); }}
        alReenviar={async () => { const r = await pedirRegistro(); if (r?.pide_codigo) { setPaso(r); return null; } return r?.mensaje ?? 'No se pudo mandar otro código.'; }}
        alVolver={() => setPaso(null)} />
    );
  }

  return (
    <Formulario>
      <Grupo titulo="Tus datos" pie={duiMalo ? 'Revisa tu DUI: ese número no es válido.' : telMalo ? 'Revisa tu teléfono: empieza con 2, 6 o 7.' : 'En tu próxima compra en una sucursal te pedimos el DUI para completar tu registro. Desde esa compra empiezas a acumular.'}>
        <FilaCampo placeholder="Nombres" value={f.nombres} onChangeText={cambiar('nombres')} autoCapitalize="words"
          textContentType="givenName" autoComplete="given-name" returnKeyType="next" blurOnSubmit={false}
          onSubmitEditing={() => apellidosRef.current?.focus()} />
        <FilaCampo ref={apellidosRef} placeholder="Apellidos" value={f.apellidos} onChangeText={cambiar('apellidos')} autoCapitalize="words"
          textContentType="familyName" autoComplete="family-name" returnKeyType="next" blurOnSubmit={false}
          onSubmitEditing={() => duiRef.current?.focus()} />
        {/* Nombres explícitos para el lector de pantalla (2026-11-04): ver FilaCampo. */}
        <FilaCampo ref={duiRef} placeholder="DUI" accessibilityLabel="DUI" value={f.documento} autoCorrect={false}
          keyboardType="number-pad" autoComplete="off" textContentType="none"
          inputAccessoryViewID={IOS ? BARRA_DUI : undefined}
          returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => telRef.current?.focus()}
          onChangeText={(v) => cambiar('documento')(documentoEscrito(v))} />
        <FilaCampo ref={telRef} placeholder="Teléfono" accessibilityLabel="Teléfono" value={f.telefono} keyboardType="phone-pad" textContentType="telephoneNumber"
          autoComplete="tel" inputAccessoryViewID={IOS ? BARRA_TEL : undefined}
          returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => correoRef.current?.focus()}
          onChangeText={(v) => cambiar('telefono')(telefonoEscrito(v))} />
      </Grupo>
      {IOS ? (
        <>
          <BarraTeclado id={BARRA_DUI} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={() => telRef.current?.focus()} />
          <BarraTeclado id={BARRA_TEL} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={() => correoRef.current?.focus()} />
        </>
      ) : null}
      <Grupo titulo="Opcional" pie={fechaMala ? 'Esa fecha no existe. Escríbela como DD/MM/AAAA.' : 'La fecha es para tu regalo de cumpleaños.'}>
        <FilaCampo ref={correoRef} placeholder="Correo" accessibilityLabel="Correo, opcional" value={f.email} onChangeText={cambiar('email')} keyboardType="email-address"
          autoCapitalize="none" autoCorrect={false} textContentType="emailAddress" autoComplete="email" returnKeyType="done" />
        <FechaNacimiento valor={f.fecha_nacimiento} alCambiar={cambiar('fecha_nacimiento')} />
      </Grupo>
      <Grupo titulo="¿Te invitaron?" pie="Escribe el código de quien te invitó: con tu primera compra de $10 o más, los dos ganan 50 puntos.">
        <FilaCampo placeholder="Código de invitación" accessibilityLabel="Código de invitación, opcional" value={f.referido} autoCapitalize="characters" autoCorrect={false}
          onChangeText={(v) => cambiar('referido')(v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} />
      </Grupo>
      <Grupo titulo="Tus permisos" pie="El programa es necesario para acumular. Las promociones son opcionales y las puedes quitar cuando quieras.">
        <FilaInterruptor titulo="Programa de puntos" detalle={textos?.programa} valor={programa} alCambiar={setPrograma} color={t.color.magenta} />
        <FilaInterruptor titulo="Promociones" detalle={textos?.promociones} valor={promos} alCambiar={setPromos} color={t.color.magenta} />
      </Grupo>
      {/* Antes de aceptar, que se pueda leer lo que se acepta, dentro de la app. */}
      <Text style={{ fontSize: 14, lineHeight: 20, color: colorSistema.texto2, marginHorizontal: 32 }}>
        Lee el{' '}
        <Text onPress={() => navegar('/legal?doc=reglamento')}
          style={{ color: colorSistema.texto, fontWeight: '700', textDecorationLine: 'underline' }} accessibilityRole="link">reglamento del programa</Text>
        {' '}y el{' '}
        <Text onPress={() => navegar('/legal?doc=privacidad')}
          style={{ color: colorSistema.texto, fontWeight: '700', textDecorationLine: 'underline' }} accessibilityRole="link">aviso de privacidad</Text>.
      </Text>
      {sinTextos ? (
        <Aviso tipo="aviso">No se pudieron cargar tus permisos. Revisa tu señal y{' '}
          {/* Con su rol (2026-11-04): sin él, el lector de pantalla lo leía como texto y no se sabía que se toca. */}
          <Text onPress={pedirTextos} accessibilityRole="link" style={{ fontWeight: '700', textDecorationLine: 'underline' }}>vuelve a intentar</Text>.
        </Aviso>
      ) : null}
      {error ? (
        <Aviso>{error}
          {soporte ? (
            <>{' '}
              <Text onPress={() => navegar('/sucursales')} accessibilityRole="link"
                style={{ fontWeight: '700', textDecorationLine: 'underline' }}>Escríbenos por WhatsApp</Text>.
            </>
          ) : null}
        </Aviso>
      ) : null}
      <BotonSistema etiqueta={enviando ? 'Enviando…' : 'Unirme'} alTocar={enviar} deshabilitado={!listo || enviando} color={t.color.magenta} />
    </Formulario>
  );
}

// La barra sobre el teclado numérico (sólo iOS): un botón a la derecha, como
// la de los formularios del sistema.
function BarraTeclado({ id, etiqueta, color, alTocar }) {
  return (
    <InputAccessoryView nativeID={id}>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 8,
        backgroundColor: colorSistema.barra, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
        <Pressable onPress={alTocar} accessibilityRole="button" hitSlop={6}
          style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, opacity: pressed ? 0.5 : 1 })}>
          <Text style={{ fontSize: 17, fontWeight: '600', color }}>{etiqueta}</Text>
        </Pressable>
      </View>
    </InputAccessoryView>
  );
}
