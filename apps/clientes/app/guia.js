// El PRIMER INICIO (2026-10-14, aprobado por el usuario): seis páginas a
// pantalla completa que cuentan cómo funciona la app, una vez, después de la
// primera entrada o registro en este teléfono (lib/novedades.js decide cuándo).
// También se abre a mano desde Cuenta → «Cómo funciona la app» y desde el modo
// de prueba.
//
//   1. Tu tarjeta Puntos Salud — la tarjeta de verdad, que se toca y gira.
//   2. Tu nivel y tu cupón — la escalera de materiales.
//   3. Tienda y reservas.
//   4. Chat con la farmacia (y los recordatorios de Mis tratamientos).
//   5. Reglas y privacidad — el reglamento y el aviso, para ACEPTAR.
//   6. Avisos y seguridad — el botón principal pide el permiso de los avisos y
//      guarda las promociones, que nacen encendidas (2026-12-14, pedido del
//      usuario). Lo que la persona niegue o apague se respeta y se sigue igual;
//      nada se guarda sin que toque el botón.
//
// Pedido del usuario (2026-10-14): «que tenga botón atrás, que no se pueda
// saltar, que salgan las políticas y reglas ahí y no se pueda continuar hasta
// marcar como leído». Por eso:
//   · No hay «Saltar». «Atrás» arriba a la izquierda, deslizar hacia atrás, y
//     el botón atrás de Android va a la página anterior (en la primera no hace
//     nada: la guía no se cierra por ahí).
//   · La página 5 nombra los dos documentos y se aceptan con «Confirmar». La
//     aceptación se guarda en el SERVIDOR (lib/aceptacion.js) y si falla se
//     dice y se reintenta: sin eso no se pasa. Hasta aceptar, la página 6 ni
//     existe, así que deslizando tampoco se pasa.
//     2026-12-14, pedido del usuario: los documentos ya no salen enteros ahí ni
//     hay que bajar hasta el final. Salen como dos filas con el cheque puesto;
//     tocar una abre el documento completo en una hoja. Lo que acepta es el
//     botón, y la pantalla lo dice encima de él.
//   · Si después cambia la versión de un documento, la raíz abre esta misma
//     pantalla con `?solo=reglas`: sólo la página 5. Si a la persona le faltan
//     las promociones o las notificaciones, salen ahí mismo como interruptores
//     y «Confirmar» guarda todo (2026-12-14, pedido del usuario: antes salían
//     después, en una tarjeta del Inicio).
//   · Con la cuenta de prueba la aceptación se rehace cada vez y, si no se
//     puede guardar, se avisa pero no se traba.
//
// Se presenta como modal a pantalla completa con la animación del sistema
// (app/_layout.js). Sin parallax: los puntos de abajo son lo único que sigue
// al dedo, y con «Reducir movimiento» o en un teléfono liviano ni eso — cambian
// de golpe.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, Image, Platform, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import Hoja from '../componentes/Hoja';
import Animated, { Extrapolation, interpolate, runOnJS, useAnimatedScrollHandler, useAnimatedStyle, useReducedMotion, useSharedValue } from 'react-native-reanimated';
import { router, useLocalSearchParams } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import Aurora from '../componentes/Aurora';
import Presionable from '../componentes/Presionable';
import TarjetaSocio, { COLORES_NIVEL } from '../componentes/TarjetaSocio';
import Icono from '../componentes/Icono';
import DocumentoLegal from '../componentes/DocumentoLegal';
import { Boton, Texto } from '../componentes/ui';
import { posponerInvitacion } from '../componentes/InvitacionAvisos';
import { colorSistema, FilaInterruptor } from '../componentes/sistema';
import { rangoReal } from '../componentes/Mayorista';
import { suave, useTema } from '../tema/tema';
import { useSesion } from '../lib/sesion';
import { fechaLarga } from '../lib/formato';
import { useCuenta } from '../lib/cuenta';
import { activarAvisos, CLAVE_AVISOS, estadoAvisosWeb, recordarAvisos } from '../lib/avisos';
import { conBiometria, nombreBiometria, sinBloquear, useBloqueo } from '../lib/bloqueo';
import { marcarGuiaVista, usePresentacion } from '../lib/novedades';
import { aceptadoEnTelefono, aceptarDocumentos, documentosVigentes, estadoDeCuenta, ultimaAceptacion, useAceptacion } from '../lib/aceptacion';
import { LIVIANO } from '../lib/rendimiento';
import { agregarAGoogleWallet, agregarDirecto, agregarPorSafari, googleWalletDisponible, tienePase, walletDisponible } from '../modules/wallet';

