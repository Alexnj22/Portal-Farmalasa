// La raíz: el fondo de la marca, la sesión desde el llavero y la guardia que
// manda a la bienvenida a quien no tiene sesión.
import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Image, Platform, Pressable, useColorScheme } from 'react-native';
import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BARRA_DE_JUEGO } from '../componentes/juegos/Escena';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Aurora from '../componentes/Aurora';
import AlertaWeb from '../componentes/AlertaWeb';
import DescargaApp from '../componentes/DescargaApp';
import { useAppActiva } from '../lib/visible';
import { BARRA_NATIVA, barraAndroid } from '../componentes/PilaDePestana';
import { useBarraWeb } from '../componentes/MargenWeb';
import * as SystemUI from 'expo-system-ui';
import * as SplashScreen from 'expo-splash-screen';
import { useConCodigo, useSesion } from '../lib/sesion';
// Sólo por lo que hace al cargarse: limpia la cuenta y el widget sin sesión.
import { useDuiPorConfirmar } from '../lib/cuenta';
import { useInvitado } from '../lib/invitado';
import { useReservasInvitado } from '../lib/reservasInvitado';
import { vivas } from '../lib/reservaInvitada';
import { conReporte } from '../lib/errores';
import { llamar } from '../lib/api';
import { useBloqueo, useCubierta, vigilarCicloDeVida } from '../lib/bloqueo';
import PantallaBloqueo from '../componentes/PantallaBloqueo';
import * as Notifications from 'expo-notifications';
import { useTema } from '../tema/tema';
import { colorSistema } from '../componentes/sistema';
import { navegar } from '../lib/navegar';
import { esAccionDeToma, instalarTomas } from '../lib/tomas';
import { esRespuestaDeAviso } from '../lib/avisos';
import AvisoSinConexion from '../componentes/AvisoSinConexion';
import HojasAndroid, { instalarHojasAndroid } from '../componentes/HojasAndroid';
import NovedadesHoja from '../componentes/NovedadesHoja';
import { guiaVista, marcarGuiaVista, revisarAlAbrir, usePresentacion } from '../lib/novedades';
import { cuentaConocida, revisarAceptacion, revisarAlVolver, seAcabaDeUnir, useAceptacion } from '../lib/aceptacion';
import { revisarActualizacion } from '../lib/actualizacion';
import { vigilarActualizacionesPorAire } from '../lib/actualizacionAire';

// La hoja de opciones y el prompt de iOS, en Android (componentes/HojasAndroid).
instalarHojasAndroid();
// Los botones «Tomado» / «Más tarde» del recordatorio de tomas (2026-10-12):
// el oyente va desde el arranque para no perder el que despertó a la app.
instalarTomas();
import AvisoEnApp from '../componentes/AvisoEnApp';
import BurbujaChat from '../componentes/BurbujaChat';
import { despertar } from '../componentes/reposo';
import { vigilarReservasVivas } from '../modules/reserva-viva';
export { default as ErrorBoundary } from '../componentes/ErrorDePantalla';

