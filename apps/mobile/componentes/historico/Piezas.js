// Las piezas que comparten los históricos de sólo consulta de la app: la
// tarjeta que se despliega, su renglón, el aviso de lectura fallida y la lista
// que se pide por páginas.
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useLectura } from '@nucleo/hooks/useLectura';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../Formulario';
import { Aviso, BotonGrande, Cargando, Vacio } from '../formulario/Piezas';
import Vidrio from '../Vidrio';

const POR_PAGINA = 30;
export const tocar = (hacer) => () => { Haptics.selectionAsync().catch(() => {}); hacer(); };

export function Tarjeta({ onPress, children }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed && onPress ? 0.98 : 1 }] })}>
      <Vidrio radio={20} interactivo={!!onPress}><View style={{ padding: 14, gap: 6 }}>{children}</View></Vidrio>
    </Pressable>
  );
}

/** `color`: el del monto (el verde es de la venta). `bajo`: qué es ese número. */
export function Renglon({ titulo, detalle, monto, bajo = null, fuerte = false, color = colorSistema.texto }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: colorSistema.texto, fontSize: fuerte ? 16 : 14, fontWeight: fuerte ? '700' : '500' }} numberOfLines={2}>{titulo}</Text>
        {detalle ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }} numberOfLines={2}>{detalle}</Text> : null}
      </View>
      {monto != null ? (
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={{ color, fontSize: fuerte ? 18 : 14, fontWeight: fuerte ? '800' : '600', fontVariant: ['tabular-nums'] }}>{monto}</Text>
          {bajo ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{bajo}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

export const Desplegado = ({ children }) => <View style={{ gap: 10, marginTop: 6, paddingTop: 10, borderTopWidth: 1, borderTopColor: colorSistema.separador }}>{children}</View>;
export const Linea = ({ children }) => <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 20 }}>{children}</Text>;
export const Fallo = ({ texto, como = 'Desliza hacia abajo' }) => <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={`${texto} ${como} para volver a intentar.`} /></View>;
export const VerMas = ({ onPress }) => <View style={{ marginHorizontal: 16 }}><BotonGrande texto="Ver más" borde onPress={onPress} /></View>;

/** Lo que se lee al abrir una tarjeta. Si falla, tocar el aviso lo vuelve a pedir. */
export function DetalleAbierto({ leer, deps, falla, children }) {
  const { data, error, cargando, reintentar } = useLectura(leer, deps);
  if (cargando) return <Cargando />;
  if (error) return <Pressable accessibilityRole="button" onPress={tocar(reintentar)}><Aviso tono="freno" texto={`${falla} Toca para volver a intentar.`} /></Pressable>;
  return <Desplegado>{children(data || [])}</Desplegado>;
}

/**
 * Una lista por páginas. Con otro filtro se monta de nuevo (la `key` de quien
 * la usa), así que aquí las páginas sólo se suman. Si falla una de más
 * adelante, lo leído se queda, el aviso sale al final y el botón repite ésa.
 */
export function ListaPorPaginas({ pedir, clave, falla, vacio, resumen, onDatos, children }) {
  const [pagina, setPagina] = useState(1);
  const [estado, setEstado] = useState({ filas: [], datos: null });
  const { data, error, cargando, reintentar } = useLectura(() => pedir(POR_PAGINA, (pagina - 1) * POR_PAGINA), [pagina]);
  useEffect(() => {
    if (!data) return;
    onDatos?.(data);
    setEstado((e) => { const ya = new Set(e.filas.map(clave)); return { datos: data, filas: [...e.filas, ...data.filas.filter((f) => !ya.has(clave(f)))] }; });   // eslint-disable-line react-hooks/set-state-in-effect -- suma la página que llegó
  }, [data]);   // eslint-disable-line react-hooks/exhaustive-deps -- sólo cuando llega una página
  const { filas, datos } = estado;
  const faltan = !cargando && (error ? filas.length > 0 : filas.length < (datos?.cuantas || 0));
  return (
    <>
      {datos && resumen ? <Linea>{resumen(datos)}</Linea> : null}
      {filas.map(children)}
      {cargando ? <Cargando /> : null}
      {!cargando && error ? <Fallo texto={falla} como={filas.length ? 'Toca «Ver más»' : undefined} /> : null}
      {faltan ? <VerMas onPress={() => (error ? reintentar() : setPagina((p) => p + 1))} /> : null}
      {!cargando && !error && datos && !datos.cuantas ? <Vacio>{vacio}</Vacio> : null}
    </>
  );
}