const PAGINAS = 6;
const REGLAS = 4; // la página de «Reglas y privacidad» (índice)
const ESCALERA = [['bronce', 'Bronce'], ['plata', 'Plata'], ['oro', 'Oro'], ['platino', 'Platino']];
const DOCUMENTOS = [
  { clave: 'reglamento', rotulo: 'Reglamento de Puntos Salud', url: 'https://portal.farmasalud.lat/reglamento-puntos' },
  { clave: 'aviso', rotulo: 'Aviso de privacidad', url: 'https://portal.farmasalud.lat/privacidad.html' },
];

export default function Guia() {
  const t = useTema();
  const ins = useSafeAreaInsets();
  const { width: ancho } = useWindowDimensions();
  const reducir = useReducedMotion() || LIVIANO;
  const { solo } = useLocalSearchParams();
  const soloReglas = solo === 'reglas';
  const resumen = useCuenta((s) => s.resumen);
  const cargarCuenta = useCuenta((s) => s.cargar);
  const prueba = !!resumen?.prueba;
  const [pagina, setPagina] = useState(0);
  const lista = useRef(null);
  const x = useSharedValue(0);
  const alDesplazar = useAnimatedScrollHandler({
    onScroll: (e) => { x.value = e.contentOffset.x; },
    onMomentumEnd: (e) => { runOnJS(setPagina)(Math.round(e.contentOffset.x / Math.max(1, ancho))); },
  });

  // Reglas y privacidad: qué versiones se aceptan y si ya quedó guardado.
  const [vigentes, setVigentes] = useState(() => useAceptacion.getState().vigentes);
  const [yaAceptado, setYaAceptado] = useState(false); // de antes, vigente
  const [guardado, setGuardado] = useState(false);     // ahora, en el servidor
  const [guardando, setGuardando] = useState(false);
  const [errorReglas, setErrorReglas] = useState(null);
  // La cuenta de prueba rehace la aceptación cada vez.
  const aceptado = guardado || (yaAceptado && !prueba);
  const total = soloReglas ? 1 : aceptado ? PAGINAS : REGLAS + 1; // hasta aceptar, la última no existe
  const enReglas = soloReglas || pagina === REGLAS;

  // Se marca al ABRIRLA: si cierra la app a mitad, no vuelve a salir sola (la
  // aceptación sí: la pide la raíz mientras no esté guardada).
  useEffect(() => {
    if (!soloReglas) {
      marcarGuiaVista();
      usePresentacion.getState().guiaAbierta();
    }
    if (!resumen) cargarCuenta();
    (async () => {
      const v = (await documentosVigentes()) ?? useAceptacion.getState().vigentes;
      if (v) {
        setVigentes(v);
        if (await aceptadoEnTelefono(v)) { setYaAceptado(true); return; }
        // En otro equipo no hay copia local, pero lo aceptado es de la CUENTA
        // (2026-11-16): se le pregunta al servidor antes de pedirlo de nuevo.
        const e = await estadoDeCuenta();
        if (e?.aceptado) setYaAceptado(true);
        return;
      }
      // Sin conexión y sin versiones: vale lo que esta sesión ya aceptó aquí.
      const ultima = await ultimaAceptacion();
      if (ultima) { setVigentes(ultima); setYaAceptado(true); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const cerrar = useCallback(() => {
    if (router.canGoBack()) router.back(); else router.replace('/puntos');
  }, []);
  const ir = (n) => {
    lista.current?.scrollTo({ x: n * ancho, animated: !reducir });
    setPagina(n);
    if (reducir) x.value = n * ancho;
  };

  // Atrás de Android: la página anterior; en la primera (o sólo reglas), nada.
  const paginaRef = useRef(pagina);
  paginaRef.current = pagina;
  const irRef = useRef(ir);
  irRef.current = ir;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!soloReglas && paginaRef.current > 0) irRef.current(paginaRef.current - 1);
      return true;
    });
    return () => sub.remove();
  }, [soloReglas]);

  const despuesDeAceptar = () => {
    if (soloReglas) { cerrar(); return; }
    // La última página recién existe: se espera a que se pinte para ir.
    setTimeout(() => irRef.current(REGLAS + 1), 60);
  };
  const aceptar = async () => {
    if (guardando) return;
    setErrorReglas(null);
    setGuardando(true);
    // En la web el permiso sólo se puede pedir dentro del toque, sin esperar
    // nada antes; en el teléfono se pide después de guardar la aceptación.
    const avisosWeb = Platform.OS === 'web' && preguntar && faltanAvisos && quiereAvisos
      ? activarAvisos(pedir).catch(() => null) : null;
    try {
      const v = vigentes ?? (await documentosVigentes());
      if (!v) {
        if (prueba) { setGuardado(true); despuesDeAceptar(); return; }
        setErrorReglas('No se pudieron cargar los documentos. Revisa tu conexión e intenta de nuevo.');
        return;
      }
      setVigentes(v);
      const r = await aceptarDocumentos(v);
      if (r.ok) {
        if (preguntar) await guardarPreguntas(avisosWeb);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setGuardado(true);
        despuesDeAceptar();
        return;
      }
      if (r.motivo === 'version' && r.documentos) {
        // Cambiaron mientras tanto: el mensaje lo dice y se confirma de nuevo.
        setVigentes(r.documentos);
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      if (prueba) {
        Alert.alert('Modo de prueba', `No se guardó la aceptación (${r.mensaje}). Se sigue igual.`);
        setGuardado(true);
        despuesDeAceptar();
        return;
      }
      setErrorReglas(r.mensaje);
    } finally {
      setGuardando(false);
    }
  };

  // Avisos y promociones (la última página). `apagados`: los apagó a propósito
  // en este teléfono; no se le vuelve a pedir. Promociones sólo a quien nunca
  // respondió: un «no» se respeta. La sesión de código no puede guardar ninguna.
  const pedir = useSesion((s) => s.pedir);
  const conCodigo = useSesion((s) => s.alcance === 'codigo');
  const [apagados, setApagados] = useState(true);
  useEffect(() => {
    SecureStore.getItemAsync(CLAVE_AVISOS).catch(() => null).then((v) => setApagados(v === '0'));
  }, []);
  const [promos, setPromos] = useState(true);
  const [activando, setActivando] = useState(false);
  const web = estadoAvisosWeb();
  const faltanAvisos = !conCodigo && !!resumen && resumen.acepta_avisos !== true && !apagados
    && (!web || (web.soportado && web.permiso !== 'denied'));
  const faltanPromos = !conCodigo && !!resumen?.consentimiento && resumen.consentimiento.promociones === null;
  // Sólo reglas: lo que falte se pregunta en la misma página.
  const [quiereAvisos, setQuiereAvisos] = useState(true);
  const preguntar = soloReglas && !aceptado && (faltanAvisos || faltanPromos);
  const guardarPreguntas = async (avisosWeb) => {
    // Lo que falle (sin señal, permiso negado) no traba: queda en Cuenta y, en
    // unos días, en la tarjeta del Inicio.
    posponerInvitacion();
    if (faltanPromos) await pedir('permisos', { promociones: promos }).catch(() => null);
    if (faltanAvisos && quiereAvisos) await (avisosWeb ?? activarAvisos(pedir).catch(() => null));
    else if (faltanAvisos) {
      await recordarAvisos(false);
      await pedir('avisos', { acepta: false }).catch(() => null);
    }
    cargarCuenta({ forzar: true });
  };
  const terminar = async () => {
    if (activando) return;
    if (!faltanAvisos && !faltanPromos) { cerrar(); return; }
    setActivando(true);
    posponerInvitacion();
    // Si niega el permiso o no hay señal, se sigue igual: la tarjeta del Inicio
    // (InvitacionAvisos) y Cuenta quedan para después.
    if (faltanAvisos) await activarAvisos(pedir).catch(() => null);
    if (faltanPromos) await pedir('permisos', { promociones: promos }).catch(() => null);
    setActivando(false);
    cargarCuenta({ forzar: true });
    cerrar();
  };

  const siguiente = () => {
    Haptics.selectionAsync().catch(() => {});
    if (enReglas && !aceptado) { aceptar(); return; }
    if (!soloReglas && pagina >= PAGINAS - 1) { terminar(); return; }
    if (soloReglas) cerrar(); else ir(pagina + 1);
  };
  const atras = () => {
    if (soloReglas || pagina <= 0) return;
    Haptics.selectionAsync().catch(() => {});
    ir(pagina - 1);
  };

  const reglas = (
    <PaginaReglas ancho={ancho} aceptado={aceptado} error={errorReglas}
      preguntas={preguntar ? (
        <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colorSistema.contornoSuave, backgroundColor: colorSistema.superficie, overflow: 'hidden' }}>
          {faltanAvisos ? (
            <FilaInterruptor titulo="Notificaciones" detalle="Tus puntos, tus reservas y el chat."
              valor={quiereAvisos} alCambiar={setQuiereAvisos} color={t.color.magenta} />
          ) : null}
          {faltanPromos ? (
            <FilaInterruptor titulo="Recibir promociones" detalle={resumen?.consentimiento?.textos?.promociones ?? 'Ofertas y descuentos para ti.'}
              valor={promos} alCambiar={setPromos} color={t.color.magenta} />
          ) : null}
        </View>
      ) : null} />
  );
  const rotulo = enReglas && !aceptado ? 'Confirmar'
    : soloReglas ? 'Empezar'
      : pagina < PAGINAS - 1 ? 'Siguiente'
        : faltanAvisos ? 'Activar avisos y empezar' : 'Empezar';

  return (
    <View style={{ flex: 1 }}>
      <Aurora activa={!reducir} />
      {/* Arriba: «Atrás» desde la segunda página. No hay «Saltar». */}
      <View style={{ paddingTop: ins.top + 6, paddingHorizontal: 8, minHeight: ins.top + 50, flexDirection: 'row', justifyContent: 'flex-start' }}>
        {!soloReglas && pagina > 0 ? (
          <Presionable onPress={atras} hitSlop={10} accessibilityRole="button" accessibilityLabel="Atrás"
            style={({ pressed }) => ({ minHeight: 44, minWidth: 44, paddingHorizontal: 8, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 2, opacity: pressed ? 0.6 : 1 })}>
            <Icono sf="chevron.left" respaldo="‹" tam={20} color={t.color.magentaTexto} />
            <Text style={{ fontSize: 17, fontWeight: Platform.OS === 'ios' ? '400' : '600', color: t.color.magentaTexto }}>Atrás</Text>
          </Presionable>
        ) : null}
      </View>

      {soloReglas ? <View dataSet={{ documento: 'no' }} style={{ flex: 1 }}>{reglas}</View> : (
        <Animated.ScrollView dataSet={{ documento: 'no' }} ref={lista} horizontal pagingEnabled showsHorizontalScrollIndicator={false} bounces={false}
          onScroll={alDesplazar} scrollEventThrottle={16} style={{ flex: 1 }} decelerationRate="fast">
          <Pagina ancho={ancho} titulo="Tu tarjeta Puntos Salud"
            arte={<Tarjeta resumen={resumen} activa={pagina === 0} ancho={ancho} />}
            extra={<BotonWallet resumen={resumen} />}>
            Muéstrala en caja: por cada $1 de compra acumulas puntos, y 100 puntos = $1 de descuento. Tócala para ver tu código.
          </Pagina>
          <Pagina ancho={ancho} titulo="Tu nivel y tu cupón"
            arte={<Escalera actual={rangoReal(resumen?.mayorista) ? null : (resumen?.nivel?.clave === 'vip' ? 'bronce' : resumen?.nivel?.clave)} />}
            nota={resumen?.nivel?.activos === false
              ? (resumen?.nivel?.desde ? `Los niveles empiezan el ${fechaLarga(resumen.nivel.desde)}, con el reglamento nuevo.` : 'Los niveles se activan pronto, según el reglamento vigente.')
              : 'Los niveles y sus beneficios siguen el reglamento vigente.'}>
            {/* 2026-10-19: apagados, sin prometer beneficios que el reglamento
                vigente no da; encendidos, sin nombrar niveles a mano (el
                raspable se configura en el portal y puede cambiar de nivel). */}
            {resumen?.nivel?.activos === false
              ? 'Cuando se activen, tu nivel saldrá de lo que compraste en los últimos 12 meses.'
              : 'Mientras más compras, mejor tu material y tus beneficios. Mira los de tu nivel en Mis puntos.'}
          </Pagina>
          <Pagina ancho={ancho} titulo="Tienda y reservas" arte={<Insignia sf="bag.fill" respaldo="◍" color={t.color.magenta} texto={t.color.magentaTexto} />}>
            Aparta productos y retíralos sin hacer fila. Si llevan receta, súbela con una foto.
          </Pagina>
          <Pagina ancho={ancho} titulo="Chat con la farmacia" arte={<Insignia sf="bubble.left.and.bubble.right.fill" respaldo="✉" color={t.color.verde} texto={t.color.verdeTexto} />}
            nota={Platform.OS === 'web' ? undefined : 'En Mis tratamientos te recordamos tus tomas y cuándo te toca volver a comprar.'}>
            Pregúntanos por un medicamento, su precio o si lo tenemos. Te responde nuestro equipo.
          </Pagina>
          {reglas}
          {aceptado ? (
            <Pagina ancho={ancho} titulo="Avisos y seguridad" arte={<Insignia sf="bell.badge" respaldo="!" color={t.color.magenta} texto={t.color.magentaTexto} />}
              extra={<Permisos resumen={resumen} promos={faltanPromos ? promos : null} alCambiarPromos={setPromos} />}>
              {faltanAvisos
                ? 'Te avisamos cuando ganas puntos, cuando tu reserva está lista y cuando te responden en el chat. Cuando tu teléfono te pregunte, toca «Permitir».'
                : 'Te avisamos cuando ganas puntos, cuando tu reserva está lista y cuando te responden en el chat.'}
            </Pagina>
          ) : null}
        </Animated.ScrollView>
      )}

      {/* Abajo: los puntos y el botón principal. */}
      <View style={{ paddingHorizontal: 24, paddingBottom: ins.bottom + 16, paddingTop: 8, gap: 18, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
        {soloReglas ? null : (
          <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 }}
            accessible accessibilityRole="adjustable" accessibilityLabel={`Página ${pagina + 1} de ${PAGINAS}`}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => {
              if (e.nativeEvent.actionName === 'increment' && pagina < total - 1) ir(pagina + 1);
              if (e.nativeEvent.actionName === 'decrement' && pagina > 0) ir(pagina - 1);
            }}>
            {Array.from({ length: PAGINAS }, (_, i) => (
              <Punto key={i} i={i} x={x} ancho={ancho} activo={pagina === i} quieto={reducir} />
            ))}
          </View>
        )}
        {enReglas && !aceptado ? (
          <Texto nivel={2} estilo={{ textAlign: 'center', fontSize: 14, lineHeight: 19, marginBottom: -8 }}>
            {preguntar
              ? 'Al confirmar, declaras que leíste y aceptas los dos documentos, y se activa lo que dejes encendido.'
              : 'Al confirmar, declaras que leíste y aceptas los dos documentos.'}
          </Texto>
        ) : null}
        <Boton alTocar={siguiente} cargando={guardando || activando}>{rotulo}</Boton>
      </View>
    </View>
  );
}