const CLARO = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: 'transparent' } };
const OSCURO = { ...DarkTheme, colors: { ...DarkTheme.colors, background: 'transparent' } };
// Android (2026-10-13, «las transiciones no se ven bien»): cada pantalla tiene
// su fondo OPACO —la superficie de Material 3— y entra con la animación de
// Android. Con fondos transparentes sobre una aurora global, durante la
// transición se veía la pantalla de atrás a través de la de adelante, y el
// sistema tenía que componer las dos más la aurora en cada cuadro. Mismo
// arreglo que la app del personal (apps/mobile/app/_layout.js).
const ANDROID = Platform.OS === 'android';
const CLARO_ANDROID = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: '#F5F4F9', card: '#F5F4F9' } };
const OSCURO_ANDROID = { ...DarkTheme, colors: { ...DarkTheme.colors, background: '#131218', card: '#131218' } };
// Hacia adelante, la pantalla entra deslizándose desde la derecha (el eje
// compartido de Material); las que en iPhone son hojas (una oferta, un
// producto) suben desde abajo. Las dos las anima el sistema, no JavaScript.
const MODAL_ANDROID = ANDROID ? { animation: 'slide_from_bottom' } : {};
// Las pantallas de comprar sin cuenta (2026-12-21), además de las pestañas.
const SIN_CUENTA = new Set(['reserva-sin-cuenta', 'reservas-sin-cuenta']);
// Al entrar a la cuenta, las reservas hechas sin cuenta en este teléfono pasan a
// ella. No se pregunta: el servidor sólo liga las que llevan el DUI de quien
// entró; las de otra persona se quedan en el teléfono.
let ligando = false;
async function ligarReservas() {
  if (ligando) return;
  ligando = true;
  try {
    await useReservasInvitado.getState().cargar();
    const abiertas = vivas(useReservasInvitado.getState().lista);
    if (!abiertas.length) return;
    const r = await useSesion.getState().pedir('invitado_ligar', { tokens: abiertas.map((x) => x.token) });
    if (!r?.ok || !r.ligadas?.length) return;
    await useReservasInvitado.getState().olvidar(r.ligadas);
    Alert.alert(r.ligadas.length === 1 ? 'Tu reserva ya está en tu cuenta' : 'Tus reservas ya están en tu cuenta', 'Las ves en Mis reservas.');
  } finally { ligando = false; }
}
const PUBLICAS = new Set(['bienvenida', 'entrar', 'registro']);
// Se ven con o sin sesión: la vitrina, las sucursales y el detalle de una oferta.
const ABIERTAS = new Set(['vitrina', 'laboratorios', 'sucursales', 'oferta', 'o', 'producto', 'mis-puntos', 'legal', '+not-found', '_sitemap']);
// Lo que una sesión de CÓDIGO no abre (2026-10-19, decisión del dueño): todo
// lo que pide DUI y teléfono. La guardia la manda a «completar» (la pantalla
// que lo explica y lleva a Entrar). Es la mitad de AVISO: la que decide es la
// lista blanca del servidor (app-clientes), y una pantalla que falte aquí
// igual recibe «Para ver esto, entra con tu DUI y teléfono».
const SOLO_COMPLETA = new Set(['chat', 'compras', 'creditos', 'encuesta', 'facturas', 'invitar', 'inyecciones',
  'mis-datos', 'notificaciones', 'notificaciones-borradas', 'reservas', 'tratamientos']);
// Lo que espera a que una sucursal vea el DUI (`SIN_DUI_VISTO` del servidor).
// Un enlace o un aviso que lleve ahí cae en la pantalla que lo explica.
const CON_DUI_VISTO = new Set(['chat', 'compras', 'creditos', 'encuesta', 'facturas', 'familia', 'invitar', 'inyecciones',
  'mis-datos', 'movimientos', 'tratamientos']);
const WEB = Platform.OS === 'web';
let entradaAutomaticaHecha = false;

// El TELÓN (2026-10-15, auditoría): la pantalla de arranque se queda puesta
// hasta saber qué mostrar —la sesión leída del llavero y si el bloqueo está
// encendido—. Sin esto se soltaba con el primer cuadro y, con el bloqueo
// encendido, el saldo guardado alcanzaba a asomar antes que la pantalla de
// Face ID. Se pide al cargar el módulo, antes de cualquier render, y con un
// tope: pase lo que pase (un llavero que no contesta, un error al montar) a
// los 3 s se suelta, para que la app nunca quede pegada en el logo.
let relojTelon = null;
let telonSuelto = false;
function soltarTelon() {
  if (telonSuelto) return;
  telonSuelto = true;
  clearTimeout(relojTelon);
  SplashScreen.hideAsync().catch(() => {});
}
if (!WEB) {
  SplashScreen.preventAutoHideAsync().catch(() => {});
  relojTelon = setTimeout(soltarTelon, 3_000);
}

