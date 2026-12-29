import React, { useState, useEffect, useMemo, useCallback, lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CalendarDays, CheckCircle2, Clock, HandCoins, Landmark, Pencil, Scale, Search, ShieldCheck, Trash2, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar from '../components/common/ViewTabBar';
import FilterBar from '../components/common/FilterBar';
import Button from '../components/common/Button';
import CarrilCards from '../components/common/CarrilCards';
import PeriodPicker from '../components/common/PeriodPicker';
import PeriodStepper from '../components/common/PeriodStepper';
import StatCard from '../components/common/StatCard';
import TablePagination from '../components/common/TablePagination';
import Notice from '../components/common/Notice';
import { EmptyState, LoadingState } from '../components/common/StateViews';
import AsentarDiferencias from '../components/cortes/AsentarDiferencias';
import CorteDetalleModal from '../components/cortes/CorteDetalleModal';
import FichasDeCaja from '../components/cortes/FichasDeCaja';
/* La pestaña «Hoy» es `MiCajaView` entera, y va DIFERIDA a propósito: arrastra
 * los diálogos de operar la caja —abrir, corte, entrada, salida, la lectura de
 * la boleta— y quien entra sólo a mirar cortes (Contabilidad no tiene
 * `caja_vales`) no los va a abrir nunca. Cargarla con la vista fundiría los dos
 * chunks y le cobraría a todo el mundo el peso de operar. */
/* ── Y SE EMPIEZA A BAJAR APENAS ESTE ARCHIVO CORRE ──────────────────────────
 *
 * Diferida no quiere decir tarde. Con el `lazy()` solo, el navegador no se
 * entera de que existe hasta que React va a pintarla: primero baja y evalúa el
 * chunk de esta vista, y RECIÉN AHÍ pide el de «Hoy». Son dos viajes en fila
 * —medidos contra producción, ~215 ms cada uno— y el segundo no podía arrancar
 * antes del primero aunque la conexión estuviera libre.
 *
 * La promesa se empieza acá, en el cuerpo del módulo: los dos chunks viajan a
 * la vez y `lazy` se cuelga de la que ya está en vuelo. Lo que NO cambia es
 * quién paga el peso —sigue fuera del chunk de esta vista, así que Contabilidad
 * no lo evalúa nunca— sólo cuándo se pide.
 *
 * `catch` vacío a propósito: si falla, `lazy` lo vuelve a pedir por su cuenta y
 * muestra su propio error. Un rechazo sin manejar acá sería un error de consola
 * sobre un archivo que quizá nadie iba a abrir. */
const traerMiCaja = () => import('./MiCajaView');
const miCajaEnVuelo = traerMiCaja();
miCajaEnVuelo.catch(() => {});
const MiCajaView = lazy(() => miCajaEnVuelo.catch(traerMiCaja));
/* Las pestañas «Movimientos» y «Diferencias» se bajan al abrirlas (2026-10-12).
 * No son la pestaña de entrada —es «Hoy» o «Cortes»— y entre las dos son ~30 kB
 * de fuente que crecieron con la caja (08-28 → 09-25) y viajaban en el chunk
 * de la vista para todo el que entraba a mirar cortes. */
const MovimientosDeCaja = lazy(() => import('../components/cortes/MovimientosDeCaja'));
const DiasConDiferencia = lazy(() => import('../components/cortes/DiasConDiferencia'));
import TarjetaCorte from '../components/cortes/TarjetaCorte';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useAuth } from '@nucleo/context/AuthContext';
import useResolverCorte from '../components/cortes/useResolverCorte';
import useDiasConDiferencia from '@nucleo/hooks/useDiasConDiferencia';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import {
    fetchAperturas, fetchCortes, leerDiferencias, fetchEntradasParaCruce,
    fetchHistorialDeMovimientos, fetchMovimientosDeCaja, fetchPersonas,
    fetchPiezasDelCajon, fetchSalasQueTienenCaja, fetchVentasPorPago,
} from '@nucleo/data/cortes';
/* Los cobros de crédito viven en `creditos` —el cobro se decide allá— y se
 * miran acá porque el dinero entra por esta caja. Es la misma lectura que hace
 * «Hoy»; la policy de la tabla acepta las dos puertas, `caja_vales` para operar
 * y `cortes_caja` para mirar. */
import { fetchCobrosDelPortal } from '@nucleo/data/creditos';
/* Las salidas pagadas con una bolsa de efectivo. Van acá porque son la tercera
 * forma en que sale dinero de una sala, y la única que no dejaba rastro en
 * ninguna pantalla de Efectivo. */
import { fetchAnotadosDelPortal, fetchSalidasDeBolsaDelRango, fetchTiposDeSalida } from '@nucleo/data/bolsas';
import { conTramoPorSalaYDia, diferenciaDelCorte, filtrarCortes, resumenDeCortes, severidad } from '@nucleo/utils/cortesDiagnostico';
import { avisoDeFaltante } from '@nucleo/utils/salyAyuda';
import { useSalyEnPantalla } from '../components/saly/salyAyudaStore';
import {
    diaEnFiltro, diaEnMes, mesesDeLosDias, ordenarDias, pendientesDeRegistrar, porSigno, resolucionesDe, resumenDeDias,
} from '@nucleo/utils/diferenciasDeCaja';
import { correrPeriodo, granularidadDePeriodo, periodoAlcanzaHoy } from '@nucleo/utils/periodo';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { fechaTexto, hoySV, sumarDias } from '@nucleo/utils/fecha';

import TituloDeSeccion from '../components/common/TituloDeSeccion';
import { ordenDeSala } from '@nucleo/constants/erp';
// ── Bolsas de efectivo salió de acá el 2026-08-24 ───────────────────────────
//
// Fue una pestaña de esta vista desde que existe, con un argumento bueno: es lo
// que le pasa al MISMO dinero después del corte, y separarlo obligaría a saltar
// de pantalla para seguir un billete. Lo abrió el usuario: «me estoy perdiendo
// en los pasos, al tener tantos, me pierdo y no sé dónde está qué».
//
// Son dos trabajos con dos públicos —un corte se confirma o se descarta; una
// bolsa se entrega, se recibe, se cuenta y se deposita—, y compartir vista los
// obligaba a compartir una píldora que cambiaba de significado según la
// pestaña: dos períodos distintos, dos carriles, ranuras que aparecían y
// desaparecían. Hoy Bolsas es `/bolsas` (`BolsasView`), con las cuatro etapas
// como pestañas propias y su contador en cada una.
//
// Esta vista se quedó SIN pestañas hasta v2.838.0: los estados de un corte ya
// viven en la píldora del cuerpo (ver la nota de `ESTADOS`), y cinco recortes de
// la misma lista no son cinco secciones.
//
// ── Y entonces por qué SÍ hay dos pestañas ahora ────────────────────────────
// Porque «Movimientos» no es un recorte de los cortes: es otra lista, con otras
// filas. La píldora del header contesta «¿qué sección estoy viendo?» (§16.9) y
// acá hay dos respuestas honestas — los cortes, y las entradas y salidas de
// efectivo que los explican.
//
// La lección de Bolsas se respeta y por eso NO son dos rutas: lo que hizo
// insostenible aquella convivencia era que la píldora del período CAMBIABA de
// significado según la pestaña —un corte pasa en un instante, una bolsa vive
// días—. Acá sucursal y período significan exactamente lo mismo en las dos, así
// que se comparten; lo que cambia son las dos ranuras de la derecha.
/* ── «Efectivo»: una sola pantalla, tres pestañas (v2.914.0) ───────────────
 *
 * «Mi caja» y «Cortes de caja» eran dos entradas de menú para el mismo dinero.
 * Regla del usuario: *«para mí debe ser una sola cosa, no tiene sentido 3
 * cosas»*. Hoy son una vista y dos permisos:
 *
 *   Hoy          HACER  — la caja de mi sala, ahora.        `caja_vales`
 *   Cortes       MIRAR  — el historial y las decisiones.    `cortes_caja`
 *   Movimientos  MIRAR  — las entradas y salidas.           `cortes_caja`
 *
 * ── «Aperturas» dejó de ser pestaña ────────────────────────────────────────
 * Sus datos —quién abrió, desde cuándo, con cuánto— viven arriba de los cortes
 * como fichas (`FichasDeCaja`). Nadie entra al portal a mirar aperturas: se
 * miran AL LEER UN CORTE, para saber a quién pertenece, y tenerlas en otra
 * pestaña obligaba a salir de la lista y volver.
 *
 * ── La ranura de sucursal cambia de CONJUNTO entre pestañas ────────────────
 * En «Hoy» es *qué caja opero* (las salas de `caja_vales`, y la elige
 * `MiCajaView` con su propio `?sala=`); en las otras dos es *qué sala miro*
 * (las de `cortes_caja`). Es la misma pregunta con distintas respuestas, no una
 * ranura que cambia de significado — que es lo que hundió la convivencia con
 * Bolsas. Y el PERÍODO no se dibuja en «Hoy» porque ahí no existe: es *ahora*.
 */
