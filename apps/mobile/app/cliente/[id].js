// La ficha de un cliente, NATIVA — `FormClienteDetail.jsx` del portal: los
// datos fiscales y de contacto (editables con permiso) y su actividad
// (facturas, cuánto, primera y última compra, últimas facturas y los cambios).
//
// Las reglas son las del núcleo: `validarCliente` (formato sólo de lo que
// cambió; requeridos según la categoría), la cascada departamento → municipio
// → distrito (`normalizarGeo`) y `cambiosDeFicha` (sólo viaja lo que cambió).
// Guardar es `update_customer_fiscal`; si toca datos que se declaran a
// Hacienda, el sistema pide confirmarlo. Después se aplica en el sistema de la
// caja (`pushClienteAlErp`) sin hacer esperar: si no entra, queda en cola.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActionSheetIOS, Alert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../../componentes/Tocable';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { codigoDeError, fetchCreditoFiscalDeLaApp, fetchCustomerDetail, mensajeDeError, motivoSinAplicar, pushClienteAlErp, updateCustomerFiscal } from '@nucleo/data/customers';
import useCuentaPorConfirmar from '@nucleo/hooks/useCuentaPorConfirmar';
import { clienteTrasElDui, duiPorConfirmar, marcaDeCuenta } from '@nucleo/utils/duiVisto';
import { DEPARTAMENTOS, conciliarGeo, distritosDe, municipiosDe, normalizarGeo } from '@nucleo/data/elSalvadorGeo';
import { CAMPOS_FICHA, CATEGORIAS_CLIENTE, ETIQUETA_CAMPO, cambiosDeFicha, camposDeCategoria, camposRequeridos, cargarGiros, esContribuyente, giroDelCatalogo, validarCliente } from '@nucleo/utils/clienteValidacion';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { hora12 } from '@nucleo/utils/hora';
import { diaSV, fechaTexto } from '@nucleo/utils/fecha';
import useBorrador from '@nucleo/hooks/useBorrador';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Dato, Seccion } from '../../componentes/formulario/Piezas';
import { Pildora } from '../../componentes/avisos/Piezas';
import Segmentos from '../../componentes/Segmentos';
import Avatar from '../../componentes/Avatar';
import Vidrio from '../../componentes/Vidrio';
import { MARCA, FONDO_CONTROL } from '../../componentes/inicio/marca';
import { fallo, listo, trabajando } from '../../componentes/Progreso';
import { MAYUSCULAS } from '../../tema/mayusculas';
import { tomarDuiVisto } from '../../componentes/clientes/duiVisto';
import ElegirGiro from '../../componentes/clientes/ElegirGiro';
import HojaDeEleccion from '../../componentes/HojaDeEleccion';

