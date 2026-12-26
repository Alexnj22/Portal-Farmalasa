// Meter dinero, NATIVO — el ingreso de Mi caja del portal (`DialogoMovimiento`
// con `entra`): lo que más se anota en la caja después de vender — los pagos de
// recibos por el POS Promerica, las aplicaciones de inyección, la toma de
// glucosa, el domicilio. Los motivos salen del catálogo (`caja_tipos_movimiento`,
// los de ENTRADA), y cada uno dice si pide boleta, foto o el nombre de quien lo
// trae.
//
// Con foto, la foto se LEE (`leerBoleta`, el mismo lector del portal) y llena
// el monto, el número y el detalle; qué se llena, qué se cierra y qué se le
// dice a quien registra lo decide el núcleo (`lecturaDeBoleta`), igual que en
// el portal: el monto se cierra sólo si la boleta lo imprime dos veces y
// coinciden. Una boleta ya anotada en la sala frena (`problemaDeBoleta`).
//
// Se anota por `anotarIngreso` con una clave por formulario —dos toques no
// anotan dos veces— y sale el comprobante del movimiento.
//
// Los motivos que llevan comprobante propio se ofrecen igual que en el portal,
// y al elegirlos se abre su pantalla (`DialogoMovimiento` → `onComprobante`):
// la aplicación de inyección (`APLICACION`) va a `aplicacion-inyeccion` y el
// resto —el abono para apartar— a `abono-apartado`.
import usePantallaDespierta from '../componentes/usePantallaDespierta';
import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { anotarIngreso, boletaYaEnCaja, fetchConceptosDeOtroLado, fetchTiposDeMovimiento, fetchUsoDeTipos, leerBoleta, posDeLaLectura } from '@nucleo/data/bolsas';
import { ordenarTiposPorUso } from '@nucleo/utils/tiposPorUso';
import { TIPOS_OTRO, detalleSuficiente, vaEnOtroLado } from '@nucleo/utils/conceptoDeOtroLado';
import { avisoDeSentido, faltaEnMotivo, motivosDe, notaSinComprobante } from '@nucleo/utils/sinComprobante';
const ICONO_MOTIVO = { NO_DIERON: 'Receipt', LLEGA_DESPUES: 'Clock', ANTICIPO: 'HandCoins', SE_PERDIO: 'SearchX', OTRO: 'MasOpciones' };
import { choqueDeSentido, frenoDelMonto, lecturaDeBoleta, PISTA_DE_DETALLE, problemaDeBoleta } from '@nucleo/utils/ingresoDeCaja';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Seccion } from '../componentes/formulario/Piezas';
import Motivos from '../componentes/formulario/Motivos';
import Fotos, { subirFotosOEncolar } from '../componentes/formulario/Fotos';
import { MARCA } from '../componentes/inicio/marca';
import Interruptor from '../componentes/Interruptor';
import { fallo, listo, trabajando } from '../componentes/Progreso';
import { comprobanteDelMovimiento } from '../componentes/cortes/papel';
import FormaDePago from '../componentes/formulario/FormaDePago';
import { datosDeFormaDePago, estadoDeFormaDePago, FORMA_DE_PAGO_INICIAL } from '@nucleo/utils/formaDePago';

// El ícono y el color de cada motivo. Un código nuevo del catálogo sale con el
// genérico hasta que se agregue acá; el color se lee al pintar (getters).
const SIN_FILAS = [];

const ASPECTO = {
  APLICACION: { icono: 'Jeringa', get color() { return MARCA.violeta; } },
  GLUCOSA: { icono: 'Gota', get color() { return MARCA.rojo; } },
  APARTADO: { icono: 'Package', get color() { return MARCA.ambar; } },
  MAPFRE: { icono: 'ShieldCheck', get color() { return MARCA.azulInfo; } },
  DOMICILIO: { icono: 'Moto', get color() { return MARCA.verde; } },
  POS_PROMERICA: { icono: 'PuntoDeVenta', get color() { return MARCA.azulClaro; } },
  OTRO_ENTRADA: { icono: 'MasOpciones', get color() { return MARCA.gris; } },
};

