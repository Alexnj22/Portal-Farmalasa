// Revisar y aprobar un conteo, NATIVO (2026-12-23). Arriba, siempre a la vista,
// lo que falta; en la lista, qué recontar y qué diferencia no tiene motivo;
// abajo, «Aprobar». Se toca un renglón, se guarda y la hoja pasa al siguiente.
// Gemela de `RevisionDeConteoView` del portal.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Platform, ScrollView, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@nucleo/context/AuthContext';
import { vencidosPorApartar } from '@nucleo/data/conteoPorZonas';
import { useRevisionDeConteo } from '@nucleo/hooks/useRevisionDeConteo';
import { useStaffStore } from '@nucleo/store/staffStore';
import { avisoDeVencidos, dineroDe, textoDeDinero } from '@nucleo/utils/ajusteEnCaja';
import { PROBLEMA_DE_AJUSTE, rotuloDeAjuste } from '@nucleo/utils/conteoDeInventario';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatQty } from '@nucleo/utils/formatNumber';
import { PORQUE_NO_APRUEBA, TAREA, conSigno, esVencido, esperandoVentas, loteDelRenglon, queHacerConVencido } from '@nucleo/utils/revisionConteo';
import { Presionable as Pressable } from '../../componentes/Tocable';
import FijoArriba from '../../componentes/FijoArriba';
import { useOcultarBurbuja } from '../../componentes/chat/acompanante';
import { BARRA_FIJA } from '../../componentes/PilaDePestana';
import HojaDeAtender from '../../componentes/conteos/HojaDeAtender';
import FotoDeProducto from '../../componentes/inventarioInicial/FotoDeProducto';
import { avisarContado } from '../../componentes/inventarioInicial/confirmar';
import Refrescar from '../../componentes/inventarioInicial/piel/Refrescar';
import { colorSistema } from '../../componentes/inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Cargando, Seccion, Vacio } from '../../componentes/inventarioInicial/piel/Piezas';
import { MARCA } from '../../componentes/inventarioInicial/piel/marca';
import { fallo, listo as avisarListo, trabajando } from '../../componentes/Progreso';

