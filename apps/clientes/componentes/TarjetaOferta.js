// Una oferta como pieza de vitrina. La foto ocupa la tarjeta entera, un velo
// del color de ACENTO de la oferta (`ofertas_clientes.acento`) sostiene el
// título en blanco, y la etiqueta («−20%», «2×1») va grande, en su color, como
// en un afiche. Sin foto, el fondo es un degradado del mismo acento.
//
// Movimiento, todo en el hilo de la interfaz (Reanimated):
//   · la foto entra con un zoom lento (de 1.12 a 1, «Ken Burns»);
//   · la etiqueta aparece con un rebote, un poco después;
//   · si quedan 3 días o menos, el aviso de «quedan N días» late.
import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import Presionable from './Presionable';
import { LinearGradient } from 'expo-linear-gradient';
import { Image as ImagenCache } from 'expo-image';
import Animated, {
  Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming,
} from 'react-native-reanimated';
import Vidrio from './Vidrio';
import { Texto, Titulo } from './ui';
import { colorSistema } from './sistema';
import { dolares, diasHasta, fecha } from '../lib/formato';
import { acentoDe, suave, useTema } from '../tema/tema';
import Icono from './Icono';
import { useSinMovimiento } from './animacion';
import { compartirOferta } from '../lib/compartir';
import { COLORES_NIVEL } from './TarjetaSocio';
import { EXCLUSIVAS } from '../lib/exclusiva';

/**
 * Ofertas exclusivas por nivel (2026-10-14): «Solo Platino», «Oro o más»,
 * «Plata o más», «Clientes Mayoristas», con el color de la tarjeta de ese
 * nivel. Todos la ven; reservarla, sólo quien llega.
 */
