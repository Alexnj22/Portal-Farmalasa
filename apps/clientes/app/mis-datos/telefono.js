// Cambiar el teléfono con el que se entra (2026-12-22). El número se escribe dos
// veces y se avisa antes de guardar: con uno equivocado, la persona se queda sin
// entrar a su cuenta. El código de WhatsApp sólo sale si el servidor lo pide.
import { useEffect, useRef, useState } from 'react';
import { Alert, Platform, View } from 'react-native';
import { router } from 'expo-router';
import { BotonSistema, FilaCampo, Formulario, Grupo } from '../../componentes/sistema';
import { Aviso } from '../../componentes/ui';
import BarraTeclado from '../../componentes/BarraTeclado';
import PasoCodigoWhatsapp from '../../componentes/PasoCodigoWhatsapp';
import { idDispositivo } from '../../lib/dispositivo';
import { telefonoEscrito, telefonoValido } from '../../lib/formato';
import { useMisDatos } from '../../lib/misDatos';
import { useSesion } from '../../lib/sesion';
import { useTema } from '../../tema/tema';

const IOS = Platform.OS === 'ios';
const BARRA = 'mis-datos-tel';
const BARRA_2 = 'mis-datos-tel-2';
// Con guion que no se parte: el número va entero en el aviso.
const junto = (v) => String(v ?? '').replace(/-/g, '\u2011');
const cifras = (v) => v.replace(/\D/g, '');

export default function CambiarTelefono() {
  const t = useTema();
  const pedir = useSesion((s) => s.pedir);
  const actual = useMisDatos((s) => s.datos?.telefono);
  const [tel, setTel] = useState('');
  const [otra, setOtra] = useState('');
  const [error, setError] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [paso, setPaso] = useState(null);
  const ocupado = useRef(false);
  const repetir = useRef(null);
  const montada = useRef(true);
  useEffect(() => { montada.current = true; return () => { montada.current = false; }; }, []);

  const malo = cifras(tel).length === 8 && !telefonoValido(tel);
  const distintos = cifras(otra).length === 8 && cifras(otra) !== cifras(tel);
  const listo = telefonoValido(tel) && cifras(otra) === cifras(tel);

  const cambiar = async (extra) => pedir('cambiar_telefono', { telefono: cifras(tel), telefono_repetido: cifras(otra), id_dispositivo: await idDispositivo(), ...extra });

  async function terminar(r) {
    await useMisDatos.getState().cargar();
    if (!montada.current) return;
    if (router.canGoBack()) router.back(); else router.replace('/mis-datos');
    Alert.alert('Cambiamos tu número', `Desde ahora entras con ${junto(r.telefono ?? tel)}.`);
  }

  async function guardar() {
    if (ocupado.current) return;
    ocupado.current = true;
    setError(null);
    setEnviando(true);
    const r = await cambiar();
    ocupado.current = false;
    if (!montada.current) return;
    setEnviando(false);
    if (r?.ok && r.pide_codigo) setPaso(r);
    else if (r?.ok) await terminar(r);
    else setError(r?.mensaje ?? 'No se pudo guardar. Intenta de nuevo.');
  }

  function confirmar() {
    if (!listo || enviando) return;
    Alert.alert(`¿Cambiar tu número a ${junto(tel)}?`, 'Desde ahora entrarás con este número. Ahí te llegarán los códigos de confirmación.', [
      // El foco aquí: con Enter desde el campo, un segundo Enter lo confirmaba sin leer.
      { text: 'Cancelar', style: 'cancel', foco: true },
      { text: 'Cambiar', onPress: guardar },
    ]);
  }

  if (paso) {
    return (
      <PasoCodigoWhatsapp reto={paso.reto} telefono={paso.telefono} segundos={paso.segundos_para_reenviar}
        titulo="Confirma tu número nuevo" motivo="" boton="Cambiar número" volver="Escribir otro número"
        comprobar={(codigo) => cambiar({ reto: paso.reto, codigo })} alVerificado={terminar}
        alReenviar={async () => { const r = await cambiar(); if (r?.pide_codigo) { setPaso(r); return null; } return r?.mensaje ?? 'No se pudo mandar otro código.'; }}
        alVolver={() => setPaso(null)} />
    );
  }

  return (
    <Formulario>
      <Grupo titulo="Tu número nuevo" pie={malo ? 'Revisa tu teléfono: empieza con 2, 6 o 7.' : distintos ? 'Los dos números no son iguales.'
        : `${actual ? `Ahora entras con ${actual}. ` : ''}Al cambiarlo se cierra tu sesión en tus otros dispositivos.`}>
        <FilaCampo autoFocus placeholder="Teléfono nuevo" accessibilityLabel="Teléfono nuevo" value={tel} keyboardType="phone-pad"
          textContentType="telephoneNumber" autoComplete="tel" inputAccessoryViewID={IOS ? BARRA : undefined}
          returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => repetir.current?.focus()}
          onChangeText={(v) => { setTel(telefonoEscrito(v)); setError(null); }} />
        {/* Sin autocompletar: repetirlo sirve si se escribe de nuevo. */}
        <FilaCampo ref={repetir} placeholder="Escríbelo otra vez" accessibilityLabel="Escribe el teléfono nuevo otra vez" value={otra} keyboardType="phone-pad"
          textContentType="none" autoComplete="off" contextMenuHidden inputAccessoryViewID={IOS ? BARRA_2 : undefined}
          returnKeyType="done" blurOnSubmit={false} onSubmitEditing={confirmar}
          onChangeText={(v) => { setOtra(telefonoEscrito(v)); setError(null); }} />
      </Grupo>
      {IOS ? (
        <>
          <BarraTeclado id={BARRA} etiqueta="Siguiente" color={t.color.magentaTexto} alTocar={() => repetir.current?.focus()} />
          <BarraTeclado id={BARRA_2} etiqueta="Listo" color={t.color.magentaTexto} alTocar={() => repetir.current?.blur()} />
        </>
      ) : null}
      {error ? <View style={{ marginHorizontal: 16 }}><Aviso>{error}</Aviso></View> : null}
      <BotonSistema etiqueta={enviando ? 'Guardando…' : 'Cambiar número'} alTocar={confirmar} deshabilitado={!listo || enviando} color={t.color.magenta} />
    </Formulario>
  );
}
