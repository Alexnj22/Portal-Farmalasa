// La calculadora flotante del conteo de bolsas (usuario, 2026-12-12): cuántos
// billetes y monedas de cada uno van, y el total. Flota sobre la lista; se
// arrastra de la barra de arriba para ver lo que tapa.
//
// Lleva su PROPIO teclado: con el del sistema abierto no cabían las once
// denominaciones, y contando se escribe «cantidad, Siguiente» once veces.
//
// Sólo cuenta: el total pasa al campo de la bolsa con «Usar», y anotar sigue
// siendo el botón de siempre. La cuenta la guarda la pantalla, por bolsa, así
// que cerrar la calculadora no la pierde.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, PanResponder, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  conDigito, cuantosDe, DENOMINACIONES, hayConteo, siguienteDenominacion, sinDigito, subtotalDe, totalDeBilletes,
} from '@nucleo/utils/conteoDeBilletes';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../Formulario';
import { BotonGrande } from '../formulario/Piezas';
import { FONDO_CONTROL, MARCA } from '../inicio/marca';
import IconoFijo from '../IconoFijo';
import { iconoDe } from '../../tema/iconos';
import { useBuscadorAbajo } from '../../tema/material';
import { useOcultarBurbuja } from '../chat/acompanante';

const ALTO_BUSCADOR = 62; // el buscador de abajo de iOS 26, como en BurbujaFlotante
const ALTO_BARRA = 56;
const TECLAS = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['borrar', '0', 'siguiente']];
const toque = () => { Haptics.selectionAsync().catch(() => {}); };

function Celda({ d, cuenta, activa, onElegir }) {
  const n = cuantosDe(cuenta, d.clave);
  return (
    <Pressable onPress={() => { toque(); onElegir(d.clave); }} accessibilityRole="button" accessibilityState={{ selected: activa }}
      accessibilityLabel={`${d.nombre}: ${n}, ${formatMoney(subtotalDe(cuenta, d))}`}
      style={({ pressed }) => ({ flex: 1, minHeight: 46, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 4, flexDirection: 'row', alignItems: 'center',
        backgroundColor: activa ? `${MARCA.azul}2E` : FONDO_CONTROL, borderWidth: 1.5, borderColor: activa ? MARCA.azulClaro : 'transparent', opacity: pressed ? 0.6 : 1 })}>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1} style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '700' }}>{d.rotulo}</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1} style={{ color: colorSistema.texto2, fontSize: 11, fontVariant: ['tabular-nums'] }}>
          {n ? formatMoney(subtotalDe(cuenta, d)) : ' '}
        </Text>
      </View>
      <Text maxFontSizeMultiplier={1.1} style={{ color: n ? colorSistema.texto : colorSistema.texto2, fontSize: 19, fontWeight: '800', fontVariant: ['tabular-nums'], marginLeft: 4 }}>{n}</Text>
    </Pressable>
  );
}

/**
 * @param {{ titulo: string, cuenta: Record<string, number>, onCambiar: (f: (c: Record<string, number>) => Record<string, number>) => void,
 *   onUsar?: (total: number) => void, onCerrar: () => void }} props  Sin `onUsar` es la calculadora suelta: sólo suma.
 */
