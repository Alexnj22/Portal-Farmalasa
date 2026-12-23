// Nombres, apellidos, DUI y teléfono (2026-12-22): los mismos cuatro campos de
// Unirme y de Reservar sin cuenta, revisados igual. El error sale debajo de su
// campo al dejarlo, y al tocar el botón se va al primero que falta.
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import BarraTeclado from './BarraTeclado';
import Presionable from './Presionable';
import { colorSistema, FilaCampoRevisada, Grupo } from './sistema';
import { documentoEscrito, telefonoEscrito } from '../lib/formato';
import { comoSepararlo, erroresDePersona, nombreJunto, seVeMal } from '../lib/revisionDatos';
import { suave, useTema } from '../tema/tema';

const IOS = Platform.OS === 'ios';
const CAMPOS = ['nombres', 'apellidos', 'documento', 'telefono'];

/**
 * Lleva a un campo. En Android, pedir el cursor para el que ya lo tiene no hace
 * nada, y la pantalla se quedaba abajo sin mostrar lo que faltaba: se suelta y
 * se vuelve a tomar.
 */
export function irACampo(ref) {
  const campo = ref.current;
  if (!campo) return;
  if (Platform.OS === 'android' && campo.isFocused?.()) { campo.blur(); setTimeout(() => campo.focus(), 60); } else campo.focus();
}

/** Qué campos ya se dejaron, y por eso se dice su error. */
export function useVistos() {
  const [vistos, setVistos] = useState({});
  const relojes = useRef(new Set());
  useEffect(() => () => relojes.current.forEach(clearTimeout), []);
  return {
    vistos,
    // Con un respiro: en la web, el error que aparece al soltar el campo movía
    // el botón justo mientras se le daba clic, y el clic se perdía.
    alSalir: (campo) => () => {
      const reloj = setTimeout(() => { relojes.current.delete(reloj); setVistos((v) => (v[campo] ? v : { ...v, [campo]: true })); }, 200);
      relojes.current.add(reloj);
    },
    ver: (campos) => setVistos((v) => ({ ...v, ...Object.fromEntries(campos.map((c) => [c, true])) })),
  };
}

/** El estado de los cuatro campos y cómo revisarlos. */
export function useDatosDePersona() {
  const [f, setF] = useState({ nombres: '', apellidos: '', documento: '', telefono: '' });
  const { vistos, alSalir, ver } = useVistos();
  const refs = { nombres: useRef(null), apellidos: useRef(null), documento: useRef(null), telefono: useRef(null) };
  const errores = erroresDePersona(f);
  return {
    f, setF, refs, vistos, alSalir,
    error: (campo) => (vistos[campo] || seVeMal(campo, f[campo]) ? errores[campo] ?? null : null),
    /** Muestra lo que falta y va al primero. Devuelve si todo está bien. */
    revisar: () => {
      ver(CAMPOS);
      const primero = CAMPOS.find((c) => errores[c]);
      if (!primero) return true;
      irACampo(refs[primero]);
      AccessibilityInfo.announceForAccessibility(errores[primero]);
      return false;
    },
  };
}

