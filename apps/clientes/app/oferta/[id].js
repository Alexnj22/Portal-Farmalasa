// El detalle de una oferta, como HOJA del sistema (la tarjeta que sube desde
// abajo y se cierra deslizándola, igual que en Mapas o en la App Store).
//
// Antes abría con el zoom de la tarjeta (`Link.AppleZoom`) y se veía mal
// (probado en TestFlight el 2026-10-06): la foto llegaba hasta arriba, debajo
// de la barra de estado, con el borde desenfocado de la cabecera
// transparente, y durante la transición seguían viéndose las otras ofertas
// hasta que desaparecían. La hoja tiene fondo propio, no tiene cabecera y deja
// ver detrás sólo la lista atenuada, que es lo que el sistema hace.
//
// Orden de la información, de lo que más se pregunta a lo que menos:
//   1. qué es y cuánto rebaja (foto, etiqueta, título);
//   2. hasta cuándo, dónde y para quién (tres datos en fila);
//   3. los productos con el precio antes, el de ahora y CUÁNTO se ahorra;
//   4. las condiciones, y cómo se usa: «se aplica en caja».
import { useEffect, useRef, useState } from 'react';
import { compartirOferta } from '../../lib/compartir';
import { ScrollView, Text, View } from 'react-native';
import Presionable from '../../componentes/Presionable';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { BadgeAnticipado, BadgeNivel, PortadaOferta, Plazo } from '../../componentes/TarjetaOferta';
import { EXCLUSIVAS, comoLlegar, useMiNivel } from '../../lib/exclusiva';
import { Entrada } from '../../componentes/animacion';
import { Cargando, RADIO, Seccion, Vacio } from '../../componentes/ui';
import { colorSistema } from '../../componentes/sistema';
import { useOfertas } from '../../lib/ofertas';
import { useSesion } from '../../lib/sesion';
import { useCuenta } from '../../lib/cuenta';
import ReservarHoja from '../../componentes/ReservarHoja';
import { seguirSiYaReservado } from '../../lib/reservaDuplicada';
import { navegar } from '../../lib/navegar';
import Icono from '../../componentes/Icono';
import { dolares, fecha } from '../../lib/formato';
import { acentoDe, suave, useTema } from '../../tema/tema';
import { useAireArriba } from '../../componentes/AireArriba';

