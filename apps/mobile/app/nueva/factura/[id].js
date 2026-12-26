// Nueva solicitud de facturación — paso 2: la factura elegida, con sus
// productos, y qué se quiere pedir. Las mismas cuatro opciones del portal:
//
//   · Anular             — sólo si la sala tiene una CAJA ABIERTA ahora
//                          (`salaConCajaAbierta`, la misma función que el
//                          trigger y la Edge Function). Con duda, no se ofrece.
//   · Forma de pago, vendedor, cliente.
//
// Y, sin solicitud, el documento electrónico para el cliente que lo pide
// (`DocumentoParaCliente`, como el portal desde el 2026-10-19).
//
// Una factura anulada (`esAnulada`: NULA o invalidada en Hacienda) no se toca.
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../../../componentes/Tocable';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useStaffStore } from '@nucleo/store/staffStore';
import { fetchInvoiceItemsForInvoice } from '@nucleo/data/facturacion';
import { salaConCajaAbierta } from '@nucleo/data/cortes';
import { esAnulada, estadoDeLaCaja, MOTIVO_SIN_ANULAR, ROTULO_PAGO } from '@nucleo/utils/solicitudFacturacion';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { Aviso, BotonGrande, Dato, Seccion, PantallaSinDato } from '../../../componentes/formulario/Piezas';
import { facturaElegida } from '../../../componentes/formulario/facturaElegida';
import { Chip } from '../../../componentes/inicio/Widget';
import Vidrio from '../../../componentes/Vidrio';
import { BARRA_NATIVA } from '../../../componentes/PilaDePestana';
import { colorSistema } from '../../../componentes/Formulario';
import { MARCA } from '../../../componentes/inicio/marca';
import DocumentoParaCliente from '../../../componentes/ventas/DocumentoParaCliente';
import { MAYUSCULAS } from '../../../tema/mayusculas';

function Opcion({ icono, color, titulo, detalle, deshabilitada, onPress }) {
  return (
    <Pressable disabled={deshabilitada} onPress={() => { Haptics.selectionAsync().catch(() => {}); onPress(); }}
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }], opacity: deshabilitada ? 0.45 : 1 })}>
      <Vidrio radio={20} interactivo={!deshabilitada}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 13 }}>
          <Chip icono={icono} color={color} tamano={34} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{titulo}</Text>
            {detalle ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }} numberOfLines={2}>{detalle}</Text> : null}
          </View>
          {!deshabilitada ? <Text style={{ color: colorSistema.texto2, fontSize: 20, fontWeight: '300' }}>›</Text> : null}
        </View>
      </Vidrio>
    </Pressable>
  );
}

export default function Factura() {
  const { id } = useLocalSearchParams();
  const inv = facturaElegida(id);
  const empleados = useStaffStore((s) => s.employees);
  const [items, setItems] = useState(null);
  const [sinLeer, setSinLeer] = useState(false);
  const [vuelta, setVuelta] = useState(0);
  const [caja, setCaja] = useState('cargando');

  useEffect(() => {
    if (!inv) return;
    salaConCajaAbierta(inv._sala?.id ?? inv.branch_id).then(setCaja);
  }, [inv]);
  useEffect(() => {
    if (!inv) return undefined;
    let vivo = true;
    fetchInvoiceItemsForInvoice(inv.id).then(({ data, error }) => {
      if (!vivo) return;
      if (error) mensajeAmigable(error); // avisa a Soporte
      setSinLeer(!!error);
      setItems(data || []);
    });
    return () => { vivo = false; };
  }, [inv, vuelta]);

  const vendedor = useMemo(() => (empleados || []).find((e) => String(e.code) === String(inv?.cod_vendedor)), [empleados, inv]);

  if (!inv) {
    return <PantallaSinDato titulo="Factura" texto="Vuelve a elegir la factura." />;
  }
  const anulada = esAnulada(inv);
  const estadoCaja = estadoDeLaCaja(caja);
  const ir = (accion) => router.push({ pathname: '/nueva/cambio', params: { id: String(inv.id), accion } });

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: inv.correlativo }} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic">
        <Seccion>
          <Dato primero rotulo="Total" valor={formatMoney(inv.total)} fuerte />
          <Dato rotulo="Documento" valor={inv.tipo_documento} />
          <Dato rotulo="Fecha" valor={fechaTexto(String(inv.fecha).slice(0, 10))} />
          <Dato rotulo="Cliente" valor={inv.cliente || 'Consumidor final'} />
          <Dato rotulo="Forma de pago" valor={ROTULO_PAGO[String(inv.tipo_pago || '').toLowerCase()] ?? inv.tipo_pago} />
          <Dato rotulo="Vendedor" valor={vendedor ? shortEmployeeName(vendedor) : (inv.cod_vendedor ? `#${inv.cod_vendedor}` : '—')} />
        </Seccion>

        <Seccion titulo="Productos">
          {items === null ? <Text style={{ color: colorSistema.texto2 }}>Cargando…</Text> : sinLeer ? (
            <>
              <Aviso tono="freno" texto="No se pudieron cargar los productos de esta venta." />
              <BotonGrande texto="Volver a intentar" borde onPress={() => setVuelta((v) => v + 1)} />
            </>
          ) : items.length ? items.map((it, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 10, paddingTop: i ? 9 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
              <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 14 }} numberOfLines={2}>{it.cantidad} × {it.descripcion}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 14, fontVariant: ['tabular-nums'] }}>{formatMoney(it.total_linea)}</Text>
            </View>
          )) : <Text style={{ color: colorSistema.texto2 }}>Sin detalle.</Text>}
        </Seccion>

        {/* El documento para el cliente que lo pide, sin solicitud (2026-10-19). */}
        {!anulada ? <DocumentoParaCliente invoiceId={inv.id} /> : null}

        {anulada ? <Aviso tono="freno" texto="Esta factura ya está anulada. No se le puede pedir ningún cambio." /> : (
          <View style={{ gap: 10 }}>
            <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600', textTransform: MAYUSCULAS, letterSpacing: 0.4, marginLeft: 16 }}>¿Qué necesitas?</Text>
            <Opcion icono="Ban" color={MARCA.rojo} titulo="Anular la factura" deshabilitada={estadoCaja !== 'abierta'}
              detalle={estadoCaja !== 'abierta' ? MOTIVO_SIN_ANULAR[estadoCaja] : 'Devuelve la venta. Lo aprueba un supervisor o administrador'} onPress={() => ir('anular')} />
            <Opcion icono="CreditCard" color={MARCA.azulClaro} titulo="Cambiar la forma de pago"
              detalle={`Actual: ${ROTULO_PAGO[String(inv.tipo_pago || '').toLowerCase()] || inv.tipo_pago || '—'}`} onPress={() => ir('pago')} />
            <Opcion icono="UserCog" color={MARCA.violeta} titulo="Cambiar el vendedor"
              detalle={vendedor ? `Actual: ${shortEmployeeName(vendedor)}` : `Vendedor: #${inv.cod_vendedor || '—'}`} onPress={() => ir('vendedor')} />
            <Opcion icono="Contact" color={MARCA.verde} titulo="Cambiar el cliente"
              detalle={`Actual: ${inv.cliente || 'Sin nombre'}`} onPress={() => ir('cliente')} />
          </View>
        )}
      </ScrollView>
    </>
  );
}
