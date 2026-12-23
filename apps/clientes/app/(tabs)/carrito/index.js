// El carrito (2026-10-07): lo que el cliente agregó desde el catálogo, con el
// precio VIP, en qué sucursal está TODO, y «Reservar para retirar». Al
// reservar, la sucursal recibe el aviso para tenerlo listo y el cliente un
// código (QR) que la sala escanea para prepararlo y facturarlo.
//
// Bajo receta (2026-10-12): si algún producto la pide (`receta_ids` del
// servidor, o la marca con que se agregó), antes de enviar se pide la «Foto de
// tu receta». TODO el pedido nace en revisión y no se cobra en línea hasta que
// la sucursal la apruebe; la foto se sube contra el primer renglón y el
// servidor la anota en todos. Precio de mayoreo: el subtotal usa `precio_tuyo`
// si lo hay (el servidor lo vuelve a calcular al reservar).
//
// Por cantidad (2026-10-15): «Tiene todo» quiere decir que alcanza para las
// cantidades del carrito, contado en unidades por el servidor (`alcance` de
// `carrito_existencias`); una sucursal con 1 de las 3 cajas pedidas ya no
// cuenta como que «tiene todo». La regla es la de componentes/DondeLoHay.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Platform, PlatformColor, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { posAvisoWeb } from '../../../componentes/MargenWeb';
import Presionable from '../../../componentes/Presionable';
import { errorFiscal, nitEscrito, nrcEscrito } from '../../../lib/fiscal';
import { useFocusEffect } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import { Pantalla, RADIO, Seccion as SeccionUi, Tarjeta, Texto, Vacio, Boton } from '../../../componentes/ui';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { colorSistema } from '../../../componentes/sistema';
import Icono from '../../../componentes/Icono';
import FotoProducto from '../../../componentes/FotoProducto';
import CodigoReserva from '../../../componentes/CodigoReserva';
import { useCarrito, MAX_UNIDADES } from '../../../lib/carrito';
import { useCuenta } from '../../../lib/cuenta';
import { useConCodigo, useSesion } from '../../../lib/sesion';
import { abrirPago, estadoDeVuelta, usePagoEnLinea } from '../../../lib/pagoEnLinea';
import { dolares } from '../../../lib/formato';
import { nombreProducto } from '../../../lib/catalogo';
import { suave, useTema } from '../../../tema/tema';
import { navegar } from '../../../lib/navegar';
import { resumenDeReservas, reservasDelProducto } from '../../../lib/reservaDuplicada';
import RecetaFoto from '../../../componentes/RecetaFoto';
import { subirReceta } from '../../../lib/fotos';
import { llevaDe, precioAlRegistrarse, precioFinal, precioNormal, pideRegistro, REGISTRATE, rotuloPrecioTuyo, textoDeCambio, textoPromocion } from '../../../lib/precioTuyo';
import { sinBloquear } from '../../../lib/bloqueo';
import { estadoDeAlcance } from '../../../componentes/DondeLoHay';
import SoloConDocumento from '../../../componentes/SoloConDocumento';
import CondicionesReserva from '../../../componentes/CondicionesReserva';
import { FranjaUnete, ReservasDeInvitado } from '../../../componentes/SinCuenta';
import { useInvitado, useSinCuenta } from '../../../lib/invitado';
import { llamar } from '../../../lib/api';
import AireArriba from '../../../componentes/AireArriba';

const CLAVE_TERMINOS = 'puntos_salud_terminos_reserva';

// Con la sesión de CÓDIGO (2026-10-19) el carrito no se puede reservar ni
// pagar: se dice antes de llenarlo, no al final. El servidor igual lo niega.
export default function CarritoSegunSesion() {
  const conCodigo = useConCodigo();
  return conCodigo ? <SoloConDocumento /> : <Carrito />;
}

