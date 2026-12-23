// La primera pantalla de quien no tiene sesión. Dice qué trae la app en cuatro
// renglones (el cuarto, 2026-10-13: Tienda, Reservas, Facturas y Chat ya existían y no se nombraban) y las dos reglas del programa —las mismas del afiche de la
// vitrina: verde lo que se gana, magenta lo que se usa—.
import { useEffect } from 'react';
import { Image, Platform, ScrollView, Text, View } from 'react-native';
import Presionable from '../componentes/Presionable';
import * as Haptics from 'expo-haptics';
import { useSesion } from '../lib/sesion';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Boton, Tarjeta, Texto } from '../componentes/ui';
import { suave, useTema } from '../tema/tema';
import { colorSistema } from '../componentes/sistema';
import Icono from '../componentes/Icono';
import { navegar } from '../lib/navegar';
import { router } from 'expo-router';
import { useInvitado } from '../lib/invitado';
import { ReservasDeInvitado } from '../componentes/SinCuenta';
import PortadaTienda from '../componentes/PortadaTienda';

const QUE_TRAE = [
  { sf: 'star.fill', simbolo: '★', titulo: 'Tus puntos', detalle: 'Tu saldo en dólares y lo que vence.', tono: 'verde' },
  { sf: 'tag.fill', simbolo: '%', titulo: 'Ofertas', detalle: 'Descuentos de la semana, algunos sólo para socios.', tono: 'magenta' },
  { sf: 'syringe.fill', simbolo: '+', titulo: 'Tus inyecciones', detalle: 'Las que ya pagaste y te faltan aplicar.', tono: 'verde' },
  { sf: 'bag.fill', simbolo: '◍', titulo: 'Tienda y reservas', detalle: 'Reserva y retira sin fila; tus facturas y un chat con la farmacia.', tono: 'magenta' },
];