// En el navegador (la vista previa con `expo start --web`) el documento tiene
// su propio fondo, que es lo que Safari pinta bajo la barra de estado y bajo
// su barra de abajo: sin esto se ven dos franjas blancas sobre la aurora. Y
// `viewport-fit=cover` deja que la página llegue hasta los bordes del iPhone.
function usarFondoDelDocumento(base) {
  useEffect(() => {
    if (!WEB || typeof document === 'undefined') return;
    document.documentElement.style.backgroundColor = base;
    const vp = document.querySelector('meta[name=viewport]');
    if (vp && !vp.content.includes('viewport-fit')) vp.content += ', viewport-fit=cover';
    // Sin theme-color ni fondo en el body (2026-11-14): Safari pintaba sus
    // barras con ese color liso. Con la página desplazándose, dibuja la página debajo (lib/documentoWeb).
    document.querySelector('meta[name=theme-color]')?.remove();
  }, [base]);
}

function Guardia() {
  const { token, lista, cargar, completando } = useSesion();
  // La sesión de código, o la del modo de prueba que la simula (2026-10-20).
  const conCodigo = useConCodigo();
  const duiPorConfirmar = useDuiPorConfirmar();
  const segmentos = useSegments();
  // Comprar sin cuenta (2026-12-21): quien eligió mirar sin registrarse se
  // queda en las pestañas; Inicio, Bienestar y Cuenta le muestran «Únete».
  const invitado = useInvitado((s) => s.activo);
  const invitadoListo = useInvitado((s) => s.listo);
  useEffect(() => { cargar(); useInvitado.getState().cargar(); useReservasInvitado.getState().alAbrir().catch(() => {}); }, [cargar]);
  // Con sesión nunca se es invitado, sin importar cuál de las dos cosas se leyó
  // primero del teléfono. Si quedara encendido, al cerrar sesión la app seguiría
  // en las pestañas con lo de la cuenta anterior en vez de limpiarse.
  useEffect(() => { if (token && invitado) useInvitado.getState().salir(); }, [token, invitado]);
  // …y se le ofrece pasar a su cuenta lo que reservó sin ella. Con la sesión
  // ya abierta: vale igual si entró, se registró o pasó por el código. Quien
  // decide si se puede es el servidor; lo que no pasa se queda en el teléfono.
  useEffect(() => { if (token && !conCodigo) ligarReservas(); }, [token, conCodigo]);
  // La reserva en la pantalla bloqueada se pone al día aunque no se abra Mis
  // reservas: al volver a la app y al llegar un aviso de reserva (2026-10-15).
  useEffect(() => { if (token) vigilarReservasVivas(); }, [token]);
  // Sólo en desarrollo (`__DEV__`, nunca en una compilación de tienda), y sólo
  // si el `.env` local trae un código de PRUEBAS: entra solo UNA vez al abrir,
  // para revisar pantallas en el simulador sin teclear. Una vez por arranque y
  // no «cada vez que no hay sesión»: si no, «Cerrar sesión» volvía a entrar
  // solo al instante y parecía que no cerraba (usuario, 2026-10-05).
  useEffect(() => {
    const codigo = process.env.EXPO_PUBLIC_PRUEBA_CODIGO;
    if (!__DEV__ || !codigo || !lista || token || entradaAutomaticaHecha) return;
    entradaAutomaticaHecha = true;
    llamar('entrar', { documento: codigo, plataforma: 'ios', dispositivo: 'simulador' })
      .then((r) => { if (r?.ok && r.token) useSesion.getState().abrir(r.token, r.alcance); })
      .catch(() => {});
  }, [lista, token]);
  useEffect(() => {
    if (!lista || !invitadoListo) return;
    if (token && conCodigo && SOLO_COMPLETA.has(segmentos[0])) { router.replace('/completar'); return; }
    if (token && duiPorConfirmar && CON_DUI_VISTO.has(segmentos[0])) { router.replace('/completar'); return; }
    if (ABIERTAS.has(segmentos[0])) return;
    const publica = PUBLICAS.has(segmentos[0]);
    if (!token && invitado && (segmentos[0] === '(tabs)' || SIN_CUENTA.has(segmentos[0]))) return;
    // La vuelta del pago, si el teléfono cerró la app mientras se pagaba, llega a /reservas.
    if (!token && invitado && segmentos[0] === 'reservas') { router.replace('/reservas-sin-cuenta'); return; }
    // Lo que la sesión dejó en memoria (saldo, ofertas exclusivas) se limpia al
    // cerrarla, en lib/cuenta y lib/ofertas, no acá: hay pantallas que se ven
    // sin sesión y esta guardia no pasa por ellas.
    // Al cambiar de lado se vacía la pila: lo que quedaba debajo (Entrar, o las
    // pestañas) se podía alcanzar con el gesto de volver.
    const limpiarPila = () => { if (router.canDismiss()) router.dismissAll(); };
    if (!token && !publica) { limpiarPila(); router.replace('/bienvenida'); }
    // Completando la entrada desde una sesión de código: «Entrar» se queda
    // abierta con la sesión viva, hasta que entre o vuelva atrás.
    if (token && completando && segmentos[0] === 'entrar') return;
    if (token && (publica || !segmentos.length)) { limpiarPila(); router.replace('/puntos'); }
  }, [token, lista, segmentos, conCodigo, duiPorConfirmar, completando, invitado, invitadoListo]);
  return null;
}

