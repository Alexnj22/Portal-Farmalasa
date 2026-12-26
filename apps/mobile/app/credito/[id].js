// La ficha de un crédito, NATIVA — la `FichaDelCredito` del portal: cuánto
// debe y cuánto lleva pagado, cuándo compró, quién vendió, lo que se llevó y
// sus abonos. Los abonos se leen del sistema de la caja (es donde están TODOS,
// también los cobrados allá) y se casan con los del portal, que sabe quién
// cobró (`abonosDelCredito`, del núcleo). Sólo lectura: el historial de la caja
// se PIDE, no se escribe.
//
// «Recibir un pago» abre el cobro nativo (`cobrar-credito`). Con el permiso de
// abonar, cada abono que la caja deja borrar lleva «Corregir»: abre la
// solicitud de corrección (`credito/corregir`), como el lápiz del portal.
// Un abono que el cliente pagó solo desde su app con tarjeta (Wompi,
// 2026-10-20) dice «pagado por el cliente en la app» en vez de quién cobró.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../../componentes/Tocable';
import Refrescar from '../../componentes/Refrescar';
import * as Haptics from 'expo-haptics';
import { guardar } from '../../componentes/comercial/elegido';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { cerrarReposicion, fetchAbonosPorReponer, fetchCreditoDetalle, fetchHistorialDelOrigen, pagadoEnLaApp } from '@nucleo/data/creditos';
import { abonosDelCredito, AVISO_PAGADO_SIN_LEER, avisoDeReposicion, avisoDeYaPagado, candidatosDeReposicion, pagadoPct, tituloDeDias } from '@nucleo/utils/cartera';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto } from '@nucleo/utils/fecha';
import { hora12 } from '@nucleo/utils/hora';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Dato, Opciones, Seccion } from '../../componentes/formulario/Piezas';
import { Pildora } from '../../componentes/avisos/Piezas';
import Avatar from '../../componentes/Avatar';
import Vidrio from '../../componentes/Vidrio';
import { MARCA } from '../../componentes/inicio/marca';
import { colorDeEdad } from '../../componentes/creditos/edad';

