// Un envío (una sala MANDA producto sin que se lo pidan), NATIVO. Hace lo que
// el portal hace en `FilasEnvio.jsx`, con las mismas funciones de
// `data/envios.js`, según en qué momento está (`momentoDelEnvio`):
//
//   · por_decidir            — la sala que recibe decide renglón por renglón:
//                              aceptar, devolver (con motivo de la lista
//                              cerrada; «Otro» exige nota) o «no llegó».
//                              `decidirEnvio` manda POSICIONES, nunca productos.
//   · por_recibir_devolucion — la que envió recibe lo devuelto
//                              (`recibirDevolucion`).
//   · por_despachar          — no salió: reintentar (`despacharEnvio`) o
//                              cancelar con motivo (`cancelarEnvio`), esto
//                              último sólo si ningún renglón salió.
//   · lo demás               — de sólo lectura. Un envío ya CERRADO también se
//                              abre (sale de `fetchEnviosHistorial`): dice qué
//                              pasó con cada renglón, en tercera persona, porque
//                              lo mira cualquiera de las salas.
// Las fotos del daño (`evidencia_urls`) se ven siempre: viajan con la caja.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { Presionable as Pressable } from '../../componentes/Tocable';
import Refrescar from '../../componentes/Refrescar';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { presentacionEnTexto } from '@nucleo/utils/tarjetaDeSolicitud';
import { useStaffStore } from '@nucleo/store/staffStore';
import { cancelarEnvio, quitarRenglonesSinSalir, DECISIONES_ENVIO, decidirEnvio, despacharEnvio, explicarSinVence, MOTIVO_CANCELAR_SIN_VENCE, renglonSinVence, fetchEnviosHistorial, fetchEnviosVivos, momentoDelEnvio, MOTIVOS_RECHAZO_ENVIO, recibirDevolucion, TOPE_ENVIOS_CERRADOS, textoSobrantePorConfirmar, confirmarSobrante, demasSospechoso } from '@nucleo/data/envios';
import { buscadorDePersonas, desdeHace } from '@nucleo/utils/movimientoTexto';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { salaDelUsuario } from '@nucleo/utils/salaDelUsuario';
import { ticketDeEnvioParaImprimir } from '@nucleo/utils/imprimirTraslado';
import { imprimirEnLaSala } from '../../componentes/imprimir';
import Vidrio from '../../componentes/Vidrio';
import Avatar from '../../componentes/Avatar';
import { Pildora, Ruta } from '../../componentes/traslados/Tarjeta';
import Evidencia from '../../componentes/traslados/Evidencia';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { MARCA, FONDO_CONTROL, tintaSobre } from '../../componentes/inicio/marca';
import { avisar, fallo, listo, trabajando } from '../../componentes/Progreso';
import { usePorDecidir } from '../../componentes/porDecidir';
import { BotonGrande, Campo, PantallaSinDato } from '../../componentes/formulario/Piezas';

const ESTADO = {
  por_enviar: ['Sin salir', MARCA.ambar], error: ['No salió', MARCA.rojo], get enviada() { return ['En camino', MARCA.azulClaro]; },
  aceptada: ['Aceptado', MARCA.verde], devuelta: ['Devuelto', MARCA.rojo], devuelta_recibida: ['Devolución recibida', MARCA.gris],
  no_llego: ['No llegó', MARCA.rojo], cancelada: ['Se quitó', MARCA.gris],
};
// Cerrado, lo mira cualquiera de las salas: el desenlace va en tercera persona
// (el portal hace lo mismo en `HistorialTraslados`).
const DESENLACE = {
  aceptada: ['Se quedó', MARCA.verde], devuelta: ['Devuelta', MARCA.rojo], devuelta_recibida: ['Volvió al origen', MARCA.rojo],
};

const OPCIONES = [
  { id: DECISIONES_ENVIO.aceptar, texto: 'Aceptar', color: MARCA.verde },
  { id: DECISIONES_ENVIO.devolver, texto: 'Devolver', color: MARCA.rojo },
  { id: DECISIONES_ENVIO.noLlego, texto: 'No llegó', color: MARCA.ambar },
];