export default function CalculadoraDeBilletes({ titulo, cuenta, onCambiar, onUsar, onCerrar }) {
  const [activa, pintarActiva] = useState(DENOMINACIONES[0].clave);
  // La elegida se lleva también en una referencia: tecleando rápido, el dígito
  // que sigue a «Siguiente» llega antes de repintar y caía en la denominación
  // anterior (medido: 12 de $100, Siguiente, 4 → 124 de $100).
  const elegida = useRef(activa);
  const setActiva = (clave) => { elegida.current = clave; pintarActiva(clave); };
  const margen = useSafeAreaInsets();
  const { height: H } = useWindowDimensions();
  const conBuscador = useBuscadorAbajo((s) => Object.keys(s.claves).length > 0);
  const abajo = Math.max(margen.bottom, 8) + (conBuscador ? ALTO_BUSCADOR : 0);
  const [alto, setAlto] = useState(0);
  const total = totalDeBilletes(cuenta);
  const hay = hayConteo(cuenta);
  useOcultarBurbuja();

  // El arrastre, en vertical: hacia abajo hasta dejar sólo la barra a la vista,
  // hacia arriba hasta debajo del encabezado.
  const dy = useRef(new Animated.Value(0)).current;
  const actual = useRef(0);
  const base = useRef(0);
  const limites = useRef({ arriba: 0, abajo: 0 });
  useEffect(() => {
    limites.current = { arriba: -Math.max(0, H - abajo - alto - margen.top - 44), abajo: Math.max(0, alto - ALTO_BARRA) };
  }, [H, abajo, alto, margen.top]);
  const arrastre = useMemo(() => {
    const quiere = (_, g) => Math.abs(g.dy) > 3;
    const acotar = (v) => Math.max(limites.current.arriba, Math.min(limites.current.abajo, v));
    const soltar = (_, g) => {
      const destino = acotar(base.current + g.dy + g.vy * 140);
      actual.current = destino;
      Animated.spring(dy, { toValue: destino, velocity: g.vy, useNativeDriver: true, stiffness: 240, damping: 26, mass: 0.9 }).start();
    };
    return PanResponder.create({
      onMoveShouldSetPanResponder: quiere,
      onMoveShouldSetPanResponderCapture: quiere,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => { dy.stopAnimation(); base.current = actual.current; },
      onPanResponderMove: (_, g) => { const v = acotar(base.current + g.dy); actual.current = v; dy.setValue(v); },
      onPanResponderRelease: soltar,
      onPanResponderTerminate: soltar,
    });
  }, [dy]);

  const teclear = (t) => {
    toque();
    const clave = elegida.current;
    if (t === 'siguiente') setActiva(siguienteDenominacion(clave));
    else onCambiar((c) => (t === 'borrar' ? sinDigito(c, clave) : conDigito(c, clave, t)));
  };

  // Pregunta: queda cerca de «Borrar» y se lleva la cuenta entera.
  const borrarTodo = () => Alert.alert('¿Borrar todo lo contado?', `Llevas ${formatMoney(total)}. Se empieza de cero.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Borrar todo', style: 'destructive', onPress: () => { onCambiar(() => ({})); setActiva(DENOMINACIONES[0].clave); } },
  ]);

  const filas = [0, 3, 6, 9].map((i) => DENOMINACIONES.slice(i, i + 3));
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 12, right: 12, bottom: abajo, zIndex: 20, alignItems: 'center' }}>
    <Animated.View onLayout={(e) => setAlto(e.nativeEvent.layout.height)}
      style={{ width: '100%', maxWidth: 460, elevation: 12, borderRadius: 24,
        backgroundColor: colorSistema.fila, borderWidth: 0.5, borderColor: colorSistema.separador,
        shadowColor: '#000', shadowOpacity: 0.28, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, transform: [{ translateY: dy }] }}>
      <View {...arrastre.panHandlers} style={{ height: ALTO_BARRA, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 6 }}>
        <View pointerEvents="none" style={{ position: 'absolute', top: 5, left: 0, right: 0, alignItems: 'center' }}>
          <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colorSistema.separador }} />
        </View>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ flex: 1, color: colorSistema.texto2, fontSize: 14, fontWeight: '600' }}>{titulo}</Text>
        <Text accessibilityLabel={`Total ${formatMoney(total)}`} maxFontSizeMultiplier={1.1}
          style={{ color: colorSistema.texto, fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(total)}</Text>
        <Pressable onPress={onCerrar} accessibilityRole="button" accessibilityLabel="Cerrar la calculadora"
          style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
          <IconoFijo name={iconoDe('X')} size={17} color={colorSistema.texto2} />
        </Pressable>
      </View>
      <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 6 }}>
        {filas.map((fila) => (
          <View key={fila[0].clave} style={{ flexDirection: 'row', gap: 6 }}>
            {fila.map((d) => <Celda key={d.clave} d={d} cuenta={cuenta} activa={activa === d.clave} onElegir={setActiva} />)}
            {fila.length < 3 ? (
              <Pressable disabled={!hay} onPress={borrarTodo} accessibilityRole="button"
                style={({ pressed }) => ({ flex: 1, minHeight: 46, borderRadius: 12, paddingHorizontal: 8, borderWidth: 1.5, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center', opacity: !hay ? 0.35 : pressed ? 0.5 : 1 })}>
                <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1} style={{ color: MARCA.rojo, fontSize: 14, fontWeight: '600' }}>Borrar todo</Text>
              </Pressable>
            ) : null}
          </View>
        ))}
        <View style={{ height: 4 }} />
        {TECLAS.map((fila) => (
          <View key={fila[0]} style={{ flexDirection: 'row', gap: 6 }}>
            {fila.map((t) => {
              const letra = t === 'borrar' || t === 'siguiente';
              return (
                <Pressable key={t} onPress={() => teclear(t)} accessibilityRole="button"
                  style={({ pressed }) => ({ flex: 1, minHeight: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: t === 'siguiente' ? `${MARCA.azul}2E` : FONDO_CONTROL, opacity: pressed ? 0.5 : 1 })}>
                  <Text maxFontSizeMultiplier={1.1} style={{ color: t === 'siguiente' ? MARCA.azulClaro : colorSistema.texto, fontSize: letra ? 15 : 22, fontWeight: '600' }}>
                    {t === 'borrar' ? 'Borrar' : t === 'siguiente' ? 'Siguiente' : t}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
        {onUsar ? (
          <>
            <View style={{ height: 2 }} />
            <BotonGrande texto={hay ? `Usar ${formatMoney(total)}` : 'Usar el total'} deshabilitado={!hay} onPress={() => onUsar(total)} />
          </>
        ) : null}
      </View>
    </Animated.View>
    </View>
  );
}
