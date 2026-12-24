// Resolver a mano un movimiento que no se sabe si entró a la caja, NATIVO —
// `DialogoResolver` del portal. Las reglas viven en `useResolverPendiente`, el
// mismo para los dos: aquí sólo se pinta.
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useResolverPendiente } from '@nucleo/hooks/useResolverPendiente';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { avisoDeLoQueFalta, ayudaDe, candidatosDe, numeroDeAbono, opcionesDe, rotuloDeAbono, textoDeLoQueFalta, textoDeLoResuelto } from '@nucleo/utils/pendientesDeCaja';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Opciones, PantallaSinDato, Seccion } from '../componentes/formulario/Piezas';
import { MARCA } from '../componentes/inicio/marca';
import { cerrarProgreso, listo, trabajando } from '../componentes/Progreso';

const NINGUNO = 'ninguno';

export default function ResolverPendiente() {
  const { fila: cruda } = useLocalSearchParams();
  const [fila] = useState(() => { try { return JSON.parse(cruda); } catch { return null; } });
  const f = useResolverPendiente(fila);
  if (!fila) return <PantallaSinDato texto="No se pudo leer el movimiento." />;

  const sinAplicar = avisoDeLoQueFalta(f.resultado);
  const opciones = opcionesDe(fila.clase);
  const guardar = async () => {
    trabajando('Guardando…');
    const r = await f.enviar();
    // Con dinero sin aplicar la pantalla se queda y lo dice entero.
    if (!r?.ok || avisoDeLoQueFalta(r)) { cerrarProgreso(); return; }
    listo('Resuelto', textoDeLoResuelto(r));
    router.back();
  };

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: '¿Qué pasó en la caja?' }} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '700', marginHorizontal: 4 }}>
          {`${fila.concepto}${fila.monto != null ? ` · ${formatMoney(fila.monto)}` : ''}`}
        </Text>

        {f.resultado ? (
          <>
            <Aviso texto={textoDeLoResuelto(f.resultado)} />
            {sinAplicar ? <Aviso tono="cuidado" texto={[sinAplicar.texto, ...sinAplicar.filas].join('\n')} /> : null}
            <BotonGrande texto="Listo" onPress={() => router.back()} />
          </>
        ) : (
          <>
            {opciones.length ? (
              <Seccion titulo="Qué pasó">
                <Opciones opciones={opciones.map((o) => ({ id: o.value, label: o.label }))} valor={f.decision}
                  onCambiar={(v) => { if (!f.enviando) f.setDecision(v); }} />
                {ayudaDe(fila.clase) ? <Text style={{ color: colorSistema.texto2, fontSize: 14, paddingVertical: 6 }}>{ayudaDe(fila.clase)}</Text> : null}
              </Seccion>
            ) : (
              <Text style={{ color: colorSistema.texto2, fontSize: 15, marginHorizontal: 4 }}>Al guardar se buscan los abonos en la caja y se anotan.</Text>
            )}

            {f.rechazo ? <Aviso tono="cuidado" texto={f.rechazo.texto} /> : null}

            {fila.clase === 'cobro_credito' && f.decision === 'entro' ? (
              <Seccion titulo="Los abonos en la caja">
                {f.abonos.map((a, i) => (
                  <View key={i} style={{ gap: 8, paddingBottom: 10 }}>
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <View style={{ flex: 1 }}>
                        <Campo multiline={false} keyboardType="number-pad" placeholder="Crédito n.º" accessibilityLabel="Número del crédito"
                          value={a.credito} editable={!f.enviando} onChangeText={(v) => f.cambiarAbono(i, 'credito', v)} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Campo multiline={false} keyboardType="number-pad" placeholder="Abono n.º" accessibilityLabel="Número del abono"
                          value={a.abono} editable={!f.enviando} onChangeText={(v) => f.cambiarAbono(i, 'abono', v)} />
                      </View>
                    </View>
                    {f.abonos.length > 1 ? <BotonGrande texto="Quitar este abono" borde color={MARCA.rojo} deshabilitado={f.enviando} onPress={() => f.quitarAbono(i)} /> : null}
                  </View>
                ))}
                <BotonGrande texto="Agregar otro abono" borde deshabilitado={f.enviando} onPress={f.agregarAbono} />
              </Seccion>
            ) : null}

            {fila.clase === 'cobro_credito' && f.dudosos.length ? (
              <Seccion titulo="Abonos parecidos">
                {f.dudosos.map((d, i) => <Text key={i} style={{ color: colorSistema.texto, fontSize: 15, paddingVertical: 4 }}>{rotuloDeAbono(d)}</Text>)}
                {f.marcado ? null : <Opciones opciones={[{ id: 'otro', label: 'Son de otro cobro, no de este' }]} valor={f.esOtro ? ['otro'] : []}
                  onCambiar={() => f.setEsOtro(!f.esOtro)} />}
              </Seccion>
            ) : null}

            {fila.clase === 'abonos_mostrador' ? f.dudosos.map((d) => (
              <Seccion key={d.n} titulo={`¿Cuál es en la caja? ${textoDeLoQueFalta(d)}`}>
                <Opciones valor={f.elegidos[d.n] === null ? NINGUNO : f.elegidos[d.n]}
                  opciones={[...candidatosDe(d).elegibles.map((c) => ({ id: numeroDeAbono(c), label: rotuloDeAbono(c) })), ...(f.sinDescartar.includes(d.n) ? [] : [{ id: NINGUNO, label: 'Ninguno es' }])]}
                  onCambiar={(v) => f.elegir(d.n, v === NINGUNO ? null : v)} />
                {candidatosDe(d).sinNumero.map((c, i) => <Text key={i} style={{ color: colorSistema.texto2, fontSize: 14, paddingVertical: 4 }}>{`${rotuloDeAbono(c)}. No se puede elegir.`}</Text>)}
              </Seccion>
            )) : null}

            <Seccion titulo="¿Qué revisaste en la caja?">
              <Campo value={f.motivo} onChangeText={f.setMotivo} editable={!f.enviando} accessibilityLabel="Qué revisaste en la caja" />
            </Seccion>
            {f.falta && !f.enviando ? <Text style={{ color: colorSistema.texto2, fontSize: 14, marginHorizontal: 4 }}>{f.falta.texto}</Text> : null}
            <BotonGrande texto="Guardar" deshabilitado={!!f.falta || f.enviando} onPress={guardar} />
          </>
        )}
      </ScrollView>
    </>
  );
}