// Tocar un aviso abre la pantalla de la que habla (`data.url`: /puntos,
// /inyecciones, /oferta/…). También el aviso que abrió la app en frío.
// Con la app bloqueada (o con el bloqueo todavía sin leer) el aviso ESPERA al
// desbloqueo (2026-10-15): la pantalla de bloqueo tapa lo que ya estaba
// presentado, pero una oferta abierta como modal DESPUÉS quedaría encima de
// ella (componentes/PantallaBloqueo).
const bloqueoTapa = (s) => s.bloqueada || !s.listo;
function AbrirAviso() {
  const token = useSesion((s) => s.token);
  const tapada = useBloqueo(bloqueoTapa);
  const pendiente = useRef(null);
  useEffect(() => {
    if (!token) { pendiente.current = null; return; }
    if (tapada || !pendiente.current) return;
    const url = pendiente.current;
    pendiente.current = null;
    navegar(url);
  }, [tapada, token]);
  useEffect(() => {
    if (WEB || !token) return undefined;
    const ir = (r) => {
      // Un botón del recordatorio de tomas no abre nada: lo atiende lib/tomas.
      if (esAccionDeToma(r)) return;
      // «Responder» del aviso del chat: lo manda lib/avisos, sin abrir nada.
      if (esRespuestaDeAviso(r)) return;
      const url = r?.notification?.request?.content?.data?.url;
      if (typeof url === 'string' && url.startsWith('/')) {
        if (bloqueoTapa(useBloqueo.getState())) pendiente.current = url;
        else navegar(url);
      }
      // Atendido: que no se vuelva a abrir al entrar de nuevo en esta ejecución.
      Notifications.clearLastNotificationResponseAsync?.().catch?.(() => {});
    };
    Notifications.getLastNotificationResponseAsync().then(ir).catch(() => {});
    const sub = Notifications.addNotificationResponseReceivedListener(ir);
    return () => sub.remove();
  }, [token]);
  return null;
}

// El primer inicio y «Qué hay de nuevo» (2026-10-14, lib/novedades.js).
//   · La GUÍA sale después de una entrada o un registro HECHOS AHORA (el token
//     pasa de no estar a estar), nunca al abrir con la sesión ya guardada ni a
//     quien mira sin cuenta. Una vez por teléfono.
//   · Las NOVEDADES se revisan al arrancar: sólo tras una actualización.
// Las dos esperan a que se vean las pestañas y a que no esté el bloqueo
// encima: así no tapan el login, la pantalla de Face ID ni una oferta abierta
// desde un aviso.
// La guía sale una vez por equipo, pero no a una cuenta que ya la pasó en otro
// (2026-11-16): ésa sólo revisa si el reglamento cambió. Si el servidor no
// contesta, vale lo de antes (la guía, que trae la aceptación).
async function abrirBienvenida() {
  if (await guiaVista()) { revisarAceptacion(); return; }
  if (!seAcabaDeUnir() && await cuentaConocida()) { await marcarGuiaVista(); revisarAceptacion(); return; }
  usePresentacion.getState().pedirGuia();
}