export default function MeterDinero() {
  usePantallaDespierta('meter-dinero'); // se cuenta efectivo: la pantalla no se apaga
  const { sala } = useLocalSearchParams();
  const { user } = useAuth();
  const sucursales = useStaffStore((s) => s.branches);
  const nombreSala = (sucursales || []).find((b) => String(b.id) === String(sala))?.name ?? '';

  const [tipos, setTipos] = useState([]);
  const [tiposSinLeer, setTiposSinLeer] = useState(false);
  const [intento, setIntento] = useState(0);
  const [codigo, setCodigo] = useState(null);
  const [monto, setMonto] = useState('');
  const [boleta, setBoleta] = useState('');
  const [detalle, setDetalle] = useState('');
  const [persona, setPersona] = useState('');
  const [fotos, setFotos] = useState([]);
  const [leyendo, setLeyendo] = useState(false);
  const [lectura, setLectura] = useState(null);
  /* Qué puso la foto (`puesto` de `lecturaDeBoleta`) y si la persona pidió
   * corregirlo a mano, igual que el portal (`deLaFoto` / `aMano`): lo que la
   * foto confirmó queda cerrado hasta que se toque «La foto leyó mal». */
  const [deLaFoto, setDeLaFoto] = useState({});
  const [aMano, setAMano] = useState(false);
  // El freno del monto sin comprobar (`frenoDelMonto`, núcleo), igual que en el
  // portal: primero otra foto, y sólo después «lo comparé con el papel».
  const [intentosSinComprobar, setIntentosSinComprobar] = useState(0);
  const [unaSolaVez, setUnaSolaVez] = useState(false);
  const [cotejado, setCotejado] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [sentido, setSentido] = useState(null);
  /* La sala de la terminal POS que imprimió la boleta, si es OTRA (portal,
   * `posDeOtra`): avisa y no frena. `fotoVigente` descarta la respuesta de una
   * foto que ya se cambió. */
  const [posDeOtra, setPosDeOtra] = useState(null);
  const fotoVigente = useRef(0);
  const [repetidas, setRepetidas] = useState({ clave: null, filas: SIN_FILAS });
  const [guardando, setGuardando] = useState(false);
  const [pago, setPago] = useState(FORMA_DE_PAGO_INICIAL);
  // Lo que no va en «Otro» y por qué no hay comprobante: las reglas del servidor.
  const [conceptos, setConceptos] = useState([]);
  const [motivoSinFoto, setMotivoSinFoto] = useState('');
  // El porqué se ELIGE (2026-12-05, `utils/sinComprobante`); el texto es el detalle.
  const [motivoCodigo, setMotivoCodigo] = useState('');
  const [sentidoConfirmado, setSentidoConfirmado] = useState(null);
  const [clave] = useState(() => `app-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  useEffect(() => {
    let vivo = true;
    // Lo que más anota esta sala va primero (`ordenarTiposPorUso`).
    Promise.all([fetchTiposDeMovimiento(), fetchUsoDeTipos(sala)])
      .then(([t, uso]) => { if (!vivo) return; setTiposSinLeer(!t); setTipos(ordenarTiposPorUso((t || []).filter((x) => x.sentido === 'ENTRADA'), uso)); });
    fetchConceptosDeOtroLado().then((l) => vivo && setConceptos(l));
    return () => { vivo = false; };
  }, [sala, intento]);

  const tipo = tipos.find((t) => t.codigo === codigo) || null;
  const n = String(monto).trim() === '' ? NaN : Number(String(monto).replace(',', '.'));
  const exigeDetalle = !tipo || tipo.codigo.startsWith('OTRO');
  /* Cómo se pagó (2026-10-19), con la misma regla del portal: las operaciones
   * del POS Promerica son en efectivo por ventanilla y no la llevan. Con
   * tarjeta o transferencia el respaldo es el comprobante del pago, así que la
   * boleta y su foto dejan de pedirse. */
  const conFormaDePago = !!tipo && !tipo.codigo.startsWith('POS_');
  const estadoPago = estadoDeFormaDePago(conFormaDePago ? pago : null, n);
  const noEfectivo = conFormaDePago && estadoPago.noEfectivo;

  /* Con QUÉ se anota —tipo, forma de pago, monto y la lectura—, como el portal
   * (MiCajaView): el mismo número de otro banco, otro emisor u otra terminal
   * es otra operación y no frena. Lo decide la base. El resultado va atado a
   * su clave para que una respuesta vieja no se aplique a lo que hay ahora. */
  const tipoCodigo = tipo?.codigo || null;
  const formaDeBoleta = conFormaDePago ? (pago?.forma || 'EFECTIVO') : 'EFECTIVO';
  const montoDeBoleta = n > 0 ? n : null;
  const claveDeBoleta = boleta.trim() && sala ? `${sala}|${boleta.trim()}|${tipoCodigo}|${formaDeBoleta}|${montoDeBoleta}` : null;
  useEffect(() => {
    const num = boleta.trim();
    if (!num || !sala) return undefined;
    let vivo = true;
    const id = setTimeout(() => boletaYaEnCaja(Number(sala), num, { tipoCodigo, formaPago: formaDeBoleta, monto: montoDeBoleta, lectura })
      .then((filas) => vivo && setRepetidas({ clave: `${sala}|${num}|${tipoCodigo}|${formaDeBoleta}|${montoDeBoleta}`, filas })), 400);
    return () => { vivo = false; clearTimeout(id); };
  }, [boleta, sala, tipoCodigo, formaDeBoleta, montoDeBoleta, lectura]);
  const filasRepetidas = claveDeBoleta && repetidas.clave === claveDeBoleta ? repetidas.filas : SIN_FILAS;
  const problema = useMemo(() => problemaDeBoleta(filasRepetidas, true, boleta), [filasRepetidas, boleta]);
  const cerrado = (campo) => !!deLaFoto[campo] && !aMano;

  const elegir = (v) => {
    const elegido = tipos.find((t) => t.codigo === v);
    if (elegido?.lleva_comprobante) {
      /* Cada tipo con diálogo propio va al SUYO. Antes todo lo que no era la
       * inyección caía en el abono para apartar, y el «Pago de asegurado
       * Mapfre» (2026-10-19) abría esa pantalla. Desde el 2026-10-20 Mapfre
       * tiene la suya; lo que todavía no la tenga se abre en el portal, en Mi
       * caja de esa sala. */
      const nativa = { APLICACION: '/aplicacion-inyeccion', ABONO_CLIENTE: '/abono-apartado', MAPFRE: '/mapfre-asegurado', APARTADO: '/reserva-anticipo' }[elegido.codigo];
      if (nativa) router.replace({ pathname: nativa, params: { sala } });
      else router.replace({ pathname: '/portal', params: { ruta: `/caja?sala=${sala}` } });
      return;
    }
    setCodigo(v); setPago(FORMA_DE_PAGO_INICIAL); setFotos([]); setLectura(null); setAviso(null); setSentido(null); setPosDeOtra(null); fotoVigente.current += 1; setDeLaFoto({});
  };

  // Al poner la foto se lee; al quitarla se olvida lo que dijo.
  const alCambiarFotos = async (lista) => {
    setFotos(lista);
    setAviso(null); setSentido(null); setPosDeOtra(null); setLectura(null); setDeLaFoto({}); setCotejado(false);
    const esta = ++fotoVigente.current;
    const f = lista[0];
    if (!f) return;
    setLeyendo(true);
    const r = await leerBoleta(f, { entidad: null, numeroBoleta: null, monto: null });
    setLeyendo(false);
    const l = lecturaDeBoleta(r, { pideBoleta: !!tipo?.pide_boleta });
    setAviso(l.aviso);
    if (l.error) { setAMano(true); return; }
    setLectura(l.lectura);
    if (l.monto != null) setMonto(l.monto);
    if (l.boleta != null) setBoleta(l.boleta);
    if (l.concepto != null) setDetalle(l.concepto);
    setDeLaFoto(l.puesto);
    if (l.aMano) setAMano(true);
    if (l.monto != null && !l.puesto.monto) setIntentosSinComprobar((k) => k + 1);
    setSentido(choqueDeSentido(r, true));
    // ¿Salió de la terminal POS de otra sala? También avisa, no frena.
    const pos = await posDeLaLectura(l.lectura);
    if (esta === fotoVigente.current) setPosDeOtra(pos && Number(pos.branch_id) !== Number(sala) ? pos.sala : null);
  };

  const frenoMonto = fotos.length && !noEfectivo
    ? frenoDelMonto({ lectura, monto: n, intentos: intentosSinComprobar, unaSolaVez, cotejado })
    : null;

  const esOtro = !!tipo && TIPOS_OTRO.includes(tipo.codigo);
  const avisoOtro = esOtro ? vaEnOtroLado(conceptos, 'ENTRADA', detalle) : null;
  const efectivoSinComprobante = !!tipo?.sin_comprobante_autoriza && !noEfectivo && !fotos.length;
  // ¿Lo escrito suena a dinero que SALE? Se confirma antes de anotarlo (2026-12-05).
  const avisoSentido = (esOtro || efectivoSinComprobante) ? avisoDeSentido('ENTRADA', `${detalle} ${persona} ${motivoSinFoto}`) : null;
  const claveSentido = `${detalle.trim()}|${persona.trim()}`;
  const falta = !tipo ? 'Elige el motivo.'
    : leyendo ? 'Leyendo la foto…'
      : !noEfectivo && tipo.foto === 'OBLIGATORIA' && !fotos.length ? 'Falta la foto del comprobante.'
        : !(n > 0) ? 'Escribe el monto.'
          : exigeDetalle && detalle.trim().length < 3 ? 'Escribe el detalle.'
            : esOtro && !detalleSuficiente(detalle) ? 'En «Otro» escribe de qué fue, con detalle.'
            : avisoOtro ? avisoOtro
            : avisoSentido && sentidoConfirmado !== claveSentido ? 'Confirma que el dinero entra.'
            : efectivoSinComprobante && faltaEnMotivo('ENTRADA', motivoCodigo, motivoSinFoto) ? faltaEnMotivo('ENTRADA', motivoCodigo, motivoSinFoto)
            : !noEfectivo && tipo.pide_boleta && !boleta.trim() ? 'Falta el número de boleta.'
              : !noEfectivo && problema?.bloquea ? problema.texto
                : frenoMonto?.bloquea ? (frenoMonto.paso === 'OTRA_FOTO' ? 'Falta otra foto de la boleta.' : 'Falta comparar el monto con el papel.')
                : tipo.pide_persona && persona.trim().length < 2 ? 'Escribe quién lo trae.'
                  : estadoPago.falta;

  const guardar = async () => {
    setGuardando(true); trabajando('Anotando el ingreso…');
    try {
      // Con tarjeta o transferencia la foto que vale es la del comprobante del pago.
      const fotosQueVan = noEfectivo ? (pago.foto ? [pago.foto] : []) : fotos;
      const fotoUrl = fotosQueVan.length ? (await subirFotosOEncolar(fotosQueVan, { bucket: 'payment-proofs', carpeta: `bolsas/${sala ?? 'sin-sala'}/${user?.id ?? 'anon'}` })).urls[0] ?? null : null;
      // Sin la foto el servidor pediría una autorización que nadie pidió: la sala SÍ tenía el papel.
      // En efectivo igual: una subida fallida mandaba el ingreso sin la foto que se eligió.
      if (fotosQueVan.length && !fotoUrl) throw new Error('No se pudo subir la foto. Revisa la conexión y vuelve a intentarlo.');
      if (noEfectivo && pago.foto && !fotoUrl) throw new Error('No se pudo subir la foto del comprobante. Revisa la conexión y vuelve a intentarlo.');
      const r = await anotarIngreso({
        sala, monto: n, tipo: tipo.codigo, clave,
        concepto: [tipo.etiqueta, detalle.trim()].filter(Boolean).join(' · ').slice(0, 50),
        conceptoCompleto: [tipo.etiqueta, detalle.trim()].filter(Boolean).join(' · '),
        boleta: boleta.trim() || null, fotoUrl, lectura: fotoUrl ? lectura : null,
        montoCotejado: frenoMonto?.paso === 'COTEJAR' && cotejado,
        ...(tipo.pide_persona ? { vendedor: persona.trim() } : {}),
        ...(conFormaDePago ? datosDeFormaDePago(pago, fotoUrl) : {}),
        ...(efectivoSinComprobante ? { motivoSinComprobante: notaSinComprobante('ENTRADA', motivoCodigo, motivoSinFoto) } : {}),
      });
      if (r?.error) throw r.error;
      const papel = r?.movimiento ? await comprobanteDelMovimiento(r.movimiento, {
        etiqueta: tipo.etiqueta, detalle: detalle.trim(), persona: persona.trim(), comoSeComprobo: r.movimiento.recibido_metodo,
      }, sala, nombreSala, user?.name || '') : { ok: true };
      if (r?.aviso) fallo('Ingreso anotado, con un pendiente', r.aviso);
      else if (!papel.ok) fallo('Ingreso anotado, pero el comprobante no salió', papel.detalle);
      else listo('Ingreso anotado', `${tipo.etiqueta} · ${formatMoney(n)}`);
      router.back();
    } catch (e) {
      fallo('No se pudo anotar', mensajeAmigable(e, 'Vuelve a intentar en un momento.'));
    } finally {
      setGuardando(false);
    }
  };

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Meter dinero' }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? undefined : 'height'}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
          contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive">
          {nombreSala ? <Text style={{ color: colorSistema.texto2, fontSize: 15, marginHorizontal: 4 }}>{`Entra a la caja de ${nombreSala}`}</Text> : null}

          {tiposSinLeer ? (
            <>
              <Aviso tono="freno" texto="No se pudieron leer los motivos." />
              <BotonGrande texto="Volver a intentar" borde onPress={() => setIntento((x) => x + 1)} />
            </>
          ) : null}
          <Motivos valor={codigo} onCambiar={elegir}
            opciones={tipos.map((x) => ({ id: x.codigo, label: x.etiqueta, detalle: x.leyenda || null,
              icono: ASPECTO[x.codigo]?.icono ?? (x.codigo.startsWith('OTRO') ? 'MasOpciones' : 'Banknote'),
              color: ASPECTO[x.codigo]?.color, abre: !!x.lleva_comprobante }))} />

          {conFormaDePago ? (
            <FormaDePago valor={pago} onCambiar={setPago} monto={n}
              onMontoLeido={(t) => { if (String(monto).trim() === '') setMonto(String(t)); }} />
          ) : null}

          {tipo && tipo.foto !== 'NO' && !noEfectivo ? (
            <Seccion titulo={tipo.foto === 'OBLIGATORIA' ? 'Foto de la boleta' : 'Foto de la boleta (opcional)'}
              pie="La foto se lee sola y llena el monto, el número y el detalle.">
              <Fotos fotos={fotos} onCambiar={alCambiarFotos} max={1} documento />
            </Seccion>
          ) : null}
          {aviso && !noEfectivo ? <Aviso tono={cerrado('monto') ? 'nota' : 'cuidado'} texto={aviso} /> : null}
          {frenoMonto && !leyendo ? (
            <View style={{ gap: 8 }}>
              <Aviso tono="cuidado" texto={frenoMonto.texto} />
              {frenoMonto.paso === 'OTRA_FOTO' ? (
                <Pressable onPress={() => setUnaSolaVez(true)} hitSlop={8} style={{ minHeight: 44, justifyContent: 'center', marginHorizontal: 4 }}>
                  <Text style={{ color: colorSistema.texto2, fontSize: 14, fontWeight: '600', textDecorationLine: 'underline' }}>Esta boleta trae el monto una sola vez</Text>
                </Pressable>
              ) : (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 4, minHeight: 44 }}>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15 }}>{frenoMonto.casilla}</Text>
                  <Interruptor value={cotejado} onValueChange={setCotejado} />
                </View>
              )}
            </View>
          ) : null}
          {sentido && !noEfectivo ? <Aviso tono="cuidado" texto={sentido} /> : null}
          {posDeOtra && !leyendo && !noEfectivo ? (
            <Aviso tono="nota" texto={`Este comprobante es del POS de ${posDeOtra}. Se anota en esta caja, y su número de boleta no se confunde con los del POS de esta sucursal.`} />
          ) : null}

          {tipo ? (
            <Seccion titulo="El ingreso">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15 }}>{noEfectivo ? 'Cuánto es de este ingreso' : cerrado('monto') ? 'Monto (confirmado por la boleta)' : 'Monto'}</Text>
                <View style={{ minWidth: 140 }}>
                  <Campo multiline={false} value={monto} editable={noEfectivo || !cerrado('monto')} onChangeText={(v) => setMonto(v.replace(/[^\d.,]/g, ''))}
                    keyboardType="decimal-pad" placeholder="$0.00" style={{ textAlign: 'center' }} />
                </View>
              </View>
              {tipo.pide_boleta && !noEfectivo ? <Campo multiline={false} value={boleta} editable={!cerrado('boleta')} onChangeText={setBoleta} placeholder="Número de boleta" autoCapitalize="characters" /> : null}
              {tipo.pide_persona ? <Campo multiline={false} value={persona} onChangeText={setPersona} placeholder="Quién lo trae" autoCapitalize="words" /> : null}
              <Campo value={detalle} editable={!cerrado('concepto')} onChangeText={setDetalle}
                placeholder={`Detalle${exigeDetalle ? '' : ' (opcional)'}${PISTA_DE_DETALLE[tipo.codigo] ? ` (p. ej. ${PISTA_DE_DETALLE[tipo.codigo]})` : ''}`} />
              {avisoSentido ? (
                sentidoConfirmado === claveSentido ? <Aviso texto="Confirmaste que entra a la caja." /> : (
                  <>
                    <Aviso tono="cuidado" texto={avisoSentido} />
                    <BotonGrande texto="Sí, es un ingreso" borde onPress={() => setSentidoConfirmado(claveSentido)} />
                  </>
                )
              ) : null}
              {efectivoSinComprobante ? (
                <>
                  <Aviso tono="cuidado" texto="Sin foto del comprobante, este ingreso queda pendiente de autorización." />
                  <Motivos titulo="Por qué no hay comprobante" valor={motivoCodigo} onCambiar={setMotivoCodigo}
                    opciones={motivosDe('ENTRADA').map((m) => ({ id: m.codigo, label: m.texto, icono: ICONO_MOTIVO[m.codigo] }))} />
                  {motivoCodigo ? (
                    <Campo value={motivoSinFoto} onChangeText={setMotivoSinFoto}
                      placeholder={motivosDe('ENTRADA').find((m) => m.codigo === motivoCodigo)?.detalle ? 'Cuéntalo' : 'Algo más (opcional)'} />
                  ) : null}
                </>
              ) : null}
              {/* La foto puede leer mal: un botón, no los campos siempre abiertos (portal, MiCajaView). */}
              {Object.keys(deLaFoto).length > 0 && !aMano && !noEfectivo ? (
                <Pressable onPress={() => setAMano(true)} hitSlop={8} style={{ minHeight: 44, justifyContent: 'center', marginHorizontal: 4 }}>
                  <Text style={{ color: colorSistema.texto2, fontSize: 14, fontWeight: '600', textDecorationLine: 'underline' }}>La foto leyó mal: corregir a mano</Text>
                </Pressable>
              ) : null}
            </Seccion>
          ) : null}

          {problema && !problema.bloquea && !noEfectivo ? <Aviso tono="cuidado" texto={problema.texto} /> : null}
          {falta && tipo ? <Aviso tono={!noEfectivo && problema?.bloquea ? 'freno' : 'cuidado'} texto={falta} /> : null}
          <BotonGrande texto={guardando ? 'Anotando…' : 'Anotar e imprimir'} color={MARCA.verde} deshabilitado={guardando || !!falta} onPress={guardar} />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