const fecha = (f) => (f ? fechaTexto(String(f).slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

// Cerrar a mano una «Corrección a medias» — el `CerrarReposicion` del portal
// (2026-12-17). Se elige el abono de la caja que la repuso, u «otra forma», y
// la nota va siempre. El servidor (`cerrar_reposicion`) lo comprueba todo.
const OTRA_FORMA = 'otra-forma';
function CerrarReposicion({ pendiente, delOrigen, delPortal, onCerrada }) {
  const candidatos = useMemo(() => candidatosDeReposicion(delOrigen, pendiente, delPortal), [delOrigen, pendiente, delPortal]);
  const [abierto, setAbierto] = useState(false);
  const [eleccion, setEleccion] = useState('');
  const [nota, setNota] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const notaLista = nota.trim().length >= 10;
  const opciones = [
    ...candidatos.map((a) => ({
      id: String(a.erp_id), label: `Abono n.º ${a.erp_id}`,
      detalle: [`${fecha(a.fecha)}${a.hora ? `, ${hora12(a.hora) || a.hora}` : ''}`, a.documento].filter(Boolean).join(' · '),
    })),
    { id: OTRA_FORMA, label: 'Se resolvió de otra forma', detalle: 'No anota ningún cobro' },
  ];
  const cerrar = async () => {
    if (!eleccion || !notaLista || enviando) return;
    setEnviando(true);
    setError('');
    const r = await cerrarReposicion({ id: pendiente.id, abono: eleccion === OTRA_FORMA ? null : eleccion, nota: nota.trim() });
    setEnviando(false);
    if (!r?.ok) { setError(typeof r?.error === 'string' ? r.error : mensajeAmigable(r?.error)); return; }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    onCerrada();
  };
  if (!abierto) return <BotonGrande borde texto="Ya se repuso: cerrar" onPress={() => setAbierto(true)} />;
  return (
    <View style={{ gap: 12 }}>
      <Seccion titulo={`¿Con qué abono se repuso ${formatMoney(pendiente.monto)}?`}
        pie={candidatos.length ? null : 'No hay abonos de ese monto y forma en la caja.'}>
        <Opciones opciones={opciones} valor={eleccion} onCambiar={setEleccion} />
      </Seccion>
      <Seccion titulo="Nota" pie={nota.trim().length > 0 && !notaLista ? 'Escribe al menos 10 letras.' : null}>
        <Campo value={nota} onChangeText={setNota} accessibilityLabel="Nota"
          placeholder="Cómo sabes que es ése: quién lo abonó, cuándo, con qué comprobante" />
      </Seccion>
      {error ? <Aviso tono="freno" texto={error} /> : null}
      <BotonGrande texto={enviando ? 'Cerrando…' : 'Cerrar la corrección'} deshabilitado={!eleccion || !notaLista || enviando} onPress={cerrar} />
      <BotonGrande borde texto="Cancelar" deshabilitado={enviando} onPress={() => { setAbierto(false); setError(''); }} />
    </View>
  );
}

export default function Credito() {
  const p = useLocalSearchParams();
  const { hasPermission } = useAuth();
  const empleados = useStaffStore((s) => s.employees);
  const porId = useMemo(() => new Map((empleados || []).map((e) => [String(e.id), e])), [empleados]);
  const puedeAbonar = hasPermission('cuentas_por_cobrar', 'can_edit');
  const puedeCerrarReposicion = hasPermission('requests_cuentas_por_cobrar', 'can_approve');
  const [datos, setDatos] = useState(undefined);
  const [delOrigen, setDelOrigen] = useState(null);
  const [porReponer, setPorReponer] = useState([]);
  const [recargando, setRecargando] = useState(false);

  const cargar = useCallback(async () => {
    const [d, h, pr] = await Promise.all([
      fetchCreditoDetalle(p.id),
      fetchHistorialDelOrigen({ sala: Number(p.sala), credito: p.credito }),
      fetchAbonosPorReponer({ sala: Number(p.sala), credito: p.credito }),
    ]);
    setPorReponer(pr?.error ? [] : pr.data);
    setDatos(d?.error ? null : d);
    setDelOrigen(h?.error || !h?.ok ? null : (h.abonos || []));
  }, [p.id, p.sala, p.credito]);
  useEffect(() => { cargar(); }, [cargar]);

  const c = datos?.credito;
  const compra = datos?.compra || [];
  const abonos = useMemo(() => abonosDelCredito(delOrigen, datos?.abonos || []), [delOrigen, datos]);
  const saldo = Number(c?.saldo ?? p.saldo) || 0;
  const total = Number(c?.total ?? p.total) || 0;
  const dias = p.dias === '' ? null : Number(p.dias);
  const vendedor = c?.vendedor_id ? porId.get(String(c.vendedor_id)) : null;

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Crédito' }} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        {datos?.pagadoSinLeer ? (
          <>
            <Aviso tono="cuidado" texto={AVISO_PAGADO_SIN_LEER} />
            <BotonGrande borde texto="Volver a intentar" onPress={cargar} />
          </>
        ) : null}
        <Vidrio radio={20}>
          <View style={{ padding: 18, gap: 8 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '800' }}>{p.cliente}</Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{[c?.sala, p.documento].filter(Boolean).join(' · ')}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 4 }}>
              <Text style={{ color: saldo > 0.004 ? colorSistema.texto : MARCA.verde, fontSize: 36, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(saldo)}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{saldo > 0.004 ? 'debe' : 'pagado'}</Text>
            </View>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: colorSistema.separador, overflow: 'hidden' }}>
              <View style={{ width: `${pagadoPct({ saldo, total })}%`, height: 6, backgroundColor: MARCA.verde }} />
            </View>
            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${formatMoney(Math.max(0, total - saldo))} pagados de ${formatMoney(total)}`}</Text>
            {avisoDeYaPagado(c) ? <Text style={{ color: MARCA.verde, fontSize: 14, fontWeight: '600' }}>{avisoDeYaPagado(c)}</Text> : null}
            {saldo > 0.004 && dias != null ? (
              <View style={{ flexDirection: 'row' }}>
                <Pildora texto={`${dias} día${dias === 1 ? '' : 's'} · ${tituloDeDias(dias, saldo)}`} color={colorDeEdad(dias, saldo)} />
              </View>
            ) : null}
          </View>
        </Vidrio>

        {datos === null ? <Aviso tono="freno" texto="No se pudo abrir el crédito." /> : null}
        {/* Una corrección que borró el abono y el nuevo no entró: se reintenta solo. */}
        {porReponer.map((x) => {
          const aviso = avisoDeReposicion(x, puedeCerrarReposicion);
          return (
            <View key={x.id} style={{ gap: 10 }}>
              <Aviso tono="cuidado" texto={`Corrección a medias: falta reponer un abono de ${formatMoney(x.monto)} (${x.forma}). ${aviso.texto}`} />
              {puedeCerrarReposicion && aviso.cerrable ? <CerrarReposicion pendiente={x} delOrigen={delOrigen} delPortal={datos?.abonos} onCerrada={cargar} /> : null}
            </View>
          );
        })}
        {c ? (
          <Seccion titulo="El crédito">
            <Dato primero rotulo="Compró el" valor={fecha(c.fecha)} />
            <Dato rotulo="Último abono" valor={c.ultimo_abono_el ? fecha(c.ultimo_abono_el) : 'ninguno desde el portal'} />
            <Dato rotulo="Documento" valor={`${c.tipo_doc || ''} ${p.documento || ''}`.trim()} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 9, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
              <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 15 }}>Vendió</Text>
              {c.vendedor ? <Avatar empleado={vendedor ?? { name: c.vendedor }} tamano={28} /> : null}
              <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '500' }}>{vendedor ? shortEmployeeName(vendedor) : (c.vendedor || 'sin registrar')}</Text>
            </View>
          </Seccion>
        ) : null}

        {datos ? (
          <Seccion titulo={`Lo que se llevó${compra.length ? ` · ${compra.length}` : ''}`}>
            {compra.length ? compra.map((r, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: 10, paddingTop: i ? 9 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{r.descripcion}</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${Number(r.cantidad)} × ${formatMoney(r.precio_unitario)}${r.presentacion ? ` · ${r.presentacion}` : ''}`}</Text>
                </View>
                <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatMoney(r.total_linea)}</Text>
              </View>
            )) : <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>No se encontraron los productos de esta compra.</Text>}
          </Seccion>
        ) : null}

        {datos ? (
          <Seccion titulo={`Abonos${abonos.length ? ` · ${abonos.length}` : ''}`}>
            {abonos.length ? abonos.map((a, i) => (
              <View key={a.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: i ? 9 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                {a.abonado_por && !pagadoEnLaApp(a) ? <Avatar empleado={porId.get(String(a.abonado_por)) ?? { name: a.cobrado_por }} tamano={28} /> : null}
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatMoney(a.monto)}</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                    {[`${fecha(a.fecha)}${a.hora ? `, ${hora12(a.hora) || a.hora}` : ''}`, pagadoEnLaApp(a) ? 'pagado por el cliente en la app' : (a.cobrado_por || 'cobrado en la caja'), a.forma, a.documento].filter(Boolean).join(' · ')}
                  </Text>
                  {a.detalle ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{a.detalle}</Text> : null}
                  {pagadoEnLaApp(a) ? <View style={{ flexDirection: 'row', marginTop: 3 }}><Pildora texto="Pagado en la app" color={MARCA.azulClaro} /></View> : null}
                  {a.saldo_despues != null ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{`quedó ${formatMoney(a.saldo_despues)}`}</Text> : null}
                </View>
                {puedeAbonar && a.erp_id_borrable ? (
                  <Pressable hitSlop={8} accessibilityLabel="Pedir que se corrija o se anule"
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      guardar('abono-a-corregir', { abono: a, credito: { branch_id: Number(p.sala), credito: p.credito, cliente: p.cliente } });
                      router.push('/credito/corregir');
                    }}
                    style={({ pressed }) => ({ minHeight: 32, paddingHorizontal: 12, borderRadius: 999, justifyContent: 'center', backgroundColor: `${MARCA.azulClaro}2E`, opacity: pressed ? 0.7 : 1 })}>
                    <Text style={{ color: MARCA.azulClaro, fontSize: 13, fontWeight: '700' }}>Corregir</Text>
                  </Pressable>
                ) : null}
              </View>
            )) : (
              <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>
                {delOrigen ? 'Todavía no se le ha abonado nada.' : 'No se pudo leer el historial de la caja.'}
              </Text>
            )}
          </Seccion>
        ) : null}

        {puedeAbonar && saldo > 0.004 ? (
          p.enAprobacion ? <Aviso tono="cuidado" texto="Ya tiene un cobro esperando aprobación." />
            : <BotonGrande texto="Recibir un pago" color={MARCA.verde}
                onPress={() => router.push({ pathname: '/cobrar-credito', params: {
                  id: p.id, sala: p.sala, credito: p.credito, documento: p.documento, cliente: p.cliente, dias: p.dias,
                  saldo: String(saldo), total: String(total), fecha: c?.fecha ?? p.fecha ?? '',
                } })} />
        ) : null}
      </ScrollView>
    </>
  );
}
