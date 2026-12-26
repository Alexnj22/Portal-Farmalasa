// Lo que se cuenta de UN producto en una zona: presentación, lote, cantidad y
// el precio que trae la viñeta. De pie y con una mano: el lote se toca (nunca
// viene elegido: hay que mirar la caja), la cantidad abre el teclado de
// números y el botón grande guarda y vuelve a la cámara.
//
// Se guarda por la cola del teléfono (`anotarEnConteo`): sin internet no se
// pierde nada. A ciegas: aquí nunca se dice cuánto espera el sistema.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { anotarEnConteo } from '@nucleo/data/conteoPorZonas';
import { avisoDeVence, venceDeCaja, venceEnCaja } from '@nucleo/utils/inventarioInicial';
import { armarCaptura, capturaInicial, claveDeLote, conBarra, conPrecioDelLote, faltaEnCaptura, lotesParaCapturar, preciosDelLote, preguntaDeLote, rotuloDeOpcion, sumaDeCapturas, comoContado, yaContado } from '@nucleo/utils/capturaPorZonas';
import { repetidoAlGuardar } from '@nucleo/utils/conteoEnVivo';
import { useProductoEnVivo } from '@nucleo/hooks/useConteoEnVivo';
import { preguntarRepetido } from '../EnVivo';
import { hoySV } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { Presionable as Pressable } from '../../Tocable';
import MesAnio from '../../inventarioInicial/piel/MesAnio';
import FotoDeProducto from '../../inventarioInicial/FotoDeProducto';
import ConAurora from '../../inventarioInicial/piel/ConAurora';
import EncabezadoDeHoja from '../../inventarioInicial/piel/EncabezadoDeHoja';
import Segmentos from '../../inventarioInicial/piel/Segmentos';
import { colorSistema } from '../../inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo } from '../../inventarioInicial/piel/Piezas';
import { CampoDeEleccion, ElegirDeLista, Rotulo } from '../../inventarioInicial/piel/carga';
import { MARCA } from '../../inventarioInicial/piel/marca';
import Conocidos from '../../inventarioInicial/Conocidos';
import { avisarContado, avisarEnEspera, avisarFallo } from '../../inventarioInicial/confirmar';

function Lote({ texto, detalle, activo, color, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: activo }} accessibilityLabel={[texto, detalle].filter(Boolean).join(', ')}
      style={({ pressed }) => ({ minHeight: 56, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 18, borderWidth: 2,
        borderColor: activo ? MARCA.azulClaro : 'transparent', backgroundColor: colorSistema.acentoTinte, transform: [{ scale: pressed ? 0.97 : 1 }] })}>
      <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '700' }}>{texto}</Text>
      {detalle ? <Text style={{ color: color ?? colorSistema.texto2, fontSize: 14 }}>{detalle}</Text> : null}
    </Pressable>
  );
}

/**
 * `producto`: el de `conteo_descarga`. `capturas`: lo ya contado en el conteo,
 * con lo que espera señal. `corregir`: la captura que se reemplaza.
 * `vivo`: el canal del conteo (`useConteoEnVivo`).
 * `onGuardado({ enEspera, linea })`.
 */