// «Reglas y privacidad»: los dos documentos como filas con el cheque puesto.
// Tocar una abre el documento completo (la misma página publicada en el portal,
// la que se archiva como prueba) en una hoja. Es un Modal y no la ruta /legal:
// la guía ya es una pantalla modal, y así no se pierde en qué página iba.
function PaginaReglas({ ancho, aceptado, error, preguntas }) {
  const t = useTema();
  // En una pantalla baja el escudo se quita: los dos documentos tienen que
  // verse sin desplazar, porque «Confirmar» acepta los dos.
  // Con los interruptores hace falta más alto.
  const bajo = useWindowDimensions().height < (preguntas ? 900 : 700);
  const [abierto, setAbierto] = useState(null);
  const abrir = (d) => { Haptics.selectionAsync().catch(() => {}); setAbierto(d); };
  return (
    <>
      <Pagina ancho={ancho} titulo="Reglas y privacidad"
        arte={bajo ? null : <Insignia sf="checkmark.shield.fill" respaldo="✓" color={t.color.verde} texto={t.color.verdeTexto} />}
        extra={(
          <>
            {/* Arriba: en una pantalla baja, al final no se ve. */}
            {error ? <Texto nivel={2} estilo={{ textAlign: 'center', color: colorSistema.rojo, fontSize: 14 }}>{error}</Texto> : null}
            {DOCUMENTOS.map((d) => (
              <Presionable key={d.clave} onPress={() => abrir(d)} accessibilityRole="button"
                accessibilityLabel={`${d.rotulo}, leído`} accessibilityHint="Abre el documento completo."
                style={({ pressed }) => ({ minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 16,
                  flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colorSistema.superficie,
                  borderWidth: 1, borderColor: colorSistema.contornoSuave, opacity: pressed ? 0.7 : 1 })}>
                <Icono sf="checkmark.circle.fill" respaldo="✓" tam={26} color={t.color.verdeTexto} />
                <View style={{ flex: 1, gap: 1 }}>
                  <Text style={{ fontSize: 16, lineHeight: 21, fontWeight: '700', color: colorSistema.texto }}>{d.rotulo}</Text>
                  <Text style={{ fontSize: 13, lineHeight: 18, color: colorSistema.texto2 }}>Leído · toca para abrirlo</Text>
                </View>
                <Icono sf="chevron.right" respaldo="›" tam={16} color={colorSistema.texto2} />
              </Presionable>
            ))}
            {preguntas}
          </>
        )}>
        {aceptado ? 'Ya los aceptaste. Puedes releerlos en Cuenta.' : 'Toca un documento si quieres leerlo completo.'}
      </Pagina>
      {abierto ? <HojaDocumento documento={abierto} alCerrar={() => setAbierto(null)} /> : null}
    </>
  );
}

