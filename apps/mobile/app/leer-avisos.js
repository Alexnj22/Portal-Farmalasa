// Los avisos sin leer, al entrar (2026-11-11, usuario: «que salgan al iniciar
// sesión, así se obliga a leerlos»). Antes ni la app ni el portal los
// mostraban solos: quedaban en Mis avisos y nadie entraba (en los últimos 60
// días, menos de un lector por aviso).
//
// Uno por pantalla, urgentes primero (el orden del mazo de Mis avisos), sin
// forma de cerrarla: cada uno se confirma con «Entendido», que lo marca leído
// con la MISMA escritura de Mis avisos (`markAnnouncementAsRead`). Si la marca
// falla (sin señal) se avisa y se sigue: el aviso vuelve a salir la próxima
// vez, mejor que dejar a alguien encerrado sin poder trabajar.
//
// Lo abre `useAvisosAlEntrar` (app/(tabs)/_layout.js): al abrir la app, al
// volver a ella y al tocar o recibir una notificación (2026-12-18), no una vez
// por sesión. Sólo los avisos FIJOS: uno no fijo llega como notificación y queda
// en Mis avisos.
//
// La lista la da la base (`mis_avisos_fijos`): los fijos sin leer de quien
// llama, ya filtrados por audiencia, publicados y urgentes primero. Si no se
// puede leer, se usa la regla del núcleo sobre lo que ya tiene el teléfono.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, ScrollView, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { avisosParaConfirmar, destinoDelComunicado, imagenDelComunicado } from '@nucleo/utils/misComunicados';
import { leerMisAvisosFijos } from '@nucleo/data/system';
import { avisoDeLaBase } from '@nucleo/utils/avisoDeLaBase';
import ContenidoDeAviso from '../componentes/avisos/ContenidoDeAviso';
import { fechaTexto } from '@nucleo/utils/fecha';
import Vidrio from '../componentes/Vidrio';
import Boton from '../componentes/Boton';
import ConAurora from '../componentes/ConAurora';
import { colorSistema } from '../componentes/Formulario';
import { MARCA, tintaSobre } from '../componentes/inicio/marca';

// La regla vive en el núcleo (`avisosParaConfirmar`, 2026-12-08): la misma
// decide qué aviso obliga en el portal (`AvisosAlLlegar.jsx`).
export const avisosSinLeer = avisosParaConfirmar;

// Si esta pantalla ya está abierta, el disparador no la vuelve a empujar.
export const pantallaDeAvisos = { abierta: false };

/** Los fijos sin leer según la base; `null` si no se pudo leer. */
export async function avisosFijosSinLeer() {
  try {
    const { data, error } = await leerMisAvisosFijos();
    if (error || !Array.isArray(data)) return null;
    return data.map(avisoDeLaBase);
  } catch { return null; }
}

export default function LeerAvisos() {
  const { user } = useAuth();
  const comunicados = useStaffStore((s) => s.announcements);
  const roles = useStaffStore((s) => s.roles);
  const marcar = useStaffStore((s) => s.markAnnouncementAsRead);
  // La lista se fija al abrir: al marcar uno, el store lo saca y el índice se correría.
  const inicial = useRef(null);
  if (inicial.current === null) inicial.current = avisosSinLeer(comunicados, user, roles);
  const [lista, setLista] = useState(inicial.current);
  // La base ya contestó (o falló): desde ahí, una lista vacía es definitiva.
  const [leida, setLeida] = useState(false);
  useEffect(() => {
    pantallaDeAvisos.abierta = true;
    let vivo = true;
    // La base manda: si respondió, su lista reemplaza la del teléfono antes de confirmar el primero.
    avisosFijosSinLeer().then((deLaBase) => {
      if (!vivo) return;
      if (deLaBase) setLista((l) => (l === inicial.current ? deLaBase : l));
      setLeida(true);
    });
    return () => { vivo = false; pantallaDeAvisos.abierta = false; };
  }, []);
  const [i, setI] = useState(0);
  // En este fullScreenModal de iOS, `SafeAreaView` mide 0 y el título queda bajo la
  // barra de estado (medido en el simulador, 2026-12-18): los márgenes salen del proveedor.
  const margen = useSafeAreaInsets();
  const [ocupado, setOcupado] = useState(false);
  const a = lista[i];

  const salir = () => (router.canGoBack() ? router.back() : router.replace('/inicio'));
  const entendido = async () => {
    if (!a) return salir();
    setOcupado(true);
    let ok = false;
    try { ok = await marcar(a.id, user.id); } catch { ok = false; }
    setOcupado(false);
    if (!ok) Alert.alert('No se pudo guardar', 'Sin conexión: este aviso volverá a salir la próxima vez que entres.');
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (i + 1 < lista.length) setI(i + 1); else salir();
  };

  const urgente = a?.priority === 'URGENT';
  const fecha = useMemo(() => (a?.date ? fechaTexto(a.date) : ''), [a?.date]);
  // Vacía (ya se confirmó en otro equipo, o la base no contestó y el teléfono no
  // tenía ninguno): este modal no tiene gesto para cerrarse, así que se sale solo.
  // Antes quedaba en blanco y sin salida (Revisión, 2026-12-18).
  const vacia = !a && (leida || lista.length > 0);
  useEffect(() => { if (vacia) salir(); }, [vacia]); // eslint-disable-line react-hooks/exhaustive-deps -- `salir` es estable en lo que importa
  if (!a) return null;
  return (
    <ConAurora>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: false, presentation: 'fullScreenModal' }} />
      <View style={{ flex: 1, paddingTop: margen.top, paddingBottom: margen.bottom }}>
        <View style={{ paddingHorizontal: 20, paddingTop: 12, gap: 4 }}>
          <Text style={{ color: colorSistema.texto, fontSize: 28, fontWeight: '800' }}>
            {lista.length === 1 ? 'Tienes un aviso' : `Tienes ${lista.length} avisos`}
          </Text>
          <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>
            {`Léelo y confírmalo para seguir · ${i + 1} de ${lista.length}`}
          </Text>
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 24 }}>
          <Vidrio radio={22}>
            <View style={{ padding: 18, gap: 12 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {urgente ? <Etiqueta texto="Urgente" color={MARCA.rojo} /> : null}
                <Etiqueta texto={destinoDelComunicado(a)} color={MARCA.violeta} />
              </View>
              <Text style={{ color: colorSistema.texto, fontSize: 21, fontWeight: '700' }}>{a.title}</Text>
              {imagenDelComunicado(a) ? (
                <Image source={{ uri: imagenDelComunicado(a) }} resizeMode="contain" accessibilityIgnoresInvertColors
                  style={{ width: '100%', height: 220, borderRadius: 14 }} />
              ) : null}
              <ContenidoDeAviso aviso={a} />
              {fecha ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{fecha}</Text> : null}
            </View>
          </Vidrio>
        </ScrollView>
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Boton onPress={entendido} ocupado={ocupado}>{i + 1 < lista.length ? 'Entendido · siguiente' : 'Entendido'}</Boton>
        </View>
      </View>
    </ConAurora>
  );
}

function Etiqueta({ texto, color }) {
  if (!texto) return null;
  return (
    <View style={{ borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: color }}>
      <Text style={{ color: tintaSobre(color), fontSize: 12, fontWeight: '700' }}>{texto}</Text>
    </View>
  );
}
