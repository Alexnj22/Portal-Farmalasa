// Una fila horizontal de productos para la Tienda (2026-10-07): «Mayor ahorro
// con tu tarjeta», «Vistos recientemente». Tarjetas más grandes que las de la
// cuadrícula, con el porcentaje de ahorro bien visible.
import { FlatList, Text, View } from 'react-native';
import Presionable from './Presionable';
import * as Haptics from 'expo-haptics';
import FotoProducto from './FotoProducto';
import BotonAgregar from './BotonAgregar';
import Icono from './Icono';
import { colorSistema } from './sistema';
import { navegar } from '../lib/navegar';
import { dolares } from '../lib/formato';
import { nombreProducto } from '../lib/catalogo';
import { useTema } from '../tema/tema';
import { precioAlRegistrarse, precioFinal, precioNormal, textoPromocion, textoSinPrecio } from '../lib/precioTuyo';

export default function FilaProductos({ titulo, sf, productos, accion, sinAgregar = false }) {
  const t = useTema();
  if (!productos?.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 4 }}>
        <Icono sf={sf} respaldo="" tam={14} color={t.color.magentaTexto} />
        <Text style={{ flex: 1, fontSize: 17, fontWeight: '800', color: colorSistema.texto }}>{titulo}</Text>
        {accion ? (
          <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); accion.alTocar(); }} hitSlop={10} accessibilityRole="button"
            style={{ minHeight: 32, justifyContent: 'center', paddingHorizontal: 6 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colorSistema.texto2 }}>{accion.texto}</Text>
          </Presionable>
        ) : null}
      </View>
      <FlatList horizontal data={productos} keyExtractor={(p) => String(p.id)} showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 10, paddingHorizontal: 2 }}
        renderItem={({ item: p }) => {
          // Con precio de mayoreo (2026-10-12), el suyo; si no, el Preferente.
          const final = precioFinal(p);
          const normal = precioNormal(p);
          const promocion = textoPromocion(p);
          const sinPrecio = textoSinPrecio(p);
          const ahorro = normal && final < normal ? Math.round(((normal - final) / normal) * 100) : 0;
          return (
            <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); navegar(`/producto/${p.id}`); }}
              // Con el precio y el descuento que se ven (2026-11-04): antes sólo el nombre.
              accessibilityRole="button" accessibilityLabel={[
                nombreProducto(p.nombre),
                p.precio != null ? sinPrecio ?? promocion ?? `${dolares(final)}${final < normal ? `, antes ${dolares(normal)}` : ''}` : null,
                ahorro >= 1 ? `${ahorro}% de descuento` : null,
                precioAlRegistrarse(p) != null ? `${dolares(precioAlRegistrarse(p))} si te registras como cliente` : null,
              ].filter(Boolean).join('. ')}
              style={({ pressed }) => ({ width: 150, borderRadius: 20, padding: 8, gap: 6,
                backgroundColor: t.oscuro ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.85)', transform: [{ scale: pressed ? 0.96 : 1 }] })}>
              <View>
                <FotoProducto id={p.id} nombre={p.nombre} foto={p.foto} alto={110} radio={14} />
                {ahorro >= 1 ? (
                  <View style={{ position: 'absolute', top: 6, right: 6, backgroundColor: t.color.verde, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                    <Text style={{ color: '#1A2600', fontSize: 12, fontWeight: '900' }}>−{ahorro}%</Text>
                  </View>
                ) : null}
                {sinAgregar ? null : <BotonAgregar p={p} />}
              </View>
              <Text style={{ fontSize: 13, fontWeight: '700', lineHeight: 17, color: colorSistema.texto, minHeight: 34 }}>{nombreProducto(p.nombre)}</Text>
              {sinPrecio ? <Text style={{ fontSize: 13, fontWeight: '700', color: colorSistema.texto2 }}>{sinPrecio}</Text> : p.precio != null ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 5 }}>
                  <Text style={{ fontSize: 16, fontWeight: '900', color: colorSistema.texto }}>{dolares(final)}</Text>
                  {final < normal ? <Text style={{ fontSize: 11, color: colorSistema.texto3, textDecorationLine: 'line-through' }}>{dolares(normal)}</Text> : null}
                </View>
              ) : null}
              {promocion ? <Text style={{ fontSize: 11, fontWeight: '700', color: t.color.verdeTexto, fontVariant: ['tabular-nums'] }}>{promocion}</Text> : null}
              {precioAlRegistrarse(p) != null ? (
                <Text style={{ fontSize: 11, fontWeight: '700', color: t.color.magentaTexto, fontVariant: ['tabular-nums'] }}>{dolares(precioAlRegistrarse(p))} si te registras</Text>
              ) : null}
            </Presionable>
          );
        }} />
    </View>
  );
}