function HojaDocumento({ documento, alCerrar }) {
  const t = useTema();
  const ins = useSafeAreaInsets();
  return (
    <Hoja visible animationType="slide" presentationStyle="pageSheet" onRequestClose={alCerrar}>
      {/* En iPhone la hoja ya empieza debajo de la barra de estado. */}
      <View style={{ flex: 1, paddingTop: Platform.OS === 'ios' ? 0 : ins.top, backgroundColor: t.oscuro ? '#121016' : '#FFFFFF' }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 12 }}>
          <Text accessibilityRole="header" style={{ flex: 1, fontSize: 18, fontWeight: '800', color: colorSistema.texto }}>{documento.rotulo}</Text>
          <Presionable onPress={alCerrar} hitSlop={12} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: t.color.magentaTexto }}>Listo</Text>
          </Presionable>
        </View>
        <DocumentoLegal url={documento.url} />
      </View>
    </Hoja>
  );
}

// Una página: el arte arriba, el título, el texto y lo que se pueda hacer.
// Cada una se desplaza sola hacia abajo si la letra grande no cabe.
function Pagina({ ancho, arte, titulo, children, nota, extra }) {
  return (
    <ScrollView style={{ width: ancho }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingHorizontal: 28, paddingVertical: 16 }}
      showsVerticalScrollIndicator={false}>
      <View style={{ width: '100%', maxWidth: 460, alignSelf: 'center', alignItems: 'center', gap: 22 }}>
        {arte}
        <View style={{ gap: 10, alignItems: 'center' }}>
          <Text accessibilityRole="header" style={{ fontSize: 28, fontWeight: '800', letterSpacing: -0.4, textAlign: 'center', color: colorSistema.texto }}>{titulo}</Text>
          <Texto nivel={2} estilo={{ textAlign: 'center', fontSize: 17, lineHeight: 24 }}>{children}</Texto>
          {nota ? <Texto nivel={3} estilo={{ textAlign: 'center', fontSize: 14, lineHeight: 20 }}>{nota}</Texto> : null}
        </View>
        {extra ? <View style={{ alignSelf: 'stretch', gap: 10 }}>{extra}</View> : null}
      </View>
    </ScrollView>
  );
}

