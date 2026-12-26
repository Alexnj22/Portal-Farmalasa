// La hoja de un producto contado en el inventario inicial: presentación, lote,
// vence, cantidad y, para quien dirige, su costo. Hecha para una mano y de
// pie: cada campo trae su teclado, «Siguiente» salta al próximo y el botón
// grande guarda y vuelve a la cámara.
//
// Se guarda por la cola del teléfono (`anotarConCola`): sin señal queda
// guardado ahí y sale solo después. `recontar`: una línea que ya estaba y a la
// que le faltaba algo; al guardar la nueva, la vieja se anula.
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { anotarConCola, nuevaClaveDeLinea } from '@nucleo/data/inventarioInicialCola';
import { loConocidoDelProducto, presentacionesParaInventarioInicial } from '@nucleo/data/inventarioInicial';
import {
  avisoDeVence, loteEscrito, lotesParaElegir, nuestroCosto, venceDeCaja, venceEnCaja, vinetasConocidas, srsDeLinea, srsParaGuardar, srsValido, textoDeSrs, textoDeSrsGuardado,
} from '@nucleo/utils/inventarioInicial';
import { hoySV, mesAnioTexto } from '@nucleo/utils/fecha';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { repetidoAlGuardar } from '@nucleo/utils/conteoEnVivo';
import { useProductoEnVivo } from '@nucleo/hooks/useConteoEnVivo';
import { preguntarRepetido } from '../conteos/EnVivo';
import MesAnio from './piel/MesAnio';
import FotoDeProducto from './FotoDeProducto';
import BuscarEnSrs from './BuscarEnSrs';
import ConAurora from './piel/ConAurora';
import EncabezadoDeHoja from './piel/EncabezadoDeHoja';
import Segmentos from './piel/Segmentos';
import { colorSistema } from './piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando } from './piel/Piezas';
import { CampoDeEleccion, ElegirDeLista, Rotulo } from './piel/carga';
import { MARCA } from './piel/marca';
import Conocidos from './Conocidos';
import { avisarContado, avisarEnEspera, avisarFallo } from './confirmar';

// «0827» → «08/27» mientras se escribe.
const conBarra = (t) => {
  const d = String(t).replace(/\D/g, '').slice(0, 6);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
};

const numero = (t) => Number(String(t ?? '').replace(',', '.')) || 0;

function Fila({ rotulo, children, flex = 1 }) {
  return <View style={{ gap: 4, flex }}><Rotulo>{rotulo}</Rotulo>{children}</View>;
}

/**
 * `producto`: `{ id, nombre, regulado, perecedero, codigo_barras }`, o null si
 * se cuenta y se identifica después (`codigo` es el que se escaneó).
 * `aMano`: se escribió, no se escaneó (al guardar no vuelve a la cámara).
 * `onGuardado({ enEspera })` al terminar.
 */