function Presentacion() {
  const token = useSesion((s) => s.token);
  const lista = useSesion((s) => s.lista);
  const bloqueada = useBloqueo((s) => s.bloqueada);
  const segmentos = useSegments();
  const guiaPendiente = usePresentacion((s) => s.guiaPendiente);
  const novedades = usePresentacion((s) => s.novedades);
  const pendientes = usePresentacion((s) => s.novedadesPendientes);
  // Reglas y privacidad (2026-10-14, lib/aceptacion.js): si esta cuenta no
  // aceptó las versiones vigentes del reglamento y del aviso, se abre la guía
  // sólo con esa página. En el primer inicio no hace falta: la guía completa
  // ya la trae.
  const aceptacionPendiente = useAceptacion((s) => s.pendiente);
  // El token con el que arrancó la app (undefined = todavía no se leyó el llavero).
  const inicial = useRef(undefined);
  useEffect(() => {
    if (!lista) return;
    // Web: la guía de bienvenida la primera vez en este navegador (trae las
    // reglas y la privacidad); después, sólo las reglas si cambiaron. Al abrir
    // con sesión y al entrar (2026-11-14).
    if (WEB) {
      if (token && inicial.current !== token) {
        abrirBienvenida();
      }
      inicial.current = token;
      return;
    }
    if (inicial.current === undefined) {
      inicial.current = token;
      revisarAlAbrir(!!token);
      if (token) revisarAceptacion();
      return;
    }
    const antes = inicial.current;
    inicial.current = token;
    if (!antes && token) {
      abrirBienvenida();
    }
  }, [lista, token]);
  // Y al volver desde segundo plano. El arranque ya lo cubre lo de arriba.
  useEffect(() => {
    if (!token) return undefined;
    const sub = AppState.addEventListener('change', (e) => { if (e === 'active') revisarAlVolver(); });
    return () => sub.remove();
  }, [token]);
  const enPestanas = segmentos[0] === '(tabs)';
  useEffect(() => {
    if (!token || bloqueada || !enPestanas) return undefined;
    if (guiaPendiente) {
      // Un respiro: que termine la transición de Entrar a las pestañas.
      const reloj = setTimeout(() => { if (usePresentacion.getState().guiaPendiente) router.push('/guia'); }, 500);
      return () => clearTimeout(reloj);
    }
    if (aceptacionPendiente && !novedades) {
      const reloj = setTimeout(() => {
        if (useAceptacion.getState().pendiente && !usePresentacion.getState().guiaPendiente) router.push('/guia?solo=reglas');
      }, 500);
      return () => clearTimeout(reloj);
    }
    if (pendientes) {
      const reloj = setTimeout(() => usePresentacion.getState().abrirNovedades(pendientes), 800);
      return () => clearTimeout(reloj);
    }
    return undefined;
  }, [token, bloqueada, enPestanas, guiaPendiente, aceptacionPendiente, novedades, pendientes]);
  if (!token || bloqueada || !novedades) return null;
  return <NovedadesHoja novedades={novedades} alCerrar={() => usePresentacion.getState().cerrarNovedades()} />;
}

// «Hay una versión nueva» (2026-10-29, lib/actualizacion.js): al ver las
// pestañas y al volver a primer plano. Espera a que no haya bloqueo, guía ni
// novedades encima: un aviso a la vez.
function AvisoDeActualizacion() {
  const segmentos = useSegments();
  const activa = useAppActiva();
  const bloqueada = useBloqueo((s) => s.bloqueada);
  const guia = usePresentacion((s) => s.guiaPendiente);
  const novedades = usePresentacion((s) => !!(s.novedades || s.novedadesPendientes));
  const enPestanas = segmentos[0] === '(tabs)';
  useEffect(() => {
    if (WEB || !activa || bloqueada || !enPestanas || guia || novedades) return undefined;
    const reloj = setTimeout(() => { revisarActualizacion(); }, 1500);
    return () => clearTimeout(reloj);
  }, [activa, bloqueada, enPestanas, guia, novedades]);
  return null;
}

const BARRA_CHAT = {
  headerTransparent: true,
  headerBlurEffect: 'none',
  headerShadowVisible: false,
  headerStyle: { backgroundColor: 'transparent' },
  contentStyle: { backgroundColor: 'transparent' },
  scrollEdgeEffects: { top: 'hidden', bottom: 'hidden', left: 'hidden', right: 'hidden' },
};

const AURORA_VIVA = new Set(['', 'index', 'bienvenida', 'entrar', 'registro']);

