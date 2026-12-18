// Mis avisos (comunicados), NATIVO — `EmployeeAnnouncementsView`: los
// comunicados internos que le tocan a esta persona. «Sin leer» en el orden del
// mazo del portal (urgentes primero, del más viejo al más nuevo) y «Leídos»
// del mes con sus subfiltros (urgentes, global, sucursal, cargo, personal) y
// «Ver anteriores». Cada tarjeta trae lo mismo que la del portal: urgente,
// «Actualización» si cambió después de leerlo, el destino, el texto, el
// detalle de la solicitud que lo originó, la fecha y si fue editado.
//
// Marcar leído usa `markAnnouncementAsRead`, la MISMA del store (la escritura
// la hace el servidor). Como el mazo del portal, se puede deshacer: el aviso se
// aparta y la marca sale a los 5 s si no se toca «Deshacer».
//
// Qué le toca y cada pestaña salen del núcleo (`misComunicados`).
//
// Ojo: la pestaña «Avisos» de la app son las NOTIFICACIONES; esto es otra cosa
// (en el portal, `/mis-avisos`).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Image, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import {
  TIPO_DE_CONSTANCIA, aplicarFiltroDeLeidos, comunicadosDeLaPersona, comunicadosDeLaPestana,
  destinoDelComunicado, filtrosDeLeidos, hayLeidosViejos, imagenDelComunicado, loLeyoAntesDeEditarse, yaLoLeyo,
} from '@nucleo/utils/misComunicados';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto } from '@nucleo/utils/fecha';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { BotonGrande, Vacio } from '../componentes/formulario/Piezas';
import { Pildora } from '../componentes/avisos/Piezas';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import Vidrio from '../componentes/Vidrio';
import ContenidoDeAviso from '../componentes/avisos/ContenidoDeAviso';
import { MARCA } from '../componentes/inicio/marca';

const PESTANAS = [{ id: 'UNREAD', label: 'Sin leer' }, { id: 'READ', label: 'Leídos' }];
const corta = (d) => (d ? fechaTexto(d, { weekday: 'short', day: '2-digit', month: 'short' }) : null);
const DESTINO_COLOR = { get GLOBAL() { return MARCA.azulClaro; }, BRANCH: MARCA.verde, ROLE: MARCA.violetaClaro };

function DetalleDeSolicitud({ meta }) {
  if (!meta?.requestType) return null;
  const aprobada = meta.status === 'APPROVED';
  const lineas = [];
  if (meta.requestType === 'SHIFT_CHANGE') {
    if (meta.targetEmployeeName) lineas.push(`Con: ${meta.targetEmployeeName}`);
    if (meta.date) lineas.push(corta(meta.date));
    if (meta.myShift || meta.targetShift) {
      const tuyo = meta.myShift && meta.myShift !== 'No especificado' ? meta.myShift : '—';
      const otro = meta.targetShift && meta.targetShift !== 'No especificado' ? meta.targetShift : '—';
      lineas.push(`Tu turno: ${tuyo} · El de ${meta.targetEmployeeName?.split(' ')[0] || 'tu compañero'}: ${otro}`);
    }
  } else if ((meta.requestType === 'VACATION' || meta.requestType === 'DISABILITY') && meta.startDate) {
    const rango = meta.endDate && meta.endDate !== meta.startDate ? `${corta(meta.startDate)} — ${corta(meta.endDate)}` : corta(meta.startDate);
    lineas.push(meta.requestType === 'DISABILITY' && meta.days ? `${rango} (${meta.days} días)` : rango);
  } else if (meta.requestType === 'PERMIT' && meta.permissionDates?.length) {
    lineas.push(meta.permissionDates.map(corta).join(' · '));
  } else if (meta.requestType === 'ADVANCE' && meta.amount) {
    lineas.push(formatMoney(meta.amount));
  } else if (meta.requestType === 'CERTIFICATE' && meta.certificateType) {
    lineas.push(TIPO_DE_CONSTANCIA[meta.certificateType] || meta.certificateType);
  }
  if (!lineas.length) return null;
  return (
    <View style={{ borderRadius: 12, padding: 10, gap: 3, backgroundColor: aprobada ? 'rgba(18,183,106,0.14)' : 'rgba(240,68,56,0.14)' }}>
      {lineas.map((l, i) => <Text key={i} style={{ color: colorSistema.texto, fontSize: 14, fontWeight: i ? '400' : '600' }}>{l}</Text>)}
    </View>
  );
}