const corta = (f) => (f ? fechaTexto(String(f).slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const TECLADO = { dui: 'number-pad', nit: 'number-pad', nrc: 'number-pad', phone: 'phone-pad', telefono2: 'phone-pad', retencion_pct: 'number-pad', email: 'email-address' };

// Elegir de una lista con la hoja del sistema. En Android es `HojaDeEleccion`
// (ver `Linea`): `ActionSheetIOS` no existe ahí y una alerta sólo pinta 3 botones.
function elegir(titulo, opciones, alElegir) {
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions({ title: titulo, options: [...opciones, 'Cancelar'], cancelButtonIndex: opciones.length },
      (i) => { if (i < opciones.length) alElegir(opciones[i]); });
  } else {
    Alert.alert(titulo, null, [...opciones.slice(0, 8).map((o) => ({ text: o, onPress: () => alElegir(o) })), { text: 'Cancelar', style: 'cancel' }]);
  }
}

function Linea({ campo, valor, onCambiar, editable, error, requerido, opciones, multilinea }) {
  const rotulo = `${ETIQUETA_CAMPO[campo] ?? campo}${requerido ? ' *' : ''}`;
  const [hoja, setHoja] = useState(false);
  return (
    <View style={{ gap: 4 }}>
      {hoja ? (
        <HojaDeEleccion titulo={ETIQUETA_CAMPO[campo] ?? campo} valor={valor || ''}
          opciones={(opciones || []).map((o) => ({ id: o, label: o }))}
          onElegir={(v) => { setHoja(false); onCambiar(v); }} onCerrar={() => setHoja(false)} />
      ) : null}
      <Text style={{ color: error ? MARCA.rojo : colorSistema.texto2, fontSize: 12, fontWeight: '700', textTransform: MAYUSCULAS, letterSpacing: 0.4 }}>{rotulo}</Text>
      {!editable ? (
        <Text style={{ color: colorSistema.texto, fontSize: 16 }}>{valor || '—'}</Text>
      ) : opciones ? (
        <Pressable onPress={() => (Platform.OS === 'android' ? setHoja(true) : elegir(ETIQUETA_CAMPO[campo], opciones, onCambiar))}
          style={({ pressed }) => ({ minHeight: 44, borderRadius: 12, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: FONDO_CONTROL, opacity: pressed ? 0.7 : 1 })}>
          <Text style={{ color: valor ? colorSistema.texto : colorSistema.texto2, fontSize: 16 }}>{valor || 'Elegir'}</Text>
        </Pressable>
      ) : (
        <Campo multiline={!!multilinea} value={String(valor ?? '')} onChangeText={onCambiar} keyboardType={TECLADO[campo]}
          autoCapitalize={campo === 'email' ? 'none' : campo === 'name' ? 'characters' : 'sentences'} autoCorrect={false}
          style={error ? { borderWidth: 1.5, borderColor: MARCA.rojo } : null} />
      )}
      {error ? <Text style={{ color: MARCA.rojo, fontSize: 12 }}>{error}</Text> : null}
    </View>
  );
}

// El giro se elige del catálogo del MH (`ElegirGiro`), nunca escrito a mano.
function LineaGiro({ valor, giros, editable, error, requerido, onAbrir }) {
  const delCatalogo = giroDelCatalogo(valor, giros);
  const fuera = !!String(valor ?? '').trim() && giros.length > 0 && !delCatalogo;
  const texto = delCatalogo ?? valor;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: error ? MARCA.rojo : colorSistema.texto2, fontSize: 12, fontWeight: '700', textTransform: MAYUSCULAS, letterSpacing: 0.4 }}>{`${ETIQUETA_CAMPO.giro ?? 'Giro'}${requerido ? ' *' : ''}`}</Text>
      {!editable ? (
        <Text style={{ color: colorSistema.texto, fontSize: 16 }}>{texto || '—'}</Text>
      ) : (
        <Pressable onPress={onAbrir} disabled={!giros.length}
          style={({ pressed }) => ({ minHeight: 44, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', backgroundColor: FONDO_CONTROL,
            borderWidth: error ? 1.5 : 0, borderColor: MARCA.rojo, opacity: pressed || !giros.length ? 0.7 : 1 })}>
          <Text style={{ color: texto ? colorSistema.texto : colorSistema.texto2, fontSize: 16 }}>{texto || (giros.length ? 'Busca la actividad económica' : 'Cargando actividades…')}</Text>
        </Pressable>
      )}
      {fuera ? <Text style={{ color: MARCA.ambar, fontSize: 12 }}>No está en el listado del MH</Text> : null}
      {error ? <Text style={{ color: MARCA.rojo, fontSize: 12 }}>{error}</Text> : null}
    </View>
  );
}

/** Los datos con que este cliente pide crédito fiscal desde la app, si son de otro (como el portal). */
function CreditoFiscalDeLaApp({ id }) {
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState(false);
  useEffect(() => {
    let vivo = true;
    fetchCreditoFiscalDeLaApp(id).then((x) => { if (vivo) setDatos(x); })
      .catch((e) => { console.error('cliente: crédito fiscal', e); if (vivo) setFallo(true); });
    return () => { vivo = false; };
  }, [id]);
  if (fallo) return <Seccion titulo="Datos para crédito fiscal"><Aviso texto="No se pudieron leer. Vuelve a abrir al cliente." /></Seccion>;
  if (!datos) return null;
  return (
    <Seccion titulo="Datos para crédito fiscal" pie="Este cliente pide crédito fiscal a nombre de otro. Lo cambia desde su app.">
      <Dato primero rotulo="A nombre de" valor={datos.nombre} fuerte />
      <Dato rotulo="NIT" valor={datos.nit || '—'} />
      <Dato rotulo="NRC" valor={datos.nrc || '—'} />
      <Dato rotulo="Giro" valor={datos.giro || '—'} />
      <Dato rotulo="Dirección" valor={datos.direccion || '—'} />
      <Dato rotulo="Ubicación" valor={datos.lugar || '—'} />
      <Dato rotulo="Actualizado" valor={`${corta(diaSV(datos.updated_at))}, ${hora12(datos.updated_at) || ''}`} />
    </Seccion>
  );
}