export default function Envio() {
  const { id } = useLocalSearchParams();
  const { user, getScope } = useAuth();
  const empleados = useStaffStore((s) => s.employees);
  const persona = useMemo(() => buscadorDePersonas(empleados), [empleados]);
  const [envio, setEnvio] = useState(undefined);
  const [decision, setDecision] = useState({});   // posición → { decision, motivo, nota }
  const [motivoCancelar, setMotivoCancelar] = useState('');
  const [notaSobrante, setNotaSobrante] = useState('');   // para rechazar lo de más (2026-12-01)
  const [ocupado, setOcupado] = useState(false);

  const [cerrado, setCerrado] = useState(false);
  const cargar = useCallback(async () => {
    const r = await fetchEnviosVivos();
    const vivo = (r.envios || []).find((e) => String(e.id) === String(id));
    if (vivo) { setCerrado(false); setEnvio(vivo); return; }
    // No está entre los vivos: puede estar cerrado (se abre desde el historial).
    // Con el techo de la función: la lista del historial ya lee hasta ahí, y un
    // envío que salió en ella tiene que poder abrirse.
    const h = await fetchEnviosHistorial(TOPE_ENVIOS_CERRADOS);
    setCerrado(true);
    setEnvio((h.envios || []).find((e) => String(e.id) === String(id)) ?? null);
  }, [id]);
  useEffect(() => { cargar(); }, [cargar]);

  if (envio === undefined) return <PantallaSinDato titulo="Traslado" cargando />;
  if (!envio) return <PantallaSinDato titulo="Traslado" texto="No encontramos este traslado, o no es de tu sucursal." />;

  const todas = getScope?.('traslados') === 'ALL';
  const momento = cerrado ? 'cerrado' : momentoDelEnvio(envio, todas ? null : salaDelUsuario(user));
  const lineas = envio.lineas || [];
  const porDecidir = lineas.filter((l) => l.estado === 'enviada');
  const quien = persona(envio.employee_id);

  const decisiones = porDecidir.map((l) => ({ i: l.posicion, ...(decision[l.posicion] || {}) })).filter((d) => d.decision);
  const falta = porDecidir.length - decisiones.length;
  // Lo de más igual o mayor que lo enviado pide confirmarlo aparte (2026-12-02).
  const enDuda = (l, d) => Boolean(d?.conDemas) && demasSospechoso(l.cantidad, d.demas);
  const incompleta = decisiones.some((d) => d.decision === DECISIONES_ENVIO.devolver && (!d.motivo || (d.motivo === 'Otro' && !d.nota?.trim())))
    || porDecidir.some((l) => decision[l.posicion]?.decision === DECISIONES_ENVIO.aceptar && enDuda(l, decision[l.posicion]) && !decision[l.posicion].demasSeguro);
  const elegir = (pos, cambios) => { Haptics.selectionAsync().catch(() => {}); setDecision((d) => ({ ...d, [pos]: { ...(d[pos] || {}), ...cambios } })); };

  const terminar = (titulo, texto) => { usePorDecidir.getState().quitar(`envio:${envio.id}`); listo(titulo, texto); router.back(); };

  const confirmar = async (lista) => {
    setOcupado(true); trabajando('Guardando lo que decidiste…');
    // Lo que vino DE MÁS (2026-11-12), sólo sobre lo que se queda.
    const sobrantes = lista
      .filter((d) => d.decision === DECISIONES_ENVIO.aceptar && decision[d.i]?.conDemas && Number(decision[d.i]?.demas) > 0)
      .map((d) => ({ posicion: d.i, cantidad: Number(decision[d.i].demas) }));
    const r = await decidirEnvio(envio.id, lista.map((d) => ({ i: d.i, decision: d.decision, motivo: d.motivo ?? null, nota: d.nota?.trim() ?? '' })), '', sobrantes);
    setOcupado(false);
    if (!r?.ok) { fallo('No se pudo guardar', r?.error ?? 'Inténtalo de nuevo.'); cargar(); return; }
    if (r.fallos?.length) { fallo('Algunos productos no se pudieron mover', r.fallos.map((f) => `${f.producto}: ${f.error}`).join('\n')); cargar(); return; }
    const errSobrante = r.sobrante_error ?? (r.sobrante?.ok === false ? r.sobrante.error : null);
    if (errSobrante) { fallo('Guardado, pero lo de más no se pudo avisar', errSobrante); cargar(); return; }
    terminar('Listo', [r.cerrado ? 'El traslado quedó cerrado.' : '', r.sobrante?.ok ? textoSobrantePorConfirmar(r.sobrante.origen ?? envio.origen_branch_name) : ''].filter(Boolean).join(' ') || undefined);
  };

  const aceptarTodo = () => confirmar(porDecidir.map((l) => ({ i: l.posicion, decision: DECISIONES_ENVIO.aceptar })));

  // Lo que la otra sucursal dice que le llegó de más (2026-12-01): nada se
  // mueve hasta que alguien de la sucursal que envió lo confirme.
  const contestarSobrante = async (confirma) => {
    if (!confirma && !notaSobrante.trim()) return;
    setOcupado(true); trabajando(confirma ? 'Pasando lo de más…' : 'Guardando…');
    const r = await confirmarSobrante(envio.id, confirma, notaSobrante);
    setOcupado(false);
    if (!r?.ok) { fallo('No se pudo guardar', r?.error ?? 'Inténtalo de nuevo.'); cargar(); return; }
    useStaffStore.getState().appendAuditLog(confirma ? 'SOBRANTE_CONFIRMADO' : 'SOBRANTE_RECHAZADO', envio.id, {
      bolsa: envio.sobrante_bolsa ?? null, sala: envio.branch_name ?? null, nota: notaSobrante.trim() || null,
    });
    if (r.sobrante?.ok === false) { fallo('Confirmado', r.sobrante.error); router.back(); return; }
    terminar(confirma ? 'Confirmado' : 'Rechazado', confirma
      ? `Se pasó a ${envio.branch_name ?? 'la otra sucursal'}.`
      : `Tu existencia no cambió. Le avisamos a ${envio.branch_name ?? 'la otra sucursal'}.`);
  };

  const recibirLoDevuelto = async () => {
    setOcupado(true); trabajando('Recibiendo lo devuelto…');
    const r = await recibirDevolucion(envio.id);
    setOcupado(false);
    if (!r?.ok) { fallo('No se pudo recibir', r?.error ?? 'Inténtalo de nuevo.'); return; }
    terminar('Devolución recibida');
  };

  const reintentar = async () => {
    setOcupado(true); trabajando('Enviando…');
    const r = await despacharEnvio(envio.id);
    setOcupado(false);
    // Lo que acaba de salir necesita su papel aunque otra parte no saliera
    // (portal: `FilasEnvio` › reintentar). `envio` es la fila de ANTES: se
    // rearma con lo que salió (`r.hechas`), con los lotes que de verdad viajan.
    let papel = null;
    if ((r?.enviadas ?? 0) > 0) {
      const datos = ticketDeEnvioParaImprimir({
        envio: {
          ...envio,
          lineas: (envio.lineas ?? []).map((l) => {
            const hecha = (r.hechas ?? []).find((h) => h?.producto === l.descripcion);
            if (!hecha) return l;
            return {
              ...l, enviado_at: l.enviado_at ?? new Date().toISOString(),
              ...(hecha.lotes?.length ? { detalle: { ...(l.detalle ?? {}), renglones: hecha.lotes } } : {}),
            };
          }),
        },
        quien: user?.name ?? user?.nombre ?? null,
      });
      papel = datos
        ? await imprimirEnLaSala(datos.ticket, salaDelUsuario(user) ?? null, datos.titulo).catch(() => ({ ok: false, detalle: 'No se pudo mandar a imprimir.' }))
        : { ok: false, detalle: 'Este paquete no tiene número: se recibe buscándolo en la lista.' };
    }
    const lista = (r?.fallos ?? []).map((f) => `${f.producto}: ${f.error}`).join('\n');
    const sinPapel = papel && !papel.ok ? `El ticket no salió: ${papel.detalle ?? 'sin detalle'}` : '';
    if (!r?.ok) {
      if ((r?.enviadas ?? 0) > 0) avisar('Salió una parte', [lista || r?.error, sinPapel].filter(Boolean).join('\n'));
      else fallo('No salió', lista || r?.error || 'Inténtalo de nuevo.');
      cargar(); return;
    }
    if (lista || sinPapel) { usePorDecidir.getState().quitar(`envio:${envio.id}`); avisar(lista ? 'Salió una parte' : 'Enviado, pero el ticket no salió', [lista, sinPapel].filter(Boolean).join('\n')); router.back(); return; }
    terminar('Enviado', 'Pega el ticket en el paquete.');
  };

  const cancelar = async () => {
    setOcupado(true); trabajando('Cancelando…');
    const r = await cancelarEnvio(envio.id, motivoCancelar.trim());
    setOcupado(false);
    if (!r?.ok) { fallo('No se pudo cancelar', r?.error ?? 'Inténtalo de nuevo.'); return; }
    terminar('Traslado cancelado');
  };

  const salioAlgo = lineas.some((l) => l.enviado_at);
  // Lo que no sale reenviando (ver `renglonSinVence`): la salida es armar de nuevo.
  const faltanDespachar = lineas.filter((l) => l.estado === 'por_enviar' || l.estado === 'error');
  const sinVence = faltanDespachar.filter(renglonSinVence);
  const reenviables = faltanDespachar.length - sinVence.length;
  const cancelarYArmar = async () => {
    setOcupado(true); trabajando('Cancelando…');
    const r = await cancelarEnvio(envio.id, MOTIVO_CANCELAR_SIN_VENCE);
    setOcupado(false);
    if (!r?.ok) { fallo('No se pudo cancelar', r?.error ?? 'Inténtalo de nuevo.'); return; }
    usePorDecidir.getState().quitar(`envio:${envio.id}`);
    listo('Traslado cancelado', 'Ármalo de nuevo con el vencimiento que trae la caja.');
    router.replace('/enviar-producto');
  };
  // Lo demás ya salió: no se cancela el envío, se le quita lo que quedó.
  const quitarYArmar = async () => {
    setOcupado(true); trabajando('Quitando…');
    const r = await quitarRenglonesSinSalir(envio.id, MOTIVO_CANCELAR_SIN_VENCE);
    setOcupado(false);
    if (!r?.ok) { fallo('No se pudo quitar', r?.error ?? 'Inténtalo de nuevo.'); return; }
    listo('Producto quitado', 'Ármalo de nuevo con el lote y el vencimiento que trae la caja.');
    router.replace('/enviar-producto');
  };
  // El ticket de la bolsa, el mismo papel del portal, a la caja de quien lo pide.
  const imprimir = async () => {
    const papel = ticketDeEnvioParaImprimir({ envio, quien: user?.name ?? user?.nombre ?? null });
    if (!papel) { fallo('Sin ticket', 'Este paquete no tiene número. Se recibe buscándolo en la lista.'); return; }
    trabajando('Mandando a imprimir…');
    const r = await imprimirEnLaSala(papel.ticket, salaDelUsuario(user) ?? null, papel.titulo);
    if (r.ok) listo('Ticket', r.detalle); else fallo('No se pudo imprimir', r.detalle);
  };

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: envio.codigo_bolsa ? `Traslado ${envio.codigo_bolsa}` : 'Traslado' }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? undefined : 'height'}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
          contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive"
          refreshControl={<Refrescar refreshing={false} onRefresh={cargar} />}>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Avatar empleado={quien} tamano={48} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 19, fontWeight: '700' }}>{shortEmployeeName(quien)}</Text>
              <Ruta desde={envio.origen_branch_name} hacia={envio.branch_name} />
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Envió {desdeHace(envio.created_at, Date.now())}</Text>
            </View>
          </View>

          {envio.motivo_tipo || envio.reason ? (
            <Vidrio radio={20}><View style={{ padding: 14, gap: 4 }}>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Por qué lo envía</Text>
              <Text style={{ color: colorSistema.texto, fontSize: 15 }}>{[envio.motivo_tipo, envio.reason].filter(Boolean).join(' · ')}</Text>
            </View></Vidrio>
          ) : null}

          {cerrado ? <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Este traslado ya se cerró. Así terminó cada producto.</Text> : null}
          <Evidencia urls={envio.evidencia_urls} />

          {lineas.map((l) => {
            const [et, col] = (cerrado ? DESENLACE[l.estado] : null) ?? ESTADO[l.estado] ?? [l.estado, MARCA.gris];
            const d = decision[l.posicion] || {};
            const decide = momento === 'por_decidir' && l.estado === 'enviada';
            return (
              <Vidrio key={l.posicion} radio={20}>
                <View style={{ padding: 14, gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{l.descripcion}</Text>
                      <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{l.cantidad} {presentacionEnTexto(l.presentacion_tipo, Number(l.cantidad))}{l.unidades && l.unidades !== l.cantidad ? ` · ${l.unidades} unidades` : ''}</Text>
                    </View>
                    {!decide ? <Pildora texto={et} color={col} /> : null}
                  </View>
                  {decide ? (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {OPCIONES.map((o) => {
                        const esta = d.decision === o.id;
                        return (
                          <Pressable key={o.id} onPress={() => elegir(l.posicion, { decision: o.id })} style={{ flex: 1 }}>
                            <View style={{ minHeight: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center',
                              backgroundColor: esta ? o.color : `${o.color}22`, borderWidth: esta ? 0 : 1, borderColor: `${o.color}66` }}>
                              <Text style={{ color: esta ? tintaSobre(o.color) : o.color, fontSize: 14, fontWeight: '700' }}>{o.texto}</Text>
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  {decide && d.decision === DECISIONES_ENVIO.devolver ? (
                    <View style={{ gap: 8 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {MOTIVOS_RECHAZO_ENVIO.map((m) => (
                          <Pressable key={m} onPress={() => elegir(l.posicion, { motivo: m })}>
                            <View style={{ paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999,
                              backgroundColor: d.motivo === m ? MARCA.rojo : 'rgba(127,127,127,0.2)' }}>
                              <Text style={{ color: d.motivo === m ? '#fff' : colorSistema.texto, fontSize: 13, fontWeight: '600' }}>{m}</Text>
                            </View>
                          </Pressable>
                        ))}
                      </View>
                      <Campo value={d.nota ?? ''} onChangeText={(v) => setDecision((x) => ({ ...x, [l.posicion]: { ...(x[l.posicion] || {}), nota: v } }))}
                        placeholder={d.motivo === 'Otro' ? '¿Cuál es el motivo? (obligatorio)' : 'Nota (opcional)'} />
                    </View>
                  ) : null}
                  {/* Lo de más va detrás de un botón (2026-12-02): la casilla suelta se leía como «¿cuántos recibiste?». */}
                  {decide && d.decision === DECISIONES_ENVIO.aceptar && !d.conDemas ? (
                    <Pressable onPress={() => elegir(l.posicion, { conDemas: true })} style={{ alignSelf: 'flex-start' }}>
                      <View style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 }}>
                        <Text style={{ color: MARCA.azul, fontSize: 14, fontWeight: '600' }}>Llegó de más</Text>
                      </View>
                    </Pressable>
                  ) : null}
                  {decide && d.decision === DECISIONES_ENVIO.aceptar && d.conDemas ? (
                    <View style={{ gap: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 13 }}>Llegaron {l.cantidad} y además ¿{/a$/i.test(String(l.presentacion_tipo ?? '').trim()) ? 'cuántas' : 'cuántos'} {presentacionEnTexto(l.presentacion_tipo, 2)} de más?</Text>
                        <TextInput value={String(d.demas ?? '')} onChangeText={(t) => setDecision((x) => ({ ...x, [l.posicion]: { ...(x[l.posicion] || {}), demas: t.replace(/\D/g, ''), demasSeguro: false } }))}
                          keyboardType="number-pad" placeholder="0" placeholderTextColor={colorSistema.texto2}
                          accessibilityLabel={`Cuántos vinieron de más de ${l.descripcion ?? 'este producto'}`}
                          style={{ width: 56, minHeight: 44, textAlign: 'center', color: colorSistema.texto, fontSize: 18, fontWeight: '700',
                            borderRadius: 10, backgroundColor: 'rgba(127,127,127,0.15)' }} />
                        <Pressable onPress={() => elegir(l.posicion, { conDemas: false, demas: '', demasSeguro: false })} accessibilityLabel="No llegó de más">
                          <View style={{ minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' }}>
                            <Text style={{ color: colorSistema.texto2, fontSize: 18, fontWeight: '700' }}>✕</Text>
                          </View>
                        </Pressable>
                      </View>
                      {Number(d.demas) > 0 ? (
                        <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Te quedas con {l.cantidad} + {Number(d.demas)} = <Text style={{ color: colorSistema.texto, fontWeight: '700' }}>{l.cantidad + Number(d.demas)}</Text> {presentacionEnTexto(l.presentacion_tipo, l.cantidad + Number(d.demas))}.</Text>
                      ) : null}
                      {enDuda(l, d) ? (
                        <View style={{ gap: 8 }}>
                          <Text style={{ color: MARCA.ambar, fontSize: 13, fontWeight: '600' }}>¿Seguro? Escribe aquí sólo lo que llegó además de los {l.cantidad} enviados.</Text>
                          <Pressable onPress={() => elegir(l.posicion, { demasSeguro: !d.demasSeguro })} style={{ alignSelf: 'flex-start' }}>
                            <View style={{ minHeight: 44, borderRadius: 22, paddingHorizontal: 16, justifyContent: 'center',
                              backgroundColor: d.demasSeguro ? MARCA.verde : 'rgba(127,127,127,0.2)' }}>
                              <Text style={{ color: d.demasSeguro ? '#fff' : colorSistema.texto, fontSize: 14, fontWeight: '700' }}>Sí, llegaron {l.cantidad + Number(d.demas)} en total</Text>
                            </View>
                          </Pressable>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                  {decide && d.decision === DECISIONES_ENVIO.noLlego ? (
                    <Campo value={d.nota ?? ''} onChangeText={(v) => setDecision((x) => ({ ...x, [l.posicion]: { ...(x[l.posicion] || {}), nota: v } }))}
                      placeholder="¿Qué pasó? (opcional)" />
                  ) : null}
                  {l.motivo_rechazo ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{l.motivo_rechazo}{l.nota_rechazo ? `: ${l.nota_rechazo}` : ''}</Text> : null}
                  {l.error ? <Text style={{ color: MARCA.rojo, fontSize: 13 }}>{renglonSinVence(l) ? explicarSinVence(l) : l.error}</Text> : null}
                </View>
              </Vidrio>
            );
          })}

          {salioAlgo && envio.codigo_bolsa ? (
            <BotonGrande texto="Imprimir el ticket" color={MARCA.azulClaro} borde deshabilitado={ocupado} onPress={imprimir} />
          ) : null}

          {momento === 'por_decidir' && porDecidir.length ? (
            <View style={{ gap: 12 }}>
              <BotonGrande texto={falta ? `Guardar (${decisiones.length} de ${porDecidir.length})` : 'Guardar lo que decidí'} color={MARCA.azul}
                deshabilitado={ocupado || !decisiones.length || incompleta} onPress={() => confirmar(decisiones)} />
              <BotonGrande texto="Aceptar todo" color={MARCA.verde} borde deshabilitado={ocupado} onPress={aceptarTodo} />
            </View>
          ) : null}

          {momento === 'confirmar_sobrante' ? (
            <View style={{ gap: 12 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 15 }}>
                {envio.branch_name ?? 'La otra sucursal'} dice que le llegó esto de más{envio.sobrante_bolsa ? ` en el paquete ${envio.sobrante_bolsa}` : ''}. Si lo mandaste, confírmalo. Si no, recházalo y tu existencia no cambia.
              </Text>
              <BotonGrande texto="Sí, lo mandé" color={MARCA.verde} deshabilitado={ocupado} onPress={() => contestarSobrante(true)} />
              <Campo value={notaSobrante} onChangeText={setNotaSobrante} placeholder="Para rechazar: ¿qué pasó? (obligatorio)" />
              <BotonGrande texto="No lo mandé" color={MARCA.rojo} borde deshabilitado={ocupado || !notaSobrante.trim()} onPress={() => contestarSobrante(false)} />
            </View>
          ) : null}

          {momento === 'sobrante_esperando' ? (
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>
              Esperando que {envio.origen_branch_name ?? 'la sucursal que lo envió'} confirme que lo mandó. Tu existencia cambia cuando lo confirmen.
            </Text>
          ) : null}

          {momento === 'por_recibir_devolucion' ? (
            <BotonGrande texto="Ya volvió, recibir lo devuelto" color={MARCA.verde} deshabilitado={ocupado} onPress={recibirLoDevuelto} />
          ) : null}

          {momento === 'por_despachar' ? (
            <View style={{ gap: 12 }}>
              {reenviables > 0 ? (
                <BotonGrande texto={sinVence.length ? 'Enviar los otros productos' : 'Volver a intentar el traslado'} color={MARCA.azul} deshabilitado={ocupado} onPress={reintentar} />
              ) : null}
              {sinVence.length > 0 && reenviables === 0 && !salioAlgo ? (
                <BotonGrande texto="Cancelar y armar de nuevo" color={MARCA.azul} deshabilitado={ocupado} onPress={cancelarYArmar} />
              ) : null}
              {sinVence.length > 0 && reenviables === 0 && salioAlgo ? (
                <BotonGrande texto="Quitar y armar de nuevo" color={MARCA.azul} deshabilitado={ocupado} onPress={quitarYArmar} />
              ) : null}
              {!salioAlgo ? (
                <>
                  <Campo value={motivoCancelar} onChangeText={setMotivoCancelar} placeholder="Para cancelar: ¿por qué? (obligatorio)" />
                  <BotonGrande texto="Cancelar el traslado" color={MARCA.rojo} borde deshabilitado={ocupado || !motivoCancelar.trim()} onPress={cancelar} />
                </>
              ) : null}
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
