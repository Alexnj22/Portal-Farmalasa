// Contar por zonas, NATIVO (2026-12-22): varias personas cuentan una sucursal
// a la vez, cada una en su zona. De pie y con una mano: tocar la zona,
// escanear, escribir cuántos hay y la cámara otra vez.
//
// La zona, el avance y lo que espera internet están siempre arriba; «Escanear»
// y «Buscar», siempre abajo, al alcance del pulgar. El conteo se baja al
// entrar (`bajarConteo`) y lo contado sale por su cola: sin internet no se
// detiene nadie. A ciegas: aquí nunca se dice cuánto espera el sistema.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, AppState, Platform, ScrollView, Text, View } from 'react-native';
import { Stack, useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@nucleo/context/AuthContext';
import { anularCaptura, buscarEnConteo, quitarDeLaColaDelConteo, reintentarDelConteo, terminarZona } from '@nucleo/data/conteoPorZonas';
import { loteDeCaptura } from '@nucleo/utils/capturaPorZonas';
import { numeroDeEstante } from '@nucleo/utils/estantes';
import { useConteoPorZonas } from '@nucleo/hooks/useConteoPorZonas';
import { useConteoEnVivo, useRepetidosDelConteo } from '@nucleo/hooks/useConteoEnVivo';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mesAnioTexto } from '@nucleo/utils/fecha';
import { hora12 } from '@nucleo/utils/hora';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { Presionable as Pressable } from '../../componentes/Tocable';
import Avatar from '../../componentes/Avatar';
import Escaner from '../../componentes/Escaner';
import FijoArriba from '../../componentes/FijoArriba';
import { useOcultarBurbuja } from '../../componentes/chat/acompanante';
import { BARRA_FIJA } from '../../componentes/PilaDePestana';
import Refrescar from '../../componentes/inventarioInicial/piel/Refrescar';
import { colorSistema } from '../../componentes/inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando, Seccion, Vacio } from '../../componentes/inventarioInicial/piel/Piezas';
import { CampoDeEleccion, ElegirDeLista } from '../../componentes/inventarioInicial/piel/carga';
import { avisarContado, avisarFallo } from '../../componentes/inventarioInicial/confirmar';
import { MARCA } from '../../componentes/inventarioInicial/piel/marca';
import FotoDeProducto from '../../componentes/inventarioInicial/FotoDeProducto';
import HojaDeCaptura from '../../componentes/conteos/porZonas/HojaDeCaptura';
import Repetidos from '../../componentes/conteos/Repetidos';
import EnVivo from '../../componentes/conteos/EnVivo';
import { BarraDeAvance, EditarZonas, TarjetaDeZona } from '../../componentes/conteos/porZonas/Zonas';
import { fallo, listo } from '../../componentes/Progreso';

// Entre cerrar una hoja y abrir la cámara: iOS no abre un modal mientras otro se está yendo.
const RESPIRO = 450;

