// La hoja de un producto contado en el inventario inicial. Hecha para una mano y
// de pie: cada campo trae su teclado, «Siguiente» salta al próximo y el botón
// grande guarda y vuelve a la cámara.
//
// Varios lotes a la vez (2026-12-29): uno abierto y los demás cerrados, que se
// tocan para corregirlos. Cada lote lleva sus presentaciones, y cada presentación
// su cantidad y su viñeta. Un solo «Guardar» los manda todos; hasta entonces lo
// escrito queda guardado en el teléfono. El estado vive en `useLotesDeLaHoja`,
// el mismo de la página.
//
// Se guarda por la cola del teléfono (`anotarVariasConCola`): sin señal queda
// guardado ahí y sale solo después. `recontar`: una línea que ya estaba y se
// corrige; al guardar la nueva, la vieja se anula.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { escuchar } from '@plataforma/eventos';
import { EVENTO_COLA_INVENTARIO_INICIAL, anotarVariasConCola, colaDeInventarioInicial } from '@nucleo/data/inventarioInicialCola';
import { loConocidoDelProducto, ponerCostoDeInventarioInicial, presentacionesParaInventarioInicial } from '@nucleo/data/inventarioInicial';
import {
  avisoDeVence, loteEscrito, lotesParaElegir, venceDeCaja, venceEnCaja, vinetasConocidas, srsDeLinea, srsParaGuardar, srsValido, textoDeSrs, textoDeSrsGuardado,
} from '@nucleo/utils/inventarioInicial';
import { aNumero, botonesDePregunta, costoDeLaHoja, estaVacio, faltaEn, resumenDeRenglon, textoDeGuardar, unidadesDe } from '@nucleo/utils/lotesDeLaHoja';
import { cantidadDePresentacion, deMayorAMenor, nombreDePresentacion, sinUnidadSuelta } from '@nucleo/utils/conteoPorPresentacion';
import { clearDraft, loadDraft, saveDraft } from '@nucleo/utils/draftUtils';
import { hoySV, mesAnioTexto } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { useProductoEnVivo } from '@nucleo/hooks/useConteoEnVivo';
import { useLotesDeLaHoja } from '@nucleo/hooks/useLotesDeLaHoja';
import { Presionable as Pressable } from '../Tocable';
import MesAnio from './piel/MesAnio';
import FotoDeProducto from './FotoDeProducto';
import BuscarEnSrs from './BuscarEnSrs';
import ConAurora from './piel/ConAurora';
import IconoFijo from './piel/IconoFijo';
import { iconoDe } from '../../tema/iconos';
import EncabezadoDeHoja from './piel/EncabezadoDeHoja';
import { colorSistema } from './piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando } from './piel/Piezas';
import { Rotulo } from './piel/carga';
import { MARCA } from './piel/marca';
import TopeDeFoco from './TopeDeFoco';
import Conocidos from './Conocidos';
import { avisarContado, avisarEnEspera, avisarFallo } from './confirmar';

const IOS = Platform.OS === 'ios';
// «0827» → «08/27» mientras se escribe.
const conBarra = (t) => {
  const d = String(t).replace(/\D/g, '').slice(0, 6);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
};
// Un producto por identificar se cuenta sin presentación.
const SIN_PRESENTACION = [{ value: 'una', label: null, factor: 1 }];
const SIN_FILAS = [];

function Fila({ rotulo, children, flex = 1 }) {
  return <View style={{ gap: 4, flex }}><Rotulo>{rotulo}</Rotulo>{children}</View>;
}

/** Una acción de texto, con 44 pt de alto. */
function Accion({ texto, color = MARCA.azulClaro, onPress, etiqueta }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={etiqueta ?? texto}
      style={({ pressed }) => ({ minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 8, opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ color, fontSize: 15, fontWeight: '600' }}>{texto}</Text>
    </Pressable>
  );
}