// La aurora de la raíz: detrás de las pestañas la tapan las suyas, así que ahí
// se pausa; y siempre con la app en segundo plano.
function AuroraRaiz() {
  const segmentos = useSegments();
  const activa = useAppActiva();
  // (2026-10-14) Viva SÓLO en la entrada (bienvenida, entrar, registro), que
  // no se desplaza. Detrás del chat y de las listas de la pila (avisos,
  // compras, reservas, facturas…) se ve, pero QUIETA: una aurora que se mueve
  // detrás de tarjetas de vidrio obliga a recomponerlas en cada cuadro
  // mientras se desplaza la lista.
  return <Aurora activa={activa && AURORA_VIVA.has(segmentos[0] ?? '')} />;
}

// El bloqueo con Face ID, encima de todo, sólo con sesión abierta.
function Bloqueo() {
  const token = useSesion((s) => s.token);
  const { bloqueada, activo, listo, cargar } = useBloqueo();
  // Con el bloqueo encendido, al salir de la app se tapa el contenido: la foto
  // que iOS toma para el selector de apps mostraba el saldo y el QR aunque la
  // app «estuviera bloqueada» (revisión 2026-10-06). Igual que Wallet o un banco.
  // En Android, con `blur` (Recientes), y sin tapar lo que la app abrió a propósito (lib/bloqueo, 2026-10-14).
  const cubierta = useCubierta(activo);
  useEffect(() => { cargar(); return vigilarCicloDeVida(); }, [cargar]);
  // Un paquete por aire se aplica al bajarlo, no al arranque siguiente (lib/actualizacionAire).
  useEffect(() => vigilarActualizacionesPorAire(), []);
  if (!token) return null;
  if (bloqueada) return <PantallaBloqueo />;
  // Con sesión y el bloqueo todavía sin leer del llavero no se sabe si hay que
  // bloquear: se tapa, para que el saldo guardado no asome ni un cuadro antes
  // que la pantalla de Face ID (2026-10-15).
  return cubierta || !listo ? <PantallaBloqueo soloCubrir /> : null;
}

// Suelta el telón (ver `soltarTelon`) cuando ya se sabe qué mostrar: la sesión
// leída y el bloqueo leído. Un cuadro después, para que la pantalla de bloqueo
// —o la tapa— ya esté pintada debajo cuando el logo se vaya.
function Telon() {
  const lista = useSesion((s) => s.lista);
  const listo = useBloqueo((s) => s.listo);
  useEffect(() => {
    if (WEB || !lista || !listo) return undefined;
    const cuadro = requestAnimationFrame(soltarTelon);
    return () => cancelAnimationFrame(cuadro);
  }, [lista, listo]);
  return null;
}

