// Los datos del crédito fiscal (2026-12-22): el mismo formulario en el carrito y
// en «Mis datos». La actividad económica se ELIGE de la lista de Hacienda: a
// mano quedaban giros que después rechazan la factura.
import { useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import BarraTeclado from './BarraTeclado';
import HojaBuscar, { bajarTeclado } from './HojaBuscar';
import Icono from './Icono';
import Presionable from './Presionable';
import { colorSistema } from './sistema';
import { nitEscrito, nrcEscrito } from '../lib/fiscal';
import { useSesion } from '../lib/sesion';
import { useTema } from '../tema/tema';

const IOS = Platform.OS === 'ios';
const BARRA_NIT = 'fiscal-nit';
const BARRA_NRC = 'fiscal-nrc';

const fondo = (t) => (t.oscuro ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)');

export function Etiqueta({ children }) {
  return <Text style={{ fontSize: 12, fontWeight: '600', color: colorSistema.texto2 }}>{children}</Text>;
}

/** El recuadro de un campo, para lo que se elige y no se escribe. */
export const useCajaDeCampo = () => {
  const t = useTema();
  return { minHeight: 44, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: fondo(t), fontSize: 16 };
};

export function Campo({ etiqueta, valor, alCambiar, campoRef, siguiente, numerico, multilinea, barra }) {
  const t = useTema();
  return (
    <View style={{ gap: 4 }}>
      <Etiqueta>{etiqueta}</Etiqueta>
      <TextInput ref={campoRef} value={valor} onChangeText={alCambiar} accessibilityLabel={etiqueta}
        keyboardType={numerico ? 'number-pad' : 'default'} multiline={!!multilinea}
        autoCorrect={false} autoCapitalize={numerico ? 'none' : 'characters'} autoComplete="off"
        inputAccessoryViewID={IOS && barra ? barra : undefined}
        returnKeyType={multilinea ? undefined : 'next'} blurOnSubmit={multilinea ? undefined : false} onSubmitEditing={multilinea ? undefined : siguiente}
        style={{ fontSize: 16, color: colorSistema.texto, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10,
          minHeight: multilinea ? 64 : 44, backgroundColor: fondo(t) }} />
    </View>
  );
}

function Giro({ valor, alCambiar, abierto, setAbierto }) {
  const pedir = useSesion((s) => s.pedir);
  const caja = useCajaDeCampo();
  // El segundo argumento pregunta si se puede contestar sin ir al servidor.
  const buscar = (texto, sinRed) => {
    if (texto.trim().length < 2) return [];
    if (sinRed) return null;
    return pedir('giros_buscar', { texto: texto.trim() }).then((r) => (r?.ok
      ? { datos: r.giros.map((g) => ({ id: g.codigo, nombre: g.nombre })), nota: 'No encontramos esa actividad. Prueba con otra palabra.' }
      : { error: r?.mensaje ?? 'No se pudo consultar. Intenta en un rato.' }));
  };
  return (
    <View style={{ gap: 4 }}>
      <Etiqueta>Actividad económica (giro)</Etiqueta>
      <Presionable onPress={() => { bajarTeclado(); setAbierto(true); }} accessibilityRole="button"
        accessibilityLabel={valor ? `Actividad económica, ${valor}` : 'Actividad económica, elige una'}
        style={({ pressed }) => [caja, { flexDirection: 'row', alignItems: 'center', gap: 10, opacity: pressed ? 0.6 : 1 }]}>
        <Text style={{ flex: 1, fontSize: 16, color: valor ? colorSistema.texto : colorSistema.placeholder }}>{valor || 'Elige una de la lista'}</Text>
        <Icono sf="chevron.right" respaldo="›" tam={13} color={colorSistema.texto3} />
      </Presionable>
      <HojaBuscar abierto={abierto} titulo="¿A qué se dedica?" campo="Busca la actividad" buscar={buscar}
        vacio="Escribe dos letras o más. Por ejemplo: restaurante, medicamentos o transporte."
        alElegir={(x) => alCambiar(x.nombre)} alCerrar={() => setAbierto(false)} />
    </View>
  );
}

/** `f` = { nombre, nit, nrc, giro, direccion }; `alCambiar(campo, valor)`. */
export default function FormularioFiscal({ f, alCambiar }) {
  const t = useTema();
  const nit = useRef(null);
  const nrc = useRef(null);
  const direccion = useRef(null);
  const [eligiendo, setEligiendo] = useState(false);
  const alNrc = () => nrc.current?.focus();
  const alDireccion = () => direccion.current?.focus();
  // Del NRC sigue la actividad, que se elige en su hoja; elegida, la dirección.
  const alGiro = () => { if (f.giro) alDireccion(); else { bajarTeclado(); setEligiendo(true); } };
  return (
    <>
      <Campo etiqueta="Nombre o razón social" valor={f.nombre} alCambiar={(v) => alCambiar('nombre', v)} siguiente={() => nit.current?.focus()} />
      <Campo etiqueta="NIT" campoRef={nit} valor={f.nit} numerico barra={BARRA_NIT} alCambiar={(v) => alCambiar('nit', nitEscrito(v))} siguiente={alNrc} />
      <Campo etiqueta="NRC" campoRef={nrc} valor={f.nrc} numerico barra={BARRA_NRC} alCambiar={(v) => alCambiar('nrc', nrcEscrito(v))} siguiente={alGiro} />
      <Giro valor={f.giro} abierto={eligiendo} setAbierto={setEligiendo}
        alCambiar={(v) => { alCambiar('giro', v); if (!f.direccion) setTimeout(alDireccion, 450); }} />
      <Campo etiqueta="Dirección" campoRef={direccion} valor={f.direccion} alCambiar={(v) => alCambiar('direccion', v)} multilinea />
      {IOS ? (
        <>
          <BarraTeclado id={BARRA_NIT} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={alNrc} />
          <BarraTeclado id={BARRA_NRC} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={alGiro} />
        </>
      ) : null}
    </>
  );
}