export default function Oferta() {
  const { id, reservar } = useLocalSearchParams();
  const ins = useSafeAreaInsets();
  const arriba = useAireArriba();
  const t = useTema();
  const datos = useOfertas((s) => s.datos);
  const token = useSesion((s) => s.token);
  // Pre-registrado (todavía sin ficha): no puede reservar; ni se le ofrece.
  const preRegistro = useCuenta((s) => !!s.resumen?.pendiente);
  const [reservando, setReservando] = useState(null);
  const autoAbierta = useRef(false);
  const cargar = useOfertas((s) => s.cargar);
  const de = useOfertas((s) => s.de);
  const o = datos?.ofertas?.find((x) => String(x.id) === String(id));
  // Abierta desde un enlace o un aviso, en frío, la lista todavía no está en
  // memoria: se pide en vez de decir «ya no está».
  useEffect(() => { if (!datos) cargar(); }, [datos, cargar]);
  // La lista en memoria puede ser vieja (2026-10-12): abierta desde un aviso,
  // una historia o un banner, la oferta nueva todavía no estaba y salía «ya no
  // está»; y la lista de antes de entrar seguía diciendo «exclusiva para
  // socios». Si no aparece, o es de otra sesión, se pide de nuevo UNA vez
  // (por cada «quién mira») antes de darla por terminada.
  const quien = token ? 'sesion' : 'publica';
  const revisada = useRef(null);
  const [revisando, setRevisando] = useState(false);
  const porRevisar = !!datos?.ok && (!o || de !== quien) && revisada.current !== quien;
  useEffect(() => {
    if (!porRevisar) return;
    revisada.current = quien;
    setRevisando(true);
    cargar({ forzar: true }).catch(() => {}).finally(() => setRevisando(false));
  }, [porRevisar, quien, cargar]);
  // Reservar: con sesión y oferta disponible (lo exclusivo, sólo socios).
  // Su nivel la ve antes («pronto»; los días se configuran en el portal desde
  // el 2026-10-19): se mira, pero se reserva desde que empieza.
  // Exclusiva por nivel (2026-10-14): la VE todo el mundo, la reserva quien
  // llega (lo decide el servidor: `disponible_para_ti`). Un servidor viejo no
  // lo manda: entonces vale `disponible`.
  const paraTi = o ? (o.disponible_para_ti ?? o.disponible) : false;
  const faltaNivel = !!o?.nivel_minimo && !!token && o.disponible && !preRegistro && !paraTi;
  const miNivel = useMiNivel();
  const puedeReservar = !!o && !!token && o.disponible && paraTi && !preRegistro && !o.pronto;
  // Desde «Reservar» de una historia: con un solo producto, la hoja se abre
  // sola; con varios, cada uno tiene su botón.
  // Si ese producto ya está reservado, se pregunta antes de abrir la hoja
  // (2026-10-09). Para ver la reserva, primero se cierra esta hoja.
  const abrirReserva = async (p) => {
    const seguir = await seguirSiYaReservado(p.id, {
      alVer: (r) => { router.back(); setTimeout(() => navegar(`/reservas?resaltar=${r.id}`), 300); },
    });
    if (seguir) setReservando(p);
  };
  // En un efecto y con su limpieza (2026-10-12): antes el reloj se programaba
  // durante el dibujo y nadie lo cancelaba al cerrar la hoja.
  const unico = o?.productos?.length === 1 ? o.productos[0] : null;
  useEffect(() => {
    if (reservar !== '1' || !puedeReservar || !unico || reservando || autoAbierta.current) return undefined;
    const reloj = setTimeout(() => { autoAbierta.current = true; abrirReserva(unico); }, 350);
    return () => clearTimeout(reloj);
  }, [reservar, puedeReservar, unico, reservando]); // eslint-disable-line react-hooks/exhaustive-deps -- `abrirReserva` se lee en el momento

  // El fondo de pantalla del sistema (2026-11-04; antes dos hex a mano).
  const fondo = colorSistema.fondo;
  const superficie = t.oscuro ? '#1E1B24' : '#FFFFFF';
  const cerrar = () => { Haptics.selectionAsync().catch(() => {}); router.back(); };

  if (!datos || porRevisar || revisando) return <View style={{ flex: 1, backgroundColor: fondo }}><Cargando /></View>;
  // Falló la red: no es «ya no está». Se dice y se puede reintentar.
  if (!datos.ok) {
    return (
      <View style={{ flex: 1, backgroundColor: fondo, justifyContent: 'center' }}>
        {/* «Reintentar» con el botón del sistema dentro del vacío (2026-11-04). */}
        <View style={{ padding: 16 }}>
          <Vacio titulo="No se pudo cargar" accion="Reintentar" alAccion={() => cargar({ forzar: true }).catch(() => {})}>{datos.mensaje ?? 'Revisa tu conexión.'}</Vacio>
        </View>
      </View>
    );
  }
  if (!o) {
    return (
      <View style={{ flex: 1, backgroundColor: fondo }}>
        <Vacio titulo="Esta oferta ya no está">Puede que haya terminado. Vuelve a la lista de ofertas.</Vacio>
      </View>
    );
  }
  const a = acentoDe(t, o.acento);
  const ahorroMax = Math.max(0, ...(o.productos ?? []).map((p) => (p.precio ?? 0) - (p.precio_descuento ?? 0)));

  return (
    <View style={{ flex: 1, backgroundColor: fondo }}>
      <ScrollView contentInsetAdjustmentBehavior="never"
        onScrollEndDrag={(e) => { if (e.nativeEvent.contentOffset.y < -80) router.back(); }} scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: ins.bottom + 32, width: '100%', maxWidth: 560, alignSelf: 'center' }}>
        <PortadaOferta compartible={false} oferta={o} alto={260} conTitulo={false} />

        <View style={{ paddingHorizontal: 20, paddingTop: 18, gap: 16 }}>
          <Entrada indice={0} estilo={{ gap: 6 }}>
            {o.pronto || o.nivel_minimo ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                {o.pronto ? <BadgeAnticipado tam={13} /> : null}
                {o.nivel_minimo ? <BadgeNivel nivel={o.nivel_minimo} tam={13} /> : null}
              </View>
            ) : null}
            {o.pronto ? (
              <Text style={{ fontSize: 14, fontWeight: '600', color: colorSistema.texto2 }}>
                La ves antes que nadie por tu nivel. Se puede reservar desde el {fecha(o.inicio)}.
              </Text>
            ) : null}
            <Text style={{ fontSize: 28, fontWeight: '800', letterSpacing: -0.5, color: colorSistema.texto }}>{o.titulo}</Text>
            {o.disponible && o.descripcion ? (
              <Text style={{ fontSize: 17, lineHeight: 23, color: colorSistema.texto2 }}>{o.descripcion}</Text>
            ) : null}
            {ahorroMax > 0 ? (
              <View style={{ alignSelf: 'flex-start', backgroundColor: suave(a.fuerte, 0.16), borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, marginTop: 4 }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: a.texto }}>Ahorras hasta {dolares(ahorroMax)}</Text>
              </View>
            ) : null}
          </Entrada>

          {/* Hasta cuándo · dónde · para quién */}
          <Entrada indice={1}>
            <View style={{ flexDirection: 'row', backgroundColor: superficie, borderRadius: RADIO.medio, paddingVertical: 14 }}>
              <Dato titulo="Vigencia">
                <Plazo fin={o.fin} color={a.fuerte} />
              </Dato>
              <Separador />
              <Dato titulo="Dónde" texto={o.salas ? o.salas.join(', ') : 'Todas las sucursales'} />
              <Separador />
              <Dato titulo="Para" texto={o.nivel_minimo ? (EXCLUSIVAS[o.nivel_minimo]?.rotulo ?? 'Socios') : o.exclusiva ? 'Socios' : 'Todos'} />
            </View>
          </Entrada>

          {!o.disponible ? (
            <Entrada indice={2}>
              <View style={{ backgroundColor: suave(a.fuerte, 0.14), borderRadius: RADIO.medio, padding: 16, gap: 4 }}>
                <Text style={{ fontSize: 17, fontWeight: '700', color: colorSistema.texto }}>Exclusiva para socios</Text>
                <Text style={{ fontSize: 15, lineHeight: 21, color: colorSistema.texto2 }}>
                  Únete al programa de puntos para ver los productos y usar esta oferta.
                </Text>
              </View>
            </Entrada>
          ) : null}

          {faltaNivel ? (
            <Entrada indice={2}>
              <View style={{ backgroundColor: suave(a.fuerte, 0.14), borderRadius: RADIO.medio, padding: 16, gap: 4 }}>
                <Text style={{ fontSize: 17, fontWeight: '700', color: colorSistema.texto }}>
                  Exclusiva para {o.nivel_minimo === 'mayoreo' ? 'Clientes Mayoristas' : `clientes ${EXCLUSIVAS[o.nivel_minimo]?.rotulo ?? ''}`}
                </Text>
                <Text style={{ fontSize: 15, lineHeight: 21, color: colorSistema.texto2 }}>
                  {comoLlegar(o.nivel_minimo, miNivel.nivel)}
                </Text>
              </View>
            </Entrada>
          ) : null}

          {o.disponible && o.productos?.length ? (
            <Entrada indice={2} estilo={{ gap: 8 }}>
              <Seccion n={o.productos.length}>Productos</Seccion>
              <View style={{ backgroundColor: superficie, borderRadius: RADIO.medio, overflow: 'hidden' }}>
                {o.productos.map((p, i) => (
                  <View key={p.id}>
                    {i > 0 ? <View style={{ height: 0.5, backgroundColor: colorSistema.separador, marginLeft: 16 }} /> : null}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={{ fontSize: 16, fontWeight: '600', color: colorSistema.texto }}>{p.nombre}</Text>
                        {p.precio != null && p.precio_descuento != null && p.precio > p.precio_descuento ? (
                          <Text style={{ fontSize: 13, fontWeight: '700', color: a.texto }}>
                            Ahorras {dolares(p.precio - p.precio_descuento)}
                          </Text>
                        ) : null}
                      </View>
                      {puedeReservar ? (
                        <Presionable onPress={() => abrirReserva(p)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Reservar ${p.nombre}`}
                          style={({ pressed }) => ({ backgroundColor: a.fuerte, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, transform: [{ scale: pressed ? 0.95 : 1 }] })}>
                          <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Reservar</Text>
                        </Presionable>
                      ) : faltaNivel && !o.pronto ? (
                        // Apagado: dice desde qué nivel se puede (2026-10-14).
                        <View accessible accessibilityRole="button" accessibilityState={{ disabled: true }}
                          accessibilityLabel={EXCLUSIVAS[o.nivel_minimo]?.boton ?? 'No disponible'}
                          style={{ backgroundColor: colorSistema.separador, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, maxWidth: 130 }}>
                          <Text style={{ color: colorSistema.texto2, fontSize: 12, fontWeight: '800', textAlign: 'center' }}>
                            {EXCLUSIVAS[o.nivel_minimo]?.boton ?? 'No disponible'}
                          </Text>
                        </View>
                      ) : null}
                      {p.precio != null ? (
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={{ fontSize: 13, color: colorSistema.texto3, textDecorationLine: 'line-through', fontVariant: ['tabular-nums'] }}>{dolares(p.precio)}</Text>
                          <Text style={{ fontSize: 20, fontWeight: '800', color: colorSistema.texto, fontVariant: ['tabular-nums'] }}>{dolares(p.precio_descuento)}</Text>
                        </View>
                      ) : null}
                    </View>
                  </View>
                ))}
              </View>
              <Text style={{ fontSize: 13, color: colorSistema.texto3, marginLeft: 4 }}>Precio por unidad, desde. Puede variar por presentación.</Text>
            </Entrada>
          ) : null}

          <Entrada indice={3}>
            <View style={{ backgroundColor: superficie, borderRadius: RADIO.medio, padding: 16, gap: 10 }}>
              <Paso numero="1" texto="Ve a la sucursal y elige tus productos." color={a.fuerte} />
              <Paso numero="2" texto="Al pagar, el descuento se aplica en caja." color={a.fuerte} />
              <Paso numero="3" texto="¿Prefieres apartarlo? Toca «Reservar» en el producto y pásalo a retirar." color={a.fuerte} />
              {o.condiciones ? (
                <>
                  <View style={{ height: 0.5, backgroundColor: colorSistema.separador }} />
                  <Text style={{ fontSize: 14, lineHeight: 20, color: colorSistema.texto2 }}>{o.condiciones}</Text>
                </>
              ) : null}
              <Text style={{ fontSize: 13, color: colorSistema.texto3 }}>Válida del {fecha(o.inicio)} al {fecha(o.fin)}.</Text>
            </View>
          </Entrada>
        </View>
      </ScrollView>

      {reservando ? <ReservarHoja oferta={o} producto={reservando} alCerrar={() => setReservando(null)} /> : null}

      {/* Cerrar: además del gesto de deslizar la hoja. */}
      {/* Compartir: junto a cerrar, sin tapar la etiqueta del descuento. */}
      <Presionable onPress={() => compartirOferta(o)} accessibilityRole="button" accessibilityLabel="Compartir oferta" hitSlop={10}
        style={({ pressed }) => ({
          position: 'absolute', top: 14 + arriba, right: 58, width: 34, height: 34, borderRadius: 17,
          backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.92 : 1 }],
        })}>
        <Icono sf="square.and.arrow.up" respaldo="↗" tam={14} color="#FFFFFF" />
      </Presionable>
      <Presionable onPress={cerrar} accessibilityRole="button" accessibilityLabel="Cerrar" hitSlop={10}
        style={({ pressed }) => ({
          position: 'absolute', top: 14 + arriba, right: 14, width: 34, height: 34, borderRadius: 17,
          backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center',
          transform: [{ scale: pressed ? 0.92 : 1 }],
        })}>
        <Icono sf="xmark" respaldo="✕" tam={15} color="#FFFFFF" />
      </Presionable>
    </View>
  );
}

function Dato({ titulo, texto, children }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', gap: 4, paddingHorizontal: 6 }}>
      <Text style={{ fontSize: 12, fontWeight: '700', letterSpacing: 0.3, textTransform: 'uppercase', color: colorSistema.texto3 }}>{titulo}</Text>
      {children ?? <Text style={{ fontSize: 14, fontWeight: '700', color: colorSistema.texto, textAlign: 'center' }}>{texto}</Text>}
    </View>
  );
}

function Separador() {
  return <View style={{ width: 0.5, backgroundColor: colorSistema.separador, marginVertical: 2 }} />;
}

function Paso({ numero, texto, color }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 14 }}>{numero}</Text>
      </View>
      <Text style={{ flex: 1, fontSize: 15, color: colorSistema.texto }}>{texto}</Text>
    </View>
  );
}
