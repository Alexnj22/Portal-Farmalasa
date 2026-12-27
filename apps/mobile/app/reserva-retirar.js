// Retirar lo apartado o encargado, NATIVO (2026-10-20) — gemela de
// `src/components/caja/DialogoRetirar.jsx`. El sistema de la caja factura y
// no acepta pago parcial, así que lo ya pagado se APLICA a la factura:
//   · todo en efectivo (el anticipo y lo que falta) → factura AL CONTADO por
//     el total y el portal hace el vale por el anticipo, que la factura vuelve
//     a contar;
//   · con tarjeta, transferencia o pago en línea de por medio → factura AL
//     CRÉDITO y el anticipo se abona a ese crédito con su comprobante. Lo que
//     falta se cobra en Cuentas por cobrar.
// Sin nada pagado se entrega y se factura como cualquier venta.
// Lo demás del mismo cliente listo y pagado en efectivo (2026-12-26) se puede
// marcar para la misma factura: sale UN vale por la suma.
import { useEffect, useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Indicador from '../componentes/Indicador';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { anotarSalida } from '@nucleo/data/bolsas';
import { aplicarAnticipoACredito } from '@nucleo/data/creditos';
import { entregarApartado, fetchJuntosAlRetirar, fetchParaRetirar } from '@nucleo/data/reservas';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { aplicarDelRetiro, claveDeRetiro, sumaDelRetiro } from '@nucleo/utils/valeDeRetiro';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Dato, Seccion, exigeParametro } from '../componentes/formulario/Piezas';
import Interruptor from '../componentes/Interruptor';
import Segmentos from '../componentes/Segmentos';
import { MARCA } from '../componentes/inicio/marca';
import { fallo, listo, trabajando } from '../componentes/Progreso';
import { MAYUSCULAS } from '../tema/mayusculas';

const RESTO = [{ id: 'efectivo', label: 'Efectivo' }, { id: 'otra', label: 'Tarjeta o transferencia' }];