// Un punto del indicador: la píldora larga es la página actual. Sigue al dedo
// mientras se desliza; con movimiento reducido cambia de golpe.
function Punto({ i, x, ancho, activo, quieto }) {
  const t = useTema();
  const estilo = useAnimatedStyle(() => {
    if (quieto) return {};
    const p = x.value / Math.max(1, ancho);
    return {
      width: interpolate(p, [i - 1, i, i + 1], [8, 24, 8], Extrapolation.CLAMP),
      opacity: interpolate(p, [i - 1, i, i + 1], [0.35, 1, 0.35], Extrapolation.CLAMP),
    };
  });
  return (
    <Animated.View style={[{ height: 8, borderRadius: 4, backgroundColor: t.color.magenta,
      width: activo ? 24 : 8, opacity: activo ? 1 : 0.35 }, estilo]} />
  );
}

// El ícono grande de una página, en su círculo de color.
function Insignia({ sf, respaldo, color, texto }) {
  const t = useTema();
  return (
    <View style={{ width: 120, height: 120, borderRadius: 60, alignItems: 'center', justifyContent: 'center',
      backgroundColor: suave(color, t.oscuro ? 0.28 : 0.14) }}>
      <Icono sf={sf} respaldo={respaldo} tam={50} color={texto} />
    </View>
  );
}