function Raiz() {
  const oscuro = useColorScheme() === 'dark';
  const t = useTema();
  const barraWeb = useBarraWeb();
  usarFondoDelDocumento(oscuro ? '#0A090E' : '#F5F4F8');
  // Android: el fondo de la VENTANA en el color de la superficie. Es lo que se
  // ve un instante entre una pantalla y otra, al abrir el teclado o al volver
  // con el gesto: sin esto era blanco también en modo oscuro (el destello).
  useEffect(() => {
    if (ANDROID) SystemUI.setBackgroundColorAsync(colorSistema.fondo).catch(() => {});
  }, [oscuro]);
  const pila = ANDROID
    ? { ...barraAndroid(), headerTintColor: t.color.magentaTexto, animation: 'slide_from_right' }
    : {
        ...BARRA_NATIVA,
        headerTintColor: t.color.magentaTexto,
        headerBackButtonDisplayMode: 'minimal',
        headerTitleStyle: { color: colorSistema.texto },
        contentStyle: { backgroundColor: 'transparent' },
        // Web (app.farmasalud.lat, 2026-11-14): la barra de la pila en el
        // navegador es la de react-navigation, que por defecto es la de
        // Android (flecha ← y título a la izquierda). Acá va como en iPhone:
        // título centrado y el chevrón ‹ (la imagen la tiñe el magenta).
        ...(WEB ? {
          ...barraWeb,
          headerTitleAlign: 'center',
          headerTitleStyle: { color: colorSistema.texto, fontSize: 17, fontWeight: '600' },
          // Volver SIEMPRE tiene adónde: en el navegador se puede abrir
          // /compras directo (un enlace, recargar la página) y la pila
          // empieza ahí, sin nada detrás. Sin esto la pantalla quedaba sin
          // botón de volver y sin pestañas. Ahí vuelve al inicio (`/`, y la
          // guardia decide si son las pestañas o la bienvenida).
          headerLeft: ({ tintColor, canGoBack }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Volver"
              onPress={() => (canGoBack ? router.back() : router.replace('/'))}
              hitSlop={8}
              style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 6, opacity: pressed ? 0.5 : 1, cursor: 'pointer' })}>
              <Image source={require('../assets/chevron-atras.png')} tintColor={tintColor} style={{ width: 24, height: 24 }} resizeMode="contain" />
            </Pressable>
          ),
        } : null),
      };
  return (
    <ThemeProvider value={ANDROID ? (oscuro ? OSCURO_ANDROID : CLARO_ANDROID) : (oscuro ? OSCURO : CLARO)}>
      <SafeAreaProvider>
        {/* Cualquier toque despierta lo que se anima solo y estaba en reposo
            (componentes/reposo.js, 2026-10-14): el evento sube desde la vista
            tocada sin quitarle el gesto a nadie. */}
        <GestureHandlerRootView style={{ flex: 1 }} onTouchStart={despertar}>
          {/* Android: sin aurora (componentes/Aurora.android.js); el fondo lo da cada pantalla. */}
          {ANDROID ? null : <AuroraRaiz />}
          <Guardia />
          <AbrirAviso />
          <StatusBar style="auto" />
          <Stack screenOptions={pila}>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            {/* Oferta y producto: modal clásico. Con `formSheet` la pantalla
                salía NEGRA (compilación 22, 2026-10-07): el contenido con
                flex: 1 no tomaba alto. Para cerrar deslizando con el
                contenido desplazado, ver `CerrarDeslizando`. */}
            {/* Sin gesto de volver: detrás de las pestañas quedaba Entrar y
                deslizar mandaba un segundo al login (2026-10-07). */}
            <Stack.Screen name="bienvenida" options={{ headerShown: false, gestureEnabled: false }} />
            <Stack.Screen name="entrar" options={{ title: 'Entrar' }} />
            <Stack.Screen name="completar" options={{ title: 'Tu DUI y teléfono' }} />
            <Stack.Screen name="registro" options={{ title: 'Unirme' }} />
            <Stack.Screen name="(tabs)" options={{ headerShown: false, gestureEnabled: false, ...(ANDROID ? { animation: 'fade' } : {}) }} />
            <Stack.Screen name="oferta/[id]" options={{ presentation: 'modal', headerShown: false, gestureEnabled: true, ...MODAL_ANDROID }} />
            <Stack.Screen name="producto/[id]" options={{ presentation: 'modal', headerShown: false, gestureEnabled: true, ...MODAL_ANDROID }} />
            <Stack.Screen name="o/[id]" options={{ headerShown: false }} />
            <Stack.Screen name="compras" options={{ title: 'Mis compras' }} />
            <Stack.Screen name="sucursales" options={{ title: 'Nuestras sucursales' }} />
            <Stack.Screen name="notificaciones" options={{ title: 'Notificaciones' }} />
            <Stack.Screen name="notificaciones-borradas" options={{ title: 'Borradas recientemente' }} />
            <Stack.Screen name="reservas" options={{ title: 'Mis reservas' }} />
            <Stack.Screen name="reserva-sin-cuenta" options={{ title: 'Tu reserva' }} />
            <Stack.Screen name="reservas-sin-cuenta" options={{ title: 'Mis reservas' }} />
            <Stack.Screen name="vitrina" options={{ title: 'Ofertas' }} />
            <Stack.Screen name="ofertas" options={{ title: 'Ofertas' }} />
            <Stack.Screen name="laboratorios" options={{ title: 'Laboratorios' }} />
            <Stack.Screen name="movimientos" options={{ title: 'Mis puntos' }} />
            {/* Bienestar (2026-11-03): los ejercicios de la zona anti estrés. */}
            {/* Los juegos van sobre su propia escena: barra transparente y letras blancas. */}
            <Stack.Screen name="respira" options={{ title: 'Respira', ...BARRA_DE_JUEGO }} />
            <Stack.Screen name="burbujas" options={{ title: 'Burbujas', ...BARRA_DE_JUEGO }} />
            <Stack.Screen name="memoria" options={{ title: 'Memoria', ...BARRA_DE_JUEGO }} />
            <Stack.Screen name="anclaje" options={{ title: '5 · 4 · 3 · 2 · 1', ...BARRA_DE_JUEGO }} />
            <Stack.Screen name="ruido" options={{ title: '', ...BARRA_DE_JUEGO }} />
            <Stack.Screen name="torre" options={{ title: 'Torre', ...BARRA_DE_JUEGO }} />
            <Stack.Screen name="botiquin" options={{ title: 'Botiquín', ...BARRA_DE_JUEGO }} />
            <Stack.Screen name="invitar" options={{ title: 'Invitar a un amigo' }} />
            <Stack.Screen name="legal" options={{ title: '' }} />
            <Stack.Screen name="+not-found" options={{ title: '' }} />
            <Stack.Screen name="_sitemap" options={{ title: '' }} />
            <Stack.Screen name="inyecciones" options={{ title: 'Mis inyecciones' }} />
            <Stack.Screen name="facturas" options={{ title: 'Mis facturas' }} />
            <Stack.Screen name="encuesta" options={{ title: 'Encuesta' }} />
            <Stack.Screen name="tratamientos" options={{ title: 'Mis tratamientos' }} />
            <Stack.Screen name="familia" options={{ title: 'Mi familia' }} />
            <Stack.Screen name="mis-datos/index" options={{ title: 'Mis datos' }} />
            <Stack.Screen name="mis-datos/telefono" options={{ title: 'Cambiar tu número' }} />
            <Stack.Screen name="mis-datos/fiscal" options={{ title: 'Crédito fiscal' }} />
            <Stack.Screen name="borrar-cuenta" options={{ title: 'Borrar mi cuenta' }} />
            <Stack.Screen name="escaner" options={{ title: 'Escanear producto' }} />
            <Stack.Screen name="creditos" options={{ title: 'Mis créditos' }} />
            {/* El chat (2026-10-14): barra transparente sobre la aurora, como antes,
                pero SIN los «scroll edge effects» de iOS 26 (difuminaban el hilo,
                que va invertido) y sin desenfoque propio: la misma barra quieta y
                al desplazar. La lista empieza debajo de ella (app/chat.js). */}
            <Stack.Screen name="chat" options={{ title: 'Pregúntale a la farmacia', ...(ANDROID ? {} : BARRA_CHAT) }} />
            <Stack.Screen name="mis-puntos" options={{ headerShown: false }} />
            {/* El primer inicio (2026-10-14): modal a pantalla completa con la
                animación del sistema; sin gesto para bajarla (tiene «Saltar»). */}
            <Stack.Screen name="guia" options={{ presentation: 'fullScreenModal', headerShown: false, gestureEnabled: false, ...MODAL_ANDROID }} />
          </Stack>
          <AvisoSinConexion />
          {/* Web: `Alert.alert` no existe en el navegador (componentes/AlertaWeb). */}
          {WEB ? <AlertaWeb /> : null}
          {/* Web: invitación a bajar la app — hoja en Android, tarjeta al costado en computadora (componentes/DescargaApp). */}
          {WEB ? <DescargaApp /> : null}
          {/* La burbuja del chat (2026-10-12): encima de las pantallas y debajo
              de los avisos y del bloqueo. Dónde se esconde: componentes/BurbujaChat. */}
          <BurbujaChat />
          {/* El aviso con la app abierta: debajo del bloqueo, que lo tapa. */}
          <AvisoEnApp />
          <Presentacion />
          <AvisoDeActualizacion />
          <Bloqueo />
          <Telon />
          <HojasAndroid />
        </GestureHandlerRootView>
      </SafeAreaProvider>
    </ThemeProvider>
  );
}

export default conReporte(Raiz);