function RetirarApartado() {
  const { id, tipo, sala } = useLocalSearchParams();
  // `tipo=saldo` (2026-11-21): un saldo a favor apartado se aplica igual que un anticipo.
  const referencia = tipo === 'encargo' ? { encargo_id: Number(id) } : tipo === 'saldo' ? { saldo_uso_id: Number(id) } : { reserva_id: Number(id) };
  const esSaldo = tipo === 'saldo';
  const [v, setV] = useState(null);
  const [error, setError] = useState(null);
  const [resto, setResto] = useState('efectivo');
  const [candidatos, setCandidatos] = useState(null);
  // La preventa ya se facturó y no al crédito (2026-11-23, R-000203): esperar no sirve.
  const [facturaContado, setFacturaContado] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  // Lo demás del cliente: undefined = leyendo, null = no se pudo leer.
  const [juntos, setJuntos] = useState(undefined);
  const [marcados, setMarcados] = useState([]);
  const [vuelta, setVuelta] = useState(0);
  // La caja no contestó: el reintento es del MISMO vale, así que lo marcado ya no cambia.
  const [sinConfirmar, setSinConfirmar] = useState(false);
  const [clave] = useState(() => `app-retiro-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  useEffect(() => {
    let vivo = true;
    fetchParaRetirar(sala, tipo === 'encargo' ? { encargo_id: Number(id) } : tipo === 'saldo' ? { saldo_uso_id: Number(id) } : { reserva_id: Number(id) })
      .then((x) => { if (vivo) setV(x); })
      .catch((e) => { if (vivo) setError(mensajeAmigable(e)); });
    return () => { vivo = false; };
  }, [id, tipo, sala]);

  useEffect(() => {
    let vivo = true;
    if (tipo === 'saldo') return undefined;
    fetchJuntosAlRetirar(sala, tipo === 'encargo' ? { encargo_id: Number(id) } : { reserva_id: Number(id) })
      .then((x) => { if (vivo) setJuntos(x); })
      .catch(() => { if (vivo) setJuntos(null); });
    return () => { vivo = false; };
  }, [id, tipo, sala, vuelta]);

  const pagado = Number(v?.pagado ?? 0);
  const todoEfectivo = v && Number(v.otras_formas) <= 0.004 && Number(v.en_linea) <= 0.004;
  const alContado = pagado > 0 && todoEfectivo && resto === 'efectivo';
  // Bodega lo confirmó más barato de lo que dejó en efectivo (2026-11-21): se le devuelve.
  // Lo marcado va en la misma factura: el vale y las cuentas son por todo.
  const conEste = (juntos ?? []).filter((x) => marcados.includes(claveDeRetiro(x)));
  const suma = sumaDelRetiro(v, conEste);
  const devolver = suma.devolver;
  const sinPago = v && (pagado <= 0.004 || v.prueba || v.aplicado);
  const preguntaResto = todoEfectivo && (esSaldo || suma.saldo > 0.004);
  const deQue = esSaldo ? 'saldo a favor' : 'anticipo';

  const correr = async (texto, fn) => {
    setOcupado(true); trabajando(texto);
    try {
      await fn();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      router.back();
    } catch (e) {
      fallo('No se pudo', mensajeAmigable(e, 'Intenta de nuevo.'));
    } finally {
      setOcupado(false);
    }
  };

  const entregar = () => correr('Entregando…', async () => {
    await entregarApartado(sala, referencia);
    listo('Entregado', `${v.codigo} · ${v.cliente ?? ''}`);
  });

  const hacerVale = () => Alert.alert(`¿Hacer el vale de ${formatMoney(suma.efectivo)}?`,
    `${conEste.length ? `Va por ${suma.codigos}. ` : ''}Primero factura al contado por el total. El vale saca de la caja el ${deQue}, que la factura vuelve a contar.`, [
      { text: 'Volver', style: 'cancel' },
      { text: 'Hacer el vale', onPress: () => correr('Haciendo el vale…', async () => {
        const r = await anotarSalida({ sala, monto: suma.efectivo, concepto: `Aplica anticipo ${v.codigo}`,
          tipo: 'APLICA_ANTICIPO', aplicar: aplicarDelRetiro(referencia, conEste), clave });
        if (r?.error?.sinConfirmar) setSinConfirmar(true);
        if (r?.error || r?.ok === false) throw r.error || new Error('No se pudo hacer el vale.');
        if (r.aviso) fallo('El vale salió, con un pendiente', r.aviso);
        else listo(esSaldo ? 'Saldo aplicado' : 'Retirado', `Vale de ${formatMoney(suma.efectivo)} por el ${deQue} de ${suma.codigos}.${devolver > 0.004 ? ` Devuélvele ${formatMoney(devolver)}.` : ''}`);
      }) },
    ]);

  const buscarCreditos = async () => {
    setOcupado(true);
    try {
      const r = await aplicarAnticipoACredito({ sala, apartado: referencia });
      if (r?.error || r?.ok === false) throw r.error || new Error('No se pudieron leer los créditos.');
      setCandidatos(r.candidatos ?? []);
      setFacturaContado(r.factura_contado ?? null);
    } catch (e) {
      fallo('No se pudieron leer los créditos', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };

  const abonar = (c) => Alert.alert(`¿Abonar ${formatMoney(Number(c.abona ?? pagado))}?`,
    `Al crédito de la factura ${c.numero_doc || c.factura_erp}.${c.productos ? `\n${c.productos}` : ''}`, [
      { text: 'Volver', style: 'cancel' },
      { text: 'Abonar', onPress: () => correr(`Abonando el ${deQue}…`, async () => {
        const r = await aplicarAnticipoACredito({ sala, apartado: referencia, credito: c.credito_erp });
        if (r?.error || r?.ok === false) throw r.error || new Error('No se pudo abonar.');
        const queda = Number(r.saldo_despues ?? 0);
        if (r.aviso) fallo('Abonado, con un pendiente', r.aviso);
        else listo(esSaldo ? 'Saldo aplicado' : 'Retirado', queda > 0.004 ? `Quedan ${formatMoney(queda)} por cobrar en Cuentas por cobrar.` : 'El crédito quedó pagado.');
      }) },
    ]);

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: `${esSaldo ? 'Aplicar saldo' : 'Retirar'}${v?.codigo ? ` ${v.codigo}` : ''}` }} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic">
        {error ? <Aviso tono="freno" texto={error} /> : !v ? <Indicador /> : (
          <>
            {esSaldo ? (
              <Seccion titulo={v.cliente ?? 'Cliente'} pie="Saldo a favor apartado para su factura.">
                <Dato rotulo="Saldo que paga" valor={formatMoney(pagado)} fuerte />
                <Dato rotulo="Salió de" valor={todoEfectivo ? 'Efectivo' : 'Tarjeta o en línea'} />
              </Seccion>
            ) : (
              <Seccion titulo={v.cliente ?? 'Cliente'} pie={v.producto}>
                <Dato rotulo="Total" valor={formatMoney(Number(v.total))} />
                <Dato rotulo="Pagado" valor={formatMoney(pagado)} />
                <Dato rotulo="Falta" valor={formatMoney(Number(v.saldo))} fuerte />
              </Seccion>
            )}
            {!v.listo ? <Aviso tono="cuidado" texto={esSaldo ? 'Ese saldo ya no está apartado.' : 'Todavía no está listo para retirar.'} />
            : esSaldo && v.aplicado ? <Aviso texto="El saldo ya se aplicó a su factura." /> : sinPago ? (
              <>
                <Aviso texto={`${v.aplicado ? 'El anticipo ya se aplicó a su factura.' : 'No tiene nada pagado.'} Factúralo como cualquier venta y márcalo entregado.`} />
                <BotonGrande texto={ocupado ? 'Entregando…' : 'Entregado'} color={MARCA.verde} deshabilitado={ocupado} onPress={entregar} />
              </>
            ) : (
              <>
                {preguntaResto ? (
                  <>
                    <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600', textTransform: MAYUSCULAS, letterSpacing: 0.4, marginLeft: 16 }}>¿Cómo paga lo que falta?</Text>
                    <Segmentos opciones={RESTO} activa={resto} onCambiar={(x) => { setResto(x); setCandidatos(null); }} margen={0} />
                  </>
                ) : null}
                {alContado ? (
                  <>
                    {juntos === null ? (
                      <>
                        <Aviso tono="cuidado" texto={`No se pudo ver si ${v.cliente} tiene algo más listo.`} />
                        <BotonGrande texto="Volver a intentar" borde onPress={() => { setJuntos(undefined); setVuelta((n) => n + 1); }} />
                      </>
                    ) : juntos?.length ? (
                      <Seccion titulo="También tiene listo" pie={conEste.length
                        ? `Un solo vale por ${formatMoney(suma.efectivo)}: ${suma.codigos}.`
                        : 'Pagado en efectivo. Marca lo que va en esta misma factura.'}>
                        {juntos.map((x) => {
                          const k = claveDeRetiro(x);
                          return (
                            <View key={k} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
                              <View style={{ flex: 1 }}>
                                <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{x.codigo} · {x.producto}</Text>
                                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Dejó {formatMoney(Number(x.efectivo))} de {formatMoney(Number(x.total))}</Text>
                              </View>
                              <Interruptor accessibilityLabel={`${x.codigo}, ${x.producto}`} value={marcados.includes(k)} disabled={ocupado || sinConfirmar}
                                onValueChange={(si) => setMarcados((m) => (si ? [...m, k] : m.filter((y) => y !== k)))} />
                            </View>
                          );
                        })}
                      </Seccion>
                    ) : null}
                    <Aviso texto={esSaldo
                      ? `1. Factura AL CONTADO a nombre de ${v.cliente} por el total de la compra y cobra en efectivo lo que falte.\n2. Haz el vale: saca de la caja los ${formatMoney(pagado)} del saldo, que la factura vuelve a contar.`
                      : `1. Factura AL CONTADO por ${formatMoney(suma.total)}${suma.saldo > 0.004 ? ` y cobra ${formatMoney(suma.saldo)} en efectivo` : ''}.\n2. Haz el vale: saca de la caja los ${formatMoney(suma.efectivo)} del anticipo, que la factura vuelve a contar.${devolver > 0.004
                      ? `\n3. Devuélvele ${formatMoney(devolver)} en efectivo al cliente: Bodega lo consiguió más barato.` : ''}`} />
                    <BotonGrande texto={ocupado ? 'Haciendo el vale…' : 'Hacer el vale'} color={MARCA.verde} deshabilitado={ocupado || (!esSaldo && juntos === undefined)} onPress={hacerVale} />
                  </>
                ) : (
                  <>
                    {conEste.length ? <Aviso tono="cuidado" texto={`Con tarjeta o transferencia sólo se retira ${v.codigo}. Retira aparte ${conEste.map((x) => x.codigo).join(', ')}.`} /> : null}
                    <Aviso texto={esSaldo
                      ? `1. Factura AL CRÉDITO a nombre de ${v.cliente} por el total de la compra.\n2. Busca el crédito y abónale los ${formatMoney(pagado)} del saldo (comprobante ${v.codigo}).\n3. Cobra lo que falte en Cuentas por cobrar.`
                      : `1. Factura AL CRÉDITO a nombre de ${v.cliente} por ${formatMoney(Number(v.total))}.\n2. Busca el crédito y abónale lo que ya pagó. Si van varias reservas en esa factura, se abonan juntas.${Number(v.saldo) > 0.004 ? `\n3. Cobra los ${formatMoney(Number(v.saldo))} que faltan en Cuentas por cobrar.` : ''}`} />
                    {candidatos ? (candidatos.length ? (
                      <Seccion titulo="Sus créditos de estos días">
                        {candidatos.map((c) => (
                          <Pressable key={c.credito_erp} disabled={ocupado} onPress={() => abonar(c)}
                            style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
                            <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>Factura {c.numero_doc || c.factura_erp}</Text>
                            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{fechaNumerica(c.fecha, { anio: false })} · debe {formatMoney(Number(c.saldo))} · toca para abonar</Text>
                          </Pressable>
                        ))}
                      </Seccion>
                    ) : facturaContado ? (
                      <Aviso tono="cuidado" texto={`La factura ${String(facturaContado.correlativo ?? '').replace('_', ' ')} salió al contado${facturaContado.tipo_pago ? ` con ${facturaContado.tipo_pago}` : ''}. Así no se le puede abonar el anticipo. Pide su anulación y factura de nuevo al crédito a nombre de ${v.cliente}.`} />
                    ) : <Aviso tono="cuidado" texto={`No hay un crédito de ${v.cliente} de estos días que lo pueda recibir. Una factura recién hecha tarda hasta un minuto: vuelve a buscar.`} />) : null}
                    <BotonGrande texto={ocupado ? 'Buscando…' : candidatos ? 'Volver a buscar' : 'Buscar el crédito'} color={MARCA.azulClaro}
                      deshabilitado={ocupado} onPress={buscarCreditos} />
                  </>
                )}
              </>
            )}
          </>
        )}
      </ScrollView>
    </>
  );
}

export default exigeParametro(RetirarApartado, 'id', { titulo: 'Reserva', texto: 'No se encontró la reserva.' });
