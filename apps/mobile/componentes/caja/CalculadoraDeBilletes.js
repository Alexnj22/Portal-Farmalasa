// La calculadora flotante del conteo de bolsas (usuario, 2026-12-12): cuántos
// billetes y monedas de cada uno van, y el total. Flota sobre la lista; se
// arrastra de la barra de arriba para ver lo que tapa.
//
// Se lee de arriba abajo: el total, qué billete se está contando y cuánto va,
// los billetes y las monedas para elegir, y el teclado. Se toca un billete y se
// escribe cuántos hay. Si aparecen más, se vuelve a tocar y lo que se escribe
// se SUMA («20 + 2 = 22»); la tecla «+» hace lo mismo sin cambiar de billete.
// Borrar va abajo a la derecha, donde lo tiene el teclado del teléfono: ahí hubo
// un «Siguiente» y la mano iba a borrar (usuario, 2026-12-12).
//
// Lleva su PROPIO teclado: con el del sistema abierto no cabían las once
// denominaciones.
//
// Sólo cuenta: en una bolsa, el total pasa al campo con «Usar», y anotar sigue
// siendo el botón de siempre. La cuenta la guarda la pantalla, así que cerrar la
// calculadora no la pierde.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, PanResponder, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  BILLETES, conBorrar, conDigito, conMas, cuantosDe, DENOMINACIONES, elegir, estaSumando, hayConteo, MONEDAS, subtotalDe, totalDeBilletes, valorDe,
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
// Alto que pide el panel completo. Con menos (un iPhone SE con
// el buscador abajo) va compacto: si no, el total quedaba debajo del encabezado.
const ALTO_COMPLETO = 612;
const TECLAS = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['+', '0', 'borrar']];
const NOMBRE_DE_TECLA = { '+': 'Sumar más', borrar: 'Borrar' };
const toque = () => { Haptics.selectionAsync().catch(() => {}); };