const PESTANAS = [
    { key: 'hoy',         label: 'Hoy',         icon: Wallet,        modulo: 'caja_vales'  },
    { key: 'cortes',      label: 'Cortes',      icon: Scale,         modulo: 'cortes_caja' },
    // Los DÍAS con diferencia y qué falta hacer con cada uno (usuario,
    // 2026-09-25). Es una sección y no un recorte de «Cortes»: la unidad es el
    // día, no el corte, y no sigue al período — lo pendiente se ve siempre.
    { key: 'diferencias', label: 'Diferencias', icon: HandCoins,     modulo: 'cortes_caja' },
    { key: 'movimientos', label: 'Movimientos', icon: ArrowDownLeft, modulo: 'cortes_caja' },
];

const VACIO = [];

const rotularDia = (fecha) => {
    const hoy = hoySV();
    if (fecha === hoy) return 'Hoy';
    if (fecha === sumarDias(hoy, -1)) return 'Ayer';
    return fechaTexto(fecha, {
        weekday: 'long', day: 'numeric', month: 'long' });
};

// ── Los estados NO son pestañas: son filtros (§16.9) ────────────────────────
//
// Reportado por el usuario (2026-08-14): «las pestañas no deberían ser filtros?
// ya que no son vistas diferentes, solo estados de los cortes». Es exactamente
// lo que dice §16.9 — la píldora del HEADER (`ViewTabBar`) contesta «¿qué
// sección estoy viendo?» y la del CUERPO (`FilterBar`) contesta «¿qué recorte?».
// Cinco pestañas que muestran la MISMA lista recortada son cinco recortes, no
// cinco secciones. En el header queda sólo el buscador.
//
// Y se parten en DOS ranuras, porque eran dos preguntas metidas en una fila:
// «Con diferencia» no es un estado, es una severidad. Separadas se pueden
// cruzar —los confirmados con faltante, que antes no se podían pedir— y cada
// una queda en su sitio del orden canónico (ámbito → entidad → tiempo → estado).
const ESTADOS = [
    { value: 'TODOS',      label: 'Todos' },
    { value: 'PENDIENTE',  label: 'Sin confirmar' },
    { value: 'CONFIRMADO', label: 'Confirmados' },
    { value: 'DESCARTADO', label: 'Descartados' },
];

const DIFERENCIAS = [
    { value: 'TODAS', label: 'Diferencias' },
    { value: 'ok',    label: 'Cuadraron' },
    { value: 'sobra', label: 'Con exceso' },
    { value: 'falta', label: 'Con faltante' },
];

// El único recorte propio de «Movimientos». Va acá y no dentro del componente
// porque el lugar único donde se mira qué se filtra es la píldora del cuerpo
// (§17), y ésa la arma esta vista.
//
// Va como SELECT y no como segmentado —`umbral={2}` en la ranura— aunque sean
// tres opciones: el segmentado dibujaba los tres rótulos a la vez y con
// «Entradas y salidas» adentro se comía la píldora entera. Con el select el
// estado en reposo es una palabra, «Todos», que es además lo que hay que poder
// leer de un vistazo: que no hay recorte puesto.
const TIPOS_MOV = [
    { value: 'TODOS',   label: 'Todos' },
    { value: 'ENTRADA', label: 'Entradas' },
    { value: 'SALIDA',  label: 'Salidas' },
];

// El recorte por estado del movimiento —vigentes, se modificaron, ya no están—
// NO tiene ranura en la píldora: lo aplican las dos tarjetas del carril, que ya
// muestran su propio `active`. Es la excepción declarada a «la píldora es el
// lugar único donde mirar qué se filtra» (§17), y se sostiene porque la tarjeta
// que lo aplica queda encendida a la vista, en la misma fila.

// El carril de la vista: cuatro números fijos, no un desglose de largo variable
// (§17.0 — «cuántas tarjetas hay lo fija la vista, nunca el dato»). Son las
// MISMAS cuatro que muestra la baldosa del Inicio, y salen del mismo
// `resumenDeCortes`: dos pantallas que cuentan por su cuenta terminan dando
// números distintos del mismo mes.
//
// Cada una es además el ATAJO de su filtro: es el patrón de `StaffManagementView`
// —«las tarjetas son el atajo visual, no el único acceso» (§17)—, y es lo que
// evita que el carril sea decoración al lado de una ranura que dice lo mismo.
const METRICAS = [
    { clave: 'pendientes', filtro: 'estado',     valor: 'PENDIENTE', icon: Clock,        label: 'Sin confirmar', iconBg: 'bg-brand/10',   iconCls: 'text-brand-text' },
    { clave: 'cuadrados',  filtro: 'diferencia', valor: 'ok',        icon: ShieldCheck,  label: 'Cuadraron',     iconBg: 'bg-success/10', iconCls: 'text-success-text', valueCls: 'text-success-text' },
    { clave: 'exceso',     filtro: 'diferencia', valor: 'sobra',     icon: TrendingUp,   label: 'Exceso',        iconBg: 'bg-warning/10', iconCls: 'text-warning-text', valueCls: 'text-warning-text' },
    { clave: 'faltante',   filtro: 'diferencia', valor: 'falta',     icon: TrendingDown, label: 'Faltante',      iconBg: 'bg-danger/10',  iconCls: 'text-danger-text',  valueCls: 'text-danger-text' },
];

// Faltantes o sobrantes, y NUNCA juntos (usuario, 2026-09-25): «el positivo
// no se resuelve, se acumula; las diferencias negativas al no encontrar causa
// se pagan, así que no se deben mezclar». Por eso no hay «Todos».
const SIGNOS_DIF = [
    { value: 'falta', label: 'Faltantes' },
    { value: 'sobra', label: 'Sobrantes' },
];

// El recorte con que abre cada tipo. Los faltantes abren en lo PENDIENTE; los
// sobrantes no tienen pendiente —se acumulan—, así que abren en todo.
const FILTRO_INICIAL = { falta: 'PENDIENTES', sobra: 'TODOS' };

// Los números del carril de «Diferencias», y son ELLOS el filtro de estado:
// tocar uno recorta a ese estado y volver a tocarlo vuelve al inicial. Es el
// mismo patrón que Movimientos (la tarjeta encendida se ve en la fila). Hubo
// además un select con seis estados que decía lo mismo dos veces; el usuario
// preguntó si todos eran útiles, y no lo eran.
//
// Rótulo y `sub` CORTOS: la tarjeta mide ~230 px y los largos se cortaban con
// «…» — «Deben los responsabl…», «Nadie dijo la causa ni qui…».
const METRICAS_DIF = {
    falta: [
        { clave: 'sin_resolver',  icon: AlertTriangle, label: 'Sin resolver', sub: 'Días sin causa',  iconBg: 'bg-danger/10',  iconCls: 'text-danger-text', valueCls: 'text-danger-text' },
        { clave: 'con_saldo',     icon: HandCoins,     label: 'Por cobrar',   sub: 'A responsables',  iconBg: 'bg-warning/10', iconCls: 'text-warning-text', valueCls: 'text-warning-text', dinero: 'saldo' },
        { clave: 'por_registrar', icon: Landmark,      label: 'Por anotar',   sub: 'En la caja',      iconBg: 'bg-brand/10',   iconCls: 'text-brand-text' },
        { clave: 'resuelto',      icon: ShieldCheck,   label: 'Resueltos',    sub: 'Pagados o con causa', iconBg: 'bg-success/10', iconCls: 'text-success-text', valueCls: 'text-success-text' },
    ],
    sobra: [
        { clave: 'acumulado',     icon: TrendingUp,    label: 'Acumulado',     sub: 'Para el inventario', iconBg: 'bg-warning/10', iconCls: 'text-warning-text', valueCls: 'text-warning-text', dinero: 'montoAcumulado' },
        { clave: 'por_confirmar', icon: Clock,         label: 'Por confirmar', sub: 'Aún no suman',       iconBg: 'bg-brand/10',   iconCls: 'text-brand-text' },
        { clave: 'resuelto',      icon: ShieldCheck,   label: 'Con causa',     sub: 'Salieron del acumulado', iconBg: 'bg-success/10', iconCls: 'text-success-text', valueCls: 'text-success-text' },
    ],
};

// «sept 2026». La fecha se arma a mediodía UTC para que ningún huso la mueva.
const rotuloDeMes = (mes) => fechaTexto(`${mes}-15T12:00:00Z`, {
    month: 'long', year: 'numeric' });