// La tarjeta de la persona, la de verdad (se toca y gira); sin ficha todavía
// (pre-registro) o sin el resumen, una tarjeta quieta de muestra en Bronce.
function Tarjeta({ resumen, activa, ancho }) {
  const lado = Math.min(ancho - 56, 340);
  if (resumen?.codigo && !resumen.pendiente) {
    const material = rangoReal(resumen.mayorista)?.clave ?? resumen.nivel?.clave;
    return (
      <View style={{ width: lado }}>
        <TarjetaSocio activa={activa} nivel={material} nombre={resumen.nombre} saldo={Number(resumen.saldo ?? 0)} equivale={resumen.equivale}
          codigo={resumen.codigo} socioDesde={resumen.socio_desde} equipo={!!resumen.empleado} />
      </View>
    );
  }
  const p = COLORES_NIVEL.bronce;
  return (
    <LinearGradient colors={p.frente} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
      style={{ width: lado, aspectRatio: 1.586, borderRadius: 18, padding: 20, justifyContent: 'space-between' }}>
      <Image source={require('../assets/logo-farmacias.png')} accessibilityLabel="Farmacias La Popular y La Salud" style={{ width: 177, height: 24, tintColor: '#FFFFFF' }} />
      <View style={{ gap: 2 }}>
        <Text style={{ color: p.acento, fontSize: 12, fontWeight: '700', letterSpacing: 1 }}>{p.rotulo}</Text>
        <Text style={{ color: '#FFFFFF', fontSize: 26, fontWeight: '800' }}>0 pts</Text>
      </View>
    </LinearGradient>
  );
}