function Tarjeta({ a, userId, onLeer }) {
  const leido = yaLoLeyo(a, userId);
  const urgente = a.priority === 'URGENT';
  return (
    <View style={{ marginHorizontal: 16 }}>
      <Vidrio radio={20} tinte={urgente && !leido ? 'rgba(240,68,56,0.16)' : undefined}>
        <View style={{ padding: 14, gap: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: leido ? colorSistema.texto2 : urgente ? MARCA.rojo : MARCA.azulClaro }} />
            {urgente ? <Pildora texto="Urgente" color={MARCA.rojo} /> : null}
            {loLeyoAntesDeEditarse(a, userId) ? <Pildora texto="Actualización" color={MARCA.ambar} /> : null}
            <Pildora texto={destinoDelComunicado(a)} color={DESTINO_COLOR[a.targetType] || MARCA.violeta} />
          </View>
          <View style={{ gap: 4 }}>
            <Text style={{ color: leido ? colorSistema.texto2 : colorSistema.texto, fontSize: 18, fontWeight: '700' }}>{a.title}</Text>
            <ContenidoDeAviso aviso={a} tamano={15} color={colorSistema.texto2} />
          </View>
          {imagenDelComunicado(a) ? (
            <Image source={{ uri: imagenDelComunicado(a) }} resizeMode="contain" accessibilityIgnoresInvertColors
              style={{ width: '100%', height: 180, borderRadius: 12 }} />
          ) : null}
          <DetalleDeSolicitud meta={a.metadata} />
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text style={{ color: colorSistema.texto2, fontSize: 12, flex: 1 }}>
              {fechaTexto(a.date, { day: '2-digit', month: 'short', year: 'numeric' })}
              {a.editedAt ? ` · editado ${fechaTexto(a.editedAt, { day: '2-digit', month: 'short' })}` : ''}
            </Text>
            {leido ? <Pildora texto="Leído" color={MARCA.verde} /> : (
              <Pressable onPress={() => onLeer(a)} hitSlop={8} accessibilityRole="button"
                style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6, transform: [{ scale: pressed ? 0.96 : 1 }] })}>
                <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '700' }}>Marcar leído</Text>
              </Pressable>
            )}
          </View>
        </View>
      </Vidrio>
    </View>
  );
}

const Separador = () => <View style={{ height: 12 }} />;