const CortesView = () => {
    const branches = useStaff((s) => s.branches) || VACIO;
    const { hasPermission, getScope, user } = useAuth();
    const puedeResolver = hasPermission('cortes_caja', 'can_edit');
    // Resolver una DIFERENCIA —causa, responsables, abonos, anotar— es una
    // capacidad aparte desde el 2026-09-25 (usuario: «solo jefe y subjefe que
    // puedan asignar y abonar»). Confirmar cortes sigue en `puedeResolver`.
    const puedeResolverDif = hasPermission('cortes_caja_resolver');
    /* Las salidas de bolsa son de OTRO módulo, con su propio permiso. Se
     * pregunta antes de pedirlas: la policy de `bolsas` devuelve cero filas y no
     * un error, y leer ese vacío como «no hubo ninguna» es cómo se pierde
     * dinero de vista. */
    const puedeVerBolsas = hasPermission('bolsas', 'can_view');
    // Quien ve una sola sala no elige sala: la policy de `cortes_caja` ya se lo
    // resolvió, y ofrecerle el filtro sería un control que no recorta nada.
    const alcanceTodas = getScope('cortes_caja') === 'ALL';


    // Arranca en HOY (regla del usuario, 2026-08-14). El período es
    // `PeriodPicker` y no tres chips de «7 · 30 · 90 días»: los chips contestan
    // tres preguntas y la pregunta real —«¿qué pasó el martes?»— no era ninguna
    // de las tres. Y es `PeriodPicker` y no `RangeDatePicker` porque es el que
    // nombra sus presets: con el rango de hoy la píldora dice **«Hoy»**, no
    // «14/08/2026 · 1d». Además cuenta los días en hora de El Salvador, que es
    // la que tiene la fecha de un corte.
    //
    // Su `value` es la cadena `inicio|fin` — el formato del canónico, el mismo
    // que usa Ventas.
    // Bolsas tenía el SUYO —30 días, porque una bolsa que lleva seis esperando
    // es la que hay que ver— y se fue con ella a `/bolsas`. Compartir la píldora
    // obligaba a dos períodos en la misma ranura: la más clara de las señales de
    // que eran dos vistas.
    const [periodo, setPeriodo] = useState(() => `${hoySV()}|${hoySV()}`);
    const [desde, hasta] = periodo.split('|');
    const [estado, setEstado] = useState('TODOS');
    const [diferencia, setDiferencia] = useState('TODAS');
    const [busqueda, setBusqueda] = useState('');
    /* La sucursal vive en la DIRECCIÓN y la comparten las tres pestañas.
     *
     * Pedido del usuario (1-sep): «si tengo seleccionada la sucursal espero que
     * al ir a cortes o movimientos siga el filtro activo». Con la sala en
     * `useState` de esta vista y en `?sala=` dentro de «Hoy» eran DOS
     * selecciones con el mismo nombre: elegir Salud 3 y cambiar de pestaña
     * devolvía a «todas», y nada lo avisaba.
     *
     * Es además el mismo parámetro que ya usaba `MiCajaView`, así que un enlace
     * a `/caja?sala=27` abre las tres pestañas en esa sala. */
    const [params, setParams] = useSearchParams();
    const sala = params.get('sala') || '';
    const setSala = useCallback((v) => {
        setParams((p) => {
            if (v) p.set('sala', String(v)); else p.delete('sala');
            return p;
        // REEMPLAZA, no empuja: cambiar de sucursal recorta la vista, no navega
        // a otro lado, y apilarlo obliga a apretar «atrás» una vez por sala
        // mirada para salir de la pantalla.
        }, { replace: true });
    }, [setParams]);

    const [cortes, setCortes] = useState(VACIO);
    const [personas, setPersonas] = useState(() => new Map());
    const [cargando, setCargando] = useState(true);
    // Una lectura caída no es «Sin cortes hoy».
    const [noCargo, setNoCargo] = useState(false);
    const [movsNoCargo, setMovsNoCargo] = useState(false);
    const [faltanMovs, setFaltanMovs] = useState(false);
    // Las diferencias ya resueltas del período. Se piden con los cortes porque
    // lo que hay que HACER con ellas —anotarlas en el sistema— es trabajo
    // pendiente que la pantalla tiene que anunciar, no algo que se descubra
    // abriendo corte por corte.
    const [difs, setDifs] = useState(VACIO);
    // Sin esta lectura no se sabe qué falta anotar: se dice, no se calla.
    const [difsNoCargo, setDifsNoCargo] = useState(false);
    const [asentando, setAsentando] = useState(false);

    // El detalle: qué corte está abierto y con qué modo. Lo que se PINTA
    // mientras el panel sale lo resuelve el propio modal.
    const [abierto, setAbierto] = useState(null);           // id del corte
    const [modoInicial, setModoInicial] = useState(null);

    const [pagina, setPagina] = useState(1);
    const [porPagina, setPorPagina] = useState(50);

    // La pestaña vive en la DIRECCIÓN y no en `useState`: la sesión de sala se
    // cierra sola a los 5 minutos y el service worker recarga al publicar, así
    // que una pestaña en memoria devuelve a «Cortes» sin decir nada — y eso no
    // se reporta como un defecto, se reporta como «la pantalla se movió sola».
    /* Sólo las pestañas cuyo módulo se tiene. Quien únicamente ve los cortes
     * —Contabilidad— no ve «Hoy», y quien sólo opera la caja no ve las otras
     * dos. Se filtra ACÁ y no dentro de cada cuerpo porque `usePestanaEnUrl`
     * necesita la lista visible: sin eso, un `?tab=hoy` en la dirección abriría
     * una pestaña vacía en vez de caer en la primera que sí existe. */
    const pestanasVisibles = useMemo(
        () => PESTANAS.filter((p) => hasPermission(p.modulo, 'can_view')),
        [hasPermission],
    );
    // El defecto es «Hoy» para quien opera: la sala entra a trabajar, no a
    // mirar el historial. Sin `caja_vales` cae en la primera que quede.
    const [pestana, setPestana] = usePestanaEnUrl(
        pestanasVisibles,
        hasPermission('caja_vales', 'can_view') ? 'hoy' : 'cortes',
    );
    const enHoy         = pestana === 'hoy';
    const enMovimientos = pestana === 'movimientos';
    const enDiferencias = pestana === 'diferencias';
    const [filtroDif, setFiltroDif] = useState('PENDIENTES');
    const [signoDif, setSignoDif] = useState('falta');
    // El mes abre en el ACTUAL. Los faltantes sin resolver de otros meses
    // entran igual (`diaEnMes`): «siempre se muestran todas» (usuario).
    const [mesDif, setMesDif] = useState(() => hoySV().slice(0, 7));
    const [paginaDif, setPaginaDif] = useState(1);
    const [porPaginaDif, setPorPaginaDif] = useState(30);
    const {
        dias: diasDif, resoluciones: resolucionesDif, cargando: cargandoDif,
        error: errorDif, recargar: recargarDif,
    } = useDiasConDiferencia({ activo: enDiferencias, hasta: hoySV() });
    // Las fichas de caja acompañan a los CORTES: ahí es donde se pregunta de
    // quién es el corte que se está leyendo.
    const enCortes      = pestana === 'cortes';

    const [movs, setMovs] = useState(VACIO);
    const [historial, setHistorial] = useState(VACIO);
    /* Los cobros de crédito del período, y quién los cobró. El nombre va aparte
     * porque la tabla guarda la FICHA (`employees.id`) y no el nombre: pintarlo
     * exige resolverlo, y es el mismo `fetchPersonas` que ya resuelve quién
     * firmó cada corte. */
    const [cobros, setCobros] = useState(VACIO);
    const [cobraron, setCobraron] = useState(() => new Map());
    /* Las salidas de bolsa del período, su catálogo de motivos y quién las
     * hizo. El catálogo sale de la TABLA y no de una lista escrita acá: un
     * motivo nuevo aparecería en la base y no en la pantalla. */
    const [salidasDeBolsa, setSalidasDeBolsa] = useState(VACIO);
    const [tiposDeSalida, setTiposDeSalida] = useState(VACIO);
    const [sacaron, setSacaron] = useState(() => new Map());
    /* Lo que el portal anotó en la caja: el concepto entero, la boleta, quién y
     * a qué hora. Va por sala + número de la caja, que es como lo trae la
     * captura. */
    const [anotados, setAnotados] = useState(VACIO);

    // El catálogo de motivos, una sola vez: es una tabla chica y no cambia
    // dentro de la sesión.
    useEffect(() => {
        if (!puedeVerBolsas) return undefined;
        let vivo = true;
        fetchTiposDeSalida().then((t) => { if (vivo) setTiposDeSalida(t || VACIO); });
        return () => { vivo = false; };
    }, [puedeVerBolsas]);
    const [cargandoMovs, setCargandoMovs] = useState(false);
    const [tipoMov, setTipoMov] = useState('TODOS');
    const [estadoMov, setEstadoMov] = useState('TODOS');

    /* Las aperturas ya no son una pestaña con filtros propios: son las fichas de
     * arriba de los cortes, y una ficha no se recorta — se mira. Los dos
     * desplegables que tenía (estado y quién) se fueron con la pestaña; lo que
     * decían está en la banda de color y en el avatar de cada ficha. */
    const [aperturas, setAperturas] = useState(VACIO);
    const [ventasPorPago, setVentasPorPago] = useState(VACIO);
    /* Las piezas del cajón de cada sala y día: lo vendido en efectivo, los
     * ingresos, los vales y lo que ya se guardó en bolsas. Va aparte de
     * `ventasPorPago` porque contesta otra pregunta —cuántos billetes hay, no
     * cuánto se vendió— y porque su fuente es otra: la cuenta la hace la base
     * con el mismo canónico que usa Mi caja. */
    const [piezasDelCajon, setPiezasDelCajon] = useState(VACIO);
    const [cajasSinLeer, setCajasSinLeer] = useState(false);
    const [entradas, setEntradas] = useState(VACIO);
    const [pudeAsistencia, setPudeAsistencia] = useState(true);
    const [cargandoAper, setCargandoAper] = useState(false);

    /* En «Hoy» no se piden ni los cortes ni sus diferencias: esa pestaña es la
     * caja de UNA sala y trae lo suyo por su cuenta. Pedirlos igual sería
     * bajar el período entero de las seis salas para no mirarlo. */
    const cargar = useCallback(async () => {
        // «Diferencias» trae lo suyo —todo el historial, no el período— con
        // `useDiasConDiferencia`.
        if (enHoy || enDiferencias) { setCargando(false); return; }
        setCargando(true);
        const filas = await fetchCortes({ desde, hasta });
        setNoCargo(filas === null);
        setCortes(filas || VACIO);
        setCargando(false);
        // Quién firmó cada decisión. Se pide aparte y después: la tarjeta se
        // pinta con o sin la cara, y esperar a las fotos para mostrar los
        // cortes retrasaría lo único que la pantalla tiene que hacer.
        const autores = await fetchPersonas((filas || []).map((c) => c.resuelto_por));
        setPersonas(new Map(autores.map((p) => [p.id, p])));
        const leidas = await leerDiferencias({ desde, hasta });
        setDifsNoCargo(!!leidas.error);
        setDifs(leidas.error ? VACIO : leidas.filas);
    }, [desde, hasta, enHoy, enDiferencias]);

    useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial + al cambiar el rango

    // Los movimientos se piden SÓLO con la pestaña abierta: son ~130 por día
    // entre las seis salas y no aportan nada a la lista de cortes, así que
    // traerlos siempre sería pagar un mes de filas para no mirarlas.
    const cargarMovs = useCallback(async () => {
        if (!enMovimientos) return;
        setCargandoMovs(true);
        const [filas, cambios, cobrados, salidas, delPortal] = await Promise.all([
            fetchMovimientosDeCaja({ desde, hasta, branchId: sala || null }),
            fetchHistorialDeMovimientos({ desde, hasta, branchId: sala || null }),
            fetchCobrosDelPortal({ desde, hasta, branchId: sala || null }),
            /* Sin el permiso de bolsas la policy devuelve cero filas y NO un
             * error, así que pedirlas igual haría que «no salió dinero de
             * ninguna bolsa» y «no lo puedo ver» se leyeran idénticas. Se
             * pregunta antes, y el componente lo dice en pantalla. */
            puedeVerBolsas
                ? fetchSalidasDeBolsaDelRango({ desde, hasta, branchId: sala || null })
                : Promise.resolve(VACIO),
            fetchAnotadosDelPortal({ desde, hasta, branchId: sala || null }),
        ]);
        setMovsNoCargo(filas === null);
        // Con una de las cuatro caída, la lista vacía no prueba que no hubo nada.
        setFaltanMovs([filas, cobrados, salidas, delPortal].includes(null));
        setMovs(filas || VACIO);
        setAnotados(delPortal || VACIO);
        setHistorial(cambios || VACIO);
        setCobros(cobrados || VACIO);
        setSalidasDeBolsa(salidas || VACIO);
        setCargandoMovs(false);
        // Después de pintar: la lista se lee con o sin la cara, y esperar a las
        // fotos retrasaría lo único que la pestaña tiene que hacer.
        const quienes = await fetchPersonas([
            ...(cobrados || []).map((c) => c.abonado_por),
            ...(salidas || []).map((o) => o.registrado_por),
            ...(delPortal || []).map((a) => a.registrado_por),
        ]);
        const porId = new Map((quienes || []).map((q) => [q.id, q]));
        setCobraron(porId);
        setSacaron(porId);
    }, [enMovimientos, desde, hasta, sala, puedeVerBolsas]);

    useEffect(() => { cargarMovs(); }, [cargarMovs]); // eslint-disable-line react-hooks/set-state-in-effect -- al abrir la pestaña y al cambiar sala o rango

    // Las aperturas y las marcaciones con las que se cruzan. La asistencia va
    // aparte y sin `branchId`: se cruza por PERSONA, y una persona puede haber
    // marcado en otra sala —cubrir un turno ajeno es normal— así que acotarla
    // por sala haría aparecer un «no marcó» que no es cierto.
    const cargarAper = useCallback(async () => {
        if (!enCortes) return;
        setCargandoAper(true);
        const [filas, asistencia, porPago, piezas] = await Promise.all([
            fetchAperturas({ desde, hasta, branchId: sala || null }),
            fetchEntradasParaCruce({ desde, hasta }),
            // Lo vendido por forma de pago, para que la ficha diga cuánto de eso
            // entró al CAJÓN. Su RPC ya se acota por el alcance de `cortes_caja`,
            // así que una sala recibe la suya y nada más. Va sin `branchId`
            // porque el RPC no lo acepta: se cruza por clave abajo.
            fetchVentasPorPago({ desde, hasta }),
            // Y los billetes que deberían estar en la gaveta, que NO son lo
            // vendido en efectivo: le faltan los ingresos y le sobran los vales.
            fetchPiezasDelCajon({ desde, hasta, branchId: sala || null }),
        ]);
        setCajasSinLeer([filas, porPago, piezas].includes(null));
        setAperturas(filas || VACIO);
        setEntradas(asistencia.filas || VACIO);
        setPudeAsistencia(asistencia.pude);
        setVentasPorPago(porPago || VACIO);
        setPiezasDelCajon(piezas || VACIO);
        setCargandoAper(false);
    }, [enCortes, desde, hasta, sala]);

    useEffect(() => { cargarAper(); }, [cargarAper]); // eslint-disable-line react-hooks/set-state-in-effect -- al abrir la pestaña y al cambiar sala o rango


    const nombreSala = useMemo(() => {
        const m = {};
        for (const b of branches) m[b.id] = b.name;
        return m;
    }, [branches]);

    // La escritura (bitácora y avisos incluidos) es la misma para las cuatro
    // pantallas que resuelven un corte. Ver `useResolverCorte`.
    const { resolver, ocupadoId, dialogoDeEntrega } = useResolverCorte({ nombreSala, origen: 'modulo' });

    // El tramo se calcula POR SALA Y POR DÍA — el porqué está en
    // `conTramoPorSalaYDia`, que es el mismo cálculo que usa el Inicio.
    const conTramoTodos = useMemo(() => {
        const out = conTramoPorSalaYDia(cortes);
        out.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))
            || String(b.hora).localeCompare(String(a.hora)));
        return out;
    }, [cortes]);

    // El carril describe el PERÍODO y la sucursal elegida, no lo que las otras
    // ranuras recortan: son recortes de este mismo conjunto, así que si el
    // carril los siguiera, «Sin confirmar» diría 23 y al aplicarlo diría 23 otra
    // vez, con las otras tres en cero. Y como cada tarjeta ES el atajo de su
    // filtro, un número que cambia al apretarlo no se podría volver a apretar.
    const resumen = useMemo(
        () => resumenDeCortes(sala
            ? conTramoTodos.filter((c) => String(c.branch_id) === String(sala))
            : conTramoTodos),
        [conTramoTodos, sala],
    );

    // `MovimientosDeCaja` pide un Map y no el objeto de arriba: adentro se
    // consulta por fila y por token de búsqueda, y un `Map` no confunde un
    // `branch_id` con una propiedad heredada del prototipo.
    const salasMap = useMemo(() => new Map(branches.map((b) => [b.id, b.name])), [branches]);

    // Las cuatro cifras de «Movimientos», con la misma regla que las de arriba:
    // describen el PERÍODO y la sala elegida, no lo que las otras ranuras
    // recortan. Dos son dinero y dos son hallazgos.
    //
    // Los desaparecidos NO suman a las dos primeras: un movimiento que ya no
    // está tampoco está en la caja, y meterlo en el total daría una suma que no
    // coincide con ningún tiquete. Se cuentan en su propia tarjeta, que es
    // exactamente lo que hay que mirar.
    const resumenMovs = useMemo(() => {
        const editados = new Set(historial
            .filter((h) => h.cambio === 'EDITADO')
            .map((h) => `${h.branch_id}:${h.erp_movimiento_id}`));
        let entradas = 0, salidas = 0, tocados = 0, idos = 0;
        for (const m of movs) {
            if (m.desaparecido_at) { idos++; continue; }
            if (editados.has(`${m.branch_id}:${m.erp_movimiento_id}`)) tocados++;
            if (m.tipo === 'ENTRADA') entradas += Number(m.monto) || 0;
            else salidas += Number(m.monto) || 0;
        }
        return { entradas, salidas, tocados, idos };
    }, [movs, historial]);

    const METRICAS_MOV = useMemo(() => [
        { clave: 'entradas', filtro: 'tipo',   valor: 'ENTRADA',       icon: ArrowDownLeft, label: 'Entró',          valor_txt: formatMoney(resumenMovs.entradas), iconBg: 'bg-success/10', iconCls: 'text-success-text', valueCls: 'text-success-text' },
        { clave: 'salidas',  filtro: 'tipo',   valor: 'SALIDA',        icon: ArrowUpRight,  label: 'Salió',          valor_txt: formatMoney(resumenMovs.salidas),  iconBg: 'bg-warning/10', iconCls: 'text-warning-text', valueCls: 'text-warning-text' },
        { clave: 'tocados',  filtro: 'estado', valor: 'EDITADOS',      icon: Pencil,        label: 'Se modificaron', valor_txt: resumenMovs.tocados,               iconBg: 'bg-brand/10',   iconCls: 'text-brand-text' },
        { clave: 'idos',     filtro: 'estado', valor: 'DESAPARECIDOS', icon: Trash2,        label: 'Ya no están',    valor_txt: resumenMovs.idos,                  iconBg: 'bg-danger/10',  iconCls: 'text-danger-text',  valueCls: resumenMovs.idos ? 'text-danger-text' : undefined },
    ], [resumenMovs]);

    const aplicarMetricaMov = useCallback((m) => {
        if (m.filtro === 'tipo') setTipoMov((v) => (v === m.valor ? 'TODOS' : m.valor));
        else setEstadoMov((v) => (v === m.valor ? 'TODOS' : m.valor));
    }, []);

    // Lo que falta anotar en el sistema. Sigue a la ranura de sala porque el
    // movimiento se hace POR sala: al mirar una sola, el aviso tiene que hablar
    // de esa y no del total de las seis. Las justificadas quedan fuera — no
    // mueven dinero, así que no hay nada que anotar allá.
    //
    // Desde el 2026-09-25 un faltante sin causa no se anota entero: se anotan
    // sus ABONOS, cada uno el día que entró el dinero (`pendientesDeRegistrar`).
    // En «Diferencias» la lista sale de todo el historial, no del período.
    const sinAsentar = useMemo(
        () => pendientesDeRegistrar(enDiferencias ? resolucionesDif : difs, { sala }),
        [difs, resolucionesDif, enDiferencias, sala],
    );

    // Los días de «Diferencias» con la sala, el estado y la búsqueda puestos.
    // Se busca por sala, fecha, monto y por quién responde.
    const diasDelRecorte = useMemo(() => porSigno(diasDif, signoDif).filter((d) => {
        if (sala && String(d.branch_id) !== String(sala)) return false;
        return tokenMatch(busqueda,
            nombreSala[d.branch_id], d.fecha, String(d.neto),
            ...d.cortes.flatMap((c) => [
                String(c.tramo), c.empleado_texto,
                ...resolucionesDe(c).flatMap((r) => [r.causa, ...(r.personas || []).map((p) => p.nombre)]),
            ]));
    }), [diasDif, signoDif, sala, busqueda, nombreSala]);
    // El carril cuenta lo del MES (con los faltantes sin resolver de antes):
    // es lo que la lista de abajo puede mostrar.
    const diasDelMes = useMemo(() => diasDelRecorte.filter((d) => diaEnMes(d, mesDif)), [diasDelRecorte, mesDif]);
    const resumenDif = useMemo(() => resumenDeDias(diasDelMes), [diasDelMes]);
    const diasVisibles = useMemo(
        () => ordenarDias(diasDelMes.filter((d) => diaEnFiltro(d, filtroDif))),
        [diasDelMes, filtroDif],
    );
    const opcionesMes = useMemo(() => {
        const meses = mesesDeLosDias(diasDif);
        const actual = hoySV().slice(0, 7);
        if (!meses.includes(actual)) meses.unshift(actual);
        return [
            ...meses.map((m) => ({ value: m, label: rotuloDeMes(m) })),
            { value: 'TODOS', label: 'Todos los meses' },
        ];
    }, [diasDif]);
    const totalPaginasDif = Math.max(1, Math.ceil(diasVisibles.length / porPaginaDif));
    const paginaDifActual = Math.min(paginaDif, totalPaginasDif);
    const diasDeLaPagina = useMemo(
        () => diasVisibles.slice((paginaDifActual - 1) * porPaginaDif, paginaDifActual * porPaginaDif),
        [diasVisibles, paginaDifActual, porPaginaDif],
    );

    // El filtro es del núcleo (`filtrarCortes`): la lista de la app deja pasar
    // los mismos. Por qué la X y la Z no entran con un filtro puesto, y por qué
    // se busca por quien CORTÓ, está escrito allá.
    const filtrados = useMemo(
        () => filtrarCortes(conTramoTodos, { sala, estado, diferencia, busqueda, nombreSala }),
        [conTramoTodos, estado, diferencia, busqueda, sala, nombreSala],
    );

    const totalPaginas = Math.max(1, Math.ceil(filtrados.length / porPagina));
    const pagActual = Math.min(pagina, totalPaginas);
    const enPagina = useMemo(
        () => filtrados.slice((pagActual - 1) * porPagina, pagActual * porPagina),
        [filtrados, pagActual, porPagina],
    );


    // Agrupar por día y, dentro del día, POR SALA. Los cortes de una sala son
    // una serie —cada uno se mide contra el anterior—, así que intercalarlos
    // con los de otra sala obliga a reconstruir mentalmente cuál sigue a cuál.
    // Cada sala queda entonces en su propia rejilla, que además aprovecha el
    // ancho: en escritorio entran tres tarjetas por renglón donde antes iba
    // una fila.
    const porDia = useMemo(() => {
        const dias_ = new Map();
        for (const c of enPagina) {
            if (!dias_.has(c.fecha)) dias_.set(c.fecha, new Map());
            const salas = dias_.get(c.fecha);
            if (!salas.has(c.branch_id)) salas.set(c.branch_id, []);
            salas.get(c.branch_id).push(c);
        }
        return [...dias_.entries()].map(([fecha, salas]) => {
            const grupos = [...salas.entries()]
                .map(([branchId, lista]) => ({
                    branchId,
                    nombre: nombreSala[branchId] || `Sucursal ${branchId}`,
                    lista,
                    conDiferencia: lista.filter((c) => c.tipo === 'C' && severidad(c.tramo) !== 'ok').length,
                }))
                .sort((a, b) => ordenDeSala(a.branchId) - ordenDeSala(b.branchId));
            return {
                fecha,
                grupos,
                total: grupos.reduce((n, g) => n + g.lista.length, 0),
                conDiferencia: grupos.reduce((n, g) => n + g.conDiferencia, 0),
            };
        });
    }, [enPagina, nombreSala]);

    const corteAbierto = useMemo(
        () => (abierto == null ? null : conTramoTodos.find((c) => c.id === abierto) || null),
        [abierto, conTramoTodos],
    );

    const abrirDetalle = useCallback((corte, modo) => {
        setModoInicial(modo || null);
        setAbierto(corte.id);
    }, []);

    const cerrarDetalle = useCallback(() => { setAbierto(null); setModoInicial(null); }, []);

    // El camino de un clic: sólo para los que cuadran al centavo. La decisión
    // de cuándo se usa vive en `TarjetaCorte`, para que el Inicio y el módulo
    // no puedan discrepar; la escritura, en `useResolverCorte`, por lo mismo.
    const confirmarRapido = useCallback(async (corte) => {
        if (await resolver(corte, 'CONFIRMADO')) cargar();
    }, [resolver, cargar]);

    /* ── Las sucursales que ofrece el filtro ───────────────────────────────
     *
     * Salían de los CORTES del período, así que un día sin cortes dejaba el
     * desplegable en «Sin resultados» con las seis fichas de caja pintadas
     * justo debajo (reportado el 2026-09-04). Y el control que quedaba inútil
     * era justamente el que sirve para ir a mirar a otro lado: es la misma
     * familia que un selector que se esconde con una sola opción y deja sin
     * salida.
     *
     * Las opciones de un filtro contestan «¿por qué puedo filtrar?», y ésa es
     * una pregunta sobre el portal, no sobre las filas que hoy cargaron.
     *
     * Se acota por el ALCANCE, no por lo cargado: quien mira una sola sala no
     * tiene por qué ver las otras cinco en una lista donde elegirlas no
     * devuelve nada. Misma regla que ya aplica Cuentas por cobrar.
     *
     * Mientras la lista no llega —o si no se pudo leer, que `null` distingue de
     * «ninguna»— se cae a lo que la vista ya sabe: las salas presentes en los
     * cortes O en las aperturas. Con eso el caso reportado ya sale bien, porque
     * las aperturas estaban ahí; la lista estable es lo que además cubre el día
     * en que no haya ni una cosa ni la otra. */
    const [salasConCaja, setSalasConCaja] = useState(null);
    useEffect(() => {
        let vivo = true;
        fetchSalasQueTienenCaja().then((ids) => { if (vivo) setSalasConCaja(ids); });
        return () => { vivo = false; };
    }, []);

    const salaOptions = useMemo(() => {
        const miSala = user?.branchId ?? user?.branch_id ?? null;
        const puedeVerTodas = getScope('cortes_caja') === 'ALL';
        const conCaja = salasConCaja?.length
            ? new Set(salasConCaja.map(String))
            : new Set([
                ...cortes.map((c) => String(c.branch_id)),
                ...aperturas.map((a) => String(a.branch_id)),
            ]);
        return branches
            .filter((b) => conCaja.has(String(b.id)))
            .filter((b) => puedeVerTodas || String(b.id) === String(miSala))
            .map((b) => ({ value: String(b.id), label: b.name }));
    }, [branches, cortes, aperturas, salasConCaja, getScope, user]);

    /* Saly, ayuda en pantalla (2026-11-04). Sólo en la pestaña «Cortes»: «Hoy»
     * es Mi caja y se anota sola. Lo que lee es lo que la página MUESTRA, en
     * datos cortos —no la tabla entera—, porque cada carácter que viaja a la
     * IA se paga. El aviso del faltante sale de los mismos números de la
     * tarjeta (`diferenciaDelCorte`) y no cuesta nada: sólo el más reciente
     * sin confirmar, para no llenar la burbuja. */
    const salyCortes = useMemo(() => enPagina
        .filter((c) => c.tipo !== 'X')
        .slice(0, 25)
        .map((c) => {
            const d = diferenciaDelCorte(c);
            return { id: c.id, branch_id: c.branch_id, sala: nombreSala[c.branch_id] || `Sucursal ${c.branch_id}`,
                fecha: c.fecha, hora: String(c.hora || '').slice(0, 5), tipo: c.tipo, estado: c.estado,
                contado: Number(c.total_declarado) || 0, esperado: d.esperado, diferencia: d.valor,
                severidad: severidad(c.tramo) };
        }), [enPagina, nombreSala]);
    const avisoFaltante = useMemo(() => {
        const c = salyCortes.find((x) => x.estado === 'PENDIENTE' && x.severidad === 'falta' && x.diferencia != null);
        return c ? avisoDeFaltante(c) : null;
    }, [salyCortes]);
    useSalyEnPantalla({
        modulo: enCortes ? 'cortes_caja' : null,
        titulo: 'Cortes de caja',
        leer: () => ({ periodo, sala: sala ? nombreSala[sala] : 'todas', estado, diferencia,
            total_filtrados: filtrados.length, cortes: salyCortes }),
        filtros: {
            estado: { rotulo: 'Estado', valor: estado, opciones: ESTADOS, poner: (v) => { setEstado(v); setPagina(1); } },
            diferencia: { rotulo: 'Diferencia', valor: diferencia, opciones: DIFERENCIAS, poner: (v) => { setDiferencia(v); setPagina(1); } },
            ...(alcanceTodas ? { sala: { rotulo: 'Sucursal', valor: sala, opciones: salaOptions, poner: (v) => { setSala(v); setPagina(1); } } } : {}),
        },
        avisos: [avisoFaltante],
    });

    const HOY = `${hoySV()}|${hoySV()}`;
    const verPeriodo = useCallback((v) => {
        setPeriodo(v || `${hoySV()}|${hoySV()}`);
        setPagina(1);
    }, []);
    const periodoIntacto = periodo === HOY;

    // Las flechas corren el período por SU propia unidad: un día pasa al día
    // siguiente, un mes al mes siguiente, un año al año siguiente. La cuenta
    // vive en `PeriodPicker` —es quien define el formato `inicio|fin`— para que
    // quien lo escribe y quien lo corre no puedan discrepar.
    const { unidad } = granularidadDePeriodo(periodo);
    const correr = useCallback((dir) => verPeriodo(correrPeriodo(periodo, dir)),
        [periodo, verPeriodo]);

    // Las tarjetas del carril son el ATAJO de su ranura: apretar «Faltante»
    // aplica el mismo filtro que elegirlo en la píldora, y volver a apretarla lo
    // quita. Sin el segundo clic, una tarjeta que ya está aplicada es un botón
    // que no hace nada.
    const aplicarMetrica = useCallback((m) => {
        setPagina(1);
        if (m.filtro === 'estado') setEstado((v) => (v === m.valor ? 'TODOS' : m.valor));
        else setDiferencia((v) => (v === m.valor ? 'TODAS' : m.valor));
    }, []);
    const metricaActiva = (m) => (m.filtro === 'estado' ? estado : diferencia) === m.valor;

    const limpiar = () => {
        setSala(''); setPeriodo(HOY); setFiltroDif('PENDIENTES'); setSignoDif('falta');
        setMesDif(hoySV().slice(0, 7)); setPaginaDif(1);
        setEstado('TODOS'); setDiferencia('TODAS');
        setTipoMov('TODOS'); setEstadoMov('TODOS');
        setBusqueda(''); setPagina(1);
    };


    // El buscador dice QUÉ se puede buscar, y eso cambia con la pestaña: en
    // movimientos no hay personas ni horas, y ofrecerlas sería prometer una
    // búsqueda que devuelve vacío sin explicar por qué.
    const filtersContent = (
        <ViewTabBar
            tabs={PESTANAS}
            activeTab={pestana}
            onTabChange={setPestana}
            searchValue={busqueda}
            onSearchChange={(v) => { setBusqueda(v); setPagina(1); }}
            // En «Hoy» no hay nada que buscar: es un turno, no una lista.
            showSearch={!enHoy}
            placeholder={enMovimientos
                ? 'Buscar por concepto, cliente, folio, sucursal o monto…'
                : enDiferencias
                    ? 'Buscar por sucursal, fecha, responsable o monto…'
                    : 'Buscar por sucursal, persona, hora o monto…'}
        />
    );

    return (
        <GlassViewLayout icon={Wallet}
            /* La sala va en el TÍTULO y no en un rótulo dentro del cuerpo: ahí
               quedaba debajo del carril y se leía tapado. Y hace falta —operar
               la caja equivocada no se deshace—, porque con una sola sucursal
               la ranura de la píldora ni siquiera se dibuja. */
            title={`Efectivo${nombreSala[sala] ? ` · ${nombreSala[sala]}` : ''}`}
            filtersContent={filtersContent}>
            {/* «Hoy» trae su propio cuerpo entero —carril, píldora con las
                acciones, paneles y diálogos—, así que se dibuja SOLA y no
                dentro del andamio de abajo, que es el de las dos listas. */}
            {enHoy && (
                <Suspense fallback={<div className="p-4 md:p-6"><LoadingState label="Abriendo la caja" /></div>}>
                    <MiCajaView comoPestana />
                </Suspense>
            )}

            {!enHoy && (
            <div className="p-4 md:p-6 space-y-6">

                {/* El carril y la píldora comparten UNA fila (§17.0): las dos
                    mitades —`lg:flex-row` acá y `flex-1` en el carril— son
                    obligatorias, porque `useMedidaFila` busca el carril en el
                    abuelo de la píldora y le descuenta 314px lo tenga al lado o
                    no. En renglones separados no falla: roba ancho en silencio. */}
                <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                    {/* Cuatro números fijos del período, y cada uno es el ATAJO
                        de su ranura (§17.0). El carril del efectivo se fue con
                        Bolsas a `/bolsas`: describía otro circuito y compartir
                        fila obligaba a que la misma tira de tarjetas cambiara de
                        tema según la pestaña. */}
                    {/* Cuatro tarjetas en las dos pestañas, y en las dos cada
                        una es el atajo de su ranura. Las de movimientos no son
                        las mismas cuatro con otro número: son otras preguntas
                        —cuánto entró, cuánto salió, a cuántos los tocaron—, que
                        es justamente por qué esto es una sección y no un
                        recorte. */}
                    <CarrilCards className="flex-1"
                        ariaLabel={enMovimientos
                            ? 'Resumen de los movimientos del período'
                            : enDiferencias
                                ? 'Resumen de los días con diferencia'
                                : 'Resumen de los cortes del período'}
                        fallo={enMovimientos ? movsNoCargo : enDiferencias ? errorDif : noCargo}>
                        {enDiferencias
                            ? METRICAS_DIF[signoDif].map((m) => (
                                <StatCard key={m.clave} icon={m.icon} iconBg={m.iconBg} iconCls={m.iconCls}
                                    label={m.label} sub={m.sub}
                                    value={m.dinero ? formatMoney(resumenDif[m.dinero]) : resumenDif[m.clave]}
                                    valueCls={m.valueCls}
                                    active={filtroDif === m.clave}
                                    onClick={() => { setPaginaDif(1); setFiltroDif((v) => (v === m.clave ? FILTRO_INICIAL[signoDif] : m.clave)); }}
                                    loading={cargandoDif} />
                            ))
                            : enMovimientos
                            ? METRICAS_MOV.map((m) => (
                                <StatCard key={m.clave} icon={m.icon} iconBg={m.iconBg} iconCls={m.iconCls}
                                    label={m.label} value={m.valor_txt} valueCls={m.valueCls}
                                    active={(m.filtro === 'tipo' ? tipoMov : estadoMov) === m.valor}
                                    onClick={() => aplicarMetricaMov(m)}
                                    loading={cargandoMovs} />
                            ))
                            : METRICAS.map((m) => (
                                <StatCard key={m.clave} icon={m.icon} iconBg={m.iconBg} iconCls={m.iconCls}
                                    label={m.label} value={resumen[m.clave]} valueCls={m.valueCls}
                                    active={metricaActiva(m)} onClick={() => aplicarMetrica(m)}
                                    loading={cargando} />
                            ))}
                    </CarrilCards>

                    {/* El orden de las ranuras es el de §17: ámbito → entidad →
                        tiempo → estado. `MAX_RANURAS` son 3, así que la cuarta
                        vive tras el `···` — y una ranura APLICADA nunca se
                        esconde, que es lo que hace que el cupo no rompa la
                        promesa de «el lugar único donde mirar qué se filtra». */}
                    <div className="flex justify-end min-w-0">
                        <FilterBar onClear={limpiar}
                            activeCount={enDiferencias ? [sala, signoDif !== 'falta', mesDif !== hoySV().slice(0, 7)].filter(Boolean).length : [sala, !periodoIntacto,
                                enMovimientos ? tipoMov !== 'TODOS' : estado !== 'TODOS',
                                // En movimientos no hay cuarta ranura: el recorte
                                // por estado lo aplican las tarjetas. Contarlo acá
                                // anunciaría un filtro que la píldora no puede
                                // mostrar ni quitar.
                                !enMovimientos && diferencia !== 'TODAS',
                            ].filter(Boolean).length}>
                            {/* La ranura de sucursal SÓLO con alcance ALL. Con
                                BRANCH la policy de `cortes_caja` ya devuelve
                                únicamente la sala propia, así que el selector
                                ofrecería elegir entre una — y prometería un
                                alcance que no existe. Es el mismo criterio que
                                `facturas_sala`, `meta_sala` y el widget de
                                cortes en el Inicio. */}
                            {alcanceTodas && (
                                <FilterBar.Section active={!!sala} onClear={() => setSala('')} label="sucursal">
                                    <FilterBar.Sucursal value={sala} onChange={(v) => { setSala(v); setPagina(1); }} options={salaOptions} />
                                </FilterBar.Section>
                            )}

                            {/* `PeriodStepper` con el `PeriodPicker` de rótulo:
                                es la ranura `children` del canónico, que existe
                                justamente para cuando el centro no es texto sino
                                un control que se abre. Tocar «Hoy» abre el panel;
                                las flechas corren el período por su unidad. */}
                            {/* «Diferencias» no sigue al período: lo pendiente
                                se ve siempre. Su ranura es el estado del día. */}
                            {/* Select y no segmentado (usuario): `umbral={2}`
                                lo fuerza aunque sean tres opciones. */}
                            {enDiferencias ? (<>
                                <FilterBar.Section active={signoDif !== 'falta'} onClear={() => { setSignoDif('falta'); setFiltroDif('PENDIENTES'); }} label="tipo">
                                    <FilterBar.Opciones
                                        label="Tipo" icon={Scale}
                                        value={signoDif} onChange={(v) => { setSignoDif(v || 'falta'); setFiltroDif(FILTRO_INICIAL[v || 'falta']); setPaginaDif(1); }}
                                        options={SIGNOS_DIF} umbral={2} ancho="150px"
                                    />
                                </FilterBar.Section>
                                <FilterBar.Section active={mesDif !== hoySV().slice(0, 7)} onClear={() => { setMesDif(hoySV().slice(0, 7)); setPaginaDif(1); }} label="mes">
                                    <FilterBar.Opciones
                                        label="Mes" icon={CalendarDays}
                                        value={mesDif} onChange={(v) => { setMesDif(v || hoySV().slice(0, 7)); setPaginaDif(1); }}
                                        options={opcionesMes} umbral={1} ancho="170px"
                                    />
                                </FilterBar.Section>
                            </>) : (<>
                            <FilterBar.Section active={!periodoIntacto} onClear={() => verPeriodo(null)}
                                label="fecha">
                                <PeriodStepper
                                    unit={unidad}
                                    onPrev={() => correr(-1)}
                                    onNext={() => correr(1)}
                                    nextDisabled={periodoAlcanzaHoy(periodo)}
                                >
                                    <PeriodPicker value={periodo} onChange={verPeriodo} placeholder="Período…" />
                                </PeriodStepper>
                            </FilterBar.Section>

                            {/* Las ranuras de la derecha son las de la PESTAÑA.
                                Sucursal y período se quedan porque significan lo
                                mismo en las dos; el estado de un corte no
                                significa nada sobre un vale. Movimientos tiene
                                UNA sola —el tipo—: su recorte por estado vive en
                                las tarjetas del carril. */}
                            {enMovimientos ? (
                                <FilterBar.Section active={tipoMov !== 'TODOS'} onClear={() => setTipoMov('TODOS')} label="tipo">
                                    <FilterBar.Opciones
                                        label="Tipo" icon={ArrowDownLeft}
                                        value={tipoMov} onChange={(v) => setTipoMov(v || 'TODOS')}
                                        options={TIPOS_MOV} umbral={2} ancho="150px"
                                    />
                                </FilterBar.Section>
                            ) : (
                                <>
                                    <FilterBar.Section active={estado !== 'TODOS'} onClear={() => setEstado('TODOS')} label="estado">
                                        <FilterBar.Opciones
                                            label="Estado" icon={CheckCircle2}
                                            value={estado} onChange={(v) => { setEstado(v || 'TODOS'); setPagina(1); }}
                                            options={ESTADOS} ancho="165px"
                                        />
                                    </FilterBar.Section>

                                    <FilterBar.Section active={diferencia !== 'TODAS'} onClear={() => setDiferencia('TODAS')} label="diferencia">
                                        <FilterBar.Opciones
                                            label="Diferencia" icon={Scale}
                                            value={diferencia} onChange={(v) => { setDiferencia(v || 'TODAS'); setPagina(1); }}
                                            options={DIFERENCIAS} ancho="165px"
                                        />
                                    </FilterBar.Section>
                                </>
                            )}
                            </>)}
                        </FilterBar>
                    </div>
                </div>

                {/* El trabajo que queda después de resolver una diferencia: el
                    movimiento en el sistema. Va como aviso y no como pestaña
                    porque no es otra sección de la pantalla —son los mismos
                    cortes— sino algo pendiente de hacer, y esconderlo detrás de
                    un recorte sería no anunciarlo. */}
                {/* Las fichas de caja van ARRIBA de los cortes y debajo de la
                    píldora: contestan «¿de quién es este corte?», que es la
                    pregunta que se hace al leer la lista de abajo. */}
                {enCortes && !cargandoAper && cajasSinLeer && (
                    <Notice variant="danger" action={<Button variant="secondary" size="sm" onClick={cargarAper}>Volver a intentar</Button>}>
                        No se pudo leer todo lo de las cajas de estos días.
                    </Notice>
                )}
                {enCortes && (
                    <FichasDeCaja
                        aperturas={aperturas}
                        entradas={entradas}
                        pudeLeerAsistencia={pudeAsistencia}
                        salas={salasMap}
                        cargando={cargandoAper}
                        ventas={ventasPorPago}
                        piezas={piezasDelCajon}
                    />
                )}

                {enMovimientos && (
                    <Suspense fallback={<LoadingState />}>
                        <MovimientosDeCaja
                            movimientos={movs}
                            fallo={faltanMovs}
                            historial={historial}
                            // Los cortes del período, para dibujar la línea contra la
                            // que se mide cada movimiento. Ya están cargados.
                            cortes={cortes}
                            // Los cobros de crédito del portal: la mitad del dinero
                            // que el sistema de la caja no sabe nombrar.
                            cobros={cobros}
                            cobraron={cobraron}
                            // Las salidas pagadas con una bolsa: la tercera forma en
                            // que sale dinero de una sala.
                            salidasDeBolsa={salidasDeBolsa}
                            tiposDeSalida={tiposDeSalida}
                            sacaron={sacaron}
                            anotados={anotados}
                            anotaron={cobraron}
                            puedeVerBolsas={puedeVerBolsas}
                            salas={salasMap}
                            cargando={cargandoMovs}
                            busqueda={busqueda}
                            tipo={tipoMov}
                            estado={estadoMov}
                            onLimpiarBusqueda={() => setBusqueda('')}
                        />
                    </Suspense>
                )}

                {(enCortes || enDiferencias) && !(enDiferencias ? cargandoDif : cargando) && puedeResolverDif && sinAsentar.length > 0 && (
                    <Notice variant="warning" icon={Landmark}>
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                            <div className="min-w-0">
                                <span className="font-bold">
                                    {sinAsentar.length === 1
                                        ? '1 movimiento por anotar en la caja'
                                        : `${sinAsentar.length} movimientos por anotar en la caja`}
                                </span>
                                <span className="block mt-0.5 font-normal text-content-2">
                                    Dinero que ya entró o salió de la caja por una diferencia.
                                </span>
                            </div>
                            <Button variant="secondary" size="sm" onClick={() => setAsentando(true)}>
                                Anotar
                            </Button>
                        </div>
                    </Notice>
                )}

                {enCortes && !cargando && !noCargo && difsNoCargo && puedeResolverDif && (
                    <Notice variant="danger" bloque>
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                            <span>No se pudo leer lo que falta anotar en la caja.</span>
                            <Button variant="secondary" size="sm" onClick={cargar}>Volver a intentar</Button>
                        </div>
                    </Notice>
                )}

                {enDiferencias && (
                    <Suspense fallback={<LoadingState />}>
                        <DiasConDiferencia
                            dias={diasDeLaPagina}
                            diasParaFicha={diasDelRecorte}
                            cargando={cargandoDif}
                            error={errorDif}
                            nombreSala={nombreSala}
                            puedeResolver={puedeResolverDif}
                            busqueda={busqueda}
                            filtroActivo={filtroDif}
                            signo={signoDif}
                            onCambio={recargarDif}
                            onLimpiarBusqueda={() => setBusqueda('')}
                            onVerTodos={() => { setFiltroDif('TODOS'); setMesDif('TODOS'); setPaginaDif(1); }}
                        />
                    </Suspense>
                )}

                {enDiferencias && !cargandoDif && diasVisibles.length > porPaginaDif && (
                    <TablePagination
                        page={paginaDifActual}
                        totalPages={totalPaginasDif}
                        onPageChange={setPaginaDif}
                        pageSize={porPaginaDif}
                        onPageSizeChange={(v) => { setPorPaginaDif(Number(v)); setPaginaDif(1); }}
                        total={diasVisibles.length}
                        unit="días"
                    />
                )}

                {enCortes && cargando && <LoadingState label="Buscando los cortes" />}

                {/* Dos vacíos distintos (§34.2): el del filtro se arregla
                    borrándolo y el de verdad no. Y el de «Sin confirmar» vacío
                    es un vacío FELIZ (§34.3) — la sala quería que no hubiera
                    nada. Los tres llevan su salida (§18.1). */}
                {enCortes && !cargando && filtrados.length === 0 && (
                    noCargo ? <EmptyState compact fallo /> : busqueda ? (
                        <EmptyState
                            compact icon={Search} title="Sin resultados"
                            subtitle={`Ningún corte coincide con «${busqueda}».`}
                            action={<Button variant="secondary" onClick={() => { setBusqueda(''); setPagina(1); }}>Limpiar la búsqueda</Button>}
                        />
                    ) : estado === 'PENDIENTE' && cortes.length ? (
                        <EmptyState
                            compact icon={ShieldCheck} iconClass="text-success-text"
                            title="Todo confirmado"
                            subtitle="No queda ningún corte por revisar en estas fechas."
                            action={<Button variant="secondary" onClick={() => setEstado('TODOS')}>Ver todos</Button>}
                        />
                    ) : (
                        <EmptyState
                            compact icon={Wallet}
                            title={periodoIntacto ? 'Sin cortes hoy' : 'Sin cortes en estas fechas'}
                            subtitle="La vista arranca en el día de hoy. Amplía las fechas para ver más atrás."
                            action={<Button variant="secondary" icon={CalendarDays}
                                onClick={() => verPeriodo(`${sumarDias(hoySV(), -6)}|${hoySV()}`)}>
                                Ver los últimos 7 días
                            </Button>}
                        />
                    )
                )}

                {enCortes && !cargando && porDia.map((g) => (
                    <section key={g.fecha} className="space-y-3">
                        <div className="flex items-baseline justify-between gap-3 px-1">
                            <TituloDeSeccion nivel="tarjeta" className="capitalize">{rotularDia(g.fecha)}</TituloDeSeccion>
                            <span className="text-caption text-content-3">
                                {g.total} {g.total === 1 ? 'corte' : 'cortes'}
                                {g.conDiferencia > 0 && ` · ${g.conDiferencia} con diferencia`}
                            </span>
                        </div>

                        {g.grupos.map((s) => (
                            <div key={s.branchId} className="space-y-1.5">
                                <div className="flex items-baseline justify-between gap-3 px-1">
                                    <h4 className="text-caption font-black uppercase tracking-widest text-content-2">
                                        {s.nombre}
                                    </h4>
                                    {/* El conteo de la sala sólo cuando hay MÁS DE UNA
                                        en el día: con una sola, el del día es su
                                        suma sobre un único sumando, así que las
                                        dos líneas dicen exactamente lo mismo una
                                        debajo de la otra —«2 cortes · 1 con
                                        diferencia» dos veces—. Lo levantó el
                                        usuario mirando la pantalla con el filtro
                                        de sala puesto, que es el caso donde
                                        SIEMPRE hay un solo grupo. */}
                                    {g.grupos.length > 1 && (
                                        <span className="text-micro text-content-3">
                                            {s.lista.length} {s.lista.length === 1 ? 'corte' : 'cortes'}
                                            {s.conDiferencia > 0 && ` · ${s.conDiferencia} con diferencia`}
                                        </span>
                                    )}
                                </div>

                                <div className="grid gap-2 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                                    {s.lista.map((c) => (
                                        // El ancla con que Saly la señala al explicar un faltante.
                                        <div key={c.id} data-saly-ancla={`corte-${c.id}`} className="min-w-0">
                                        <TarjetaCorte
                                            corte={c}
                                            persona={personas.get(c.resuelto_por) || null}
                                            puedeResolver={puedeResolver}
                                            ocupado={ocupadoId === c.id}
                                            onAbrir={abrirDetalle}
                                            onConfirmar={confirmarRapido}
                                        />
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </section>
                ))}

                {enCortes && !cargando && filtrados.length > porPagina && (
                    <TablePagination
                        page={pagActual}
                        totalPages={totalPaginas}
                        onPageChange={setPagina}
                        pageSize={porPagina}
                        onPageSizeChange={(v) => { setPorPagina(Number(v)); setPagina(1); }}
                        total={filtrados.length}
                        unit="cortes"
                    />
                )}
            </div>
            )}

            <AsentarDiferencias
                abierto={asentando}
                diferencias={sinAsentar}
                nombreSala={nombreSala}
                onClose={() => setAsentando(false)}
                onHecho={enDiferencias ? recargarDif : cargar}
                noSeLeyo={enDiferencias ? !!errorDif : difsNoCargo}
            />

            <CorteDetalleModal
                corte={corteAbierto}
                nombreSala={nombreSala}
                modoInicial={modoInicial}
                onClose={cerrarDetalle}
                onResuelto={cargar}
                origen="modulo"
            />

            {/* La entrega de la caja al confirmar — ver `useResolverCorte`. */}
            {dialogoDeEntrega}
        </GlassViewLayout>
    );
};

export default CortesView;