// La escalera de materiales, del de entrada al más alto, con el actual marcado.
function Escalera({ actual }) {
  const t = useTema();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 10 }}
      accessible accessibilityLabel={`Niveles: Bronce, Plata, Oro y Platino${actual ? `. El tuyo: ${ESCALERA.find(([c]) => c === actual)?.[1] ?? ''}` : ''}`}>
      {ESCALERA.map(([clave, nombre], i) => {
        const p = COLORES_NIVEL[clave];
        const tuyo = clave === actual;
        return (
          <View key={clave} style={{ alignItems: 'center', gap: 8 }}>
            <LinearGradient colors={p.frente} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
              style={{ width: 62, height: 40 + i * 12, borderRadius: 10,
                borderWidth: tuyo ? 3 : 0, borderColor: t.color.magenta }} />
            <Text style={{ fontSize: 13, fontWeight: tuyo ? '800' : '600', color: tuyo ? t.color.magentaTexto : colorSistema.texto2 }}>{nombre}</Text>
          </View>
        );
      })}
    </View>
  );
}

// «Agregar a Wallet», si la cartera del teléfono está y la tarjeta no.
function BotonWallet({ resumen }) {
  const pedir = useSesion((s) => s.pedir);
  const [cargando, setCargando] = useState(false);
  const [lista, setLista] = useState(false);
  const apple = Platform.OS === 'ios' && walletDisponible() && !!resumen?.wallet_serial && !tienePase(resumen.wallet_serial);
  const google = googleWalletDisponible(resumen);
  if (lista || (!apple && !google)) return null;
  const tocar = async () => {
    if (cargando) return;
    setCargando(true);
    try {
      if (apple) {
        const ok = await sinBloquear(() => agregarDirecto(pedir, null));
        if (ok) setLista(true);
        else if (ok === null && !(await agregarPorSafari(pedir, null))) Alert.alert('No se pudo preparar la tarjeta', 'Revisa tu conexión e intenta de nuevo.');
      } else if (await sinBloquear(() => agregarAGoogleWallet(pedir, null))) setLista(true);
      else Alert.alert('No se pudo preparar la tarjeta', 'Revisa tu conexión e intenta de nuevo.');
    } finally { setCargando(false); }
  };
  return <Boton tipo="secundario" cargando={cargando} alTocar={tocar}>{apple ? 'Agregar a Apple Wallet' : 'Agregar a Google Wallet'}</Boton>;
}

