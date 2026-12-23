// Los estantes de una sucursal, NATIVO — la pestaña «Estantes» del portal: cada
// uno con su etiqueta, que sale en la caja de la sucursal. Al contar se escanea
// y lo contado queda en ese estante. No se borran, porque lo ya contado los
// nombra: se dejan de usar.
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { fetchBranchIdsConInventario } from '@nucleo/data/conteoInventario';
import { useEstantes } from '@nucleo/hooks/useEstantes';
import { ZONAS_COMUNES } from '@nucleo/utils/capturaPorZonas';
import { estantesPorZona, etiquetaDeEstante, faltaEnEstante, imprimirEtiquetas, nombreSiguiente, ordenSiguiente, porImprimir, anotarImpresos } from '@nucleo/utils/estantes';
import { formatQty } from '@nucleo/utils/formatNumber';
import { Presionable as Pressable } from '../../componentes/Tocable';
import { BARRA_FIJA } from '../../componentes/PilaDePestana';
import { fallo, listo, trabajando } from '../../componentes/Progreso';
import { imprimirEnLaSala } from '../../componentes/imprimir';
import ConAurora from '../../componentes/inventarioInicial/piel/ConAurora';
import EncabezadoDeHoja from '../../componentes/inventarioInicial/piel/EncabezadoDeHoja';
import Refrescar from '../../componentes/inventarioInicial/piel/Refrescar';
import { colorSistema } from '../../componentes/inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando, Ficha, Seccion, Vacio } from '../../componentes/inventarioInicial/piel/Piezas';
import { CampoDeEleccion, ElegirDeLista, Rotulo } from '../../componentes/inventarioInicial/piel/carga';

/** Agregar (varios seguidos) o cambiar uno. */
function HojaDeEstante({ estante, estantes, ocupado, puede, onGuardar, onImprimir, onCerrar }) {
  const [f, setF] = useState({ zona: estante?.zona ?? '', nombre: estante?.nombre ?? '' });
  const [error, setError] = useState('');
  const [agregado, setAgregado] = useState('');
  const poner = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setError(''); };
  const zonas = useMemo(() => {
    const usadas = estantesPorZona(estantes).map((z) => z.zona);
    return [...usadas, ...ZONAS_COMUNES.filter((n) => !usadas.some((u) => u.trim().toLowerCase() === n.toLowerCase()))].slice(0, 8);
  }, [estantes]);
  const guardar = async () => {
    const falta = faltaEnEstante(f, estantes, estante?.id);
    if (falta) { setError(falta.texto); return; }
    const r = await onGuardar(estante ?? { ...f, orden: ordenSiguiente(estantes, f.zona), activa: true }, f);
    if (r.error) { setError(r.error); return; }
    if (estante) { onCerrar(); return; }
    setAgregado(`${f.zona.trim()} · ${f.nombre.trim()}`);
    setF({ zona: f.zona, nombre: nombreSiguiente(f.nombre) });
  };
  const alternar = async () => {
    const r = await onGuardar(estante, { activa: !estante.activa });
    if (r.error) setError(r.error); else onCerrar();
  };
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!ocupado} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo={estante ? estante.nombre : 'Agregar estante'} subtitulo={estante?.zona} ocupado={ocupado} onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
            {puede ? (<>
              <View style={{ gap: 8 }}>
                <Rotulo>Zona</Rotulo>
                <Campo multiline={false} value={f.zona} maxLength={60} placeholder="Vitrina" onChangeText={poner('zona')} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {zonas.map((n) => <Ficha key={n} texto={n} activa={f.zona.trim().toLowerCase() === n.trim().toLowerCase()} onPress={() => poner('zona')(n)} />)}
                </View>
              </View>
              <View style={{ gap: 6 }}>
                <Rotulo>Estante</Rotulo>
                <Campo multiline={false} value={f.nombre} maxLength={60} placeholder="Estante 1" onChangeText={poner('nombre')} onSiguiente={guardar} />
              </View>
              {agregado ? <Aviso texto={`Agregado: ${agregado}`} /> : null}
              {error ? <Aviso tono="freno" texto={error} /> : null}
              <BotonGrande texto={ocupado ? 'Guardando…' : estante ? 'Guardar' : 'Agregar'} deshabilitado={ocupado} onPress={guardar} />
            </>) : null}
            {estante?.activa ? <BotonGrande borde texto="Imprimir etiqueta" deshabilitado={ocupado} onPress={() => { onCerrar(); onImprimir([estante]); }} /> : null}
            {estante && puede ? <BotonGrande borde texto={estante.activa ? 'Dejar de usar' : 'Volver a usar'} deshabilitado={ocupado} onPress={alternar} /> : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}

