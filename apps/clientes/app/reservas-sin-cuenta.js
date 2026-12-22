// Mis reservas sin cuenta (2026-12-21): las que se hicieron en ESTE teléfono,
// con su código para retirar y para guardarlo o compartirlo como imagen
// (componentes/CodigoReserva, el mismo de las reservas con cuenta).
import { useCallback, useState } from 'react';
import { Alert, Text } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Aviso, Boton, Pantalla, Tarjeta, Texto, Vacio } from '../componentes/ui';
import { colorSistema } from '../componentes/sistema';
import CodigoReserva from '../componentes/CodigoReserva';
import { sinBloquear } from '../lib/bloqueo';
import { diaDelPlazo, dolares } from '../lib/formato';
import { navegar } from '../lib/navegar';
import { abrirPago } from '../lib/pagoEnLinea';
import { comoSeMuestra, nombreParaElCliente, SALDO_SIN_RETIRAR } from '../lib/reservaInvitada';
import { useReservasInvitado } from '../lib/reservasInvitado';

export default function ReservasSinCuenta() {
  const lista = useReservasInvitado((s) => s.lista);
  const listo = useReservasInvitado((s) => s.listo);
  const noSeLeyo = useReservasInvitado((s) => s.noSeLeyo);
  const [refrescando, setRefrescando] = useState(false);
  const [fallo, setFallo] = useState(false);
  const releer = useCallback(async () => { setFallo((await useReservasInvitado.getState().refrescar()).fallo); }, []);
  useFocusEffect(useCallback(() => { releer(); }, [releer]));
  return (
    <Pantalla conPestanas={false} conBurbuja={false} refrescando={refrescando}
      alRefrescar={async () => { setRefrescando(true); await releer(); setRefrescando(false); }}>
      {fallo && lista.length ? <Aviso tipo="aviso">No pudimos actualizar. Mostramos lo último que guardó tu teléfono.</Aviso> : null}
      {noSeLeyo ? (
        <>
          <Aviso tipo="aviso">No pudimos leer las reservas de tu teléfono. Cierra la app y ábrela de nuevo.</Aviso>
          <Boton tipo="secundario" alTocar={borrarIlegible}>Sigue igual, borrar lo guardado</Boton>
        </>
      ) : null}
      {listo && !lista.length ? (
        <>
          <Vacio titulo="No tienes reservas">Aquí aparecen las que hagas sin cuenta en este teléfono.</Vacio>
          <Boton alTocar={() => navegar('/catalogo')}>Ir a la Tienda</Boton>
        </>
      ) : null}
      {lista.map((x) => <Reserva key={x.token} x={x} />)}
      {lista.length ? (
        <Texto nivel={3} estilo={{ fontSize: 13, textAlign: 'center' }}>
          Se guardan sólo en este teléfono. Guarda la imagen del código por si lo cambias.
        </Texto>
      ) : null}
      {lista.length ? <Boton tipo="secundario" alTocar={() => navegar('/catalogo')}>Listo</Boton> : null}
    </Pantalla>
  );
}

const borrarIlegible = () => Alert.alert('¿Borrar lo guardado?',
  'Se pierden las reservas que hiciste sin cuenta en este teléfono, con sus códigos. Si pagaste una y no la has retirado, llama antes a la sucursal.', [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Borrar', style: 'destructive', onPress: async () => {
      if (!(await useReservasInvitado.getState().borrarIlegible())) Alert.alert('No se pudo borrar', 'Cierra la app, ábrela e intenta de nuevo.');
    } },
  ]);

function Reserva({ x }) {
  const [abriendo, setAbriendo] = useState(false);
  const r = x.reserva;
  if (!r) {
    return (
      <Tarjeta estilo={{ gap: 4 }}>
        <Text style={{ fontSize: 17, fontWeight: '800', color: colorSistema.texto }}>Reserva {x.pedido}</Text>
        <Texto nivel={2}>Todavía no pudimos ver su estado. Desliza hacia abajo para actualizar.</Texto>
      </Tarjeta>
    );
  }
  const e = comoSeMuestra(r);
  const productos = (r.productos ?? []).map((p) => ({ ...p, nombre: nombreParaElCliente(p.nombre, p.cantidad) }));
  const pagar = async () => {
    if (abriendo) return;
    setAbriendo(true);
    try {
      // El estado de AHORA, no el guardado: el pago pudo entrar hace un momento.
      const { reserva } = await useReservasInvitado.getState().refrescar(x.token);
      if (!reserva) { Alert.alert('No pudimos abrir el pago', 'Revisa tu conexión e intenta de nuevo.'); return; }
      if (reserva.estado !== 'por_pagar') return;
      // «No se cobró» sólo si lo dice el servidor; sin enlace no se sabe por qué.
      if (reserva.pago_vencido === true) { Alert.alert('Ese pago ya venció', 'No se cobró nada. Vuelve a hacer tu reserva desde el Carrito.'); return; }
      if (reserva.pago_por_confirmar === true) { Alert.alert('Estamos confirmando tu pago', 'No pagues otra vez. Espera un momento y desliza hacia abajo para actualizar.'); return; }
      if (!reserva.pago_url) { Alert.alert('No pudimos abrir el pago', 'Si ya pagaste, espera un minuto y desliza hacia abajo para actualizar.'); return; }
      await sinBloquear(() => abrirPago(reserva.pago_url, 'puntossalud://reservas'));
      await useReservasInvitado.getState().refrescar(x.token);
    } catch { Alert.alert('No pudimos abrir el pago', 'Intenta de nuevo.'); } finally { setAbriendo(false); }
  };
  const quitar = () => Alert.alert('Quitar de este teléfono', 'Ya no la verás aquí.', [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Quitar', style: 'destructive', onPress: () => useReservasInvitado.getState().olvidar([x.token]) },
  ]);
  return (
    <Tarjeta estilo={{ gap: 14, alignItems: 'center' }}>
      <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '800', color: colorSistema.texto, textAlign: 'center' }}>{e.titulo}</Text>
      <Texto nivel={2} estilo={{ textAlign: 'center' }}>{e.detalle}</Texto>
      {e.codigo ? (
        <CodigoReserva codigo={r.codigo} textoCompartir="Guardar o compartir" compartir={{
          sala: r.sala, pedido: true, productos, total: r.total, pagado: true, vence: r.vence_at,
        }} />
      ) : null}
      <Texto nivel={2} estilo={{ textAlign: 'center' }}>
        {[r.sala, r.total != null ? dolares(r.total) : null, e.codigo && r.vence_at ? `retira hasta ${diaDelPlazo(r.vence_at, Date.now(), { absoluto: true })}` : null].filter(Boolean).join(' · ')}
      </Texto>
      {productos.map((p, i) => <Texto key={i} nivel={3} estilo={{ fontSize: 14 }}>{p.cantidad} × {p.nombre}</Texto>)}
      {e.codigo ? <Texto nivel={3} estilo={{ fontSize: 13, textAlign: 'center' }}>{SALDO_SIN_RETIRAR}</Texto> : null}
      {e.pagable ? <Boton alTocar={pagar} cargando={abriendo}>Pagar</Boton> : null}
      {e.quitable ? <Boton tipo="secundario" alTocar={quitar}>Quitar de este teléfono</Boton> : null}
    </Tarjeta>
  );
}
