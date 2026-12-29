// La hoja de un producto contado en el inventario inicial: presentación, lote,
// vence, cantidad y, para quien dirige, el costo si no hay ninguno. Hecha para una mano y de
// pie: cada campo trae su teclado, «Siguiente» salta al próximo y el botón
// grande guarda y vuelve a la cámara.
//
// Con dos presentaciones o más hay una casilla por cada una: se guarda una
// línea por presentación con cantidad, con el mismo lote y vencimiento.
// «Otro lote» guarda y deja el mismo producto.
//
// Se guarda por la cola del teléfono (`anotarVariasConCola`): sin señal queda
// guardado ahí y sale solo después. `recontar`: una línea que ya estaba y a la
// que le faltaba algo; al guardar la nueva, la vieja se anula.
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Enlace } from '../personas/ficha/Piezas';
import { anotarVariasConCola, nuevaClaveDeLinea } from '@nucleo/data/inventarioInicialCola';
import { loConocidoDelProducto, presentacionesParaInventarioInicial } from '@nucleo/data/inventarioInicial';
import {
  avisoDeVence, costoAlContar, loteEscrito, lotesParaElegir, venceDeCaja, venceEnCaja, vinetasConocidas, srsDeLinea, srsParaGuardar, srsValido, textoDeSrs, textoDeSrsGuardado,
} from '@nucleo/utils/inventarioInicial';
import { deMayorAMenor, lineasPorPresentacion, nombreDePresentacion, repetidasEnLaHoja, sinUnidadSuelta, textoDeLoContado, unidadesContadas } from '@nucleo/utils/conteoPorPresentacion';
import { hoySV, mesAnioTexto } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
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
import TopeDeFoco from './TopeDeFoco';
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
 * `onGuardado({ enEspera })` al terminar; `onSigue({ enEspera })` si guardó y la
 * hoja sigue abierta con el mismo producto. `onSinPresentacion()`: contarlo sin
 * elegir el producto, cuando no hay presentación con qué contarlo.
 */