function Carrito() {
  const t = useTema();
  const items = useCarrito((s) => s.items);
  const { cantidad, quitar, vaciar } = useCarrito.getState();
  const pedirConSesion = useSesion((s) => s.pedir);
  // Sin cuenta (2026-12-21): sólo retiro, pago en línea y factura normal; las
  // existencias se piden sin sesión, y reservar pide nombre y teléfono aparte.
  const sinCuenta = useSinCuenta();
  const pedir = useMemo(() => (sinCuenta
    ? (accion, datos) => llamar(accion === 'carrito_existencias' ? 'invitado_existencias' : accion, datos) : pedirConSesion), [sinCuenta, pedirConSesion]);
  const pendiente = useCuenta((s) => !!s.resumen?.pendiente);
  const resumen = useCuenta((s) => s.resumen);
  // Las reservas abiertas se ven acá también (2026-10-09): al entrar se
  // refresca el resumen (con su caché de un minuto).
  useFocusEffect(useCallback(() => { useCuenta.getState().cargar().catch(() => {}); }, []));
  // Lo que dijo el servidor (salas, existencias y alcance); la lista se arma
  // con las cantidades de AHORA, así «+» y «−» la actualizan sin volver a pedir.
  const [deSalas, setDeSalas] = useState(null);
  const [errorSalas, setErrorSalas] = useState(false);
  const [sala, setSala] = useState(null);
  // Sin cuenta sólo se paga en línea: si el cobro no está disponible, se dice.
  const [pagoInvitado, setPagoInvitado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [terminos, setTerminos] = useState(null);
  const [hecho, setHecho] = useState(null);
  // La tarjeta medio escondida bajo la barra (2026-11-11, con captura): en
  // iPhone la barra es transparente y el borde de arriba de la lista NO es el
  // 0 sino «menos la altura de la barra». Cuando el carrito se achica —se
  // vacía, o pasa a «¡Listo!» después de reservar— React Native corrige el
  // desplazamiento a 0 y todo queda corrido hacia arriba justo esa altura.
  // Al cambiar de forma (vacío / con productos / listo) y al volver a la
  // pestaña con el carrito vacío, se lleva al borde de verdad.
  const barra = useHeaderHeight();
  const refLista = useRef(null);
  const alBordeDeArriba = useCallback(() => {
    requestAnimationFrame(() => refLista.current?.scrollTo({ y: Platform.OS === 'ios' ? -barra : 0, animated: false }));
  }, [barra]);
  const vacio = items.length === 0;
  useEffect(() => { alBordeDeArriba(); }, [vacio, !!hecho]); // eslint-disable-line react-hooks/exhaustive-deps
  useFocusEffect(useCallback(() => { if (vacio || hecho) alBordeDeArriba(); }, [vacio, hecho, alBordeDeArriba]));
  // Bajo receta (2026-10-12).
  const [recetaIds, setRecetaIds] = useState(() => new Set());
  const [fotoReceta, setFotoReceta] = useState(null);
  const conReceta = items.some((x) => x.receta || recetaIds.has(x.id));
  // Cómo paga y qué documento quiere (2026-10-07).
  const [pago, setPago] = useState('en_linea');
  // ¿Hay con qué cobrar en línea? (2026-11-10: en preparación hasta tener n1co.)
  const enLineaLista = usePagoEnLinea();
  // Entrega (2026-10-07): retiro en sucursal o a domicilio (sale de esa sucursal).
  const [entrega, setEntrega] = useState('retiro');
  const [direccion, setDireccion] = useState('');
  const [envioCfg, setEnvioCfg] = useState(null);
  const [documento, setDocumento] = useState('consumidor_final');
  const [fiscales, setFiscales] = useState(null);       // { completos, datos } de la ficha
  const [editarFiscales, setEditarFiscales] = useState(false);
  const [f, setF] = useState({ nombre: '', nit: '', nrc: '', giro: '', direccion: '' });
  useEffect(() => {
    if (documento !== 'credito_fiscal' || fiscales) return;
    pedir('mis_datos_fiscales').then((r) => {
      // Si no se pudieron traer, se escriben a mano (2026-10-12): antes la
      // sección giraba para siempre y el botón quedaba deshabilitado.
      if (!r?.ok) { setFiscales({ completos: false, datos: {} }); setEditarFiscales(true); return; }
      setFiscales(r);
      setF({ nombre: r.datos.nombre ?? '', nit: r.datos.nit ?? '', nrc: r.datos.nrc ?? '', giro: r.datos.giro ?? '', direccion: r.datos.direccion ?? '' });
      setEditarFiscales(!r.completos);
    });
  }, [documento, fiscales, pedir]);
  const problemaFiscal = documento === 'credito_fiscal' ? errorFiscal(f) : null;
  // Dónde hay de cada producto: se vuelve a preguntar al entrar y si cambia el
  // carrito (producto o presentación; la cantidad se cuenta acá).
  const llaves = useMemo(() => [...new Set(items.map((x) => `${x.id}|${Number(x.factor) || 1}`))].sort().join(','), [items]);
  const cargarSalas = useCallback(async () => {
    if (!llaves) { setDeSalas({ salas: [], hay: new Map(), alcance: null }); setErrorSalas(false); return; }
    setErrorSalas(false);
    const pares = llaves.split(',').map((k) => { const [id, fa] = k.split('|'); return { id: Number(id), factor: Number(fa) || 1 }; });
    const r = await pedir('carrito_existencias', { ids: [...new Set(pares.map((x) => x.id))], items: pares });
    // Si falla, «Reintentar» en vez de la rueda girando para siempre (2026-10-12).
    if (!r?.ok) { setDeSalas(null); setErrorSalas(true); return; }
    // Sin cuenta: los precios de hoy, para no llegar al pago con uno viejo.
    if (sinCuenta) { useCarrito.getState().ponerPrecios(r.precios); useInvitado.getState().anotarDisponible(r.sin_cuenta === true); }
    setEnvioCfg(r.envio ?? null);
    setPagoInvitado(r.sin_cuenta === true && r.pago_en_linea === true);
    setRecetaIds(new Set((r.receta_ids ?? []).map(Number)));
    // En UNIDADES, por producto (2026-10-19). Un servidor viejo no lo manda.
    setHabitual(r.habitual ?? null);
    const hay = new Map();
    for (const e of r.existencias) hay.set(`${e.product_id}|${e.branch_id}`, Number(e.cantidad));
    // Un servidor viejo no manda `alcance`: entonces vale «hay» o no, como antes.
    const alcance = Array.isArray(r.alcance)
      ? new Map(r.alcance.map((a) => [`${a.product_id}|${Number(a.factor) || 1}|${a.branch_id}`, Number(a.alcance)])) : null;
    setDeSalas({ salas: r.salas, hay, alcance });
  }, [llaves, pedir, sinCuenta]);
  const salas = useMemo(() => {
    if (!deSalas) return null;
    return deSalas.salas.map((s) => {
      const sin = [], cortos = [];
      for (const x of items) {
        const hayAlgo = (deSalas.hay.get(`${x.id}|${s.id}`) ?? 0) > 0;
        const alcance = deSalas.alcance ? (deSalas.alcance.get(`${x.id}|${Number(x.factor) || 1}|${s.id}`) ?? 0) : null;
        const e = estadoDeAlcance({ alcance, hayAlgo, cantidad: x.cantidad * llevaDe(x), factor: Number(x.factor) || 1 });
        if (e.clave === 'agotado') sin.push(x);
        else if (e.clave !== 'suficiente') cortos.push({ x, e });
      }
      return { ...s, faltan: sin.length + cortos.length, sin, cortos };
    }).sort((a, b) => a.faltan - b.faltan || a.sin.length - b.sin.length);
  }, [deSalas, items]);
  // La primera vez, la que tiene todo (la lista ya viene ordenada así).
  useEffect(() => { if (salas?.length) setSala((ant) => ant ?? salas[0].id); }, [salas]);
  // A la sucursal elegida le falta algo: no se cobra; se envía para confirmar.
  const faltan = salas?.find((x) => x.id === sala)?.faltan ?? 0;
  // Con receta no se cobra antes de que la sucursal la apruebe.
  const pagoReal = sinCuenta ? 'en_linea' : faltan || conReceta || !enLineaLista ? 'al_retirar' : pago;

  useFocusEffect(useCallback(() => { cargarSalas(); }, [cargarSalas]));

  // Sin cuenta: lo que está en el carrito y no se vende sin registrarse. Frena el pago.
  const conRegistro = items.filter(pideRegistro);
  const normal = items.reduce((s, x) => s + (pideRegistro(x) ? 0 : precioNormal(x) * x.cantidad), 0);
  const subtotal = items.reduce((s, x) => s + (pideRegistro(x) ? 0 : precioFinal(x) * x.cantidad), 0);
  const aDomicilio = !sinCuenta && entrega === 'domicilio' && !!envioCfg?.activo;
  const envio = aDomicilio ? (envioCfg.gratis_desde != null && subtotal >= envioCfg.gratis_desde ? 0 : envioCfg.costo) : 0;
  const total = subtotal + envio;
  const faltaDireccion = aDomicilio && direccion.trim().length < 10;

  // Dos toques rápidos en «Pagar» creaban dos pedidos (2026-10-12): `enviando`
  // es estado y no llega a tiempo al segundo toque. El candado es una ref, se
  // toma en la PRIMERA línea y se suelta al terminar.
  const tocando = useRef(false);
  const enviandoYa = useRef(false);
  /* La cantidad es libre, pero lo que pasa de lo habitual se pregunta
   * (decisión del usuario, 2026-10-19). `habitual` está en unidades: se
   * compara con cantidad × factor de la presentación. */
  const [habitual, setHabitual] = useState(null);
  const inusuales = items.filter((x) => habitual && x.cantidad * llevaDe(x) * (Number(x.factor) || 1) > Number(habitual[x.id] ?? 5));
  const reservar = async (confirmada = false) => {
    if (tocando.current) return;
    tocando.current = true;
    try {
      // Sin existencias (`salas` null) no se envía: ver el botón (2026-11-04).
      if (enviando || !sala || salas == null) return;
      if (!confirmada && inusuales.length) {
        Alert.alert('¿Las cantidades son correctas?',
          `${inusuales.map((x) => `${x.cantidad} × ${nombreProducto(x.nombre)}`).join('\n')}\n\nEs más de lo que se lleva normalmente de ${inusuales.length === 1 ? 'este producto' : 'estos productos'}.`,
          [{ text: 'Cambiar', style: 'cancel' }, { text: 'Sí, son correctas', onPress: () => { tocando.current = false; reservar(true); } }]);
        return;
      }
      // Sin cuenta: nombres, apellidos y teléfono en su pantalla, y el pago.
      if (sinCuenta) {
        useCarrito.getState().cambiosVistos();
        navegar(`/reserva-sin-cuenta?sala=${sala}&nombre=${encodeURIComponent(salas.find((s) => s.id === sala)?.sala ?? '')}`);
        return;
      }
      if (problemaFiscal) { Alert.alert('Faltan datos del crédito fiscal', problemaFiscal); return; }
      if (faltaDireccion) { Alert.alert('Falta la dirección', 'Escribe la dirección completa, con una referencia para encontrarte.'); return; }
      if (pendiente) { Alert.alert('Falta completar tu registro', 'Completa tu registro en cualquier sucursal para reservar.'); return; }
      if (conReceta && !fotoReceta?.uri) { Alert.alert('Falta la foto de tu receta', 'Tu pedido lleva un producto bajo receta: agrega la foto antes de enviarlo.'); return; }
      // Las condiciones, una vez (las mismas de las reservas de ofertas).
      const [term, aceptada] = await Promise.all([pedir('reserva_terminos'), SecureStore.getItemAsync(CLAVE_TERMINOS).catch(() => null)]);
      if (!term?.ok) { Alert.alert('No se pudo reservar', 'Revisa tu conexión e intenta de nuevo.'); return; }
      if (aceptada !== term.version) { setTerminos(term); return; }
      await enviar(term.version);
    } finally {
      tocando.current = false;
    }
  };

  const enviar = async (version) => {
    if (enviandoYa.current) return;
    enviandoYa.current = true;
    try {
      setTerminos(null);
      setEnviando(true);
      const r = await pedir('reservar_carrito', {
        branch_id: sala, acepta_terminos: version, pago: pagoReal, documento,
        entrega: aDomicilio ? 'domicilio' : 'retiro', direccion: aDomicilio ? direccion.trim() : null,
        datos_fiscales: documento === 'credito_fiscal' ? f : null,
        items: items.map((x) => ({ producto_id: x.id, factor: x.factor, cantidad: x.cantidad })),
      });
      if (r?.sinConfirmar) {
        // Se cortó por tiempo y PUDO haber entrado (lib/api). El carrito NO se
        // vacía ni se reintenta: repetirlo a ciegas duplica el pedido. Se relee
        // el resumen para que Mis reservas lo muestre si entró.
        setEnviando(false);
        useCuenta.getState().cargar({ forzar: true }).catch(() => {});
        Alert.alert('No pudimos confirmarlo', 'No sabemos si se guardó. Revisa Mis reservas antes de intentar de nuevo.');
        return;
      }
      if (!r?.ok && r?.motivo === 'terminos') {
        // Las condiciones cambiaron entre que se leyeron y se envió: se piden
        // otra vez al servidor y se muestran las nuevas para aceptarlas.
        setEnviando(false);
        const term = await pedir('reserva_terminos');
        if (term?.ok) setTerminos(term);
        else Alert.alert('No se pudo reservar', r?.mensaje ?? 'Revisa tu conexión e intenta de nuevo.');
        return;
      }
      if (!r?.ok) { setEnviando(false); Alert.alert('No se pudo reservar', r?.mensaje ?? 'Revisa tu conexión e intenta de nuevo.'); return; }
      // Pagar en línea (2026-11-30, decisión del usuario): el pedido todavía NO
      // existe. Nace cuando el pago se confirma o cuando la persona elige pagar
      // en la sucursal. Mientras tanto el carrito no se vacía: si cancela, lo
      // encuentra como lo dejó.
      if (r.por_pagar) {
        const sala_ = salas?.find((s) => s.id === sala)?.sala;
        const prueba = !!r.pago?.prueba;
        let pagado = false;
        let url = r.pago?.url ?? null;
        for (;;) {
          if (url) {
            let vuelta = null;
            try { vuelta = estadoDeVuelta(await sinBloquear(() => abrirPago(url, 'puntossalud://reservas'))); } catch { /* no abrió: se pregunta abajo */ }
            // Rechazado o cancelado: una sola mirada y se pregunta. Pagado: se
            // espera a que se confirme. Hoja cerrada a mano: un par de miradas.
            const intentos = vuelta === 'pendiente' ? 1 : vuelta ? 6 : 2;
            for (let i = 0; i < intentos && !pagado; i++) {
              const mr = await pedir('mis_reservas');
              const delPedido = (mr?.reservas ?? []).filter((x) => x.pedido === r.pedido);
              if (delPedido.length && delPedido.every((x) => x.pago_estado === 'pagado')) pagado = true;
              else if (i < intentos - 1) await new Promise((ok) => setTimeout(ok, 1500));
            }
            if (pagado) break;
          }
          const eleccion = await new Promise((listo) => {
            Alert.alert(url ? 'No se completó el pago' : 'No pudimos abrir el pago',
              'Tu pedido todavía no está reservado. ¿Quieres reservarlo y pagar en la sucursal?', [
                { text: 'Cancelar', style: 'cancel', onPress: () => listo('cancelar') },
                ...(url ? [{ text: 'Intentar de nuevo', onPress: () => listo('otra_vez') }] : []),
                { text: 'Pagar en la sucursal', onPress: () => listo('sucursal') },
              ], { cancelable: true, onDismiss: () => listo('cancelar') });
          });
          if (eleccion === 'otra_vez') continue;
          if (eleccion !== 'sucursal') return;
          const s = await pedir('pedido_a_sucursal', { pedido: r.pedido });
          if (!s?.ok) { Alert.alert('No se pudo reservar', s?.mensaje ?? 'Revisa tu conexión e intenta de nuevo.'); return; }
          break;
        }
        setHecho({
          pedido: r.pedido, total: r.total, sala: sala_, enLinea: false, porConfirmar: false, domicilio: aDomicilio,
          receta: false, recetaPendiente: null, verificando: false,
          pagado: pagado && !prueba, prueba: pagado && prueba,
          productos: items.map((x) => ({ nombre: nombreProducto(x.nombre), cantidad: x.cantidad })),
        });
        vaciar();
        useCuenta.getState().cargar({ forzar: true }).catch(() => {});
        setDireccion('');
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        return;
      }
      // La receta se sube ya creado el pedido (contra su primer renglón).
      let recetaPendiente = null;
      if (r.receta && fotoReceta?.uri && r.reservas?.[0]) {
        const sr = await subirReceta(pedir, r.reservas[0], fotoReceta.uri);
        if (!sr.ok) recetaPendiente = sr.mensaje;
      }
      setEnviando(false);
      const base = { pedido: r.pedido, total: r.total, sala: salas?.find((s) => s.id === sala)?.sala, pagado: false, enLinea: pagoReal === 'en_linea', porConfirmar: faltan > 0, domicilio: aDomicilio,
        receta: !!r.receta, recetaPendiente,
        // Para la tarjeta que se comparte con quien lo va a retirar (2026-10-14).
        productos: items.map((x) => ({ nombre: nombreProducto(x.nombre), cantidad: x.cantidad })) };
      if (r.receta) setFotoReceta(null);
      // La confirmación va ANTES de vaciar y de abrir el cobro (2026-10-12): al
      // volver del pago se veía «Tu carrito está vacío» mientras se verificaba.
      const conCobro = pagoReal === 'en_linea' && !!r.pago?.url;
      // Un cobro de PRUEBA (2026-10-19, lo dice el servidor) no es dinero: se
      // paga al retirar, y la confirmación lo dice.
      base.prueba = conCobro && !!r.pago?.prueba;
      setHecho({ ...base, verificando: conCobro });
      vaciar();
      useCuenta.getState().cargar({ forzar: true }).catch(() => {});
      setDireccion('');
      // Pagar en línea: la hoja de n1co; el pago lo confirma el servidor.
      if (conCobro) {
        try {
          await sinBloquear(() => abrirPago(r.pago.url, 'puntossalud://reservas'));
        } catch { /* la hoja no abrió: queda pendiente y se paga desde Mis reservas */ }
        for (let i = 0; i < 4; i++) {
          const mr = await pedir('mis_reservas');
          const delPedido = (mr?.reservas ?? []).filter((x) => x.pedido === r.pedido);
          if (delPedido.length && delPedido.every((x) => x.pago_estado === 'pagado')) { base.pagado = !base.prueba; break; }
          await new Promise((ok) => setTimeout(ok, 1500));
        }
      } else if (pagoReal === 'en_linea') {
        Alert.alert('El pago en línea no está disponible', 'Tu pedido quedó reservado: lo pagas al retirar o desde Mis reservas.');
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      // Sólo si la persona sigue en la confirmación de ESTE pedido.
      setHecho((ant) => (ant?.pedido === base.pedido ? base : ant));
    } finally {
      enviandoYa.current = false;
      setEnviando(false);
    }
  };

  if (hecho) {
    return (
      <Pantalla conBurbuja={false} refLista={refLista} bajoBarra={barra} encima={<AvisoQuitado />}>
        <Tarjeta estilo={{ alignItems: 'center', gap: 14, paddingVertical: 26 }}>
          <View style={{ width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: suave(t.color.verde, 0.25) }}>
            <Icono sf="checkmark" respaldo="✓" tam={26} color={t.color.verdeTexto} />
          </View>
          <Text style={{ fontSize: 22, fontWeight: '900', color: colorSistema.texto }}>{hecho.receta ? 'Pedido en revisión' : '¡Pedido reservado!'}</Text>
          <Texto nivel={2} estilo={{ textAlign: 'center' }}>
            {hecho.receta
              ? `${hecho.sala ?? 'La sucursal'} va a revisar tu receta. Cuando la apruebe, tu pedido queda confirmado y te avisamos; ahí ya lo puedes pagar.`
              : hecho.porConfirmar
              ? `${hecho.sala ?? 'La sucursal'} recibió tu pedido y va a confirmar los productos que no tenía a la mano. Te avisamos; pagas al retirar.`
              : hecho.domicilio ? `${hecho.sala ?? 'La sucursal'} ya recibió tu pedido. Te avisamos cuando salga hacia tu casa.`
              : `${hecho.sala ?? 'La sucursal'} ya recibió tu pedido y lo va a preparar. Te avisamos cuando esté listo.`}
          </Texto>
          {hecho.recetaPendiente ? (
            <Text style={{ fontSize: 14, lineHeight: 20, color: t.color.avisoTexto, textAlign: 'center' }}>{hecho.recetaPendiente} Sube la foto desde Mis reservas.</Text>
          ) : null}
          {/* A domicilio no se retira: compartir el código sólo sirve para el retiro. */}
          <CodigoReserva codigo={hecho.pedido} compartir={hecho.domicilio ? null : {
            sala: hecho.sala, pedido: true, productos: hecho.productos, total: hecho.total, pagado: !!hecho.pagado, receta: !!hecho.receta,
          }} />
          <Text style={{ fontSize: 15, fontWeight: '700', color: colorSistema.texto }}>
            Total: {dolares(hecho.total)} · {hecho.prueba ? 'cobro de prueba: pagas al retirar' : hecho.pagado ? 'pagado' : hecho.verificando ? 'confirmando el pago…' : hecho.enLinea ? 'pago pendiente (puedes pagarlo en Mis reservas)' : hecho.domicilio ? 'pagas al recibir' : 'pagas al retirar'}
          </Text>
        </Tarjeta>
        <Boton alTocar={() => { setHecho(null); navegar('/reservas'); }}>Ver mis reservas</Boton>
        {/* Seguir comprando lleva a la Tienda (2026-11-03): antes se quedaba en el carrito vacío. */}
        <Boton tipo="secundario" alTocar={() => { setHecho(null); navegar('/catalogo'); }}>Seguir comprando</Boton>
      </Pantalla>
    );
  }

  if (!items.length) {
    return (
      <Pantalla conBurbuja={false} refLista={refLista} bajoBarra={barra} encima={<AvisoQuitado />}>
        <TusReservas resumen={resumen} />
        <ReservasDeInvitado />
        <FranjaUnete enCarrito />
        <Vacio titulo="Tu carrito está vacío">Agrega productos desde el catálogo y resérvalos para retirar en la sucursal que prefieras.</Vacio>
        <Boton alTocar={() => navegar('/catalogo')}>Ir a la Tienda</Boton>
      </Pantalla>
    );
  }

  return (
    <Pantalla conBurbuja={false} refLista={refLista} bajoBarra={barra} encima={<AvisoQuitado />}>
      <TusReservas resumen={resumen} />
      <ReservasDeInvitado />
      <FranjaUnete enCarrito pagaMenos={items.some((x) => precioAlRegistrarse(x) != null)} />
      {items.map((x) => {
        const yaReservado = reservasDelProducto(resumen, x.id)[0];
        return (
        // Deslizar a la izquierda quita el producto (2026-11-11), como en la
        // lista del sistema; la X sigue para quien no desliza.
        <ReanimatedSwipeable key={`${x.id}|${x.factor}`} friction={1.6} rightThreshold={90} overshootRight={false}
          onSwipeableWillOpen={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}); }}
          onSwipeableOpen={() => quitar(x)}
          renderRightActions={() => (
            <Presionable onPress={() => quitar(x)} accessibilityRole="button" accessibilityLabel={`Quitar ${x.nombre}`}
              style={{ width: 96, marginLeft: 10, borderRadius: RADIO.tarjeta, backgroundColor: Platform.OS === 'ios' ? PlatformColor('systemRed') : '#B3261E',
                alignItems: 'center', justifyContent: 'center', gap: 4 }}>
              <Icono sf="trash.fill" respaldo="✕" tam={20} color="#FFFFFF" />
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>Quitar</Text>
            </Presionable>
          )}>
        <Tarjeta estilo={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <View style={{ width: 64 }}><FotoProducto id={x.id} nombre={x.nombre} foto={x.foto} alto={64} radio={14} /></View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ fontSize: 15, fontWeight: '700', color: colorSistema.texto }}>{nombreProducto(x.nombre)}</Text>
            <Text style={{ fontSize: 12, color: colorSistema.texto3 }}>{nombreProducto(x.tipo || 'Unidad')}</Text>
            {textoPromocion(x) ? <Text style={{ fontSize: 13, fontWeight: '700', color: t.color.verdeTexto, fontVariant: ['tabular-nums'] }}>{textoPromocion(x)}</Text> : null}
            {sinCuenta && x.cambio ? <Text accessibilityLiveRegion="polite" style={{ fontSize: 13, fontWeight: '700', color: t.color.avisoTexto, fontVariant: ['tabular-nums'] }}>{textoDeCambio(x)}</Text> : null}
            {/* Cuál de los productos pide la receta (2026-11-11): el aviso de
                abajo dice que el pedido la necesita, pero no cuál. Misma
                pastilla que la ficha del producto. */}
            {x.receta || recetaIds.has(x.id) ? (
              <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3,
                backgroundColor: suave(t.color.magenta, t.oscuro ? 0.28 : 0.14) }}>
                <Icono sf="doc.text.fill" respaldo="" tam={10} color={t.color.magentaTexto} />
                <Text style={{ fontSize: 11, fontWeight: '800', color: t.color.magentaTexto }}>Bajo Receta</Text>
              </View>
            ) : null}
            {yaReservado ? (
              <Presionable onPress={() => navegar(`/reservas?resaltar=${yaReservado.id}`)} accessibilityRole="link" hitSlop={6}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start' }}>
                <Icono sf="exclamationmark.circle.fill" respaldo="!" tam={12} color={t.color.avisoTexto} />
                <Text style={{ flexShrink: 1, fontSize: 12, fontWeight: '700', color: t.color.avisoTexto }}>
                  Ya lo tienes reservado ({yaReservado.codigo})
                </Text>
              </Presionable>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
              <Contador valor={x.cantidad} alCambiar={(n) => cantidad(x, n)} />
              <View style={{ alignItems: 'flex-end' }}>
                {precioFinal(x) < precioNormal(x) ? <Text style={{ fontSize: 12, color: colorSistema.texto3, textDecorationLine: 'line-through' }}>{dolares(precioNormal(x) * x.cantidad)}</Text> : null}
                {pideRegistro(x) ? <Text style={{ fontSize: 13, fontWeight: '700', color: t.color.avisoTexto }}>{REGISTRATE}</Text>
                  : <Text style={{ fontSize: 17, fontWeight: '900', color: colorSistema.texto, fontVariant: ['tabular-nums'] }}>{dolares(precioFinal(x) * x.cantidad)}</Text>}
                {rotuloPrecioTuyo(x) ? <Text style={{ fontSize: 11, fontWeight: '800', color: t.color.magentaTexto }}>{rotuloPrecioTuyo(x)}</Text> : null}
              </View>
            </View>
          </View>
          <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); quitar(x); }} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Quitar ${x.nombre}`}
            style={{ alignSelf: 'flex-start', padding: 4 }}>
            <Icono sf="xmark.circle.fill" respaldo="✕" tam={20} color={colorSistema.texto3} />
          </Presionable>
        </Tarjeta>
        </ReanimatedSwipeable>
        );
      })}

      {/* Cómo lo recibes: retiro o a domicilio (si el portal lo tiene activo). */}
      {envioCfg?.activo && !sinCuenta ? (
        <>
          <Seccion texto="Cómo lo recibes" />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Opcion sf="bag.fill" titulo="Retiro en sucursal" detalle="Sin costo" elegida={entrega === 'retiro'} alTocar={() => setEntrega('retiro')} />
            <Opcion sf="shippingbox.fill" titulo="A domicilio"
              detalle={envioCfg.gratis_desde != null && subtotal >= envioCfg.gratis_desde ? 'Envío gratis' : `Envío ${dolares(envioCfg.costo)}`}
              elegida={entrega === 'domicilio'} alTocar={() => setEntrega('domicilio')} />
          </View>
          {aDomicilio ? (
            <Tarjeta estilo={{ gap: 8 }}>
              <Campo etiqueta="Dirección de entrega" valor={direccion} alCambiar={(v) => setDireccion(v.slice(0, 300))} multilinea />
              <Texto nivel={3} estilo={{ fontSize: 12 }}>
                Con una referencia (color de la casa, frente a…). {envioCfg.nota}
                {envioCfg.gratis_desde != null && subtotal < envioCfg.gratis_desde ? ` Envío gratis desde ${dolares(envioCfg.gratis_desde)}.` : ''}
              </Texto>
            </Tarjeta>
          ) : null}
        </>
      ) : null}

      {/* Dónde retirar: primero la sucursal que tiene todo. */}
      <Seccion texto={aDomicilio ? 'Sale desde' : 'Retirar en'} />
      <Tarjeta estilo={{ padding: 0, gap: 0 }}>
        {salas == null && errorSalas ? (
          <View style={{ alignItems: 'center', gap: 10, padding: 18 }}>
            <Texto nivel={2} estilo={{ textAlign: 'center', fontSize: 14 }}>No pudimos revisar en qué sucursales hay. Revisa tu conexión.</Texto>
            <Presionable onPress={() => { setErrorSalas(false); cargarSalas(); }} accessibilityRole="button" hitSlop={8} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 }}>
              <Text style={{ fontSize: 17, fontWeight: '700', color: t.color.magentaTexto }}>Reintentar</Text>
            </Presionable>
          </View>
        ) : salas == null ? <ActivityIndicator style={{ margin: 18 }} /> : salas.map((s, i) => {
          const elegida = s.id === sala;
          return (
            <Presionable key={s.id} onPress={() => { Haptics.selectionAsync().catch(() => {}); setSala(s.id); }} accessibilityRole="radio" accessibilityState={{ selected: elegida }}>
              {i > 0 ? <View style={{ height: 0.5, backgroundColor: colorSistema.separador, marginLeft: 50 }} /> : null}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 52 }}>
                <Icono sf={elegida ? 'checkmark.circle.fill' : 'circle'} respaldo="" tam={22} color={elegida ? t.color.magenta : colorSistema.texto3} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: elegida ? '700' : '500', color: colorSistema.texto }}>{s.sala}</Text>
                  <Text style={{ fontSize: 12, color: s.faltan ? t.color.avisoTexto : t.color.exitoTexto }}>
                    {textoFaltan(s)}
                  </Text>
                </View>
              </View>
            </Presionable>
          );
        })}
      </Tarjeta>

      {/* Cómo pagas. */}
      {sinCuenta ? null : <>
      <Seccion texto="Cómo pagas" />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {enLineaLista ? <Opcion sf="creditcard.fill" titulo="En línea ahora" detalle={conReceta ? 'Después de revisar tu receta' : faltan ? 'No disponible: falta existencia' : 'Tarjeta Visa o Mastercard'}
          elegida={pagoReal === 'en_linea'} deshabilitada={faltan > 0 || conReceta} alTocar={() => setPago('en_linea')} /> : null}
        <Opcion sf="banknote.fill" titulo={aDomicilio ? 'Al recibir' : 'Al retirar'} detalle={aDomicilio ? 'Efectivo al entregarte' : 'Efectivo o tarjeta en caja'} elegida={pagoReal === 'al_retirar'} alTocar={() => setPago('al_retirar')} />
      </View>
      {faltan ? (
        <Texto nivel={2} estilo={{ fontSize: 13, marginHorizontal: 4 }}>
          A esta sucursal no le alcanza para {faltan === 1 ? '1 producto' : `${faltan} productos`} de tu pedido: la sucursal te confirma antes de cobrar.{enLineaLista ? ' Si prefieres pagar ahora, elige una sucursal que tenga todo.' : ''}
        </Texto>
      ) : null}

      </>}

      {/* Sin cuenta se paga en línea: con todo en la sucursal elegida. */}
      {sinCuenta && faltan ? (
        <Texto nivel={2} estilo={{ fontSize: 13, marginHorizontal: 4 }}>
          A esta sucursal no le alcanza para {faltan === 1 ? '1 producto' : `${faltan} productos`} de tu pedido. Elige una sucursal que tenga todo.
        </Texto>
      ) : null}

      {sinCuenta && salas != null && !pagoInvitado ? (
        <Texto nivel={2} estilo={{ fontSize: 13, marginHorizontal: 4 }}>Por ahora no se puede comprar sin cuenta. Regístrate para reservar y pagar al retirar.</Texto>
      ) : null}
      {sinCuenta && conRegistro.length ? (
        <Texto nivel={2} estilo={{ fontSize: 13, marginHorizontal: 4 }}>
          {conRegistro.length === 1 ? 'Un producto de tu carrito no se vende sin cuenta. Regístrate para comprarlo, o quítalo.' : `${conRegistro.length} productos de tu carrito no se venden sin cuenta. Regístrate para comprarlos, o quítalos.`}
        </Texto>
      ) : null}
      {sinCuenta && conReceta ? (
        <Texto nivel={2} estilo={{ fontSize: 13, marginHorizontal: 4 }}>Tu carrito lleva un producto bajo receta. Regístrate para reservarlo, o quítalo.</Texto>
      ) : null}

      {/* Qué documento quieres. */}
      {sinCuenta ? null : <>
      <Seccion texto="Comprobante" />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Opcion sf="doc.text.fill" titulo="Consumidor final" detalle="Factura normal" elegida={documento === 'consumidor_final'} alTocar={() => setDocumento('consumidor_final')} />
        <Opcion sf="building.2.fill" titulo="Crédito fiscal" detalle="Para tu negocio (CCF)" elegida={documento === 'credito_fiscal'} alTocar={() => setDocumento('credito_fiscal')} />
      </View>
      {documento === 'credito_fiscal' ? (
        <Tarjeta estilo={{ gap: 10 }}>
          {!fiscales ? <ActivityIndicator /> : !editarFiscales ? (
            <>
              <Text style={{ fontSize: 15, fontWeight: '700', color: colorSistema.texto }}>{f.nombre}</Text>
              <Texto nivel={2} estilo={{ fontSize: 14 }}>NIT {f.nit} · NRC {f.nrc}</Texto>
              <Texto nivel={2} estilo={{ fontSize: 14 }}>{f.giro}</Texto>
              <Texto nivel={3} estilo={{ fontSize: 13 }}>{f.direccion}</Texto>
              <Presionable onPress={() => setEditarFiscales(true)} accessibilityRole="button" style={{ minHeight: 40, justifyContent: 'center' }}>
                <Text style={{ fontSize: 14, fontWeight: '700', color: colorSistema.texto }}>Usar otros datos</Text>
              </Presionable>
            </>
          ) : (
            <>
              <Texto nivel={2} estilo={{ fontSize: 13 }}>
                {fiscales.completos ? 'Escribe los datos del contribuyente.' : 'Faltan datos del crédito fiscal. Escríbelos como aparecen en tu tarjeta de IVA:'}
              </Texto>
              <Campo etiqueta="Nombre o razón social" valor={f.nombre} alCambiar={(v) => setF((x) => ({ ...x, nombre: v }))} />
              <Campo etiqueta="NIT" valor={f.nit} teclado="number-pad" alCambiar={(v) => setF((x) => ({ ...x, nit: nitEscrito(v) }))} />
              <Campo etiqueta="NRC" valor={f.nrc} teclado="number-pad" alCambiar={(v) => setF((x) => ({ ...x, nrc: nrcEscrito(v) }))} />
              <Campo etiqueta="Actividad económica (giro)" valor={f.giro} alCambiar={(v) => setF((x) => ({ ...x, giro: v }))} />
              <Campo etiqueta="Dirección" valor={f.direccion} alCambiar={(v) => setF((x) => ({ ...x, direccion: v }))} multilinea />
              {problemaFiscal ? <Text style={{ fontSize: 13, color: t.color.avisoTexto }}>{problemaFiscal}</Text>
                : <Text style={{ fontSize: 13, color: t.color.exitoTexto }}>✓ Datos completos</Text>}
            </>
          )}
        </Tarjeta>
      ) : null}
      </>}

      <Tarjeta estilo={{ gap: 6 }}>
        {/* Sin cuenta se paga el precio normal: tacharlo diría que hay un descuento. */}
        {sinCuenta ? null : <Fila etiqueta="Precio normal" valor={dolares(normal)} tachado />}
        {normal - subtotal >= 0.01 ? <Fila etiqueta="Ahorro con tu tarjeta de Puntos Salud" valor={`−${dolares(normal - subtotal)}`} color={t.color.verdeTexto} /> : null}
        {aDomicilio ? <Fila etiqueta="Envío a domicilio" valor={envio ? dolares(envio) : 'Gratis'} /> : null}
        {!sinCuenta || aDomicilio || normal - subtotal >= 0.01 ? <View style={{ height: 0.5, backgroundColor: colorSistema.separador, marginVertical: 4 }} /> : null}
        <Fila etiqueta="Total" valor={dolares(total)} grande />
        <Texto nivel={3} estilo={{ fontSize: 12 }}>{sinCuenta ? 'El precio se confirma al reservar. La sucursal recibe tu pedido cuando pagas.' : 'El precio se confirma al reservar. La sucursal recibe tu pedido al instante y te avisamos cuando esté listo.'}</Texto>
      </Tarjeta>

      {conReceta && !sinCuenta ? <RecetaFoto foto={fotoReceta} alCambiar={setFotoReceta}
        productos={items.filter((x) => x.receta || recetaIds.has(x.id)).map((x) => ({ nombre: nombreProducto(x.nombre), unidades: x.cantidad * (Number(x.factor) || 1) }))} /> : null}

      {/* Sin existencias no se sabe qué le falta a la sala elegida (2026-11-04):
          con `salas` en null, `faltan` daba 0 y el botón ofrecía «Pagar» un
          pedido que quizá la sala no tenía. Se espera a saberlo y se dice. */}
      {salas == null ? (
        <Texto nivel={3} estilo={{ fontSize: 13, textAlign: 'center' }}>
          {errorSalas ? 'Para enviar el pedido necesitamos revisar en qué sucursales hay. Toca «Reintentar» arriba.' : 'Revisando en qué sucursales hay…'}
        </Texto>
      ) : null}
      <Boton alTocar={() => reservar()} cargando={enviando} deshabilitado={!sala || salas == null || !!problemaFiscal || faltaDireccion || (conReceta && !fotoReceta?.uri) || (sinCuenta && (faltan > 0 || conReceta || !!conRegistro.length || !pagoInvitado))}>
        {sinCuenta ? `Reservar y pagar${conRegistro.length ? '' : ` ${dolares(total)}`}` : conReceta ? 'Enviar para revisión' : faltan ? 'Enviar para confirmar' : pagoReal === 'en_linea' ? `Pagar ${dolares(total)}` : aDomicilio ? 'Pedir · pagar al recibir' : 'Reservar · pagar al retirar'}
      </Boton>
      {/* «Seguir comprando si quiero agregar más» (2026-11-03): a la Tienda, con
          el carrito tal cual. */}
      <Boton tipo="secundario" alTocar={() => navegar('/catalogo')}>Seguir comprando</Boton>

      <Modal visible={!!terminos} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setTerminos(null)}>
        <Terminos terminos={terminos} resumen={{
          total, sala: salas?.find((s) => s.id === sala)?.sala, pago: pagoReal, domicilio: aDomicilio, receta: conReceta, porConfirmar: faltan > 0,
        }} alAceptar={async () => {
          await SecureStore.setItemAsync(CLAVE_TERMINOS, terminos.version).catch(() => {});
          enviar(terminos.version);
        }} alCerrar={() => setTerminos(null)} />
      </Modal>
    </Pantalla>
  );
}

// Qué le falta a una sucursal (2026-10-15): lo que no tiene, o lo que tiene
// pero no alcanza para la cantidad pedida («tiene 1 de las 3 que pides»).
function textoFaltan(s) {
  if (!s.faltan) return 'Tiene todo';
  if (!s.sin.length && s.cortos.length === 1) {
    const c = s.cortos[0];
    return `${nombreProducto(c.x.nombre)}: ${c.e.texto.charAt(0).toLowerCase()}${c.e.texto.slice(1)}`;
  }
  if (!s.sin.length) return `No le alcanza para ${s.cortos.length} productos: puede tardar más`;
  return `Le ${s.faltan === 1 ? 'falta 1 producto' : `faltan ${s.faltan} productos`}: puede tardar más`;
}

// «Tus reservas» (2026-10-09): cuántas hay abiertas, cuántas listas para
// retirar y un toque para verlas. Un pedido del carrito cuenta como una.
function TusReservas({ resumen }) {
  const t = useTema();
  const { total, listas, productos } = resumenDeReservas(resumen);
  if (!total) return null;
  const enCurso = total - listas;
  const nombres = [...new Set(productos.map((x) => nombreProducto(x.producto_nombre ?? '')).filter(Boolean))];
  const titulo = listas
    ? `${listas === 1 ? '1 reserva lista' : `${listas} reservas listas`} para retirar`
    : `${total === 1 ? '1 reserva' : `${total} reservas`} en preparación`;
  const detalle = listas && enCurso ? `y ${enCurso === 1 ? '1 más' : `${enCurso} más`} en preparación` : null;
  return (
    <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); navegar('/reservas'); }} accessibilityRole="button"
      accessibilityLabel={`Tus reservas: ${titulo}${detalle ? `, ${detalle}` : ''}. Ver mis reservas`}
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <Tarjeta tono={listas ? t.color.verde : undefined} estilo={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
          backgroundColor: listas ? suave(t.color.verde, 0.25) : suave(t.color.magenta, t.oscuro ? 0.24 : 0.12) }}>
          <Icono sf={listas ? 'bag.fill' : 'clock.fill'} respaldo="•" tam={20} color={listas ? t.color.verdeTexto : t.color.magentaTexto} />
          <View style={{ position: 'absolute', top: -6, right: -6, minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 5,
            alignItems: 'center', justifyContent: 'center', backgroundColor: listas ? '#34C759' : t.color.magenta }}>
            <Text maxFontSizeMultiplier={1.2} style={{ fontSize: 12, fontWeight: '900', color: '#FFFFFF', fontVariant: ['tabular-nums'] }}>{total}</Text>
          </View>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 12, fontWeight: '800', letterSpacing: 0.5, color: colorSistema.texto3 }}>TUS RESERVAS</Text>
          <Text style={{ fontSize: 16, fontWeight: '800', color: listas ? t.color.verdeTexto : colorSistema.texto }}>{titulo}</Text>
          {detalle ? <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{detalle}</Text> : null}
          {nombres.length ? (
            <Text style={{ fontSize: 13, color: colorSistema.texto3 }}>
              {nombres.slice(0, 2).join(' · ')}{nombres.length > 2 ? ` y ${nombres.length - 2} más` : ''}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Text style={{ fontSize: 14, fontWeight: '700', color: t.color.magentaTexto }}>Ver</Text>
          <Icono sf="chevron.right" respaldo="›" tam={13} color={colorSistema.texto3} />
        </View>
      </Tarjeta>
    </Presionable>
  );
}

function Fila({ etiqueta, valor, tachado, grande, color }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
      <Text style={{ flexShrink: 1, paddingRight: 12, fontSize: grande ? 17 : 15, fontWeight: grande ? '800' : '500', color: colorSistema.texto2 }}>{etiqueta}</Text>
      <Text style={{ fontSize: grande ? 24 : 15, fontWeight: grande ? '900' : '600', color: color ?? colorSistema.texto,
        textDecorationLine: tachado ? 'line-through' : 'none', fontVariant: ['tabular-nums'] }}>{valor}</Text>
    </View>
  );
}

function Contador({ valor, alCambiar }) {
  const t = useTema();
  const boton = (sf, n, habilitado) => (
    <Presionable onPress={() => { if (!habilitado) return; Haptics.selectionAsync().catch(() => {}); alCambiar(n); }} disabled={!habilitado}
      accessibilityRole="button" accessibilityLabel={sf === 'minus' ? 'Menos' : 'Más'} hitSlop={6}
      style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', opacity: habilitado ? 1 : 0.35,
        backgroundColor: t.oscuro ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.06)' }}>
      <Icono sf={sf} respaldo={sf === 'minus' ? '−' : '+'} tam={13} color={colorSistema.texto} />
    </Presionable>
  );
  // Para VoiceOver/TalkBack es UN control ajustable (2026-10-15): se desliza
  // arriba/abajo para sumar o restar y anuncia «Cantidad, 2», en vez de tres
  // elementos sueltos.
  const ajustar = (e) => {
    const a = e.nativeEvent.actionName;
    if (a === 'increment' && valor < MAX_UNIDADES) alCambiar(valor + 1);
    else if (a === 'decrement' && valor > 1) alCambiar(valor - 1);
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
      accessible accessibilityRole="adjustable" accessibilityLabel="Cantidad"
      accessibilityValue={{ min: 1, max: MAX_UNIDADES, now: valor, text: `${valor}` }}
      accessibilityActions={[{ name: 'increment', label: 'Más' }, { name: 'decrement', label: 'Menos' }]}
      onAccessibilityAction={ajustar}>
      {boton('minus', valor - 1, valor > 1)}
      <Text style={{ fontSize: 16, fontWeight: '800', color: colorSistema.texto, minWidth: 16, textAlign: 'center', fontVariant: ['tabular-nums'] }}>{valor}</Text>
      {boton('plus', valor + 1, valor < MAX_UNIDADES)}
    </View>
  );
}

// Las condiciones antes de enviar (2026-11-03): un resumen del pedido y lo
// importante; los 14 puntos, detrás de «Ver todas las condiciones»
// (componentes/CondicionesReserva). La aceptación sigue siendo por versión.
function Terminos({ terminos, resumen, alAceptar, alCerrar }) {
  if (!terminos) return null;
  return (
    <View style={{ flex: 1, backgroundColor: colorSistema.fondo /* el token, no un hex (2026-11-04) */ }}>
      <AireArriba />
      <CondicionesReserva terminos={terminos} resumen={resumen} alCerrar={alCerrar}>
        <Boton alTocar={alAceptar}>{resumen?.pago === 'en_linea' && !resumen?.receta && !resumen?.porConfirmar ? `Aceptar y pagar ${dolares(resumen.total)}` : 'Aceptar y reservar'}</Boton>
      </CondicionesReserva>
    </View>
  );
}

// El rótulo de sección de componentes/ui (2026-10-13).
function Seccion({ texto }) {
  return <SeccionUi estilo={{ marginTop: 6 }}>{texto}</SeccionUi>;
}

// Una opción elegible en tarjeta: ícono, título y una línea.
function Opcion({ sf, titulo, detalle, elegida, alTocar, deshabilitada = false }) {
  const t = useTema();
  return (
    <Presionable onPress={() => { if (deshabilitada) return; Haptics.selectionAsync().catch(() => {}); alTocar(); }} disabled={deshabilitada}
      accessibilityRole="radio" accessibilityState={{ selected: elegida, disabled: deshabilitada }}
      style={({ pressed }) => ({ flex: 1, borderRadius: 20, padding: 14, gap: 8, borderWidth: 2, opacity: deshabilitada ? 0.45 : 1,
        borderColor: elegida ? t.color.magenta : 'transparent',
        backgroundColor: elegida ? suave(t.color.magenta, t.oscuro ? 0.18 : 0.08) : (t.oscuro ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.8)'),
        transform: [{ scale: pressed ? 0.97 : 1 }] })}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Icono sf={sf} respaldo="" tam={20} color={elegida ? t.color.magentaTexto : colorSistema.texto2} />
        <Icono sf={elegida ? 'checkmark.circle.fill' : 'circle'} respaldo="" tam={18} color={elegida ? t.color.magenta : colorSistema.texto3} />
      </View>
      <Text style={{ fontSize: 15, fontWeight: '800', color: colorSistema.texto }}>{titulo}</Text>
      <Text style={{ fontSize: 12, color: colorSistema.texto2 }}>{detalle}</Text>
    </Presionable>
  );
}

function Campo({ etiqueta, valor, alCambiar, teclado, multilinea }) {
  const t = useTema();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: 12, fontWeight: '600', color: colorSistema.texto3 }}>{etiqueta}</Text>
      <TextInput value={valor} onChangeText={alCambiar} keyboardType={teclado ?? 'default'} multiline={!!multilinea}
        autoCorrect={false} autoCapitalize={teclado ? 'none' : 'characters'}
        style={{ fontSize: 16, color: colorSistema.texto, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, minHeight: multilinea ? 64 : 44,
          backgroundColor: t.oscuro ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)' }} />
    </View>
  );
}

// «Quitaste … · Deshacer» (2026-11-11): al quitar un producto (con la X o
// deslizando), 5 s para devolverlo con su cantidad y en su lugar.
function AvisoQuitado() {
  const t = useTema();
  const ins = useSafeAreaInsets();
  const q = useCarrito((s) => s.quitado);
  useEffect(() => {
    if (!q) return undefined;
    const id = setTimeout(() => useCarrito.getState().soltarQuitado(), 5000);
    return () => clearTimeout(id);
  }, [q]);
  if (!q) return null;
  return (
    <Animated.View key={q.en} entering={FadeInDown.duration(240)} exiting={FadeOutDown.duration(160)} accessibilityLiveRegion="polite"
      style={{ position: 'absolute', left: 16, right: 16, bottom: Platform.OS === 'ios' ? 104 : 24, ...posAvisoWeb(ins), flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56,
        paddingLeft: 14, paddingRight: 6, borderRadius: 18, backgroundColor: t.oscuro ? '#2A2630' : '#1F1B24',
        shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 8 }}>
      <Icono sf="trash.fill" respaldo="✕" tam={17} color="rgba(255,255,255,0.75)" />
      <Text style={{ flex: 1, fontSize: 14, fontWeight: '700', lineHeight: 18, color: '#FFFFFF' }} numberOfLines={2}>Quitaste {nombreProducto(q.item.nombre)}</Text>
      <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); useCarrito.getState().deshacer(); }} accessibilityRole="button" accessibilityLabel="Deshacer"
        style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 }}>
        <Text style={{ fontSize: 14, fontWeight: '800', color: t.color.verde }}>Deshacer</Text>
      </Presionable>
    </Animated.View>
  );
}
