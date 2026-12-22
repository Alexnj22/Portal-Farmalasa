// Sacar dinero, NATIVO — la salida de Efectivo del portal (`SalidaDeBolsa.jsx`
// abierto desde Mi caja). Regla del usuario del 3-sep: «todo debe pasar desde
// efectivo»: el dinero sale PRIMERO del cajón, y sólo si no alcanza, de las
// bolsas (`elegirOrigen`, del núcleo).
//
//   · del CAJÓN: `anotarSalida` (edge `operar-caja`, con clave para que dos
//     toques no anoten dos veces) y sale el comprobante del movimiento;
//   · de las BOLSAS: `registrarSalida` reparte entre las más viejas y sale el
//     vale de la operación más la etiqueta nueva de cada bolsa tocada;
//   · MIXTA (la bolsa no alcanza sola): la bolsa registra su parte, la caja el
//     resto ligado a ella (`operacionBolsa`), y si la caja lo rechaza se anula
//     la parte de la bolsa. Un solo vale, el de la bolsa, como en el portal.
//
// Cada motivo (`bolsas_tipos_salida`) dice qué pide: a quién o a qué entidad,
// número de boleta (que no se repita en la sala), foto del comprobante y si
// quien se lo lleva tiene que identificarse con su carné.
//
// Con foto en un motivo donde el papel manda (foto obligatoria + boleta: el POS
// Promerica), la foto se LEE con el mismo lector del portal y llena el monto, el
// número, de qué fue («Remesa Money Gram WS») y la remesadora, igual que
// `SalidaDeBolsa`. Faltaba: la sala anotaba remesas como «POS Promerica» a
// secas y con el monto escrito a mano (P8181, Salud 4, 2026-11-19).
//
// Lo que frena, lo que se avisa, la boleta repetida y lo que la foto corrige
// salen del núcleo (`utils/salidaDeCaja.js`), el mismo que usa `SalidaDeBolsa`:
// los dos lados dicen las mismas palabras. Lo escrito se guarda como borrador
// y se OFRECE al volver, como en el portal (nunca se repone solo).
import usePantallaDespierta from '../componentes/usePantallaDespierta';
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import useBorrador from '@nucleo/hooks/useBorrador';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import {
  anotarSalida, boletaYaRegistrada, diaDeLaClave, estadoDeCaja, fetchBolsas, fetchConceptosDeOtroLado, fetchEntidadesDeSalida, fetchSaldos,
  fetchTiposDeMovimiento, fetchTiposDeSalida, fetchTrasladosPorPagar, guardarLecturaDeBoleta, leerBoleta, mandarALaCaja, registrarSalida,
} from '@nucleo/data/bolsas';
import { choqueDeSentido, lecturaDeBoleta } from '@nucleo/utils/ingresoDeCaja';
import { TIPOS_OTRO, detalleSuficiente, vaEnOtroLado } from '@nucleo/utils/conceptoDeOtroLado';
import { avisoDeSentido, faltaEnMotivo, motivosDe, notaSinComprobante } from '@nucleo/utils/sinComprobante';
import {
  TEXTO_DE_OTRA_CAJA, TEXTO_SIN_CONFIRMAR, conMotivo, esDeOtraCaja, esDeOtroDia, esSinConfirmar, nuevaClaveDeEnvio, textoMixtaSinConfirmar, textoPendiente,
} from '@nucleo/utils/salidaSinConfirmar';
import { useSalidasSinConfirmar } from '@nucleo/hooks/useSalidasSinConfirmar';
import Motivos from '../componentes/formulario/Motivos';
const ICONO_MOTIVO = { NO_DIERON: 'Receipt', LLEGA_DESPUES: 'Clock', ANTICIPO: 'HandCoins', SE_PERDIO: 'SearchX', OTRO: 'MasOpciones' };
import { disponibles, elegirOrigen, totalDisponible } from '@nucleo/utils/bolsasReparto';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { hora12 } from '@nucleo/utils/hora';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import {
  avisoDeLaFoto as avisoDeLaFotoSalida, loQuePoneLaFoto, problemaDeLaBoleta as problemaDeLaBoletaSalida,
  problemaDeLaFoto as problemaDeLaFotoSalida, textoDeLoCorregido, textoDeLoTomado,
} from '@nucleo/utils/salidaDeCaja';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Dato, Opciones, Seccion } from '../componentes/formulario/Piezas';
import Fotos, { subirFotosOEncolar } from '../componentes/formulario/Fotos';
import Identidad from '../componentes/Identidad';
import { MARCA } from '../componentes/inicio/marca';
import { fallo, listo, trabajando } from '../componentes/Progreso';
import { comprobanteDelMovimiento, reimprimirEtiqueta, valeDeLaSalida } from '../componentes/cortes/papel';

// Las reglas de estos tipos sólo las aplica `operar-caja`: salen siempre de la caja.
function soloDeLaCaja(c) {
  return !!c && (c.monto_fijo != null || !!c.liga_traslados || !!c.sucursales?.length);
}