/** Un lote cerrado: lo que lleva y, si le falta algo, qué. Se toca para abrirlo. */
function LoteCerrado({ resumen, estado, pendiente = false, falta, onPress }) {
  const partes = resumen.partes.map((p) => `${p.texto}${p.vineta ? ` a ${formatMoney(p.vineta)}` : ''}`).join(', ');
  const titulo = [resumen.titulo, resumen.vence ? venceEnCaja(resumen.vence) : null].filter(Boolean).join(' · ');
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityHint={onPress ? 'Abrir para corregir' : undefined}
      accessibilityLabel={[titulo, partes, falta, estado].filter(Boolean).join('. ')}
      style={({ pressed }) => ({ minHeight: 56, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10, gap: 10, flexDirection: 'row', alignItems: 'center', backgroundColor: colorSistema.acentoTinte, opacity: pressed ? 0.6 : 1 })}>
      <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{titulo}</Text>
      {partes ? <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{partes}</Text> : null}
      {falta ? <Text style={{ color: MARCA.ambar, fontSize: 15, fontWeight: '600' }}>{falta}</Text> : null}
      {resumen.vencido ? <Text style={{ color: MARCA.rojo, fontSize: 15, fontWeight: '600' }}>Vencido</Text> : null}
      {estado ? <Text style={{ color: pendiente ? MARCA.ambar : colorSistema.texto2, fontSize: 14, fontWeight: pendiente ? '600' : '400' }}>{estado}</Text> : null}
      </View>
      {onPress ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          <IconoFijo name={iconoDe('PenLine')} size={15} color={MARCA.azulClaro} />
          <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600' }}>Editar</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * `producto`: `{ id, nombre, regulado, perecedero, codigo_barras }`, o null si
 * se cuenta y se identifica después (`codigo` es el que se escaneó).
 * `aMano`: se escribió, no se escaneó (al guardar no vuelve a la cámara).
 * `onGuardado({ enEspera })` al terminar; `onSigue({ enEspera })` si guardó una
 * parte y la hoja sigue abierta; `onQuitado()` si se quitó algo ya guardado.
 * `avisoCodigo`: qué pasó con el código que no estaba (`{ tono, texto, deshacer }`).
 * `onSinPresentacion()`: contarlo sin elegir el producto, cuando no hay
 * presentación con qué contarlo.
 */
export default function HojaDeConteo(props) {
  const { producto, recontar = null } = props;
  const sinProducto = !producto;
  const [pres, setPres] = useState(sinProducto ? SIN_PRESENTACION : null);
  const [error, setError] = useState('');
  const [intento, setIntento] = useState(0);
  const { onCerrar, onSinPresentacion, codigo } = props;
  useEffect(() => {
    if (sinProducto) return undefined;
    let vivo = true;
    presentacionesParaInventarioInicial(producto.id).then((r) => {
      if (!vivo) return;
      setError(r.error || '');
      setPres(r.error ? [] : deMayorAMenor(r.presentaciones));
    });
    return () => { vivo = false; };
  }, [producto?.id, sinProducto, intento]);

  // Una sola ventana, mientras carga y después: iOS no abre una mientras otra se
  // está abriendo, y la pantalla quedaba sin responder.
  const alSalir = useRef(null);
  const [fija, setFija] = useState(false);
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!fija} onRequestClose={() => (alSalir.current ?? onCerrar)()}>
      {pres?.length ? <Hoja {...props} {...{ sinProducto, pres, alSalir, setFija }} /> : (
      <ConAurora>
        <EncabezadoDeHoja titulo={producto?.nombre ?? ''} subtitulo={codigo || producto?.codigo_barras || ''} onCerrar={onCerrar} />
        {pres == null ? <Cargando /> : (
          <View style={{ padding: 20, gap: 12 }}>
            {error ? <Aviso tono="freno" texto={error} /> : <Text style={{ color: colorSistema.texto, fontSize: 16 }}>Este producto no tiene presentaciones activas. {recontar ? 'Avísale a administración.' : 'Cuéntalo ahora y administración elige el producto después.'}</Text>}
            {/* Al corregir no: cambiaría un producto ya identificado por uno sin identificar. */}
            {recontar ? null : <BotonGrande texto="Contar ahora e identificar después" onPress={onSinPresentacion} />}
            {error ? <BotonGrande texto="Intentar de nuevo" borde onPress={() => { setError(''); setPres(null); setIntento((n) => n + 1); }} /> : null}
          </View>
        )}
      </ConAurora>
      )}
    </Modal>
  );
}

