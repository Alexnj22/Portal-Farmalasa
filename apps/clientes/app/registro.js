// Unirse desde la app. Registro completo (2026-12-21, decisión del usuario):
// nombres, apellidos, DUI, teléfono y distrito son obligatorios; del distrito
// salen departamento y municipio. La ficha nace al confirmar, con el DUI por
// confirmar hasta que la sucursal lo vea.
//
// Forma del sistema: formulario agrupado y los permisos como interruptores
// (iOS no tiene casillas de verificación).
import { useEffect, useRef, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { AccessibilityInfo, Text, View } from 'react-native';
import * as Device from 'expo-device';
import { BotonSistema, colorSistema, FilaCampo, FilaCampoRevisada, FilaDocumento, FilaInterruptor, Formulario, Grupo, MensajeDeCampo } from '../componentes/sistema';
import { Aviso } from '../componentes/ui';
import DatosDePersona, { irACampo, useDatosDePersona, useVistos } from '../componentes/DatosDePersona';
import { llamar } from '../lib/api';
import { plataforma, useSesion } from '../lib/sesion';
import { useTema } from '../tema/tema';
import { fechaDeNacimiento } from '../lib/formato';
import SelectorDistrito from '../componentes/SelectorDistrito';
import FechaNacimiento from '../componentes/FechaNacimiento';
import { useBloqueo } from '../lib/bloqueo';
import { navegar } from '../lib/navegar';
import { idDispositivo } from '../lib/dispositivo';
import { nombreLimpio } from '../lib/reservaInvitada';
import { errorDeCorreo } from '../lib/revisionDatos';
import { aceptarAlUnirse } from '../lib/aceptacion';
import { guardarEntrada } from '../lib/entradaGuardada';
import LlamarFarmacia from '../componentes/LlamarFarmacia';
import PasoCodigoWhatsapp from '../componentes/PasoCodigoWhatsapp';

const SIN_DISTRITO = 'Elige el distrito donde vives.';

export default function Registro() {
  const t = useTema();
  const abrir = useSesion((s) => s.abrir);
  const { ref } = useLocalSearchParams();
  const datos = useDatosDePersona();
  const otros = useVistos();
  const [f, setF] = useState({ email: '', fecha_nacimiento: '', referido: String(ref ?? '').toUpperCase().slice(0, 6) });
  const [ubicacion, setUbicacion] = useState(null);
  // Los dos nacen encendidos (2026-12-14 y 2026-12-22, pedido del usuario); se
  // guardan al tocar «Unirme» y quien no los quiera los apaga ahí mismo.
  const [programa, setPrograma] = useState(true);
  const [promos, setPromos] = useState(true);
  const [textos, setTextos] = useState(null);
  const documentos = useRef(null);
  const [error, setError] = useState(null);
  // `{ mensaje, documento }`: deja de verse en cuanto escribe otro DUI.
  const [soporte, setSoporte] = useState(null);
  const [enviando, setEnviando] = useState(false);
  // Ya tenía ficha y entra desde un teléfono nuevo (2026-11-11): el servidor
  // pidió el código por WhatsApp. Con el interruptor apagado, nunca se llena.
  const [paso, setPaso] = useState(null);
  const cambiar = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const abrirDistrito = useRef(null);
  const correoRef = useRef(null);
  const lista = useRef(null);

  // Los textos de los permisos vienen del servidor: lo que se archiva como
  // prueba es el texto que la persona tuvo delante (Art. 27 c). Sin señal, se
  // dice y se puede reintentar: antes «Unirme» quedaba apagado sin explicación.
  const [sinTextos, setSinTextos] = useState(false);
  const pedirTextos = () => {
    setSinTextos(false);
    llamar('textos').then((r) => {
      if (!r?.ok) { setSinTextos(true); return; }
      documentos.current = r.documentos;
      setTextos(r.textos);
    });
  };
  useEffect(() => { pedirTextos(); }, []);

  // '' = no la dio (es opcional); null = la escribió mal, y se dice.
  const nacimiento = fechaDeNacimiento(f.fecha_nacimiento);
  const fechaMala = nacimiento === null;

  const correoMalo = errorDeCorreo(f.email);

  const pedirRegistro = async () => llamar('registrar', {
    // Separados y obligatorios (2026-12-21), como en la caja. `nombre` junto va
    // también: es lo que lee un servidor que todavía no los separa.
    ...f, ...datos.f, email: f.email.trim(), nombres: nombreLimpio(datos.f.nombres), apellidos: nombreLimpio(datos.f.apellidos),
    nombre: `${nombreLimpio(datos.f.nombres)} ${nombreLimpio(datos.f.apellidos)}`, fecha_nacimiento: nacimiento || null,
    departamento: ubicacion?.departamento, municipio: ubicacion?.municipio, distrito: ubicacion?.distrito, acepta_programa: programa, acepta_promociones: promos,
    plataforma, dispositivo: Device.modelName ?? null, id_dispositivo: await idDispositivo(),
  });

  // El programa y las promociones se archivan al registrar; el reglamento y el
  // aviso, aquí, con la versión que la persona tuvo delante.
  const entrar = async (r) => {
    await aceptarAlUnirse(r, documentos.current);
    // La próxima vez ya puede entrar con Face ID, sin escribir nada.
    await guardarEntrada({ documento: datos.f.documento, telefono: datos.f.telefono });
    useBloqueo.setState({ bloqueada: false });
    await abrir(r.token);
  };

  // Ese documento no se puede registrar desde aquí: lo resuelve la farmacia por
  // teléfono, y se dice junto al DUI (2026-12-22).
  const verSoporte = (r) => {
    setPaso(null);
    setSoporte({ mensaje: r.mensaje, documento: datos.f.documento });
    lista.current?.scrollTo({ y: 0, animated: true });
    AccessibilityInfo.announceForAccessibility(r.mensaje ?? '');
  };

  async function enviar() {
    if (enviando) return;
    setError(null);
    setSoporte(null);
    // El botón está siempre encendido: lo que falta se dice en su sitio y se va ahí.
    otros.ver(['distrito', 'email']);
    if (!datos.revisar()) return;
    if (!ubicacion) { AccessibilityInfo.announceForAccessibility(SIN_DISTRITO); abrirDistrito.current?.(); return; }
    if (correoMalo) { irACampo(correoRef); return; }
    if (fechaMala) { setError('Revisa tu fecha de nacimiento.'); return; }
    if (!programa) return;
    if (!textos) { setError('No se pudieron cargar tus permisos. Revisa tu señal e intenta de nuevo.'); pedirTextos(); return; }
    setEnviando(true);
    const r = await pedirRegistro();
    setEnviando(false);
    if (r?.ok && r.token) await entrar(r);
    // Ya tenía ficha y entra desde un teléfono nuevo: el código de WhatsApp.
    else if (r?.ok && r.pide_codigo) setPaso(r);
    else {
      if (r?.motivo === 'soporte') verSoporte(r);
      else setError(r?.mensaje ?? 'No se pudo completar el registro.');
    }
  }

  if (paso) {
    return (
      <PasoCodigoWhatsapp reto={paso.reto} telefono={paso.telefono} segundos={paso.segundos_para_reenviar}
        alVerificado={entrar} alSoporte={verSoporte}
        alReenviar={async () => { const r = await pedirRegistro(); if (r?.pide_codigo) { setPaso(r); return null; } if (r?.motivo === 'soporte') { verSoporte(r); return null; } return r?.mensaje ?? 'No se pudo mandar otro código.'; }}
        alVolver={() => setPaso(null)} />
    );
  }

  return (
    <Formulario refLista={lista}>
      <DatosDePersona datos={datos} titulo="Tus datos" pie="En tu próxima visita a una sucursal te pedimos el DUI para confirmar tus datos."
        bajoDui={soporte?.documento === datos.f.documento ? <LlamarFarmacia mensaje={soporte.mensaje} /> : null}
        barra="registro" alTerminar={() => correoRef.current?.focus()}>
        <View>
          <SelectorDistrito valor={ubicacion} alCambiar={setUbicacion} abrirRef={abrirDistrito} />
          <MensajeDeCampo error={otros.vistos.distrito && !ubicacion ? SIN_DISTRITO : null} />
        </View>
      </DatosDePersona>
      <Grupo titulo="Opcional" pie={fechaMala ? 'Esa fecha no existe. Escríbela como DD/MM/AAAA.' : 'La fecha es para tu regalo de cumpleaños.'}>
        <FilaCampoRevisada ref={correoRef} placeholder="Correo" error={otros.vistos.email ? correoMalo : null} onBlur={otros.alSalir('email')} accessibilityLabel="Correo, opcional" value={f.email} onChangeText={cambiar('email')} keyboardType="email-address"
          autoCapitalize="none" autoCorrect={false} textContentType="emailAddress" autoComplete="email" returnKeyType="done" />
        <FechaNacimiento valor={f.fecha_nacimiento} alCambiar={cambiar('fecha_nacimiento')} />
      </Grupo>
      <Grupo titulo="¿Te invitaron?" pie="Escribe el código de quien te invitó: con tu primera compra de $10 o más, los dos ganan 50 puntos.">
        <FilaCampo placeholder="Código de invitación" accessibilityLabel="Código de invitación, opcional" value={f.referido} autoCapitalize="characters" autoCorrect={false}
          onChangeText={(v) => cambiar('referido')(v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))} />
      </Grupo>
      <Grupo titulo="Lo que aceptas" pie="Las promociones son opcionales y las puedes quitar cuando quieras.">
        <View>
          <FilaInterruptor titulo="Programa de puntos" detalle={textos?.programa} valor={programa} alCambiar={setPrograma} color={t.color.magenta} />
          <MensajeDeCampo error={programa ? null : 'Enciéndelo para unirte: sin el programa no se acumulan puntos.'} />
        </View>
        <FilaInterruptor titulo="Promociones" detalle={textos?.promociones} valor={promos} alCambiar={setPromos} color={t.color.magenta} />
        <FilaDocumento titulo="Reglamento del programa" alLeer={() => navegar('/legal?doc=reglamento')} color={t.color.verdeTexto} />
        <FilaDocumento titulo="Aviso de privacidad" alLeer={() => navegar('/legal?doc=privacidad')} color={t.color.verdeTexto} />
      </Grupo>
      {sinTextos ? (
        <Aviso tipo="aviso">No se pudieron cargar tus permisos. Revisa tu señal y{' '}
          {/* Con su rol (2026-11-04): sin él, el lector de pantalla lo leía como texto y no se sabía que se toca. */}
          <Text onPress={pedirTextos} accessibilityRole="link" style={{ fontWeight: '700', textDecorationLine: 'underline' }}>vuelve a intentar</Text>.
        </Aviso>
      ) : null}
      {error ? <Aviso>{error}</Aviso> : null}
      <Text style={{ fontSize: 14, lineHeight: 20, textAlign: 'center', color: colorSistema.texto2, marginHorizontal: 32 }}>
        Al tocar Unirme aceptas el programa{promos ? ', las promociones' : ''}, el reglamento y el aviso de privacidad.
      </Text>
      <BotonSistema etiqueta={enviando ? 'Enviando…' : 'Unirme'} alTocar={enviar} deshabilitado={enviando} color={t.color.magenta} />
    </Formulario>
  );
}
