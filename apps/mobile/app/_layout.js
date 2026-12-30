// La raíz de la app. El `AuthProvider` es EL MISMO del portal
// (src/context/AuthContext.jsx): la sesión, los permisos, el cierre por
// inactividad y el candado de módulos se deciden con el mismo código.
import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Alert, AppState, Platform, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useEffect, useMemo } from 'react';
import { AuthProvider, useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useNotificationsChannel } from '@nucleo/hooks/useNotificationsChannel';
import { notificarActividad } from '@plataforma/cicloDeVida';
import Constants from 'expo-constants';
import { instalarPreguntaDeDia } from '@nucleo/utils/preguntaDiaDeCaja';
import { instalarReporteDeErrores } from '@nucleo/data/reporteDeErrores';

// Cada error que se traduce para la persona le llega también a Soporte, con la
// pantalla en la que estaba (la escribe el layout en cada cambio de ruta).
let rutaActual = null;
// Un movimiento de dinero de otro día de caja: se pregunta antes de mandarlo.
instalarPreguntaDeDia(({ titulo, texto }) => new Promise((listo) => Alert.alert(titulo, texto, [
  { text: 'No', style: 'cancel', onPress: () => listo(false) },
  { text: 'Sí, fue hoy', onPress: () => listo(true) },
], { cancelable: false })));
instalarReporteDeErrores(() => rutaActual, `app ${Constants.expoConfig?.version ?? ''}`.trim());
import { useTema } from '../tema/tema';
import BotonCampana from '../componentes/BotonCampana';
import { CapaDeProgreso } from '../componentes/Progreso';
import HojasAndroid, { instalarHojasAndroid } from '../componentes/HojasAndroid';
import Aurora from '../componentes/Aurora';
import { colorSistema } from '../componentes/Formulario';
import { MotorPedido } from '../componentes/pedidos/motorPedido';
import BurbujaFlotante from '../componentes/chat/BurbujaFlotante';
import { escucharToques, registrarAvisos } from '../componentes/avisos';
import AvisoDeInactividad from '../componentes/AvisoDeInactividad';
import { aplicarTemaGuardado } from '../tema/preferencia';
// Define la tarea del GPS de fondo de las rutas: iOS relanza la app sin pantalla
// para entregar posiciones, y la tarea tiene que existir desde el arranque.
import { revisarRastreoDeFondo } from '../plataforma/rastreoDeFondo';
import { escucharVisibilidad, soltarVisibilidad, visibilidad } from '../plataforma/cicloDeVida';
import { vigilarActualizacionesPorAire } from '../plataforma/actualizacionAire';
import { PILA_RAIZ } from '../componentes/PilaDePestana';
import GuardiaDePantalla from '../componentes/GuardiaDePantalla';
import { refrescarPaleta, useRedibujarConPaleta, useVersionDePaleta } from '../tema/material';
import FotosEnEspera from '../componentes/FotosEnEspera';

// Android no trae la hoja de opciones ni el prompt de iOS: se instalan antes de
// que cualquier pantalla los pida (ver componentes/HojasAndroid).
instalarHojasAndroid();
// El modo elegido en Yo › Apariencia (claro u oscuro fijo) manda desde el
// primer dibujo, antes de que cualquier pantalla lea el esquema de colores.
aplicarTemaGuardado();