export default function DatosDePersona({ datos, titulo, pie, barra, alTerminar, teclaFinal = 'next', bajoDui = null, children }) {
  const t = useTema();
  const { f, setF, refs, vistos, alSalir, error } = datos;
  const cambiar = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const irA = (k) => () => refs[k].current?.focus();
  const formas = vistos.nombres ? comoSepararlo(f) : [];
  const junto = vistos.nombres && nombreJunto(f);
  return (
    <>
      <Grupo titulo={titulo} pie={pie}>
        <FilaCampoRevisada ref={refs.nombres} placeholder="Nombres" value={f.nombres} onChangeText={cambiar('nombres')} error={error('nombres')} onBlur={alSalir('nombres')}
          autoCapitalize="words" autoCorrect={false} textContentType="givenName" autoComplete="given-name" returnKeyType="next" blurOnSubmit={false} onSubmitEditing={irA('apellidos')} />
        <FilaCampoRevisada ref={refs.apellidos} placeholder="Apellidos" value={f.apellidos} onChangeText={cambiar('apellidos')} error={error('apellidos')}
          pista={junto ? 'Escribe aquí tus apellidos.' : null} onBlur={alSalir('apellidos')}
          autoCapitalize="words" autoCorrect={false} textContentType="familyName" autoComplete="family-name" returnKeyType="next" blurOnSubmit={false} onSubmitEditing={irA('documento')} />
        {/* Nunca se separa solo: «Ana María Paz» y «Ana Paz López» se escriben igual de largos. */}
        {formas.length ? (
          <View key="separar" style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}>
            <Text style={{ fontSize: 14, color: colorSistema.texto2 }}>{formas.length > 1 ? '¿Cuál es la correcta? Tócala.' : '¿Es así? Tócalo para separarlo.'}</Text>
            {formas.map((x) => (
              <Presionable key={x.nombres} accessibilityRole="button" accessibilityLabel={`Nombres ${x.nombres}, apellidos ${x.apellidos}`}
                onPress={() => { Haptics.selectionAsync().catch(() => {}); setF((v) => ({ ...v, ...x })); irA('documento')(); }}
                style={({ pressed }) => ({ minHeight: 56, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 8, flexDirection: 'row', gap: 12, alignItems: 'center',
                  backgroundColor: suave(t.color.magenta, t.oscuro ? 0.28 : 0.1), transform: [{ scale: pressed ? 0.98 : 1 }] })}>
                {[['Nombres', x.nombres], ['Apellidos', x.apellidos]].map(([rotulo, valor]) => (
                  <View key={rotulo} style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12, color: colorSistema.texto2 }}>{rotulo}</Text>
                    <Text style={{ fontSize: 16, fontWeight: '700', color: colorSistema.texto }}>{valor}</Text>
                  </View>
                ))}
              </Presionable>
            ))}
          </View>
        ) : null}
        {/* Nombres explícitos para el lector de pantalla (2026-11-04): ver FilaCampo. */}
        <FilaCampoRevisada ref={refs.documento} placeholder="DUI" accessibilityLabel="DUI" value={f.documento} error={error('documento')} onBlur={alSalir('documento')}
          autoCorrect={false} keyboardType="number-pad" autoComplete="off" textContentType="none" inputAccessoryViewID={IOS ? `${barra}-dui` : undefined}
          returnKeyType="next" blurOnSubmit={false} onSubmitEditing={irA('telefono')} onChangeText={(v) => cambiar('documento')(documentoEscrito(v))} />
        {bajoDui ? <View key="bajo-dui">{bajoDui}</View> : null}
        <FilaCampoRevisada ref={refs.telefono} placeholder="Teléfono" accessibilityLabel="Teléfono" value={f.telefono} error={error('telefono')} onBlur={alSalir('telefono')}
          keyboardType="phone-pad" textContentType="telephoneNumber" autoComplete="tel" inputAccessoryViewID={IOS ? `${barra}-tel` : undefined}
          returnKeyType={teclaFinal} blurOnSubmit={false} onSubmitEditing={alTerminar} onChangeText={(v) => cambiar('telefono')(telefonoEscrito(v))} />
        {children}
      </Grupo>
      {/* El teclado numérico de iOS no tiene tecla de «siguiente» (2026-10-15). */}
      {IOS ? (
        <>
          <BarraTeclado id={`${barra}-dui`} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={irA('telefono')} />
          <BarraTeclado id={`${barra}-tel`} etiqueta={teclaFinal === 'next' ? 'Siguiente' : 'Listo'} color={t.color.magentaTexto}
            alTocar={() => { if (teclaFinal === 'next') alTerminar?.(); else refs.telefono.current?.blur(); }} />
        </>
      ) : null}
    </>
  );
}