export default function HojaDeCaptura({ conteoId, zona, estante = null, producto, simple = false, capturas = [], corregir = null, aMano = false, puedeDirigir = false, userId, vivo = null, onCerrar, onGuardado }) {
  const presentaciones = producto.presentaciones ?? [];
  const [f, setF] = useState(() => capturaInicial(producto, corregir, corregir?.vence ? venceEnCaja(corregir.vence) : ''));
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [eligiendo, setEligiendo] = useState(false);
  const enVivo = useProductoEnVivo(vivo, producto.id);
  const campos = useRef({});
  const hoja = useRef(null);
  // Al salir el teclado, la hoja baja hasta la cantidad y el precio.
  const conLote = !!f.elegido;
  useEffect(() => {
    if (!conLote) return undefined;
    const s = Keyboard.addListener('keyboardDidShow', () => hoja.current?.scrollToEnd({ animated: true }));
    return () => s.remove();
  }, [conLote]);
  const hoy = hoySV();

  const preguntas = preguntaDeLote(producto);
  const lotes = useMemo(() => lotesParaCapturar(producto, f.presentacion), [producto, f.presentacion]);
  const elegido = f.elegido === 'otro' ? null : lotes.find((l) => claveDeLote(l) === f.elegido) ?? null;
  const porPres = String(f.presentacion || 'unidad').toLowerCase();
  const venceIso = f.vence.trim() ? venceDeCaja(f.vence) : null;
  const aviso = simple ? null : avisoDeVence(elegido ? elegido.vence : venceIso, hoy);
  const sinFecha = !simple && f.elegido && !(elegido ? elegido.vence : venceIso) && (producto.regulado || producto.perecedero);

  const poner = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setError(''); };
  // El precio que ya tiene el lote sigue a la presentación y a lo escrito en «Otro lote».
  const ponerPresentacion = (v) => { setF((x) => conPrecioDelLote({ ...x, presentacion: v }, producto, x.elegido === 'otro' ? x.lote : lotes.find((l) => claveDeLote(l) === x.elegido)?.lote)); setError(''); };
  const ponerLote = (v) => { const lote = v.toUpperCase(); setF((x) => conPrecioDelLote({ ...x, lote }, producto, lote)); setError(''); };
  const elegirLote = (l) => {
    setF((x) => conPrecioDelLote({ ...x, elegido: l === 'otro' ? 'otro' : claveDeLote(l) }, producto, l === 'otro' ? x.lote : l.lote));
    setError('');
    // «Otro lote» todavía no pintó sus campos: el suyo toma el foco al nacer.
    if (l !== 'otro') campos.current.cantidad?.focus();
  };

  const enviar = async (linea) => {
    setGuardando(true);
    const r = await anotarEnConteo(conteoId, linea);
    setGuardando(false);
    if (r.error) { avisarFallo(); setError(r.error); return; }
    if (r.enEspera) avisarEnEspera(); else avisarContado();
    onGuardado({ enEspera: !!r.enEspera, linea });
  };

  const guardar = () => {
    const falta = faltaEnCaptura({ ...f, elegido: elegido ? 'conocido' : f.elegido === 'otro' ? 'otro' : null, venceIso }, { producto, simple });
    if (falta) { setError(falta.texto); campos.current[falta.campo]?.focus(); return; }
    const linea = armarCaptura(f, { producto, zona, elegido, simple, venceIso, vencido: aviso?.vencido, corregir, estante });
    const antes = yaContado(capturas, linea).filter((c) => c !== corregir);
    // Contado dos veces o de verdad hay más: sólo lo sabe quien está en el estante.
    const { confirmado, pregunta } = repetidoAlGuardar({ lineas: enVivo.lineas, aqui: comoContado(antes), linea, yo: userId, corregir, dirige: puedeDirigir, donde: zona.nombre });
    linea.confirmado = confirmado;
    if (pregunta) {
      preguntarRepetido(pregunta.titulo, pregunta.detalle, {
        sumar: { text: 'Es otro estante, sumar', onPress: () => enviar(linea) },
        corregir: pregunta.puedeCorregir && { text: `Corregir: quedan ${formatQty(linea.cantidad)}`, onPress: () => enviar({ ...linea, reemplaza: [...linea.reemplaza, ...pregunta.antes] }) },
        no: { text: 'No contarlo', onPress: onCerrar },
      });
      return;
    }
    if (!antes.length) { enviar(linea); return; }
    const total = sumaDeCapturas(antes);
    preguntarRepetido(`Ya contaste ${formatQty(total)}`, `Es el mismo producto y lote en ${zona.nombre}.`, {
      sumar: { text: `Sumar: quedan ${formatQty(total + linea.cantidad)}`, onPress: () => enviar(linea) },
      corregir: { text: `Corregir: quedan ${formatQty(linea.cantidad)}`, onPress: () => enviar({ ...linea, reemplaza: [...linea.reemplaza, ...antes] }) },
      no: { text: 'Cancelar' },
    });
  };

  const otro = f.elegido === 'otro';
  const precios = simple ? [] : preciosDelLote(producto, elegido ? elegido.lote : otro ? f.lote : null, f.presentacion);
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!guardando} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo={producto.nombre} subtitulo={[zona.nombre, corregir ? null : estante?.nombre, producto.laboratorio].filter(Boolean).join(' · ')} ocupado={guardando} onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView ref={hoja} contentContainerStyle={{ padding: 20, gap: 18 }} keyboardShouldPersistTaps="handled">
            {producto.foto ? <View style={{ alignItems: 'center' }}><FotoDeProducto uri={producto.foto} lado={96} /></View> : null}
            {enVivo.abierto ? <Aviso tono="cuidado" texto={enVivo.abierto} /> : null}
            {enVivo.textos.length ? <Aviso tono="cuidado" texto={enVivo.textos.slice(0, 4).join('\n')} /> : null}
            {presentaciones.length === 0 ? <Aviso tono="freno" texto="Este producto no tiene presentaciones activas." /> : (
              <View style={{ gap: 6 }}>
                <Rotulo>Se cuenta por</Rotulo>
                {presentaciones.length <= 3 ? (
                  <Segmentos margen={0} activa={f.presentacion} onCambiar={ponerPresentacion} opciones={presentaciones.map((p) => ({ id: p.nombre, label: p.nombre }))} />
                ) : <CampoDeEleccion texto={f.presentacion} vacio="Elige la presentación" onPress={() => setEligiendo(true)} />}
              </View>
            )}
            {simple ? null : (
              <View style={{ gap: 8 }}>
                <Rotulo>{preguntas.pregunta}</Rotulo>
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  {lotes.map((l) => (
                    <Lote key={claveDeLote(l)} activo={claveDeLote(l) === f.elegido} onPress={() => elegirLote(l)}
                      texto={rotuloDeOpcion(l, producto).titulo} detalle={rotuloDeOpcion(l, producto).detalle} color={l.vencidos ? MARCA.rojo : undefined} />
                  ))}
                  <Lote texto={preguntas.otro} detalle="Escribirlo" activo={otro} onPress={() => elegirLote('otro')} />
                </View>
              </View>
            )}
            {otro && !simple ? (
              <View style={{ gap: 10 }}>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  {producto.regulado ? (<View style={{ flex: 1, gap: 4 }}>
                    <Rotulo>Lote</Rotulo>
                    <Campo multiline={false} ref={(r) => { campos.current.lote = r; }} autoFocus={!corregir} value={f.lote} autoCapitalize="characters" autoCorrect={false}
                      onChangeText={ponerLote} onSiguiente={() => campos.current.vence?.focus()} />
                  </View>) : null}
                  <View style={{ flex: 1, gap: 4 }}>
                    <Rotulo>Vence (mes/año)</Rotulo>
                    <Campo multiline={false} ref={(r) => { campos.current.vence = r; }} autoFocus={!corregir && !producto.regulado} value={f.vence} placeholder="mm/aa" keyboardType="number-pad"
                      onChangeText={(v) => poner('vence')(conBarra(v))} onSiguiente={() => campos.current.cantidad?.focus()} />
                  </View>
                </View>
                <MesAnio valor={venceIso ? venceIso.slice(0, 7) : ''} onCambiar={(v) => poner('vence')(venceEnCaja(v))} />
              </View>
            ) : null}
            {aviso ? <Aviso tono={aviso.vencido ? 'freno' : 'cuidado'} texto={`${aviso.texto}${aviso.vencido ? ' Se guarda aparte, en vencidos.' : ''}`} /> : null}
            {sinFecha ? <Aviso tono="cuidado" texto="Está sin fecha de vencimiento. Queda por completar." /> : null}
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <Rotulo>{`Cuántos hay, por ${porPres}`}</Rotulo>
                <Campo multiline={false} ref={(r) => { campos.current.cantidad = r; }} value={f.cantidad} keyboardType="number-pad" maxLength={20}
                  onChangeText={(v) => poner('cantidad')(v.replace(/\D/g, ''))} onSiguiente={guardar} style={{ fontSize: 28, fontWeight: '700', minHeight: 60 }} />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Rotulo>{`Precio impreso por ${porPres} $`}</Rotulo>
                <Campo multiline={false} ref={(r) => { campos.current.precio = r; }} value={f.precio} keyboardType="decimal-pad"
                  onChangeText={poner('precio')} onSiguiente={guardar} style={{ fontSize: 28, fontWeight: '700', minHeight: 60 }} />
              </View>
            </View>
            <Conocidos titulo={precios.length === 1 ? 'Precio que ya tiene este lote. Revisa que sea el de la caja' : 'Este lote tiene varios precios. Toca el de la caja'}
              onElegir={(p) => poner('precio')(p.toFixed(2))} opciones={precios.map((p) => ({ k: String(p), valor: p, texto: formatMoney(p) }))} />
            {error ? <Aviso tono="freno" texto={error} /> : null}
            <BotonGrande texto={guardando ? 'Guardando…' : corregir ? 'Guardar' : aMano ? 'Guardar y seguir' : 'Guardar y escanear otro'} deshabilitado={guardando || !presentaciones.length} onPress={guardar} />
          </ScrollView>
        </KeyboardAvoidingView>
        <ElegirDeLista visible={eligiendo} titulo="Se cuenta por" valor={f.presentacion}
          opciones={presentaciones.map((p) => ({ id: p.nombre, label: p.nombre, detalle: `${p.factor} ${Number(p.factor) === 1 ? 'unidad' : 'unidades'}` }))}
          onElegir={ponerPresentacion} onCerrar={() => setEligiendo(false)} />
      </ConAurora>
    </Modal>
  );
}