function Hoja({ alSalir, setFija, inventarioId, producto, sinProducto, pres, codigo, descripcion = '', srs: srsInicial = null, recontar = null, aMano = false, puedeVerCostos, guardaVineta = false, guardaSrs = false, vivo = null, onCerrar, onGuardado, onSigue, onQuitado, avisoCodigo = null, onDeshacerCodigo }) {
  const { top: arriba } = useSafeAreaInsets();
  const campos = useRef({});
  const lista = useRef(null);
  const hoy = hoySV();
  const llevaLote = !!producto?.regulado;
  const vence = !!(producto?.regulado || producto?.perecedero);
  const pideVineta = guardaVineta && !sinProducto;

  // Lo escrito sobrevive si la hoja se cierra. Sin producto, por el código de la caja.
  const borrador = `inventario-inicial:${inventarioId}:${producto?.id ?? `sin:${codigo || 'codigo'}`}`;
  const claveDeTexto = `${borrador}:texto`;
  const [deCaja, setDeCaja] = useState(() => (sinProducto && !recontar ? loadDraft(claveDeTexto) : null)
    ?? { descripcion: recontar?.descripcion || descripcion, srs: srsInicial ?? (recontar ? srsDeLinea(recontar) : null) });
  const [errorDeTexto, setErrorDeTexto] = useState('');

  const [conocido, setConocido] = useState(null);   // sus lotes, viñetas y costo ya guardados
  useEffect(() => {
    if (sinProducto) return undefined;
    let aqui = true;
    // Sin señal no llega nada y se escribe a mano: nunca frena el conteo.
    loConocidoDelProducto(producto.id, { conCostos: puedeVerCostos, inventarioId }).then((r) => { if (aqui) setConocido(r); }).catch(() => {});
    return () => { aqui = false; };
  }, [producto?.id, sinProducto, puedeVerCostos, inventarioId]);

  const enVivo = useProductoEnVivo(vivo, producto?.id ?? null);
  // Lo mío que todavía no sale del teléfono: también cuenta para «ya contaste».
  const [enCola, setEnCola] = useState(SIN_FILAS);
  const leerCola = useCallback(() => {
    if (sinProducto) return;
    setEnCola(colaDeInventarioInicial(inventarioId).filter((l) => l.productId === producto.id && !l.error)
      .map((l) => ({ clave: l.clave, cantidad: l.cantidad, presentacion: l.presentacion, factor: l.factor, lote: l.lote, vence: l.vence, vineta: l.vineta })));
  }, [inventarioId, producto?.id, sinProducto]);
  useEffect(() => { leerCola(); return escuchar(EVENTO_COLA_INVENTARIO_INICIAL, leerCola); }, [leerCola]);

  const [cambiaCosto, setCambiaCosto] = useState(false);   // corrige el costo que se escribió en este inventario
  const [activa, setActiva] = useState(null);              // la presentación en que se está escribiendo
  const conCosto = (costo, renglones) => costoDeLaHoja({ conocido: puedeVerCostos && !sinProducto ? conocido : null, presentaciones: pres, costo, renglones, guarda: guardaVineta, cambiando: cambiaCosto });

  const enfocar = (campo) => campos.current[campo]?.focus();
  const h = useLotesDeLaHoja({
    presentaciones: pres, llevaLote, vence, ya: enVivo.lineas, enCola, yo: vivo?.yo ?? null, editar: recontar, enCampo: venceEnCaja, borrador,
    base: {
      codigo: codigo || producto?.codigo_barras || null, productId: producto?.id ?? null, nombre: producto?.nombre ?? deCaja.descripcion.trim(),
      descripcion: sinProducto ? deCaja.descripcion.trim() : null, srs: guardaSrs ? srsValido(deCaja.srs) : null,
    },
    costos: (costo, renglones) => conCosto(costo, renglones).van,
    guardarCosto: (anotar, nuestro) => ponerCostoDeInventarioInicial(inventarioId, producto.id, anotar, nuestro || null),
    enfocar, mandar: (lineas) => anotarVariasConCola(inventarioId, lineas), releer: enVivo.releer,
    alGuardar: ({ enEspera, avisos }) => {
      if (sinProducto) clearDraft(claveDeTexto);
      if (avisos.length) Alert.alert('Se contó', avisos.join('\n'));
      if (enEspera) avisarEnEspera(); else avisarContado();
      onGuardado({ enEspera });
    },
    alGuardarParte: ({ enEspera, guardadas }) => {
      avisarFallo();
      const n = guardadas.find((g) => g.costoNuestro > 0)?.costoNuestro;
      if (n) { setConocido((x) => (x ? { ...x, costoEscrito: n } : x)); setCambiaCosto(false); }
      onSigue?.({ enEspera });
    },
    alQuitar: onQuitado,
    alSalir: () => { if (sinProducto) clearDraft(claveDeTexto); onCerrar(); },
  });

  // Lo que dice la caja, mientras haya algo escrito.
  useEffect(() => {
    if (sinProducto && !recontar && h.hayAlgo) saveDraft(claveDeTexto, deCaja);
  }, [sinProducto, recontar, h.hayAlgo, claveDeTexto, deCaja]);

  // La ventana es de quien la abrió: al cerrarla pregunta por lo escrito.
  const seQueda = h.guardando || h.hayAlgo;
  useEffect(() => { alSalir.current = h.salir; });
  useEffect(() => { setFija(seQueda); }, [seQueda, setFija]);
  useEffect(() => () => { alSalir.current = null; setFija(false); }, [alSalir, setFija]);

  // La pregunta de la hoja, con el diálogo del sistema.
  const { pregunta, responder } = h;
  const contestar = useRef(responder);
  useEffect(() => { contestar.current = responder; });
  useEffect(() => {
    if (!pregunta) return;
    const botones = botonesDePregunta(pregunta).map(({ id, ...b }) => ({ ...b, onPress: () => contestar.current(id) }));
    Alert.alert(pregunta.titulo, pregunta.detalle, IOS ? botones : botones.reverse(), { cancelable: true, onDismiss: () => contestar.current(null) });
  }, [pregunta]);

  const abierto = h.renglones.find((r) => r.k === h.abierto) ?? null;
  const presAbierta = pres.find((p) => p.value === activa) ?? pres[0];
  const lotes = abierto ? lotesParaElegir(conocido?.lotes, { texto: abierto.lote, hoy }) : [];
  const vinetas = vinetasConocidas(conocido, presAbierta);
  const aviso = abierto ? avisoDeVence(abierto.vence.trim() ? venceDeCaja(abierto.vence) : null, hoy) : null;
  const total = abierto && pres.length > 1 ? unidadesDe(abierto, pres) : 0;

  const { pres: presCosto, sabido, pide: pideCosto } = conCosto(h.costo, h.renglones);
  const porCosto = nombreDePresentacion(presCosto);

  const orden = [sinProducto ? 'descripcion' : null, ...(abierto ? ['lote', 'vence', ...pres.flatMap((p) => [`c:${p.value}`, pideVineta ? `v:${p.value}` : null])] : []), pideCosto ? 'costo' : null].filter(Boolean);
  const alPrimero = () => enfocar(sinProducto && !deCaja.descripcion ? 'descripcion' : orden[0]);
  // Android no abre el teclado si el foco llega mientras la hoja se abre.
  useEffect(() => {
    if (IOS) return undefined;
    const t = setTimeout(() => campos.current[sinProducto ? 'descripcion' : 'lote']?.focus(), 350);
    return () => clearTimeout(t);
  }, [sinProducto]);

  const usarLote = (l) => {
    h.cambiar(abierto.k, (r) => {
      const p = pres.length === 1 ? pres[0] : null;
      const suya = p && pideVineta && !aNumero(r.por[p.value]?.vineta) && Number(l.vineta) > 0 && Number(l.vineta_unidades) === Number(p.factor);
      return { lote: String(l.lote).toUpperCase(), vence: l.vence ? venceEnCaja(l.vence) : r.vence, ...(suya ? { por: { ...r.por, [p.value]: { cantidad: '', ...r.por[p.value], vineta: String(l.vineta) } } } : null) };
    });
    enfocar(l.vence ? `c:${pres[0].value}` : 'vence');
  };
  const guardar = () => {
    if (sinProducto && !deCaja.descripcion.trim()) { setErrorDeTexto('Escribe lo que dice la caja.'); enfocar('descripcion'); return; }
    h.guardar();
  };
  const siguiente = (k) => () => {
    // Un lote que ya conocemos trae su vencimiento.
    if (k === 'lote' && !abierto.vence) { const l = loteEscrito(conocido?.lotes, abierto.lote); if (l) { usarLote(l); return; } }
    let i = orden.indexOf(k) + 1;
    // Sin cantidad no hay viñeta que escribir: sigue la otra presentación.
    if (k.startsWith('c:') && !(aNumero(abierto.por[k.slice(2)]?.cantidad) > 0) && orden[i]?.startsWith('v:')) i += 1;
    if (orden[i]) enfocar(orden[i]); else guardar();
  };
  // iPhone: en un campo de texto el «Siguiente» es la tecla del teclado.
  const conTecla = (k) => ({ onSiguiente: siguiente(k), ...(IOS ? { returnKeyType: 'next', submitBehavior: 'submit', onSubmitEditing: siguiente(k) } : null) });
  const ref = (k) => (r) => { campos.current[k] = r; };

  const varios = h.renglones.length + h.anotados.length + h.enCola.length > 1;
  const puedeQuitar = abierto && (abierto.de || varios || !estaVacio(abierto));
  const deUno = aviso?.vencido ? 'Guardar como vencido' : recontar ? 'Guardar' : aMano ? 'Guardar y seguir' : 'Guardar y escanear';
  const error = errorDeTexto || h.error?.texto;
  const comoRenglon = (l) => ({ titulo: l.lote ? `Lote ${String(l.lote).toUpperCase()}` : 'Sin lote', vence: l.vence, vencido: false, partes: [{ texto: cantidadDePresentacion(l.cantidad, l), vineta: Number(l.vineta) || null }] });

  return (
      <ConAurora>
        <EncabezadoDeHoja titulo={producto?.nombre ?? 'Producto por identificar'} ocupado={h.guardando}
          subtitulo={[codigo || producto?.codigo_barras, llevaLote ? 'Lleva lote' : vence ? 'Vence' : null].filter(Boolean).join(' · ')}
          onCerrar={h.salir} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={IOS ? 'padding' : 'height'}
          // La hoja de iPhone no empieza en el borde de la pantalla: sin esto el teclado tapa los botones.
          keyboardVerticalOffset={IOS ? arriba + 6 : 0}>
          <ScrollView ref={lista} contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
            <TopeDeFoco arriba alRecibir={alPrimero} />
            {producto?.foto_url ? <View style={{ alignItems: 'center' }}><FotoDeProducto uri={producto.foto_url} lado={96} /></View> : null}
            {avisoCodigo ? (
              <View style={{ gap: 2 }}>
                <Aviso tono={avisoCodigo.tono} texto={avisoCodigo.texto} />
                {avisoCodigo.deshacer ? <View style={{ alignItems: 'flex-start' }}><Accion texto="Deshacer" etiqueta="Quitar el código de este producto" onPress={onDeshacerCodigo} /></View> : null}
              </View>
            ) : null}
            {h.recuperado ? <Aviso texto="Aquí está lo que habías escrito. Falta guardarlo." /> : null}
            {enVivo.abierto ? <Aviso tono="cuidado" texto={enVivo.abierto} /> : null}
            {!recontar && enVivo.textos.length ? <Aviso tono="cuidado" texto={enVivo.textos.slice(0, 4).join('\n')} /> : null}
            {sinProducto ? (
              <Fila rotulo="Qué dice la caja">
                <Campo multiline={false} ref={ref('descripcion')} autoFocus={IOS} value={deCaja.descripcion}
                  autoCapitalize="characters" onChangeText={(v) => { setErrorDeTexto(''); setDeCaja((x) => ({ ...x, descripcion: v })); }} {...conTecla('descripcion')} />
                {deCaja.srs ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
                    <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 14 }}>{textoDeSrsGuardado(deCaja.srs)}</Text>
                    <Accion texto="Quitar" etiqueta="Quitar el registro" onPress={() => setDeCaja((x) => ({ ...x, srs: null }))} />
                  </View>
                ) : <BuscarEnSrs texto={deCaja.descripcion} onElegir={(r) => { setErrorDeTexto(''); setDeCaja({ descripcion: textoDeSrs(r), srs: srsParaGuardar(r) }); }} />}
              </Fila>
            ) : null}

            {h.anotados.length || h.enCola.length ? (
              <View style={{ gap: 8 }}>
                <Rotulo>Lo que ya contaste</Rotulo>
                {h.anotados.map((l) => <LoteCerrado key={l.id} resumen={comoRenglon(l)} estado="Guardado" onPress={() => h.abrirAnotado(l)} />)}
                {h.enCola.map((l) => <LoteCerrado key={l.clave} resumen={comoRenglon(l)} estado="Por enviar" />)}
              </View>
            ) : null}

            {h.renglones.map((r) => (r.k !== h.abierto ? (
              <LoteCerrado key={r.k} resumen={resumenDeRenglon(r, pres, hoy)} estado={r.de ? 'Corregido, sin guardar' : 'Sin guardar'} pendiente falta={faltaEn(r, { presentaciones: pres, llevaLote, vence })?.corto} onPress={() => h.abrir(r.k)} />
            ) : (
              <View key={r.k} style={{ gap: 14, ...(varios ? { borderRadius: 18, borderWidth: 1.5, borderColor: MARCA.azul, padding: 14 } : null) }}>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  <Fila rotulo={llevaLote ? 'Lote' : 'Lote (si trae)'}>
                    <Campo multiline={false} ref={ref('lote')} autoFocus={IOS && !sinProducto} value={r.lote}
                      autoCapitalize="characters" autoCorrect={false} onChangeText={(v) => h.cambiar(r.k, { lote: v.toUpperCase() })} {...conTecla('lote')} />
                  </Fila>
                  <Fila rotulo={vence ? 'Vence (mes/año)' : 'Vence (si trae)'}>
                    <Campo multiline={false} ref={ref('vence')} value={r.vence} placeholder="mm/aa"
                      keyboardType="number-pad" onChangeText={(v) => h.cambiar(r.k, { vence: conBarra(v) })} onSiguiente={siguiente('vence')} />
                  </Fila>
                </View>
                {/* El mismo vencimiento, elegido del calendario de mes y año. */}
                <MesAnio valor={r.vence.trim() && venceDeCaja(r.vence) ? venceDeCaja(r.vence).slice(0, 7) : ''} onCambiar={(v) => h.cambiar(r.k, { vence: venceEnCaja(v) })} />
                {aviso ? <Aviso tono={aviso.vencido ? 'freno' : 'cuidado'} texto={`${aviso.texto}${aviso.vencido ? ' Revisa la fecha. Si es la de la caja, se cuenta como vencido.' : ''}`} /> : null}
                <Conocidos titulo="Lotes que ya tenemos" onElegir={usarLote}
                  opciones={lotes.map((l) => ({ k: `${l.lote}-${l.vence}`, valor: l, texto: `${String(l.lote).toUpperCase()}${l.vence ? ` · ${mesAnioTexto(l.vence)}` : ''}` }))} />
                {pres.map((p) => {
                  const suyo = r.por[p.value] ?? {};
                  const nombre = sinProducto ? null : nombreDePresentacion(p);
                  return (
                    <View key={p.value} style={{ gap: 6 }}>
                      {sinProducto ? null : <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '600' }}>{p.label}<Text style={{ color: colorSistema.texto2, fontSize: 14, fontWeight: '400' }}>{`  ${formatQty(p.factor)} ${Number(p.factor) === 1 ? 'unidad' : 'unidades'}`}</Text></Text>}
                      <View style={{ flexDirection: 'row', gap: 12 }}>
                        <Fila rotulo="Cuántos hay">
                          <Campo multiline={false} ref={ref(`c:${p.value}`)} selectTextOnFocus value={suyo.cantidad ?? ''} accessibilityLabel={nombre ? `Cuántos hay de ${nombre}` : 'Cuántos hay'} onFocus={() => setActiva(p.value)}
                            keyboardType="number-pad" onChangeText={(v) => h.cambiarPor(r.k, p.value, { cantidad: v.replace(/\D/g, '') })} onSiguiente={siguiente(`c:${p.value}`)}
                            style={{ fontSize: 22, fontWeight: '700' }} />
                        </Fila>
                        {pideVineta ? (
                          <Fila rotulo="Viñeta, si trae $">
                            <Campo multiline={false} ref={ref(`v:${p.value}`)} selectTextOnFocus value={suyo.vineta ?? ''} accessibilityLabel={`Viñeta por ${nombre}`} onFocus={() => setActiva(p.value)}
                              keyboardType="decimal-pad" onChangeText={(v) => h.cambiarPor(r.k, p.value, { vineta: v })} onSiguiente={siguiente(`v:${p.value}`)} />
                          </Fila>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
                {total > 0 ? <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{`Total: ${formatQty(total)} ${total === 1 ? 'unidad' : 'unidades'}`}</Text> : null}
                {pideVineta ? (
                  <Conocidos titulo={`Viñetas que ya tenemos por ${nombreDePresentacion(presAbierta)}`} onElegir={(v) => h.cambiarPor(r.k, presAbierta.value, { vineta: String(v) })}
                    opciones={vinetas.map((v) => ({ k: String(v), valor: v, texto: formatMoney(v) }))} />
                ) : null}
                {puedeQuitar ? <View style={{ alignItems: 'flex-start' }}><Accion texto="Quitar este lote" color={MARCA.rojo} onPress={() => h.quitar(r.k)} /></View> : null}
              </View>
            )))}

            <BotonGrande texto="Otro lote" borde deshabilitado={h.guardando} onPress={h.otroLote} />
            {!sinProducto && sinUnidadSuelta(pres) ? <Aviso texto="Cuenta sólo lo completo. Si hay unidades sueltas, avísale a administración." /> : null}
            {pideCosto ? (
              <Fila rotulo={sabido.cambiar ? `Costo nuevo por ${porCosto} $` : `Costo por ${porCosto} (opcional) $`}>
                <Campo multiline={false} ref={ref('costo')} selectTextOnFocus autoFocus={sabido.cambiar} value={h.costo?.valor ?? ''}
                  keyboardType="decimal-pad" onChangeText={(v) => h.setCosto(v ? { valor: v, de: presCosto.value } : '')} onSiguiente={siguiente('costo')} />
              </Fila>
            ) : null}
            {sabido.costo > 0 ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{`Costo por ${porCosto}: ${formatMoney(sabido.costo)}`}</Text>
                {guardaVineta && sabido.cambiar ? <Accion texto={cambiaCosto ? 'No cambiar' : 'Cambiar'} etiqueta={cambiaCosto ? 'No cambiar el costo' : 'Cambiar el costo'} onPress={() => { setCambiaCosto(!cambiaCosto); h.setCosto(''); }} /> : null}
              </View>
            ) : null}
            <TopeDeFoco alRecibir={alPrimero} />
          </ScrollView>
          {/* Fijo abajo: con varias casillas y el teclado abierto quedaría tapado. */}
          <View style={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: 14, gap: 10 }}>
            {error ? <Aviso tono="freno" texto={error} /> : null}
            <BotonGrande texto={h.guardando ? 'Guardando…' : textoDeGuardar(h.renglones, pres, deUno)} deshabilitado={h.guardando} onPress={guardar} />
          </View>
        </KeyboardAvoidingView>
      </ConAurora>
  );
}
