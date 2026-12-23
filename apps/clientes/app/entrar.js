// Entrar: con los dos datos de la ficha (documento + teléfono) o con el código
// de 7 letras del ticket. La forma es la del sistema: control segmentado,
// formulario agrupado como Ajustes y el botón nativo (ver componentes/sistema.js).
import { useEffect, useRef, useState } from 'react';
import { InputAccessoryView, Platform, Pressable, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Device from 'expo-device';
import Segmentos from '../componentes/Segmentos';
import { BotonSistema, colorSistema, FilaCampoRevisada, Formulario, Grupo } from '../componentes/sistema';
import { Aviso, Texto } from '../componentes/ui';
import { llamar } from '../lib/api';
import { plataforma, useSesion } from '../lib/sesion';
import { useTema } from '../tema/tema';
import { documentoEscrito, nombrePropio, telefonoEscrito } from '../lib/formato';
import { errorDeDui, errorDeTelefono, seVeMal } from '../lib/revisionDatos';
import { irACampo, useVistos } from '../componentes/DatosDePersona';
import BotonBiometria from '../componentes/BotonBiometria';
import { conBiometria, nombreBiometria, rotuloBiometria, useBloqueo } from '../lib/bloqueo';
import { datosConBiometria, entradaDisponible, guardarEntrada, noLosReconoce, olvidarEntrada } from '../lib/entradaGuardada';
import { useCuenta } from '../lib/cuenta';
import { idDispositivo } from '../lib/dispositivo';
import PasoCodigoWhatsapp from '../componentes/PasoCodigoWhatsapp';

// El alfabeto del código no tiene letras ni números que se confundan
// (sin O/0, I/1, S/5…), igual que el que emite la sala.
const ALFABETO = /[^ACDEFGHJKMNPQRTUVWXY34679]/g;

// El teclado numérico de iOS no tiene tecla de «siguiente» ni de «ir»: sin una
// barra encima, desde el DUI no había cómo pasar al teléfono (2026-10-15).
const BARRA_DUI = 'entrar-dui';
const BARRA_TEL = 'entrar-tel';
const IOS = Platform.OS === 'ios';

export default function Entrar() {
  const t = useTema();
  const ins = useSafeAreaInsets();
  const abrir = useSesion((s) => s.abrir);
  // Llegando desde el QR del ticket (app/mis-puntos.js), con el código escrito.
  const { codigo: delQr, completar } = useLocalSearchParams();
  // Completar (2026-10-19): llega desde «Para ver esto, entra con tu DUI y
  // teléfono» con la sesión de CÓDIGO todavía abierta. Sólo DUI y teléfono,
  // sin la entrada rápida (la guardada puede ser el mismo código), y al
  // entrar la sesión de código se reemplaza (`reemplaza`: el servidor la
  // revoca). Si vuelve atrás, sigue con la de código.
  const completando = completar === '1' && !!useSesion.getState().token;
  useEffect(() => (completando ? () => useSesion.getState().dejarDeCompletar() : undefined), [completando]);
  const [modo, setModo] = useState(delQr && !completando ? 'codigo' : 'dui');
  const [documento, setDocumento] = useState('');
  const [telefono, setTelefono] = useState('');
  const [codigo, setCodigo] = useState(delQr ? String(delQr) : '');
  const [error, setError] = useState(null);
  const telRef = useRef(null);
  const duiRef = useRef(null);
  const codigoRef = useRef(null);
  const { vistos, alSalir, ver } = useVistos();
  // La sesión terminó sola (venció o se cerró en el servidor): se dice por qué.
  const motivo = useSesion((s) => s.motivoCierre);
  const mensajeCierre = useSesion((s) => s.mensajeCierre);
  const [enviando, setEnviando] = useState(false);
  // Entrar con Face ID: si ya entró antes en este teléfono.
  const [rapida, setRapida] = useState(null);
  // Y se ofrece sola al abrir la pantalla, una vez: es lo que se espera del gesto.
  const ofrecida = useRef(false);
  // Se canceló, no lo reconoció o no hubo señal: el botón sigue y dice «Intentar de nuevo».
  const [repetir, setRepetir] = useState(false);
  // Nunca entró en este teléfono, y el teléfono sí tiene Face ID: se le cuenta.
  const [paraLaProxima, setParaLaProxima] = useState(null);
  useEffect(() => {
    if (completando) return;
    entradaDisponible().then(async (r) => { setRapida(r); if (!r) setParaLaProxima(await nombreBiometria()); });
  }, [completando]);
  useEffect(() => {
    if (rapida && !ofrecida.current && !delQr && !completando) { ofrecida.current = true; entrarRapido(); }
  }, [rapida]); // eslint-disable-line react-hooks/exhaustive-deps

  const listo = modo === 'codigo'
    ? codigo.length === 7
    : !errorDeDui(documento) && !errorDeTelefono(telefono);
  // Se dice aquí, junto a su campo, en vez de un «no te encontramos» que no explica nada.
  const duiMalo = vistos.documento || seVeMal('documento', documento) ? errorDeDui(documento) : null;
  const telMalo = vistos.telefono || seVeMal('telefono', telefono) ? errorDeTelefono(telefono) : null;
  const codigoMalo = vistos.codigo && codigo.length !== 7 ? 'El código tiene 7 letras y números.' : null;

  // Teléfono nuevo (2026-11-11): el servidor pidió el código por WhatsApp.
  // Mientras el interruptor esté apagado, `paso` nunca se llena.
  const [paso, setPaso] = useState(null);
  if (paso) {
    return (
      <PasoCodigoWhatsapp reto={paso.r.reto} telefono={paso.r.telefono} segundos={paso.r.segundos_para_reenviar}
        extra={paso.reemplaza ? { reemplaza: paso.reemplaza } : null}
        alVerificado={(r) => alEntrar(r, paso.datos)}
        alReenviar={async () => { const r = await pedirEntrada(paso.datos); if (r?.pide_codigo) { setPaso({ ...paso, r }); return null; } return r?.mensaje ?? 'No se pudo mandar otro código.'; }}
        alVolver={() => setPaso(null)} />
    );
  }

  async function pedirEntrada(datos) {
    const reemplaza = completando ? useSesion.getState().token : undefined;
    return llamar('entrar', { ...datos, plataforma, dispositivo: Device.modelName ?? null, id_dispositivo: await idDispositivo(), ...(reemplaza ? { reemplaza } : {}) });
  }

  async function alEntrar(r, datos) {
    await guardarEntrada(datos);
    // Recién entró con sus datos o su cara: no se le pide Face ID otra vez.
    useBloqueo.setState({ bloqueada: false });
    // De código a completa: el resumen recortado no sirve, se pide de nuevo.
    if (completando) useCuenta.getState().limpiar();
    await abrir(r.token, r.alcance);
  }

  // Devuelve la respuesta del servidor, por si hay que mirar por qué no entró.
  async function entrarCon(datos) {
    setError(null);
    setEnviando(true);
    const r = await pedirEntrada(datos);
    setEnviando(false);
    if (r?.ok && r.token) {
      await alEntrar(r, datos);
      return r;
    }
    if (r?.ok && r.pide_codigo) {
      setPaso({ r, datos, reemplaza: completando ? useSesion.getState().token : null });
      return r;
    }
    setError(r?.mensaje ?? 'No se pudo entrar.');
    return r;
  }

  async function entrar() {
    if (enviando) return;
    if (!listo) {
      ver(modo === 'codigo' ? ['codigo'] : ['documento', 'telefono']);
      irACampo(modo === 'codigo' ? codigoRef : errorDeDui(documento) ? duiRef : telRef);
      return;
    }
    await entrarCon({ documento: modo === 'codigo' ? codigo : documento, telefono: modo === 'codigo' ? '' : telefono });
  }

  async function entrarRapido() {
    if (enviando || !rapida) return;
    const guardados = await datosConBiometria(rapida.biometria);
    if (!guardados) { setRepetir(true); return; }
    // El nombre es sólo para el botón: al servidor van los dos datos de siempre.
    const { nombre: _nombre, ...datos } = guardados;
    const r = await entrarCon(datos);
    // Sólo si el servidor ya no reconoce esos datos se olvidan (2026-12-22): antes
    // se olvidaban con cualquier fallo, también sin señal, y el botón se perdía.
    if (noLosReconoce(r)) { await olvidarEntrada(); setRapida(null); } else if (!(r?.ok && r.token)) setRepetir(true);
  }

  // Los botones y el error, siempre a la vista: nunca hay que desplazarse para entrar.
  // 2026-11-11 (usuario: «si quiero iniciar con otro, el botón de entrar no se
  // ve»): «Entrar», el de los datos que se escriben, va siempre aquí. La entrada
  // guardada va arriba de todo desde el 2026-12-22 (usuario: «que aparezca un
  // botón para iniciar con Face ID, por si no me reconoció»).
  const pie = (
    <View style={{ width: '100%', maxWidth: 560, alignSelf: 'center', gap: 12, paddingTop: 12, paddingBottom: Math.max(ins.bottom, 12) }}>
      {error ? <Aviso>{error}</Aviso> : null}
      <BotonSistema etiqueta={enviando ? 'Entrando…' : 'Entrar'} alTocar={entrar} deshabilitado={enviando} color={t.color.magenta} />
    </View>
  );
  return (
    <Formulario pie={pie}>
      {rapida && !completando ? (
        <View style={{ gap: 12 }}>
          <BotonBiometria biometria={rapida.biometria} rotulo={rotuloGuardada(rapida)} repetir={repetir} ocupado={enviando} alTocar={entrarRapido} />
          <Text style={{ textAlign: 'center', fontSize: 14, color: colorSistema.texto2 }}>o entra con otros datos</Text>
        </View>
      ) : null}
      {completando ? (
        <Aviso tipo="aviso">Entraste con el código de tu ticket. Para ver tus compras, facturas, reservas y el chat, entra con tu DUI y teléfono.</Aviso>
      ) : (
        <Segmentos
          valor={modo}
          alCambiar={(m) => { setModo(m); setError(null); }}
          opciones={[{ valor: 'dui', rotulo: 'DUI y teléfono' }, { valor: 'codigo', rotulo: 'Código del ticket' }]}
        />
      )}
      {motivo === 'vencida' ? <Aviso tipo="aviso">{mensajeCierre ?? 'Tu sesión terminó. Vuelve a entrar para ver tus puntos.'}</Aviso> : null}
      {modo === 'dui' ? (
        <Grupo pie="Los dos datos que diste al registrarte. Escribe sólo números. El guion se pone solo.">
          {/* Nombres explícitos para el lector de pantalla (2026-11-04): ver FilaCampo. */}
          <FilaCampoRevisada
            ref={duiRef}
            error={duiMalo}
            onBlur={alSalir('documento')}
            placeholder="DUI"
            accessibilityLabel="DUI"
            keyboardType="number-pad"
            autoCorrect={false}
            autoComplete="off"
            textContentType="none"
            inputAccessoryViewID={IOS ? BARRA_DUI : undefined}
            value={documento}
            onChangeText={(v) => setDocumento(documentoEscrito(v))}
            returnKeyType="next"
            onSubmitEditing={() => telRef.current?.focus()}
            blurOnSubmit={false}
          />
          <FilaCampoRevisada
            ref={telRef}
            error={telMalo}
            onBlur={alSalir('telefono')}
            placeholder="Teléfono"
            accessibilityLabel="Teléfono"
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            autoComplete="tel"
            inputAccessoryViewID={IOS ? BARRA_TEL : undefined}
            value={telefono}
            onChangeText={(v) => setTelefono(telefonoEscrito(v))}
            returnKeyType="go"
            onSubmitEditing={entrar}
          />
        </Grupo>
      ) : (
        <Grupo pie="Las 7 letras que vienen impresas en tu ticket de puntos. Con el código ves tus puntos, tu tarjeta y las ofertas; para tus compras, facturas, reservas y el chat, entra con tu DUI y teléfono.">
          <FilaCampoRevisada
            ref={codigoRef}
            error={codigoMalo}
            onBlur={alSalir('codigo')}
            placeholder="Código"
            accessibilityLabel="Código del ticket de puntos, 7 letras"
            autoCapitalize="characters"
            autoCorrect={false}
            value={codigo}
            onChangeText={(v) => setCodigo(v.toUpperCase().replace(ALFABETO, '').slice(0, 7))}
            returnKeyType="go"
            onSubmitEditing={entrar}
            style={{ fontSize: 22, letterSpacing: 6, fontWeight: '600', textAlign: 'center' }}
          />
        </Grupo>
      )}
      {IOS && modo === 'dui' ? (
        <>
          <BarraTeclado id={BARRA_DUI} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={() => telRef.current?.focus()} />
          <BarraTeclado id={BARRA_TEL} etiqueta={listo ? 'Entrar' : 'Listo'} color={t.color.magentaTexto}
            alTocar={() => { telRef.current?.blur(); if (listo) entrar(); }} />
        </>
      ) : null}
      {paraLaProxima && !rapida && !completando ? (
        <Text style={{ textAlign: 'center', marginHorizontal: 32, fontSize: 15, lineHeight: 21, color: colorSistema.texto }}>
          Entra una vez con tu DUI y la próxima usas {rotuloBiometria(paraLaProxima)}.
        </Text>
      ) : null}
      <Texto nivel={2} estilo={{ textAlign: 'center', marginHorizontal: 32, color: colorSistema.texto2, fontSize: 13 }}>
        ¿No te reconoce? Pregunta en cualquiera de nuestras sucursales y revisamos tus datos.
      </Texto>
    </Formulario>
  );
}

// De quién es la entrada guardada: el primer nombre si ya se conoce; si no
// (guardada antes de anotar nombres), el final del DUI o del código.
function rotuloGuardada(rapida) {
  const d = rapida?.datos ?? {};
  const primer = nombrePropio(String(d.nombre ?? '').trim().split(/\s+/)[0] ?? '');
  const con = conBiometria(rapida.biometria);
  if (primer) return `Entrar como ${primer} ${con}`;
  const doc = String(d.documento ?? '');
  if (!doc) return `Entrar ${con}`;
  return d.telefono ? `Entrar con el DUI …${doc.slice(-4)} ${con}` : `Entrar con el código ${doc.slice(0, 3)}… ${con}`;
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