export default function SacarDinero() {
  usePantallaDespierta('sacar-dinero'); // se cuenta efectivo: la pantalla no se apaga
  const { sala } = useLocalSearchParams();
  const { user, hasPermission } = useAuth();
  const sucursales = useStaffStore((s) => s.branches);
  const nombreSala = (sucursales || []).find((b) => String(b.id) === String(sala))?.name ?? '';
  const delCajonPermitido = hasPermission('caja_vales', 'can_edit');

  const [tipos, setTipos] = useState([]);
  const [entidades, setEntidades] = useState([]);
  const [efectivo, setEfectivo] = useState(null);
  // El día de la caja abierta al entrar: viaja con la salida (`dia_caja`).
  const [diaCaja, setDiaCaja] = useState(null);
  const [bolsas, setBolsas] = useState([]);
  const [tipo, setTipo] = useState(null);
  const [monto, setMonto] = useState('');
  const [entidad, setEntidad] = useState('');
  const [boleta, setBoleta] = useState('');
  // Las operaciones de bolsa de esta sala con ese número (`boletaYaRegistrada`).
  const [repetida, setRepetida] = useState([]);
  const [nota, setNota] = useState('');
  const [fotos, setFotos] = useState([]);
  const [identidad, setIdentidad] = useState(null);
  const [guardando, setGuardando] = useState(false);
  // Lo que dijo la foto. El monto se cierra sólo si la boleta lo imprime dos
  // veces y coinciden; el número, si se leyó. Quitar la foto los devuelve.
  const [leyendo, setLeyendo] = useState(false);
  const [lectura, setLectura] = useState(null);
  /* La respuesta CRUDA del lector, también cuando falló: con la foto mandando,
   * una foto sin revisar o con la revisión en error no deja registrar
   * (`SalidaDeBolsa`, `problemaDeLaFoto` y «La foto no se revisó»). */
  const [revision, setRevision] = useState(null);
  // Lo que la foto cambió de lo que ya estaba escrito (portal: `pisados`) y
  // lo que llenó sola (portal: `deLaFoto`): uno corrige y el otro llena.
  const [pisados, setPisados] = useState([]);
  const [deLaFoto, setDeLaFoto] = useState([]);
  const [aviso, setAviso] = useState(null);
  const [sentido, setSentido] = useState(null);
  const [montoCerrado, setMontoCerrado] = useState(false);
  const [boletaCerrada, setBoletaCerrada] = useState(false);
  // Las reglas del cajón, las mismas del servidor (`caja_movimiento_regla`).
  const [tiposCaja, setTiposCaja] = useState([]);
  const [conceptos, setConceptos] = useState([]);
  const [motivoSinFoto, setMotivoSinFoto] = useState('');
  // El porqué se ELIGE (2026-12-05, `utils/sinComprobante`); el texto es el detalle.
  const [motivoCodigo, setMotivoCodigo] = useState('');
  const [sentidoConfirmado, setSentidoConfirmado] = useState(null);
  /* Una clave por salida, la misma en cada reintento, y viaja en el borrador:
   * recuperar la salida la vuelve a mandar con la misma clave (2026-12-21). */
  const [clave, setClave] = useState(() => nuevaClaveDeEnvio('app-'));
  /* Las salidas que la caja no confirmó (`useSalidasSinConfirmar`, igual que el
   * portal). Mientras quede una no se anota otra: podría ser la misma. Una de un
   * día ya cerrado sólo se revisa, y no frena. */
  const [confirmando, setConfirmando] = useState(null);
  const {
    pendientes, bloquea: hayPorConfirmar, fallo: falloPendientes, noSeGuardo, quitar: quitarPendiente,
    guardar: guardarPendiente, olvidar: olvidarPendiente, apartar: apartarPendiente, releer: releerPendientes,
  } = useSalidasSinConfirmar(sala, {
    pausa: guardando || !!confirmando,
    alResolver: (destino, reg) => {
      if (destino.estado === 'no_salio') {
        setClave(nuevaClaveDeEnvio('app-'));
        fallo('La caja no aceptó la salida', 'No salió dinero. Vuelve a anotarla.');
      } else if (destino.estado === 'anulada') {
        fallo('Esa salida se anuló', `${formatMoney(reg.monto)}. Revísala en los movimientos de hoy antes de anotar otra.`);
      } else if (destino.estado === 'confirmada') papelDeLaConfirmada(reg, destino.movimiento, null);
    },
  });

  /* La salida a medio escribir se guarda sola, como en el portal
   * (`SalidaDeBolsa`): la sesión de sala se cierra a los 5 minutos. La foto y
   * su lectura NO entran: al recuperar, el comprobante tiene que volver a
   * tomarse y revisarse. Y se OFRECE, no se repone: lo que vuelve es el motivo
   * por el que sale dinero, y reponerlo en silencio es registrarlo sin mirarlo. */
  const { recuperado, cuando, descartar } = useBorrador(
    sala ? `salida_de_bolsa_${sala}` : null, { tipo, monto, entidad, boleta, nota, clave, dia: diaCaja },
  );
  const [borradorVisto, setBorradorVisto] = useState(false);
  const ofrecerBorrador = !borradorVisto && !!recuperado
    && Object.entries(recuperado).some(([k, v]) => k !== 'clave' && k !== 'dia' && String(v ?? '').trim() !== '');
  const reponerBorrador = () => {
    if (recuperado?.tipo) setTipo(recuperado.tipo);
    if (recuperado?.monto) setMonto(recuperado.monto);
    if (recuperado?.entidad) setEntidad(recuperado.entidad);
    if (recuperado?.boleta) setBoleta(recuperado.boleta);
    if (recuperado?.nota) setNota(recuperado.nota);
    if (recuperado?.clave) setClave(recuperado.clave);
    if (recuperado?.dia) setDiaCaja(recuperado.dia);
    setBorradorVisto(true);
  };
  const leerCaja = (sigue = () => true) => estadoDeCaja(sala).then((e) => {
    if (!sigue()) return;
    setEfectivo(e?.error ? null : (e?.efectivo ?? null));
    setDiaCaja(e?.abierta ? e.dia ?? null : null);
  });
  const tirarBorrador = () => { descartar(); setBorradorVisto(true); };

  useEffect(() => {
    let vivo = true;
    fetchTiposDeSalida().then((x) => vivo && setTipos(x));
    fetchEntidadesDeSalida().then((x) => vivo && setEntidades(x));
    fetchConceptosDeOtroLado().then((x) => vivo && setConceptos(x));
    if (sala) {
      leerCaja(() => vivo);
      fetchBolsas({ estados: ['ABIERTA'] }).then(async (lista) => {
        const mias = (lista || []).filter((b) => String(b.branch_id) === String(sala));
        const saldos = await fetchSaldos(mias.map((b) => b.id));
        if (vivo) setBolsas(disponibles(mias, saldos ?? new Map()));
      });
    }
    return () => { vivo = false; };
  }, [sala]);

  /* El catálogo de la caja, con su estado. `fetchTiposDeMovimiento` devuelve
   * `[]` si falla, y un catálogo activo vacío no existe: vacío = falló. Sin
   * esto, la lista de motivos quedaba vacía sin decir nada. */
  const [catalogoCaja, setCatalogoCaja] = useState('cargando');
  const [intentoCatalogo, setIntentoCatalogo] = useState(0);
  useEffect(() => {
    let vivo = true;
    fetchTiposDeMovimiento().then((x) => {
      if (!vivo) return;
      setTiposCaja(x || []);
      setCatalogoCaja(x?.length ? 'listo' : 'fallo');
    });
    return () => { vivo = false; };
  }, [intentoCatalogo]);
  const reintentarCatalogo = () => { setCatalogoCaja('cargando'); setIntentoCatalogo((n) => n + 1); };
  /* Un tipo de la caja con reglas propias —sucursales, monto fijo, traslados:
   * el «Traslado entre sucursales», 2026-12-19— sólo lo aplica `operar-caja`:
   * sale SIEMPRE de la caja y sólo se ofrece en sus sucursales. Igual que
   * `SalidaDeBolsa` en el portal. */
  const ofrecidos = tipos.filter((x) => {
    if (!x.activo) return false;
    if (!x.caja_tipo) return true;
    // Cerrado: sin su tipo de la caja (cargando o falló), no se ofrece. Abierto
    // salía como un retiro común, con monto libre y de una bolsa.
    const c = tiposCaja.find((y) => y.codigo === x.caja_tipo);
    if (!c) return false;
    if (soloDeLaCaja(c) && !delCajonPermitido) return false;
    return !c.sucursales?.length || c.sucursales.map(Number).includes(Number(sala));
  });
  // El motivo sale de lo OFRECIDO: un borrador repuesto con el traslado antes
  // de que llegue su tipo de la caja no puede quedar con las reglas apagadas.
  const t = ofrecidos.find((x) => x.codigo === tipo) || null;
  const tipoCaja = tiposCaja.find((c) => c.codigo === t?.caja_tipo) || null;
  const soloCaja = soloDeLaCaja(tipoCaja);
  const montoFijo = tipoCaja?.monto_fijo != null ? Number(tipoCaja.monto_fijo) : null;
  // Los traslados que paga el vale: opcional, varios, de los que salen de esta sucursal o llegan a ella.
  const ligaTraslados = !!tipoCaja?.liga_traslados;
  const [traslados, setTraslados] = useState([]);
  const [lecturaTraslados, setLecturaTraslados] = useState({ para: null, data: [], error: null });
  useEffect(() => {
    if (!ligaTraslados) return undefined;
    let vivo = true;
    fetchTrasladosPorPagar().then(({ data, error }) => {
      if (!vivo) return;
      const deAqui = (data ?? []).filter((x) => !sala || Number(x.origen_id) === Number(sala) || Number(x.destino_id) === Number(sala));
      setLecturaTraslados({ para: tipo, data: deAqui, error });
    });
    return () => { vivo = false; };
  }, [ligaTraslados, tipo, sala]);
  const opcionesEntidad = entidades.filter((e) => e.tipo === tipo).map((e) => e.nombre);
  // Igual que el portal: el papel manda cuando el motivo exige foto y boleta.
  const laFotoManda = t?.foto === 'OBLIGATORIA' && !!t?.pide_boleta;

  const olvidarLectura = () => {
    setLectura(null); setRevision(null); setPisados([]); setDeLaFoto([]); setAviso(null); setSentido(null); setMontoCerrado(false); setBoletaCerrada(false);
  };

  // Al poner la foto se lee; al quitarla se olvida lo que dijo.
  const alCambiarFotos = async (lista) => {
    setFotos(lista);
    /* La foto anterior se va ENTERA, como en el portal: también lo que puso en
     * el formulario. Si su monto se quedara, viajaría como «lo esperado» a la
     * lectura de la foto nueva y el papel se compararía contra otro papel. */
    const montoAhora = deLaFoto.includes('el monto') ? '' : monto;
    const boletaAhora = deLaFoto.includes('el número') ? '' : boleta;
    const notaAhora = deLaFoto.includes('de qué fue') ? '' : nota;
    if (montoAhora !== monto) setMonto('');
    if (boletaAhora !== boleta) setBoleta('');
    if (notaAhora !== nota) setNota('');
    olvidarLectura();
    const f = lista[0];
    if (!f || !laFotoManda) return;
    setLeyendo(true);
    const nAhora = String(montoAhora).trim() === '' ? NaN : Number(String(montoAhora).replace(',', '.'));
    /* Lo escrito viaja como lo ESPERADO, igual que el portal: el servidor lo
     * coteja contra el papel y su `veredicto` frena si no cuadra. */
    const r = await leerBoleta(f, {
      entidad: entidad.trim() || null,
      numeroBoleta: boletaAhora.trim() || null,
      monto: Number.isFinite(nAhora) && nAhora > 0 ? nAhora : null,
    });
    setLeyendo(false);
    setRevision(r ?? { error: true });
    const l = lecturaDeBoleta(r, { pideBoleta: true });
    setAviso(l.aviso);
    if (l.error) return;
    setLectura(l.lectura);
    /* Qué pone el papel, qué corrige de lo escrito y qué se llenó solo: la
     * misma regla del portal (`loQuePoneLaFoto`, núcleo). El papel gana y lo
     * que pisa se DICE; la remesadora sólo si el papel dice remesa y está en
     * la lista («RIA» cabe dentro de «FERRETERIA»). */
    const { campos, puestos, pisados: queda } = loQuePoneLaFoto(r, {
      monto: String(montoAhora).replace(',', '.'), boleta: boletaAhora, nota: notaAhora, entidad,
      opciones: opcionesEntidad, etiquetaEntidad: t?.etiqueta_entidad, laFotoManda,
    });
    if (campos.monto != null) setMonto(campos.monto);
    if (campos.boleta != null) setBoleta(campos.boleta);
    if (campos.entidad != null) setEntidad(campos.entidad);
    if (campos.nota != null) setNota(campos.nota);
    setPisados(queda);
    setDeLaFoto(puestos);
    // El monto se cierra sólo si la boleta lo imprime dos veces y coinciden.
    setMontoCerrado(campos.monto != null && r?.montoConfianza === 'CONFIRMADO');
    setBoletaCerrada(campos.boleta != null);
    setSentido(choqueDeSentido(r, false));
  };
  const n = montoFijo ?? (String(monto).trim() === '' ? NaN : Number(String(monto).replace(',', '.')));
  const eleccion = useMemo(() => elegirOrigen({
    efectivoEnCaja: delCajonPermitido ? efectivo : null, puedeElCajon: !!t?.caja_tipo, lista: soloCaja ? [] : bolsas, monto: Number.isFinite(n) ? n : 0,
  }), [delCajonPermitido, efectivo, t, bolsas, n, soloCaja]);
  const delCajon = eleccion.origen === 'CAJA';
  // Bolsa primero y la caja el resto (`elegirOrigen`): dos escrituras ligadas.
  const mixta = eleccion.origen === 'MIXTO';
  const esOtro = TIPOS_OTRO.includes(t?.caja_tipo);
  // ¿La nota suena a dinero que ENTRA? Se confirma antes de sacarlo (2026-12-05).
  const avisoSentido = (esOtro || sinComprobante) ? avisoDeSentido('SALIDA', `${nota} ${motivoSinFoto}`) : null;
  const avisoOtro = esOtro ? vaEnOtroLado(conceptos, 'SALIDA', nota) : null;
  // Sin foto en un tipo que la pide como prueba: sale igual (cajón o bolsa) y queda pendiente de autorización.
  const sinComprobante = !!tiposCaja.find((c) => c.codigo === t?.caja_tipo)?.sin_comprobante_autoriza && !fotos.length;

  useEffect(() => {
    if (!t?.pide_boleta || !boleta.trim()) { setRepetida([]); return undefined; }
    let vivo = true;
    const id = setTimeout(() => boletaYaRegistrada(Number(sala), boleta.trim()).then((f) => vivo && setRepetida(f)), 400);
    return () => { vivo = false; clearTimeout(id); };
  }, [t, boleta, sala]);

  /* La boleta ya usada (núcleo, `problemaDeLaBoleta`): mismo motivo y misma
   * entidad es la MISMA boleta y frena; otra entidad es otro correlativo que
   * dio el mismo número, y sólo se avisa. */
  const problemaDeLaBoleta = useMemo(
    () => problemaDeLaBoletaSalida(repetida, { tipo, entidad }),
    [repetida, tipo, entidad],
  );

  /* Lo que dijo el lector, con los mismos frenos del portal (núcleo,
   * `problemaDeLaFoto`). Sólo donde el papel manda: en los demás motivos la
   * foto no se lee. El aviso de la entidad (`avisoDeLaFoto`) NO frena: la
   * boleta del POS lleva arriba el banco, no la remesadora. */
  const conLaFoto = laFotoManda && fotos.length > 0;
  const problemaDeLaFoto = useMemo(
    () => (conLaFoto ? problemaDeLaFotoSalida(revision, { monto: n, boleta, entidad }) : null),
    [conLaFoto, revision, n, boleta, entidad],
  );
  const avisoDeLaFoto = useMemo(
    () => (conLaFoto ? avisoDeLaFotoSalida(revision, { monto: n, boleta, entidad }) : null),
    [conLaFoto, revision, n, boleta, entidad],
  );

  // El mismo orden de `faltaEnElFormulario` del portal.
  const pideEntidad = !!t?.etiqueta_entidad && !t?.entidad_la_dice_el_papel;
  const falta = hayPorConfirmar ? 'Hay una salida confirmándose con la caja. Espera a que termine.'
    : !t ? 'Elige el motivo.'
    : laFotoManda && pideEntidad && !entidad.trim() ? `Falta ${t.etiqueta_entidad.toLowerCase()}.`
    : laFotoManda && leyendo ? 'Revisando la boleta…'
    : laFotoManda && !fotos.length ? 'Falta la foto del comprobante.'
    : laFotoManda && !revision ? 'La foto no se revisó: vuelve a elegirla.'
    : leyendo ? 'Leyendo la foto…'
    : !(n > 0) ? 'Escribe el monto.'
      : !eleccion.alcanza && soloCaja ? 'Sale de la caja, y en la caja no alcanza.'
      : !eleccion.alcanza ? `En la sucursal hay ${formatMoney(totalDisponible(bolsas))} en bolsas${delCajonPermitido && efectivo != null ? ' y en la caja tampoco alcanza' : ''}. No alcanza.`
        : pideEntidad && !entidad.trim() ? `Falta ${t.etiqueta_entidad.toLowerCase()}.`
          : t.pide_boleta && !boleta.trim() ? 'Falta el número de boleta.'
              : t.foto === 'OBLIGATORIA' && !fotos.length ? 'Falta la foto del comprobante.'
                : esOtro && !detalleSuficiente(nota) ? 'En «Otro» escribe de qué fue, con detalle.'
                : avisoOtro ? avisoOtro
                : sinComprobante && faltaEnMotivo('SALIDA', motivoCodigo, motivoSinFoto) ? faltaEnMotivo('SALIDA', motivoCodigo, motivoSinFoto)
                : avisoSentido && sentidoConfirmado !== nota.trim() ? 'Confirma que el dinero sale.'
                : problemaDeLaFoto?.bloquea ? problemaDeLaFoto.texto
                : problemaDeLaBoleta?.bloquea ? problemaDeLaBoleta.texto
                : t.pide_receptor && !identidad ? 'Falta identificar a quien se lo lleva.'
                  : null;

  // El vale y la etiqueta nueva de cada bolsa tocada: sin la etiqueta, la
  // bolsa diría lo guardado y no lo que le queda.
  const papelDeLaBolsa = async (data, repartos, avisoCaja, resumen) => {
    const vale = await valeDeLaSalida(data.id, data.branch_id ?? sala);
    const etiquetas = [];
    for (const { bolsa_id } of repartos) {
      const b = bolsas.find((x) => x.id === bolsa_id);
      if (b) etiquetas.push(await reimprimirEtiqueta(b, nombreSala, user?.name || ''));
    }
    const malos = [!vale.ok && `el vale (${vale.detalle})`, etiquetas.some((e) => !e.ok) && 'alguna etiqueta'].filter(Boolean);
    if (malos.length) fallo('Salida registrada, pero falta papel', `No salió ${malos.join(' ni ')}. Imprímelo desde el detalle de la bolsa.`);
    else if (avisoCaja) fallo('Salida registrada, con un pendiente', avisoCaja);
    else listo('Salida registrada', resumen);
  };

  // El papel de una salida que se confirmó después: el vale y las etiquetas si
  // tocó bolsas; el comprobante si salió toda de la caja.
  const papelDeLaConfirmada = async (reg, movimiento, avisoCaja) => {
    if (reg.bolsa) {
      await papelDeLaBolsa(reg.bolsa.operacion, reg.bolsa.repartos, avisoCaja, `${reg.bolsa.operacion.folio} · ${formatMoney(reg.monto)}`);
      return;
    }
    const papel = movimiento && reg.papel ? await comprobanteDelMovimiento(movimiento, {
      ...reg.papel, comoSeComprobo: movimiento.recibido_metodo,
    }, sala, nombreSala, user?.name || '') : { ok: true };
    if (avisoCaja) fallo('Salida anotada, con un pendiente', avisoCaja);
    else if (!papel.ok) fallo('Salida anotada, pero el comprobante no salió', papel.detalle);
    else listo('Salida confirmada', `De la caja · ${formatMoney(reg.monto)}`);
  };

  /* Confirmar con la caja sin esperar al servidor, que lo hace solo. La de este
   * equipo se vuelve a mandar con la MISMA clave; la de otro, por su número. */
  const confirmarConLaCaja = async (p) => {
    const reg = p.registro;
    if (confirmando) return;
    // Una de otro día no se vuelve a mandar: entraría en la caja de hoy. Si el
    // servidor la tiene, él sabe de qué día es; si no, sólo se pregunta.
    const deOtroDia = !!reg && esDeOtroDia(reg);
    if (deOtroDia && !p.enElServidor) {
      setConfirmando(p.clave);
      try { await releerPendientes(); } finally { setConfirmando(null); }
      return;
    }
    setConfirmando(p.clave); trabajando('Confirmando con la caja…');
    try {
      if (!reg || deOtroDia) {
        const r = await mandarALaCaja({ sala, movimiento: p.movimiento });
        if (r?.error) fallo('La caja no confirmó', mensajeAmigable(r.error));
        else listo('Salida confirmada', p.folio ? `Imprime el vale ${p.folio} desde el detalle de la bolsa.` : `De la caja · ${formatMoney(p.monto)}`);
        await releerPendientes();
        return;
      }
      const r = await anotarSalida({ ...reg.caja, preguntarDia: false });
      if (!r?.error && r?.ok) {
        olvidarPendiente();
        await papelDeLaConfirmada(reg, r.movimiento, r.aviso || null);
        router.back();
        return;
      }
      if (esSinConfirmar(r)) {
        const motivo = r?.error ? mensajeAmigable(r.error) : reg.motivo || null;
        guardarPendiente({ ...reg, motivo });
        fallo('La caja no confirmó', conMotivo(reg.bolsa ? textoMixtaSinConfirmar(reg.bolsa.operacion.folio) : TEXTO_SIN_CONFIRMAR, motivo));
        return;
      }
      // De la caja de otro día: el dinero pudo salir aquel día. No se olvida.
      if (esDeOtraCaja(r)) {
        if (apartarPendiente({ ...reg, bolsaAnulada: !!reg.bolsa && r.error.bolsaAnulada === true })) setClave(nuevaClaveDeEnvio('app-'));
        fallo('No se mandó', TEXTO_DE_OTRA_CAJA);
        return;
      }
      // `no_salio`: la clave vieja quedó anulada; se estrena otra (Revisión). La
      // bolsa de una mixta ya la anuló el servidor; si no pudo, su texto lo dice.
      olvidarPendiente(); setClave(nuevaClaveDeEnvio('app-'));
      fallo('No se pudo registrar', mensajeAmigable(r?.error || 'La caja no aceptó la salida: no salió dinero. Vuelve a anotarla.'));
    } catch (e) {
      fallo('No se pudo confirmar', mensajeAmigable(e, 'Vuelve a intentar en un momento.'));
    } finally {
      setConfirmando(null);
    }
  };

  const guardar = async () => {
    setGuardando(true); trabajando('Registrando la salida…');
    try {
      const fotoUrl = fotos.length ? (await subirFotosOEncolar(fotos, { bucket: 'payment-proofs', carpeta: `bolsas/${sala ?? 'sin-sala'}/${user?.id ?? 'anon'}` })).urls[0] ?? null : null;
      const entidadDicha = t.entidad_la_dice_el_papel ? '' : entidad.trim();
      if (delCajon) {
        const datosCaja = {
          sala, diaCaja, monto: n, tipo: t.caja_tipo,
          concepto: [t.etiqueta, entidadDicha, nota.trim()].filter(Boolean).join(' · ').slice(0, 50),
          // El concepto ENTERO para la base (el portal lo manda como `conceptoCompleto`
          // y Mi caja lo pasa en `detalle`); la nota suelta, sin el rótulo, es la del papel.
          detalle: [t.etiqueta, entidadDicha, nota.trim()].filter(Boolean).join(' · '),
          boleta: boleta.trim() || null, fotoUrl,
          recibidoPor: t.pide_receptor ? identidad?.persona?.id : null, vale: t.pide_receptor ? identidad?.vale : null,
          recibe: t.pide_receptor ? '' : entidad.trim(), clave,
          traslados: ligaTraslados && traslados.length ? traslados : null,
          motivoSinComprobante: sinComprobante ? notaSinComprobante('SALIDA', motivoCodigo, motivoSinFoto) : '',
          lectura: fotoUrl ? lectura : null,
        };
        const dia = hoySV();
        const r = await anotarSalida(datosCaja);
        // No se sabe si salió: se guarda para confirmarla con la misma clave.
        if (esSinConfirmar(r)) {
          const motivo = r?.error ? mensajeAmigable(r.error) : null;
          const registro = { clave, dia, monto: n, etiqueta: t.etiqueta, caja: { ...datosCaja, diaCaja: diaDeLaClave(clave) }, bolsa: null, motivo,
            papel: { etiqueta: t.etiqueta, detalle: [entidadDicha, nota.trim()].filter(Boolean).join(' · '), persona: identidad?.persona?.name || entidad.trim() } };
          guardarPendiente(registro); releerPendientes(); descartar();
          fallo('La caja no confirmó', conMotivo(TEXTO_SIN_CONFIRMAR, motivo));
          return;
        }
        if (r?.error?.noFueHoy) { descartar(); fallo('No se mandó', mensajeAmigable(r.error)); router.back(); return; }
        if (r?.error) { setClave(nuevaClaveDeEnvio('app-')); if (t.pide_receptor) setIdentidad(null); throw r.error; }
        descartar(); // el dinero ya salió: el borrador se va
        const papel = r?.movimiento ? await comprobanteDelMovimiento(r.movimiento, {
          etiqueta: t.etiqueta, detalle: [entidadDicha, nota.trim()].filter(Boolean).join(' · '),
          persona: identidad?.persona?.name || entidad.trim(), comoSeComprobo: r.movimiento.recibido_metodo,
        }, sala, nombreSala, user?.name || '') : { ok: true };
        if (r?.aviso) fallo('Salida anotada, con un pendiente', r.aviso);
        else if (!papel.ok) fallo('Salida anotada, pero el comprobante no salió', papel.detalle);
        else listo('Salida registrada', `De la caja · ${formatMoney(n)}`);
      } else {
        const { data, error } = await registrarSalida({
          // En una mixta la bolsa registra SU parte: el servidor exige que los
          // repartos sumen exactamente el monto.
          tipo: t.codigo, monto: mixta ? eleccion.deBolsas : n, repartos: eleccion.repartos.map(({ bolsa_id, monto: m }) => ({ bolsa_id, monto: m })),
          entidad, numeroBoleta: boleta, fotoUrl, nota,
          recibidoPor: t.pide_receptor ? identidad?.persona?.id : null, vale: t.pide_receptor ? identidad?.vale : null,
          motivoSinComprobante: sinComprobante ? notaSinComprobante('SALIDA', motivoCodigo, motivoSinFoto) : '',
        });
        if (error) { if (t.pide_receptor) setIdentidad(null); throw error; }
        descartar(); // el dinero ya salió: el borrador se va
        // El rastro de la lectura, como en el portal. Es auditoría: falla en silencio.
        if (lectura && fotoUrl) guardarLecturaDeBoleta(data.id, lectura);
        /* La parte de la caja de una mixta, como el portal: después de la bolsa
         * y ligada a ella (`operacionBolsa`), que hereda quién retira. Si la caja
         * no la acepta, la parte de la bolsa se ANULA: una salida a medias
         * dejaría la bolsa descontada por algo que no se entregó. Y no imprime
         * su comprobante: el vale de la bolsa es el único papel. */
        let avisoCaja = null;
        if (mixta) {
          const datosCaja = {
            sala, diaCaja, monto: eleccion.delCajon, tipo: t.caja_tipo,
            concepto: [t.etiqueta, data.folio, entidadDicha, nota.trim()].filter(Boolean).join(' · ').slice(0, 50),
            detalle: [t.etiqueta, `resto de ${data.folio}`, entidadDicha, nota.trim()].filter(Boolean).join(' · '),
            boleta: boleta.trim() || null, fotoUrl,
            recibe: t.pide_receptor ? '' : entidad.trim(),
            operacionBolsa: data.id,
            clave,
          };
          const dia = hoySV();
          const rc = await anotarSalida(datosCaja);
          /* No se sabe si la caja escribió su parte: la de la bolsa NO se anula
           * y no se dice «No se sacó nada». El vale sale al confirmar. */
          if (esSinConfirmar(rc)) {
            const motivo = rc?.error ? mensajeAmigable(rc.error) : null;
            const registro = { clave, dia, monto: n, etiqueta: t.etiqueta, caja: { ...datosCaja, diaCaja: diaDeLaClave(clave) }, motivo,
              bolsa: { operacion: data, repartos: eleccion.repartos } };
            guardarPendiente(registro); releerPendientes();
            fallo('La caja no confirmó', conMotivo(textoMixtaSinConfirmar(data.folio), motivo));
            return;
          }
          if (rc?.error?.noFueHoy) { descartar(); fallo('No se mandó', mensajeAmigable(rc.error)); router.back(); return; }
          if (rc?.error || !rc?.ok) {
            if (rc?.error?.codigo === 'otro_dia') leerCaja();
            setClave(nuevaClaveDeEnvio('app-'));
            if (t.pide_receptor) setIdentidad(null);
            // La bolsa ya la anuló el servidor; si no pudo, su texto lo dice.
            fallo('No se pudo registrar', mensajeAmigable(rc?.error || 'La caja no aceptó la salida: no salió dinero. Vuelve a anotarla.'));
            return;
          }
          avisoCaja = rc.aviso || null;
        }
        await papelDeLaBolsa(data, eleccion.repartos, avisoCaja, mixta
          ? `${data.folio} · ${formatMoney(eleccion.deBolsas)} de la bolsa y ${formatMoney(eleccion.delCajon)} de la caja`
          : `${data.folio} · ${formatMoney(n)}`);
      }
      router.back();
    } catch (e) {
      // La pantalla se quedó en un día que ya no es el de la caja.
      if (e?.codigo === 'otro_dia') leerCaja();
      fallo('No se pudo registrar', mensajeAmigable(e, 'Vuelve a intentar en un momento.'));
    } finally {
      setGuardando(false);
    }
  };

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Sacar dinero' }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? undefined : 'height'}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
          contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive">
          <Seccion titulo={nombreSala || 'La sucursal'}>
            <Dato primero rotulo="En la caja" valor={efectivo != null && delCajonPermitido ? formatMoney(efectivo) : '—'} />
            <Dato rotulo="En bolsas" valor={formatMoney(totalDisponible(bolsas))} />
          </Seccion>

          {pendientes.length ? (
            <Seccion titulo={pendientes.length === 1 ? 'Salida sin confirmar' : 'Salidas sin confirmar'}>
              {pendientes.map((p) => (
                <View key={p.clave} style={{ gap: 8 }} accessibilityLiveRegion="polite">
                  <Aviso tono={p.estado === 'dia_cerrado' ? 'nota' : 'cuidado'} texto={textoPendiente(p, formatMoney, p.quien?.nombre ? shortEmployeeName(p.quien.nombre) : '')} />
                  {p.estado === 'dia_cerrado' ? (p.enElServidor ? null : (
                    <BotonGrande borde texto="Ya la revisé" deshabilitado={guardando} onPress={async () => {
                      if (!await quitarPendiente(p)) fallo('No se pudo quitar', 'Vuelve a intentar en un momento.');
                    }} />
                  )) : (
                    <BotonGrande borde texto={confirmando === p.clave ? 'Confirmando…' : 'Confirmar con la caja'} deshabilitado={!!confirmando || guardando} onPress={() => confirmarConLaCaja(p)} />
                  )}
                </View>
              ))}
            </Seccion>
          ) : null}
          {noSeGuardo ? <Aviso tono="cuidado" texto="Este teléfono no pudo guardar la salida. No cierres esta pantalla hasta que se confirme." /> : null}
          {falloPendientes ? <Aviso tono="nota" texto="No se pudo revisar si hay salidas sin confirmar. Míralo en la lista de hoy antes de anotar otra." /> : null}

          {ofrecerBorrador ? (
            <Seccion titulo="Salida sin terminar">
              <Aviso tono="cuidado" texto={`Quedaron cambios sin guardar${cuando ? ` de las ${hora12(new Date(cuando))}` : ''}.`} />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><BotonGrande texto="Recuperar" onPress={reponerBorrador} /></View>
                <View style={{ flex: 1 }}><BotonGrande texto="Descartar" borde onPress={tirarBorrador} /></View>
              </View>
            </Seccion>
          ) : null}

          <Seccion titulo="Motivo">
            {catalogoCaja === 'fallo' ? (
              <View style={{ gap: 8 }}>
                <Aviso tono="cuidado" texto="No se pudieron leer los motivos. Vuelve a intentarlo." />
                <BotonGrande texto="Reintentar" borde onPress={reintentarCatalogo} />
              </View>
            ) : null}
            <Opciones opciones={ofrecidos.map((x) => ({ id: x.codigo, label: x.etiqueta, detalle: x.leyenda || null }))}
              valor={tipo} onCambiar={(v) => { setTipo(v); setEntidad(''); setBoleta(''); setFotos([]); setIdentidad(null); setTraslados([]); olvidarLectura(); }} />
          </Seccion>

          {t ? (
            <Seccion titulo="La salida">
              {/* Donde el papel manda, la foto va PRIMERO: de ella salen el monto, el número y de qué fue. */}
              {laFotoManda ? <Fotos fotos={fotos} onCambiar={alCambiarFotos} max={1} documento /> : null}
              {aviso ? <Aviso tono={montoCerrado ? 'nota' : 'cuidado'} texto={aviso} /> : null}
              {sentido ? <Aviso tono="cuidado" texto={sentido} /> : null}
              {!leyendo && problemaDeLaFoto ? <Aviso tono={problemaDeLaFoto.bloquea ? 'freno' : 'cuidado'} texto={problemaDeLaFoto.texto} /> : null}
              {!leyendo && avisoDeLaFoto ? <Aviso tono="cuidado" texto={avisoDeLaFoto.texto} /> : null}
              {!leyendo && pisados.length ? <Aviso tono="cuidado" texto={textoDeLoCorregido(pisados)} /> : null}
              {!leyendo && deLaFoto.length ? <Aviso tono="nota" texto={textoDeLoTomado(deLaFoto)} /> : null}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15 }}>{montoFijo != null ? 'Monto (fijo)' : montoCerrado ? 'Monto (confirmado por la boleta)' : 'Monto'}</Text>
                {montoFijo != null
                  ? <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatMoney(montoFijo)}</Text>
                  : <View style={{ minWidth: 140 }}><Campo multiline={false} value={monto} editable={!montoCerrado} onChangeText={(v) => setMonto(v.replace(/[^\d.,]/g, ''))} keyboardType="decimal-pad" placeholder="$0.00" style={{ textAlign: 'center' }} /></View>}
              </View>
              {ligaTraslados ? (
                <View style={{ gap: 4 }}>
                  <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>Traslados que lleva (opcional)</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`Es ${formatMoney(montoFijo ?? 1)} por viaje, aunque lleve varios.`}</Text>
                  {lecturaTraslados.para !== tipo ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Buscando traslados…</Text>
                    : lecturaTraslados.error ? <Aviso tono="cuidado" texto={`${lecturaTraslados.error} Puedes registrarlo sin elegir traslados.`} />
                    : !lecturaTraslados.data.length ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>No hay traslados aprobados por pagar.</Text>
                    : <Opciones valor={traslados}
                        onCambiar={(id) => setTraslados((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]))}
                        opciones={lecturaTraslados.data.map((x) => ({ id: x.id, label: `${x.origen} → ${x.destino}`,
                          detalle: [x.unidades != null ? `${x.unidades} ${Number(x.unidades) === 1 ? 'producto' : 'productos'}` : null,
                            x.aprobado ? `aprobado ${fechaTexto(x.aprobado, { day: 'numeric', month: 'short' })}` : null].filter(Boolean).join(' · ') || null }))} />}
                </View>
              ) : null}
              {n > 0 && eleccion.alcanza ? (
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                  {delCajon ? 'Sale de la caja.' : `Sale de ${eleccion.repartos.map((r) => `${bolsas.find((b) => b.id === r.bolsa_id)?.folio ?? 'una bolsa'} (${formatMoney(r.monto)})`).join(', ')}${mixta ? ` y la caja pone el resto (${formatMoney(eleccion.delCajon)}). Sale un solo vale que dice cuánto salió de cada lado` : ''}.`}
                </Text>
              ) : null}
              {t.etiqueta_entidad && !t.entidad_la_dice_el_papel ? (
                opcionesEntidad.length
                  ? <Opciones opciones={opcionesEntidad} valor={entidad} onCambiar={setEntidad} />
                  : <Campo multiline={false} value={entidad} onChangeText={setEntidad} placeholder={t.etiqueta_entidad} />
              ) : null}
              {t.pide_boleta ? <Campo multiline={false} value={boleta} editable={!boletaCerrada} onChangeText={setBoleta} placeholder="Número de boleta" autoCapitalize="characters" /> : null}
              {problemaDeLaBoleta && !problemaDeLaBoleta.bloquea ? <Aviso tono="cuidado" texto={problemaDeLaBoleta.texto} /> : null}
              {t.foto && t.foto !== 'NO' && !laFotoManda ? <Fotos fotos={fotos} onCambiar={setFotos} max={1} documento /> : null}
              <Campo value={nota} onChangeText={setNota} placeholder={esOtro ? 'De qué fue: qué se pagó, a quién y quién lo autorizó' : 'Nota (opcional)'} />
              {avisoSentido ? (
                sentidoConfirmado === nota.trim() ? <Aviso texto="Confirmaste que sale de la caja." /> : (
                  <>
                    <Aviso tono="cuidado" texto={avisoSentido} />
                    <BotonGrande texto="Sí, es una salida" borde onPress={() => setSentidoConfirmado(nota.trim())} />
                  </>
                )
              ) : null}
              {sinComprobante ? (
                <>
                  <Aviso tono="cuidado" texto={Number(monto) > 0 && Number(monto) < 25
                    // La regla vive en `caja_ingreso_pedir_autorizacion` (2026-12-10).
                    ? 'Sin foto del comprobante: como es menor de $25, pasa sin autorización y se le avisa al supervisor.'
                    : 'Sin foto del comprobante, esta salida queda pendiente de autorización.'} />
                  <Motivos titulo="Por qué no hay comprobante" valor={motivoCodigo} onCambiar={setMotivoCodigo}
                    opciones={motivosDe('SALIDA').map((m) => ({ id: m.codigo, label: m.texto, icono: ICONO_MOTIVO[m.codigo] }))} />
                  {motivoCodigo ? (
                    <Campo value={motivoSinFoto} onChangeText={setMotivoSinFoto}
                      placeholder={motivosDe('SALIDA').find((m) => m.codigo === motivoCodigo)?.detalle ? 'Cuéntalo' : 'Algo más (opcional)'} />
                  ) : null}
                </>
              ) : null}
            </Seccion>
          ) : null}

          {t?.pide_receptor ? (
            <Seccion titulo="Quién se lo lleva">
              <Identidad identidad={identidad} onIdentidad={setIdentidad} titulo="Escanea el carné de quien se lo lleva" />
            </Seccion>
          ) : null}

          {falta && t ? <Aviso tono="cuidado" texto={falta} /> : null}
          <BotonGrande texto={guardando ? 'Registrando…' : 'Registrar e imprimir'} color={MARCA.verde} deshabilitado={guardando || !!falta} onPress={guardar} />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