export default function HojaDeConteo({ inventarioId, producto, codigo, descripcion = '', srs: srsInicial = null, recontar = null, aMano = false, puedeVerCostos, guardaVineta = false, guardaSrs = false, vivo = null, onCerrar, onGuardado, onSigue, onSinPresentacion }) {
  const sinProducto = !producto;
  const [pres, setPres] = useState(sinProducto ? [] : null);
  const [f, setF] = useState({
    presentacion: '', descripcion: recontar?.descripcion ?? descripcion ?? '',
    lote: recontar?.lote ?? '', vence: recontar?.vence ? venceEnCaja(recontar.vence) : '', cantidad: recontar ? String(recontar.cantidad) : '', vineta: Number(recontar?.vineta) > 0 ? String(recontar.vineta) : '', nuestro: '',
  });
  const [srs, setSrs] = useState(recontar ? srsDeLinea(recontar) : srsInicial);   // lo que dijo la SRS
  const [conocido, setConocido] = useState(null);   // sus lotes, viñetas y costo ya guardados
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [eligiendo, setEligiendo] = useState(false);
  const enVivo = useProductoEnVivo(vivo, producto?.id ?? null);
  const [cantidades, setCantidades] = useState({});   // por presentación
  const [contadas, setContadas] = useState([]);       // lo ya guardado desde esta hoja
  const [listas, setListas] = useState({});           // de este lote, las que ya entraron
  const [intento, setIntento] = useState(0);
  const [cambiaCosto, setCambiaCosto] = useState(false);   // corrige el costo que se escribió en este inventario
  // Una clave por presentación, fija hasta que entra: reintentar no cuenta dos veces.
  const claves = useRef({});
  const claveDe = (k) => { claves.current[k] ??= nuevaClaveDeLinea(); return claves.current[k]; };
  const ocupado = useRef(false);
  const { top: arriba } = useSafeAreaInsets();
  const campos = useRef({});
  const lista = useRef(null);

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
  }, [producto?.id, sinProducto, recontar, intento]);

  useEffect(() => {
    if (sinProducto) return undefined;
    let vivo = true;
    // Sin señal no llega nada y se escribe a mano: nunca frena el conteo.
    loConocidoDelProducto(producto.id, { conCostos: puedeVerCostos, inventarioId }).then((r) => { if (vivo) setConocido(r); }).catch(() => {});
    return () => { vivo = false; };
  }, [producto?.id, sinProducto, puedeVerCostos, inventarioId]);

  const poner = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setError(''); };
  // Corregir es siempre de una sola línea.
  const varias = !sinProducto && !recontar && (pres?.length ?? 0) > 1;
  const visibles = varias ? deMayorAMenor(pres) : [];
  const conCantidad = visibles.filter((p) => Number(cantidades[p.value]) > 0);
  // De qué presentación son la viñeta y los costos: la elegida o la más grande contada.
  const precioDe = f.precioDe || (conCantidad[0] ?? visibles[0])?.value || '';
  const elegida = pres?.find((p) => p.value === (varias ? precioDe : f.presentacion));
  const total = varias ? unidadesContadas(pres, cantidades) : 0;
  const ponerCantidad = (k) => (v) => { setCantidades((x) => ({ ...x, [k]: v.replace(/[^\d]/g, '') })); setError(''); };
  // Al escribir la viñeta o el costo, su presentación queda fija: contar otra no la cambia.
  const ponerPrecio = (k) => (v) => { setF((x) => ({ ...x, [k]: v, precioDe: varias && v ? precioDe : x.precioDe })); setError(''); };
  const llevaLote = !!producto?.regulado;
  const vence = !!(producto?.regulado || producto?.perecedero);
  const hoy = hoySV();
  const porPres = varias && elegida ? nombreDePresentacion(elegida) : String(elegida?.label ?? 'unidad').toLowerCase();
  const lotes = lotesParaElegir(conocido?.lotes, { texto: f.lote, hoy });
  const vinetas = vinetasConocidas(conocido, elegida);
  const sabido = costoAlContar(puedeVerCostos && !sinProducto ? conocido : null, elegida);
  const pideNuestro = guardaVineta && (sabido.pide || (sabido.cambiar && cambiaCosto));
  const pideVineta = guardaVineta && !sinProducto;
  const aviso = avisoDeVence(f.vence.trim() ? venceDeCaja(f.vence) : null, hoy);
  const orden = [sinProducto ? 'descripcion' : null, 'lote', 'vence', ...(varias ? visibles.filter((p) => !listas[p.value]).map((p) => `c:${p.value}`) : ['cantidad']), pideVineta ? 'vineta' : null, pideNuestro ? 'nuestro' : null].filter(Boolean);
  const primera = () => campos.current[orden[orden.indexOf('vence') + 1]]?.focus();
  const alPrimero = () => campos.current[orden[0]]?.focus();
  // Android no abre el teclado si el foco llega mientras la hoja se abre.
  const hayCampos = pres != null && !(pres.length === 0 && !sinProducto);
  useEffect(() => {
    if (Platform.OS !== 'android' || !hayCampos) return undefined;
    const t = setTimeout(() => campos.current[sinProducto ? 'descripcion' : 'lote']?.focus(), 350);
    return () => clearTimeout(t);
  }, [hayCampos, sinProducto]);
  const usarLote = (l) => {
    setF((x) => ({
      ...x, lote: String(l.lote).toUpperCase(), vence: l.vence ? venceEnCaja(l.vence) : x.vence,
      vineta: pideVineta && !varias && !x.vineta && Number(l.vineta) > 0 && Number(l.vineta_unidades) === Number(elegida?.factor) ? String(l.vineta) : x.vineta,
    }));
    setError('');
    if (l.vence) primera(); else campos.current.vence?.focus();
  };
  const siguiente = (k) => () => {
    // Un lote que ya conocemos trae su vencimiento.
    if (k === 'lote' && !f.vence) { const l = loteEscrito(conocido?.lotes, f.lote); if (l) { usarLote(l); return; } }
    const i = orden.indexOf(k);
    const otro = orden[i + 1];
    if (otro) campos.current[otro]?.focus(); else guardar();
  };

  // iPhone: en un campo de texto el «Siguiente» es la tecla del teclado.
  const conTecla = (k) => ({ onSiguiente: siguiente(k), ...(Platform.OS === 'ios' ? { returnKeyType: 'next', submitBehavior: 'submit', onSubmitEditing: siguiente(k) } : null) });

  const guardar = (seguir = false) => {
    if (ocupado.current) return;
    const cantidad = Number(String(f.cantidad).replace(',', '.'));
    const venceIso = f.vence.trim() ? venceDeCaja(f.vence) : null;
    if (sinProducto && !f.descripcion.trim()) { setError('Escribe lo que dice la caja.'); return; }
    if (!sinProducto && !elegida) { if (pres.length) setError('Elige la presentación.'); return; }
    if (llevaLote && !f.lote.trim()) { setError('Este producto lleva lote: escribe el que trae la caja.'); campos.current.lote?.focus(); return; }
    if (f.vence.trim() && !venceIso) { setError('Revisa el vencimiento: escríbelo como mes y año, 08/27.'); campos.current.vence?.focus(); return; }
    if (vence && !venceIso) { setError('Este producto vence: escribe la fecha.'); campos.current.vence?.focus(); return; }
    if (varias ? !conCantidad.length : !(cantidad > 0)) { setError('Escribe cuántos hay.'); primera(); return; }
    if (varias && pideVineta && numero(f.vineta) > 0 && !conCantidad.some((p) => p.value === precioDe)) {
      setError(`La viñeta es de ${porPres} y no escribiste cuántas hay. Escribe la cantidad o cambia la presentación de la viñeta.`); return;
    }
    const base = {
      codigo: codigo || producto?.codigo_barras || null, productId: producto?.id ?? null,
      nombre: producto?.nombre ?? f.descripcion.trim(), descripcion: sinProducto ? f.descripcion.trim() : null,
      lote: f.lote.trim().toUpperCase() || null, vence: venceIso, reemplaza: recontar?.id ?? null, srs: guardaSrs ? srsValido(srs) : null,
    };
    // Van con el conteo también sin señal.
    const costo = puedeVerCostos ? sabido.anotar : 0;
    const costoNuestro = pideNuestro ? numero(f.nuestro) / (elegida?.factor || 1) : puedeVerCostos ? sabido.anotarNuestro : 0;
    const vineta = pideVineta ? numero(f.vineta) || null : recontar?.vineta ?? null;
    const lineas = varias
      ? lineasPorPresentacion({ presentaciones: visibles, cantidades, clave: claveDe, base, precioDe, vineta, costo, costoNuestro })
      : [{ ...base, clave: claveDe('una'), presentacion: elegida?.label ?? null, factor: elegida?.factor ?? 1, cantidad, vineta, costo, costoNuestro }];
    const mismas = repetidasEnLaHoja(lineas, contadas);
    const deOtras = [];
    if (!sinProducto) for (const l of lineas) {
      const { confirmado, pregunta } = repetidoAlGuardar({ lineas: enVivo.lineas, linea: l, yo: vivo?.yo, corregir: recontar });
      l.confirmado = confirmado;
      if (pregunta) deOtras.push({ linea: l, pregunta });
    }
    if (mismas.length) {
      Alert.alert('Ya contaste este lote', `Ya guardaste este lote con el mismo vencimiento. ¿Sumas ${textoDeLoContado(mismas)} más?`, [
        { text: 'Revisar', style: 'cancel' },
        { text: 'Sí, sumar', onPress: () => preguntarOtras(lineas, deOtras, seguir) },
      ]);
      return;
    }
    preguntarOtras(lineas, deOtras, seguir);
  };
  // Una sola pregunta para toda la hoja. «No contar» deja fuera sólo lo repetido.
  const preguntarOtras = (lineas, deOtras, seguir) => {
    if (!deOtras.length) { enviar(lineas, seguir); return; }
    const resto = lineas.filter((l) => !deOtras.some((x) => x.linea === l));
    const [{ pregunta }] = deOtras;
    const una = lineas.length === 1;
    preguntarRepetido(una ? pregunta.titulo : 'Otra persona ya contó esto',
      una ? pregunta.detalle : deOtras.map((x) => `${nombreDePresentacion(x.linea)}: ${x.pregunta.titulo}. ${x.pregunta.detalle}`).join('\n'), {
        sumar: { text: 'Es otro estante, sumar', onPress: () => enviar(lineas, seguir) },
        no: resto.length
          ? { text: `Guardar sólo ${textoDeLoContado(resto)}`, onPress: () => enviar(conCostos(resto, lineas), seguir) }
          : { text: 'No contarlo', onPress: onCerrar },
      });
  };
  // Los costos los lleva la primera: si ésa queda fuera, pasan a la siguiente.
  const conCostos = (resto, todas) => resto.map((l, i) => (i ? l : { ...l, costo: todas[0].costo, costoNuestro: todas[0].costoNuestro }));

  const enviar = async (lineas, seguir) => {
    if (ocupado.current) return;
    ocupado.current = true;
    setGuardando(true); setError('');
    let r;
    try { r = await anotarVariasConCola(inventarioId, lineas); }
    catch (e) { avisarFallo(); setError(mensajeAmigable(e)); return; }
    finally { ocupado.current = false; setGuardando(false); }
    if (r.avisos.length) Alert.alert('Se contó', r.avisos.join('\n'));
    const enEspera = r.sinSenal;
    const quedaron = [...contadas, ...r.guardadas];
    setContadas(quedaron);
    // El costo que ya salió es el de ahora: en el otro lote se ve y se puede corregir.
    const suCosto = r.guardadas.find((g) => g.costoNuestro > 0)?.costoNuestro;
    if (suCosto) { setConocido((x) => (x ? { ...x, costoEscrito: suCosto } : x)); setCambiaCosto(false); }
    if (r.rechazadas.length) {
      // La hoja se queda sólo con lo que no entró; lo que entró ya no se puede volver a mandar.
      avisarFallo();
      if (varias) {
        const entraron = pres.filter((p) => r.guardadas.some((g) => g.clave === claves.current[p.value]));
        setListas((x) => ({ ...x, ...Object.fromEntries(entraron.map((p) => [p.value, cantidades[p.value]])) }));
        setCantidades((x) => ({ ...x, ...Object.fromEntries(entraron.map((p) => [p.value, ''])) }));
        for (const p of entraron) delete claves.current[p.value];
        // Lo que ya se mandó no se repite: ni la viñeta ni los costos.
        const conVineta = r.guardadas.some((g) => g.vineta); const conCosto = r.guardadas.some((g) => g.costo > 0 || g.costoNuestro > 0);
        setF((x) => ({ ...x, vineta: conVineta ? '' : x.vineta, nuestro: conCosto ? '' : x.nuestro }));
      }
      const motivos = r.rechazadas.map((x) => (varias ? `${nombreDePresentacion(x)}: ${x.error}` : x.error)).join('\n');
      setError(r.guardadas.length ? `Ya se guardó ${textoDeLoContado(r.guardadas)}. Falta:\n${motivos}` : motivos);
      if (r.guardadas.length) onSigue?.({ enEspera });
      return;
    }
    if (enEspera) avisarEnEspera(); else avisarContado();
    if (!seguir) { onGuardado({ enEspera }); return; }
    // Otro lote del mismo producto: claves nuevas y nada del lote anterior.
    claves.current = {};
    setCantidades({}); setListas({});
    setF((x) => ({ ...x, lote: '', vence: '', cantidad: '', vineta: '', nuestro: '', precioDe: '' }));
    onSigue?.({ enEspera });
    lista.current?.scrollTo({ y: 0, animated: true });
    // Con la hoja ya pintada de nuevo.
    setTimeout(() => campos.current.lote?.focus(), Platform.OS === 'android' ? 150 : 0);
  };

  const pocas = (pres?.length ?? 0) > 0 && pres.length <= 3;
  const sinPresentacion = !sinProducto && pres?.length === 0;

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!guardando} onRequestClose={() => { if (!ocupado.current) onCerrar(); }}>
      <ConAurora>
        <EncabezadoDeHoja titulo={producto?.nombre ?? 'Producto por identificar'} ocupado={guardando}
          subtitulo={[codigo || producto?.codigo_barras, llevaLote ? 'Lleva lote' : vence ? 'Vence' : null].filter(Boolean).join(' · ')}
          onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          // La hoja de iPhone no empieza en el borde de la pantalla: sin esto el teclado tapa los botones.
          keyboardVerticalOffset={Platform.OS === 'ios' ? arriba + 6 : 0}>
          {pres == null ? <Cargando /> : (
            <ScrollView ref={lista} contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
              <TopeDeFoco arriba alRecibir={alPrimero} />
              {producto?.foto_url ? <View style={{ alignItems: 'center' }}><FotoDeProducto uri={producto.foto_url} lado={96} /></View> : null}
              {enVivo.abierto ? <Aviso tono="cuidado" texto={enVivo.abierto} /> : null}
              {!recontar && enVivo.textos.length ? <Aviso tono="cuidado" texto={enVivo.textos.slice(0, 4).join('\n')} /> : null}
              {contadas.length ? <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{`${contadas.length > 3 ? `Ya guardaste ${contadas.length}. Lo último:` : 'Ya guardaste:'}\n${contadas.slice(-3).map((l) => [textoDeLoContado([l]), l.lote ? `lote ${l.lote}` : null, l.vence ? venceEnCaja(l.vence) : null].filter(Boolean).join(' · ')).join('\n')}`}</Text> : null}
              {sinPresentacion ? (
                <View style={{ gap: 12 }}>
                  {error ? <Aviso tono="freno" texto={error} /> : <Text style={{ color: colorSistema.texto, fontSize: 16 }}>Este producto no tiene presentaciones activas. {recontar ? 'Avísale a administración.' : 'Cuéntalo ahora y administración elige el producto después.'}</Text>}
                  {/* Al corregir no: cambiaría un producto ya identificado por uno sin identificar. */}
                  {recontar ? null : <BotonGrande texto="Contar ahora e identificar después" onPress={onSinPresentacion} />}
                  {error ? <BotonGrande texto="Intentar de nuevo" borde onPress={() => { setError(''); setPres(null); setIntento((n) => n + 1); }} /> : null}
                </View>
              ) : (<>
              {sinProducto ? (
                <Fila rotulo="Qué dice la caja">
                  <Campo multiline={false} ref={(r) => { campos.current.descripcion = r; }} autoFocus={Platform.OS === 'ios'} value={f.descripcion}
                    autoCapitalize="characters" onChangeText={poner('descripcion')} {...conTecla('descripcion')} />
                  {srs ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
                      <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 14 }}>{textoDeSrsGuardado(srs)}</Text>
                      <Text accessibilityRole="button" onPress={() => setSrs(null)} style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600', padding: 10 }}>Quitar</Text>
                    </View>
                  ) : <BuscarEnSrs texto={f.descripcion} onElegir={(r) => { poner('descripcion')(textoDeSrs(r)); setSrs(srsParaGuardar(r)); }} />}
                </Fila>
              ) : varias || sinPresentacion ? null : pocas ? (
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
                  <Campo multiline={false} ref={(r) => { campos.current.lote = r; }} autoFocus={Platform.OS === 'ios' && !sinProducto} value={f.lote}
                    autoCapitalize="characters" autoCorrect={false} onChangeText={(v) => poner('lote')(v.toUpperCase())} {...conTecla('lote')} />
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
              {varias ? (
                <View style={{ gap: 10 }}>
                  <Rotulo>Cuántos hay de cada una</Rotulo>
                  {visibles.map((p) => (
                    <View key={p.value} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '600' }}>{p.label}</Text>
                        <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{`${formatQty(p.factor)} ${Number(p.factor) === 1 ? 'unidad' : 'unidades'}`}</Text>
                      </View>
                      {listas[p.value] ? <Text style={{ color: MARCA.verde, fontSize: 16, fontWeight: '600' }}>{`Ya guardado: ${listas[p.value]}`}</Text> : (
                        <View style={{ width: 130 }}>
                          <Campo multiline={false} ref={(r) => { campos.current[`c:${p.value}`] = r; }} selectTextOnFocus value={cantidades[p.value] ?? ''}
                            accessibilityLabel={`Cuántos hay de ${nombreDePresentacion(p)}`} keyboardType="number-pad"
                            onChangeText={ponerCantidad(p.value)} onSiguiente={siguiente(`c:${p.value}`)} style={{ fontSize: 22, fontWeight: '700' }} />
                        </View>
                      )}
                    </View>
                  ))}
                  {total > 0 ? <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{`Total: ${formatQty(total)} ${total === 1 ? 'unidad' : 'unidades'}`}</Text> : null}
                </View>
              ) : (
                <Fila rotulo="Cuántos hay">
                  <Campo multiline={false} ref={(r) => { campos.current.cantidad = r; }} selectTextOnFocus value={f.cantidad}
                    keyboardType="number-pad" onChangeText={(v) => poner('cantidad')(v.replace(/[^\d]/g, ''))} onSiguiente={siguiente('cantidad')}
                    style={{ fontSize: 22, fontWeight: '700' }} />
                </Fila>
              )}
              {!sinProducto && sinUnidadSuelta(pres) ? <Aviso texto="Cuenta sólo lo completo. Si hay unidades sueltas, avísale a administración." /> : null}
              {varias && (pideVineta || pideNuestro) ? (
                <Fila rotulo={pideNuestro ? 'La viñeta y el costo son de' : 'La viñeta es de'}>
                  <CampoDeEleccion texto={porPres} onPress={() => setEligiendo('precio')} />
                </Fila>
              ) : null}
              {pideVineta ? (
                <Fila rotulo={`Viñeta por ${porPres}, si trae $`}>
                  <Campo multiline={false} ref={(r) => { campos.current.vineta = r; }} selectTextOnFocus value={f.vineta}
                    keyboardType="decimal-pad" onChangeText={ponerPrecio('vineta')} onSiguiente={siguiente('vineta')} />
                </Fila>
              ) : null}
              {pideNuestro ? (
                <Fila rotulo={sabido.cambiar ? `Costo nuevo por ${porPres} $` : `Costo por ${porPres} (opcional) $`}>
                  <Campo multiline={false} autoFocus={sabido.cambiar} ref={(r) => { campos.current.nuestro = r; }} selectTextOnFocus value={f.nuestro}
                    keyboardType="decimal-pad" onChangeText={ponerPrecio('nuestro')} onSiguiente={siguiente('nuestro')} />
                </Fila>
              ) : null}
              <Conocidos titulo={`Viñetas que ya tenemos por ${porPres}`} onElegir={pideVineta ? (v) => ponerPrecio('vineta')(String(v)) : null}
                opciones={vinetas.map((v) => ({ k: String(v), valor: v, texto: formatMoney(v) }))} />
              {sabido.costo > 0 ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{`Costo por ${porPres}: ${formatMoney(sabido.costo)}`}</Text>
                  {guardaVineta && sabido.cambiar ? <Enlace color={MARCA.azulClaro} texto={cambiaCosto ? 'No cambiar' : 'Cambiar'} onPress={() => { setCambiaCosto(!cambiaCosto); setF((x) => ({ ...x, nuestro: '' })); }} /> : null}
                </View>
              ) : null}
              </>)}
              <TopeDeFoco alRecibir={alPrimero} />
            </ScrollView>
          )}
          {/* Fijos abajo: con varias casillas y el teclado abierto quedarían tapados. */}
          {pres == null || sinPresentacion ? null : (
            <View style={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: 14, gap: 10 }}>
              {error ? <Aviso tono="freno" texto={error} /> : null}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                {recontar ? null : <BotonGrande texto="Otro lote" borde deshabilitado={guardando} onPress={() => guardar(true)} />}
                <View style={{ flex: 1 }}>
                  <BotonGrande texto={guardando ? 'Guardando…' : aviso?.vencido ? 'Guardar como vencido' : recontar ? 'Guardar' : aMano ? 'Guardar y seguir' : 'Guardar y escanear'} deshabilitado={guardando} onPress={() => guardar()} />
                </View>
              </View>
              {recontar ? <Text style={{ color: colorSistema.texto2, fontSize: 13, textAlign: 'center' }}>Al guardar, se reemplaza lo que estaba contado.</Text> : null}
            </View>
          )}
        </KeyboardAvoidingView>
        <ElegirDeLista visible={!!eligiendo} titulo={eligiendo === 'precio' ? 'Es de' : 'Se cuenta por'} valor={eligiendo === 'precio' ? precioDe : f.presentacion}
          opciones={(pres ?? []).map((p) => ({ id: p.value, label: p.label, detalle: `${p.factor} ${p.factor === 1 ? 'unidad' : 'unidades'}` }))}
          onElegir={(v) => poner(eligiendo === 'precio' ? 'precioDe' : 'presentacion')(v)} onCerrar={() => setEligiendo(false)} />
      </ConAurora>
    </Modal>
  );
}