export default function HojaDeConteo({ inventarioId, producto, codigo, descripcion = '', srs: srsInicial = null, recontar = null, aMano = false, puedeVerCostos, guardaVineta = false, guardaSrs = false, vivo = null, onCerrar, onGuardado }) {
  const sinProducto = !producto;
  const [pres, setPres] = useState(sinProducto ? [] : null);
  const [f, setF] = useState({
    presentacion: '', descripcion: recontar?.descripcion ?? descripcion ?? '',
    lote: recontar?.lote ?? '', vence: recontar?.vence ? venceEnCaja(recontar.vence) : '', cantidad: recontar ? String(recontar.cantidad) : '', vineta: Number(recontar?.vineta) > 0 ? String(recontar.vineta) : '', costo: '', nuestro: '',
  });
  const [srs, setSrs] = useState(recontar ? srsDeLinea(recontar) : srsInicial);   // lo que dijo la SRS
  const [conocido, setConocido] = useState(null);   // sus lotes, viñetas y costo ya guardados
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [eligiendo, setEligiendo] = useState(false);
  const enVivo = useProductoEnVivo(vivo, producto?.id ?? null);
  const clave = useRef(nuevaClaveDeLinea());
  const campos = useRef({});

  useEffect(() => {
    if (sinProducto) return undefined;
    let vivo = true;
    presentacionesParaInventarioInicial(producto.id).then((r) => {
      if (!vivo) return;
      if (r.error) { setError(r.error); setPres([]); return; }
      setPres(r.presentaciones);
      const previa = recontar && r.presentaciones.find((p) => p.label === recontar.presentacion);
      setF((x) => ({ ...x, presentacion: previa?.value ?? r.presentaciones[0]?.value ?? '' }));
    });
    return () => { vivo = false; };
  }, [producto?.id, sinProducto, recontar]);

  useEffect(() => {
    if (sinProducto) return undefined;
    let vivo = true;
    // Sin señal no llega nada y se escribe a mano: nunca frena el conteo.
    loConocidoDelProducto(producto.id, { conCostos: puedeVerCostos }).then((r) => { if (vivo) setConocido(r); }).catch(() => {});
    return () => { vivo = false; };
  }, [producto?.id, sinProducto, puedeVerCostos]);

  const poner = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setError(''); };
  const elegida = pres?.find((p) => p.value === f.presentacion);
  const llevaLote = !!producto?.regulado;
  const vence = !!(producto?.regulado || producto?.perecedero);
  const hoy = hoySV();
  const porPres = String(elegida?.label ?? 'unidad').toLowerCase();
  const lotes = lotesParaElegir(conocido?.lotes, { texto: f.lote, hoy });
  const vinetas = vinetasConocidas(conocido, elegida);
  const costoNuestro = puedeVerCostos ? nuestroCosto(conocido, elegida) : null;
  const pideNuestro = puedeVerCostos && guardaVineta && !sinProducto && !!conocido && !costoNuestro;
  const pideVineta = guardaVineta && !sinProducto;
  const aviso = avisoDeVence(f.vence.trim() ? venceDeCaja(f.vence) : null, hoy);
  const usarLote = (l) => {
    setF((x) => ({
      ...x, lote: String(l.lote).toUpperCase(), vence: l.vence ? venceEnCaja(l.vence) : x.vence,
      vineta: pideVineta && !x.vineta && Number(l.vineta) > 0 && Number(l.vineta_unidades) === Number(elegida?.factor) ? String(l.vineta) : x.vineta,
    }));
    setError('');
    campos.current[l.vence ? 'cantidad' : 'vence']?.focus();
  };
  const orden = [sinProducto ? 'descripcion' : null, 'lote', 'vence', 'cantidad', pideVineta ? 'vineta' : null, puedeVerCostos && !sinProducto ? 'costo' : null, pideNuestro ? 'nuestro' : null].filter(Boolean);
  const siguiente = (k) => () => {
    // Un lote que ya conocemos trae su vencimiento.
    if (k === 'lote' && !f.vence) { const l = loteEscrito(conocido?.lotes, f.lote); if (l) { usarLote(l); return; } }
    const i = orden.indexOf(k);
    const otro = orden[i + 1];
    if (otro) campos.current[otro]?.focus(); else guardar();
  };

  const guardar = () => {
    const cantidad = Number(String(f.cantidad).replace(',', '.'));
    const venceIso = f.vence.trim() ? venceDeCaja(f.vence) : null;
    if (sinProducto && !f.descripcion.trim()) { setError('Escribe lo que dice la caja.'); return; }
    if (!sinProducto && !elegida) { setError('Elige la presentación.'); return; }
    if (llevaLote && !f.lote.trim()) { setError('Este producto lleva lote: escribe el que trae la caja.'); campos.current.lote?.focus(); return; }
    if (f.vence.trim() && !venceIso) { setError('Revisa el vencimiento: escríbelo como mes y año, 08/27.'); campos.current.vence?.focus(); return; }
    if (vence && !venceIso) { setError('Este producto vence: escribe la fecha.'); campos.current.vence?.focus(); return; }
    if (!(cantidad > 0)) { setError('Escribe cuántos hay.'); campos.current.cantidad?.focus(); return; }
    const linea = {
      clave: clave.current, codigo: codigo || producto?.codigo_barras || null, productId: producto?.id ?? null,
      nombre: producto?.nombre ?? f.descripcion.trim(), descripcion: sinProducto ? f.descripcion.trim() : null,
      presentacion: elegida?.label ?? null, factor: elegida?.factor ?? 1,
      lote: f.lote.trim().toUpperCase() || null, vence: venceIso, cantidad, vineta: pideVineta ? numero(f.vineta) || null : recontar?.vineta ?? null,
      // Van con el conteo también sin señal.
      costo: puedeVerCostos ? numero(f.costo) / (elegida?.factor || 1) : 0, costoNuestro: pideNuestro ? numero(f.nuestro) / (elegida?.factor || 1) : 0,
      reemplaza: recontar?.id ?? null, srs: guardaSrs ? srsValido(srs) : null,
    };
    if (sinProducto) { enviar(linea); return; }
    const { confirmado, pregunta } = repetidoAlGuardar({ lineas: enVivo.lineas, linea, yo: vivo?.yo, corregir: recontar });
    linea.confirmado = confirmado;
    if (!pregunta) { enviar(linea); return; }
    preguntarRepetido(pregunta.titulo, pregunta.detalle, {
      sumar: { text: 'Es otro estante, sumar', onPress: () => enviar(linea) },
      no: { text: 'No contarlo', onPress: onCerrar },
    });
  };
  const enviar = async (linea) => {
    setGuardando(true);
    const r = await anotarConCola(inventarioId, linea);
    if (r.error) { setGuardando(false); avisarFallo(); setError(r.error); return; }
    if (r.aviso) Alert.alert('Se contó', r.aviso);
    setGuardando(false);
    if (r.sinSenal) avisarEnEspera(); else avisarContado();
    onGuardado({ enEspera: !!r.sinSenal });
  };

  const textoCosto = `Su costo por ${porPres} $`;
  const pocas = (pres?.length ?? 0) > 0 && pres.length <= 3;

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!guardando} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo={producto?.nombre ?? 'Producto por identificar'} ocupado={guardando}
          subtitulo={[codigo || producto?.codigo_barras, llevaLote ? 'Lleva lote' : vence ? 'Vence' : null].filter(Boolean).join(' · ')}
          onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          {pres == null ? <Cargando /> : (
            <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
              {producto?.foto_url ? <View style={{ alignItems: 'center' }}><FotoDeProducto uri={producto.foto_url} lado={96} /></View> : null}
              {enVivo.abierto ? <Aviso tono="cuidado" texto={enVivo.abierto} /> : null}
              {!recontar && enVivo.textos.length ? <Aviso tono="cuidado" texto={enVivo.textos.slice(0, 4).join('\n')} /> : null}
              {sinProducto ? (
                <Fila rotulo="Qué dice la caja">
                  <Campo multiline={false} ref={(r) => { campos.current.descripcion = r; }} autoFocus value={f.descripcion}
                    autoCapitalize="characters" onChangeText={poner('descripcion')} onSiguiente={siguiente('descripcion')} />
                  {srs ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
                      <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 14 }}>{textoDeSrsGuardado(srs)}</Text>
                      <Text accessibilityRole="button" onPress={() => setSrs(null)} style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600', padding: 10 }}>Quitar</Text>
                    </View>
                  ) : <BuscarEnSrs texto={f.descripcion} onElegir={(r) => { poner('descripcion')(textoDeSrs(r)); setSrs(srsParaGuardar(r)); }} />}
                </Fila>
              ) : pocas ? (
                <Fila rotulo="Se cuenta por">
                  <Segmentos margen={0} activa={f.presentacion} onCambiar={poner('presentacion')}
                    opciones={pres.map((p) => ({ id: p.value, label: p.label }))} />
                </Fila>
              ) : (
                <Fila rotulo="Se cuenta por">
                  <CampoDeEleccion texto={elegida?.label} vacio="Elige la presentación" onPress={() => setEligiendo(true)} />
                </Fila>
              )}
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <Fila rotulo={llevaLote ? 'Lote' : 'Lote (si trae)'}>
                  <Campo multiline={false} ref={(r) => { campos.current.lote = r; }} autoFocus={!sinProducto} value={f.lote}
                    autoCapitalize="characters" autoCorrect={false} onChangeText={(v) => poner('lote')(v.toUpperCase())} onSiguiente={siguiente('lote')} />
                </Fila>
                <Fila rotulo={vence ? 'Vence (mes/año)' : 'Vence (si trae)'}>
                  <Campo multiline={false} ref={(r) => { campos.current.vence = r; }} value={f.vence} placeholder="mm/aa"
                    keyboardType="number-pad" onChangeText={(v) => poner('vence')(conBarra(v))} onSiguiente={siguiente('vence')} />
                </Fila>
              </View>
              {/* El mismo vencimiento, elegido del calendario de mes y año. */}
              <MesAnio valor={f.vence.trim() && venceDeCaja(f.vence) ? venceDeCaja(f.vence).slice(0, 7) : ''} onCambiar={(v) => poner('vence')(venceEnCaja(v))} />
              {aviso ? <Aviso tono={aviso.vencido ? 'freno' : 'cuidado'} texto={`${aviso.texto}${aviso.vencido ? ' Revisa la fecha. Si es la de la caja, se cuenta como vencido.' : ''}`} /> : null}
              <Conocidos titulo="Lotes que ya tenemos" onElegir={usarLote}
                opciones={lotes.map((l) => ({ k: `${l.lote}-${l.vence}`, valor: l, texto: `${String(l.lote).toUpperCase()}${l.vence ? ` · ${mesAnioTexto(l.vence)}` : ''}` }))} />
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <Fila rotulo="Cuántos hay">
                  <Campo multiline={false} ref={(r) => { campos.current.cantidad = r; }} value={f.cantidad}
                    keyboardType="number-pad" onChangeText={(v) => poner('cantidad')(v.replace(/[^\d]/g, ''))} onSiguiente={siguiente('cantidad')}
                    style={{ fontSize: 22, fontWeight: '700' }} />
                </Fila>
                {pideVineta ? (
                  <Fila rotulo={`Viñeta por ${porPres} $`}>
                    <Campo multiline={false} ref={(r) => { campos.current.vineta = r; }} value={f.vineta}
                      keyboardType="decimal-pad" onChangeText={poner('vineta')} onSiguiente={siguiente('vineta')} />
                  </Fila>
                ) : null}
              </View>
              {!sinProducto && (puedeVerCostos || pideNuestro) ? (
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  {puedeVerCostos && !sinProducto ? (
                    <Fila rotulo={textoCosto}>
                      <Campo multiline={false} ref={(r) => { campos.current.costo = r; }} value={f.costo}
                        keyboardType="decimal-pad" onChangeText={poner('costo')} onSiguiente={siguiente('costo')} />
                    </Fila>
                  ) : null}
                  {pideNuestro ? (
                    <Fila rotulo={`Nuestro costo por ${porPres} $`}>
                      <Campo multiline={false} ref={(r) => { campos.current.nuestro = r; }} value={f.nuestro}
                        keyboardType="decimal-pad" onChangeText={poner('nuestro')} onSiguiente={siguiente('nuestro')} />
                    </Fila>
                  ) : null}
                </View>
              ) : null}
              <Conocidos titulo={`Viñetas que ya tenemos por ${porPres}`} onElegir={pideVineta ? (v) => poner('vineta')(String(v)) : null}
                opciones={vinetas.map((v) => ({ k: String(v), valor: v, texto: formatMoney(v) }))} />
              {costoNuestro > 0 ? <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{`Nuestro costo por ${porPres}: ${formatMoney(costoNuestro)}`}</Text> : null}
              {error ? <Aviso tono="freno" texto={error} /> : null}
              <BotonGrande texto={guardando ? 'Guardando…' : aviso?.vencido ? 'Guardar como vencido' : recontar ? 'Guardar' : aMano ? 'Guardar y seguir' : 'Guardar y escanear otro'} deshabilitado={guardando} onPress={guardar} />
              {recontar ? <Text style={{ color: colorSistema.texto2, fontSize: 13, textAlign: 'center' }}>Al guardar, se reemplaza lo que estaba contado.</Text> : null}
              {!sinProducto && pres.length === 0 && !error ? <Text style={{ color: MARCA.ambar, fontSize: 14 }}>Este producto no tiene presentaciones activas.</Text> : null}
            </ScrollView>
          )}
        </KeyboardAvoidingView>
        <ElegirDeLista visible={eligiendo} titulo="Se cuenta por" valor={f.presentacion}
          opciones={(pres ?? []).map((p) => ({ id: p.value, label: p.label, detalle: `${p.factor} ${p.factor === 1 ? 'unidad' : 'unidades'}` }))}
          onElegir={poner('presentacion')} onCerrar={() => setEligiendo(false)} />
      </ConAurora>
    </Modal>
  );
}