function Renglon({ f, primero, eligiendo, elegida, onPress, onLongPress }) {
  const motivo = f.tarea === 'MOTIVO';
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} disabled={!onPress} accessibilityRole={eligiendo ? 'checkbox' : 'button'} accessibilityState={eligiendo ? { checked: elegida } : undefined}
      accessibilityLabel={`${f.producto}, ${loteDelRenglon(f)}, ${motivo ? `diferencia ${conSigno(f.diferencia)}` : TAREA[f.tarea].rotulo}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 8, borderTopWidth: primero ? 0 : 0.5, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
      {eligiendo ? (
        <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center', borderColor: elegida ? MARCA.azul : colorSistema.texto2, backgroundColor: elegida ? MARCA.azul : 'transparent' }}>
          {elegida ? <Text style={{ color: '#fff', fontSize: 14, fontWeight: '800' }}>✓</Text> : null}
        </View>
      ) : null}
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{f.producto}</Text>
        <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{esVencido(f) ? <Text style={{ color: MARCA.rojo, fontWeight: '700' }}>{'Vencido · '}</Text> : null}{loteDelRenglon(f)}</Text>
      </View>
      {motivo ? <Text style={{ color: f.diferencia < 0 ? MARCA.rojo : MARCA.verde, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{conSigno(f.diferencia)}</Text> : null}
    </Pressable>
  );
}

function Vencidos({ conteoId }) {
  const [r, setR] = useState(null);
  useEffect(() => {
    let vivo = true;
    vencidosPorApartar(conteoId).then((x) => { if (vivo) setR(x); });
    return () => { vivo = false; };
  }, [conteoId]);
  if (r?.error) return <Aviso tono="cuidado" texto={`No se pudo ver lo vencido. ${r.error}`} />;
  if (!r?.datos?.length) return null;
  return (
    <Seccion titulo="Vencidos por apartar" pie="Se encontraron en el estante de venta. Lo que sobra no entra a la venta.">
      {r.datos.map((x, i) => (
        <View key={x.item_id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: i ? 10 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
          <FotoDeProducto uri={x.foto} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{x.producto}</Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{loteDelRenglon(x)}</Text>
            {queHacerConVencido(x) ? <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '600' }}>{queHacerConVencido(x)}</Text> : null}
          </View>
          <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatQty(x.cantidad)}</Text>
        </View>
      ))}
    </Seccion>
  );
}

/** Lo que va a mover un conteo que ajusta el inventario: se aprueba leyéndolo. */
function textoDelAjuste(plan, vencidos) {
  const productos = plan?.productos ?? [];
  // Todos, también los que frenan (un lote que entró después: la base no deja aprobar).
  const avisos = plan?.problemas ?? [];
  const lineas = productos.slice(0, 12).map((p) => `${p.producto ?? p.erp_product_id}${p.a_medio_contar ? ' (no se ajusta, faltan lotes por contar)' : ''}\n${(p.lineas ?? []).map((l) => `  ${rotuloDeAjuste(l)}`).join('\n')}`);
  const porAutorizar = productos.filter((p) => !p.a_medio_contar);
  const cuerpo = productos.length
    ? `Paso 1 de 2. Aprobar no cambia la caja. Después autorizas ${porAutorizar.length} ${porAutorizar.length === 1 ? 'producto' : 'productos'}:\n\n${lineas.join('\n')}${productos.length > 12 ? `\n…y ${productos.length - 12} más` : ''}`
    : 'No hay diferencias. No habrá nada que autorizar en la caja.';
  const extra = [textoDeDinero(dineroDe(porAutorizar)), vencidos?.error ? `No se pudo ver lo vencido. ${vencidos.error}` : avisoDeVencidos(vencidos?.datos)].filter(Boolean);
  const todo = [cuerpo, ...extra].join('\n\n');
  return avisos.length ? `${todo}\n\nRevisa antes:\n${avisos.map((a) => `• ${a.producto ?? a.erp_product_id}: ${PROBLEMA_DE_AJUSTE[a.tipo] ?? a.tipo}`).join('\n')}` : todo;
}

export default function RevisionDeConteo() {
  const { id: conteoId } = useLocalSearchParams();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  useOcultarBurbuja();   // la barra de abajo quedaría tapada
  const { hasPermission } = useAuth();
  const { datos, error, filas, falta, listo, cargar, recontar, motivar, cerrarProducto } = useRevisionDeConteo(conteoId);
  const fetchConteoDetalle = useStaffStore((s) => s.fetchConteoDetalle);
  const fetchConteoCajaPlan = useStaffStore((s) => s.fetchConteoCajaPlan);
  const aprobarConteo = useStaffStore((s) => s.aprobarConteoInventario);
  const puedeAtender = hasPermission('conteo_inventario', 'can_approve') || hasPermission('conteo_inventario_recontar');
  const [conteo, setConteo] = useState(null);
  const [sinConteo, setSinConteo] = useState('');
  const [recargando, setRecargando] = useState(false);
  const [hoja, setHoja] = useState(null);            // { filas, previo }
  const [elegidas, setElegidas] = useState(null);    // null: no se está eligiendo
  const [ocupado, setOcupado] = useState(false);

  const leerConteo = useCallback(() => fetchConteoDetalle(conteoId).then((c) => { setConteo(c); setSinConteo(''); }).catch((e) => setSinConteo(mensajeAmigable(e))), [conteoId, fetchConteoDetalle]);
  useEffect(() => { leerConteo(); }, [leerConteo]);

  const grupos = useMemo(() => ['A_MEDIAS', 'RECONTAR', 'MOTIVO'].map((t) => ({ t, filas: filas.filter((f) => f.tarea === t) })).filter((g) => g.filas.length), [filas]);
  // Lo elegido que ya se atendió no cuenta.
  const paraMotivo = elegidas ? filas.filter((f) => f.tarea === 'MOTIVO' && elegidas.has(f.item_id)) : [];
  const alternar = (f) => setElegidas((x) => { const n = new Set(x); if (!n.delete(f.item_id)) n.add(f.item_id); return n; });

  // Guardado: la hoja sigue con el que ocupa ese lugar, o se cierra si no queda nada.
  const seguir = (r, i, previo) => {
    avisarContado();
    setElegidas(null);
    const sigue = r.quedan?.[Math.min(i, r.quedan.length - 1)];
    setHoja(sigue ? { filas: [sigue], previo } : null);
    return r;
  };
  const lugar = (f) => Math.max(0, filas.findIndex((x) => x.item_id === f.item_id));
  const guardarRecuento = async (f, partes, nota) => {
    const r = await recontar(f, partes, nota);
    if (r.error) return r;
    const d = r.datos?.diferencia;
    // Arriba quedan los otros lotes de ese producto: se siguen de una vez.
    return seguir(r, 0, `${f.producto}: ${r.datos?.por_recontar ? 'se volvió a mover, hay que recontarlo otra vez.' : d ? `guardado, diferencia ${conSigno(d)}.` : 'guardado, cuadra.'}`);
  };
  const guardarMotivo = async (fs, motivo, nota) => {
    const r = await motivar(fs, motivo, nota);
    return r.error ? r : seguir(r, lugar(fs[0]), fs.length === 1 ? `${fs[0].producto}: motivo guardado.` : `Motivo guardado en ${fs.length} diferencias.`);
  };
  const cerrarElProducto = async (f) => {
    const r = await cerrarProducto(f);
    return r.error ? r : seguir(r, 0, `${f.producto}: cerrado.`);
  };

  const aprobar = async () => {
    let mensaje = 'Queda cerrado y firmado.';
    if (conteo?.aplica_en_caja) {
      setOcupado(true);
      try { mensaje = textoDelAjuste(...await Promise.all([fetchConteoCajaPlan(conteoId), vencidosPorApartar(conteoId)])); } catch (e) { fallo('No se pudo leer el ajuste', mensajeAmigable(e)); return; } finally { setOcupado(false); }
    }
    Alert.prompt('Aprobar conteo', `${mensaje}\n\nNota (opcional):`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Aprobar', onPress: async (nota) => {
        setOcupado(true);
        trabajando('Aprobando el conteo…');
        try {
          await aprobarConteo(conteoId, (nota || '').trim() || null);
          avisarListo('Conteo aprobado', conteo?.aplica_en_caja ? 'Falta autorizar lo que va a la caja.' : 'Queda cerrado y firmado.');
          router.back();
        } catch (e) { fallo('No se pudo aprobar', mensajeAmigable(e)); cargar(); }
        setOcupado(false);
      } },
    ], 'plain-text', '', 'default');
  };

  const enRevision = datos?.estado === 'FINALIZADO';
  const noAprueba = enRevision ? PORQUE_NO_APRUEBA[datos?.no_aprueba_porque] : null;
  const alTocar = (f) => {
    if (!puedeAtender) return undefined;
    if (!elegidas) return () => setHoja({ filas: [f] });
    return f.tarea === 'MOTIVO' ? () => alternar(f) : undefined;
  };
  return (
    <>
      <Stack.Screen options={{ ...BARRA_FIJA, title: conteo?.branches?.name ?? 'Revisar el conteo' }} />
      {enRevision ? (
        <FijoArriba>
          <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 3 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{filas.length ? `${formatQty(filas.length)} por atender` : listo ? 'Listo para aprobar' : 'Todavía no se puede aprobar'}</Text>
            {[...(filas.length ? falta.map((x) => x.texto) : []), noAprueba].filter(Boolean).map((t) => <Text key={t} style={{ color: colorSistema.texto2, fontSize: 14 }}>{t}</Text>)}
          </View>
        </FijoArriba>
      ) : null}
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, gap: 18, paddingBottom: 40 }}
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await Promise.all([cargar(), leerConteo()]); setRecargando(false); }} />}>
        {error ? <View style={{ gap: 12 }}><Aviso tono="freno" texto={error} /><BotonGrande borde texto="Intentar de nuevo" onPress={cargar} /></View> : null}
        {sinConteo && !conteo ? <View style={{ gap: 12 }}><Aviso tono="freno" texto={`No se pudo leer el conteo, y sin eso no se aprueba. ${sinConteo}`} /><BotonGrande borde texto="Intentar de nuevo" onPress={leerConteo} /></View> : null}
        {!datos ? (error ? null : <Cargando />) : !enRevision ? <Vacio titulo="Este conteo no está por aprobar" /> : (<>
          {grupos.map((g) => (
            <Seccion key={g.t} titulo={TAREA[g.t].titulo} pie={g.t === 'MOTIVO' && g.filas.length > 1 && puedeAtender && !elegidas ? 'Mantén presionado para elegir varias con el mismo motivo.' : undefined}>
              {g.filas.map((f, i) => (
                <Renglon key={f.item_id} f={f} primero={!i} eligiendo={!!elegidas && g.t === 'MOTIVO'} elegida={!!elegidas?.has(f.item_id)}
                  onPress={alTocar(f)} onLongPress={puedeAtender && g.t === 'MOTIVO' ? () => alternar(f) : undefined} />
              ))}
            </Seccion>
          ))}
          {!filas.length ? (
            <Vacio tono={falta.length ? undefined : 'bien'} titulo={falta.length ? falta[0].texto : 'Todo revisado'}
              detalle={falta.length ? [...falta.slice(1).map((x) => x.texto), esperandoVentas(datos) ? 'Si algo se vendió mientras se contaba, aparecerá aquí para recontarlo.' : null].filter(Boolean).join(' ') : datos.puede_aprobar ? 'Ya puedes aprobarlo.' : 'Falta que otra persona lo apruebe.'} />
          ) : null}
        </>)}
        {datos ? <Vencidos conteoId={conteoId} /> : null}
      </ScrollView>
      {elegidas || (enRevision && datos.puede_aprobar) ? (
        <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 10, paddingBottom: Math.max(bottom, Platform.OS === 'android' ? 12 : 8), backgroundColor: colorSistema.fondo, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
          {elegidas ? (<>
            <View style={{ flex: 1 }}><BotonGrande borde texto="Cancelar" onPress={() => setElegidas(null)} /></View>
            <View style={{ flex: 2 }}><BotonGrande texto={paraMotivo.length ? `Motivo para ${paraMotivo.length}` : 'Elige las diferencias'} deshabilitado={!paraMotivo.length} onPress={() => setHoja({ filas: paraMotivo })} /></View>
          </>) : <View style={{ flex: 1 }}><BotonGrande texto="Aprobar" color={MARCA.verde} deshabilitado={!listo || ocupado || !conteo} onPress={aprobar} /></View>}
        </View>
      ) : null}
      {hoja ? (
        <HojaDeAtender filas={hoja.filas} previo={hoja.previo} motivos={datos.motivos} pierdeAprobar={datos.puede_aprobar}
          onRecontar={guardarRecuento} onMotivo={guardarMotivo} onCerrarProducto={cerrarElProducto} onCerrar={() => setHoja(null)} />
      ) : null}
    </>
  );
}
