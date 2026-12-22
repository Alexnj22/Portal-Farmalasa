// Las dos piezas de «comprar sin cuenta» (2026-12-21):
//
// · FranjaUnete — una línea con lo que se gana al registrarse y su botón. Se
//   puede cerrar; vuelve pasados unos días, y en el Carrito sale siempre
//   (lib/invitado.js). Sin hojas largas: una frase y un botón.
// · UneteParaUsar — lo que ven Inicio, Bienestar y Cuenta sin cuenta: una
//   tarjeta con «Quiero unirme» y «Ya soy cliente».
import { useEffect } from 'react';
import { Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import Presionable from './Presionable';
import Icono from './Icono';
import { Boton, Tarjeta, Texto } from './ui';
import { colorSistema } from './sistema';
import { suave, useTema } from '../tema/tema';
import { navegar } from '../lib/navegar';
import { useReservasInvitado } from '../lib/reservasInvitado';
import { vivas } from '../lib/reservaInvitada';
import { franjaVisible, useInvitado, useSinCuenta } from '../lib/invitado';

export function FranjaUnete({ enCarrito = false, pagaMenos = true, estilo }) {
  const t = useTema();
  const sinCuenta = useSinCuenta();
  const cerradaAt = useInvitado((s) => s.franjaCerradaAt);
  if (!sinCuenta || !franjaVisible(cerradaAt, enCarrito)) return null;
  return (
    <View accessibilityRole="summary" style={[{
      flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 16, paddingLeft: 14, paddingRight: enCarrito ? 8 : 4, paddingVertical: 6,
      backgroundColor: suave(t.color.magenta, t.oscuro ? 0.24 : 0.1), borderWidth: 1, borderColor: suave(t.color.magenta, 0.3),
    }, estilo]}>
      <Text style={{ flex: 1, fontSize: 14, fontWeight: '600', color: colorSistema.texto }}>
        {pagaMenos ? 'Regístrate y paga menos: precio de cliente, puntos y ofertas exclusivas.' : 'Regístrate: acumula puntos y recibe ofertas exclusivas.'}
      </Text>
      <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); navegar('/registro'); }}
        accessibilityRole="button" accessibilityLabel="Unirme"
        style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 999,
          backgroundColor: t.color.magenta, transform: [{ scale: pressed ? 0.97 : 1 }] })}>
        <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }}>Unirme</Text>
      </Presionable>
      {enCarrito ? null : (
        <Presionable onPress={() => useInvitado.getState().cerrarFranja()} accessibilityRole="button" accessibilityLabel="Cerrar"
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icono sf="xmark" respaldo="×" tam={14} color={colorSistema.texto2} />
        </Presionable>
      )}
    </View>
  );
}

/** «Mis reservas (N)»: sólo si este teléfono tiene reservas hechas sin cuenta. */
export function ReservasDeInvitado({ siempre = false }) {
  // `siempre`: la bienvenida, donde todavía no se eligió entrar sin cuenta.
  const invitado = useSinCuenta();
  const sinCuenta = siempre || invitado;
  const lista = useReservasInvitado((s) => s.lista);
  useEffect(() => { if (sinCuenta) useReservasInvitado.getState().cargar(); }, [sinCuenta]);
  if (!sinCuenta || !lista.length) return null;
  const n = vivas(lista).length;
  return <Boton tipo="secundario" alTocar={() => { if (!invitado) useInvitado.getState().entrar(); navegar('/reservas-sin-cuenta'); }}>{n ? `Mis reservas (${n})` : 'Mis reservas'}</Boton>;
}

export function UneteParaUsar() {
  const t = useTema();
  return (
    <View style={{ flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'transparent' }}>
      <Tarjeta estilo={{ gap: 14, paddingVertical: 24, alignItems: 'center', maxWidth: 520, alignSelf: 'center', width: '100%' }}>
        <View style={{ width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
          backgroundColor: suave(t.color.magenta, t.oscuro ? 0.28 : 0.14) }}>
          <Icono sf="person.crop.circle.badge.plus" respaldo="+" tam={24} color={t.color.magentaTexto} />
        </View>
        <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '800', color: colorSistema.texto, textAlign: 'center' }}>Únete para usar esto</Text>
        <Texto nivel={2} estilo={{ textAlign: 'center' }}>Tus puntos, tus reservas y el precio de cliente, con tu cuenta.</Texto>
        <View style={{ alignSelf: 'stretch', gap: 10 }}>
          <Boton alTocar={() => navegar('/registro')}>Quiero unirme</Boton>
          <Boton tipo="secundario" alTocar={() => navegar('/entrar')}>Ya soy cliente</Boton>
          <ReservasDeInvitado />
        </View>
      </Tarjeta>
    </View>
  );
}