// Los dos permisos de la última página, cada uno con su botón. El de avisos
// sigue el mismo camino que el interruptor de Cuenta (permiso del sistema →
// token → servidor → se recuerda en el teléfono); el de biometría, el de
// lib/bloqueo con el nombre real de lo que el teléfono tiene registrado.
function Permisos({ resumen, promos, alCambiarPromos }) {
  const t = useTema();
  const bloqueoActivo = useBloqueo((s) => s.activo);
  const encender = useBloqueo((s) => s.encender);
  const [biometria, setBiometria] = useState(null);
  const [bloqueando, setBloqueando] = useState(false);
  useEffect(() => { nombreBiometria().then(setBiometria); }, []);

  const activarBloqueo = async () => {
    if (bloqueando || bloqueoActivo) return;
    setBloqueando(true);
    const ok = await encender();
    setBloqueando(false);
    if (ok) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    else Alert.alert('No se activó el bloqueo', `Para activarlo hay que confirmar ${conBiometria(biometria)}.`);
  };
  const rotuloBio = biometria === 'Face ID' || biometria === 'Touch ID' ? biometria
    : biometria === 'huella' ? 'la huella' : biometria === 'reconocimiento facial' ? 'el reconocimiento facial' : 'el bloqueo biométrico';
  const sinAvisosWeb = Platform.OS === 'web' && !estadoAvisosWeb()?.soportado;
  return (
    <>
      {promos === null ? null : (
        <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colorSistema.contornoSuave, backgroundColor: colorSistema.superficie, overflow: 'hidden' }}>
          <FilaInterruptor titulo="Recibir promociones" detalle={resumen?.consentimiento?.textos?.promociones ?? 'Ofertas y descuentos para ti.'}
            valor={promos} alCambiar={alCambiarPromos} color={t.color.magenta} />
        </View>
      )}
      {resumen?.acepta_avisos === true ? <Hecho texto="Avisos activados" /> : null}
      {sinAvisosWeb ? <Texto nivel={3} estilo={{ textAlign: 'center', fontSize: 14 }}>Para recibir avisos, agrega Puntos Salud a tu pantalla de inicio y actívalos en Cuenta. Mientras tanto, los verás en la campana del Inicio.</Texto> : null}
      {biometria ? (bloqueoActivo ? <Hecho texto={`Bloqueo ${conBiometria(biometria)} activado`} />
        : <Boton tipo="secundario" cargando={bloqueando} alTocar={activarBloqueo}>{`Activar ${rotuloBio}`}</Boton>) : null}
      <Texto nivel={3} estilo={{ textAlign: 'center', fontSize: 13 }}>Puedes cambiar todo esto cuando quieras en Cuenta.</Texto>
    </>
  );
}

function Hecho({ texto }) {
  const t = useTema();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48 }}>
      <Icono sf="checkmark.circle.fill" respaldo="✓" tam={20} color={t.color.verdeTexto} />
      <Text style={{ flexShrink: 1, fontSize: 16, fontWeight: '600', color: colorSistema.texto }}>{texto}</Text>
    </View>
  );
}