// Una denominación: arriba cuál es, abajo cuántos van. Sin contar se ve apagada
// y sin un «0» que leer; contada, en verde; la elegida, en azul.
function Celda({ d, cuenta, activa, compacta, onElegir }) {
  const n = cuantosDe(cuenta, d.clave);
  return (
    <Pressable onPress={() => { toque(); onElegir(d.clave); }} accessibilityRole="button" accessibilityState={{ selected: activa }}
      accessibilityLabel={`${d.nombre}: ${n}`} accessibilityHint={n ? 'Tócalo para sumar más' : undefined}
      style={({ pressed }) => ({ flex: 1, height: compacta ? 40 : 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2,
        backgroundColor: activa ? MARCA.azul : n ? `${MARCA.verde}24` : FONDO_CONTROL, opacity: pressed ? 0.6 : 1 })}>
      <Text numberOfLines={1} maxFontSizeMultiplier={1.1}
        style={{ color: activa ? '#fff' : n ? colorSistema.texto2 : colorSistema.texto, fontSize: n ? (compacta ? 11 : 12) : 17, fontWeight: n ? '600' : '700' }}>{d.rotulo}</Text>
      {n ? (
        <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1}
          style={{ color: activa ? '#fff' : colorSistema.texto, fontSize: compacta ? 16 : 18, lineHeight: compacta ? 19 : 22, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{`× ${n}`}</Text>
      ) : null}
    </Pressable>
  );
}

const Rotulo = ({ children }) => (
  <Text maxFontSizeMultiplier={1.1} style={{ color: colorSistema.texto2, fontSize: 12, fontWeight: '600', marginLeft: 4 }}>{children}</Text>
);

// Lo que se está contando, en grande: «20 + 2 = 22».
function Pantalla({ d, edicion, subtotal }) {
  const sumando = estaSumando(edicion);
  const n = valorDe(edicion);
  const cuenta = !sumando ? (edicion.digitos || '0') : edicion.digitos ? `${edicion.base} + ${edicion.digitos} = ${n}` : `${edicion.base} +`;
  const ayuda = sumando && !edicion.digitos ? 'Escribe cuántos más' : n ? formatMoney(subtotal) : 'Escribe cuántos hay';
  return (
    <View accessible accessibilityLabel={`${d.nombre}: ${n}. ${ayuda}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6, borderWidth: 1.5, borderColor: MARCA.azulClaro }}>
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.1} style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{d.nombre}</Text>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.1} style={{ color: colorSistema.texto2, fontSize: 13, fontVariant: ['tabular-nums'] }}>{ayuda}</Text>
      </View>
      <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1}
        style={{ flex: 1, textAlign: 'right', color: n || sumando ? colorSistema.texto : colorSistema.texto2, fontSize: 26, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{cuenta}</Text>
    </View>
  );
}

/**
 * @param {{ titulo: string, cuenta: Record<string, number>, onCambiar: (c: Record<string, number>) => void,
 *   onUsar?: (total: number) => void, onCerrar: () => void }} props  Sin `onUsar` es la calculadora suelta: sólo suma.
 */
export default function CalculadoraDeBilletes({ titulo, cuenta, onCambiar, onUsar, onCerrar }) {
  const [edicion, pintarEdicion] = useState(() => elegir(cuenta, DENOMINACIONES[0].clave));
  // Se lleva también en una referencia: tecleando rápido, el toque siguiente
  // llega antes de repintar y trabajaba sobre lo anterior (medido: un 4 para los
  // de $50 caía en los de $100).
  const actualEd = useRef(edicion);
  const cuentaViva = useRef(cuenta);
  const poner = (e) => { actualEd.current = e; pintarEdicion(e); };
  const margen = useSafeAreaInsets();
  const { height: H } = useWindowDimensions();
  const conBuscador = useBuscadorAbajo((s) => Object.keys(s.claves).length > 0);
  const abajo = Math.max(margen.bottom, 8) + (conBuscador ? ALTO_BUSCADOR : 0);
  const compacta = H - abajo - margen.top - 44 < ALTO_COMPLETO;
  const altoBarra = compacta ? 46 : 56;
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
    limites.current = { arriba: -Math.max(0, H - abajo - alto - margen.top - 44), abajo: Math.max(0, alto - altoBarra) };
  }, [H, abajo, alto, altoBarra, margen.top]);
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
    const e = actualEd.current;
    const nueva = t === 'borrar' ? conBorrar(e) : t === '+' ? conMas(e) : conDigito(e, t);
    poner(nueva);
    cuentaViva.current = { ...cuentaViva.current, [e.clave]: valorDe(nueva) };
    onCambiar(cuentaViva.current);
  };
  const cambiarA = (clave) => poner(elegir(cuentaViva.current, clave));
  const borrarTodo = () => Alert.alert(onUsar ? '¿Borrar todo?' : '¿Contar otra bolsa?', `Llevas ${formatMoney(total)}. Se borra todo y empiezas en $0.00.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Borrar todo', style: 'destructive', onPress: () => { cuentaViva.current = {}; onCambiar({}); cambiarA(DENOMINACIONES[0].clave); } },
  ]);

  const d = DENOMINACIONES.find((x) => x.clave === edicion.clave);
  const celda = (x) => <Celda key={x.clave} d={x} cuenta={cuenta} activa={edicion.clave === x.clave} compacta={compacta} onElegir={cambiarA} />;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 12, right: 12, bottom: abajo, zIndex: 20, alignItems: 'center' }}>
    <Animated.View onLayout={(e) => setAlto(e.nativeEvent.layout.height)}
      style={{ width: '100%', maxWidth: 460, elevation: 12, borderRadius: 24,
        backgroundColor: colorSistema.fila, borderWidth: 0.5, borderColor: colorSistema.separador,
        shadowColor: '#000', shadowOpacity: 0.28, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, transform: [{ translateY: dy }] }}>
      <View {...arrastre.panHandlers} style={{ height: altoBarra, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 6 }}>
        <View pointerEvents="none" style={{ position: 'absolute', top: 5, left: 0, right: 0, alignItems: 'center' }}>
          <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colorSistema.separador }} />
        </View>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ flex: 1, color: colorSistema.texto2, fontSize: 14, fontWeight: '600' }}>{titulo}</Text>
        <Text accessibilityLabel={`Total ${formatMoney(total)}`} maxFontSizeMultiplier={1.1}
          style={{ color: colorSistema.texto, fontSize: 26, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(total)}</Text>
        <Pressable onPress={onCerrar} accessibilityRole="button" accessibilityLabel="Cerrar la calculadora"
          style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
          <IconoFijo name={iconoDe('X')} size={17} color={colorSistema.texto2} />
        </Pressable>
      </View>
      <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 6 }}>
        <Pantalla d={d} edicion={edicion} subtotal={subtotalDe(cuenta, d)} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
          <Rotulo>Billetes</Rotulo>
          {onUsar ? (
            <Pressable disabled={!hay} onPress={borrarTodo} accessibilityRole="button" hitSlop={{ top: 12, bottom: 4, left: 16, right: 8 }}
              style={({ pressed }) => ({ paddingHorizontal: 4, opacity: !hay ? 0 : pressed ? 0.5 : 1 })}>
              <Text maxFontSizeMultiplier={1.1} style={{ color: MARCA.rojo, fontSize: 13, fontWeight: '600' }}>Borrar todo</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', gap: 6 }}>{BILLETES.slice(0, 3).map(celda)}</View>
        <View style={{ flexDirection: 'row', gap: 6 }}>{BILLETES.slice(3).map(celda)}</View>
        {compacta ? null : <Rotulo>Monedas</Rotulo>}
        <View style={{ flexDirection: 'row', gap: 6 }}>{MONEDAS.map(celda)}</View>
        <View style={{ height: 4 }} />
        {TECLAS.map((fila) => (
          <View key={fila[0]} style={{ flexDirection: 'row', gap: 6 }}>
            {fila.map((t) => (
              <Pressable key={t} hitSlop={compacta ? 3 : undefined} onPress={() => teclear(t)} accessibilityRole="button" accessibilityLabel={NOMBRE_DE_TECLA[t] ?? t}
                style={({ pressed }) => ({ flex: 1, height: compacta ? 38 : 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: NOMBRE_DE_TECLA[t] ? 'transparent' : FONDO_CONTROL, opacity: pressed ? 0.5 : 1 })}>
                {t === 'borrar' ? <IconoFijo name={iconoDe('Retroceso')} size={26} color={colorSistema.texto} /> : (
                  <Text maxFontSizeMultiplier={1.1} style={{ color: t === '+' ? MARCA.azulClaro : colorSistema.texto, fontSize: t === '+' ? 30 : 23, lineHeight: t === '+' ? 34 : 28, fontWeight: '600' }}>{t}</Text>
                )}
              </Pressable>
            ))}
          </View>
        ))}
        <View style={{ height: 2 }} />
        {onUsar ? (
          <BotonGrande texto={hay ? `Usar ${formatMoney(total)}` : 'Usar el total'} deshabilitado={!hay} onPress={() => onUsar(total)} />
        ) : (
          // Suelta se cuenta una bolsa tras otra: terminar una es vaciarla.
          <BotonGrande texto={compacta ? 'Borrar todo' : 'Borrar todo y contar otra bolsa'} color={MARCA.rojo} borde deshabilitado={!hay} onPress={borrarTodo} />
        )}
      </View>
    </Animated.View>
    </View>
  );
}