// Lo que hace `App.jsx` del portal alrededor de las pantallas:
//  - al entrar, cargar salas, personal y catálogos al store (`fetchBoot`); sin
//    esto las pantallas nativas verían el store vacío;
//  - sin sesión, llevar a la entrada. La web lo hace con su guardia de rutas;
//    sin esto, «Salir» cerraba la sesión y dejaba un Inicio en blanco, y lo
//    mismo pasaría cuando la sesión se vence por inactividad.
function GuardiaDeSesion() {
  const { isAuthenticated, loading, user } = useAuth();
  const fetchBoot = useStaffStore((s) => s.fetchBoot);
  const segmentos = useSegments();
  const ruta = '/' + segmentos.join('/');
  useEffect(() => { rutaActual = ruta; }, [ruta]);
  useEffect(() => { if (isAuthenticated) fetchBoot(); }, [isAuthenticated, fetchBoot]);
  // Con sesión, el teléfono recibe los avisos de esta persona.
  useEffect(() => { if (isAuthenticated) registrarAvisos(); }, [isAuthenticated]);
  useEffect(() => (isAuthenticated ? escucharToques() : undefined), [isAuthenticated]);
  // Una ruta que ya terminó (o de ayer) no deja el GPS encendido; una viva se reanuda.
  // Y si quien conduce tiene una ruta de reparto en curso (iniciada en el
  // portal), su teléfono empieza a marcar sin abrir la pantalla de la ruta; se
  // vuelve a mirar cada vez que la app vuelve al frente.
  const empleadoId = user?.id ?? null;
  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const revisar = () => { if (visibilidad() === 'visible') Promise.resolve(revisarRastreoDeFondo({ empleadoId })).catch(() => {}); };
    revisar();
    escucharVisibilidad(revisar);
    return () => soltarVisibilidad(revisar);
  }, [isAuthenticated, empleadoId]);
  useEffect(() => {
    if (loading) return;
    // `foto` (el QR de la computadora) tampoco pide sesión, igual que la página
    // `/foto` del portal: la llave es el código, que vive cinco minutos y sirve
    // una vez. Mandarla a `/entrar` perdería el código.
    const enEntrada = !segmentos.length || segmentos[0] === 'entrar' || segmentos[0] === 'index' || segmentos[0] === 'recuperar-contrasena'
      || segmentos[0] === 'foto';
    if (!isAuthenticated && !enEntrada) router.replace('/entrar');
  }, [isAuthenticated, loading, segmentos]);
  return isAuthenticated ? <CampanaEnVivo /> : null;
}

// La campana en vivo, como `AppLayout` en la web: trae lo no leído y escucha
// lo que llega. Sólo con sesión (el hook pide el usuario).
function CampanaEnVivo() {
  useNotificationsChannel();
  return null;
}

// Los colores de la navegación siguen al TELÉFONO (claro u oscuro), no al tema
// del portal: las barras, los títulos y los fondos son los del sistema. Con los
// del portal el título grande salía oscuro sobre oscuro (usuario, 2026-09-30).
// El fondo de las pantallas es transparente: detrás está la aurora (una sola,
// en la raíz) que da la personalidad de la marca a toda la app.
const CLARO = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: 'transparent', card: '#F9F9F9' } };
const OSCURO = { ...DarkTheme, colors: { ...DarkTheme.colors, background: 'transparent', card: '#1C1C1E' } };

// En Android cada pantalla tiene su fondo OPACO (la superficie de Material) y
// entra con la animación de Material: con fondos transparentes sobre un fondo
// global, durante la transición se veía la pantalla de atrás a través de la de
// adelante. En iOS la pila sigue transparente sobre la aurora (el vidrio la
// necesita detrás).
const ANDROID = Platform.OS === 'android';

// El permiso de cada pantalla sale de un solo mapa (permisosDePantalla.js).
const conGuardia = (capa) => (p) => (
  <GuardiaDePantalla nombre={p.route.name} navigation={p.navigation}>{capa(p)}</GuardiaDePantalla>
);