export default function Comunicados() {
  const { user } = useAuth();
  const comunicados = useStaffStore((s) => s.announcements);
  const roles = useStaffStore((s) => s.roles);
  const marcar = useStaffStore((s) => s.markAnnouncementAsRead);
  const recargar = useStaffStore((s) => s.fetchBoot);
  const [pestana, setPestana] = useState('UNREAD');
  const [filtro, setFiltro] = useState('ALL');
  const [verViejos, setVerViejos] = useState(false);
  const [texto, setTexto] = useState('');
  const [apartados, setApartados] = useState([]); // [{ id, timer }] — la ventana de «Deshacer»
  const [recargando, setRecargando] = useState(false);
  const apartadosRef = useRef(apartados);
  useEffect(() => { apartadosRef.current = apartados; }, [apartados]);
  // Al salir, lo apartado se marca ya: que no vuelva como «sin leer».
  useEffect(() => () => {
    apartadosRef.current.forEach((p) => { clearTimeout(p.timer); if (user?.id) marcar(p.id, user.id); });
  }, [marcar, user?.id]);

  const mios = useMemo(() => comunicadosDeLaPersona(comunicados, user, roles || []), [comunicados, user, roles]);
  const dePestana = useMemo(() => comunicadosDeLaPestana(mios, pestana, user?.id, { verViejos }), [mios, pestana, user?.id, verViejos]);
  const filtros = useMemo(() => (pestana === 'READ' ? filtrosDeLeidos(dePestana) : []), [pestana, dePestana]);
  const lista = useMemo(() => {
    const ocultos = new Set(apartados.map((p) => p.id));
    return aplicarFiltroDeLeidos(dePestana, pestana === 'READ' ? filtro : 'ALL')
      .filter((a) => !ocultos.has(a.id))
      .filter((a) => !texto.trim() || tokenMatch(texto.trim(), a.title, a.message));
  }, [dePestana, pestana, filtro, apartados, texto]);

  const leer = (a) => {
    if (!user?.id) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    const timer = setTimeout(() => {
      marcar(a.id, user.id);
      setApartados((prev) => prev.filter((p) => p.id !== a.id));
    }, 5000);
    setApartados((prev) => [...prev, { id: a.id, timer }]);
  };
  const deshacer = () => {
    const ultimo = apartados[apartados.length - 1];
    if (!ultimo) return;
    clearTimeout(ultimo.timer);
    setApartados((prev) => prev.slice(0, -1));
  };
  const leerTodos = () => Alert.alert('¿Marcar todos como leídos?', `Son ${lista.length} aviso${lista.length === 1 ? '' : 's'} sin leer.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Marcar', onPress: () => { lista.forEach((a) => marcar(a.id, user.id)); } },
  ]);

  const gruposDeLeidos = pestana === 'READ' ? [{ id: 'tipo', titulo: 'Mostrar', porDefecto: 'ALL', activa: filtro, onCambiar: setFiltro,
    opciones: filtros.map((f) => ({ id: f.key, label: `${f.label} · ${f.count}` })) }] : [];

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Mis avisos',
        headerSearchBarOptions: { placeholder: 'Buscar en los avisos', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto('') },
      }} />
      {pestana === 'READ' ? <MenuDeFiltros grupos={gruposDeLeidos} /> : null}
      {/* Lista virtualizada: con «meses anteriores» abiertos son todos los
          comunicados de la persona, y un ScrollView los pinta todos de golpe. */}
      {/* Fijo arriba al desplazar (2026-11-11). */}
      <FijoArriba>
        <Segmentos opciones={PESTANAS}
          activa={pestana} onCambiar={(v) => { setPestana(v); setFiltro('ALL'); }} />
      </FijoArriba>
      <FlatList style={{ flex: 1 }} data={lista} keyExtractor={(a) => String(a.id)}
        contentContainerStyle={{ paddingVertical: 12, paddingBottom: 48 }}
        ItemSeparatorComponent={Separador}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        initialNumToRender={8} windowSize={7} removeClippedSubviews
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await Promise.resolve(recargar?.({ force: true })).catch(() => {}); setRecargando(false); }} />}
        ListHeaderComponent={(
          <View style={{ gap: 12, marginBottom: 12 }}>
            <FiltrosActivos grupos={gruposDeLeidos} />
            {apartados.length ? (
              <View style={{ marginHorizontal: 16 }}>
                <BotonGrande texto={`Deshacer · ${apartados.length} marcado${apartados.length === 1 ? '' : 's'}`} borde color={MARCA.azulClaro} onPress={deshacer} />
              </View>
            ) : null}
          </View>
        )}
        renderItem={({ item }) => <Tarjeta a={item} userId={user?.id} onLeer={leer} />}
        ListEmptyComponent={(
          <Vacio tono={pestana === 'UNREAD' && !texto.trim() ? 'bien' : 'neutro'} icono={texto.trim() ? 'Search' : undefined}
            titulo={pestana === 'UNREAD' && !texto.trim() ? 'Todo al día' : texto.trim() ? 'Sin resultados' : 'Nada por aquí'}
            detalle={pestana === 'UNREAD' && !texto.trim() ? 'Leíste todos tus avisos.' : texto.trim() ? 'Ningún aviso con ese texto.' : 'No hay avisos leídos este mes.'} />
        )}
        ListFooterComponent={(
          <View style={{ gap: 12, marginTop: 12 }}>
            {pestana === 'UNREAD' && lista.length > 1 ? (
              <View style={{ marginHorizontal: 16 }}><BotonGrande texto="Marcar todos como leídos" borde color={MARCA.verde} onPress={leerTodos} /></View>
            ) : null}
            {pestana === 'READ' && !verViejos && hayLeidosViejos(mios, user?.id) ? (
              <View style={{ marginHorizontal: 16 }}><BotonGrande texto="Ver los de meses anteriores" borde color={MARCA.azulClaro} onPress={() => setVerViejos(true)} /></View>
            ) : null}
          </View>
        )} />
    </>
  );
}