function Captura({ c, estante, primero, onReintentar, onCorregir, onQuitar }) {
  const sub = [estante, c.presentacion?.toLowerCase(), loteDeCaptura(c), c.vence ? mesAnioTexto(c.vence) : null, Number(c.precio) > 0 ? formatMoney(c.precio) : null].filter(Boolean).join(' · ');
  return (
    <Pressable onPress={onCorregir} disabled={!onCorregir} onLongPress={onQuitar} accessibilityRole={onCorregir ? 'button' : undefined}
      accessibilityHint={onQuitar ? 'Toca para corregirlo. Mantén presionado para quitarlo' : undefined}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 8, borderTopWidth: primero ? 0 : 0.5, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
      <FotoDeProducto uri={c.foto} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }} numberOfLines={2}>{c.producto}</Text>
        <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{c.vencidos ? <Text style={{ color: MARCA.rojo, fontWeight: '700' }}>{'Vencido · '}</Text> : null}{sub}</Text>
        {c.error ? (<>
          <Text style={{ color: MARCA.rojo, fontSize: 14 }}>{c.error}</Text>
          <Pressable onPress={onReintentar} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }}><Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600' }}>Intentar de nuevo</Text></Pressable>
        </>)
          : c.enEspera ? <Text style={{ color: MARCA.ambar, fontSize: 14, fontWeight: '600' }}>Por enviar</Text>
            : c.contado_por ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Avatar empleado={{ id: c.contado_por.id, name: c.contado_por.nombre, photo: c.contado_por.photo_url }} tamano={20} pendientes={false} />
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${shortEmployeeName(c.contado_por.nombre)} · ${hora12(new Date(c.contado_el))}`}</Text>
              </View>
            ) : null}
      </View>
      <Text style={{ color: colorSistema.texto, fontSize: 22, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatQty(c.cantidad)}</Text>
    </Pressable>
  );
}

export default function ConteoPorZonas() {
  const { id: conteoId } = useLocalSearchParams();
  const { user } = useAuth();
  const { bottom } = useSafeAreaInsets();
  useOcultarBurbuja();   // la barra de abajo quedaría tapada
  const {
    datos, setDatos, error, zona, tomando, bajado, lista, cola, esperan, enEsta, cargandoCapturas, abierto, dirige, avance,
    estantes, estante, estantesDeAqui, ponerEstante,
    cargar, bajar, recargar, enviar: enviarCola, abrirZona: tomar, salir,
  } = useConteoPorZonas(conteoId);
  const enfocada = useIsFocused();
  const vivo = useConteoEnVivo({ tipo: 'n', id: conteoId, yo: user?.id, activo: abierto && enfocada });
  // Quien dirige ve, al entrar o salir de una zona, lo que contaron dos personas.
  const { repetidos, releer: leerRepetidos } = useRepetidosDelConteo(conteoId, dirige && abierto && !zona);
  const [recargando, setRecargando] = useState(false);
  const [escaneando, setEscaneando] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [texto, setTexto] = useState('');
  const [desconocido, setDesconocido] = useState(null);
  const [varios, setVarios] = useState(null);
  const [hoja, setHoja] = useState(null);             // { producto, corregir, aMano }
  const [editando, setEditando] = useState(false);
  const [eligiendoEstante, setEligiendoEstante] = useState(false);

  const enviar = useCallback(async (manual = false) => {
    const r = await enviarCola();
    if (!manual) return;
    if (r.sinSenal) fallo('Sin internet', 'Lo contado sigue en el teléfono. Sale solo cuando vuelva.');
    else if (r.deOtraPersona) fallo('Lo contó otra persona', 'Sale cuando esa persona entre en este teléfono.');
    else if (r.enviadas) listo('Enviado', `${r.enviadas} ${r.enviadas === 1 ? 'producto' : 'productos'}`);
  }, [enviarCola]);
  useFocusEffect(useCallback(() => { enviar(); }, [enviar]));
  useEffect(() => {
    const s = AppState.addEventListener('change', (e) => { if (e === 'active') enviar(); });
    return () => s.remove();
  }, [enviar]);

  // Sale de lo que ya está en el teléfono: contesta en el momento, también sin internet.
  const resultados = useMemo(() => {
    const q = texto.trim();
    if (q.length < 2 || !bajado) return [];
    const r = buscarEnConteo(conteoId, q);
    return [...r.porCodigo, ...r.porNombre];
  }, [texto, conteoId, bajado]);

  const abrirZona = (z) => {
    const entrar = async () => {
      const r = await tomar(z);
      if (r.error) fallo('No se pudo abrir', r.error);
    };
    if (z.estado !== 'LISTA') { entrar(); return; }
    Alert.alert(`${z.nombre} ya está terminada`, '¿Quieres seguir contando ahí?', [{ text: 'Cancelar', style: 'cancel' }, { text: 'Seguir contando', onPress: entrar }]);
  };
  const salirDeZona = () => { salir(); setBuscando(false); setTexto(''); setDesconocido(null); };
  const terminar = () => Alert.alert(`¿Terminar ${zona.nombre}?`, 'Revisa que no quede nada en el estante sin contar.', [
    { text: 'Seguir contando', style: 'cancel' },
    { text: 'Terminar', onPress: async () => {
      const r = await terminarZona(zona.id);
      if (r.error) { fallo('No se pudo terminar', r.error); return; }
      listo('Zona terminada', zona.nombre);
      salirDeZona();
    } },
  ]);

  const leido = async (codigo) => {
    // La etiqueta del estante: la cámara sigue abierta para el primer producto.
    const numero = numeroDeEstante(codigo);
    if (numero != null) {
      const r = ponerEstante(numero);
      if (!r.error) { avisarContado(); return true; }
      avisarFallo();
      setEscaneando(false);
      setTimeout(() => Alert.alert('No es de aquí', r.error), RESPIRO);
      return true;
    }
    const encontrados = buscarEnConteo(conteoId, String(codigo)).porCodigo;
    setEscaneando(false);
    setTimeout(() => {
      if (encontrados.length === 1) { setDesconocido(null); setHoja({ producto: encontrados[0] }); }
      else if (encontrados.length > 1) setVarios({ codigo, productos: encontrados });
      else { setDesconocido(String(codigo)); setTexto(''); setBuscando(true); }
    }, RESPIRO);
    return true;
  };
  const guardado = ({ enEspera }) => {
    const h = hoja;
    setHoja(null);
    if (!enEspera) { vivo.conto(h.producto.id); recargar(); }
    setTexto(''); setDesconocido(null);
    if (h.corregir) return;
    if (h.aMano) { setBuscando(true); return; }
    setBuscando(false);
    setTimeout(() => setEscaneando(true), RESPIRO);
  };
  const corregir = (c) => {
    const producto = buscarEnConteo(conteoId, null, c.producto_id).porId;
    if (!producto) { fallo('No se pudo abrir', 'Desliza hacia abajo para actualizar e intenta de nuevo.'); return; }
    setHoja({ producto, corregir: c });
  };
  const quitar = (c) => Alert.alert('¿Quitarlo?', `${c.producto}: ${formatQty(c.cantidad)} deja de estar contado en ${zona.nombre}.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Quitar', style: 'destructive', onPress: async () => {
      if (c.enEspera || c.error) { quitarDeLaColaDelConteo(c.clave); return; }
      const r = await anularCaptura(c.id);
      if (r.error) { fallo('No se pudo quitar', r.error); return; }
      recargar();
    } },
  ]);
  // Lo de otra persona sólo lo cambia quien dirige; la base decide igual.
  const mio = (c) => abierto && (c.enEspera || c.error || c.contado_por?.id === user?.id || dirige);

  let cuerpo;
  if (!datos) {
    cuerpo = error ? (
      <View style={{ gap: 12 }}><Aviso tono="freno" texto={error} /><BotonGrande texto="Intentar de nuevo" borde onPress={cargar} /></View>
    ) : <Cargando />;
  } else if (!zona) {
    cuerpo = (<>
      {!abierto ? <Aviso tono="cuidado" texto="Este conteo ya no está abierto." /> : null}
      {error ? <Aviso tono="freno" texto={error} /> : null}
      {abierto ? <Repetidos tipo="n" id={conteoId} repetidos={repetidos} onCambio={() => { leerRepetidos(); cargar(); }} /> : null}
      {datos.zonas.map((z) => (
        <TarjetaDeZona key={z.id} zona={z} ocupada={tomando === z.id} enEspera={cola.filter((c) => c.zona_id === z.id).length} onPress={abierto && !tomando ? () => abrirZona(z) : undefined} />
      ))}
      {!datos.zonas.length ? (
        <Vacio titulo="Sin zonas" detalle={dirige ? 'Agrega los lugares donde se va a contar.' : 'Quien dirige el conteo todavía no las agrega.'} />
      ) : null}
      {dirige && abierto ? <BotonGrande texto={datos.zonas.length ? 'Cambiar zonas' : 'Agregar zonas'} borde={datos.zonas.length > 0} onPress={() => setEditando(true)} /> : null}
    </>);
  } else {
    const q = texto.trim();
    cuerpo = (<>
      {bajado?.error ? (
        <View style={{ gap: 8 }}><Aviso tono="cuidado" texto={bajado.error} /><BotonGrande texto="Intentar de nuevo" borde onPress={bajar} /></View>
      ) : null}
      {abierto && estantesDeAqui.length && q.length < 2 ? (
        <CampoDeEleccion texto={estante ? `${estante.zona} · ${estante.nombre}` : ''} vacio="Estante: escanéalo o elígelo" onPress={() => setEligiendoEstante(true)} />
      ) : null}
      {desconocido ? <Aviso tono="cuidado" texto={`El código ${desconocido} no está en este conteo. Búscalo por su nombre.`} /> : null}
      {buscando ? (
        <View style={{ gap: 6 }}>
          <Campo multiline={false} autoFocus value={texto} onChangeText={setTexto} placeholder="Nombre o código" autoCorrect={false} clearButtonMode="while-editing" style={{ minHeight: 52 }} />
          {resultados.map((p, i) => (
            <Pressable key={p.id} onPress={() => setHoja({ producto: p, aMano: true })} accessibilityRole="button"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 8, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
              <FotoDeProducto uri={p.foto} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{p.nombre}</Text>
                {p.laboratorio ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{p.laboratorio}</Text> : null}
              </View>
            </Pressable>
          ))}
          {q.length > 1 && !resultados.length ? <Text style={{ color: colorSistema.texto2, fontSize: 15, paddingVertical: 10 }}>Sin resultados. Prueba con otra palabra.</Text> : null}
        </View>
      ) : null}
      {q.length > 1 ? null : (<>
        {cargandoCapturas && !lista.length ? <Cargando /> : lista.length ? (
          <Seccion titulo="Lo último contado aquí" pie={lista.some(mio) ? 'Toca uno para corregirlo. Mantén presionado para quitarlo.' : undefined}>
            {lista.map((c, i) => <Captura key={c.clave ?? c.id} c={c} estante={c.ubicacion_id ? estantes.find((x) => Number(x.id) === Number(c.ubicacion_id))?.nombre : null} primero={!i} onReintentar={async () => { const r = await reintentarDelConteo(c.clave); if (r.enviadas) recargar(); }} onCorregir={mio(c) ? () => corregir(c) : undefined} onQuitar={mio(c) ? () => quitar(c) : undefined} />)}
          </Seccion>
        ) : buscando ? null : <Vacio titulo="Nada contado aquí todavía" detalle="Escanea el primer producto." />}
        {abierto && lista.length ? (
          <BotonGrande borde texto={enEsta ? `Falta enviar ${enEsta} para terminar` : `Terminar ${zona.nombre}`} deshabilitado={enEsta > 0} onPress={terminar} />
        ) : null}
      </>)}
    </>);
  }

  return (
    <>
      <Stack.Screen options={{ ...BARRA_FIJA, title: datos?.conteo?.sucursal ?? 'Conteo' }} />
      {avance ? (
        <FijoArriba>
          <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '700' }} numberOfLines={1}>{zona?.nombre ?? 'Zonas'}</Text>
                <Text style={{ color: colorSistema.texto2, fontSize: 15, fontVariant: ['tabular-nums'] }}>{zona ? avance.texto : `${avance.texto} en total`}</Text>
              </View>
              {zona ? (
                <Pressable onPress={salirDeZona} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}>
                  <Text style={{ color: MARCA.azulClaro, fontSize: 16, fontWeight: '600' }}>Cambiar zona</Text>
                </Pressable>
              ) : null}
            </View>
            <BarraDeAvance pct={avance.pct} />
            <EnVivo vivo={vivo} conocido={(p) => buscarEnConteo(conteoId, null, p).porId?.nombre} />
            {cola.length ? (
              <Pressable onPress={() => enviar(true)} accessibilityRole="button" accessibilityLabel={`${cola.length} por enviar. Enviar ahora`} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={{ color: MARCA.ambar, fontSize: 15, fontWeight: '600' }}>{esperan ? `${esperan} por enviar · Enviar ahora` : `${cola.length} sin guardar: revísalos abajo`}</Text>
              </Pressable>
            ) : null}
          </View>
        </FijoArriba>
      ) : null}
      <ScrollView contentInsetAdjustmentBehavior="automatic" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await Promise.all([recargar(), bajar(), enviar(), leerRepetidos()]); setRecargando(false); }} />}>
        {cuerpo}
      </ScrollView>
      {zona && abierto ? (
        <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 10, paddingBottom: Math.max(bottom, Platform.OS === 'android' ? 12 : 8), backgroundColor: colorSistema.fondo, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
          <View style={{ flex: 1 }}><BotonGrande borde texto={buscando ? 'Cerrar' : 'Buscar'} onPress={() => { setBuscando((b) => !b); setTexto(''); setDesconocido(null); }} /></View>
          <View style={{ flex: 2 }}><BotonGrande texto="Escanear" deshabilitado={!bajado || !!bajado.error} onPress={() => setEscaneando(true)} /></View>
        </View>
      ) : null}
      <Escaner visible={escaneando} titulo={zona?.nombre ?? 'Conteo'} ayuda={estante ? `Contando en ${estante.nombre}. Apunta al producto.` : estantesDeAqui.length ? 'Apunta a la etiqueta del estante o al producto.' : 'Apunta al código de barras del producto.'} pie={avance?.texto} onCodigo={leido} onCerrar={() => setEscaneando(false)} />
      <ElegirDeLista visible={!!varios} titulo={`El código ${varios?.codigo ?? ''} es de varios`} valor={null}
        opciones={(varios?.productos ?? []).map((p) => ({ id: p.id, label: p.nombre }))}
        onElegir={(v) => { const p = varios.productos.find((x) => String(x.id) === String(v)); setVarios(null); setTimeout(() => setHoja({ producto: p }), RESPIRO); }} onCerrar={() => setVarios(null)} />
      <ElegirDeLista visible={eligiendoEstante} titulo="¿En qué estante cuentas?" valor={estante?.id ?? null}
        opciones={[{ id: 0, label: 'Sin estante' }, ...estantesDeAqui.map((x) => ({ id: x.id, label: x.nombre, detalle: x.zona }))]}
        onElegir={(v) => ponerEstante(Number(v) || null)} onCerrar={() => setEligiendoEstante(false)} />
      {hoja && zona ? (
        <HojaDeCaptura conteoId={conteoId} zona={zona} estante={estante} producto={hoja.producto} simple={!!bajado?.simple} capturas={lista} corregir={hoja.corregir} aMano={!!hoja.aMano}
          puedeDirigir={dirige} userId={user?.id} vivo={vivo} onCerrar={() => setHoja(null)} onGuardado={guardado} />
      ) : null}
      {editando ? (
        <EditarZonas conteoId={conteoId} zonas={datos.zonas} onCerrar={() => setEditando(false)} onGuardado={(r) => { setEditando(false); setDatos(r); listo('Zonas guardadas'); }} />
      ) : null}
    </>
  );
}
