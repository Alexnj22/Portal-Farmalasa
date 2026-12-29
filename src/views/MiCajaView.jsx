import React, { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { useReglasDeReserva } from '@nucleo/hooks/useReglasDeReserva';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { useSearchParams } from 'react-router-dom';
import {
    AlertTriangle, ArrowDownLeft, ArrowUpRight, Ban, ChevronDown, Clock, DoorOpen, Landmark, Lock, Paperclip, PencilLine, PlayCircle, Printer, RefreshCw, Scale, ShieldCheck, ShoppingBag, Wallet,
} from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import AvisoDeFalta from '../components/common/AvisoDeFalta';
import { irAlCampo } from '../plataforma/irAlCampo';
import Button from '../components/common/Button';
import CarrilCards from '../components/common/CarrilCards';
import FilterBar from '../components/common/FilterBar';
import LiquidModal from '../components/common/LiquidModal';
import LiquidSelect from '../components/common/LiquidSelect';
import Notice from '../components/common/Notice';
import FileField from '../components/common/FileField';
import Checkbox from '../components/common/Checkbox';
import PortalInput from '../components/common/PortalInput';
import SegmentedControl from '../components/common/SegmentedControl';
import IdentidadDeQuienRetira from '../components/bolsas/IdentidadDeQuienRetira';
import AvatarConEstado from '../components/common/AvatarConEstado';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { cobrarAnticipo } from '../components/caja/cobrarAnticipo';
import PhotoLightbox from '../components/common/PhotoLightbox';
import SearchInput from '../components/common/SearchInput';
import StatCard from '../components/common/StatCard';
import { EmptyState, LoadingState } from '../components/common/StateViews';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import useCerrarBolsa from '@nucleo/hooks/useCerrarBolsa';
import { useRefrescoEnVivo } from '@nucleo/hooks/useRefrescoEnVivo';
import useResolverCorte from '../components/cortes/useResolverCorte';
import {
    abrirCaja, anotarIngreso, anotarSalida, cerrarElDia, estadoDeCaja, iniciarTurno,
    estadoDeCajaEnElOrigen, fetchBolsas,
    fetchMovimientosDelPortal, fetchSaldos, fetchSalasConCaja, fetchSalidasDeSalaDelDia,
    anotarAbono, fetchConceptosDeOtroLado, fetchTiposDeMovimiento, fetchUsoDeTipos, fetchTiposDeSalida, hacerCorte,
    fetchMotivosCierreConDiferencia, revisarVentasDeLaCaja, preventasDeLaCaja,
    fetchCorreccionesDeCaja, fetchSalidasSinConfirmar, leerBoleta, pedirCorreccion, mandarALaCaja,
    subirComprobanteOEncolar, boletaYaEnCaja, posDeLaLectura, fetchFacturasMapfre,
} from '@nucleo/data/bolsas';
import EntregaDelTurno from '../components/cortes/EntregaDelTurno';
import MetaDelDia from '../components/cortes/MetaDelDiaDiferida';
import { fetchCortes, fetchPersonas, fetchVentasPorPago } from '@nucleo/data/cortes';
/* Los cobros de crédito son la TERCERA fuente de efectivo del día, junto con
 * el cajón y las bolsas. Viven en `creditos` porque el cobro se decide allá;
 * acá se miran porque el dinero entra por esta caja. */
import { fetchCobrosDelPortal } from '@nucleo/data/creditos';
import { acumuladoAntesDe, conLaCuentaBuena, conTramoDelCorte, repartirPorCorte } from '@nucleo/utils/cortesDiagnostico';
import { conMayuscula, algunaSeResolvio, cuentaDelCajon, estaConfirmandose, lineasDelDia, netoDelTramo, ORIGEN_DEL_MONTO, ROTULO_DE_ORIGEN, tituloDeCorreccion } from '@nucleo/utils/cajaDelDia';

/* Sacar dinero de una bolsa se mudó acá desde Bolsas (pedido del usuario,
 * 29-ago): todo lo que mueve efectivo vive en la caja. Es el MISMO componente,
 * no una copia — arrastra su catálogo de motivos, la lectura de la boleta, la
 * identidad de quien retira y el reparto entre bolsas. Va diferido porque
 * arrastra el editor de fotos, y la mayoría de las visitas a esta pantalla no
 * sacan dinero de una bolsa. */
const SalidaDeBolsa = lazy(() => import('../components/bolsas/SalidaDeBolsa'));
/* El abono va diferido por lo mismo: arrastra el buscador del catálogo y la
 * mayoría de las visitas a esta pantalla no apartan nada. */
// Un cobro de crédito se corrige con la misma solicitud de Cuentas por cobrar.
const PedirCorreccionDeAbono = lazy(() => import('../components/creditos/PedirCorreccionDeAbono'));
const DialogoAbono = lazy(() => import('../components/caja/DialogoAbono'));
// La aplicación de inyección, por lo mismo: es el ingreso más frecuente, pero
// su diálogo sólo se carga cuando alguien lo abre.
const DialogoAplicacion = lazy(() => import('../components/caja/DialogoAplicacion'));
const DialogoReenviarIngreso = lazy(() => import('../components/caja/DialogoReenviarIngreso'));
const DialogoMapfre = lazy(() => import('../components/caja/DialogoMapfre'));
const DialogoApartar = lazy(() => import('../components/caja/DialogoApartar'));
import BonosPorPagar from '../components/caja/BonosPorPagar';
import PendientesDeCaja from '../components/caja/PendientesDeCaja';
import EsperaDeLaCaja from '../components/caja/EsperaDeLaCaja';
import FormaDePago from '../components/caja/FormaDePago';
import VouchersDelDia from '../components/caja/VouchersDelDia';
import { datosDeFormaDePago, estadoDeFormaDePago, FORMA_DE_PAGO_INICIAL, FORMAS_DE_PAGO, nombreDelComprobante } from '@nucleo/utils/formaDePago';
import { TIPOS_OTRO, detalleSuficiente, vaEnOtroLado } from '@nucleo/utils/conceptoDeOtroLado';
import { avisoDeSentido, faltaEnMotivo, motivosDe, notaSinComprobante } from '@nucleo/utils/sinComprobante';
import { ordenarTiposPorUso } from '@nucleo/utils/tiposPorUso';
import { construirComprobanteDeAbono } from '@nucleo/utils/abonoTicket';
import { construirComprobanteDeCorte } from '@nucleo/utils/corteTicket';
import { construirComprobanteDeMovimiento } from '@nucleo/utils/movimientoTicket';
import { choqueDeSentido as sentidoQueChoca, frenoDelMonto, lecturaDeBoleta, PISTA_DE_DETALLE, problemaDeBoleta } from '@nucleo/utils/ingresoDeCaja';
import { conSigno, formatMoney } from '@nucleo/utils/formatNumber';
import { imprimirDocumento } from '@nucleo/utils/imprimirDiferido';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { motivoDeSalida } from '@nucleo/utils/salidaSinConfirmar';
import { getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { accionDeLaCaja, avisoCambioDeBolsas, avisoSinLeerParaElCorte, AVISO_PREVENTAS_SIN_LEER, declaradoDelCorte } from '@nucleo/utils/corteDeCaja';
import useParaElCorte from '@nucleo/hooks/useParaElCorte';
import { hora12 } from '@nucleo/utils/hora';
import { diaSV, fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { avisoDeCortesSinResolver, avisoDeError, avisoDeFaltaPorContar, avisoDeRevision, revisarMovimientos, salyAyudaParaMi } from '@nucleo/utils/salyAyuda';
import { useSalyEnPantalla } from '../components/saly/salyAyudaStore';

import TituloDeSeccion from '../components/common/TituloDeSeccion';
/**
 * Mi caja — el turno de esta sala, ahora.
 *
 * ── Por qué una sola pantalla y no cuatro ──────────────────────────────────
 * Abrir, anotar, cortar y cerrar son actos del MISMO turno y comparten estado.
 * Repartirlos obligaría a saltar de pantalla para seguir un solo día de caja, y
 * una sala tiene una caja: una vista de «aperturas» sería una lista de un
 * elemento con filtros que no recortan nada. Lo que SÍ es una lista —el
 * historial de todas las salas— vive en Cortes, que es la pantalla de mirar.
 *
 * ── El conteo a ciegas ─────────────────────────────────────────────────────
 * Al cortar se pide UN número: el efectivo contado. La pantalla NO dice cuánto
 * debería haber, y no es un olvido — es el control entero. La otra pantalla lo
 * muestra antes de teclear y su total sale de tres casillas que escribe la
 * misma persona, así que inflando la de tarjeta la diferencia queda en cero.
 * Acá lo esperado llega recién en la respuesta, junto con la diferencia.
 *
 * ⚠️ Y sólo vale si el corte se hace únicamente desde acá: mientras la sala
 * pueda cortar en la otra pantalla, ahí ve el esperado.
 */
const VACIO = [];

/* Lo que el diálogo de la salida necesita saber de un rechazo por otro día. */
const deOtroDia = (e) => (e?.codigo === 'otro_dia'
    ? { codigo: 'otro_dia', noFueHoy: !!e.noFueHoy, bolsaAnulada: e.bolsaAnulada === true, diaCaja: e.diaCaja ?? null } : {});

/* Qué escribir en «Detalle», por tipo.
 *
 * Un `placeholder` genérico no enseña nada, y este campo es justo el que decide
 * si el registro sirve dentro de un mes: sin la pista, «Aplicación de
 * inyección» se llena con «aplicación» —el mismo dato que ya está arriba— en
 * vez de con qué se aplicó. Vive acá y no en la tabla porque es texto de la
 * PANTALLA, no del catálogo: cambia con el diseño del formulario, no con el
 * negocio. */
// `PISTA_DE_DETALLE` vive en el núcleo (`utils/ingresoDeCaja`): la app la usa igual.

/**
 * `comoPestana` — esta vista es la pestaña «Hoy» de Efectivo desde v2.914.0.
 *
 * Con la prop puesta NO dibuja su propio `GlassViewLayout`: el anfitrión ya
 * puso el marco, el título y la barra de pestañas, y anidar dos marcos daría
 * dos encabezados y dos rellenos. El cuerpo y los diálogos son exactamente los
 * mismos — no hay una versión «de pestaña» de nada, sólo el marco de menos.
 *
 * Sigue exportándose entera y usable sola: si algún día la sala vuelve a tener
 * su pantalla propia, no hay que deshacer nada.
 */
export default function MiCajaView({ comoPestana = false, abrirAlEntrar = null, alCerrarDialogo }) {
    // `VACIO` estable y no `|| []`: un arreglo nuevo en cada render invalida
    // los `useMemo` que dependen de él.
    const branches = useStaff((s) => s.branches) ?? VACIO;
    // Las condiciones del papel del abono (reglamento v1 o v2, por fecha: la base).
    const reglasDeReserva = useReglasDeReserva();
    const { user, hasPermission, getScope } = useAuth();
    const showToast = useToastStore((s) => s.showToast);
    const puedeOperar = hasPermission('caja_vales', 'can_edit');
    // Las salidas de bolsa son del OTRO módulo. Sin este permiso no se leen, y
    // la pantalla lo dice en vez de mostrar una lista incompleta sin avisar.
    const puedeVerBolsas = hasPermission('bolsas', 'can_view');
    // Los cortes son del OTRO módulo, igual que las bolsas.
    const puedeVerCortes = hasPermission('cortes_caja', 'can_view');

    /* ── QUIÉN PUEDE VER CUÁNTO DEBERÍA HABER ──────────────────────────────
     *
     * Regla del usuario (1-sep): «no quiero que vean montos totales, o algo que
     * les diga cuánto deben tener sin ingresar el monto, por transparencia».
     *
     * El conteo a ciegas es TODO el control del corte, y esta pantalla lo
     * estaba entregando por la puerta de al lado: «En la caja $1,134.80» y «De
     * eso, en efectivo $976.10» son exactamente el número que hay que contar.
     * Con eso a la vista, teclear el conteo no es contar — es copiar, y un
     * faltante nunca aparece.
     *
     * El corte es el ALCANCE y no un permiso nuevo: quien mira todas las salas
     * —supervisión, administración— no es quien cuenta ese cajón, así que para
     * él la cifra es información y no una respuesta anticipada. Quien opera una
     * sala la cuenta, y para él es la respuesta.
     *
     * Lo que se esconde es el DINERO, no la actividad: cuántas ventas hubo, a
     * qué hora abrió y quién, todo eso se queda. No dice cuánto hay. */
    const veLosMontos = getScope('cortes_caja') === 'ALL';

    /* El ALCANCE, que es el de `caja_vales` y no el de Cortes.
     *
     * La lista de salas sale de `fetchSalasConCaja`, que lee
     * `cortes_caja_aperturas` — y su RLS recorta por el alcance de
     * **`cortes_caja`**, que es otro módulo. Quien mira todos los cortes y
     * opera sólo su caja recibía las seis salas, elegía una ajena, y
     * `operar-caja` la negaba con un 403 tres clics después. El freno del
     * servidor ya estaba (v2.884.1); lo que faltaba era que la pantalla no
     * ofreciera lo que el servidor iba a negar.
     *
     * `branchId` y no `branch_id`: así se llama en el objeto de la sesión (el
     * resto del portal escribe `user?.branchId ?? user?.branch_id`, acá estaba
     * sólo la forma que no existe). En snake_case valía `undefined` SIEMPRE,
     * así que la sala propia no se elegía nunca — y como el selector se
     * esconde cuando hay una sola opción, quien tiene exactamente una sala se
     * quedaba en «Elige una sala» sin nada arriba que elegir. Ésa es la
     * pantalla vacía que reportó la sala: ni error, ni fila de menos. */
    const alcance = getScope('caja_vales');
    const miSala = user?.branchId ?? user?.branch_id ?? null;

    /* La sala elegida vive en la DIRECCIÓN, no en `useState`.
     *
     * Arranca sin ninguna y la elige quien mira: la ficha de quien supervisa
     * vive en **Administración**, que no tiene caja, así que tomarla de ahí
     * ofrecía la sala equivocada y escondía las seis que sí la tienen.
     *
     * Y va en la dirección por el mismo motivo que la pestaña activa: esta
     * pantalla se recarga sola —la sesión de sala se cierra a los 5 minutos, y
     * el service worker recarga al publicar—, y con la sala en memoria eso
     * devuelve a «Elige una sala» sin decir nada. Además hace que el enlace se
     * pueda pasar («mirá la caja de Salud 4») y que una medición pueda entrar
     * de verdad: el barrido del teléfono midió esta vista con la pantalla
     * vacía y reportó cero hallazgos sobre nada. */
    const [params, setParams] = useSearchParams();
    const sala = params.get('sala') ? Number(params.get('sala')) : null;
    const setSala = useCallback((id) => {
        setParams((p) => {
            if (id == null) p.delete('sala'); else p.set('sala', String(id));
            return p;
        // REEMPLAZA, no empuja: cambiar de sala no es navegar a otro lado, y
        // apilarlo obligaría a apretar «atrás» una vez por cada sala mirada
        // para salir de la pantalla.
        }, { replace: true });
    }, [setParams]);
    /* `pendientes` en la dirección = lleva a la lista de dinero sin confirmar. Va
     * ahí y no en memoria para que también lleguen el freno del cierre desde el
     * detalle de un corte y un aviso. Al llegar, se quita. */
    const marcarPendientes = useCallback((ver) => setParams((p) => {
        if (ver) p.set('pendientes', '1'); else p.delete('pendientes');
        return p;
    }, { replace: true }), [setParams]);
    const alLlegarAPendientes = useCallback(() => marcarPendientes(false), [marcarPendientes]);
    // `null` = todavía no se sabe. Con `[]` de entrada la pantalla decía «Sin
    // salas con caja» mientras cargaba (usuario, 2026-11-04: «¿por qué no puedo
    // seleccionar la sucursal?… ya me apareció, pero se tardó»).
    const [conCaja, setConCaja] = useState(null);
    const [salasNoCargo, setSalasNoCargo] = useState(false);
    const [estado, setEstado] = useState(null);
    /* «No pude leer la caja» y «la caja está cerrada» son respuestas OPUESTAS y
     * se veían igual: la tarjeta decía «Cerrada · Nadie puede vender» sobre una
     * caja abierta desde las 6:58, porque un error dejaba el estado en `null` y
     * `null` se pintaba como cerrada. El aviso de abrir además invita a abrir
     * una caja que ya está abierta. */
    const [noSePudo, setNoSePudo] = useState(null);
    const [cargando, setCargando] = useState(true);
    /* Qué carga es la vigente. Va acá arriba —y no junto a `cargar`— porque
     * `cargar` lo lee: un `useRef` declarado después se leería antes de existir,
     * que no da `undefined` sino que lanza en cada render (`gate:tdz`). */
    const cargaRef = useRef(0);
    const [ocupado, setOcupado] = useState(false);
    // El kiosco de caja puede entrar con un diálogo ya abierto (Entrada / Salida).
    const [dialogo, setDialogo] = useState(abrirAlEntrar);   // 'abrir' | 'ingreso' | 'corte' | 'cerrar'
    // Abierto desde afuera (kiosco): al cerrarse, se avisa para volver adonde estaba.
    const abiertoDesdeAfuera = useRef(Boolean(abrirAlEntrar));
    useEffect(() => {
        if (abiertoDesdeAfuera.current && !dialogo) { abiertoDesdeAfuera.current = false; alCerrarDialogo?.(); }
    }, [dialogo, alCerrarDialogo]);
    const [resultado, setResultado] = useState(null);
    const [bolsas, setBolsas] = useState(VACIO);
    const [movimientos, setMovimientos] = useState(VACIO);
    const [deBolsas, setDeBolsas] = useState(VACIO);
    /* Los cobros de crédito de este día en esta sala. Van con los movimientos y
     * no en una sección aparte: quien acaba de cobrar viene a esta lista a ver
     * que quedó anotado, y una lista de movimientos a la que le falta la
     * entrada de efectivo más grande del día no es una lista de movimientos. */
    const [cobros, setCobros] = useState(VACIO);
    const [ventas, setVentas] = useState(VACIO);
    /* Lo del día que no se pudo leer. Una lista vacía por un fallo se lee como
     * «no hubo nada», y quien la lee vuelve a anotar lo que ya estaba. */
    const [sinLeer, setSinLeer] = useState(null); // { ventas, movimientos }
    const [tipos, setTipos] = useState(VACIO);
    // Lo que puede entrar y salir del CAJÓN. Otro catálogo que el de arriba:
    // aquél nombra de dónde sale el dinero de una BOLSA.
    const [tiposDeCaja, setTiposDeCaja] = useState(VACIO);
    const [corrigiendo, setCorrigiendo] = useState(null);
    // Un ingreso con tarjeta o transferencia que no se autorizó y se vuelve a
    // mandar con más pruebas. Ver `DialogoReenviarIngreso`.
    const [reenviando, setReenviando] = useState(null);
    /* Cuántas facturas de Mapfre de esta sala esperan el pago del asegurado.
     * `mapfreVersion` sube al cobrar una, para volver a contar. */
    const [mapfrePorCobrar, setMapfrePorCobrar] = useState(0);
    const [mapfreVersion, setMapfreVersion] = useState(0);
    /* Los cortes del día, COMPLETOS. `estadoDeCaja` ya trae los suyos, pero sin
     * el nombre de quien cortó ni quién lo confirmó — y es justo lo que la sala
     * entra a comprobar: «que todo esté bien» (usuario, 1-sep). Van aparte y no
     * en la respuesta de la caja porque salen de la base, no del sistema de la
     * caja, y llegan aunque él no conteste. */
    const [cortesDelDia, setCortesDelDia] = useState(VACIO);
    const [firmantes, setFirmantes] = useState(() => new Map());
    /** Quién guardó cada bolsa (id → nombre), para la etiqueta que se reimprime. */
    const [embolsaron, setEmbolsaron] = useState(() => new Map());
    /** Quién anotó cada movimiento del día (id → persona, con su foto).
     *
     * Va acá y no adentro de la lista porque son las DOS listas —lo del cajón y
     * lo de las bolsas— resueltas de una vez: son la misma pantalla, y pedir
     * las personas dos veces traería la misma gente dos veces. */
    const [anotaron, setAnotaron] = useState(() => new Map());
    /** Qué se le pidió corregir a cada movimiento (id → solicitudes).
     *
     * `null` mientras no se sepa —y también si esta persona no las puede ver—,
     * que NO es lo mismo que un arreglo vacío: vacío significa «a este
     * movimiento nadie lo tocó», y eso sólo se puede afirmar habiendo mirado. */
    const [correcciones, setCorrecciones] = useState(null);

    // Cómo se llama cada motivo de salida. Sale de la TABLA y no de una lista
    // escrita acá: un motivo nuevo aparecería en la base y no en la pantalla,
    // que es la regla del rótulo que no es una clave.
    useEffect(() => {
        let vivo = true;
        fetchTiposDeSalida().then((t) => { if (vivo) setTipos(t || VACIO); });
        fetchTiposDeMovimiento().then((t) => { if (vivo) setTiposDeCaja(t || VACIO); });
        return () => { vivo = false; };
    }, []);

    // Cuáles han tenido caja alguna vez. Sirve para DESCUBRIRLAS, no para
    // decidir quién puede operar cuál — eso lo dice el alcance, abajo.
    useEffect(() => {
        let vivo = true;
        fetchSalasConCaja().then((ids) => { if (vivo) { setConCaja(ids || VACIO); setSalasNoCargo(ids === null); } });
        return () => { vivo = false; };
    }, []);

    const salas = useMemo(() => {
        /* Con alcance de una sola sala, la lista ES su sala, y va aunque
         * todavía no tenga ninguna apertura: `conCaja` sale del historial, y el
         * historial no puede decidir quién abre la caja por PRIMERA vez. Sin
         * esto, la primera sala en estrenar la pantalla no tendría cómo entrar
         * —«Sin salas con caja» sobre una caja que sí existe—. */
        if (alcance !== 'ALL') {
            return branches.filter((b) => String(b.id) === String(miSala));
        }
        return branches.filter((b) => (conCaja || VACIO).includes(b.id));
    }, [branches, conCaja, alcance, miSala]);

    /* Cuál sale elegida.
     *
     * La que venga en la DIRECCIÓN manda — es lo que hace que una recarga
     * vuelva a donde estaba. Si no viene ninguna: la propia; y si la propia no
     * está en la lista pero hay UNA sola, ésa. Con una única opción no hay
     * ninguna decisión que tomar, y dejarla sin elegir deja la pantalla vacía
     * **sin salida**, porque el selector no se dibuja para una sola sala. Con
     * dos o más se elige a mano: elegir por alguien sería decidir en qué sala
     * opera. */
    useEffect(() => {
        if (sala != null || salas.length === 0) return;
        const propia = salas.find((b) => String(b.id) === String(miSala));
        if (propia) setSala(propia.id);
        else if (salas.length === 1) setSala(salas[0].id);
    }, [salas, miSala, sala, setSala]);

    const nombreSala = useMemo(
        () => branches.find((b) => String(b.id) === String(sala))?.name || '',
        [branches, sala],
    );

    /* Confirmar o descartar SIN salir de acá (pedido del usuario, 1-sep): «al
     * dar hacer corte y obtener resultado debe preguntar si se confirma o se
     * descarta». Antes el corte quedaba PENDIENTE y había que ir a la pestaña
     * de Cortes a resolverlo — y un corte sin resolver no habilita el cierre,
     * así que la sala llegaba al final del día con el candado puesto sin saber
     * por qué. Es el MISMO `useResolverCorte` que usa la pestaña: dos caminos
     * para la misma decisión que escribieran distinto darían dos bitácoras.
     *
     * ⚠️ Va DEBAJO de `nombreSala` y no arriba con los `useState`, y no es
     * cosmético: arriba leía `nombreSala` **antes** de su `const`, y eso no es
     * `undefined` sino un ReferenceError —«Cannot access … before
     * initialization»— en CADA render. Efectivo entera reventaba contra el
     * ErrorBoundary desde la v2.930.0 y el aviso nombraba una letra minificada,
     * así que no decía dónde. Lo caza `no-use-before-define` sobre variables;
     * al mover un hook, comprobar que todo lo que lee ya esté declarado. */
    const { resolver, ocupadoId, dialogoDeEntrega } = useResolverCorte({
        nombreSala: { [sala]: nombreSala }, origen: 'micaja',
    });

    /* Los papeles de una salida de bolsa: el vale y la etiqueta nueva. Sale del
     * hook y no de acá por lo mismo que `useResolverCorte` — tres pantallas
     * ofrecen la salida y la que escriba su propia versión va a salir con un
     * número equivocado pegado en una bolsa. Va debajo de `nombreSala` por la
     * misma razón que el de arriba: leerlo antes de su `const` lanza en cada
     * render, no devuelve `undefined`. */
    const { imprimirTrasLaSalida } = useCerrarBolsa({
        nombreSala: { [sala]: nombreSala }, origen: 'micaja',
    });

    /* El comprobante del corte al rollo.
     *
     * `sala` va explícito por lo mismo que en el comprobante de una diferencia:
     * el papel se anexa al corte, que está EN la sala. Si esta computadora no
     * tiene la ticketera —administración cortando desde la oficina— sale en la
     * caja de esa sucursal, que es donde sirve.
     *
     * Un fallo de impresión NO es un fallo del corte: se avisa y se ofrece
     * repetirlo desde el mismo diálogo. */
    const imprimirCorte = useCallback(async (r) => {
        const ticket = construirComprobanteDeCorte({
            resultado: r, sala: nombreSala, hechoPor: user?.name || '',
            hechoAt: new Date().toISOString(),
        });
        const salida = await imprimirDocumento(ticket, { sala });
        if (salida.ok) {
            showToast('Comprobante del corte enviado a la impresora',
                'Si no sale el papel, vuelve a imprimirlo desde aquí.', 'success');
        } else {
            showToast('No se pudo imprimir el comprobante', salida.detalle, 'error');
        }
        return salida.ok;
    }, [nombreSala, sala, showToast, user]);

    /* El comprobante del abono al rollo.
     *
     * `sala` va explícito por lo mismo que el del corte: el papel se lo lleva el
     * cliente que está PARADO EN ESA SALA. Si esta computadora no tiene la
     * ticketera —administración mirando desde la oficina— sale en la caja de esa
     * sucursal, que es donde está la persona que lo espera. */
    const imprimirAbono = useCallback(async (abono) => {
        const ticket = construirComprobanteDeAbono({
            abono, sala: nombreSala, hechoPor: user?.name || '',
            hechoAt: new Date().toISOString(), reglas: reglasDeReserva,
        });
        const salida = await imprimirDocumento(ticket, { sala });
        if (!salida.ok) {
            showToast('No se pudo imprimir el comprobante', salida.detalle, 'error');
        }
        return salida.ok;
    }, [nombreSala, sala, showToast, user, reglasDeReserva]);

    /* El papel de un ingreso o un vale del cajón.
     *
     * Sale como parte del acto, igual que el del corte y el del abono: en la
     * salida es lo que la persona que se lleva el dinero firma, y en el ingreso
     * es lo que se lleva quien lo trajo. Un fallo de impresión NO deshace el
     * movimiento —ya está escrito en la caja—: se avisa y se sigue. */
    const imprimirMovimiento = useCallback(async (mov, tipo, extra) => {
        if (!mov) return false;
        const ticket = construirComprobanteDeMovimiento({
            movimiento: mov,
            etiqueta: tipo?.etiqueta || '',
            detalle: extra?.detalle || '',
            persona: extra?.persona || '',
            comoSeComprobo: extra?.comoSeComprobo || null,
            sala: nombreSala, hechoPor: user?.name || '',
            hechoAt: new Date().toISOString(),
        });
        const salida = await imprimirDocumento(ticket, { sala });
        if (!salida.ok) showToast('No se pudo imprimir el comprobante', salida.detalle, 'error');
        return salida.ok;
    }, [nombreSala, sala, showToast, user]);

    const cargar = useCallback(async () => {
        /* El turno de ESTA carga. Desde que hay trabajo después del pintado
         * —las caras, los saldos y la revalidación contra el origen— una tanda
         * puede volver cuando quien mira ya cambió de sala, y escribiría el
         * estado de una caja sobre la pantalla de otra. El token se compara
         * antes de cada `set`: el que llega tarde se descarta. */
        const token = ++cargaRef.current;
        if (!sala) { setCargando(false); return; }
        setCargando(true);
        /* El estado va PRIMERO y solo: trae el DÍA que la caja tiene abierto, y
         * ese día —no el del calendario— es el que recorta todo lo demás. A las
         * once de la noche con la caja sin cerrar, el calendario ya cambió de
         * día y la caja no: filtrando por el calendario, lo anotado en esa hora
         * desaparece de la pantalla justo mientras todavía cuenta para el corte.
         *
         * Lo que ya NO cuesta es el viaje al sistema de la caja: desde v2.969.0
         * `estadoDeCaja` lo contesta la base (~18 ms) en vez de raspar el panel
         * del origen (p50 815 ms, p99 6,903 ms) con la pantalla en blanco. */
        const e = await estadoDeCaja(sala);
        if (token !== cargaRef.current) return;
        const vivo = e.error ? null : e;
        setNoSePudo(e.error ? mensajeAmigable(e.error) : null);
        const dia = vivo?.dia || hoySV();
        const [abiertas, movs, porPago, salidas, cobrados, delDia] = await Promise.all([
            fetchBolsas({ estados: ['ABIERTA', 'ENTREGADA', 'CONTADA'] }),
            fetchMovimientosDelPortal(sala, dia),
            fetchVentasPorPago({ desde: dia, hasta: dia }),
            // Sin el permiso de bolsas la policy devuelve cero filas y NO un
            // error: preguntar antes es lo que separa «no hubo ninguna» de «no
            // las puedo ver», que en pantalla se leen igual.
            puedeVerBolsas ? fetchSalidasDeSalaDelDia({ sala, dia }) : Promise.resolve(VACIO),
            /* Los cobros de crédito del MISMO día de caja. El rango va de `dia`
             * a `dia` y no del reloj por lo mismo que los movimientos: a las
             * once de la noche con la caja sin cerrar el reloj ya cambió de día
             * y la caja no. */
            fetchCobrosDelPortal({ desde: dia, hasta: dia, branchId: sala }),
            /* Los cortes del día entran a ESTA tanda y ya no después. Sólo
             * necesitan `dia`, que ya está: pedirlos en un paso aparte era un
             * viaje entero de reloj puesto delante del pintado por nada.
             *
             * Sin `cortes_caja` la policy devuelve cero filas y NO un error,
             * así que «no hubo ningún corte» y «no los puedo ver» se leerían
             * igual. Preguntar antes es lo que los separa. */
            puedeVerCortes
                ? fetchCortes({ desde: dia, hasta: dia }).then((f) => f && f
                    .filter((c) => String(c.branch_id) === String(sala)))
                : Promise.resolve(VACIO),
        ]);
        if (token !== cargaRef.current) return;
        setSinLeer([abiertas, movs, porPago, salidas, cobrados, delDia].includes(null)
            ? { ventas: porPago === null, movimientos: [movs, salidas, cobrados].includes(null) } : null);
        setMovimientos(movs || VACIO);
        setDeBolsas(salidas || VACIO);
        setCobros(cobrados || VACIO);
        setVentas((porPago || []).filter((p) => String(p.branch_id) === String(sala)));
        setEstado(vivo);
        setCortesDelDia(delDia || VACIO);
        const mias = (abiertas || []).filter((b) => String(b.branch_id) === String(sala));

        /* ── ACÁ YA SE PUEDE PINTAR ──────────────────────────────────────────
         *
         * Todo lo que la pantalla dice está en la mano. Lo que sigue —las caras
         * y el saldo de cada bolsa— no cambia una sola cifra: es la misma regla
         * que la vista de Cortes ya seguía («la tarjeta se pinta con o sin la
         * cara»), y tenerlo detrás del spinner ponía tres viajes de reloj entre
         * el dato y el ojo. */
        setCargando(false);

        /* Las caras, en UN pedido para las cuatro listas. Antes eran tres
         * llamadas encadenadas —los movimientos, los cortes y las bolsas— y
         * cada una además firma las fotos: seis viajes en serie para lo mismo.
         * `fetchPersonas` deduplica, y la misma persona suele estar en varias.
         *
         * De los cortes van los TRES roles que nombran y no sólo quien
         * confirmó: `EntregaDelTurno` pinta la cara de quien entregó y la de
         * quien recibió, y quien sólo recibe cajas no está en el padrón de
         * resolutores — saldría con la inicial, que se lee igual que «no tiene
         * foto».
         *
         * Y el saldo de cada bolsa va en paralelo, no después: `SalidaDeBolsa`
         * elige la más vieja que alcance sola y sin el saldo no puede elegir,
         * pero eso se pregunta al abrir un diálogo, no al entrar. */
        const [saldos, quienes, corregidos] = await Promise.all([
            fetchSaldos(mias.map((b) => b.id)),
            fetchPersonas([
                ...(movs || []).map((m) => m.registrado_por),
                ...(salidas || []).map((o) => o.registrado_por),
                ...(cobrados || []).map((c) => c.abonado_por),
                ...(delDia || []).flatMap((c) => [c.resuelto_por, c.recibido_por, c.employee_id]),
                ...mias.map((b) => b.cerrada_por),
            ]),
            /* Y lo que se le pidió corregir a cada uno. Va en esta tanda y no en
             * la de arriba porque necesita los ids que aquélla trae; en serie
             * después de pintar no cuesta un viaje de reloj, y trae sus propias
             * caras firmadas —quien aprueba una corrección puede no haber
             * tocado un corte nunca, así que no está en `fetchPersonas`. */
            fetchCorreccionesDeCaja((movs || []).map((m) => m.id)),
        ]);
        if (token !== cargaRef.current) return;
        const porId = new Map((quienes || []).map((q) => [q.id, q]));
        setAnotaron(porId);
        setFirmantes(porId);
        setCorrecciones(corregidos === null ? null : (corregidos || []).reduce((mapa, c) => {
            const ya = mapa.get(c.movimiento);
            if (ya) ya.push(c); else mapa.set(c.movimiento, [c]);
            return mapa;
        }, new Map()));
        /* Quién guardó cada bolsa. Va a la etiqueta que se reimprime después de
         * una salida, y sin él `useCerrarBolsa` cae al nombre de QUIEN ESTÁ
         * MIRANDO: la etiqueta diría que la guardó alguien que no la guardó. */
        setEmbolsaron(new Map((quienes || []).map((q) => [q.id, q.name])));
        setBolsas(mias.map((b) => ({ ...b, ...(saldos?.get(b.id) || {}) })));

        /* ── Y RECIÉN ACÁ SE LE PREGUNTA AL ORIGEN, SIEMPRE ─────────────────
         *
         * Va DESPUÉS de pintar y nunca antes: su respuesta CORRIGE la tarjeta,
         * no la estrena. Por eso puede ir siempre y no cuesta un segundo de
         * espera — que es lo que v2.970.0 vino a sacar, cuando entrar a la
         * pantalla era un spinner de hasta 7 s contra el sistema de la caja.
         *
         * Antes se preguntaba sólo en tres casos, para ahorrar la lectura.
         * Ahorrarla no valía la pena: el espejo se refresca cada 30 minutos, y
         * todo lo que se hace en el sistema de la caja —cerrar el turno,
         * cerrarla, abrir otra— no llega hasta el barrido siguiente. La noche
         * del 3-sep una sala cerró su turno allá y siguió viendo «Abierta»:
         * «¿cada cuánto verifica? es muy lento».
         *
         * Y el costo es el correcto: una lectura por VEZ QUE ALGUIEN ABRE la
         * pantalla, no una por minuto. Mirar cada minuto sería 30 veces el
         * gasto contra el sistema de la caja para contestarle a nadie —el error
         * que ya costó los ~25.000 disparos diarios de la vigilancia de cortes—,
         * y aun así llegaría tarde el minuto que importa. Lo que hay que
         * refrescar es cuando alguien MIRA.
         *
         * Si el origen no contesta, el `catch` no toca nada: lo que está en
         * pantalla salió de la base y sigue siendo cierto. */
        const delOrigen = await estadoDeCajaEnElOrigen(sala).catch(() => ({ error: true }));
        if (token !== cargaRef.current || delOrigen?.error || delOrigen?.ok !== true) return;
        setEstado(delOrigen);
        setNoSePudo(null);
    }, [sala, puedeVerBolsas, puedeVerCortes]);

    useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial y al cambiar de sala

    /* Mientras haya una salida confirmándose, se mira cada 30 s cómo va (D2). Se
     * pregunta sólo por ellas y la vista se recarga cuando una cambió: recargarla
     * entera cada vez le preguntaría a la caja sin necesidad. */
    const confirmandose = movimientos.filter(estaConfirmandose).map((m) => m.id);
    useRefrescoEnVivo(async () => {
        const r = await fetchSalidasSinConfirmar(sala);
        if (r.ok && algunaSeResolvio(confirmandose, r.filas)) cargar();
    }, { ms: 30_000, activo: confirmandose.length > 0 && !dialogo });

    // Las facturas de Mapfre sin el pago del asegurado. Un fallo no se lee
    // como cero ni como alarma: se calla y queda el diálogo, que lo dice.
    useEffect(() => {
        if (!sala || !puedeOperar) return undefined;
        let vivo = true;
        fetchFacturasMapfre(sala)
            .then((f) => { if (vivo) setMapfrePorCobrar(f.filter((x) => x.estado === 'POR_COBRAR').length); })
            .catch((e) => console.error('caja: facturas de Mapfre:', e?.message ?? e));
        return () => { vivo = false; };
    }, [sala, puedeOperar, mapfreVersion]);


    /* Si el día que la caja tiene abierto no lleva ni un corte, cerrar deja el
     * efectivo de toda la jornada sin contar ni una vez — y el cierre no se
     * deshace. El candado de verdad está en el servidor; esto es para decirlo
     * ANTES y no después de que alguien escriba la palabra. */
    /* CONFIRMADO y no sólo hecho (regla del usuario, 1-sep): «si fue prueba, el
     * corte no es final». Un corte se puede DESCARTAR —es la salida para un
     * conteo mal hecho— y aun así habilitaba el cierre. El candado de verdad
     * está en el servidor; esto es para decirlo ANTES de que alguien escriba la
     * palabra. */
    const cortesC = (estado?.cortes || []).filter((c) => c.tipo === 'C');
    /* El día ya CERRÓ: hay un Z. Regla del usuario (3-sep): «si ya está el corte
     * Z del día, el abrir caja debe estar deshabilitado hasta mañana». Un Z es
     * el cierre fiscal de la jornada, y lo que se venda después queda en un día
     * que ya declaró su total.
     *
     * El candado de verdad está en el servidor —le pregunta al ORIGEN, porque
     * recién cerrado el Z todavía no llegó al portal—; esto es para no ofrecer
     * un botón que va a ser rechazado. */
    const diaCerrado = (estado?.cortes || []).some((c) => c.tipo === 'Z');
    const sinCorteHoy = !cortesC.some((c) => c.estado === 'CONFIRMADO');
    // «No hay corte» y «hay uno sin confirmar» son dos avisos distintos: el
    // primero manda a cortar, el segundo a revisar lo que ya se contó.
    const corteSinConfirmar = sinCorteHoy && cortesC.length > 0;

    /* ── LOS QUE QUEDARON A MEDIAS ─────────────────────────────────────────
     *
     * Ni confirmados ni descartados. Frenan DOS cosas (regla del usuario,
     * 6-sep): hacer otro corte y cerrar el día.
     *
     * No es lo mismo que `corteSinConfirmar`, que pregunta si falta el
     * conteo bueno. Acá la pregunta es si quedó uno colgado — y se puede
     * tener las dos cosas: Salud 1 el 5-sep cerró su día con el corte del
     * mediodía confirmado y los dos de la noche en pendiente.
     *
     * Sale de `estado.cortes` —que contesta la base para cualquiera que pueda
     * mirar la caja— y no de `cortesDelDia`, que necesita además el permiso
     * del módulo de cortes: sin eso, quien no lo tiene vería «no hay ninguno»
     * sobre un día que sí los tiene, que es la peor de las dos respuestas.
     * Para RESOLVERLOS sí hace falta la fila completa, y ésa es `pendientesDelDia`. */
    const cortesSinResolver = cortesC.filter((c) => c.estado === 'PENDIENTE');

    /* ── LO QUE ENTRÓ AL CAJÓN DESDE EL ÚLTIMO CONTEO FIRMADO ──────────────
     *
     * Regla del usuario (6-sep): «no permitas hacer cierre del día si han
     * habido ventas después del último corte y no se ha hecho otro».
     *
     * `sinCorteHoy` de arriba pregunta otra cosa —¿hay AL MENOS UNO
     * confirmado?— y por eso dejó pasar el cierre de Salud 2 del 6-sep: su
     * corte de las 11:59 estaba confirmado y el día cerró SEIS HORAS después,
     * con $159.39 de ventas e ingresos de la tarde sin contar, sin firma y sin
     * bolsa. Los dos frenos hacen falta y no se reemplazan.
     *
     * Lo calcula la BASE (`caja_falta_por_contar`, dentro de `caja_estado`) y
     * no esta pantalla: es el mismo juez que usa el candado del servidor, así
     * que el aviso de acá no puede decir algo distinto de lo que el botón va a
     * contestar. */
    const faltaPorContar = estado?.falta_por_contar ?? null;

    /* Los mismos, pero con la FILA entera: es lo que `resolver` necesita para
     * escribir y para armar el papel. Puede venir vacía cuando la de arriba no
     * lo está —quien mira la caja sin ver el módulo de cortes—, y ahí la
     * pantalla dice el freno sin ofrecer el botón que no le va a funcionar. */
    const pendientesDelDia = useMemo(
        () => cortesDelDia.filter((c) => c.tipo === 'C' && c.estado === 'PENDIENTE'),
        [cortesDelDia],
    );

    /* ── LO QUE YA ESTÁ EMBOLSADO DE HOY ───────────────────────────────────
     *
     * En cada corte confirmado el efectivo se EMBOLSA (regla del usuario,
     * 1-sep): la bolsa se lleva el incremento y el cajón queda vacío. Pero el
     * sistema de la caja **acumula el día entero**, así que el corte de la tarde
     * espera todo lo del día — lo que está en la bolsa de la mañana incluido.
     *
     * Medido en Salud 5 el 1-sep: corte de las 12:36 declarado $488.63 → bolsa
     * de $488.63; corte de las 19:00 declarado **$816.95** → bolsa de $328.32,
     * que es la diferencia. Si en el segundo hubieran contado sólo el cajón
     * habrían declarado ~$328 y el corte habría marcado un faltante de $488 que
     * no existe.
     *
     * Así que la sala cuenta SÓLO EL CAJÓN y esto lo pone el portal. Es lo que
     * pidió el usuario: «que no tenga que sumar ni hacer nada más».
     *
     * Y es el SALDO, no la etiqueta: a una bolsa de hoy se le puede haber sacado
     * dinero —una remesa, un pago— y ese dinero ya no está adentro. Salud 3 hoy:
     * la bolsa S3-1216 nació con $359.60 y `REM-1058` le sacó $119.38, así que
     * aporta $240.22. Esa resta es la parte «menos los vales de caja».
     *
     * Las entregadas también cuentan: el dinero salió de la sala pero el día
     * del sistema de la caja lo sigue contando —entregar no es un vale—, y el
     * corte tiene que declarar lo que ese día vendió.
     *
     * Lo lee `useParaElCorte` al abrir el diálogo: aquí sólo se sabe el día. */
    // El día se saca a una constante antes del `useMemo`: leer `estado?.dia`
    // adentro hace que el compilador infiera `estado` entero como dependencia y
    // no pueda conservar la memoización.
    const diaAbierto = estado?.dia ?? null;
    // Cuántas ventas lleva el día. Reemplaza al monto en la tarjeta cuando el
    // monto no se puede mostrar: es actividad, no la respuesta del corte.
    const ventasDelDia = useMemo(
        () => (ventas || []).reduce((n, v) => n + (Number(v.documentos) || 0), 0),
        [ventas],
    );


    // El día de la caja abierta, para cada envío (`dia_caja`). En una ref: si no,
    // `anotarSalidaDelCajon` se reharía con cada lectura del estado.
    const diaDeLaCaja = useRef(null);
    useEffect(() => { diaDeLaCaja.current = estado?.abierta ? estado.dia ?? null : null; }, [estado]);

    // El corte o el cierre se frenaron por dinero sin confirmar: el diálogo se
    // cierra y la pantalla lleva a la lista donde se resuelve.
    const llevarAPendientes = useCallback(() => { setDialogo(null); marcarPendientes(true); }, [marcarPendientes]);

    const correr = useCallback(async (fn, exito) => {
        setOcupado(true);
        const r = await fn();
        setOcupado(false);
        /* `showToast` es (título, mensaje, tipo). Los tres avisos de error de
         * esta vista estaban escritos `showToast(mensaje, 'error')`, o sea con
         * la palabra «error» cayendo en el MENSAJE y el tipo quedándose en su
         * default — que es `'success'`. Un rechazo de la caja salía con el
         * ícono de festejo y «error» de subtítulo (visto en Salud 3 el 2-sep
         * al intentar abrir una caja que ya estaba abierta). */
        if (r.error) {
            showToast('No se pudo', mensajeAmigable(r.error), 'error');
            // La pantalla se quedó en un día que ya no es el de la caja.
            if (r.error.codigo === 'otro_dia') cargar();
            // Dijo que el dinero no se movió hoy: no hay nada más que anotar aquí.
            if (r.error.noFueHoy) setDialogo(null);
            if (r.error.ingresosSinCaja) llevarAPendientes();
            return null;
        }
        /* ── El `aviso` del servidor GANA sobre el mensaje de éxito ─────────
         *
         * `operar-caja` contesta `ok: true` con un `aviso` cuando el acto salió
         * pero algo quedó a medias: la caja abrió y no se pudo anotar quién, el
         * movimiento se hizo y no se pudo ligar, **el día cerró y no aparece el
         * corte Z**. Los tres viajaban y esta función los tiraba, mostrando
         * «El día quedó cerrado» sobre un cierre sin Z.
         *
         * Reportado el 1-sep en Salud 3: el portal cerró, avisó que el Z no
         * estaba, la pantalla dijo que todo bien, y el Z hubo que hacerlo a
         * mano en el sistema de la caja. La comprobación existía y funcionaba;
         * lo que faltaba era decirlo.
         *
         * Va como advertencia y no como éxito: es lo que hay que atender. */
        if (r.aviso) showToast('Quedó algo pendiente', r.aviso, 'warning');
        // Sin comprobante el ingreso existe pero no está autorizado: decir
        // «anotado» a secas haría creer que no falta nada.
        else if (r.movimiento?.autorizacion === 'PENDIENTE') {
            showToast('Anotado, falta autorizarlo',
                'No hay comprobante. Lo revisa un supervisor, un administrador o Talento Humano.', 'warning');
        } else if (exito) showToast(exito, '', 'success');
        setDialogo(null);
        cargar();
        return r;
    // Memoizada y no una función suelta: `anotarSalidaDelCajon` la lleva en sus
    // dependencias, y una función nueva por render la reharía en cada uno.
    }, [showToast, cargar, llevarAPendientes]);

    /* La foto del voucher o del comprobante de un cobro que no fue en
     * efectivo, subida antes de anotar. Si la sala TENÍA el papel y no se pudo
     * subir, se frena: seguir pediría una autorización que nadie pidió. */
    const idDeUsuario = user?.id;
    const subirFotoDelPago = useCallback(async (pago) => {
        if (!pago || pago.forma === 'EFECTIVO' || !pago.foto) return { url: null };
        try {
            // Si el servicio de archivos no responde, el cobro sigue y la foto
            // se sube sola desde este equipo (2026-11-03): el cliente está
            // enfrente. Sólo frena un error que no es del servicio.
            const r = await subirComprobanteOEncolar(pago.foto, { salaId: sala, userId: idDeUsuario });
            if (r.pendiente) {
                showToast('La foto se sube sola',
                    'La foto del comprobante quedó guardada en este equipo y se sube sola. No tienes que repetir nada.', 'warning');
            }
            return { url: r.url };
        } catch (e) {
            showToast('No se subió la foto del comprobante', mensajeAmigable(e), 'error');
            return { error: true };
        }
    }, [sala, idDeUsuario, showToast]);

    const opcionesDeSala = useMemo(
        () => salas.map((b) => ({ value: b.id, label: b.name })),
        [salas],
    );

    /* ── Los papeles de una salida que sí tocó una bolsa ────────────────────
     *
     * **Esto faltaba y el defecto llegó a producción.** El diálogo se cerraba
     * con `onHecho={() => { setDialogo(null); cargar(); }}`, o sea que descartaba
     * la operación y no imprimía NADA: ni el vale que se archiva ni la etiqueta
     * nueva de la bolsa, que desde ese momento dice un efectivo que ya no tiene.
     * Las otras dos pantallas que abren el mismo diálogo —la baldosa del Inicio
     * y el módulo de Bolsas— sí llamaban a `imprimirTrasLaSalida`.
     *
     * Medido en OTR-1060 (Salud 3, 2-sep, $3.37): `bolsas_movimientos.impreso_at`
     * en NULL y **ninguna fila en `cola_impresion`** a esa hora, con la caja de
     * la sala imprimiendo normal seis minutos antes y seis después. O sea que no
     * fue la ticketera: el papel nunca se mandó.
     *
     * Es el MISMO código que corre en las otras dos, y por eso vive en el hook:
     * dos copias de una regla son dos reglas. */
    const trasLaSalidaDeBolsa = useCallback(async (operacion, repartos) => {
        await imprimirTrasLaSalida(operacion, repartos, bolsas, embolsaron);
        setDialogo(null);
        cargar();
    }, [imprimirTrasLaSalida, bolsas, embolsaron, cargar]);

    /* ── Y la salida que sale del CAJÓN ─────────────────────────────────────
     *
     * Otro camino de escritura porque es otro dinero: el del cajón le pertenece
     * al turno abierto, así que se le anota a la caja —el corte de la noche la
     * espera como vale— y no hay bolsa que descontar ni etiqueta que reimprimir.
     * El papel es el mismo comprobante de movimiento que ya imprime un ingreso.
     *
     * Devuelve `{ ok }` en vez de lanzar: el diálogo tiene que poder mostrar el
     * motivo sin perder lo escrito, y la identidad comprobada se suelta sola
     * allá cuando la escritura no entró. */
    const anotarSalidaDelCajon = useCallback(async (datos) => {
        /* ── La parte del cajón de una salida que salió primero de una bolsa ──
         *
         * Sin `correr` a propósito: `correr` avisa «Salida anotada», cierra el
         * diálogo y recarga, y acá la salida todavía no terminó — el diálogo
         * tiene que poder anular la parte de la bolsa si esto falla, y después
         * imprimir el ÚNICO vale, que es el de la bolsa. Por eso tampoco se
         * imprime el comprobante de caja. */
        if (datos.operacionBolsa) {
            const r = await anotarSalida({
                sala,
                diaCaja: datos.diaCaja ?? diaDeLaCaja.current,
                preguntarDia: datos.preguntarDia !== false,
                monto: datos.monto,
                concepto: datos.concepto,
                tipo: datos.tipo,
                boleta: datos.boleta,
                fotoUrl: datos.fotoUrl,
                recibe: datos.recibe,
                detalle: datos.conceptoCompleto,
                operacionBolsa: datos.operacionBolsa,
                // La misma clave en cada reintento: el servidor reconcilia en vez de repetir.
                clave: datos.clave,
            });
            // Sólo `no_salio` dice que no salió; lo demás queda pendiente y el
            // diálogo NO anula la bolsa (Revisión, 2026-12-21).
            if (r?.error || !r?.ok) {
                const no = !!r?.error?.noSalio;
                if (r?.error?.codigo === 'otro_dia') cargar();
                const dicho = mensajeAmigable(r?.error || 'La caja no aceptó su parte.');
                return { ok: false, noSalio: no, sinConfirmar: !no, ...deOtroDia(r?.error), error: dicho, motivo: motivoDeSalida(r?.error, dicho) };
            }
            if (r.aviso) showToast('Quedó algo pendiente', r.aviso, 'warning');
            return { ok: true, movimiento: r.movimiento };
        }
        /* Se escribe ANTES de `correr`: si la caja no confirmó, `correr` diría
         * «No se pudo» y el diálogo ofrecería repetir. Se devuelve la marca y el
         * diálogo guarda la salida para confirmarla con la misma clave. */
        setOcupado(true);
        const escrita = await anotarSalida({
            sala,
            diaCaja: datos.diaCaja ?? diaDeLaCaja.current,
            preguntarDia: datos.preguntarDia !== false,
            monto: datos.monto,
            concepto: datos.concepto,
            tipo: datos.tipo,
            boleta: datos.boleta,
            fotoUrl: datos.fotoUrl,
            recibe: datos.recibe,
            recibidoPor: datos.recibidoPor,
            vale: datos.vale,
            // Lo que la máquina leyó de la foto, para poder auditarla después.
            lectura: datos.lectura,
            montoCotejado: datos.montoCotejado,
            // La clave del envío: si esta misma salida llega dos veces, el
            // servidor contesta con la que ya escribió. Ver `unaSolaVez`.
            clave: datos.clave,
            // Los traslados que paga el vale («Traslado entre sucursales»).
            traslados: datos.traslados,
            // El texto entero. `concepto` va recortado a 50 porque es lo que le
            // cabe al sistema de la caja; esto es lo que alguien escribió, y sin
            // guardarlo la cola se perdía en los dos lados.
            //
            // Es `conceptoCompleto` y NO `detalle`: `detalle` es la nota suelta
            // que va al PAPEL, sin el rótulo del tipo adelante. Dos textos
            // parecidos con dos trabajos distintos.
            detalle: datos.conceptoCompleto,
            // Sin comprobante: sale y queda pendiente de autorización.
            motivoSinComprobante: datos.motivoSinComprobante || '',
        });
        setOcupado(false);
        if (escrita?.error) {
            const no = !!escrita.error.noSalio;
            if (escrita.error.codigo === 'otro_dia') cargar();
            const dicho = mensajeAmigable(escrita.error);
            return { ok: false, noSalio: no, sinConfirmar: !no, sinSaber: escrita.error.sinConfirmar === true, ...deOtroDia(escrita.error),
                error: dicho, motivo: motivoDeSalida(escrita.error, dicho) };
        }
        const r = await correr(async () => escrita, 'Salida anotada.');
        // `correr` ya mostró el motivo en un aviso y dejó el diálogo abierto:
        // se devuelve sin texto para no decir lo mismo dos veces.
        if (!r?.ok) return { ok: false };
        // El papel se arma con la fila que devolvió el servidor —con su número y
        // su fecha—, no con lo que el formulario mandó.
        if (r.movimiento) {
            await imprimirMovimiento(r.movimiento, { etiqueta: datos.etiqueta || '' }, {
                detalle: datos.detalle,
                persona: datos.persona?.name || datos.recibe || '',
                // Sale de la FILA, que lo trae del vale consumido: el navegador
                // no decide cómo se comprobó.
                comoSeComprobo: r.movimiento.recibido_metodo || null,
            });
        }
        return { ok: true };
    }, [correr, sala, imprimirMovimiento, showToast, cargar]);


    /* Las acciones de la vista son un DESCRIPTOR, no botones a mano (§15.5): la
     * vista dice qué se puede hacer y `FilterBar` decide cómo se dibuja en cada
     * tamaño — píldora en escritorio, barra flotante en táctil. Escritas a mano
     * quedaban como una fila suelta en el cuerpo, que es justo lo que §17 saca
     * de ahí.
     *
     * Una sola primaria: el corte con la caja abierta, abrirla cuando no. Con
     * dos, ninguna es la acción principal. */
    const acciones = useMemo(() => {
        /* Qué se ofrece lo decide el núcleo (`accionDeLaCaja`), el mismo juez
         * que usa la app. Sin saber si está abierta no se ofrece NADA: ofrecer
         * «Abrir la caja» cuando la lectura falló es invitar a abrir una que ya
         * está abierta, y el que aprieta se entera por un error que parece de
         * otra cosa. */
        const accion = accionDeLaCaja({ puedeOperar, sala, noSePudo, estado });
        if (accion == null || accion === 'cerrada-dia') return [];
        if (accion === 'abrir') {
            return [{ key: 'abrir', icon: DoorOpen, label: 'Abrir la caja', rotulo: 'Abrir',
                variant: 'primary', rotuloFijo: true, onClick: () => setDialogo('abrir') }];
        }
        /* ── LA CAJA ABIERTA CON EL TURNO PARADO ES SU PROPIO ESTADO ────────
         *
         * Abrir la caja crea la apertura del día CON su primer turno; el que
         * sigue se arranca aparte. Sin esta rama, la pantalla ofrecía «Hacer
         * corte» como si nada y «Abrir la caja» ni aparecía —la caja SÍ está
         * abierta—, así que la sala terminaba en el sistema de la caja. Es el
         * estado en que quedaron las seis salas el 3-sep.
         *
         * `=== false` a propósito: el estado contesta `true` cuando todavía no
         * se observó, y ahí no hay que ofrecer nada. Ver `caja_estado`. */
        if (accion === 'iniciar-turno') {
            return [{ key: 'iniciar-turno', icon: PlayCircle, label: 'Iniciar el turno',
                rotulo: 'Iniciar turno', variant: 'primary', rotuloFijo: true,
                onClick: () => correr(() => iniciarTurno(sala), 'El turno quedó iniciado.') }];
        }
        /* DOS movimientos y no cuatro: Entrada y Salida.
         *
         * «Sacar de una bolsa» era una acción aparte y le pedía a la sala una
         * decisión que le toca al portal: de dónde sale la plata. La decide él,
         * y desde el **2026-09-02 la prioridad es el CAJÓN**: si la caja tiene
         * el efectivo, de ahí sale y se le anota su vale; sólo cuando no lo
         * tiene se abre una bolsa.
         *
         * Estaba al revés —«prefiere siempre las bolsas de cortes anteriores»,
         * regla del 30-ago— y el botón hacía `setDialogo(bolsas.length ? 'bolsa'
         * : 'salida')`: con UNA bolsa abierta el cajón ni se ofrecía. Así se
         * pagaron $3.37 (OTR-1060, Salud 3) abriendo una bolsa sellada del día
         * anterior con el cajón lleno de las ventas de la mañana.
         *
         * Hoy el botón abre SIEMPRE el mismo diálogo y el origen lo decide el
         * monto adentro (`utils/bolsasReparto`).
         *
         * Los rótulos van CORTOS —«Hacer corte», «Entrada», «Salida»— porque
         * ahora no ceden nunca y la píldora no tiene techo: con «Anotar una
         * entrada» se comía el ancho del carril. */
        /* Las CUATRO llevan `rotuloFijo`, que el canónico marca como opt-in y
         * raro — y acá el motivo está escrito porque la excepción es real.
         *
         * El texto de las acciones es lo primero que la píldora cede, y con el
         * carril de cuatro tarjetas al lado lo cedía siempre: los cuatro
         * quedaban en un ícono mudo —una balanza, dos flechas y un candado— y
         * la diferencia entre «anotar una entrada» y «cerrar el día para
         * siempre» era la dirección de una flecha. Lo reportó el usuario.
         *
         * La advertencia del canónico es que una barra con todo rotulado deja
         * de poder degradar y se vuelve «una barra de acciones que además
         * filtra». Acá eso es lo que la barra ES: la vista tiene UN filtro —de
         * qué sala— y cuatro actos que son la pantalla entera. El que degrada
         * es el carril, que se estrecha y desliza. */
        return [
            { key: 'corte', icon: Scale, label: 'Hacer corte', rotulo: 'Corte',
                variant: 'primary', rotuloFijo: true,
                onClick: () => { setResultado(null); setDialogo('corte'); } },
            { key: 'entrada', icon: ArrowDownLeft, label: 'Entrada', rotulo: 'Entrada',
                rotuloFijo: true, onClick: () => setDialogo('ingreso') },
            { key: 'salida', icon: ArrowUpRight, label: 'Salida', rotulo: 'Salida',
                rotuloFijo: true, onClick: () => setDialogo('salida') },
            { key: 'cerrar', icon: Lock, label: 'Cerrar el día', rotulo: 'Cerrar',
                rotuloFijo: true, onClick: () => setDialogo('cerrar') },
        ];
    }, [puedeOperar, sala, estado, noSePudo, correr, diaCerrado]);

    /* Saly, ayuda en pantalla (2026-11-04). Los tres avisos salen de lo que
     * esta pantalla ya sabe —el mismo juez que el candado del cierre—, así
     * que cuestan $0 y no pueden contradecir al botón. Sólo con la caja
     * abierta y el día sin cerrar: después ya no hay freno que explicar. */
    const DIALOGOS_SALY = { corte: 'el corte', ingreso: 'una entrada', salida: 'una salida', cerrar: 'el cierre del día', abrir: 'la apertura' };
    const cajaViva = estado?.abierta && !diaCerrado;
    /* La revisión fila por fila ($0): lo que supervisión miraría antes del
     * cierre. Mientras Saly está en prueba, sólo para quien la prueba. */
    const conSaly = salyAyudaParaMi(user?.id);
    const revision = useMemo(() => {
        if (!conSaly) return { lineas: [], motivos: new Map() };
        const lineas = lineasDelDia({ movimientos, deBolsas: [], cobros: [] });
        return { lineas, motivos: revisarMovimientos(lineas) };
    }, [conSaly, movimientos]);
    useSalyEnPantalla({
        modulo: sala ? 'caja' : null,
        titulo: `Mi caja · ${nombreSala}`,
        leer: () => ({
            sala: nombreSala, dia: estado?.dia, abierta: !!estado?.abierta, dia_cerrado: diaCerrado,
            vendiendo: estado?.turno_corriendo !== false, efectivo_esperado: estado?.efectivo ?? null,
            falta_por_contar: faltaPorContar,
            cortes: (estado?.cortes || []).slice(-10).map((c) => ({ hora: String(c.hora || '').slice(0, 5), tipo: c.tipo, estado: c.estado })),
            // Los movimientos que la persona ve en la lista, cortos: sin esto
            // Saly no podía contestar nada sobre una entrada o salida concreta.
            movimientos: (movimientos || []).slice(0, 20).map((m) => ({
                hora: m.registrado_at ? hora12(m.registrado_at) : null, tipo: m.tipo, concepto: m.concepto,
                detalle: m.detalle ? String(m.detalle).slice(0, 60) : undefined, monto: Number(m.monto) || 0,
                pago: m.forma_pago || undefined, boleta: m.numero_boleta || undefined,
                en_la_caja: m.erp_movimiento_id ? 'registrado' : 'sin registrar', anulado: m.anulado_at ? true : undefined,
                autorizacion: m.autorizacion || undefined,
            })),
            no_se_pudo_leer: noSePudo || null,
        }),
        avisos: [
            noSePudo ? avisoDeError(noSePudo, 'caja') : null,
            cajaViva ? avisoDeCortesSinResolver(cortesSinResolver) : null,
            /* «Falta por contar» sólo cuando se quiere CERRAR: a media tarde
             * es lo normal —el corte todavía no se hace— y avisarlo era ruido
             * (usuario, 2026-11-04: «es normal, no se ha hecho el corte, se me
             * hace irrelevante»). */
            cajaViva && dialogo === 'cerrar' && !cortesSinResolver.length ? avisoDeFaltaPorContar(faltaPorContar, { sala: nombreSala }) : null,
            cajaViva ? avisoDeRevision(revision.lineas, revision.motivos) : null,
        ],
        enFormulario: DIALOGOS_SALY[dialogo] || null,
    });

    /* «Abierta» y «vendiendo» no son lo mismo: la apertura del día puede estar
     * viva con el turno parado, y en ese estado no se puede cortar ni cerrar.
     * `=== false` a propósito — sin observar todavía, el estado contesta `true`
     * (ver `caja_estado`) y ahí no hay nada que anunciar. */
    const turnoParado = estado?.abierta === true && estado?.turno_corriendo === false;

    /* Un nombre CORTO. La caja escribe «RODRIGO EDUARDO MARQUEZ» y en una
     * tarjeta eso se corta a «RODRIGO EDUARDO M…», que es peor que dos
     * palabras: el apellido —lo que distingue a dos Rodrigos— es justo lo que
     * se pierde. Primer nombre y primer apellido, con mayúscula normal. */
    /* El recorte lo hace el canónico del portal (`utils/nameUtils`) y no una
     * copia local: la misma regla escrita dos veces se separa el día que una
     * gane un caso y la otra no. Acá sólo queda lo propio de esta pantalla —la
     * mayúscula normal, y devolver `null` en vez de «Personal» para que el
     * llamador pueda decir «se hizo desde la caja». */
    const corto = useCallback((texto) => {
        const limpio = String(texto || '').trim();
        if (!limpio) return null;
        return shortEmployeeName({ name: limpio }).split(/\s+/).map(conMayuscula).join(' ');
    }, []);

    /* Las CUATRO preguntas con las que alguien entra a esta pantalla, y ninguna
     * más (pedido del usuario, 1-sep: «no des tanta información en las cards.
     * lo que interesa más que todo ver es que todo esté bien: la caja, quién
     * abrió, quién hizo el corte y confirmó»).
     *
     * Las de antes contaban pendientes y bolsas —trabajo por hacer, no estado—
     * y repetían la mitad del panel de abajo. */
    const estado_dia = diaAbierto;

    const ultimoCorte = useMemo(
        () => [...cortesDelDia].filter((c) => c.tipo === 'C').pop() || null,
        [cortesDelDia],
    );

    /* TODAS las entregas del día, en orden — no sólo la última.
     *
     * Un día de sala tiene tantas entregas como cortes confirmados, y Salud 3
     * llegó a siete turnos en un día. Con una sola, la pantalla contestaría
     * «quién la tiene» y perdería por dónde pasó, que es lo que hay que
     * reconstruir cuando aparece una diferencia. La cadena la arma
     * `cadenaDeEntregas`.
     *
     * `CIERRE` y `SIN_HORARIO` quedan fuera a propósito: el primero es el
     * último corte del día —no hay a quién entregarle— y el segundo es el
     * instrumento diciendo que no pudo medir. Ninguno de los dos es una entrega
     * que faltó, y pintarlos como tal enseñaría a ignorar el aviso.
     */
    const entregasDelDia = useMemo(
        () => cortesDelDia.filter((c) => c.entrega === 'RECIBIDO' || c.entrega === 'SIN_ENTREGA'),
        [cortesDelDia],
    );

    const cuerpo = (
        <div className="p-4 md:p-6 space-y-6">
                {/* El carril y la píldora comparten UNA fila (§17.0). Las dos
                    mitades —`lg:flex-row` acá y `flex-1` en el carril— son
                    obligatorias: `useMedidaFila` busca el carril en el abuelo de
                    la píldora y le descuenta 314px lo tenga al lado o no, así
                    que en renglones separados roba ancho en silencio. */}
                <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                    {/* Cuatro números fijos, no un desglose de largo variable
                        (§17.0 — «cuántas tarjetas hay lo fija la vista, nunca el
                        dato»). Van SIEMPRE, también sin sala: esconder el carril
                        le descuenta 314px a la píldora igual —`useMedidaFila` lo
                        busca en el abuelo y reserva su ancho esté o no—. Sin
                        sala dicen «—», que es la respuesta honesta. */}
                    <CarrilCards className="flex-1" ariaLabel="Estado de la caja de esta sucursal">
                        {/* 1 · ¿Cuánto hay? Lo que el sistema espera adentro
                            AHORA, que hasta v2.886 no estaba en ninguna pantalla. */}
                        {/* Con el conteo a ciegas puesto, esta tarjeta cambia de
                            pregunta: en vez de «cuánto hay» dice «cuántas ventas
                            van», que es actividad y no la respuesta del corte. */}
                        {/* El número es `efectivo` y NO `registrado` (4-sep).
                            `registrado` es apertura más TODAS las ventas: una
                            venta con tarjeta entra ahí y no deja un billete, y
                            los ingresos y vales del cajón no entran. O sea que
                            la tarjeta decía «En la caja» sobre un número que no
                            es el del cajón, y desde hoy el panel de abajo
                            muestra la cuenta buena renglón por renglón — dos
                            cifras distintas para lo mismo en la misma pantalla
                            es peor que la que faltaba. */}
                        <StatCard icon={Landmark} label={veLosMontos ? 'En la caja' : 'Ventas de hoy'}
                            value={!sala || noSePudo ? '—'
                                : veLosMontos
                                    ? (estado?.efectivo != null ? formatMoney(estado.efectivo) : '—')
                                    : sinLeer?.ventas ? '—' : ventasDelDia}
                            sub={veLosMontos ? undefined : 'se cuenta al cortar'}
                            iconBg="bg-brand/10" iconCls="text-brand-text"
                            loading={cargando} />

                        {/* 2 · ¿Está abierta, y quién la abrió? Tres estados y no
                            dos: abierta, cerrada, y **no se pudo leer**. El
                            tercero decía «Cerrada · Nadie puede vender» sobre una
                            caja abierta desde las 6:58 — la respuesta contraria a
                            la verdad, sin nada que avisara que era una falla.

                            El nombre sale de quién apretó «Abrir la caja» en el
                            PORTAL, y de nadie más. Antes salía del sistema de la
                            caja, que da el nombre de la cuenta con la que la sala
                            abre siempre: La Popular decía «Mi La» —lo que queda
                            de «MI CAJA LA POPULAR» al recortarlo a dos palabras—
                            y las salas cuya cuenta sí lleva un nombre de persona
                            mostraban a ESA persona aunque hubiera abierto otra.
                            Sin fila del portal no se inventa un nombre: se dice
                            que se abrió por fuera, que es la verdad y además es
                            accionable.

                            Y CUATRO estados, no tres: la caja abierta con el
                            turno parado decía «Abierta · desde las 6:58» igual
                            que una que está vendiendo. El 3-sep las seis salas
                            quedaron así toda la tarde y la pantalla no lo dijo
                            ni una vez — el dato ya viajaba en la respuesta y no
                            lo leía nadie. */}
                        <StatCard icon={noSePudo ? AlertTriangle : turnoParado ? PlayCircle : estado?.abierta ? DoorOpen : Lock}
                            label={!sala ? 'La caja' : noSePudo ? 'Sin respuesta'
                                : turnoParado ? 'Turno cerrado'
                                    : estado?.abierta ? 'Abierta'
                                        /* «Cerrada · Nadie puede vender» sobre un día que
                                           terminó bien se lee como una falla. Cuando hay Z,
                                           la caja no está caída: el día TERMINÓ. */
                                        : diaCerrado ? 'Día cerrado' : 'Cerrada'}
                            value={!sala ? '—' : noSePudo ? 'No se pudo leer'
                                : turnoParado ? 'Hay que iniciarlo'
                                    : estado?.abierta ? (estado.desde || 'Abierta')
                                        : diaCerrado ? 'Ya se cerró el día' : 'Sin turno'}
                            sub={!sala || noSePudo ? undefined
                                : turnoParado ? 'La caja sigue abierta'
                                    : estado?.abierta
                                        ? (corto(estado.quien) || 'se abrió fuera del portal')
                                        : diaCerrado ? 'Vuelve a abrir mañana' : 'Nadie puede vender'}
                            iconBg={estado?.abierta && !turnoParado && !noSePudo ? 'bg-success/10' : 'bg-warning/10'}
                            iconCls={estado?.abierta && !turnoParado && !noSePudo ? 'text-success-text' : 'text-warning-text'}
                            valueCls={estado?.abierta && !turnoParado && !noSePudo ? 'text-success-text' : 'text-warning-text'}
                            loading={cargando} />

                        {/* 3 · ¿Se cortó, y quién? Sin `cortes_caja` la lista
                            llega vacía por policy, así que se dice «—» en vez de
                            «sin cortar»: son respuestas opuestas.

                            El nombre es el de quien apretó «Hacer corte» en el
                            PORTAL, sellado en la fila. Antes salía de
                            `empleado_texto` —el nombre de la CUENTA con la que
                            la sala corta— y era el mismo defecto que la tarjeta
                            de la caja mostraba como «Mi La»: en tres salas no es
                            una persona y en las otras tres es una que no cortó.
                            Sin fila del portal no se inventa un nombre. */}
                        <StatCard icon={Scale} label="Último corte"
                            value={!sala || !puedeVerCortes ? '—'
                                : ultimoCorte ? hora12(ultimoCorte.hora) : 'Sin cortar'}
                            sub={ultimoCorte
                                ? (corto(ultimoCorte.hizo?.name) || 'se hizo desde la caja')
                                : !puedeVerCortes ? 'sin permiso para verlos' : undefined}
                            iconBg={ultimoCorte ? 'bg-brand/10' : 'bg-warning/10'}
                            iconCls={ultimoCorte ? 'text-brand-text' : 'text-warning-text'}
                            valueCls={!ultimoCorte && sala && puedeVerCortes ? 'text-warning-text' : undefined}
                            loading={cargando} />

                        {/* 4 · ¿Alguien lo revisó? Un corte sin confirmar es
                            trabajo pendiente de otra persona, y es la última
                            pregunta de «¿está todo bien?».

                            La ENTREGA no vive acá: se probó en esta tarjeta y el
                            usuario la rechazó («quiero algo más visual, con la
                            foto»). Y tenía razón de forma: 148px de ancho no dan
                            para una cara, y un nombre suelto bajo el rótulo
                            «Confirmado» nombra a quien confirmó, que es otra
                            persona. Vive en `EntregaDelTurno`. */}
                        <StatCard icon={ShieldCheck} label="Confirmado"
                            value={!sala || !puedeVerCortes || !ultimoCorte ? '—'
                                : ultimoCorte.estado === 'CONFIRMADO' ? 'Sí'
                                    : ultimoCorte.estado === 'DESCARTADO' ? 'Descartado' : 'Falta'}
                            sub={ultimoCorte?.resuelto_por
                                ? (corto(firmantes.get(ultimoCorte.resuelto_por)?.name) || 'sin nombre')
                                : ultimoCorte ? 'nadie lo ha revisado' : undefined}
                            iconBg={ultimoCorte?.estado === 'CONFIRMADO' ? 'bg-success/10' : 'bg-warning/10'}
                            iconCls={ultimoCorte?.estado === 'CONFIRMADO' ? 'text-success-text' : 'text-warning-text'}
                            valueCls={ultimoCorte && ultimoCorte.estado !== 'CONFIRMADO' ? 'text-warning-text' : undefined}
                            loading={cargando} />
                    </CarrilCards>

                    {/* La sala y las acciones van en la píldora, no sueltas en el
                        cuerpo: es el lugar único donde se mira qué recorta la
                        vista y qué se puede hacer (§17, §15.5). Una sola primaria
                        por barra — el corte cuando la caja está abierta, abrirla
                        cuando no.
                        La barra se pinta SIEMPRE, también sin sala elegida: es la
                        ranura donde se elige, y esconderla dejaría el vacío sin
                        salida — que fue el defecto que la trajo acá. */}
                    <div className="flex justify-end min-w-0">
                        <FilterBar acciones={acciones}>
                            {salas.length > 1 && (
                                <FilterBar.Section active={!!sala} label="sucursal">
                                    <FilterBar.Sucursal value={sala} onChange={setSala}
                                        options={opcionesDeSala} />
                                </FilterBar.Section>
                            )}
                        </FilterBar>
                    </div>
                </div>

                {!sala && alcance === 'ALL' && (conCaja === null || !branches.length) && (
                    <EmptyState compact icon={Wallet} title="Buscando las sucursales…"
                        subtitle="Buscando qué sucursales tienen caja." />
                )}
                {!sala && !(alcance === 'ALL' && (conCaja === null || !branches.length)) && (
                    <EmptyState compact icon={Wallet} fallo={salasNoCargo && alcance === 'ALL' && !salas.length}
                        title={salas.length ? 'Elige una sucursal'
                            : alcance !== 'ALL' ? 'No tienes una sucursal asignada'
                                : 'No hay sucursales con caja'}
                        subtitle={salas.length
                            ? 'No tienes una sucursal con caja asignada. Elige arriba cuál quieres ver.'
                            /* Con alcance de una sola sala y sin sala en la ficha no hay
                               NADA que ofrecer, y decir «todavía no se ha visto ninguna
                               caja abierta» manda a mirar la caja cuando lo que falta es
                               la ficha. Son dos vacíos distintos y se leían igual. */
                            : alcance !== 'ALL'
                                ? 'Solo puedes operar la caja de tu sucursal, y no tienes ninguna asignada. Pídesela a Talento Humano.'
                                : 'Todavía no hay ninguna caja abierta.'} />
                )}

                {/* Cómo va la sala contra la meta de HOY. Va acá arriba y no
                    al pie: es la pregunta con la que la sala abre esta pantalla
                    por la mañana, y al pie de una lista de movimientos la
                    tendría que ir a buscar. Se dibuja sola o no se dibuja — sin
                    permiso, sin meta del mes o sin sala elegida no deja hueco. */}
                {sala && <MetaDelDia branchId={sala} />}

                {sala && cargando && <LoadingState label="Mirando la caja" />}

                {sala && !cargando && noSePudo && (
                    <Notice variant="danger" icon={AlertTriangle}>
                        <span className="font-bold">No se pudo leer la caja de esta sucursal.</span>
                        <span className="block mt-0.5 font-normal">
                            {noSePudo}. No se sabe si está abierta, así que por ahora no puedes hacer nada aquí.
                        </span>
                        <span className="block mt-2">
                            <Button variant="secondary" size="sm" onClick={cargar}>Volver a intentar</Button>
                        </span>
                    </Notice>
                )}

                {sala && !cargando && !noSePudo && sinLeer && (
                    <Notice variant="danger" icon={AlertTriangle}
                        action={<Button variant="secondary" size="sm" onClick={cargar}>Volver a intentar</Button>}>
                        No se pudo leer todo lo de este día. Si falta un movimiento, no lo anotes otra vez.
                    </Notice>
                )}

                {sala && !cargando && !noSePudo && (
                    <>
                        {/* ── LO QUE LA CAJA TODAVÍA CUENTA NO SE AVISA ACÁ ────
                            Acá vivían DOS avisos sobre lo mismo: un recuadro
                            naranja y, bajo el panel, el renglón de `ValesDeCaja`.
                            Los dos leían la misma consulta y hablaban del mismo
                            dinero — los $175.00 de Salud 4 del 4-sep salían
                            nombrados tres veces en una pantalla.

                            Se quitaron los dos, pedido del usuario después de
                            preguntar cuatro veces qué eran: *«los recuadros para
                            mí están de más, sólo lo que dice que entra en el
                            corte es suficiente»*. Y tiene razón por una razón que
                            no es de gusto: **el dato ya está donde se lo busca**.
                            Cada salida de bolsa trae su reparto con «entra al
                            corte» / «ya cerrada» por bolsa (ver `MovimientosDelDia`),
                            y el detalle de la bolsa ya descuenta el vale — S4-1256
                            muestra $356.01 − $175.00 = $181.01. Un aviso arriba
                            que repite eso no informa: le pone forma de problema a
                            algo que el corte resuelve solo.

                            Lo que SÍ queda es el aviso del diálogo de corte, que
                            llega en el único momento en que importa —justo antes
                            de escribir el vale— y dice qué se va a escribir.

                            ⚠️ Con esto se fue también el botón «Anotar en la
                            caja», que era la salida a mano para cuando el corte se
                            hace en la pantalla del sistema y nadie escribe el
                            vale. `ValesDeCaja` sigue en el repo, sin llamador. Si
                            vuelve a hacer falta, su lugar es el detalle de la
                            bolsa —que ya muestra el vale— y no una barra arriba. */}

                        {/* Va primero: es lo que frena el corte y el cierre, y el
                            aviso trae a esta pantalla. No dibuja nada si no hay. */}
                        <PendientesDeCaja sala={sala} recarga={movimientos} llevar={params.has('pendientes')}
                            onLlegado={alLlegarAPendientes} onResuelto={cargar} />

                        <PanelDelDia estado={estado} ventas={ventas} sinLeer={!!sinLeer?.ventas} veLosMontos={veLosMontos}
                            entregas={entregasDelDia} personas={firmantes} />

                        {/* Los bonos de promoción que esta sala paga (vendedores; y
                            en Salud 3, bodega). No dibuja nada si no debe ninguno.
                            El dinero sale por la MISMA salida del cajón que el
                            botón de arriba. */}
                        <BonosPorPagar sala={sala} cajaAbierta={estado?.abierta === true}
                            puedeOperar={puedeOperar} onSalida={anotarSalidaDelCajon} />

                        <MovimientosDelDia sinLeer={!!sinLeer?.movimientos} movimientos={movimientos} deBolsas={deBolsas} revisionSaly={revision.motivos}
                            cobros={cobros}
                            dia={estado?.dia} tipos={tipos} puedeOperar={puedeOperar}
                            puedeVerBolsas={puedeVerBolsas} onCorregir={setCorrigiendo}
                            onReenviar={setReenviando}
                            ocupado={ocupado}
                            onMandar={(mov) => correr(() => mandarALaCaja({ sala, movimiento: mov.id }), 'Quedó en la caja.')}
                            anotaron={anotaron} cortes={cortesDelDia}
                            correcciones={correcciones} />

                        {/* Sólo si hubo algún cobro con tarjeta: sin ellos no
                            hay nada que cuadrar y la consulta sobra. */}
                        {/* Las facturas de Mapfre sin el pago del asegurado: se
                            dice acá, donde la sala mira su caja, y no sólo al
                            abrir el diálogo. */}
                        {puedeOperar && mapfrePorCobrar > 0 && (
                            <Notice variant="warning" icon={ShieldCheck}
                                action={<Button size="sm" variant="secondary" onClick={() => setDialogo('mapfre')}>Cobrar</Button>}>
                                {mapfrePorCobrar === 1 ? 'Una factura de Mapfre no tiene' : `${mapfrePorCobrar} facturas de Mapfre no tienen`} el
                                pago del asegurado anotado.
                            </Notice>
                        )}

                        {(movimientos || []).some((m) => m.forma_pago === 'TARJETA' && !m.anulado_at) && (
                            <VouchersDelDia sala={sala} dia={estado?.dia} version={movimientos} />
                        )}

                        {!puedeOperar && (
                            <Notice variant="info" icon={Lock}>
                                Puedes ver el estado de la caja, pero no operarla desde el portal.
                            </Notice>
                        )}
                    </>
                )}
        </div>
    );

    const todo = (
        <>
            {cuerpo}

            <DialogoAbrir abierto={dialogo === 'abrir'} ocupado={ocupado}
                onClose={() => setDialogo(null)}
                onAbrir={(monto) => correr(() => abrirCaja({ sala, montoApertura: monto }), 'La caja quedó abierta.')} />

            {/* `key` y no un efecto que limpie al cerrar: el diálogo se
                REMONTA en cada apertura, así que empieza vacío por
                construcción. Sin esto, abrir «Salida» después de una entrada
                llegaba con el tipo de la entrada elegido — y los tipos de los
                dos sentidos no son los mismos, así que el desplegable mostraba
                un código que su propia lista no tiene. */}
            {dialogo === 'abono' && (
                <Suspense fallback={null}>
                    <DialogoAbono abierto ocupado={ocupado} sala={sala}
                        onClose={() => setDialogo(null)}
                        onGuardar={async (datos) => {
                            setOcupado(true);
                            const r = await anotarAbono({
                                diaCaja: diaDeLaCaja.current,
                                sala, monto: datos.monto,
                                clienteNombre: datos.cliente_nombre,
                                clienteTelefono: datos.cliente_telefono,
                                renglones: datos.renglones, total: datos.total,
                                venceEl: datos.vence_el,
                                // Si este mismo abono llega dos veces, el
                                // servidor contesta con el que ya escribió.
                                clave: datos.clave,
                            });
                            setOcupado(false);
                            if (r.error) { showToast('No se pudo anotar el abono', mensajeAmigable(r.error), 'error'); return; }
                            setDialogo(null);
                            cargar();
                            showToast(`Abono anotado · ${r.abono?.folio || ''}`,
                                'El comprobante va a la impresora.', 'success');
                            /* El papel sale como parte del acto, igual que el
                             * comprobante del corte. Y se arma con la fila QUE
                             * QUEDÓ ESCRITA —con su folio y su vencimiento—, no
                             * con lo que el formulario creía estar mandando: si
                             * los dos difieren, el papel dice lo que dice la
                             * base. Un fallo de impresión no deshace el abono. */
                            if (r.abono) await imprimirAbono(r.abono);
                        }} />
                </Suspense>
            )}

            {reenviando && (
                <Suspense fallback={null}>
                    <DialogoReenviarIngreso movimiento={reenviando} sala={sala} userId={user?.id}
                        onClose={() => setReenviando(null)}
                        onReenviado={() => { setReenviando(null); cargar(); }} />
                </Suspense>
            )}

            {dialogo === 'mapfre' && (
                <Suspense fallback={null}>
                    <DialogoMapfre abierto ocupado={ocupado} sala={sala}
                        onClose={() => setDialogo(null)}
                        onCobrar={async ({ clave, monto, factura, asegurado, pago }) => {
                            const tipo = tiposDeCaja.find((t) => t.codigo === 'MAPFRE') || null;
                            const comprobante = await subirFotoDelPago(pago);
                            if (comprobante.error) return;
                            // El monto y el concepto los rehace el servidor con la
                            // factura; lo que viaja es lo que la pantalla mostró,
                            // para que frene si no coincide.
                            const r = await correr(
                                () => anotarIngreso({
                                    diaCaja: diaDeLaCaja.current, sala, monto, clave, tipo: 'MAPFRE',
                                    concepto: tipo?.etiqueta || 'Pago de asegurado Mapfre',
                                    mapfre: { invoice_id: factura.id, customer_id: asegurado.id },
                                    fotoUrl: comprobante.url,
                                    ...datosDeFormaDePago(pago, comprobante.url),
                                }),
                                'Pago del asegurado anotado.',
                            );
                            if (r?.movimiento) {
                                await imprimirMovimiento(r.movimiento, tipo, {
                                    detalle: String(r.movimiento.detalle || r.movimiento.concepto || '')
                                        .replace(/^Pago asegurado Mapfre · /, ''),
                                    persona: asegurado.name || '',
                                    comoSeComprobo: null,
                                });
                            }
                            setMapfreVersion((v) => v + 1);
                        }} />
                </Suspense>
            )}

            {/* Apartar o encargar (2026-10-20): reemplaza al abono para apartar.
                El anticipo se cobra con su forma de pago y queda ligado a la
                reserva o al encargo; la constancia lleva el código en barras. */}
            {dialogo === 'apartar' && (
                <Suspense fallback={null}>
                    <DialogoApartar abierto ocupado={ocupado} sala={sala} nombreSala={nombreSala} atiende={user?.name}
                        onClose={() => setDialogo(null)}
                        onCobrar={async ({ clave, monto, apartado, pago, papel }) => {
                            setOcupado(true);
                            const r = await cobrarAnticipo({ sala, nombreSala, userId: user?.id, quienAtiende: user?.name,
                                clave, monto, apartado, pago, papel });
                            setOcupado(false);
                            if (!r.ok) { showToast('No se pudo cobrar', mensajeAmigable(r.error), 'error'); return false; }
                            showToast(r.aviso ? 'Anticipo cobrado, con un pendiente' : 'Anticipo cobrado',
                                r.aviso ?? `${r.apartado.codigo} · saldo ${formatMoney(Number(r.apartado.saldo ?? 0))} al retirar`,
                                r.aviso ? 'warning' : 'success');
                            if (r.papel) showToast('No se imprimió la constancia', mensajeAmigable(r.papel), 'warning');
                            cargar();
                            // Lo apartado vuelve: quien apartó con traslado lo necesita para pedirlo.
                            return r.apartado;
                        }} />
                </Suspense>
            )}

            {dialogo === 'aplicacion' && (
                <Suspense fallback={null}>
                    <DialogoAplicacion abierto ocupado={ocupado} sala={sala}
                        onClose={() => setDialogo(null)}
                        onCobrar={async ({ clave, monto, aplicacion, pago }) => {
                            const tipo = tiposDeCaja.find((t) => t.codigo === 'APLICACION') || null;
                            const comprobante = await subirFotoDelPago(pago);
                            if (comprobante.error) return;
                            /* El concepto y el monto los rehace el servidor con la
                             * venta y el precio vigente; lo que viaja acá es lo que
                             * la pantalla mostró, para que frene si no coincide. */
                            const r = await correr(
                                () => anotarIngreso({
                                    diaCaja: diaDeLaCaja.current, sala, monto, clave, tipo: 'APLICACION', aplicacion,
                                    concepto: tipo?.etiqueta || 'Aplicacion de inyeccion',
                                    fotoUrl: comprobante.url,
                                    ...datosDeFormaDePago(pago, comprobante.url),
                                }),
                                aplicacion.aplicar_ahora > 0
                                    ? 'Aplicación cobrada.'
                                    : 'Aplicación cobrada. Queda pendiente a nombre del cliente.',
                            );
                            if (r?.movimiento) {
                                await imprimirMovimiento(r.movimiento, tipo, {
                                    detalle: String(r.movimiento.detalle || r.movimiento.concepto || '')
                                        .replace(/^Aplicacion de inyeccion · /, ''),
                                    persona: '',
                                    comoSeComprobo: null,
                                });
                            }
                        }} />
                </Suspense>
            )}

            {/* Sólo la ENTRADA. La salida se mudó a `SalidaDeBolsa`, que hoy es
                el único diálogo de salida: tenía el catálogo completo, la
                lectura de la boleta y la identidad por carné, y con el origen
                decidiéndose por el monto dos formularios eran dos respuestas a
                la misma pregunta. Los dos motivos que sólo existían acá
                —bonificación y devolución— se mudaron a `bolsas_tipos_salida`
                con la migración `20260902174000`.

                El componente sigue sabiendo dibujar una salida (`entra=false`);
                esa mitad queda para borrar en una pasada aparte, junto con el
                `identifica_receptor` de `caja_tipos_movimiento`. */}
            <DialogoMovimiento key={dialogo} abierto={dialogo === 'ingreso'}
                entra ocupado={ocupado} sala={sala} userId={user?.id}
                tipos={tiposDeCaja}
                // Dos tipos llevan su propio diálogo: el abono (comprobante) y la
                // aplicación de inyección (se asigna a la venta). Lo decide la
                // bandera del catálogo; acá sólo se elige cuál de los dos.
                onComprobante={(t) => setDialogo(t?.codigo === 'APLICACION' ? 'aplicacion'
                    : t?.codigo === 'MAPFRE' ? 'mapfre' : t?.codigo === 'APARTADO' ? 'apartar' : 'abono')}
                onClose={() => setDialogo(null)}
                onAnotar={async (datos, tipoElegido, identificada) => {
                    const r = await correr(
                        () => anotarIngreso({ diaCaja: diaDeLaCaja.current, sala, ...datos }),
                        'Ingreso anotado.',
                    );
                    // El papel se arma con la fila que devolvió el servidor —con
                    // su número y su fecha—, no con lo que el formulario mandó.
                    if (r?.movimiento) {
                        await imprimirMovimiento(r.movimiento, tipoElegido, {
                            detalle: datos.detalle,
                            persona: identificada?.name || datos.recibe || datos.vendedor || '',
                            // Sale de la FILA, que lo trae del vale consumido:
                            // el navegador no decide cómo se comprobó.
                            comoSeComprobo: r.movimiento.recibido_metodo || null,
                        });
                    }
                }} />

            <DialogoCorte sala={sala} abierto={dialogo === 'corte'} ocupado={ocupado} resultado={resultado}
                dia={diaAbierto ?? hoySV()} conCortes={puedeVerCortes} onImprimir={imprimirCorte}
                resolviendo={ocupadoId != null}
                /* Los que quedaron a medias. Con uno solo, el diálogo no pide
                   un número: pide resolver aquél. Van los DOS —la cuenta que
                   sale de la caja y las filas que se pueden firmar— porque no
                   siempre coinciden: ver `pendientesDelDia`. */
                sinResolver={cortesSinResolver}
                sinResolverFilas={pendientesDelDia}
                onResolverPendiente={async (corte, decision, motivo) => {
                    if (!await resolver(corte, decision, { motivo })) return;
                    cargar();
                }}
                onResolver={async (estado, motivo) => {
                    /* La fila del corte llega por el sync, que corre después:
                     * se busca por el número que devolvió el sistema de la caja.
                     * Si todavía no está, se dice — y se resuelve desde Cortes,
                     * que es donde va a aparecer. */
                    const delDia = await fetchCortes({ desde: estado_dia, hasta: estado_dia });
                    const mio = (delDia || []).find(
                        (c) => String(c.erp_corte_id) === String(resultado?.id_corte),
                    );
                    if (!mio) {
                        showToast('Todavía no aparece el corte',
                            'Ya se registró. Aparece en el portal en unos minutos. ' + 'Confírmalo desde Cortes.', 'warning');
                        return;
                    }
                    /* ── LOS DOS PAPELES LOS MANDA `resolver`, no esta vista ─
                     *
                     * Pedido del usuario (2-sep): «si se confirma debería
                     * imprimirse el corte de caja y el de bolsa de efectivo. Si
                     * se descarta ninguno de los dos, para ahorrar papel». Y el
                     * 4-sep, la otra mitad: «corte confirmado significa papel de
                     * corte también, así que debe imprimir ambos en ambos casos».
                     *
                     * El comprobante salía DESDE ACÁ, con el `resultado` que
                     * quedó en memoria de esta pestaña, así que sólo salía
                     * cortando y confirmando en la misma sesión de esta
                     * pantalla. La etiqueta de la bolsa, en cambio, la mandaba
                     * `useResolverCorte` para las cuatro. Confirmar desde el
                     * módulo —que es lo que la sala hace 12 veces contra 3—
                     * dejaba la bolsa etiquetada y el corte sin papel: pasó en
                     * La Popular el 4-sep y lo apretaron tres veces.
                     *
                     * Los dos se mudaron al hook, que los arma desde la FILA.
                     * Acá no queda nada que imprimir: un segundo envío desde
                     * esta vista sería el mismo papel dos veces.
                     *
                     * El botón «Imprimir» del diálogo SIGUE, y cubre el caso de
                     * arriba: cuando el corte todavía no llegó al portal se sale
                     * por `return` y la confirmación se hace desde Cortes — ahí
                     * el papel de esta sesión es lo único que hay. */
                    if (!await resolver(mio, estado, { motivo })) return;
                    /* ── CONFIRMAR NO CIERRA EL TURNO ──────────────────────
                     *
                     * Acá se llamaba a `cerrarTurno(sala)`. Se quita por
                     * decisión del usuario (3-sep): «confirmar no cierra turno,
                     * eso es incorrecto, por eso ahora decidimos eso de
                     * entregar caja». Lo que hace que el conteo sea de alguien
                     * es la ENTREGA —quien recibe firma con su carné, ver
                     * `EntregaDeCaja`—, no terminar el turno del sistema.
                     *
                     * Y era el ÚNICO camino que lo cerraba: `cerrarTurno` vivía
                     * sólo en esta pantalla, así que confirmar desde Cortes, la
                     * campana o Inicio no lo tocaba. El mismo botón hacía dos
                     * cosas distintas según dónde se apretara — y nadie podía
                     * notarlo, porque las dos «funcionan».
                     *
                     * Lo que costó, medido el 3-sep: fue el primer día con las
                     * SEIS salas confirmando desde Mi caja (8 de 8, contra 1 de
                     * 8 el día anterior) y las seis terminaron con el turno
                     * cerrado en el sistema de la caja, mostrando «Iniciar
                     * Turno». El portal no tiene ese botón y «Abrir caja» se
                     * niega con «Esa caja ya está abierta», así que la sala
                     * quedaba obligada a ir al sistema. Vender siguió
                     * funcionando —lo que factura es la APERTURA, que seguía
                     * viva— pero el circuito de caja del portal no.
                     *
                     * El cierre del DÍA sí cierra el turno, y es otro acto:
                     * `cerrarElDia` (Z + cerrar turno). */
                    setDialogo(null); setResultado(null); cargar();
                }}
                onClose={() => {
                    /* ── SALIR DE ACÁ DEJA EL CORTE SIN RESOLVER, Y SE DICE ──
                     *
                     * El corte YA EXISTE en el sistema de la caja apenas se
                     * aprieta: cerrar esta pantalla no lo deshace, lo deja
                     * PENDIENTE. Y en silencio, que es lo que hizo que en
                     * Salud 1 se repitiera dos veces —«les imprime el corte
                     * pero el corte no queda confirmado ni descartado»—: no
                     * hay error, no falta nada en pantalla, y el papel salió.
                     *
                     * El aviso dura más que un toast normal a propósito: dice
                     * lo que se rompe después, que es lo que nadie relaciona
                     * con haber cerrado un diálogo. */
                    if (resultado?.ok) {
                        showToast('El corte quedó sin resolver',
                            'No se confirmó ni se descartó. Hasta resolverlo, no puedes ' + 'hacer otro corte ni cerrar el día.', 'warning', 9000);
                    }
                    setDialogo(null); setResultado(null);
                }}
                onCortar={async (efectivo, cortesLeidos) => {
                    setOcupado(true);
                    const bruto = await hacerCorte({ sala, efectivo });
                    setOcupado(false);
                    if (bruto.error) { showToast('No se pudo hacer el corte', mensajeAmigable(bruto.error), 'error'); if (bruto.error.ingresosSinCaja) llevarAPendientes(); return; }
                    /* La diferencia que importa es la del TRAMO: lo que se
                     * movió desde el último corte confirmado del día (usuario,
                     * 2026-10-05). La base sale de la fila completa cuando se
                     * puede ver el módulo de cortes, y si no de `estado.cortes`,
                     * que desde 2026-10-24 trae las piezas del tiquete: sin
                     * ellas el juez caía a `diferencia_erp`, la cifra cruda del
                     * origen (corte 161: −$970.39 donde cuadró +$0.01). */
                    const base = cortesLeidos.length ? cortesLeidos : (estado?.cortes || []);
                    const r = conTramoDelCorte(conLaCuentaBuena(bruto), acumuladoAntesDe(base));
                    setResultado(r);
                    cargar();
                    /* ── ACÁ NO SE IMPRIME NADA ────────────────────────────
                     *
                     * El papel del corte salía justo acá, apenas hecho el corte
                     * — o sea antes de que existiera la decisión, así que un
                     * conteo descartado ya se había gastado su papel. Se movió
                     * a `onResolver`, donde se firma; el porqué y la medición
                     * están ahí. El comprobante existe igual y se puede mandar
                     * cuando se quiera con el botón «Imprimir» del diálogo. */
                }} />

            {dialogo === 'salida' && (
                <Suspense fallback={null}>
                    {/* El ÚNICO diálogo de salida. El origen —cajón o bolsa— lo
                        decide el monto adentro: la prioridad es la caja, y las
                        bolsas son el segundo camino (regla del usuario, 2-sep).

                        `efectivoEnCaja` lo calcula el SERVIDOR y no esta
                        pantalla: «Monto Registrado» del origen incluye las
                        ventas que no fueron en efectivo y lo que ya se embolsó
                        hoy, y la corrección necesita leer `sales_invoices` sin
                        depender del permiso de quien mira. Ver
                        `efectivoEnElCajon` en `operar-caja`. */}
                    <SalidaDeBolsa abierto bolsas={bolsas} saldos={null}
                        sala={sala} efectivoEnCaja={estado?.efectivo ?? null}
                        onSalidaDeCaja={anotarSalidaDelCajon}
                        diaCaja={estado?.abierta ? estado?.dia ?? null : null}
                        onClose={() => setDialogo(null)}
                        onHecho={trasLaSalidaDeBolsa} />
                </Suspense>
            )}

            <DialogoCorregir movimiento={corrigiendo} ocupado={ocupado}
                onClose={() => setCorrigiendo(null)}
                onPedir={async (que, motivo, montoNuevo, forma) => {
                    // Con foto del comprobante, se sube antes de pedir: quien
                    // decide la tiene que ver en la solicitud.
                    const comprobante = forma ? await subirFotoDelPago({ forma: forma.forma, foto: forma.foto }) : { url: null };
                    if (comprobante.error) return;
                    await correr(
                        () => pedirCorreccion({ sala, movimiento: corrigiendo.id, que, motivo, montoNuevo,
                            formaNueva: forma?.forma ?? null, fotoUrl: comprobante.url }),
                        'Queda pedido. Alguien tiene que aprobarlo.',
                    );
                    setCorrigiendo(null);
                }} />

            {dialogo === 'cerrar' && (
                <DialogoCerrar sala={sala} ocupado={ocupado} sinCorte={sinCorteHoy} sinConfirmar={corteSinConfirmar}
                    sinResolver={cortesSinResolver} falta={faltaPorContar}
                    onClose={() => setDialogo(null)}
                    onCortar={() => { setResultado(null); setDialogo('corte'); }}
                    /* El Z se COMPRUEBA y su respuesta se dice. `z: false` llega
                       como `aviso`, que `correr` ahora muestra. */
                    onCerrar={() => correr(() => cerrarElDia(sala), 'El día quedó cerrado.')}
                    /* Una venta que el sistema eliminó dejó de contar: se dice
                       qué fue y se recarga, con lo que la diferencia se va. */
                    onRevisado={(marcadas) => {
                        showToast(marcadas.length === 1
                            ? 'Una venta del día ya no existe'
                            : `${marcadas.length} ventas del día ya no existen`,
                        marcadas.map((m) => `Factura ${Number(String(m.correlativo).split('_')[0]) || m.correlativo} · ${formatMoney(m.total)}`).join(' · ')
                            + '. Dejó de contar en la caja; Facturación ya está avisada.', 'warning');
                        cargar();
                    }}
                    onReconocer={(reconocer) => correr(() => cerrarElDia(sala, { reconocer }),
                        'El día quedó cerrado, con la diferencia anotada.')} />
            )}

            {/* «¿Quién recibe la caja?» al confirmar un corte. Va dentro de
                `todo` para que aparezca también cuando Efectivo se pinta como
                PESTAÑA de otra vista: colgado del `GlassViewLayout` de abajo,
                ese camino se quedaría sin diálogo y la confirmación esperaría
                para siempre. Ver `useResolverCorte`. */}
            {dialogoDeEntrega}
        </>
    );

    if (comoPestana) return todo;
    return (
        <GlassViewLayout icon={Wallet} title={`Mi caja${nombreSala ? ` · ${nombreSala}` : ''}`}>
            {todo}
        </GlassViewLayout>
    );
}

/**
 * `2026-08-30` → `sáb 30 ago`.
 *
 * El mediodía y `timeZone: 'UTC'` no son adorno: una fecha sin hora se lee como
 * medianoche UTC y en San Salvador eso es el día ANTERIOR, así que el rótulo
 * mostraría un día que no es. Es el mismo idioma que ya usan Cortes y las
 * bitácoras.
 */
const fechaLegible = (f) => (f
    ? fechaTexto(f, {
        weekday: 'short', day: '2-digit', month: 'short' })
    : '');

/* La hora de un movimiento, en el huso de la SALA y no en el del navegador.
 * `registrado_at` es un instante con zona; leído en local, alguien mirando desde
 * otro huso vería la remesa de las 12:59 a otra hora y no tendría cómo saberlo. */
const horaLegible = (cuando) => (cuando ? hora12(cuando) : '');


/** Sale del dato, no de una lista escrita a mano: `efectivo` → `Efectivo`. */
// `conMayuscula` vive en el núcleo (`cajaDelDia`): la app la usa igual.

/** Un renglón de la cuenta del efectivo: rótulo a la izquierda, monto a la
 *  derecha. Existe porque son seis y escritos a mano se desalinean solos. */
// Una sola lista vacía: así un `useMemo` que depende de ella no recalcula en cada render.
const SIN_FILAS = [];

function Renglon({ rotulo, monto, fuerte = false, apagado = false }) {
    return (
        <div className="flex items-baseline justify-between gap-3">
            <span className={`text-body-sm ${fuerte ? 'font-bold text-content' : 'text-content-2'}`}>
                {rotulo}
            </span>
            <span className={`tabular-nums ${fuerte ? 'font-black text-brand-text'
                : apagado ? 'text-content-2' : 'font-semibold text-content'}`}>
                {formatMoney(monto)}
            </span>
        </div>
    );
}

/**
 * El día de esta caja, en una tarjeta: qué caja es, desde cuándo, quién la
 * abrió, con cuánto, y qué se ha vendido — **por todas las formas de pago**.
 *
 * Las formas importan y no son un adorno: el comprobante de la caja lista al
 * pie sólo tarjeta y crédito, así que una transferencia o un cheque quedan
 * sumados dentro del «efectivo» y nadie los ve por separado. La cifra sale de
 * las facturas del portal, que es la fuente independiente del papel.
 *
 * ── DOS totales, y el segundo es el del CAJÓN (4-sep) ──────────────────────
 *
 * Hasta hoy el panel se detenía en «de lo vendido, en efectivo» y decía —acá
 * mismo, por escrito— que no le tocaba responder cuánto hay en el cajón. Lo
 * levantó la sala mirando su propia pantalla: «en caja no debería haber
 * $118.75 sumando el dolar de ingreso?». Tenía razón, y el dólar no estaba
 * sumado en NINGUNA parte del portal — ver la migración
 * `el_cajon_cuenta_sus_ingresos_y_sus_vales`.
 *
 * Así que ahora la cuenta se muestra entera, renglón por renglón, y el total
 * es su suma a la vista: «debe mostrar todo, ahí mismo debe decir + Ingresos y
 * − Vales. y dejar ambos montos, el total vendido y abajo el total en
 * efectivo» (usuario, 4-sep).
 *
 * **Los renglones del efectivo salen de `estado`, no de `ventas`**, aunque el
 * desglose por forma de pago de arriba salga de `ventas`. No es un descuido:
 * el total es el que calculó el servidor con `caja_efectivo_piezas`, y si la
 * pantalla rearmara la suma con sus propias piezas tendría dos respuestas para
 * el mismo cajón el día que una de las dos lecturas llegue un segundo después.
 * Es la regla del mismo juez con las mismas piezas.
 *
 * Sigue detrás de `veLosMontos`, que es lo que importa: «total en efectivo» ES
 * la respuesta del conteo a ciegas, y quien cuenta ese cajón no puede verla
 * antes de contar. No abre nada nuevo — «de lo vendido, en efectivo» ya era
 * casi el mismo número y vivía detrás de la misma puerta.
 */
function PanelDelDia({ estado, ventas, sinLeer = false, veLosMontos = true, entregas, personas }) {
    /* La caja CERRADA no borra la entrega. El panel existía sólo mientras
     * hubiera turno abierto —sin turno no hay ventas que desglosar—, y colgarle
     * la cadena de manos con esa misma guarda la habría hecho desaparecer justo
     * al final del día, que es cuando alguien pregunta con quién quedó. */
    const hayEntrega = (entregas || []).length > 0;
    if (!estado?.abierta && !hayEntrega) return null;

    // La cuenta sale del núcleo (`cuentaDelCajon`): la app nativa pinta la misma.
    const { formas: filas, total, docs, pz, enCaja, puedeSumar, efectivoVendido, enBolsas } =
        cuentaDelCajon({ estado, ventas });

    /* La fila de «Caja · Abierta desde · La abrió · Monto de apertura» se fue de
     * acá: decía LO MISMO que las tarjetas de arriba, tres centímetros más
     * abajo y con el nombre completo en mayúsculas. Lo único que no repetía era
     * el monto de apertura, que va ahora al pie del desglose — es parte de la
     * cuenta del día, no del encabezado. */
    return (
        <div data-surface="card" className="rounded-2xl p-4 md:p-5 space-y-4">
            {/* Por qué manos pasó la caja. Va de ENCABEZADO y no en una tarjeta
                propia: una caja de ancho completo para una línea de contenido
                deja ~1400px vacíos en un monitor de 1900 («espacios
                desperdiciados», usuario 3-sep). Acá comparte borde y relleno
                con el dinero del turno, que es de lo que habla. */}
            {hayEntrega && (
                <div className="pb-3 border-b border-border-card">
                    <EntregaDelTurno entregas={entregas} personas={personas} />
                </div>
            )}

            {estado?.abierta && (filas.length === 0 ? (
                /* Cero ventas y «no pude leerlas» se ven igual si no se dice
                   cuál es: acá es cero de verdad sólo si la caja acaba de
                   abrir, así que se nombra el caso en vez de mostrar nada. */
                <div className="space-y-1">
                    <TituloDeSeccion nivel="seccion">
                        Vendido hoy
                    </TituloDeSeccion>
                    <p className="text-body-sm text-content-3">
                        {sinLeer ? 'No se pudo leer lo vendido.' : 'Todavía no hay ninguna venta registrada en este día.'}
                    </p>
                </div>
            ) : (
                /* Dos cuentas lado a lado y no una encima de otra: lo VENDIDO
                   (todas las formas de pago) y lo que hay en el CAJÓN (sólo
                   efectivo). Son dos preguntas distintas, y apiladas en una sola
                   lista se leían como una cuenta larga donde el «Total vendido»
                   del medio parecía un subtotal del efectivo. */
                <div className="grid gap-5 md:grid-cols-2 md:gap-0">
                    <section className="space-y-3 md:pr-6">
                        <div className="flex items-end justify-between gap-3">
                            <div>
                                <TituloDeSeccion nivel="seccion">
                                    Vendido hoy
                                </TituloDeSeccion>
                                <p className="text-caption text-content-3 tabular-nums">
                                    {docs} venta{docs === 1 ? '' : 's'} · por forma de pago
                                </p>
                            </div>
                            {veLosMontos && (
                                <span className="text-title-lg font-black tabular-nums text-content">
                                    {formatMoney(total)}
                                </span>
                            )}
                        </div>

                        {/* Las formas de pago SIN monto cuando no se pueden ver.
                            Se quedan porque dicen algo que no es la respuesta:
                            cuántas ventas hubo de cada forma, que sirve para
                            saber si el día fue de tarjeta o de efectivo sin
                            decir cuánto. Por eso la barra, sin montos, mide
                            ventas y no dinero. */}
                        <ul className="space-y-2.5">
                            {filas.map((f) => {
                                const base = veLosMontos ? total : docs;
                                const parte = veLosMontos ? f.total : f.docs;
                                const pct = base > 0 ? Math.max(2, Math.round((parte / base) * 100)) : 0;
                                return (
                                    <li key={f.tipo} className="space-y-1">
                                        <div className="flex items-baseline justify-between gap-3">
                                            <span className="text-body-sm text-content min-w-0 truncate">
                                                {conMayuscula(f.tipo)}
                                                <span className="text-caption text-content-3 tabular-nums">
                                                    {` · ${f.docs} venta${f.docs === 1 ? '' : 's'}`}
                                                </span>
                                            </span>
                                            <span className="tabular-nums font-semibold text-content shrink-0">
                                                {veLosMontos ? formatMoney(f.total) : `${pct}%`}
                                            </span>
                                        </div>
                                        <div className="h-1.5 rounded-full bg-content-3/15 overflow-hidden" aria-hidden
                                            data-medida="dato">
                                            <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>

                    {/* La cuenta del CAJÓN, que es otra: lo vendido con tarjeta
                        no deja un billete, y lo que entra y sale del cajón sin
                        vender sí. */}
                    <section className="space-y-3 pt-5 border-t border-border-card
                                        md:pt-0 md:border-t-0 md:border-l md:pl-6">
                        {veLosMontos ? (
                            <>
                                <div className="flex items-end justify-between gap-3">
                                    <div>
                                        <TituloDeSeccion nivel="seccion">
                                            Efectivo en caja
                                        </TituloDeSeccion>
                                        <p className="text-caption text-content-3">
                                            {puedeSumar ? 'lo que debería haber en la caja' : 'sin la cuenta completa todavía'}
                                        </p>
                                    </div>
                                    {puedeSumar && (
                                        <span className="text-title-lg font-black tabular-nums text-brand-text">
                                            {formatMoney(enCaja)}
                                        </span>
                                    )}
                                </div>
                                <div className="rounded-xl bg-surface-input/40 px-3 py-2.5 space-y-1.5">
                                    <Renglon rotulo="Con lo que abrió la caja"
                                        monto={estado.apertura ?? 0} apagado />
                                    <Renglon rotulo="+ Vendido en efectivo" monto={efectivoVendido} />
                                    {puedeSumar && (
                                        <>
                                            <Renglon rotulo="+ Ingresos" monto={Number(pz.entradas || 0)} />
                                            <Renglon rotulo="− Vales" monto={Number(pz.vales || 0)} />
                                            {/* Sólo cuando hay: las bolsas
                                                nacen en un corte, así que casi
                                                todo el día este renglón sería
                                                un cero que no dice nada. */}
                                            {enBolsas > 0.005 && (
                                                <Renglon rotulo="− Guardado en bolsas" monto={enBolsas} />
                                            )}
                                            <div className="pt-1.5 mt-0.5 border-t border-border-card">
                                                <Renglon rotulo="Total en efectivo" monto={enCaja} fuerte />
                                            </div>
                                            {/* Debajo del total y apagado: se
                                                cobró, pero no está en el cajón.
                                                Mezclarlo arriba sería contar
                                                billetes que nadie va a encontrar. */}
                                            {Number(pz.entradas_no_efectivo || 0) > 0.005 && (
                                                <Renglon rotulo="Ingresos con tarjeta o transferencia (no están en la caja)"
                                                    monto={Number(pz.entradas_no_efectivo)} apagado />
                                            )}
                                        </>
                                    )}
                                </div>
                            </>
                        ) : (
                            /* Se DICE por qué no está, en vez de dejar el hueco.
                               Un total que desaparece sin explicación se lee como
                               que la pantalla falló, y el primero que lo vea va a
                               reportarlo como defecto. */
                            <div className="space-y-1">
                                <TituloDeSeccion nivel="seccion">
                                    Efectivo en caja
                                </TituloDeSeccion>
                                <p className="text-caption text-content-3">
                                    Los montos no se muestran antes del corte: el conteo se hace contando,
                                    y verlos de antemano sería copiarlos.
                                </p>
                            </div>
                        )}
                    </section>
                </div>
            ))}
        </div>
    );
}


/**
 * Todo lo que movió efectivo en este día de caja, en UNA lista.
 *
 * Son dos orígenes y hasta hoy se veía uno solo: lo que entra y sale del CAJÓN,
 * y lo que sale de una BOLSA. Una remesa de $500 pagada con la bolsa de
 * anteayer no aparecía en ninguna pantalla del turno, aunque el dinero salió de
 * la sala igual.
 *
 * Y la diferencia entre los dos no es decorativa, así que cada línea la dice:
 * una bolsa **del día que la caja tiene abierto** se convierte en vale al
 * cortar —ese dinero la caja todavía lo espera—; una de un **corte anterior**
 * no toca la caja, porque su propio cierre ya lo descontó. Es la regla que
 * decide si el corte de esta tarde cuadra o falta.
 */
/* Cómo se nombra en pantalla de dónde salió un monto.
 *
 * `FOTO_CONFIRMADA` no está y es a propósito: es el caso normal y rotularlo
 * sería ponerle una etiqueta a casi todas las líneas. Una marca que aparece
 * siempre deja de leerse, y entonces tampoco se lee la que importa. */
// `ROTULO_DE_ORIGEN` viene del núcleo (`cajaDelDia`).

/**
 * La corrección que se le pidió a un movimiento, contada entera.
 *
 * Reportado sobre la remesa de $240.50 de Salud 4: «aquí ya está corregido,
 * igual no dice que se corrigió, quién solicitó y quién aprobó, cuánto decía y
 * la razón». Aplicar una corrección de monto le escribe el número nuevo a la
 * fila y nada más, así que el movimiento quedaba idéntico a uno que siempre
 * valió eso — y el modo de falla es el silencio: no falta ninguna línea, no hay
 * error, y la cifra que se lee es la buena. Lo único que se pierde es que hubo
 * una decisión detrás.
 *
 * Los cinco datos salen de la solicitud —ella es la única que los tiene— y se
 * dicen los cinco: qué se hizo, cuánto decía antes, por qué, quién lo pidió y
 * quién lo firmó.
 *
 * PENDIENTE y RECHAZADA también se pintan, y no por completismo: una pendiente
 * explica por qué el número todavía no cambió —y evita que alguien vuelva a
 * pedir lo mismo, que el servidor rechaza con un 409 sin decir quién fue—; una
 * rechazada explica por qué NO cambió, que sin ella se lee como que nadie miró.
 */
function LaCorreccion({ dato }) {
    const pendiente = dato.estado === 'PENDING';
    const rechazada = dato.estado === 'REJECTED';
    const anula = dato.que === 'ANULAR';
    const Icono = pendiente ? Clock : rechazada ? Ban : anula ? Ban : PencilLine;

    /* «Anular» no es un cambio de valor: escrito como par —«$18.28 → —»— se lee
     * como que quedó en cero, y lo que queda es NADA. Es la misma regla que ya
     * sigue la ficha de la solicitud. */
    const titulo = tituloDeCorreccion(dato);

    return (
        <div className="rounded-lg bg-surface-input/40 px-3 py-2 space-y-1.5">
            <p className={`text-caption font-semibold flex items-start gap-1.5 ${
                pendiente ? 'text-warning-text' : 'text-content-2'}`}>
                <Icono size={13} strokeWidth={2.5} className="shrink-0 mt-0.5" />
                <span className="min-w-0">{titulo}</span>
            </p>

            {dato.motivo && (
                <p className="text-caption text-content-3 leading-snug">«{dato.motivo}»</p>
            )}

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Firmita persona={dato.pidio} rotulo="Lo pidió" cuando={dato.pedida_at} />
                {/* Quien decidió sólo aparece cuando YA decidió. Mientras está
                    pendiente, el nombre que la solicitud lleva encima es el del
                    primer avisado y no el de quien firma: ponerlo ahí atribuiría
                    una decisión que todavía no existe. */}
                {dato.decidio && (
                    <Firmita persona={dato.decidio} cuando={dato.decidida_at}
                        rotulo={rechazada ? 'Lo rechazó' : 'Lo aprobó'} />
                )}
            </div>

            {dato.nota_de_quien_decidio && (
                <p className="text-caption text-content-3 leading-snug">
                    «{dato.nota_de_quien_decidio}»
                </p>
            )}
        </div>
    );
}

/** Una cara, un rótulo y una hora. El nombre sale del canónico. */
function Firmita({ persona, rotulo, cuando }) {
    if (!persona?.id) return null;
    return (
        <span className="flex items-center gap-1.5 min-w-0">
            <AvatarConEstado emp={persona} px={20} marco="" />
            <span className="text-caption text-content-3 truncate">
                {rotulo} {shortEmployeeName(persona)}
                {cuando ? <span className="tabular-nums"> · {horaLegible(cuando)}</span> : null}
            </span>
        </span>
    );
}

/* El ícono y el tono de cada clase de movimiento. Uno por clase y no por tipo
 * del catálogo: lo que hay que leer de un vistazo es si el dinero ENTRÓ, SALIÓ
 * del cajón, salió de una BOLSA o vino de un COBRO — el tipo exacto ya lo dice
 * el título. */
const CLASE_DE_MOVIMIENTO = {
    entra: { Icono: ArrowDownLeft, tono: 'bg-success/10 text-success-text' },
    sale: { Icono: ArrowUpRight, tono: 'bg-warning/10 text-warning-text' },
    bolsa: { Icono: ShoppingBag, tono: 'bg-warning/10 text-warning-text' },
    cobro: { Icono: Wallet, tono: 'bg-brand/10 text-brand-text' },
};

/* Cómo se obtuvo el monto, dicho entero en el detalle. En la fila sólo se marca
 * cuando NO está comprobado (ver `ROTULO_DE_ORIGEN`); abierto, se dice siempre,
 * porque ahí alguien está preguntando justamente eso. */
// `ORIGEN_DEL_MONTO` viene del núcleo (`cajaDelDia`).

/**
 * Un movimiento del día: una fila que se lee de un vistazo y se ABRE para
 * mirarlo entero (pedido del usuario, 2026-10-03: «que se vean más modernos,
 * que me den más información al abrirlos»).
 *
 * Cerrada lleva lo que distingue a uno de otro en la lista —qué fue, a qué
 * hora, quién, cuánto— y las marcas que no pueden esconderse detrás de un clic:
 * anulado, corrección pendiente, monto sin comprobar, cobro que no entra al
 * cajón. Una marca que sólo se ve abriendo es una marca que nadie ve.
 *
 * Abierta dice todo lo que se guardó, en pares rótulo–valor, más la boleta, la
 * corrección y el reparto entre bolsas. «Corregir» vive adentro: es una acción
 * sobre UN movimiento que ya se está mirando, no un botón repetido en cada fila.
 */
function Movimiento({ l, corte, saly, abierto, onAlternar, quien, puedeOperar, onCorregir, onReenviar, onMandar, ocupado,
    foto, firmando, onVerComprobante, onAmpliar }) {
    const { hasPermission } = useAuth();
    const [corrigiendoCobro, setCorrigiendoCobro] = useState(false);
    const cobro = l.cobro;
    const puedePedirCobro = Boolean(cobro && !l.anulado && cobro.erp_abono_id
        && hasPermission('cuentas_por_cobrar', 'can_edit'));
    const { Icono, tono } = l.anulado
        ? { Icono: Ban, tono: 'bg-content-3/10 text-content-3' }
        : (CLASE_DE_MOVIMIENTO[l.clase] || CLASE_DE_MOVIMIENTO.entra);

    /* El título viene armado como «Qué · dato · dato» —así lo escribe el
     * diálogo de anotar y así lo guarda la caja—. La primera parte es el QUÉ y
     * va en grande; el resto es el dato que lo distingue y va debajo. */
    const partes = String(l.titulo || '').split(' · ').map((t) => t.trim()).filter(Boolean);
    const principal = partes[0] || '—';
    const resto = partes.slice(1).join(' · ');

    const pendiente = (l.correcciones || []).some((c) => c.estado === 'PENDING');
    const corregido = (l.correcciones || []).some((c) => c.estado !== 'PENDING' && c.estado !== 'REJECTED');
    const idDetalle = `mov-${l.clave}`;

    const datos = [
        ['Hora', horaLegible(l.cuando)],
        ['Tipo', l.tipoTexto || l.origen],
        ...(l.datos || []),
        ['Monto', l.montoOrigen ? ORIGEN_DEL_MONTO[l.montoOrigen] || null : null,
            l.montoOrigen && !['FOTO_CONFIRMADA', 'FOTO_COTEJADA'].includes(l.montoOrigen)],
        ['Corte', !corte ? 'sin cortar todavía'
            : corte.tipo === 'Z' ? `después del cierre · ${hora12(corte.hora)}`
                : `contado en el de las ${hora12(corte.hora)}`],
        ['Estado', l.anulado ? 'anulado' : null, true],
    ].filter(([, v]) => v != null && v !== '');

    return (
        <div data-surface="card" data-saly-ancla={`mov-${l.clave}`}
            className={`rounded-xl overflow-hidden transition-shadow ${abierto ? 'ring-1 ring-brand/30' : ''}`}>
            <button type="button" onClick={onAlternar} aria-expanded={abierto} aria-controls={idDetalle}
                className="w-full flex items-center gap-3 px-3 sm:px-4 py-2.5 text-left
                           min-h-[var(--tap-min)] active:scale-[0.995] transition-transform">
                <span className={`shrink-0 grid place-items-center w-9 h-9 rounded-full ${tono}`}>
                    <Icono size={16} strokeWidth={2.5} />
                </span>

                <span className="min-w-0 flex-1">
                    <span className={`block text-body-sm font-semibold truncate ${
                        l.anulado ? 'text-content-3 line-through' : 'text-content'}`}>
                        {principal}
                    </span>
                    <span className="flex items-center gap-1.5 text-caption text-content-3 min-w-0">
                        <span className="tabular-nums shrink-0">{horaLegible(l.cuando)}</span>
                        {resto && <span className="truncate">· {resto}</span>}
                        {quien && (
                            <span className="hidden sm:flex items-center gap-1 shrink-0">
                                <span aria-hidden>·</span>
                                <AvatarConEstado emp={quien} px={20} marco="" />
                                {shortEmployeeName(quien)}
                            </span>
                        )}
                    </span>
                    {(l.anulado || pendiente || corregido || l.sinEfectivo || l.sinCaja || l.autorizacion || ROTULO_DE_ORIGEN[l.montoOrigen]
                        || saly?.some((m) => m.enFila)) && (
                        <span className="flex flex-wrap gap-1 mt-1">
                            {/* Lo que vio la revisión de Saly y la fila no
                                dice sola. Con su color, para que se sepa de
                                dónde sale la marca. */}
                            {(saly || []).filter((m) => m.enFila).map((m) => (
                                <Marca key={m.corto} tono="saly">{m.corto}</Marca>
                            ))}
                            {l.anulado && <Marca tono="apagada">Anulado</Marca>}
                            {/* A la vista y no sólo en el detalle: entre dos
                                anotados iguales, es lo que dice cuál es el que
                                está en la caja (Salud 3, 23-oct). */}
                            {l.sinCaja && <Marca tono="aviso">{l.confirmando ? 'Confirmando con la caja…' : 'No llegó a la caja'}</Marca>}
                            {pendiente && <Marca tono="aviso">Corrección pendiente</Marca>}
                            {!pendiente && corregido && <Marca tono="apagada">Corregido</Marca>}
                            {l.sinEfectivo && <Marca tono="apagada">No entra a la caja</Marca>}
                            {l.autorizacion === 'PENDIENTE' && <Marca tono="aviso">Falta autorizarlo</Marca>}
                            {l.autorizacion === 'RECHAZADA' && <Marca tono="aviso">No se autorizó</Marca>}
                            {ROTULO_DE_ORIGEN[l.montoOrigen] && (
                                <Marca tono="aviso">{ROTULO_DE_ORIGEN[l.montoOrigen]}</Marca>
                            )}
                        </span>
                    )}
                </span>

                {/* Apagado cuando no toca el cajón: en verde y con el resto de
                    las entradas, un cobro con tarjeta se lee como billetes que
                    hay que tener. */}
                <span className={`shrink-0 tabular-nums font-bold text-body ${
                    l.anulado || l.sinEfectivo ? 'text-content-3'
                        : l.entra ? 'text-success-text' : 'text-warning-text'} ${l.anulado ? 'line-through' : ''}`}>
                    {l.entra ? '+' : '−'}{formatMoney(l.monto)}
                </span>
                <ChevronDown size={16} aria-hidden
                    className={`shrink-0 text-content-3 transition-transform ${abierto ? 'rotate-180' : ''}`} />
            </button>

            {abierto && (
                <div id={idDetalle} className="px-3 sm:px-4 pb-3 pt-1 space-y-3 border-t border-border-card">
                    {/* El concepto ENTERO: en la fila se recorta para que la
                        lista se pueda recorrer, y acá es donde se lee. */}
                    {partes.length > 1 && (
                        <p className="text-body-sm text-content pt-2 break-words">{l.titulo}</p>
                    )}

                    {/* Y la corrección va ARRIBA de los datos: lo primero que hay
                        que saber de un movimiento corregido es que el número que
                        se está leyendo no es el que se anotó. */}
                    {(l.correcciones || []).map((c) => (
                        <LaCorreccion key={c.solicitud} dato={c} />
                    ))}

                    <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2 pt-1">
                        {datos.map(([rotulo, valor, resalta]) => (
                            <div key={rotulo} className="min-w-0">
                                <dt className="text-micro font-black uppercase tracking-widest text-content-3">{rotulo}</dt>
                                <dd className={`text-body-sm break-words ${resalta ? 'text-warning-text font-semibold' : 'text-content'}`}>
                                    {valor}
                                </dd>
                            </div>
                        ))}
                        {/* Un movimiento de dinero sin autor no se puede
                            reclamar. Con su cara, como en cortes y bolsas. */}
                        {quien && (
                            <div className="min-w-0">
                                <dt className="text-micro font-black uppercase tracking-widest text-content-3">Lo anotó</dt>
                                <dd className="flex items-center gap-1.5 text-body-sm text-content">
                                    <AvatarConEstado emp={quien} px={20} marco="" />
                                    <span className="truncate">{shortEmployeeName(quien)}</span>
                                </dd>
                            </div>
                        )}
                    </dl>

                    {/* De qué bolsa salió cada parte. Una fila por bolsa, con lo
                        que aporta y si toca el corte. Es lo que una frase no
                        podía decir sin elegir una de las dos verdades. */}
                    {(l.reparto || []).length > 0 && (
                        <div className="rounded-lg bg-surface-input/40 px-3 py-2 space-y-1">
                            {l.reparto.map((b) => (
                                <div key={b.folio} className="flex items-baseline justify-between gap-3 text-caption">
                                    <span className="text-content-2 min-w-0 truncate">
                                        {b.folio}
                                        <span className="text-content-3"> · {fechaLegible(b.fecha)}</span>
                                    </span>
                                    <span className="flex items-baseline gap-2 shrink-0">
                                        <span className="tabular-nums text-content-2">{formatMoney(b.monto)}</span>
                                        <span className={b.deHoy ? 'text-warning-text font-semibold' : 'text-content-3'}>
                                            {b.deHoy ? 'entra al corte' : 'ya cerrada'}
                                        </span>
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* La foto, adentro de la lista y no en otra pestaña: quien
                        la mira está comparándola contra el monto de al lado.
                        Ampliarla es un clic más, con el canónico de siempre. */}
                    {foto && (
                        foto.error ? (
                            <p className="text-caption text-danger-text">
                                No se pudo abrir la boleta. Vuelve a intentarlo.
                            </p>
                        ) : (
                            <button type="button" onClick={() => onAmpliar(foto.url)}
                                aria-label={`Ampliar la boleta de ${principal}`}
                                className="block w-full rounded-lg overflow-hidden
                                           min-h-[var(--tap-min)] active:scale-[0.99]">
                                <img src={foto.url} alt={`Boleta de ${principal}`}
                                    className="w-full max-h-72 object-contain bg-surface-input/40" />
                            </button>
                        )
                    )}

                    {(l.foto || puedePedirCobro || (puedeOperar && l.movimiento && !l.anulado)) && (
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            {l.foto && (
                                <Button variant="secondary" size="sm" icon={Paperclip}
                                    loading={firmando} onClick={onVerComprobante}>
                                    {foto ? 'Ocultar boleta' : 'Ver boleta'}
                                </Button>
                            )}
                            {/* Rechazado no es anulado: queda esperando más pruebas
                                y quien lo anotó lo puede volver a mandar. */}
                            {puedeOperar && l.movimiento && !l.anulado && l.autorizacion === 'RECHAZADA' && onReenviar && (
                                <Button variant="secondary" size="sm" icon={RefreshCw}
                                    onClick={() => onReenviar(l.movimiento)}>
                                    Reenviar con más pruebas
                                </Button>
                            )}
                            {/* Mira la caja antes de mandarlo: si ya lo tiene,
                                sólo lo liga. Vale también para una salida sin
                                número (2026-12-21): el servidor la busca primero
                                y la manda sólo si no está; un vale del retiro
                                sólo se mira. Sin esto, la salida frena el corte
                                y no hay cómo destrabarlo. */}
                            {puedeOperar && l.sinCaja && ['ENTRADA', 'SALIDA'].includes(l.movimiento?.tipo) && onMandar && (
                                <Button variant="secondary" size="sm" icon={RefreshCw}
                                    disabled={ocupado} onClick={() => onMandar(l.movimiento)}>
                                    {l.movimiento.tipo === 'SALIDA' ? 'Mandarla a la caja' : 'Mandarlo a la caja'}
                                </Button>
                            )}
                            {puedeOperar && l.movimiento && !l.anulado && (
                                <Button variant="ghost" size="sm" icon={PencilLine}
                                    onClick={() => onCorregir(l.movimiento)}>
                                    Corregir
                                </Button>
                            )}
                            {puedePedirCobro && (
                                <Button variant="ghost" size="sm" icon={PencilLine}
                                    onClick={() => setCorrigiendoCobro(true)}>
                                    Pedir corrección
                                </Button>
                            )}
                            {corrigiendoCobro && (
                                <Suspense fallback={null}>
                                    <PedirCorreccionDeAbono
                                        credito={{ branch_id: cobro.branch_id, credito: cobro.credito_erp, cliente: cobro.cliente }}
                                        abono={{ monto: cobro.monto, forma: cobro.forma, documento: cobro.documento,
                                            fecha: diaSV(Date.parse(cobro.created_at)), erp_id_borrable: cobro.erp_abono_id }}
                                        onClose={() => setCorrigiendoCobro(false)}
                                        onListo={() => setCorrigiendoCobro(false)} />
                                </Suspense>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

/** Una marca chica en la fila de un movimiento. */
function Marca({ tono, children }) {
    return (
        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-micro font-semibold ${
            tono === 'aviso' ? 'bg-warning/10 text-warning-text'
                : tono === 'saly' ? 'saly-marca' : 'bg-content-3/10 text-content-2'}`}>
            {children}
        </span>
    );
}

function MovimientosDelDia({ sinLeer = false, movimientos, deBolsas, revisionSaly, cobros, dia, tipos, puedeOperar, puedeVerBolsas,
    onCorregir, onReenviar, onMandar, ocupado, anotaron, cortes, correcciones }) {
    const etiquetaDe = useCallback((codigo) =>
        tipos?.find((t) => t.codigo === codigo)?.etiqueta || conMayuscula(codigo), [tipos]);

    /* ── El comprobante se ve ACÁ, y se firma al apretar ────────────────────
     *
     * La URL guardada es un identificador, no algo que se pueda pintar:
     * `payment-proofs` es un bucket privado. Se firma al apretar y no al cargar
     * la lista — un día puede tener veinte movimientos, y pedir veinte enlaces
     * firmados por si acaso es pedir veinte que nadie va a mirar. Es el mismo
     * camino que `DetalleDeBolsa`. */
    const [foto, setFoto] = useState(null);      // { clave, url } | { clave, error }
    const [firmando, setFirmando] = useState(null);
    const [ampliada, setAmpliada] = useState(null);
    const [busqueda, setBusqueda] = useState('');
    // Una sola abierta a la vez: la lista es para recorrer, el detalle para mirar UNO.
    const [abierto, setAbierto] = useState(null);
    const verComprobante = useCallback(async (clave, url) => {
        if (foto?.clave === clave) { setFoto(null); return; }
        setFirmando(clave);
        try {
            const firmada = await getSignedFileUrl(url);
            setFoto(firmada ? { clave, url: firmada } : { clave, error: true });
        } catch {
            setFoto({ clave, error: true });
        }
        setFirmando(null);
    }, [foto]);

    // La lista sale del núcleo (`lineasDelDia`): la app nativa arma la MISMA.
    const lineas = useMemo(() => lineasDelDia({
        movimientos, deBolsas, cobros, etiquetaDe, correcciones,
    }), [movimientos, deBolsas, cobros, etiquetaDe, correcciones]);

    /* ── El buscador ───────────────────────────────────────────────────────
     *
     * Pedido del usuario (2026-09-02), junto con el de que la boleta llene el
     * concepto: «así cualquier cosa podemos buscar».
     *
     * Busca en TODO lo que identifica un movimiento —el concepto, la boleta, el
     * folio de la operación, quién lo anotó y el monto— y no sólo en el título:
     * el dato con el que alguien vuelve a encontrar un pago suele ser el número
     * de teléfono o la boleta, que viven en el concepto y en el detalle, no en
     * un campo aparte.
     *
     * Sin tildes y sin mayúsculas de los dos lados: quien escribe «aplicacion»
     * tiene que encontrar «Aplicación», y en el papel todo viene en mayúsculas.
     *
     * Filtra ANTES de repartir por corte, no después: si un grupo se queda sin
     * resultados no tiene que aparecer vacío — `repartirPorCorte` ya saca los
     * grupos sin líneas. */
    const filtradas = useMemo(() => {
        if (!busqueda.trim()) return lineas;
        return lineas.filter((l) => tokenMatch(busqueda,
            l.titulo,
            l.origen,
            ...(l.detalle || []),
            anotaron?.get(l.quien)?.name,
            // El monto se busca como se lee: «300» encuentra −$300.00.
            l.monto?.toFixed?.(2),
        ));
    }, [lineas, busqueda, anotaron]);

    /* Repartidos por corte: qué ya contó un corte firmado y qué sigue
     * pendiente. La regla vive en `repartirPorCorte` y no acá — usa el mismo
     * criterio que `conTramo` para decidir qué corte corre la línea, y escrita
     * dos veces el día que cambie una, la pantalla diría «ya registrado» sobre
     * algo que la diferencia todavía va a medir. */
    const grupos = useMemo(() => repartirPorCorte(filtradas, cortes), [filtradas, cortes]);

    if (!lineas.length && puedeVerBolsas) return null;

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <TituloDeSeccion nivel="seccion">
                    Movimientos de este día{dia ? ` · ${fechaLegible(dia)}` : ''}
                </TituloDeSeccion>
                {/* Sale sólo cuando hay algo que filtrar: un buscador sobre dos
                    movimientos es un control que estorba. */}
                {lineas.length > 2 && (
                    <SearchInput value={busqueda} onChange={setBusqueda} size="sm"
                        className="w-full sm:w-64"
                        placeholder="Buscar por concepto, boleta, quién o monto"
                        ariaLabel="Buscar en los movimientos de este día" />
                )}
            </div>

            {/* Sin el permiso del otro módulo la lista sale incompleta y sin
                error: la policy devuelve cero filas. Decirlo es la diferencia
                entre «no hubo ninguna» y «no las puedo ver». */}
            {!puedeVerBolsas && (
                <Notice variant="info" icon={ShoppingBag}>
                    Aquí sólo ves lo que entró y salió de la caja. Las salidas pagadas con una bolsa
                    de efectivo necesitan el permiso de Bolsas.
                </Notice>
            )}

            {lineas.length === 0 && !sinLeer && (
                <p className="text-body-sm text-content-3">Todavía no se ha movido efectivo en este día.</p>
            )}

            {/* Una lista vacía por el filtro se lee igual que un día sin
                movimientos, y no es lo mismo: acá sí hubo, sólo que ninguno
                coincide. */}
            {lineas.length > 0 && filtradas.length === 0 && (
                <p className="text-body-sm text-content-3">
                    Ningún movimiento de este día coincide con «{busqueda.trim()}».
                </p>
            )}

            {grupos.map((g) => (
                <div key={g.corte?.id ?? 'sin-cortar'} className="space-y-2">
                    {/* ── El encabezado del tramo ────────────────────────────
                        El de arriba es el que importa: es lo que el próximo
                        corte va a medir, y por eso lleva su suma. Los de abajo
                        ya los contó un corte firmado, y ahí lo que hace falta
                        es sólo saber cuál. */}
                    <div className={`flex items-baseline justify-between gap-3 flex-wrap
                                     pt-1 ${g.corte ? '' : 'border-b border-divider pb-1.5'}`}>
                        <span className="text-caption font-bold text-content-2">
                            {!g.corte
                                ? 'Sin cortar todavía'
                                : g.corte.tipo === 'Z'
                                    ? `Después del cierre del día · ${hora12(g.corte.hora)}`
                                    : `Ya contados en el corte de las ${hora12(g.corte.hora)}`}
                            {/* Y a quién se le entregó la caja al confirmarlo,
                                que es el otro nombre del mismo acto: un corte
                                confirmado es una bolsa. Acá cabe el nombre COMPLETO —la
                                tarjeta del carril lo tiene que acortar— y es
                                donde queda pegado a lo que ese corte contó. */}
                            {g.corte?.recibe && (
                                <span className="font-normal text-content-3">
                                    {` · la recibió ${g.corte.recibe}`}
                                </span>
                            )}
                            {g.corte?.entrega === 'SIN_ENTREGA' && (
                                <span className="font-normal text-warning-text">
                                    {' · se confirmó sin entregar la caja'}
                                </span>
                            )}
                        </span>
                        <span className="text-caption text-content-3 tabular-nums">
                            {g.lineas.length}{g.lineas.length === 1 ? ' movimiento' : ' movimientos'}
                            {/* `sinEfectivo` fuera de la suma: es lo que se cobró
                                con tarjeta o transferencia, y ese dinero no está
                                en el cajón que el corte va a contar. */}
                            {!g.corte && ` · ${conSigno(netoDelTramo(g.lineas))}`}
                        </span>
                    </div>

                    <div className="space-y-1.5">
                        {g.lineas.map((l) => (
                            <Movimiento key={l.clave} l={l} corte={g.corte} saly={revisionSaly?.get(l.clave)}
                                abierto={abierto === l.clave}
                                onAlternar={() => setAbierto((c) => (c === l.clave ? null : l.clave))}
                                quien={anotaron?.get(l.quien)}
                                puedeOperar={puedeOperar} onCorregir={onCorregir} onReenviar={onReenviar}
                                onMandar={onMandar} ocupado={ocupado}
                                foto={foto?.clave === l.clave ? foto : null}
                                firmando={firmando === l.clave}
                                onVerComprobante={() => verComprobante(l.clave, l.foto)}
                                onAmpliar={setAmpliada} />
                        ))}
                    </div>
                </div>
            ))}

            {/* A pantalla completa. `PhotoLightbox` es el canónico — el mismo
                que usa el detalle de una bolsa para la misma foto. */}
            <PhotoLightbox src={ampliada} alt="Boleta del movimiento"
                onClose={() => setAmpliada(null)} />
        </div>
    );
}

/**
 * El marco de los diálogos de esta vista.
 *
 * ── EL PIE VA EN `pie`, NO ENTRE LOS HIJOS (2026-09-02) ────────────────────
 *
 * Reportado por el usuario sobre «Anotar un ingreso»: *«no me sale guardar ni
 * nada»*. La tarjeta llegaba hasta «La foto leyó mal: corregir a mano» y ahí se
 * terminaba — sin Cancelar y sin Anotar, o sea un formulario lleno que no se
 * puede enviar.
 *
 * `Marco` metía TODO —cabecera, campos y botones— en un solo `div`, saltándose
 * la anatomía de `LiquidModal`. La tarjeta tiene tope de alto (`max-h-[88dvh]`),
 * así que sin un cuerpo que scrollee lo que sobra se corta, y **lo primero que
 * se corta es lo último: el pie**. En un monitor alto no se nota; en el de la
 * sala, sí — y el tipo con foto obligatoria es justo el diálogo más largo.
 *
 * Es el MISMO defecto que `LiquidModal` documenta haber cerrado el 2026-08-15
 * («el pie —donde vive Confirmar— era lo primero en irse»), reaparecido porque
 * esta vista no usa `Header`/`Body`/`Footer`. Un canónico que se puede saltear
 * se saltea: la corrección es usarlo.
 */
function Marco({ abierto, onClose, titulo, bajada, pie, children }) {
    if (!abierto) return null;
    return (
        <LiquidModal open onClose={onClose} maxWidth="max-w-sm" ariaLabel={titulo}>
            <LiquidModal.Header titulo={titulo} subtitulo={bajada} onClose={onClose} />
            <LiquidModal.Body className="space-y-4">{children}</LiquidModal.Body>
            {/* `justify-end` en escritorio: el pie canónico reparte con
                `justify-between`, y con dos botones eso los manda a las
                esquinas opuestas. Acá son «Cancelar» y la acción, que van
                juntos a la derecha. En táctil el canónico los apila y esta
                clase no interviene. */}
            {pie && <LiquidModal.Footer className="gap-2 md:justify-end">{pie}</LiquidModal.Footer>}
        </LiquidModal>
    );
}

function DialogoAbrir({ abierto, ocupado, onClose, onAbrir }) {
    const [monto, setMonto] = useState('');
    return (
        <Marco abierto={abierto} onClose={onClose} titulo="Abrir la caja"
            bajada="Con cuánto efectivo arranca la caja. Si arranca en cero, déjalo vacío."
            pie={<>
                <Button variant="ghost" onClick={onClose}>Cancelar</Button>
                <Button variant="primary" disabled={ocupado}
                    onClick={() => onAbrir(Number(monto || 0))}>Abrir</Button>
            </>}
        >
            {/* Texto y no `type="number"`: el campo numérico nativo no tiene
                separador decimal en el teléfono, y esto es dinero. */}
            <PortalInput label="Monto de apertura" inputMode="decimal" value={monto}
                onChange={(e) => setMonto(e.target.value)} placeholder="0.00" />
        </Marco>
    );
}

/**
 * Un movimiento del cajón: entra o sale. Un solo diálogo para los dos porque es
 * el mismo acto con el signo dado vuelta — y dos diálogos gemelos se separan el
 * día que alguien mejora uno.
 *
 * ── La foto manda sobre lo tecleado ────────────────────────────────────────
 * Si el papel es una boleta —el pago de un recibo, una remesa del POS—, la foto
 * llena el monto y el número. Es la misma lectura que usa la salida de bolsa, y
 * el criterio es el de allá: lo que dice el papel gana, porque el papel es la
 * verdad de la operación y un número tecleado encima sólo puede alejarse de él.
 */
/**
 * Anotar lo que entra o sale del cajón.
 *
 * ── La foto va PRIMERO, y lo que ella lea no se teclea ────────────────────
 * Hasta el 31-ago el cuadro pedía los tres datos y la foto era un adjunto más;
 * hoy es al revés, y lo pidió el usuario: **primero la foto**, y monto, número
 * y concepto se llenan solos con lo que diga el papel. Sólo queda abierto lo
 * que el lector NO pudo identificar.
 *
 * El motivo es el mismo que en la salida de una bolsa: cuando el dato existe
 * impreso, teclearlo sólo agrega una forma de equivocarse, y un monto tecleado
 * distinto del de la boleta no se descubre nunca — las dos cifras viven en
 * sitios distintos y nadie las enfrenta.
 *
 * ── Y hay una salida cuando el papel no se deja leer ──────────────────────
 * «Escribirlo a mano» tiene que seguir existiendo: una boleta arrugada, una
 * térmica borrada o una foto movida no pueden dejar a la sala sin poder anotar
 * lo que ya pasó. Por eso el candado es POR CAMPO —se cierra el que la foto
 * llenó, no el cuadro entero— y hay un botón para abrirlos todos.
 *
 * ── El código de vendedor ya no se pregunta ───────────────────────────────
 * Sale de quien está adentro, y lo resuelve el servidor con la sesión. Era el
 * único campo que pedía teclear algo que el portal ya sabe.
 */
function DialogoMovimiento({ abierto, entra, ocupado, sala, userId, tipos = [], onClose, onAnotar, onComprobante }) {
    /* QUÉ es, antes que cuánto.
     *
     * El diálogo empezaba pidiendo la foto de una boleta, y eso está bien para
     * el pago de un recibo — pero el ingreso más frecuente de todos es la
     * aplicación de una inyección, que no tiene boleta ninguna. Medido: ~600 en
     * 60 días, escritas de quince maneras distintas porque el concepto era un
     * campo de texto. Ahora el tipo se elige primero y **él decide qué se
     * pregunta**: si pide foto, si pide el número de la boleta, si pide a quién.
     *
     * El concepto no desaparece: pasa a ser el DETALLE del tipo. «Aplicación de
     * inyección» es lo que se suma; «Neurobion 25000» es lo que la sala quería
     * anotar. */
    const [codigo, setCodigo] = useState('');
    const avisar = useToastStore((s) => s.showToast);
    /* Quién se lleva el efectivo, COMPROBADO. `persona` y `vale` salen juntos
     * del servidor: el navegador no elige a quién se le atribuye el dinero, y
     * el secreto del carné nunca pasa por acá. */
    const [persona, setPersona] = useState(null);
    const [vale, setVale] = useState(null);
    // 'DATOS' → 'IDENTIDAD'. Son dos pantallas y no una porque el lector de
    // carné es un `keydown` global que NO cancela la tecla: con el formulario
    // dibujado, la ráfaga del carné se escribiría dentro del campo que tenga el
    // foco, a la vista. Mismo motivo que en la salida de una bolsa.
    const [paso, setPaso] = useState('DATOS');
    const [monto, setMonto] = useState('');
    const [concepto, setConcepto] = useState('');
    const [boleta, setBoleta] = useState('');
    // Sólo la salida sigue preguntándolo: «recibe» es quien se lleva el efectivo
    // y eso no está en ningún papel ni en la sesión — lo sabe quien lo entrega.
    const [recibe, setRecibe] = useState('');
    const [foto, setFoto] = useState(null);
    const [leyendo, setLeyendo] = useState(false);
    /* ── Que un toque de más no anote un movimiento de más ───────────────────
     *
     * `enviando` apaga el botón a la vista; `enviandoRef` es el cerrojo de
     * verdad. Son dos porque un `useState` no cambia nada hasta el próximo
     * render: dos toques dentro del mismo tick pasarían los dos por el `if`.
     *
     * Y hacía falta porque el botón ya tenía `disabled={ocupado}` y aun así se
     * duplicó: `ocupado` lo enciende el padre DESPUÉS de que esta función suba
     * la foto, que tarda cientos de ms. Ésa era la ventana — medida en 13
     * movimientos de más y $377.61 entre el 4 y el 16 de septiembre. */
    const [enviando, setEnviando] = useState(false);
    const enviandoRef = useRef(false);
    /* La clave de ESTE formulario, una sola para todos sus reintentos.
     *
     * El cerrojo de arriba cubre el doble toque; esto cubre lo que el navegador
     * no puede ver — dos pestañas, un reintento de red, la respuesta que se
     * perdió a la vuelta. El servidor contesta con el movimiento que ya escribió
     * en vez de escribir otro (`clave_envio` en `operar-caja`).
     *
     * Vive en un ref y NO se regenera por render: el diálogo se monta con
     * `key={dialogo}`, así que cada apertura ya trae la suya. */
    // Inicializador perezoso de `useState`: corre una sola vez por montaje, que
    // es lo que hacía el `if (ref === null)` sin leer el reloj en cada render.
    const [claveInicial] = useState(() => globalThis.crypto?.randomUUID?.()
        ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const claveDeEnvio = useRef(claveInicial);
    const [aviso, setAviso] = useState(null);
    /* Cuando el papel dice que el dinero va para el OTRO lado.
     *
     * Aparte de `aviso` porque son dos hechos distintos: aquél cuenta qué se
     * leyó, éste dice que puede haber una equivocación. El segundo tiene que
     * verse — va como `Notice` y no como una línea de texto chica. */
    const [choqueDeSentido, setChoqueDeSentido] = useState(null);
    /* Los movimientos de esta sala que YA llevan ese número de boleta.
     *
     * El número de una boleta de POS es el ID de la transacción: el aparato no
     * lo repite nunca. Así que si aparece, es la misma operación — un duplicado
     * o la corrección de uno anotado al revés. Ver `utils/boletaRepetida`. */
    // La respuesta se guarda con la boleta y la sala a las que pertenece: así la
    // advertencia de un número viejo no queda en pantalla mientras se escribe
    // otro, y el efecto no tiene que vaciar estado a mano.
    const [repetidaPara, setRepetidaPara] = useState({ clave: null, filas: [] });
    // Qué llenó la foto. Esos campos quedan cerrados: el papel manda.
    const [deLaFoto, setDeLaFoto] = useState({});
    /* Lo que el lector contestó, entero, para guardarlo con el movimiento.
     *
     * `bolsas_operaciones` ya lo hacía y el cajón no, así que de este lado no
     * quedaba ni un rastro de qué había leído la máquina: la única evidencia de
     * que la boleta 018540 se leyó 248.50 sobre un papel que dice 240.50 es la
     * frase que una persona escribió a mano al pedir la corrección. Sin el
     * rastro no se puede medir cuántas veces falla, o sea que tampoco se puede
     * saber si algo lo mejoró. */
    const [lectura, setLectura] = useState(null);
    /* De qué sala es la terminal POS del papel, cuando NO es la de esta sala
     * (2026-11-03). Cuando la terminal propia falla se usa la de otra: es
     * legítimo, y se dice para que quien anota y quien revisa sepan por qué el
     * papel trae el nombre de otra sala. Avisa, no frena. */
    const [posDeOtra, setPosDeOtra] = useState(null);
    // La escotilla, cuando el papel no se deja leer o leyó mal.
    const [aMano, setAMano] = useState(false);
    /* Cómo pagó, si es un ingreso (2026-10-17). Sólo el efectivo va a la caja;
     * tarjeta y transferencia se quedan en el portal con su comprobante. Ver
     * `utils/formaDePago`. */
    const [pago, setPago] = useState(FORMA_DE_PAGO_INICIAL);
    /* El freno del monto sin comprobar (`frenoDelMonto`, núcleo): primero otra
     * foto, y sólo después la casilla de «lo comparé con el papel». */
    const [intentosSinComprobar, setIntentosSinComprobar] = useState(0);
    const [unaSolaVez, setUnaSolaVez] = useState(false);
    const [cotejado, setCotejado] = useState(false);
    /* Lo que no va en «Otro» y por qué no hay comprobante (2026-10-21). La
     * lista es la MISMA con la que frena el servidor; acá sólo avisa antes. */
    const [conceptos, setConceptos] = useState([]);
    const [motivoSinFoto, setMotivoSinFoto] = useState('');
    /* El porqué se ELIGE (2026-12-05): escrito a mano salía «NO HAY». El
     * texto de arriba queda como detalle, obligatorio sólo con «Otro motivo». */
    const [motivoCodigo, setMotivoCodigo] = useState('');
    /* Lo escrito suena al otro sentido («pago de gasolina» como ingreso): se
     * pregunta una vez y quien anota confirma. La clave es lo que se confirmó,
     * así que cambiar el texto vuelve a preguntar. */
    const [sentidoConfirmado, setSentidoConfirmado] = useState(null);
    useEffect(() => {
        let vivo = true;
        fetchConceptosDeOtroLado().then((l) => { if (vivo) setConceptos(l); });
        return () => { vivo = false; };
    }, []);
    // Lo que más anota esta sala va primero en la lista (`ordenarTiposPorUso`).
    const [uso, setUso] = useState(null);
    useEffect(() => {
        let vivo = true;
        fetchUsoDeTipos(sala).then((u) => { if (vivo) setUso(u); });
        return () => { vivo = false; };
    }, [sala]);

    const delSentido = useMemo(
        () => ordenarTiposPorUso(tipos.filter((t) => t.sentido === (entra ? 'ENTRADA' : 'SALIDA')), uso),
        [tipos, entra, uso],
    );
    const tipo = useMemo(() => delSentido.find((t) => t.codigo === codigo) || null,
        [delSentido, codigo]);

    // El detalle deja de ser obligatorio cuando el TIPO ya dice qué fue: exigir
    // que alguien escriba «aplicación» debajo de un desplegable que dice
    // «Aplicacion de inyeccion» es pedir el mismo dato dos veces.
    const exigeDetalle = !tipo || tipo.codigo.startsWith('OTRO');
    /* Las operaciones del POS Promerica son del agente bancario: el cliente
     * paga un recibo o retira una remesa EN EFECTIVO por la ventanilla. Su
     * boleta ya es el respaldo y no tiene «forma de pago» que elegir. */
    const conFormaDePago = entra && !!tipo && !tipo.codigo.startsWith('POS_');
    const estadoPago = estadoDeFormaDePago(conFormaDePago ? pago : null, monto);
    const noEfectivo = conFormaDePago && estadoPago.noEfectivo;
    // Con identidad, el nombre NO se teclea: sale de quien quedó reconocido.
    const identifica = !!tipo?.identifica_receptor;
    const esOtro = !!tipo && TIPOS_OTRO.includes(tipo.codigo);
    const avisoOtro = esOtro ? vaEnOtroLado(conceptos, entra ? 'ENTRADA' : 'SALIDA', concepto) : null;
    // En efectivo y sin foto, un tipo que la pide como prueba se anota igual y
    // queda pendiente de autorización. Lo que no es efectivo ya tiene lo suyo.
    const efectivoSinComprobante = !!tipo?.sin_comprobante_autoriza && !noEfectivo && !foto;
    // ¿Suena al otro sentido? Sólo lo escrito a mano —el rótulo del tipo ya es
    // del sentido correcto («Pago de recibo» es un ingreso del POS)— y sólo
    // donde se puede equivocar: en «Otro» y en lo que va sin comprobante.
    const textoDelSentido = [concepto, recibe, motivoSinFoto].filter(Boolean).join(' ');
    const avisoSentido = tipo && (TIPOS_OTRO.includes(tipo.codigo) || efectivoSinComprobante)
        ? avisoDeSentido(entra ? 'ENTRADA' : 'SALIDA', textoDelSentido) : null;
    const claveSentido = `${tipo?.codigo}|${concepto.trim()}|${recibe.trim()}`;
    // La foto sólo manda la vuelta del cuadro cuando el tipo la pide. Con
    // `foto: 'NO'` —la aplicación, la glucosa— los campos salen directo: pedir
    // una boleta que no existe es lo que hacía que se escribiera a mano.
    const pedirDatos = tipo && (noEfectivo || tipo.foto === 'NO' || !!foto || aMano);

    /* Qué falta para anotar, en el orden del formulario, y a qué campo lleva el
     * aviso del pie (2026-11-14). Son las MISMAS diez condiciones que antes
     * formaban `valido` —un AND, así que el orden sólo elige el texto— y
     * `valido` sale de acá. Mientras los campos de datos no están a la vista
     * (falta la foto y no se eligió escribirlo a mano) el aviso lleva a la foto,
     * que es lo que los hace aparecer. */
    const faltaDato = (texto, campo) => (pedirDatos ? { texto, campo }
        : { texto: `Sube la ${tipo?.codigo === 'PAGO_PROVEEDOR' ? 'foto o el PDF de la factura' : 'foto de la boleta'} o escríbelo a mano.`, campo: 'movFoto' });
    const faltaEnDatos = !tipo ? { texto: entra ? 'Elige qué entra.' : 'Elige qué sale.', campo: 'movTipo' }
        : !estadoPago.valido ? { texto: estadoPago.falta, campo: estadoPago.campo }
        : !(noEfectivo || tipo.foto !== 'OBLIGATORIA' || !!foto)
            ? { texto: tipo?.codigo === 'PAGO_PROVEEDOR' ? 'Falta la foto o el PDF de la factura.' : 'Falta la foto de la boleta.', campo: 'movFoto' }
        : !(Number(monto) > 0) ? faltaDato('Escribe el monto.', 'movMonto')
        : !(noEfectivo || !tipo.pide_boleta || boleta.trim().length > 0) ? faltaDato('Escribe el número de boleta.', 'movBoleta')
        : exigeDetalle && concepto.trim().length <= 2 ? faltaDato('Escribe el detalle.', 'movDetalle')
        : avisoOtro ? faltaDato(avisoOtro, 'movDetalle')
        : esOtro && !detalleSuficiente(concepto) ? faltaDato('En «Otro» escribe de qué fue, con detalle.', 'movDetalle')
        : efectivoSinComprobante && faltaEnMotivo(entra ? 'ENTRADA' : 'SALIDA', motivoCodigo, motivoSinFoto)
            ? faltaDato(faltaEnMotivo(entra ? 'ENTRADA' : 'SALIDA', motivoCodigo, motivoSinFoto), motivoCodigo ? 'movMotivo' : 'movMotivoCual')
        : avisoSentido && sentidoConfirmado !== claveSentido ? faltaDato(entra ? 'Confirma que el dinero entra a la caja.' : 'Confirma que el dinero sale de la caja.', 'movSentido')
        : tipo.pide_persona && !identifica && recibe.trim().length <= 1
            ? faltaDato(entra ? 'Escribe de quién es.' : 'Escribe quién recibe.', 'movRecibe')
        : null;
    const valido = !faltaEnDatos;

    /* Un tipo con comprobante NO se llena acá: cambia de diálogo.
     *
     * El abono levanta un compromiso —cliente, productos, plazo, saldo— y sale
     * un papel. Meter todo eso en este formulario lo volvería largo para los
     * otros seis tipos, que son casi todas las veces. Se decide por la BANDERA
     * del catálogo y no por `codigo === 'ABONO_CLIENTE'`, para que un segundo
     * tipo con papel no obligue a volver acá. */
    const elegirTipo = (v) => {
        const elegido = delSentido.find((t) => t.codigo === v);
        if (elegido?.lleva_comprobante && onComprobante) { onComprobante(elegido); return; }
        setCodigo(v);
    };
    const cerrado = (campo) => !!deLaFoto[campo] && !aMano;

    /* Se pregunta mientras se escribe, con un respiro de 400 ms: sin él, una
     * boleta de seis dígitos son seis consultas —`0`, `00`, `000`…—. Es el
     * mismo patrón que la salida de una bolsa. */
    /* Con QUÉ se anota —tipo, forma de pago, monto—, porque el mismo número de
     * otro banco o de otro emisor es otra operación y no puede frenar
     * (2026-10-28, la 000956 de Salud 2). Lo decide la base. */
    const tipoCodigo = tipo?.codigo || null;
    const formaDeBoleta = conFormaDePago ? (pago?.forma || 'EFECTIVO') : 'EFECTIVO';
    const montoDeBoleta = Number(monto) > 0 ? Number(monto) : null;
    const claveDeBoleta = boleta.trim() && sala
        ? `${sala}|${boleta.trim()}|${tipoCodigo}|${formaDeBoleta}|${montoDeBoleta}` : null;
    useEffect(() => {
        const num = boleta.trim();
        if (!num || !sala) return undefined;
        let vivo = true;
        const id = setTimeout(() => {
            boletaYaEnCaja(sala, num, { tipoCodigo, formaPago: formaDeBoleta, monto: montoDeBoleta, lectura }).then((filas) => {
                if (vivo) setRepetidaPara({ clave: `${sala}|${num}|${tipoCodigo}|${formaDeBoleta}|${montoDeBoleta}`, filas });
            });
        }, 400);
        return () => { vivo = false; clearTimeout(id); };
    }, [boleta, sala, tipoCodigo, formaDeBoleta, montoDeBoleta, lectura]);

    /**
     * Qué pasa si ese número ya está anotado. Dos desenlaces, y no son el mismo.
     *
     * **Mismo sentido** es la misma operación anotada dos veces: el dinero se
     * contaría doble. Frena — y frena acá además de en el servidor porque un
     * rechazo del servidor no puede decir cuál era, de cuándo ni de cuánto.
     *
     * **Sentido contrario** es una corrección: alguien anotó una remesa como
     * ingreso —una remesa sale del cajón— y la contra-anota para arreglarlo.
     * Eso se avisa y quien registra decide. Frenarlo dejaría sin salida a quien
     * ya se equivocó, que es la peor forma de castigar un error honesto.
     */
    const repetidaEnCaja = claveDeBoleta && repetidaPara.clave === claveDeBoleta ? repetidaPara.filas : SIN_FILAS;
    const problemaDeLaBoleta = useMemo(() => problemaDeBoleta(repetidaEnCaja, entra, boleta), [repetidaEnCaja, entra, boleta]);
    // Sólo el efectivo: tarjeta y transferencia tienen su propio comprobante.
    const frenoMonto = foto && !noEfectivo
        ? frenoDelMonto({ lectura, monto, intentos: intentosSinComprobar, unaSolaVez, cotejado })
        : null;
    // Lo que dice el pie de cada paso: lo mismo que apaga su botón (2026-11-14).
    const queFaltaEnDatos = leyendo ? { texto: 'Espera: se está leyendo la foto.', campo: null }
        : faltaEnDatos
        ?? (!noEfectivo && problemaDeLaBoleta?.bloquea
            ? { texto: problemaDeLaBoleta.texto, campo: pedirDatos && tipo?.pide_boleta ? 'movBoleta' : null } : null)
        ?? (frenoMonto?.bloquea ? { texto: frenoMonto.texto, campo: 'movFoto' } : null);
    const queFaltaEnIdentidad = !persona || !vale ? { texto: 'Identifica a quien se lleva el efectivo.', campo: 'identidad' }
        : problemaDeLaBoleta?.bloquea ? { texto: problemaDeLaBoleta.texto, campo: null }
        : frenoMonto?.bloquea ? { texto: frenoMonto.texto, campo: null }
        : null;

    /* El pago a un proveedor no trae boleta de POS: trae una factura, una
     * orden de despacho a mano o el PDF de un DTE. Se lee con otro lector y
     * acepta PDF (2026-10-22, la orden de Agua Fría que no se reconoció). */
    const deProveedor = tipo?.codigo === 'PAGO_PROVEEDOR';

    const alElegirFoto = async (f) => {
        setFoto(f);
        setAviso(null);
        setChoqueDeSentido(null);
        setPosDeOtra(null);
        setDeLaFoto({});
        setCotejado(false);
        if (!f) return;
        setLeyendo(true);
        const r = await leerBoleta(f, { entidad: null, numeroBoleta: null, monto: null },
            deProveedor ? { clase: 'PROVEEDOR' } : undefined);
        setLeyendo(false);
        const l = lecturaDeBoleta(r, { pideBoleta: !!tipo?.pide_boleta });
        if (l.error) { setAviso(l.aviso); setAMano(true); return; }
        setLectura(l.lectura);
        if (l.monto != null && !l.puesto.monto) setIntentosSinComprobar((n) => n + 1);
        // Lo que se llena y cómo se avisa: `lecturaDeBoleta` (núcleo). El monto
        // se LLENA siempre y se CIERRA sólo si el papel lo confirma.
        if (l.monto != null) setMonto(l.monto);
        if (l.boleta != null) setBoleta(l.boleta);
        if (l.concepto != null) setConcepto(l.concepto);
        setDeLaFoto(l.puesto);
        setAviso(l.aviso);
        if (l.aMano) setAMano(true);
        // ¿El papel va para el otro lado? Avisa, no frena.
        setChoqueDeSentido(sentidoQueChoca(r, entra));
        // ¿Salió de la terminal POS de otra sala? También avisa, no frena.
        const pos = await posDeLaLectura(l.lectura);
        setPosDeOtra(pos && Number(pos.branch_id) !== Number(sala) ? pos.sala : null);
    };

    const guardar = async () => {
        /* ── El cerrojo va ACÁ, antes del primer `await` ─────────────────────
         *
         * `enviandoRef` se escribe y se lee en la misma vuelta, así que un
         * segundo toque en el mismo tick se topa con él. Un `useState` no
         * serviría: su valor nuevo no existe hasta el próximo render.
         *
         * Y el orden importa. Abajo hay un `await` que sube la foto y tarda
         * cientos de milisegundos; hasta el 2026-09-17 el botón vivía todo ese
         * rato porque lo apagaba `ocupado`, que lo enciende el PADRE recién
         * cuando esta función termina. Ésa era la ventana. */
        if (enviandoRef.current) return;
        enviandoRef.current = true;
        setEnviando(true);
        let fotoUrl = null;
        // Con tarjeta o transferencia la foto que vale es la del comprobante
        // del pago, no la de una boleta.
        const fotoQueVa = noEfectivo ? pago.foto : foto;
        /* Si el servicio de archivos no responde, la foto se guarda en este
         * equipo y se sube sola después: el movimiento entra igual, con la URL
         * definitiva, y la base lo marca pendiente hasta que la foto llegue.
         * Nació del 2026-11-02 — Salud 1 pasó 40 minutos sin poder anotar
         * ingresos del POS porque la foto no subía. Ver `data/fotosEnEspera`. */
        let fotoPendiente = false;
        if (fotoQueVa) {
            try {
                const r = await subirComprobanteOEncolar(fotoQueVa, { salaId: sala, userId });
                fotoUrl = r.url;
                fotoPendiente = r.pendiente;
            } catch { fotoUrl = null; }
        }
        /* Sin la foto del comprobante el servidor pediría una autorización
         * que nadie pidió: la sala SÍ tenía el papel. Se frena y se dice. */
        /* Y en efectivo igual (auditoría 2026-10-21): con la foto OBLIGATORIA
         * de POS Promerica, una subida fallida mandaba el ingreso sin foto y el
         * servidor lo aceptaba — así quedaron la 2746 y la 4700. */
        if (fotoQueVa && !fotoUrl) {
            setAviso('No se pudo subir la foto. Revisa la conexión y vuelve a intentarlo.');
            enviandoRef.current = false; setEnviando(false);
            return;
        }
        if (noEfectivo && pago.foto && !fotoUrl) {
            setAviso('No se pudo subir la foto del comprobante. Revisa la conexión y vuelve a intentarlo.');
            enviandoRef.current = false; setEnviando(false);
            return;
        }
        /* `Promise.resolve(...)` y no `await`: envuelve igual si quien llama
         * devolviera algo que no es una promesa, y así el cerrojo se suelta
         * siempre sin tener que re-indentar todo el cuerpo. */
        Promise.resolve(onAnotar({
            /* La clave de ESTE envío. Si la misma llega dos veces —dos
             * pestañas, un reintento de red—, el servidor contesta con el
             * movimiento que ya escribió en vez de escribir otro. */
            clave: claveDeEnvio.current,
            monto: Number(monto),
            // Lo que se GUARDA como concepto es el rótulo del tipo más el
            // detalle: del otro lado —el sistema de la caja— no hay tipo, sólo
            // un campo de texto, y ahí el papel tiene que seguir diciendo qué
            // fue. El `tipo` viaja aparte y es lo que se puede sumar.
            concepto: [tipo?.etiqueta, concepto.trim()].filter(Boolean).join(' · ').slice(0, 50),
            /* El mismo texto SIN recortar. `concepto` es lo que le cabe al
             * sistema de la caja —50 caracteres, medidos— y esto es lo que se
             * escribió. Guardar sólo el primero perdía la cola en los dos
             * lados: la remesa de $50 de Salud 4 quedó en «… · PAGO D». */
            conceptoCompleto: [tipo?.etiqueta, concepto.trim()].filter(Boolean).join(' · '),
            tipo: tipo?.codigo || null,
            boleta: boleta.trim() || null, fotoUrl,
            // Lo que el lector contestó, para poder medirlo después. Sólo si
            // hubo foto: sin ella no hay lectura que guardar.
            lectura: fotoUrl ? lectura : null,
            // Quien anota declaró haber comparado el monto con el papel. El
            // servidor sólo lo cree si el monto es el leído y no estaba
            // comprobado: ahí lo guarda como `FOTO_COTEJADA`.
            montoCotejado: frenoMonto?.paso === 'COTEJAR' && cotejado,
            /* El ingreso ya no manda vendedor: lo resuelve el servidor con la
             * sesión de quien lo anota. Pero SÍ manda la persona cuando el tipo
             * la pide —«de quién» en un abono a crédito—, y va por `vendedor`
             * porque es el campo que el sistema de la caja recibe del lado de
             * la entrada; del lado de la salida el campo se llama `recibe`. */
            ...(entra
                ? (tipo?.pide_persona ? { vendedor: recibe.trim() } : {})
                : {
                    recibe: identifica ? '' : recibe.trim(),
                    // El vale es de un solo uso y lo consume el SERVIDOR. Acá
                    // sólo viaja; el secreto con el que se emitió nunca llegó.
                    recibidoPor: identifica ? persona?.id : null,
                    vale: identifica ? vale : null,
                }),
            // Para el papel: el detalle suelto y quién, sin el rótulo pegado.
            detalle: concepto.trim(),
            // Cómo se pagó. Con tarjeta o transferencia pisa la boleta y la
            // lectura: el respaldo es el comprobante del pago.
            ...(conFormaDePago ? datosDeFormaDePago(pago, fotoUrl) : {}),
            ...(efectivoSinComprobante ? { motivoSinComprobante: notaSinComprobante(entra ? 'ENTRADA' : 'SALIDA', motivoCodigo, motivoSinFoto) } : {}),
        }, tipo, identifica ? persona : null))
            .then((r) => {
                if (fotoPendiente && r && !r.error) {
                    avisar('La foto se sube sola',
                        'El servicio de archivos está lento: la foto quedó guardada en este equipo y se sube en cuanto responda. No hace falta repetir nada.',
                        'warning');
                }
                return r;
            })
            /* Se suelta PASE LO QUE PASE. Si sólo se soltara al salir bien, un
             * fallo de red dejaría el botón muerto con el diálogo todavía
             * abierto —`correr` no lo cierra cuando hay error— y la única
             * salida sería recargar la página, perdiendo lo escrito. */
            .finally(() => { enviandoRef.current = false; setEnviando(false); });
    };

    /* El paso del carné va SOLO en pantalla, sin ningún campo de texto dibujado.
     * `useCapturaDeCarne` es un `keydown` global que no cancela la tecla: con el
     * formulario a la vista, la ráfaga del carné se escribiría dentro del campo
     * que tenga el foco — el número del carné, legible, en un campo de concepto.
     * Es el mismo defecto que se corrigió en el login (v2.638.0). */
    if (paso === 'IDENTIDAD') {
        return (
            <Marco abierto={abierto} onClose={enviando ? undefined : onClose} titulo="Quién se lleva el efectivo"
                bajada={`${formatMoney(Number(monto) || 0)} · ${tipo?.etiqueta || ''}${concepto.trim() ? ` · ${concepto.trim()}` : ''}`}
                pie={<>
                    {queFaltaEnIdentidad && !enviando && <AvisoDeFalta motivo={queFaltaEnIdentidad.texto} onIr={queFaltaEnIdentidad.campo ? () => irAlCampo(queFaltaEnIdentidad.campo) : null} />}
                    <Button variant="ghost" onClick={() => setPaso('DATOS')} disabled={enviando}>Atrás</Button>
                    <Button variant="primary" loading={enviando}
                        disabled={ocupado || !persona || !vale || !!problemaDeLaBoleta?.bloquea || !!frenoMonto?.bloquea}
                        onClick={guardar}>
                        {enviando ? 'Anotando…' : 'Anotar'}
                    </Button>
                </>}
            >
                <div data-campo="identidad">
                    <IdentidadDeQuienRetira
                        activo={!!abierto && !ocupado}
                        persona={persona}
                        onIdentificada={({ persona: p, vale: v }) => { setPersona(p); setVale(v); }}
                        onOlvidar={() => { setPersona(null); setVale(null); }}
                        bloqueado={ocupado}
                    />
                </div>
            </Marco>
        );
    }

    return (
        <Marco abierto={abierto} onClose={enviando ? undefined : onClose}
            titulo={entra ? 'Anotar un ingreso' : 'Anotar una salida'}
            bajada={entra
                ? (noEfectivo
                    ? 'Queda anotado en el portal. Este dinero no entra a la caja.'
                    : 'Dinero que entra a la caja y no es una venta. Por ejemplo, el pago de un recibo o un abono.')
                : 'Sale de la caja porque no alcanza ninguna bolsa de cortes anteriores.'}
            pie={<>
                {/* Lo que falta, al lado del botón, y lleva al campo (2026-11-14). */}
                {queFaltaEnDatos && !enviando && <AvisoDeFalta motivo={queFaltaEnDatos.texto} onIr={queFaltaEnDatos.campo ? () => irAlCampo(queFaltaEnDatos.campo) : null} />}
                {/* Cancelar se apaga mientras se envía: el movimiento ya salió
                    de acá y cerrar no lo deshace — sólo esconde en qué quedó. */}
                <Button variant="ghost" onClick={onClose} disabled={enviando}>Cancelar</Button>
                {/* Con identidad el botón no anota: pasa al carné. Anotar antes
                    de comprobar dejaría plata salida a nombre de nadie si la
                    comprobación falla. */}
                {/* `loading` y no sólo `disabled`: un botón que se pone gris sin
                    decir nada se lee como «no funcionó», y ahí es cuando alguien
                    vuelve a tocarlo. La foto tarda cientos de ms en subir, así
                    que ese silencio es justo la ventana del doble toque. */}
                <Button variant="primary" loading={enviando}
                    disabled={ocupado || leyendo || !valido || (!noEfectivo && !!problemaDeLaBoleta?.bloquea) || !!frenoMonto?.bloquea}
                    onClick={() => (identifica ? setPaso('IDENTIDAD') : guardar())}>
                    {identifica ? 'Continuar' : (enviando ? 'Anotando…' : (entra ? 'Anotar ingreso' : 'Anotar salida'))}
                </Button>
            </>}
        >
            {/* Lo primero, y de la TABLA: una lista escrita a mano en el
                `.jsx` se desincroniza de la base sin avisar. */}
            {/* `clearable={false}`: sin eso el desplegable ofrece «Todos»
                arriba de la lista, que es su forma de limpiar un FILTRO. Acá no
                es un filtro — es una elección obligatoria, y «Todos» no es un
                tipo de movimiento: no significa nada y deja el formulario sin
                el único dato que decide qué se pregunta. */}
            <div data-campo="movTipo">
                <LiquidSelect label={entra ? 'Qué entra' : 'Qué sale'} value={codigo}
                    onChange={elegirTipo} options={delSentido.map((t) => ({ value: t.codigo, label: t.etiqueta }))}
                    clearable={false} placeholder="Elige de qué se trata" />
            </div>
            {tipo?.leyenda && <p className="text-caption text-content-2">{tipo.leyenda}</p>}

            {conFormaDePago && (
                <FormaDePago valor={pago} onCambiar={setPago} monto={monto}
                    onMontoLeido={(total) => setMonto((m) => (String(m).trim() ? m : String(total)))} />
            )}
            {noEfectivo && aviso && <p className="text-caption text-content-2">{aviso}</p>}

            {/* La foto sólo cuando el tipo la usa. Ofrecerla siempre es lo que
                hacía que la aplicación de una inyección —que no tiene boleta—
                pasara por el aro de «no tengo boleta» seiscientas veces. */}
            {tipo && tipo.foto !== 'NO' && !noEfectivo && (
                <>
                    <div data-campo="movFoto">
                        <FileField label={`${deProveedor ? 'Foto o PDF de la factura' : 'Foto de la boleta'}${tipo.foto === 'OBLIGATORIA' ? ' (obligatoria)' : ''}`}
                            accept={deProveedor ? 'image/*,.pdf' : 'image/*'} value={foto}
                            onChange={alElegirFoto} hint={leyendo ? 'Leyendo la foto…' : undefined} />
                    </div>
                    {aviso && <p className="text-caption text-content-2">{aviso}</p>}
                    {frenoMonto && !leyendo && (
                        <Notice variant="warning" compact icon={AlertTriangle}>
                            {frenoMonto.texto}
                            {frenoMonto.paso === 'OTRA_FOTO' && (
                                <button type="button" onClick={() => setUnaSolaVez(true)}
                                    className="block mt-1 underline font-bold text-content-2 min-h-[var(--tap-min)]">
                                    Esta boleta trae el monto una sola vez
                                </button>
                            )}
                            {frenoMonto.paso === 'COTEJAR' && (
                                <Checkbox className="mt-2" checked={cotejado}
                                    onChange={(v) => setCotejado(!!v)} label={frenoMonto.casilla} />
                            )}
                        </Notice>
                    )}
                    {choqueDeSentido && (
                        <Notice variant="warning" compact icon={AlertTriangle}>
                            {choqueDeSentido}
                        </Notice>
                    )}
                    {posDeOtra && !leyendo && (
                        <Notice variant="info" compact>
                            Este comprobante es del POS de {posDeOtra}. Se anota en esta caja, y su número
                            de boleta no se confunde con los del POS de esta sucursal.
                        </Notice>
                    )}
                    {problemaDeLaBoleta && (
                        <Notice variant={problemaDeLaBoleta.tono} compact icon={AlertTriangle}>
                            {problemaDeLaBoleta.texto}
                        </Notice>
                    )}

                    {!pedirDatos && !leyendo && (
                        <Notice variant="info" icon={Landmark}>
                            Sube la foto de la boleta y el monto, el número y el detalle se llenan solos.
                            {tipo.foto !== 'OBLIGATORIA' && (
                                <button type="button" onClick={() => setAMano(true)}
                                    className="block mt-1 underline font-bold text-content-2 min-h-[var(--tap-min)]">
                                    No tengo boleta: escribirlo a mano
                                </button>
                            )}
                        </Notice>
                    )}
                </>
            )}

            {pedirDatos && (
                <>
                    <PortalInput name="movMonto" label={noEfectivo ? 'Cuánto es de este ingreso' : 'Monto'} inputMode="decimal"
                        value={monto} readOnly={!noEfectivo && cerrado('monto')}
                        onChange={(e) => setMonto(e.target.value)} placeholder="0.00" />
                    {tipo.pide_boleta && !noEfectivo && (
                        <PortalInput name="movBoleta" label="Número de boleta" value={boleta} readOnly={cerrado('boleta')}
                            onChange={(e) => setBoleta(e.target.value)} placeholder="000375" />
                    )}
                    {/* «Detalle» y no «Concepto»: el concepto ya lo dice el
                        tipo. Acá va lo que el tipo no puede saber — qué se
                        aplicó, de qué era el recibo. */}
                    <PortalInput name="movDetalle" label={exigeDetalle ? 'Detalle' : 'Detalle (opcional)'}
                        value={concepto} maxLength={50} readOnly={cerrado('concepto')}
                        onChange={(e) => setConcepto(e.target.value)}
                        placeholder={PISTA_DE_DETALLE[tipo.codigo] || (entra ? 'de qué se trata' : 'en qué se gastó')} />
                    {avisoOtro && <Notice variant="danger" compact>{avisoOtro}</Notice>}
                    {avisoSentido && (
                        <div data-campo="movSentido">
                            <Notice variant={sentidoConfirmado === claveSentido ? 'info' : 'warning'} compact>
                                <span className="flex flex-wrap items-center justify-between gap-2">
                                    <span>{sentidoConfirmado === claveSentido ? (entra ? 'Confirmaste que entra a la caja.' : 'Confirmaste que sale de la caja.') : avisoSentido}</span>
                                    {sentidoConfirmado !== claveSentido && (
                                        <Button variant="secondary" size="sm" onClick={() => setSentidoConfirmado(claveSentido)}>
                                            {entra ? 'Sí, es un ingreso' : 'Sí, es una salida'}
                                        </Button>
                                    )}
                                </span>
                            </Notice>
                        </div>
                    )}
                    {esOtro && !avisoOtro && concepto.trim() && !detalleSuficiente(concepto) && (
                        <Notice variant="info" compact>En «Otro» escribe de qué fue, con detalle.</Notice>
                    )}
                    {efectivoSinComprobante && (
                        <>
                            <Notice variant="warning" compact>
                                {/* La regla vive en `caja_ingreso_pedir_autorizacion` (2026-12-10). */}
                                {!entra && Number(monto) > 0 && Number(monto) < 25
                                    ? 'Sin foto del comprobante: como es menor de $25, pasa sin autorización y se le avisa al supervisor.'
                                    : 'Sin foto del comprobante, este movimiento queda pendiente de autorización.'}
                            </Notice>
                            <div data-campo="movMotivoCual">
                                <span className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5 block">Por qué no hay comprobante</span>
                                <LiquidSelect name="movMotivoCual" ariaLabel="Por qué no hay comprobante" placeholder="Elige el motivo"
                                    value={motivoCodigo} onChange={setMotivoCodigo} clearable={false}
                                    options={motivosDe(entra ? 'ENTRADA' : 'SALIDA').map((m) => ({ value: m.codigo, label: m.texto }))} />
                            </div>
                            {motivoCodigo && (
                                <PortalInput name="movMotivo" value={motivoSinFoto} maxLength={200}
                                    label={motivosDe(entra ? 'ENTRADA' : 'SALIDA').find((m) => m.codigo === motivoCodigo)?.detalle ? 'Cuéntalo' : 'Algo más (opcional)'}
                                    onChange={(e) => setMotivoSinFoto(e.target.value)}
                                    placeholder={entra ? 'Ej.: el cliente no trajo recibo' : 'Ej.: el proveedor manda la factura mañana'} />
                            )}
                        </>
                    )}
                    {/* Con identidad no hay campo: el nombre sale de quien
                        quedó reconocido, y teclearlo sería contestar dos veces
                        la misma pregunta —la mitad de ellas mal—. Se pide en el
                        paso siguiente, con la pantalla limpia. */}
                    {tipo.pide_persona && !identifica && (
                        <PortalInput name="movRecibe" label={entra ? 'De quién' : 'Quién recibe'} value={recibe} maxLength={60}
                            onChange={(e) => setRecibe(e.target.value)}
                            placeholder={entra ? 'nombre del cliente' : 'nombre de quien se lleva el efectivo'} />
                    )}
                    {tipo.pide_persona && identifica && (
                        <Notice variant="info" icon={Lock}>
                            Al continuar se le pide el <b>carné</b> a quien se lleva el efectivo.
                            Si no lo trae, ahí mismo puede entrar con su usuario y contraseña.
                        </Notice>
                    )}
                    {/* La foto puede leer mal, y entonces hay que poder corregirla.
                        Es un botón y no un campo siempre abierto: abrirlos sin
                        pedirlo devolvería el problema que la foto vino a resolver. */}
                    {Object.keys(deLaFoto).length > 0 && !aMano && (
                        <button type="button" onClick={() => setAMano(true)}
                            className="text-caption underline text-content-3 min-h-[var(--tap-min)]">
                            La foto leyó mal: corregir a mano
                        </button>
                    )}
                </>
            )}

        </Marco>
    );
}

/* Rótulos por TIEMPO, no por avance real: el servidor no informa por dónde va.
 * Siguen el orden de `hacer-corte-caja` y su reparto medido (~1 s entrar a la
 * caja, el resto lo hace el sistema de la caja). */
const NADA = () => {};
const PASOS_DEL_CORTE = [
    { desde: 0, texto: 'Entrando a la caja…' },
    { desde: 1.5, texto: 'Revisando el día…' },
    { desde: 3, texto: 'Registrando el corte en la caja…' },
    { desde: 8, texto: 'Leyendo el comprobante…' },
];
const PASOS_DEL_CIERRE = [
    { desde: 0, texto: 'Entrando a la caja…' },
    { desde: 2, texto: 'Revisando que todo esté contado…' },
    { desde: 4, texto: 'Emitiendo el cierre del día…' },
    { desde: 10, texto: 'Cerrando el turno…' },
];

/**
 * Las preventas guardadas y sin finalizar de la sala, leídas al abrir el
 * diálogo (2026-10-28). El corte y el cierre no salen mientras haya alguna
 * —puede ser dinero que ya está en el cajón y no es venta— y el servidor lo
 * frena igual; leerlas acá es para decirlo ANTES de que alguien cuente el
 * cajón en vano. Una lectura por apertura, no un sondeo. Si no se pudo leer
 * no se frena acá: el freno de verdad es el del servidor.
 */
function usePreventasDeLaCaja(sala, activo) {
    const [leidas, setLeidas] = useState({ sala: null, lista: VACIO, sinLeer: false });
    useEffect(() => {
        if (!activo || !sala) return undefined;
        let vivo = true;
        preventasDeLaCaja(sala).then((r) => {
            if (!vivo) return;
            if (r.error) console.error('preventas de la caja:', r.error?.message || r.error);
            setLeidas({ sala, lista: r.preventas || VACIO, sinLeer: !!r.error });
        });
        return () => { vivo = false; };
    }, [sala, activo]);
    return leidas.sala === sala ? leidas : { lista: VACIO, sinLeer: false };
}

/** El aviso de las preventas, con cada una nombrada para poder ir a buscarla. */
function AvisoDePreventas({ preventas, que }) {
    return (
        <Notice variant="danger" icon={AlertTriangle}>
            <span className="font-bold">
                {preventas.length === 1
                    ? 'Hay una preventa guardada sin finalizar'
                    : `Hay ${preventas.length} preventas guardadas sin finalizar`}
            </span>
            <span className="block mt-0.5 font-normal text-content-2">
                Puede ser dinero que ya está en la caja y todavía no es venta. Finalízala o
                elimínala en la caja antes de {que}.
            </span>
            <span className="block mt-1 font-normal">
                {preventas.map((p) => (
                    <span key={`${p.referencia}|${p.cliente}`} className="flex justify-between gap-3">
                        <span className="truncate">#{p.referencia} · {p.cliente}</span>
                        <span className="tabular-nums">{formatMoney(Number(p.total) || 0)}</span>
                    </span>
                ))}
            </span>
        </Notice>
    );
}

function DialogoCorte({ sala, abierto, ocupado, resultado, dia, conCortes,
    resolviendo = false, sinResolver = VACIO, sinResolverFilas = VACIO,
    onResolver, onResolverPendiente, onClose, onCortar, onImprimir }) {
    const [efectivo, setEfectivo] = useState('');
    const { lista: preventas, sinLeer: preventasSinLeer } = usePreventasDeLaCaja(sala, abierto && !resultado);
    const paraCortar = useParaElCorte({ sala, dia, conCortes, activo: abierto && !resultado });
    const { yaEmbolsado, vales: pendientes } = paraCortar;
    const bolsasDeHoy = paraCortar.bolsasDeHoy.length;
    const valido = efectivo !== '' && Number(efectivo) >= 0;
    /* Lo que se declara es el ACUMULADO del día; lo que se cuenta, sólo el
     * cajón. La suma la hace el portal — ver `useParaElCorte`. */
    const declarado = declaradoDelCorte(efectivo, yaEmbolsado);

    /* ── UN CORTE A MEDIAS NO DEJA HACER OTRO ──────────────────────────────
     *
     * Regla del usuario (6-sep). El servidor lo rechaza igual —ahí está el
     * candado— pero enterarse recién al apretar significa haber contado el
     * cajón para nada.
     *
     * Y no es un cartel: la salida está ACÁ. Mandar a otra pantalla es
     * exactamente lo que ya se abandonó una vez — Salud 1, 5-sep: el corte de
     * las 21:17 quedó pendiente, el de las 22:02 no se pudo confirmar por él,
     * y los dos amanecieron sin resolver. Quien está parado frente al cajón es
     * quien sabe si aquel conteo servía.
     *
     * Va antes que `resultado` sólo cuando no hay resultado en mano: si acaban
     * de cortar, la pantalla tiene que decir cómo salió ese corte. */
    if (!resultado && sinResolver.length > 0) {
        // Las filas completas son las que se pueden firmar. Sin ellas —quien
        // mira la caja pero no el módulo de cortes— queda el freno dicho y
        // ningún botón que no vaya a funcionar.
        const firmables = sinResolverFilas.length ? sinResolverFilas : VACIO;
        const cuantos = sinResolver.length;
        return (
            <Marco abierto={abierto} onClose={onClose}
                titulo={cuantos === 1 ? 'Hay un corte sin resolver' : 'Hay cortes sin resolver'}
                bajada="Antes de hacer otro corte, hay que resolver el que quedó pendiente."
                pie={<Button variant="ghost" onClick={onClose}>Cerrar</Button>}
            >
                <Notice variant="warning" icon={AlertTriangle}>
                    Los cortes del día se <b>suman</b>. Si uno queda sin confirmar ni descartar, el siguiente tampoco se puede confirmar.
                </Notice>
                {firmables.length === 0 ? (
                    <p className="text-body-sm text-content-2">
                        {cuantos === 1
                            ? `El corte de las ${hora12(sinResolver[0].hora)} quedó sin resolver.`
                            : `Quedaron ${cuantos} cortes sin resolver.`}{' '}
                        Alguien con acceso a <b>Cortes</b> tiene que confirmarlo o descartarlo.
                    </p>
                ) : firmables.map((c) => (
                    <div key={c.id} className="rounded-xl ring-1 ring-border-card bg-surface-card-hover p-3 space-y-2">
                        <div className="flex items-baseline justify-between gap-3">
                            <span className="text-body-sm font-bold text-content">
                                Corte de las {hora12(c.hora)}
                            </span>
                            <span className="text-body-sm tabular-nums text-content-2">
                                {formatMoney(c.total_declarado)}
                            </span>
                        </div>
                        <div className="flex gap-2">
                            <Button size="sm" variant="ghost" className="flex-1"
                                disabled={resolviendo}
                                onClick={() => onResolverPendiente?.(c, 'DESCARTADO', 'Conteo descartado desde la caja')}>
                                Descartar
                            </Button>
                            <Button size="sm" variant="primary" className="flex-1"
                                disabled={resolviendo}
                                onClick={() => onResolverPendiente?.(c, 'CONFIRMADO')}>
                                Confirmar
                            </Button>
                        </div>
                    </div>
                ))}
            </Marco>
        );
    }

    // Con resultado, la pantalla cambia de trabajo: ya no pide un número, dice
    // cómo salió. Son dos momentos y no dos diálogos porque es el mismo acto.
    if (resultado) {
        /* La cifra grande es la del tramo; la acumulada del día va debajo
         * sólo cuando dice otra cosa. Ver `conTramoDelCorte`. */
        // Sin lo que ya tiene causa (2026-11-27), como en Cortes.
        const acumulada = Number(resultado.acumuladoSinCausa ?? resultado.diferencia ?? 0);
        const dif = resultado.tramo != null ? Number(resultado.tramo) : acumulada;
        const cuadro = Math.abs(dif) < 0.005;
        const conAcumulada = resultado.tramo != null && Math.abs(acumulada - dif) >= 0.005;
        return (
            <Marco abierto={abierto} onClose={onClose} titulo={cuadro ? 'El corte cuadró' : 'El corte tiene diferencia'}
                pie={<>
                    {resultado.ok && (
                        <Button variant="secondary" icon={Printer} onClick={() => onImprimir(resultado)}>
                            Imprimir
                        </Button>
                    )}
                    {resultado.ok && onResolver ? (
                        <>
                            <Button variant="ghost" disabled={resolviendo}
                                onClick={() => onResolver('DESCARTADO', 'Conteo descartado desde la caja')}>
                                Descartar
                            </Button>
                            <Button variant="primary" disabled={resolviendo}
                                onClick={() => onResolver('CONFIRMADO')}>
                                Confirmar el corte
                            </Button>
                        </>
                    ) : (
                        <Button variant="primary" onClick={onClose}>Entendido</Button>
                    )}
                </>}
            >
                <div className="space-y-1 text-body-sm">
                    <p className="text-content-2">Contaste <b className="text-content tabular-nums">{formatMoney(resultado.contado)}</b></p>
                    <p className={`text-h3 font-bold tabular-nums ${cuadro ? 'text-success-text' : dif > 0 ? 'text-warning-text' : 'text-danger-text'}`}>
                        {conSigno(dif)}
                    </p>
                    {/* Lo que el día ya traía. Sin esto, «+$0.55» en el papel de
                        la caja y «−$0.05» acá parecerían dos cortes distintos
                        (La Popular, 27-sep). */}
                    {conAcumulada && (
                        <p className="text-caption text-content-2">
                            En el día: <b className="text-content tabular-nums">{conSigno(acumulada)}</b>
                            {resultado.previo?.hora && (
                                <> · el corte de las {hora12(resultado.previo.hora)} ya
                                    había dado {conSigno(resultado.previo.valor)}</>
                            )}
                        </p>
                    )}
                    {/* Por qué este número y no el que guardó el sistema de la
                        caja. Lo escribe `notaDeCifra`, que es quien decidió la
                        cifra, así que no puede contradecirla. */}
                    {resultado.nota && (
                        <p className="text-caption text-content-2 pt-1">
                            <b className="text-content">{resultado.nota.titulo}.</b>{' '}
                            {resultado.nota.detalle}
                        </p>
                    )}
                    {/* De dónde sale lo esperado. Se muestra por el mismo motivo
                        que va impreso: el número que el portal calculaba salió
                        mal una vez, así que una cifra sin su cuenta pide que se
                        le crea. */}
                    {(resultado.tiquete?.lineas || []).length > 0 && (
                        <div className="pt-2 space-y-0.5">
                            {resultado.tiquete.lineas.map((l) => (
                                <p key={l.rotulo} className="flex justify-between text-caption text-content-3">
                                    <span>{l.rotulo}</span>
                                    <span className="tabular-nums">{formatMoney(l.monto)}</span>
                                </p>
                            ))}
                            <p className="flex justify-between text-caption font-semibold text-content-2 pt-1 border-t border-divider">
                                <span>Debía haber</span>
                                <span className="tabular-nums">{formatMoney(resultado.esperado)}</span>
                            </p>
                        </div>
                    )}
                    {/* Las formas que no pasan por la caja, COMO VENGAN: se
                        pintan las que trajo el tiquete, no dos escritas acá. Con
                        «tarjeta» y «crédito» fijas, una forma nueva no aparece
                        como cero — desaparece, y el número sigue cuadrando
                        diciendo de menos. Ya costó los $2.20 de Salud 2. */}
                    {(resultado.tiquete?.formas || []).length > 0 && (
                        <div className="pt-2 space-y-0.5">
                            <p className="text-caption text-content-3">No pasa por la caja</p>
                            {resultado.tiquete.formas.map((f) => (
                                <p key={f.rotulo} className="flex justify-between text-caption text-content-3">
                                    <span className="capitalize">{f.rotulo}</span>
                                    <span className="tabular-nums">{formatMoney(f.monto)}</span>
                                </p>
                            ))}
                        </div>
                    )}
                    {resultado.vale && (
                        <p className="text-caption text-content-3">
                            Se anotó un vale de caja de {formatMoney(resultado.vale.monto)} antes del corte.
                        </p>
                    )}
                    {!resultado.ok && (
                        <p className="text-caption text-danger-text">
                            El corte no quedó registrado: {resultado.respuesta || 'no se aceptó'}
                        </p>
                    )}
                    {/* El corte se registró pero NO del tipo que se pidió, o no
                        se pudo comprobar cuál salió. Es un aviso y no una nota
                        al pie porque cambia lo que hay que hacer: el 31-ago el
                        primer corte desde el portal salió una LECTURA, el
                        sistema contestó «success», y nadie se enteró hasta que
                        alguien lo repitió. */}
                    {resultado.ok && resultado.aviso && (
                        <p className="text-caption text-danger-text font-bold">
                            {resultado.aviso}
                        </p>
                    )}
                </div>
                {/* ── La decisión, acá mismo ────────────────────────────
                    Un corte queda PENDIENTE hasta que alguien lo firma, y sin
                    firma no se puede cerrar el día. Mandar a otra pestaña a
                    resolverlo hacía que la sala llegara al cierre con el
                    candado puesto sin saber por qué. Y quien acaba de contar
                    es quien sabe si el conteo estuvo bien. */}
                {resultado.ok && onResolver && (
                    <Notice variant="info" icon={ShieldCheck}>
                        <span className="font-bold">¿Este conteo es el bueno?</span>
                        <span className="block mt-0.5 font-normal text-content-2">
                            Confírmalo para que cuente como el corte del día. Si fue una prueba
                            o contaste mal, descártalo y vuelve a hacerlo.
                        </span>
                    </Notice>
                )}
            </Marco>
        );
    }

    /* Mientras la caja registra el corte, el diálogo no se cierra: hacerlo no
     * lo deshace, lo deja sin resolver y sin el resultado a la vista. Ver
     * `EsperaDeLaCaja`. */
    if (ocupado) {
        return (
            <Marco abierto={abierto} onClose={NADA} titulo="Haciendo el corte">
                <EsperaDeLaCaja pasos={PASOS_DEL_CORTE}
                    aviso="El corte se está registrando. Si cierras ahora, queda hecho pero sin resolver." />
            </Marco>
        );
    }

    return (
        <Marco abierto={abierto} onClose={onClose} titulo="Hacer el corte"
            bajada="Cuenta solo el efectivo que hay en la caja ahora. Lo de las bolsas de hoy lo suma el portal."
            pie={<>
                <Button variant="ghost" onClick={onClose}>Cancelar</Button>
                <Button variant="primary" disabled={ocupado || !valido || !paraCortar.listo || preventas.length > 0}
                    onClick={async () => {
                        const r = await paraCortar.comprobar();
                        if (r.datos) onCortar(declarado, r.datos.cortes);
                    }}>{paraCortar.comprobando ? 'Revisando…' : 'Hacer el corte'}</Button>
            </>}
        >
            {paraCortar.falta.length > 0 && (
                <Notice variant="danger" icon={AlertTriangle}
                    action={<Button size="sm" variant="secondary" disabled={paraCortar.releyendo} onClick={paraCortar.releer}>{paraCortar.releyendo ? 'Leyendo…' : 'Volver a intentar'}</Button>}>
                    {avisoSinLeerParaElCorte(paraCortar.falta)}
                </Notice>
            )}
            {paraCortar.cambio && <Notice variant="danger" icon={AlertTriangle}>{avisoCambioDeBolsas(paraCortar.cambio)}</Notice>}
            {preventasSinLeer && <Notice variant="warning" icon={AlertTriangle}>{AVISO_PREVENTAS_SIN_LEER}</Notice>}
            {preventas.length > 0 && <AvisoDePreventas preventas={preventas} que="hacer el corte" />}
            {pendientes > 0 && (
                <Notice variant="info" icon={Landmark}>
                    Antes del corte se anota un <b>vale de caja</b> con {pendientes} salida{pendientes === 1 ? '' : 's'} del día.
                </Notice>
            )}
            <PortalInput label="Efectivo en la caja" inputMode="decimal" value={efectivo} readOnly={paraCortar.comprobando}
                onChange={(e) => setEfectivo(e.target.value)} placeholder="0.00" autoFocus />

            {/* La suma, a la vista.
                Mostrar lo ya embolsado NO rompe el conteo a ciegas: no es lo que
                el sistema espera, es lo que la sala misma guardó y lleva escrito
                en la etiqueta de cada bolsa. Lo que sigue sin verse —y es el
                control— es cuánto DEBERÍA haber. Al revés: como el portal pone
                esa mitad y nadie la puede inflar, lo único que se teclea es un
                conteo de verdad. */}
            {yaEmbolsado > 0 && (
                <div className="space-y-1 text-body-sm">
                    <div className="flex justify-between gap-3">
                        <span className="text-content-2">
                            Ya en {bolsasDeHoy === 1 ? 'la bolsa' : `las ${bolsasDeHoy} bolsas`} de hoy
                        </span>
                        <span className="tabular-nums text-content-2">{formatMoney(yaEmbolsado)}</span>
                    </div>
                    <div className="flex justify-between gap-3 pt-1 border-t border-border/60">
                        <span className="font-bold text-content">Se declara</span>
                        <span className="tabular-nums font-black text-content">{formatMoney(declarado)}</span>
                    </div>
                    <p className="text-caption text-content-3">
                        El corte declara todo lo del día, no solo lo que hay en la caja ahora.
                    </p>
                </div>
            )}

        </Marco>
    );
}

/**
 * Cerrar el día. Una confirmación, con el aviso adentro.
 *
 * El cierre emite el cierre del día y **no se deshace**: esa caja no se vuelve a
 * abrir. Por eso el diálogo no pregunta «¿estás seguro?» a secas — dice qué
 * queda del otro lado del botón, que es lo único que puede hacer que alguien se
 * detenga.
 *
 * Lo monta el llamador sólo cuando está abierto.
 */
function DialogoCerrar({ sala, ocupado, sinCorte, sinConfirmar, sinResolver = VACIO, falta,
    onClose, onCortar, onCerrar, onRevisado, onReconocer }) {
    // Antes de cualquier `return`: es un hook. Lo monta el llamador sólo abierto.
    const { lista: preventas } = usePreventasDeLaCaja(sala, !ocupado);
    /* ── NINGUNO PUEDE QUEDAR A MEDIAS (regla del usuario, 6-sep) ───────────
     *
     * Va ANTES del freno de abajo, que sólo pregunta si hay UNO confirmado.
     * Los dos hacen falta y no son el mismo: Salud 1 cerró el 5-sep con el
     * corte del mediodía confirmado —o sea que aquél daba por buena la
     * jornada— y los dos de la noche sin resolver. El efectivo de la tarde
     * quedó sin que nadie firmara el conteo, y el cierre no se deshace.
     *
     * Nombra la HORA porque es lo único que permite ir a buscarlo: «hay un
     * corte pendiente» sobre un día de seis cortes no dice cuál. */
    if (sinResolver.length > 0) {
        const horas = sinResolver.map((c) => hora12(c.hora))
            .filter(Boolean).join(', ');
        return (
            <Marco abierto onClose={onClose}
                titulo={sinResolver.length === 1 ? 'Falta resolver un corte' : 'Faltan cortes por resolver'}
                bajada={sinResolver.length === 1
                    ? `El corte de las ${horas} no está confirmado ni descartado.`
                    : `Quedaron ${sinResolver.length} cortes sin confirmar ni descartar (${horas}).`}>
                <Notice variant="warning" icon={AlertTriangle}>
                    Los cortes del día se <b>suman</b>. Si uno queda sin resolver, los siguientes no cuadran. Resuélvelo en <b>Cortes</b> antes de cerrar. El cierre no se deshace.
                </Notice>
                <div className="flex justify-end">
                    <Button variant="primary" onClick={onClose}>Entendido</Button>
                </div>
            </Marco>
        );
    }

    /* Sin corte CONFIRMADO no se cierra, y se dice ANTES. El servidor lo
     * rechaza igual —ahí está el candado— pero enterarse recién al apretar es
     * hacer perder el tiempo por una condición que la pantalla ya conocía al
     * pintar. */
    if (sinCorte) {
        return (
            <Marco abierto onClose={onClose}
                titulo={sinConfirmar ? 'El corte no está confirmado' : 'Falta el corte'}
                bajada={sinConfirmar
                    ? 'Se hizo un corte, pero nadie lo confirmó todavía.'
                    : 'Esta caja todavía no tiene ningún corte del día.'}>
                <Notice variant="warning" icon={AlertTriangle}>
                    {sinConfirmar
                        ? <>Un corte descartado o sin revisar no cuenta. Confírmalo en <b>Cortes</b> antes de cerrar. El cierre no se deshace.</>
                        : <>Si cierras ahora, el efectivo de todo el día queda sin contar. El cierre no se deshace. Haz el corte primero.</>}
                </Notice>
                <div className="flex justify-end">
                    <Button variant="primary" onClick={onClose}>Entendido</Button>
                </div>
            </Marco>
        );
    }

    /* ── NI CON DINERO SIN CONTAR (regla del usuario, 6-sep) ────────────────
     *
     * «No permitas hacer cierre del día si han habido ventas después del último
     * corte y no se ha hecho otro.»
     *
     * Va DESPUÉS de los dos de arriba porque son más básicos —uno colgado, o
     * ninguno confirmado— y antes del cierre: es el último que puede aparecer.
     *
     * Los tres hacen falta y ninguno cubre a otro. Salud 2 cerró el 6-sep con
     * los dos primeros en verde: tenía su corte de las 11:59 confirmado y nada
     * pendiente. Lo que no tenía era contado el efectivo de la tarde — $159.39
     * que a esta altura ya no puede contar nadie, porque el cierre no se
     * deshace y la caja no vuelve a abrir hasta mañana.
     *
     * El monto va EN el aviso porque es lo que hace que alguien se detenga:
     * «falta contar» se lee como un trámite, «$159.39 sin contar» no. Y el
     * botón lleva a hacer el corte en vez de sólo cerrar la puerta: el freno
     * que no ofrece la salida es el que se termina esquivando.
     *
     * `medido === false` es «no se pudo medir», y frena igual — el servidor
     * hace lo mismo. Un cero supuesto acá sería dar por bueno justo el caso en
     * que no se sabe. */
    const noSePudoMedir = falta && falta.medido === false;
    const pendiente = Number(falta?.falta);
    if (noSePudoMedir) {
        return (
            <Marco abierto onClose={onClose}
                titulo="No se pudo revisar la caja"
                bajada="No se pudo comprobar si quedó dinero sin contar.">
                <Notice variant="warning" icon={AlertTriangle}>
                    Sin saberlo no se puede cerrar el día. Vuelve a intentarlo en un momento.
                </Notice>
                <div className="flex justify-end">
                    <Button variant="primary" onClick={onClose}>Entendido</Button>
                </div>
            </Marco>
        );
    }
    if (Number.isFinite(pendiente) && pendiente >= 0.01) {
        return (
            <FrenoDeEfectivoSinContar sala={sala} falta={falta} pendiente={pendiente}
                ocupado={ocupado} onClose={onClose} onCortar={onCortar}
                onRevisado={onRevisado} onReconocer={onReconocer} />
        );
    }

    /* ── NI CON UNA PREVENTA SIN FINALIZAR (usuario, 2026-10-28) ─────────────
     * La pantalla de la caja deshabilitaba su botón con preventas vivas y el
     * portal se lo saltaba. El servidor frena; esto lo dice antes. */
    if (!ocupado && preventas.length > 0) {
        return (
            <Marco abierto onClose={onClose} titulo="Hay preventas sin finalizar"
                bajada="El día no se cierra mientras quede alguna en la caja.">
                <AvisoDePreventas preventas={preventas} que="cerrar el día" />
                <div className="flex justify-end">
                    <Button variant="primary" onClick={onClose}>Entendido</Button>
                </div>
            </Marco>
        );
    }

    if (ocupado) {
        return (
            <Marco abierto onClose={NADA} titulo="Cerrando el día">
                <EsperaDeLaCaja pasos={PASOS_DEL_CIERRE} estimadoSeg={12}
                    aviso="El cierre se está registrando y no se deshace. Espera a que termine." />
            </Marco>
        );
    }

    return (
        <Marco abierto onClose={onClose} titulo="Cerrar el día"
            bajada="Esto cierra la caja de hoy y emite el cierre del día."
            pie={<>
                <Button variant="ghost" onClick={onClose}>Cancelar</Button>
                <Button variant="primary" disabled={ocupado} onClick={onCerrar}>
                    Cerrar el día
                </Button>
            </>}
        >
            <Notice variant="danger" icon={AlertTriangle}>
                <span className="font-bold">No se puede deshacer.</span>
                <span className="block mt-0.5 font-normal">
                    La caja de hoy no se vuelve a abrir. Lo que no anotaste ya no se podrá anotar.
                </span>
            </Notice>
        </Marco>
    );
}

/**
 * «Falta contar el efectivo», cuando puede que no haya nada que contar.
 *
 * Salud 3, 16-oct-2026: el sistema de ventas eliminó una factura de $15.55
 * después de emitida. El portal la seguía contando, el freno pedía contarla, y
 * ningún corte podía: la caja ya no la sumaba. Hicieron cuatro cortes y
 * cerraron a mano.
 *
 * Dos salidas, en este orden:
 *   1. **Revisar solo, al abrir.** Antes de mandar a nadie a contar, el
 *      servidor relee las ventas del día; si alguna ya no existe la marca, y la
 *      diferencia desaparece sin que la sala haga nada (`onRevisado` recarga).
 *   2. **Cerrar con la diferencia, con motivo fijo** (regla del usuario,
 *      17-oct). Los motivos salen de su tabla, no de una lista escrita acá, y
 *      el servidor exige que el monto sea el que la persona está viendo.
 *
 * «Hacer corte» sigue siendo el botón principal: casi siempre la diferencia ES
 * plata sin contar (Salud 2, 6-sep, $159.39), y el freno existe por eso.
 */
function FrenoDeEfectivoSinContar({ sala, falta, pendiente, ocupado, onClose, onCortar, onRevisado, onReconocer }) {
    const [revisando, setRevisando] = useState(true);
    const [motivos, setMotivos] = useState(VACIO);
    const [conMotivo, setConMotivo] = useState(false);
    const [motivo, setMotivo] = useState(null);

    useEffect(() => {
        let vivo = true;
        revisarVentasDeLaCaja(sala).then((r) => {
            if (!vivo) return;
            setRevisando(false);
            if (!r?.error && r?.marcadas?.length) onRevisado?.(r.marcadas);
        });
        fetchMotivosCierreConDiferencia().then(({ data, error }) => {
            if (!vivo) return;
            if (error) console.error('motivos de cierre con diferencia:', error.message);
            setMotivos(data || VACIO);
        });
        return () => { vivo = false; };
    // `onRevisado` cambia de identidad en cada render del padre; la revisión es
    // una por apertura del diálogo.
    }, [sala]); // eslint-disable-line react-hooks/exhaustive-deps

    const opciones = useMemo(() => motivos.map((m) => ({ value: m.id, label: m.rotulo })), [motivos]);

    if (revisando) {
        return (
            <Marco abierto onClose={onClose} titulo="Revisando la caja"
                bajada="Comprobando que todas las ventas del día sigan registradas.">
                <LoadingState label="Revisando las ventas del día" />
            </Marco>
        );
    }

    const bajada = falta?.desde
        ? `Desde el corte de las ${hora12(falta.desde)} entraron ${formatMoney(pendiente)} que nadie ha contado.`
        : `Hoy entraron ${formatMoney(pendiente)} que nadie ha contado.`;

    return (
        <Marco abierto onClose={onClose} titulo="Falta contar el efectivo" bajada={bajada}
            pie={conMotivo ? <>
                <Button variant="ghost" onClick={() => setConMotivo(false)}>Volver</Button>
                <Button variant="destructive" disabled={ocupado || !motivo}
                    onClick={() => onReconocer({ motivo, falta: pendiente })}>
                    Cerrar con {formatMoney(pendiente)} sin contar
                </Button>
            </> : <>
                <Button variant="ghost" onClick={onClose}>Cancelar</Button>
                <Button variant="primary" onClick={onCortar}>Hacer corte</Button>
            </>}>
            {conMotivo ? (
                <>
                    <Notice variant="danger" icon={AlertTriangle}>
                        El día se cierra con <b>{formatMoney(pendiente)}</b> que ningún corte contó.
                        Queda anotado con tu nombre y el motivo, y se avisa a la sucursal.
                        El cierre no se deshace.
                    </Notice>
                    <LiquidSelect label="Motivo" placeholder="Elige el motivo" value={motivo}
                        onChange={setMotivo} options={opciones} clearable={false} />
                </>
            ) : (
                <>
                    <Notice variant="warning" icon={AlertTriangle}>
                        Si cierras ahora, ese dinero queda <b>sin contar</b>. El cierre no se deshace. Haz el corte
                        primero.
                    </Notice>
                    <div className="flex justify-end">
                        <Button variant="ghost" size="sm" onClick={() => setConMotivo(true)}>
                            Ya conté todo y la diferencia sigue
                        </Button>
                    </div>
                </>
            )}
        </Marco>
    );
}

/**
 * Pedir que se anule o se corrija un movimiento ya anotado.
 *
 * Pide, no cambia: lo que ya está del otro lado lo corrige quien aprueba. Es la
 * misma decisión que el portal ya toma para anular una factura, y por eso va por
 * la misma bandeja en vez de tener una cola propia donde algo se quede esperando
 * sin que nadie lo mire.
 */
const NOMBRE_DE_FORMA = { EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', TRANSFERENCIA: 'Transferencia' };

function DialogoCorregir({ movimiento, ocupado, onClose, onPedir }) {
    const [que, setQue] = useState('ANULAR');
    const [motivo, setMotivo] = useState('');
    const [montoNuevo, setMontoNuevo] = useState('');
    /* Cambiar cómo se pagó (2026-10-17). Sólo un ingreso: una salida siempre
     * es efectivo. Salir del efectivo exige la foto del comprobante —es lo que
     * prueba que el dinero llegó por otra vía—; volver al efectivo no. */
    const [formaNueva, setFormaNueva] = useState('');
    const [fotoNueva, setFotoNueva] = useState(null);
    if (!movimiento) return null;
    const formaActual = movimiento.forma_pago || 'EFECTIVO';
    const puedeCambiarForma = movimiento.tipo === 'ENTRADA';
    const otrasFormas = FORMAS_DE_PAGO.filter((f) => f.value !== formaActual);
    const valido = motivo.trim().length >= 5
        && (que === 'ANULAR'
            || (que === 'MONTO' && Number(montoNuevo) > 0)
            || (que === 'FORMA' && !!formaNueva && (formaNueva === 'EFECTIVO' || !!fotoNueva)));

    return (
        <Marco abierto onClose={onClose} titulo="Pedir una corrección"
            bajada={`${movimiento.concepto} · ${formatMoney(movimiento.monto)}`}
            pie={<>
                <Button variant="ghost" onClick={onClose}>Cancelar</Button>
                <Button variant="primary" disabled={ocupado || !valido}
                    onClick={() => onPedir(que, motivo.trim(), que === 'MONTO' ? Number(montoNuevo) : null,
                        que === 'FORMA' ? { forma: formaNueva, foto: fotoNueva } : null)}>
                    Pedir
                </Button>
            </>}
        >
            {/* Cuál de dos anotados iguales es el que está en la caja: el 23-oct
                se anuló el que estaba y quedó vivo el que nunca llegó. */}
            {formaActual === 'EFECTIVO' && (
                <p className={`text-caption ${movimiento.erp_movimiento_id ? 'text-content-2' : 'text-warning-text font-semibold'}`}>
                    {movimiento.erp_movimiento_id
                        ? `Este está en la caja (n.º ${movimiento.erp_movimiento_id}).`
                        : 'Este no llegó a la caja. Si lo anulas, solo se quita del portal.'}
                </p>
            )}
            <div className="flex gap-2">
                <Button size="sm" variant={que === 'ANULAR' ? 'primary' : 'secondary'}
                    onClick={() => setQue('ANULAR')}>Anularlo</Button>
                <Button size="sm" variant={que === 'MONTO' ? 'primary' : 'secondary'}
                    onClick={() => setQue('MONTO')}>Corregir el monto</Button>
                {puedeCambiarForma && (
                    <Button size="sm" variant={que === 'FORMA' ? 'primary' : 'secondary'}
                        onClick={() => setQue('FORMA')}>Cambiar cómo pagó</Button>
                )}
            </div>
            {que === 'FORMA' && (
                <>
                    <p className="text-caption text-content-2">
                        Ahora dice <b>{NOMBRE_DE_FORMA[formaActual]}</b>.
                    </p>
                    <div>
                        <p className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5">
                            Cómo pagó en realidad
                        </p>
                        <SegmentedControl label="Cómo pagó en realidad" options={otrasFormas}
                            value={formaNueva} onChange={setFormaNueva} />
                    </div>
                    {formaNueva && formaNueva !== 'EFECTIVO' && (
                        <FileField label={`Foto del ${nombreDelComprobante(formaNueva)} (obligatoria)`}
                            accept="image/*" value={fotoNueva} onChange={setFotoNueva} />
                    )}
                    {formaNueva && (
                        <p className="text-caption text-content-3">
                            {formaNueva === 'EFECTIVO'
                                ? 'Al aprobarse, el monto se suma a la caja del día. El dinero tiene que estar en la caja.'
                                : formaActual === 'EFECTIVO'
                                    ? 'Al aprobarse, el monto sale de la caja del día.'
                                    : 'No cambia la caja. Solo cambia el comprobante.'}
                        </p>
                    )}
                </>
            )}
            {que === 'MONTO' && (
                <PortalInput label="Monto correcto" inputMode="decimal" value={montoNuevo}
                    onChange={(e) => setMontoNuevo(e.target.value)} placeholder="0.00" />
            )}
            <PortalInput label="Motivo" value={motivo} maxLength={200}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder="Se anotó dos veces" />
        </Marco>
    );
}