export default function FichaCliente() {
  const { id, completar: completarTexto } = useLocalSearchParams();
  // Quien abre la ficha para completar una venta (Preventa) dice qué falta:
  // `{ campos, motivo, rotulo, categoria? }` de `queCompletar`, como el
  // `formData.completar` del portal. Ahí se marca al abrir.
  const completar = useMemo(() => { try { return completarTexto ? JSON.parse(String(completarTexto)) : null; } catch { return null; } }, [completarTexto]);
  const { hasPermission } = useAuth();
  const puedeEditar = hasPermission('clientes', 'can_edit');
  const verMontos = hasPermission('clientes_ver_montos');
  const clave = `cliente_app_${id}`;
  const [d, setD] = useState(null);
  const [form, setForm] = useState(null);
  const [panel, setPanel] = useState('ficha');
  const [intento, setIntento] = useState(false);
  const [guardando, setGuardando] = useState(false);
  // La cuenta de la app con el DUI sin ver (2026-12-22): marca y «DUI visto».
  const [vuelta, setVuelta] = useState(0);
  const cuenta = useCuentaPorConfirmar(id, vuelta);
  const puedeVerDui = puedeEditar || hasPermission('clientes_crear');

  const cargar = useCallback(async () => {
    try {
      const r = await fetchCustomerDetail(id);
      const cliente = r.cliente ? { ...r.cliente, ...conciliarGeo(r.cliente) } : null;
      setD({ ...r, cliente });
      // El borrador NO se repone aquí: se ofrece (ver `useBorrador` abajo).
      setForm(Object.fromEntries(CAMPOS_FICHA.map((c) => [c, cliente?.[c] ?? ''])));
    } catch (e) {
      setD({ error: mensajeDeError(e) });
    }
  }, [id]);
  useEffect(() => { cargar(); }, [cargar]);

  const cliente = d?.cliente;
  const editable = puedeEditar && cliente && !cliente.mostrador;
  const cambios = useMemo(() => cambiosDeFicha(form, cliente), [form, cliente]);
  const hay = Object.keys(cambios).length > 0;
  /* La ficha fiscal se EDITA, así que el borrador se OFRECE y no se repone
   * solo, como en el portal (`FormClienteDetail`): reponerlo escribiría datos
   * viejos encima de lo que otra persona —o la corrida nocturna de fichas—
   * cambió en el medio, y son los campos que Hacienda mira en un documento.
   * Sólo se guarda con la ficha cargada y si hay cambios de verdad. */
  const hayCambios = useCallback(() => hay, [hay]);
  const { recuperado: borrador, cuando: borradorCuando, descartar: descartarBorrador } =
    useBorrador(clave, form, { activo: !!editable && !!form, vale: hayCambios });
  const verDui = () => router.push({ pathname: '/dui-visto', params: { id: String(id), nombre: String(cliente?.name ?? ''), en: 'ficha' } });
  // Al volver de «DUI visto»: los datos cambiaron en la base, lo escrito a
  // medias ya no va; y si el teléfono no era suyo, la persona es otro cliente.
  useFocusEffect(useCallback(() => {
    const hecho = tomarDuiVisto(id);
    if (!hecho) return;
    descartarBorrador();
    const otro = clienteTrasElDui(hecho, id);
    if (otro) router.replace({ pathname: '/cliente/[id]', params: { id: String(otro) } });
    else { setVuelta((n) => n + 1); cargar(); }
  }, [id, cargar, descartarBorrador]));
  const [ofrecido, setOfrecido] = useState(false);
  useEffect(() => { setOfrecido(false); }, [clave]);
  const ofrecerBorrador = editable && !ofrecido && !!borrador && panel === 'ficha'
    && Object.keys(cambiosDeFicha({ ...form, ...borrador }, cliente)).length > 0;
  // El catálogo de giros del MH, cargado aparte (como el portal).
  const [giros, setGiros] = useState([]);
  const [eligiendoGiro, setEligiendoGiro] = useState(false);
  useEffect(() => {
    let vivo = true;
    cargarGiros().then((g) => { if (vivo) setGiros(g); }).catch(() => {});
    return () => { vivo = false; };
  }, []);
  // Los documentos que se ven dependen de la categoría; lo que la ficha ya
  // tiene escrito se sigue viendo aunque la categoría no lo lleve.
  const lleva = useMemo(() => camposDeCategoria(form?.categoria), [form?.categoria]);
  const ver = (c) => lleva.has(c) || !!String(cliente?.[c] ?? '').trim();
  const v = useMemo(() => validarCliente(form, cliente), [form, cliente]);
  const req = useMemo(() => new Set(camposRequeridos(form?.categoria)), [form?.categoria]);
  const pendientes = (completar?.campos ?? []).filter((c) => !String(form?.[c] ?? '').trim());
  const faltaCategoria = Boolean(completar?.categoria) && !esContribuyente(form?.categoria);
  const errorDe = (c) => v.errores[c] || (pendientes.includes(c) ? (completar.rotulo ?? completar.motivo) : undefined)
    || ((intento || hay) && v.faltan.includes(c) ? 'Requerido para facturar' : undefined);
  const set = (c) => (valor) => setForm((f) => ({ ...f, [c]: valor }));
  const setGeo = (parcial) => setForm((f) => ({ ...f, ...normalizarGeo({ ...f, ...parcial }) }));

  const guardar = async (confirmando = false) => {
    setIntento(true);
    if (!v.ok) { fallo('Faltan datos del cliente', [...Object.entries(v.errores).map(([c, m]) => `${ETIQUETA_CAMPO[c]}: ${m}`), ...v.faltan.map((c) => `${ETIQUETA_CAMPO[c]}: requerido`)].join('\n')); return; }
    setGuardando(true); trabajando('Guardando los datos…');
    try {
      await updateCustomerFiscal(id, cambios, { confirmarFiscal: confirmando }, { desde: 'app' });
      descartarBorrador(); // después del await: un guardado fallido no se lleva lo escrito
      setIntento(false);
      await cargar();
      const r = await pushClienteAlErp(id);
      if (r?.empujado) listo('Cambio aplicado', `Se actualizaron los datos del cliente ${r.erp_id ?? ''}`.trim());
      else fallo('Guardado, falta aplicarlo', motivoSinAplicar(r));
      await cargar();
    } catch (e) {
      if (codigoDeError(e) === 'REQUIERE_CONFIRMACION_FISCAL') {
        Alert.alert('Son datos que se declaran al Ministerio de Hacienda', 'Confirma que el cambio es correcto.', [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Confirmar', onPress: () => guardar(true) },
        ]);
      } else {
        fallo('No se pudo guardar', mensajeDeError(e));
        if (codigoDeError(e) === 'DUI_POR_CONFIRMAR' && puedeVerDui) verDui();
      }
    } finally {
      setGuardando(false);
    }
  };

  if (!d) return <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Cliente' }} />;
  if (d.error || !cliente) {
    return (<><Stack.Screen options={{ ...BARRA_NATIVA, title: 'Cliente' }} /><View style={{ padding: 16, paddingTop: 120 }}><Aviso tono="freno" texto={d.error || 'Ese cliente ya no existe.'} /></View></>);
  }

  const act = d.actividad ?? {};
  const campo = (c, extra = {}) => (
    <Linea campo={c} valor={form?.[c]} onCambiar={set(c)} editable={editable} error={errorDe(c)} requerido={req.has(c)} {...extra} />
  );

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: '' }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? undefined : 'height'}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 48 }}
          contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive">
          <Vidrio radio={20}>
            <View style={{ padding: 18, alignItems: 'center', gap: 8 }}>
              <Avatar empleado={{ name: cliente.name }} tamano={64} />
              <Text style={{ color: colorSistema.texto, fontSize: 22, fontWeight: '800', textAlign: 'center' }}>{cliente.name}</Text>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                <Pildora texto={cliente.categoria || 'Sin categoría'} color={MARCA.azulClaro} />
                {cliente.erp_id ? <Pildora texto={`Código ${cliente.erp_id}`} color={colorSistema.texto2} /> : null}
                {cliente.mostrador ? <Pildora texto="Mostrador" color={MARCA.ambar} /> : null}
              </View>
              {verMontos ? (
                <Text style={{ color: MARCA.verde, fontSize: 26, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(act.total ?? 0)}</Text>
              ) : null}
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${act.facturas ?? 0} facturas · última ${corta(act.ultima_fecha)}`}</Text>
            </View>
          </Vidrio>

          {completar && !cliente.mostrador && (faltaCategoria || pendientes.length > 0) ? (
            <Aviso tono="cuidado" texto={`${completar.motivo}: ${[faltaCategoria && `Tipo ${completar.categoria}`, ...pendientes.map((c) => ETIQUETA_CAMPO[c] ?? c)].filter(Boolean).join(', ')}.${faltaCategoria ? ' Elige Contribuyente arriba: así aparecen sus campos.' : ''}`} />
          ) : null}
          {ofrecerBorrador ? (
            <Seccion titulo="Cambios sin guardar">
              <Aviso tono="cuidado" texto={`Quedaron cambios sin guardar${borradorCuando ? ` de las ${hora12(new Date(borradorCuando))}` : ''}.`} />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><BotonGrande texto="Recuperar" onPress={() => { setForm((f) => ({ ...f, ...borrador })); setOfrecido(true); }} /></View>
                <View style={{ flex: 1 }}><BotonGrande texto="Descartar" borde onPress={() => { descartarBorrador(); setOfrecido(true); }} /></View>
              </View>
            </Seccion>
          ) : null}
          {duiPorConfirmar(cuenta) ? (
            <Seccion titulo="DUI por confirmar">
              <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Se registró en la app. Pide su DUI para que vea y canjee sus puntos.</Text>
              {puedeVerDui ? <BotonGrande texto="DUI visto" color={MARCA.verde} onPress={verDui} /> : null}
            </Seccion>
          ) : marcaDeCuenta(cuenta) ? <Aviso tono="cuidado" texto="DUI por revisar. El DUI que mostró ya es de otro cliente. Está en Clientes, Revisar." /> : null}
          {cliente.mostrador ? <Aviso tono="nota" texto="Es el cliente genérico del mostrador. No lleva datos fiscales." /> : null}
          {cliente.nombre_corrupto ? <Aviso tono="cuidado" texto="El nombre llegó dañado. Corrígelo con el que aparece en el documento." /> : null}

          {/* seccion-en-linea: paneles de una ficha de detalle, debajo de su encabezado (como un perfil del iPhone); fijos arriba quedarían antes del nombre (2026-11-12) */}
          <Segmentos margen={0} activa={panel} onCambiar={setPanel} opciones={[{ id: 'ficha', label: 'Datos' }, { id: 'actividad', label: 'Actividad' }]} />

          {panel === 'ficha' ? (
            <>
              <Seccion titulo="Identificación">
                {campo('name')}
                {campo('categoria', { opciones: CATEGORIAS_CLIENTE })}
                {ver('dui') ? campo('dui') : null}
                {ver('nit') ? campo('nit') : null}
                {ver('nrc') ? campo('nrc') : null}
                {ver('pasaporte') ? campo('pasaporte') : null}
                {ver('giro') ? (
                  <LineaGiro valor={form?.giro} giros={giros} editable={editable} error={errorDe('giro')} requerido={req.has('giro')}
                    onAbrir={() => setEligiendoGiro(true)} />
                ) : null}
                {ver('retencion_pct') ? campo('retencion_pct') : null}
              </Seccion>
              <Seccion titulo="Contacto">
                {campo('phone')}
                {campo('telefono2')}
                {campo('email')}
              </Seccion>
              <Seccion titulo="Ubicación">
                <Linea campo="departamento" valor={form?.departamento} editable={editable} error={errorDe('departamento')} requerido opciones={DEPARTAMENTOS}
                  onCambiar={(x) => setGeo({ departamento: x, municipio: '', distrito: '' })} />
                <Linea campo="municipio" valor={form?.municipio} editable={editable && !!form?.departamento} error={errorDe('municipio')} requerido
                  opciones={municipiosDe(form?.departamento)} onCambiar={(x) => setGeo({ municipio: x, distrito: '' })} />
                <Linea campo="distrito" valor={form?.distrito} editable={editable && !!form?.municipio} error={errorDe('distrito')} requerido
                  opciones={[...new Set([...distritosDe(form?.municipio), ...(cliente.distrito && !distritosDe(form?.municipio).includes(cliente.distrito) ? [cliente.distrito] : [])])]}
                  onCambiar={(x) => setGeo({ distrito: x })} />
                {campo('direccion', { multilinea: true })}
              </Seccion>
              {!cliente.mostrador ? <CreditoFiscalDeLaApp key={id} id={id} /> : null}
              <Seccion titulo="Notas">
                {campo('notes', { multilinea: true })}
                {cliente.fecha_nacimiento ? <Dato primero rotulo="Nacimiento" valor={corta(cliente.fecha_nacimiento)} /> : null}
              </Seccion>
              {editable && hay ? (
                <>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 4 }}>{`Cambian: ${Object.keys(cambios).map((c) => ETIQUETA_CAMPO[c] ?? c).join(', ')}`}</Text>
                  <BotonGrande texto={guardando ? 'Guardando…' : 'Guardar los datos'} color={MARCA.azul} deshabilitado={guardando} onPress={() => guardar(false)} />
                  <BotonGrande texto="Descartar los cambios" borde color={MARCA.rojo} onPress={() => { descartarBorrador(); setIntento(false); setForm(Object.fromEntries(CAMPOS_FICHA.map((c) => [c, cliente?.[c] ?? '']))); }} />
                </>
              ) : null}
            </>
          ) : (
            <>
              <Seccion titulo="Resumen">
                <Dato primero rotulo="Facturas" valor={(act.facturas ?? 0).toLocaleString('es-SV')} />
                {verMontos ? <Dato rotulo="Facturado" valor={formatMoney(act.total ?? 0)} fuerte /> : null}
                <Dato rotulo="Crédito fiscal" valor={(act.facturas_ccf ?? 0).toLocaleString('es-SV')} />
                <Dato rotulo="Anuladas" valor={(act.facturas_anuladas ?? 0).toLocaleString('es-SV')} />
                <Dato rotulo="Primera compra" valor={corta(act.primera_fecha)} />
                <Dato rotulo="Última compra" valor={corta(act.ultima_fecha)} />
              </Seccion>
              <Seccion titulo="Últimas facturas">
                {(d.facturas ?? []).length ? d.facturas.map((f, i) => (
                  <View key={f.id ?? i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colorSistema.texto, fontSize: 14 }}>{`${f.tipo_documento ?? ''} · ${f.sucursal ?? ''}`}</Text>
                      <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{corta(f.fecha)}{f.estado && f.estado !== 'FINALIZADA' ? ` · ${f.estado}` : ''}</Text>
                    </View>
                    {verMontos ? <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatMoney(f.total ?? 0)}</Text> : null}
                  </View>
                )) : <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Sin facturas registradas.</Text>}
              </Seccion>
              <Seccion titulo="Cambios en los datos">
                {(d.bitacora ?? []).length ? d.bitacora.map((h, i) => (
                  <View key={i} style={{ gap: 2, paddingVertical: 6, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 14, fontWeight: '600' }}>{ETIQUETA_CAMPO[h.campo] || h.campo}</Text>
                      {h.descartado_at ? <Pildora texto="Descartado: ya había otro valor" color={colorSistema.texto2} /> : !h.erp_synced_at ? <Pildora texto="Sin aplicar" color={MARCA.ambar} /> : null}
                    </View>
                    {/* Qué había y qué quedó, como el portal. */}
                    <Text style={{ fontSize: 13 }}>
                      <Text style={{ color: colorSistema.texto2, textDecorationLine: 'line-through' }}>{h.valor_anterior || '(vacío)'}</Text>
                      <Text style={{ color: colorSistema.texto2 }}>{'  →  '}</Text>
                      <Text style={{ color: colorSistema.texto, fontWeight: '700' }}>{h.valor_nuevo || '(vacío)'}</Text>
                    </Text>
                    <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{`${corta(h.changed_at)}${h.changed_at ? `, ${hora12(h.changed_at) || ''}` : ''}${h.changed_by_nombre ? ` · ${h.changed_by_nombre}` : ''}`}</Text>
                  </View>
                )) : <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Los datos no se han editado desde el portal.</Text>}
              </Seccion>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      <ElegirGiro visible={eligiendoGiro} giros={giros} valor={giroDelCatalogo(form?.giro, giros) ?? (form?.giro || '')}
        quitable={!req.has('giro')} onElegir={(g) => set('giro')(g)} onCerrar={() => setEligiendoGiro(false)} />
    </>
  );
}