export default function Bienvenida() {
  const t = useTema();
  const motivo = useSesion((s) => s.motivoCierre);
  const mensajeCierre = useSesion((s) => s.mensajeCierre);
  const ins = useSafeAreaInsets();
  const sinCuentaEncendida = useInvitado((s) => s.disponible);
  const portada = useInvitado((s) => s.portada);
  const invitadoListo = useInvitado((s) => s.listo);
  // Después de leer el teléfono: si no, lo guardado pisaría la respuesta.
  useEffect(() => { if (invitadoListo) useInvitado.getState().verDisponible(); }, [invitadoListo]);
  // En el navegador la página entera se desplaza y un pie fijo quedaba al fondo,
  // sin verse (2026-12-22): ahí los botones van justo debajo de la tienda.
  const web = Platform.OS === 'web';
  const botones = (
    <View style={{ gap: 12 }}>
      {motivo === 'vencida' ? <Texto nivel={2} estilo={{ textAlign: 'center' }}>{mensajeCierre ?? 'Tu sesión terminó. Vuelve a entrar para ver tus puntos.'}</Texto> : null}
      <Boton alTocar={() => navegar('/entrar')}>Ya soy cliente</Boton>
      <Boton tipo="secundario" alTocar={() => navegar('/registro')}>Quiero unirme</Boton>
      <ReservasDeInvitado siempre />
    </View>
  );
  return (
    // Los botones de entrar, FIJOS abajo (2026-11-11, usuario: «en android los
    // botones de ya tengo cuenta no salen fijos, salen hasta abajo en scroll»):
    // lo de arriba se desplaza y el pie queda siempre a la vista.
    <View style={{ flex: 1 }}>
    <ScrollView style={{ flex: 1 }}
      contentContainerStyle={{
        flexGrow: 1, padding: 24, paddingTop: ins.top + (sinCuentaEncendida ? 20 : 40), paddingBottom: 16,
        gap: 28, width: '100%', maxWidth: 520, alignSelf: 'center',
      }}
    >
      <View style={{ gap: 22 }}>
        <View style={{ alignItems: 'center', gap: 14 }}>
          <Image source={require('../assets/logo-puntos-salud.png')} resizeMode="contain" accessibilityRole="header" accessibilityLabel="Puntos Salud" style={sinCuentaEncendida ? { width: 190, height: 93 } : { width: 250, height: 122 }} />
          {sinCuentaEncendida ? null : <Texto nivel={2} estilo={{ textAlign: 'center', fontSize: 16, lineHeight: 23, maxWidth: 300 }}>
            Cada compra suma. Tus puntos, la tienda, tus reservas, tus facturas y el chat con la farmacia, en tu teléfono.
          </Texto>}
        </View>

        {/* Comprar sin cuenta (2026-12-21): lo primero que se ve (2026-12-22). Sólo si está encendida. */}
        {sinCuentaEncendida ? <PortadaTienda productos={portada} alTocar={() => { useInvitado.getState().entrar(); router.replace('/catalogo'); }} /> : null}

        {web ? botones : null}

        <Tarjeta estilo={{ gap: 14, paddingVertical: 18 }}>
          {QUE_TRAE.map((f) => {
            const color = f.tono === 'verde' ? t.color.verde : t.color.magenta;
            const texto = f.tono === 'verde' ? t.color.verdeTexto : t.color.magentaTexto;
            return (
              <View key={f.titulo} style={{ flexDirection: 'row', gap: 14, alignItems: 'center' }}>
                <View style={{
                  width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: suave(color, t.oscuro ? 0.28 : 0.16),
                }}>
                  <Icono sf={f.sf} respaldo={f.simbolo} tam={19} color={texto} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 16, fontWeight: '600', color: colorSistema.texto }}>{f.titulo}</Text>
                  <Texto nivel={2} estilo={{ fontSize: 14 }}>{f.detalle}</Texto>
                </View>
              </View>
            );
          })}
        </Tarjeta>

        {/* Sin cuenta también se puede mirar: ofertas y sucursales, bien
            visibles (antes eran dos enlaces chicos al pie). */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Mirar sf="tag.fill" titulo="Ver ofertas" detalle="Las de esta semana" alTocar={() => navegar('/vitrina')} />
          <Mirar sf="mappin.and.ellipse" titulo="Sucursales" detalle="Horarios y cómo llegar" alTocar={() => navegar('/sucursales')} />
        </View>

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Regla color={t.color.verde} texto={t.color.verdeTexto} grande="$1" chico="de compra = 1 punto" />
          <Regla color={t.color.magenta} texto={t.color.magentaTexto} grande="100 pts" chico="= $1 de descuento" />
        </View>
      </View>
    </ScrollView>

      {web ? null : (
        <View style={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: Math.max(ins.bottom, 12) + 8, width: '100%', maxWidth: 520, alignSelf: 'center' }}>{botones}</View>
      )}
    </View>
  );
}

function Regla({ color, texto, grande, chico }) {
  const t = useTema();
  return (
    <View style={{
      flex: 1, borderRadius: t.radio.tarjeta, padding: 14, gap: 2,
      backgroundColor: suave(color, t.oscuro ? 0.2 : 0.12), borderWidth: 1, borderColor: suave(color, 0.3),
    }}>
      <Text style={{ fontSize: 22, fontWeight: '800', color: texto }}>{grande}</Text>
      <Text style={{ fontSize: 13, fontWeight: '600', color: texto }}>{chico}</Text>
    </View>
  );
}

// Un acceso para mirar sin cuenta: vidrio, ícono y una línea de qué hay.
function Mirar({ sf, titulo, detalle, alTocar }) {
  const t = useTema();
  return (
    <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); alTocar(); }} accessibilityRole="button" accessibilityLabel={titulo}
      style={({ pressed }) => ({ flex: 1, transform: [{ scale: pressed ? 0.97 : 1 }] })}>
      <Tarjeta estilo={{ gap: 10, paddingVertical: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center',
            backgroundColor: suave(t.color.magenta, t.oscuro ? 0.28 : 0.14) }}>
            <Icono sf={sf} respaldo="" tam={18} color={t.color.magentaTexto} />
          </View>
          <Icono sf="chevron.right" respaldo="›" tam={13} color={colorSistema.texto3} />
        </View>
        <View style={{ gap: 1 }}>
          <Text style={{ fontSize: 17, fontWeight: '700', color: colorSistema.texto }}>{titulo}</Text>
          <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{detalle}</Text>
        </View>
      </Tarjeta>
    </Presionable>
  );
}