export default function Estantes() {
  const { user, hasPermission, getScope } = useAuth();
  const branches = useStaffStore((s) => s.branches);
  const puede = hasPermission('conteo_inventario', 'can_edit');
  const soloLaSuya = getScope?.('conteo_inventario') !== 'ALL';
  const [elegida, setElegida] = useState(user?.branchId ? String(user.branchId) : '');
  const [conInventario, setConInventario] = useState(null);
  const [eligiendo, setEligiendo] = useState(false);
  const [hoja, setHoja] = useState(null);           // { estante } o { nuevo }
  const [impresos, setImpresos] = useState([]);     // lo que ya salió mientras la pantalla está abierta
  const [recargando, setRecargando] = useState(false);
  useEffect(() => {
    if (soloLaSuya) return;
    fetchBranchIdsConInventario().then(({ data, error: e }) => { if (e) console.error('[estantes] sucursales', e); else setConInventario(new Set((data || []).map((r) => String(r.branch_id)))); });
  }, [soloLaSuya]);
  const opciones = useMemo(() => (branches ?? []).filter((b) => (soloLaSuya ? String(b.id) === elegida : !conInventario || conInventario.has(String(b.id))))
    .map((b) => ({ id: String(b.id), label: b.name })), [branches, soloLaSuya, elegida, conInventario]);
  const sucursal = opciones.some((o) => o.id === elegida) ? elegida : '';
  const nombre = opciones.find((o) => o.id === sucursal)?.label ?? '';
  const { estantes, error, guardando, cargar, guardar } = useEstantes(sucursal ? Number(sucursal) : null);
  const zonas = useMemo(() => estantesPorZona(estantes), [estantes]);

  const imprimir = async (lista) => {
    trabajando('Enviando…');
    const r = await imprimirEtiquetas(lista, nombre, (ticket, titulo) => imprimirEnLaSala(ticket, sucursal, titulo));
    // También la que sale sola: si era la última de su zona, el botón vuelve a ofrecerlas todas.
    setImpresos((x) => anotarImpresos(x, lista, r.ids));
    if (r.error) fallo(r.enviadas ? `Se enviaron ${r.enviadas} de ${lista.length}` : 'No se pudo imprimir', r.error);
    else listo(r.enviadas === 1 ? 'Etiqueta enviada' : `${r.enviadas} etiquetas enviadas`, r.faltan ? `Faltan ${r.faltan}. Cuando salgan éstas, vuelve a tocar el botón.` : `Sale en la caja de ${nombre}.`);
  };

  let cuerpo;
  if (!sucursal) cuerpo = <Vacio titulo="Elige una sucursal" detalle="Cada una tiene sus propios estantes." />;
  else if (error && !estantes) cuerpo = <View style={{ gap: 12 }}><Aviso tono="freno" texto={error} /><BotonGrande borde texto="Intentar de nuevo" onPress={cargar} /></View>;
  else if (!estantes) cuerpo = <Cargando />;
  else {
    cuerpo = (<>
      {puede ? <BotonGrande texto="Agregar estante" onPress={() => setHoja({ nuevo: true })} /> : null}
      {zonas.map((z) => {
        const enUso = z.estantes.filter((e) => e.activa);
        const siguen = porImprimir(enUso, impresos);
        return (
          <Seccion key={z.zona} titulo={z.zona}>
            {z.estantes.map((e, i) => (
              <Pressable key={e.id} onPress={() => setHoja({ estante: e })} disabled={!puede && !e.activa} accessibilityRole="button" accessibilityLabel={`${e.nombre}${e.activa ? '' : ', sin usar'}`}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: e.activa ? colorSistema.texto : colorSistema.texto2, fontSize: 17, fontWeight: '600' }}>{e.nombre}</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{[Number(e.productos) ? `${formatQty(e.productos)} ${Number(e.productos) === 1 ? 'producto' : 'productos'}` : 'Sin productos', e.activa ? null : 'Sin usar'].filter(Boolean).join(' · ')}</Text>
                </View>
                <Text style={{ color: colorSistema.texto2, fontSize: 18 }}>›</Text>
              </Pressable>
            ))}
            {enUso.length > 1 ? <View style={{ paddingVertical: 10 }}><BotonGrande borde texto={siguen.length === enUso.length ? `Imprimir ${enUso.length} etiquetas` : `Imprimir ${siguen.length === 1 ? 'la que falta' : `las ${siguen.length} que faltan`}`} onPress={() => imprimir(siguen)} /></View> : null}
          </Seccion>
        );
      })}
      {!zonas.length ? <Vacio titulo="Sin estantes" detalle={puede ? 'Agrega el primero y pega su etiqueta.' : 'Todavía no se agregan los de esta sucursal.'} /> : null}
    </>);
  }

  return (
    <>
      <Stack.Screen options={{ ...BARRA_FIJA, title: 'Estantes' }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 48 }}
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        {soloLaSuya ? null : <CampoDeEleccion texto={nombre} vacio="Elige la sucursal" onPress={() => setEligiendo(true)} />}
        {cuerpo}
      </ScrollView>
      <ElegirDeLista visible={eligiendo} titulo="Sucursal" valor={sucursal || null} opciones={opciones} onElegir={(v) => setElegida(String(v))} onCerrar={() => setEligiendo(false)} />
      {hoja ? (
        <HojaDeEstante key={hoja.estante?.id ?? 'nuevo'} estante={hoja.estante} estantes={estantes ?? []} ocupado={guardando} puede={puede} onGuardar={guardar} onImprimir={imprimir} onCerrar={() => setHoja(null)} />
      ) : null}
    </>
  );
}