export function BadgeNivel({ nivel, tam = 12 }) {
  const ex = EXCLUSIVAS[nivel];
  if (!ex) return null;
  const paleta = COLORES_NIVEL[ex.paleta] ?? COLORES_NIVEL.platino;
  return (
    <LinearGradient colors={paleta.frente} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
      accessible accessibilityLabel={`Exclusiva: ${ex.rotulo}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6,
        borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' }}>
      <Icono sf="crown.fill" respaldo="👑" tam={tam - 1} color={paleta.acento} />
      <Text style={{ flexShrink: 1, fontSize: tam, fontWeight: '800', color: '#FFFFFF' }}>{ex.rotulo}</Text>
    </LinearGradient>
  );
}

/**
 * «Acceso anticipado»: la oferta todavía no empieza y el nivel de quien la mira
 * ya la ve. Sin nombrar el nivel desde el 2026-10-19: los días de anticipo se
 * configuran por nivel en el portal y ya no son sólo de Platino.
 */
export function BadgeAnticipado({ tam = 12 }) {
  return (
    <View accessible accessibilityLabel="Acceso anticipado"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(8,9,12,0.85)', borderRadius: 999, borderWidth: 1,
        borderColor: 'rgba(233,237,245,0.45)', paddingHorizontal: 11, paddingVertical: 6 }}>
      <Icono sf="crown.fill" respaldo="👑" tam={tam - 1} color="#E9EDF5" />
      <Text style={{ flexShrink: 1, fontSize: tam, fontWeight: '800', color: '#E9EDF5' }}>Acceso anticipado</Text>
    </View>
  );
}

export function Pildora({ color, texto, solida = false }) {
  const t = useTema();
  if (solida) {
    return (
      <View style={{ backgroundColor: color, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
        <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>{texto}</Text>
      </View>
    );
  }
  return (
    <View style={{ backgroundColor: suave(color, t.oscuro ? 0.3 : 0.16), borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
      <Text style={{ fontSize: 13, fontWeight: '700', color: color === t.color.verde ? t.color.verdeTexto : t.color.magentaTexto }}>{texto}</Text>
    </View>
  );
}

/** «Quedan 3 días» / «Último día». Late cuando el plazo es corto. */
export function Plazo({ fin, color }) {
  const t = useTema();
  const d = diasHasta(fin);
  const pulso = useSharedValue(1);
  const corto = d != null && d <= 3;
  useEffect(() => {
    if (!corto) return;
    pulso.value = withRepeat(withSequence(withTiming(1.06, { duration: 600 }), withTiming(1, { duration: 600 })), 3);
  }, [corto, pulso]);
  const estilo = useAnimatedStyle(() => ({ transform: [{ scale: pulso.value }] }));
  const texto = d == null ? '' : d <= 0 ? 'Último día' : d === 1 ? 'Queda 1 día' : d <= 14 ? `Quedan ${d} días` : `Hasta el ${fecha(fin)}`;
  return (
    <Animated.View style={[{ flexDirection: 'row', alignItems: 'center', gap: 6 }, estilo]}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: corto ? t.color.aviso : color }} />
      <Text style={{ fontSize: 13, fontWeight: '600', color: colorSistema.texto2 }}>{texto}</Text>
    </Animated.View>
  );
}

// El arte de una oferta se hace a 1200×675 (ver la memoria del arte de promociones).
const PROPORCION_DEL_ARTE = 1200 / 675;

/** La foto (o el degradado del acento) con la etiqueta y el título encima. */
export function PortadaOferta({ oferta: o, alto = 230, conTitulo = true, compartible = true }) {
  const t = useTema();
  const a = acentoDe(t, o.acento);
  // Con «Reducir movimiento» o en un teléfono liviano, quietas desde el inicio
  // (2026-10-14): una lista de ofertas eran N zooms de 1.4 s a la vez al abrir.
  const quieta = useSinMovimiento();
  const zoom = useSharedValue(quieta ? 1 : 1.12);
  const etiqueta = useSharedValue(quieta ? 1 : 0);
  useEffect(() => {
    if (quieta) return;
    zoom.value = withTiming(1, { duration: 1400, easing: Easing.out(Easing.cubic) });
    etiqueta.value = withDelay(200, withSpring(1, { damping: 20, stiffness: 200 }));
  }, [zoom, etiqueta, quieta]);
  const estiloFoto = useAnimatedStyle(() => ({ transform: [{ scale: zoom.value }] }));
  const estiloEtiqueta = useAnimatedStyle(() => ({ transform: [{ scale: 0.85 + etiqueta.value * 0.15 }] }));

  return (
    // Con arte, la portada toma la forma del arte (1200×675, 16:9) y no un alto
    // fijo (2026-12-19, usuario: «el arte de la rinokem… se ve como con zoom»).
    // La destacada medía 300 de alto: en un teléfono de ~370 de ancho el
    // `cover` recortaba un tercio del arte. Sin arte, el alto de siempre.
    <View style={[{ overflow: 'hidden', backgroundColor: a.fuerte }, o.imagen ? { width: '100%', aspectRatio: PROPORCION_DEL_ARTE } : { height: alto }]}>
      {o.imagen ? (
        <Animated.View style={[StyleSheet.absoluteFill, estiloFoto]}>
          {/* expo-image con clave estable: la URL firmada cambia, la foto no se vuelve a bajar. */}
          <ImagenCache source={{ uri: o.imagen, cacheKey: o.imagen_clave ?? undefined }} cachePolicy="memory-disk" contentFit="cover" transition={200}
            style={[StyleSheet.absoluteFill, { opacity: o.disponible ? 1 : 0.5 }]} />
        </Animated.View>
      ) : (
        <LinearGradient colors={[a.fuerte, suave(a.fuerte, 0.55)]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill}>
          {/* Sin foto, la etiqueta enorme y tenue hace de ilustración. */}
          <Text style={{ position: 'absolute', right: -10, bottom: -30, fontSize: 150, fontWeight: '900', color: 'rgba(255,255,255,0.14)' }}>
            {o.etiqueta || '%'}
          </Text>
        </LinearGradient>
      )}
      {/* El velo: del acento a transparente, para que el título se lea siempre. */}
      <LinearGradient
        colors={['transparent', suave(a.fuerte, 0.35), suave('#000000', 0.72)]}
        locations={[0.25, 0.6, 1]}
        style={StyleSheet.absoluteFill}
      />
      <View style={{ position: 'absolute', top: 14, left: 14, right: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        {o.etiqueta ? (
          <Animated.View style={[{
            backgroundColor: a.fuerte, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8,
            shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
          }, estiloEtiqueta]}>
            <Text style={{ fontSize: 24, fontWeight: '900', color: '#FFFFFF', letterSpacing: -0.5 }}>{o.etiqueta}</Text>
          </Animated.View>
        ) : <View />}
        <View style={{ flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
        {o.pronto ? <BadgeAnticipado /> : null}
        {o.nivel_minimo ? <BadgeNivel nivel={o.nivel_minimo} /> : null}
        {o.exclusiva ? (
          // Fondo propio y no vidrio: sobre una foto clara el vidrio desaparece
          // y quedaba texto blanco suelto encima de la imagen.
          <View style={{ backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 999, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 6 }}>
              <Icono sf="star.fill" respaldo="★" tam={11} color="#FFD60A" />
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>Exclusiva socios</Text>
            </View>
          </View>
        ) : null}
        {/* Compartir sin abrir la oferta (2026-10-07). En el detalle va arriba, junto a cerrar. */}
        {compartible ? (
          <Presionable onPress={() => compartirOferta(o)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Compartir ${o.titulo}`}
            style={({ pressed }) => ({ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center',
              backgroundColor: 'rgba(0,0,0,0.45)', transform: [{ scale: pressed ? 0.9 : 1 }] })}>
            <Icono sf="square.and.arrow.up" respaldo="↗" tam={14} color="#FFFFFF" />
          </Presionable>
        ) : null}
        </View>
      </View>
      {conTitulo ? (
        <View style={{ position: 'absolute', left: 18, right: 18, bottom: 16, gap: 4 }}>
          <Text style={{ fontSize: 24, fontWeight: '800', color: '#FFFFFF', letterSpacing: -0.4, textShadowColor: 'rgba(0,0,0,0.35)', textShadowRadius: 8 }} numberOfLines={2}>
            {o.titulo}
          </Text>
          {o.disponible && o.descripcion ? (
            <Text style={{ fontSize: 15, color: 'rgba(255,255,255,0.88)' }} numberOfLines={2}>{o.descripcion}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** El cuerpo del detalle: texto completo, productos con precio y condiciones. */
export function CuerpoOferta({ oferta: o, completa = false }) {
  const t = useTema();
  const a = acentoDe(t, o.acento);
  return (
    <View style={{ padding: 18, gap: 10 }}>
      {completa ? <Titulo estilo={{ fontSize: 26, fontWeight: '800', letterSpacing: -0.4 }}>{o.titulo}</Titulo> : null}
      {o.disponible ? (
        <>
          {completa && o.descripcion ? <Texto>{o.descripcion}</Texto> : null}
          {o.productos?.length ? <Productos productos={o.productos} todos={completa} color={a.texto} /> : null}
          {completa && o.condiciones ? <Texto nivel={2} estilo={{ fontSize: 14 }}>{o.condiciones}</Texto> : null}
        </>
      ) : (
        <Texto nivel={2}>Únete al programa de puntos para ver y usar esta oferta.</Texto>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <Plazo fin={o.fin} color={a.fuerte} />
        <Text style={{ flexShrink: 1, fontSize: 13, color: colorSistema.texto3 }}>
          {o.salas ? `Sólo en ${o.salas.join(', ')}` : 'En todas las sucursales'}
        </Text>
      </View>
    </View>
  );
}

// Los productos de un descuento: el precio normal tachado y el que se paga.
function Productos({ productos, todos, color }) {
  const [abiertos, setAbiertos] = useState(todos);
  const visibles = abiertos ? productos : productos.slice(0, 3);
  return (
    <View style={{ gap: 8 }}>
      {visibles.map((p) => (
        <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Text style={{ flex: 1, fontSize: 15, color: colorSistema.texto2 }}>{p.nombre}</Text>
          {p.precio != null ? (
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ fontSize: 12, color: colorSistema.texto3, textDecorationLine: 'line-through', fontVariant: ['tabular-nums'] }}>{dolares(p.precio)}</Text>
              <Text style={{ fontSize: 17, fontWeight: '800', color, fontVariant: ['tabular-nums'] }}>{dolares(p.precio_descuento)}</Text>
            </View>
          ) : null}
        </View>
      ))}
      {!abiertos && productos.length > 3 ? (
        // Un botón de verdad (2026-11-04): con `<Text onPress>` el toque no
        // acusaba recibo y no se anunciaba qué hacía.
        <Presionable onPress={() => setAbiertos(true)} accessibilityRole="button" accessibilityLabel={`Ver ${productos.length - 3} productos más`}
          style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', opacity: pressed ? 0.6 : 1 })}>
          <Text style={{ color, fontWeight: '600', paddingVertical: 12 }}>Y {productos.length - 3} más</Text>
        </Presionable>
      ) : null}
      {todos ? <Texto nivel={3} estilo={{ fontSize: 12 }}>Precio desde, por unidad. El descuento se aplica en caja.</Texto> : null}
    </View>
  );
}

/** La tarjeta de la lista: portada a todo lo ancho + pie de vidrio. `destacada` = la primera, más alta. */
export default function TarjetaOferta({ oferta, destacada = false }) {
  const t = useTema();
  const a = acentoDe(t, oferta.acento);
  // El pie lleva un tinte del acento: el vidrio solo, sobre la aurora clara,
  // desaparecía y el pie parecía flotar fuera de la tarjeta (revisado en modo
  // claro el 2026-10-05).
  return (
    <View style={{ borderRadius: 28, overflow: 'hidden', borderWidth: 0.5, borderColor: suave(a.fuerte, 0.35) }}>
      <PortadaOferta oferta={oferta} alto={destacada ? 300 : 220} />
      <Vidrio radio={0} tinte={suave(a.fuerte, t.oscuro ? 0.25 : 0.12)}>
        <View style={{ backgroundColor: t.oscuro ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.55)' }}>
          <CuerpoOferta oferta={oferta} />
        </View>
      </Vidrio>
    </View>
  );
}