export default function Raiz() {
  const tema = useTema();
  // Una actualización por aire se aplica al abrir o al volver a la app, sin
  // tener que cerrarla dos veces (ver plataforma/actualizacionAire).
  useEffect(() => vigilarActualizacionesPorAire(), []);
  const oscuro = useColorScheme() === 'dark';
  // Android: al volver a la app se relee la paleta del sistema (Material You);
  // si cambió, sube la versión y el tema de navegación se renueva, que es lo
  // que vuelve a dibujar todas las pantallas con los colores nuevos — el mismo
  // camino por el que ya se aplicaba el cambio de claro a oscuro.
  const version = useVersionDePaleta((s) => s.v);
  const redibujar = useRedibujarConPaleta(['(tabs)']);
  useEffect(() => {
    if (!ANDROID) return undefined;
    // Se relee también un poco después: Android termina de aplicar los
    // colores nuevos a la ventana un instante después de volver.
    let t = [];
    const sub = AppState.addEventListener('change', (e) => {
      if (e !== 'active') return;
      refrescarPaleta();
      t.forEach(clearTimeout);
      t = [400, 1500].map((ms) => setTimeout(refrescarPaleta, ms));
    });
    return () => { sub.remove(); t.forEach(clearTimeout); };
  }, []);
  const temaNav = useMemo(() => {
    const base = oscuro ? OSCURO : CLARO;
    return version ? { ...base, colors: { ...base.colors } } : base;
  }, [oscuro, version]);
  return (
    <ThemeProvider value={temaNav}>
    <SafeAreaProvider>
      {/* Cada toque cuenta como actividad: es lo que en la web hacen el mouse
          y el teclado, y lo que mantiene viva la sesión. */}
      <View style={{ flex: 1 }} onTouchStart={notificarActividad}>
        {ANDROID ? null : <Aurora />}
        <AuthProvider>
          <GuardiaDeSesion />
          <FotosEnEspera />
          <StatusBar style="auto" />
          <Stack
            screenLayout={conGuardia(redibujar)}
            screenOptions={{
              // Android: la barra superior de Material con la paleta del sistema
              // (fondo de superficie, íconos en el color del texto).
              ...(ANDROID ? { animation: 'slide_from_right', contentStyle: { backgroundColor: colorSistema.fondo },
                headerStyle: { backgroundColor: colorSistema.fondo }, headerShadowVisible: false } : {}),
              headerTintColor: ANDROID ? colorSistema.texto : tema.color.marca,
              // El título en el color del sistema (la flecha y los botones sí,
              // en el de la marca).
              headerTitleStyle: { color: oscuro ? '#FFFFFF' : '#000000' },
              // Sólo la flecha: el nombre de la pantalla anterior es el de la
              // barra de pestañas, que no significa nada para quien la usa.
              headerBackButtonDisplayMode: 'minimal',
              headerRight: () => <BotonCampana />,
              // Transparente por defecto en iOS 26: lo hereda BARRA_FIJA (ver
              // componentes/PilaDePestana.js). Las demás barras lo dicen solas.
              ...PILA_RAIZ,
            }}
          >
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="entrar" options={{ headerShown: false }} />
            <Stack.Screen name="recuperar-contrasena" options={{ title: 'Recuperar contraseña' }} />
            {/* El QR de la computadora para mandar una foto (app/foto/[secreto].js). */}
            <Stack.Screen name="foto/[secreto]" options={{ title: '', headerTransparent: false }} />
            {/* Sin opciones propias: con la barra opaca de siempre. */}
            <Stack.Screen name="torogoz/venta" options={{ headerTransparent: false }} />
            <Stack.Screen name="torogoz/venta/[id]" options={{ headerTransparent: false }} />
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            {/* Los avisos sin leer, al entrar: no se cierra sin confirmarlos (app/leer-avisos.js). */}
            <Stack.Screen name="leer-avisos" options={{ headerShown: false, presentation: 'fullScreenModal', gestureEnabled: false }} />
          </Stack>
          {/* La burbuja del chat con clientes, como la del portal: flota sobre todo. */}
          <BurbujaFlotante />
          <CapaDeProgreso />
          {/* «¿Sigues ahí?» un minuto antes del cierre por inactividad (la
              sesión decide cuándo; ver componentes/AvisoDeInactividad). */}
          <AvisoDeInactividad />
          <HojasAndroid />
          {/* La imprenta del pedido: no carga nada hasta que alguien imprime o finaliza. */}
          <MotorPedido />
        </AuthProvider>
      </View>
    </SafeAreaProvider>
    </ThemeProvider>
  );
}
