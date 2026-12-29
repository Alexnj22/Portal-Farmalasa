import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ArrowLeftRight, ArrowRight, Banknote, Building2, CalendarPlus, CheckCircle2, FileCheck, HandCoins, IdCard, Link2, MessageCircle, PackageCheck, PhoneCall, Plus, Send, ShoppingBag, Truck, Wallet, Wrench, XCircle } from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import FilaConAcciones from './FilaConAcciones';
import SearchInput from '../../components/common/SearchInput';
import LiquidSelect from '../../components/common/LiquidSelect';
import Notice from '../../components/common/Notice';
import SegmentedControl from '../../components/common/SegmentedControl';
import WidgetEncargos from './WidgetEncargos';
import Encabezado from './EncabezadoDeLista';
import TarjetaDeReserva from './TarjetaDeReserva';
import { FALTA_CONFIRMAR, compraSinCuenta, nombreDelRenglon, textoDeEntrega } from '@nucleo/utils/compraSinCuenta';
import { avisoDeDuda } from '@nucleo/utils/claveDeEnvio';
import { cuentaDeReserva, lugarDeReserva } from '@nucleo/utils/duiVisto';
import TarjetaCompacta from './TarjetaCompacta';
import { TRASLADO } from './reservaVista';
import { RegistrarLlamada } from './AvisosDeReserva';
const DetalleDeReserva = lazy(() => import('./DetalleDeReserva'));
import { useResumenWidget } from './tamanoWidget';
import ConfirmModal from '../../components/common/ConfirmModal';
import LiquidModal from '../../components/common/LiquidModal';
import PortalTextarea from '../../components/common/PortalTextarea';
import PortalInput from '../../components/common/PortalInput';
import { EmptyState, SkeletonText } from '../../components/common/StateViews';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fechaTexto } from '@nucleo/utils/fecha';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaHora12 } from '@nucleo/utils/hora';
import { cobrarAnticipo } from '../../components/caja/cobrarAnticipo';
import UsarSaldoAFavor from '../../components/caja/UsarSaldoAFavor';
import {
    amarrarReservaAVenta, buscarSaldoAFavor, cambiarEstadoReserva, codigoDeReserva, devolverSaldoAFavor, enviarPreventa, fetchReservasDeSucursal, fetchSaldoPorAplicar, marcarAvisadaPorWhatsapp, soltarSaldoAFavor, ventasDelError,
    mensajeDeReservaLista, whatsappDe, HORAS_RECETA_URGENTE,
    devolucionesPorEntregar, marcarDevolucionEntregada, negarDevolucionEnEfectivo, pedirDevolucionEnEfectivo, reservaPorResolver, reservaPorTraer, prorrogarReserva,
} from '@nucleo/data/reservas';
import { anotarSalida } from '@nucleo/data/bolsas';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { cierreAlFacturar, faltaDelTraslado, puedeEnviarPreventa, textoDePreventa } from '@nucleo/utils/preventa';
import { opcionesCerrarConVenta,
    accionesDeReservaNucleo, agruparPorPedido, codigoCompleto as codigoCompletoDe, codigoLimpio, coincideCodigo, conteoDeReservas, esPagoDePrueba, listaDePrecioDelGrupo,
    modoDeProrroga, origenDelSaldo, plazoDeRetiro, quienRevisaLaReceta, renglonesDelPedido, reservasAbiertas, saldosAFavor, seccionesDeReservas, textoDeNivel,
} from '@nucleo/utils/reservasDeSala';
import { PedirProrroga, ProrrogasPorAutorizar } from './Prorroga';
import { BRANCH_A_ERP, ERP_ORDEN } from '@nucleo/constants/erp';
import useRefrescoEnVivo from '@nucleo/hooks/useRefrescoEnVivo';

// Cuánto lleva esperando una receta, en palabras cortas («25 min», «3 h 10 min»).
function esperaDeReceta(desde, ahora) {
    const ms = desde ? Math.max(0, ahora - Date.parse(desde)) : 0;
    const min = Math.floor(ms / 60000);
    const horas = Math.floor(min / 60);
    return { horas: ms / 3600000, texto: horas ? `${horas} h${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min` };
}

// ═══════════════════════════════════════════════════════════════════════════
// Reservas de mi sala (2026-10-06): lo que los clientes apartaron desde la app
// de las ofertas. Cualquier dependiente de la sala las prepara:
//
//   · PENDIENTE → «Apartar y avisar»: queda lista, empiezan las 24 h y la app
//     le avisa sola al cliente (en menos de un minuto). Si el cliente NO tiene
//     la app, se abre el mensaje de WhatsApp ya escrito para mandarlo.
//   · LISTA → «Retirada» cuando la paga y se la lleva.
//   · Cualquiera de las dos se puede cancelar.
//
// Las pendientes primero: son las que esperan a alguien de la sala.
// ═══════════════════════════════════════════════════════════════════════════

// El alta con anticipo se baja al abrirla: arrastra el buscador de producto, la
// búsqueda de clientes y la ticketera de la constancia (`ticketPrint`, 8 kB).
// «Nueva reserva» abre el MISMO diálogo que Mi caja (2026-10-20): antes la
// reserva hecha aquí guardaba un anticipo que no entraba a ninguna caja.
const DialogoApartar = lazy(() => import('../../components/caja/DialogoApartar'));
// Retirar aplica lo ya pagado a la factura (vale o abono al crédito): ver
// `DialogoRetirar`. «Retirada» a secas marcaba pagado lo que no se cobró.
const DialogoDuiVisto = lazy(() => import('../../components/clientes/DialogoDuiVisto'));
const DialogoRetirar = lazy(() => import('../../components/caja/DialogoRetirar'));
// La revisión de la receta (2026-10-12) también se baja al abrirla.
const RevisarReceta = lazy(() => import('./RevisarReceta'));
// Lo que no llegó entero (2026-10-22): pedir a otra sala, a Bodega, o lo que decida el cliente.
const ResolverReserva = lazy(() => import('./ResolverReserva'));


const REFRESCO_MS = 5 * 60 * 1000;   // 2026-12-21: 2 → 5 min, a pedido del usuario

const MAX_FILAS = 6;


// `todas`: todas las salas (alcance «todas» en la pantalla de Reservas).
// `completa`: es la pantalla del menú y no la baldosa — sin tope de filas y sin
// desplazamiento propio (desplaza la página).
// `soloLectura`: quien tiene «ver» y no «editar» en la pantalla de Reservas mira
// sin botones que cambien nada.
// La pantalla del menú (2026-10-22) controla desde afuera lo que en la
// baldosa vive adentro, para cumplir el canon de vista (DESIGN §17 y §24):
// `sala` sale del `FilterBar.Sucursal`, `codigo` del buscador del encabezado
// (`ViewTabBar`), `nueva` de la acción de la píldora, y `onConteo` alimenta
// el carril de métricas. Sin esas props, la baldosa sigue como siempre.
export default function WidgetReservas({ todas = false, completa = false, soloLectura = false, sala = undefined,
    codigo: codigoDeAfuera = undefined, nueva: nuevaDeAfuera = false, onNuevaCerrada = null, onConteo = null, onFallo = null,
    salasParaApartar = null }) {
    const { user, hasPermission, getScope } = useAuth();
    const navigate = useNavigate();
    // «y N más» lleva a la pantalla de Reservas sólo si se puede abrir.
    const puedeVerPantalla = hasPermission('reservas', 'can_view');
    const showToast = useToastStore((s) => s.showToast);
    const appendAuditLog = useStaff((st) => st.appendAuditLog);
    // Devolver en dinero un saldo a favor: sólo administración (2026-10-19).
    const puedeDevolver = hasPermission('dash_reservas_devolver_saldo');
    // Revisar la receta de la app pide su propio permiso (2026-10-19). La base
    // contesta por renglón (`puede_revisar_receta`, con el alcance de la sala);
    // esto es el respaldo mientras la respuesta no lo traiga.
    const puedeRecetas = hasPermission('recetas_app', 'can_approve');
    // Enviar la preventa a caja (2026-10-21): editar la pantalla de Reservas.
    // La sala y el permiso los vuelve a decidir el servidor.
    const puedePreventa = !soloLectura && hasPermission('reservas', 'can_edit');
    // El mismo permiso que pide la base en `cliente_dui_visto`.
    const puedeVerDui = hasPermission('clientes', 'can_edit') || hasPermission('clientes_crear');
    const branches = useStaff((st) => st.branches);
    // ── En la baldosa, con alcance ALL se elige la sala (2026-11-04) ───────
    // Quien ve todas las salas trabaja desde Administración: con su propia
    // sala, `reservas_de_sucursal` devolvía vacío y la baldosa decía «Sin
    // reservas» con reservas abiertas en las salas. Sólo en la baldosa: la
    // pantalla del menú pasa `sala`/`todas` y tiene su propio filtro.
    const esBaldosa = sala === undefined && !todas && !completa;
    const alcanceTodas = esBaldosa && getScope?.('dash_reservas') === 'ALL';
    const salasDeVenta = useMemo(() => ERP_ORDEN
        .map((erp) => Object.keys(BRANCH_A_ERP).find((b) => BRANCH_A_ERP[b] === erp))
        .map((id) => (branches || []).find((b) => String(b.id) === String(id)))
        .filter((b) => b && (b.type || 'FARMACIA') === 'FARMACIA')
        .map((b) => ({ value: String(b.id), label: b.name })), [branches]);
    const [salaElegida, setSalaElegida] = useState('');
    const miSala = sala ?? (todas ? null
        : alcanceTodas ? (salaElegida || salasDeVenta[0]?.value || null)
        : (user?.branchId ?? user?.branch_id ?? null));
    // Un encargo que no se consiguió o que el proveedor no entregó (2026-11-21:
    // la empresa quedó mal):
    // si el cliente pide su dinero, la sucursal se lo devuelve sin autorización.
    const devuelveLaSala = (r) => !puedeDevolver && r.devolucion_libre && !r.devolucion_pedida_at
        && r.confirmado !== false && String(r.branch_id) === String(miSala);
    const filaDeSala = (branches || []).find((b) => String(b.id) === String(miSala));
    const nombreSala = filaDeSala?.name ?? '';
    // Bodega no tiene reservas propias, pero ve TODOS los encargos (2026-10-07).
    const esBodega = filaDeSala?.type === 'BODEGA';
    // Sólo una sala de ventas tiene caja donde cobrar un anticipo: en
    // Administración el botón abría un cobro sin cajón.
    const esSalaDeVenta = !!filaDeSala && (filaDeSala.type || 'FARMACIA') === 'FARMACIA';
    const salaEncargos = todas || esBodega ? null : miSala;

    const [filas, setFilas] = useState([]);
    const [cargando, setCargando] = useState(true);
    // Un error de lectura NO es «Sin reservas»: se dice y se ofrece reintentar.
    const [errorCarga, setErrorCarga] = useState(null);
    // La reserva (o el pedido) que se está por cancelar: pide confirmación y motivo.
    const [cancelando, setCancelando] = useState(null);
    const [amarrando, setAmarrando] = useState(null);
    const [viendoDui, setViendoDui] = useState(null);
    const [ventaFacturada, setVentaFacturada] = useState(null);
    const [ocupada, setOcupada] = useState(null);
    const [whatsapp, setWhatsapp] = useState(null);
    // Reglamento v2, cláusula 9: la llamada al cliente queda anotada.
    const [llamando, setLlamando] = useState(null);
    // El código que el cliente muestra en la app (R-000123 o el pedido del
    // carrito P-XXXXXX): el lector de la caja lo escribe como un teclado.
    const [codigoPropio, setCodigo] = useState('');
    const codigo = codigoDeAfuera ?? codigoPropio;
    const [nuevaPropia, setNueva] = useState(false);
    const nueva = nuevaPropia || nuevaDeAfuera;
    // «Cobrar» desde la tarjeta de un encargo (2026-11-04): abre el mismo
    // diálogo en «Por cobrar» con ese encargo elegido.
    const [cobrandoEncargo, setCobrandoEncargo] = useState(null);
    const [recargaEncargos, setRecargaEncargos] = useState(0);
    const cerrarNueva = () => { setNueva(false); setCobrandoEncargo(null); onNuevaCerrada?.(); };
    // Los renglones que faltan por retirar, de a uno (un pedido del carrito trae varios).
    const [retirando, setRetirando] = useState([]);
    // La reserva cuya receta se está mirando, y la hora de la última lectura
    // (la espera de cada receta se mide contra ella, no contra el reloj del render).
    const [receta, setReceta] = useState(null);
    const [ahora, setAhora] = useState(0);
    // El saldo a favor que se devuelve en dinero (modal con el motivo).
    const [devolver, setDevolver] = useState(null);
    const [usando, setUsando] = useState(null);
    // La reserva que no llegó entera y se está resolviendo.
    const [resolviendo, setResolviendo] = useState(null);
    // La reserva abierta en su detalle (pantalla completa).
    const [viendo, setViendo] = useState(null);
    // Devolución en efectivo (2026-10-22): la sala la pide, administración la
    // autoriza o la niega, y la sala la entrega con un vale de caja.
    const [pidiendoDevolucion, setPidiendoDevolucion] = useState(null);
    const [negando, setNegando] = useState(null);
    // Reglamento v2, cláusula 6.4: la prórroga se pide (días y motivo) y la autoriza TH o Supervisión.
    const [pidiendoProrroga, setPidiendoProrroga] = useState(null);
    const [entregando, setEntregando] = useState(null);
    // Saldos a favor de OTRA sala encontrados por el código (2026-10-19): el
    // saldo vale en cualquier sucursal, así que el código del cliente se busca
    // también fuera de esta sala cuando aquí no aparece.
    const [saldosDeFuera, setSaldosDeFuera] = useState([]);
    const [saldoSinLeer, setSaldoSinLeer] = useState(false);
    const [otraBusqueda, setOtraBusqueda] = useState(0);
    // Saldo a favor apartado para pagar una factura (2026-11-21): falta
    // aplicarlo con el vale o el abono al crédito, como el anticipo de un retiro.
    const [porAplicar, setPorAplicar] = useState([]);
    const [aplicando, setAplicando] = useState(null);
    const [soltando, setSoltando] = useState(null);

    // Sólo la última lectura escribe: al cambiar de sala, la respuesta de la
    // anterior no puede pisar a la nueva.
    const secuencia = useRef(0);
    const cargar = useCallback(async () => {
        const mia = ++secuencia.current;
        if (!miSala && !todas) { setCargando(false); return; }
        try {
            const [leidas, pendientesDeAplicar] = await Promise.all([
                fetchReservasDeSucursal(miSala, true),
                miSala && !todas ? fetchSaldoPorAplicar(miSala).catch((e) => { console.error('WidgetReservas: saldo por aplicar', e); return []; }) : [],
            ]);
            if (mia !== secuencia.current) return;
            setFilas(leidas);
            setPorAplicar(pendientesDeAplicar ?? []);
            setAhora(Date.now());
            setErrorCarga(null);
        } catch (err) {
            if (mia !== secuencia.current) return;
            console.error('WidgetReservas: no se pudieron cargar', err);
            setErrorCarga(err);
        } finally {
            if (mia === secuencia.current) setCargando(false);
        }
    }, [miSala, todas]);

    // La carga inicial acá; el refresco cada 2 min, con `useRefrescoEnVivo`:
    // con la pestaña oculta no consulta y, al volver, lee una vez si ya venció.
    useEffect(() => {
        cargar();
        return () => { secuencia.current += 1; };
    }, [cargar]);
    useRefrescoEnVivo(cargar, { ms: REFRESCO_MS });

    const elegirSala = (val) => {
        if (!val || String(val) === String(miSala)) return;
        setCargando(true);
        setErrorCarga(null);
        setFilas([]);
        setSalaElegida(String(val));
    };
    const selectorSala = alcanceTodas && salasDeVenta.length > 1 ? (
        <LiquidSelect
            value={String(miSala ?? '')}
            onChange={elegirSala}
            options={salasDeVenta}
            placeholder="Sucursal"
            ariaLabel="Sucursal"
            icon={Building2}
            clearable={false}
            compact
        />
    ) : null;

    // El dato del vistazo (tarjeta más chica que la lista): cuántas esperan.
    const abiertasVistazo = reservasAbiertas(filas);
    const porRevisarVistazo = abiertasVistazo.filter((r) => r.estado === 'en_revision' && r.receta_estado === 'pendiente').length;
    useResumenWidget(cargando ? null
        : (!miSala && !todas) ? { texto: 'Sin sucursal asignada' }
        // Un fallo de lectura no es «Sin reservas»: el vistazo lo dice.
        : errorCarga ? { texto: 'No se pudo leer', tono: 'danger' }
        : porRevisarVistazo > 0 ? { valor: porRevisarVistazo, texto: porRevisarVistazo === 1 ? 'receta por revisar' : 'recetas por revisar', tono: 'warning', accion: { texto: 'Revisar' } }
        : abiertasVistazo.length > 0 ? { valor: abiertasVistazo.length, texto: abiertasVistazo.length === 1 ? 'reserva abierta' : 'reservas abiertas', tono: 'brand', accion: { texto: 'Resolver' } }
        : { texto: 'Sin reservas' });

    // El carril de la pantalla: cuánto hay que preparar, cuánto espera al cliente y los saldos.
    const conteo = cargando ? null : conteoDeReservas(filas);
    const claveConteo = conteo ? `${conteo.preparar}|${conteo.listas}|${conteo.saldos}` : '';
    useEffect(() => {
        if (onConteo && claveConteo) {
            const [preparar, listas, saldos] = claveConteo.split('|').map(Number);
            onConteo({ preparar, listas, saldos });
        }
    }, [onConteo, claveConteo]);
    const sinReservasLeidas = Boolean(errorCarga) && !filas?.length;
    useEffect(() => { onFallo?.(sinReservasLeidas); }, [onFallo, sinReservasLeidas]);

    // Un código completo (R-000123 o P-XXXXXX) que no es de esta sala puede
    // ser un saldo a favor de otra: se busca en toda la red.
    const codigoCompleto = codigoCompletoDe(codigo);
    // Hasta que conteste ESTA búsqueda no se dice que no hay nada.
    const estaBusqueda = `${codigoCompleto}|${miSala}|${otraBusqueda}`;
    const [contestada, setContestada] = useState('');
    const buscandoSaldo = Boolean(codigoCompleto) && contestada !== estaBusqueda;
    useEffect(() => {
        let vivo = true;
        setSaldoSinLeer(false);
        setSaldosDeFuera([]);
        setContestada('');
        if (!codigoCompleto) return undefined;
        buscarSaldoAFavor(codigoCompleto)
            .then((f) => { if (vivo) setSaldosDeFuera((f || []).filter((x) => String(x.branch_id) !== String(miSala))); })
            .catch((err) => { console.error('WidgetReservas: no se pudo buscar el saldo a favor', err); if (vivo) setSaldoSinLeer(true); })
            .finally(() => { if (vivo) setContestada(estaBusqueda); });
        return () => { vivo = false; };
    }, [codigoCompleto, miSala, otraBusqueda, estaBusqueda]);
    const avisoSaldo = saldoSinLeer ? (
        <Notice variant="danger" icon={AlertTriangle} compact
            action={<Button variant="secondary" size="sm" onClick={() => setOtraBusqueda((n) => n + 1)}>Volver a intentar</Button>}>
            No se pudo buscar si ese código tiene saldo a favor.
        </Notice>
    ) : null;
    const avisoBuscando = <p role="status" className="text-body-sm text-content-3">Buscando…</p>;

    // Una sola prórroga de 7 días (reglamento v2); un pedido se prorroga entero.
    const prorrogar = async (r) => {
        setOcupada(r.id);
        try {
            const ids = (r.renglones ?? [r]).filter((x) => modoDeProrroga(x) === 'directa').map((x) => x.id);
            let vence = null;
            for (const id of ids) vence = (await prorrogarReserva(id))?.vence_at ?? vence;
            showToast('Plazo prorrogado', vence ? `Puede retirarla hasta el ${fechaTexto(vence, { weekday: 'long', day: 'numeric', month: 'long' })}. No admite otra prórroga.` : '', 'success');
            cargar();
        } catch (err) {
            showToast('No se pudo prorrogar', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setOcupada(null);
        }
    };

    // Un pedido del carrito se mueve ENTERO: todos sus renglones a la vez.
    const mover = async (r, estado) => {
        setOcupada(r.id);
        try {
            // Un pedido de caja (2026-10-22) mezcla renglones listos y en camino:
            // «ya llegó» mueve sólo los que esperaban.
            const ids = r.renglones ? r.renglones.filter((x) => (estado === 'lista' ? x.estado === 'pendiente' : x.estado === r.estado)).map((x) => x.id) : [r.id];
            for (const id of ids) await cambiarEstadoReserva(id, estado);
            if (estado === 'lista') {
                if (r.tiene_app) showToast('Reserva lista', 'Le avisamos al cliente en la app.', 'success');
                else setWhatsapp({ ...r, estado: 'lista', mensaje: mensajeDeReservaLista(r, r.sala ?? nombreSala) });
            } else {
                showToast('Reserva retirada', '', 'success');
            }
            cargar();
        } catch (err) {
            showToast('No se pudo cambiar', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setOcupada(null);
        }
    };

    // Cancelar (reglamento, cláusula 3.10) se confirma con un motivo y NO se
    // deshace. Un pedido se cancela entero. Si falla, el diálogo sigue abierto
    // para reintentar; si un pedido quedó a medias, la lista releída lo dice.
    //
    // (2026-10-26) Si el producto ya se le facturó al cliente por fuera de
    // «Retirar», la base no cancela a ciegas: pregunta si el anticipo se
    // descontó en esa venta (`VentaYaFacturada`). Pasó con R-000114: cancelar
    // dejó a favor $40 que la clienta ya había usado. Los renglones sin esa
    // duda se cancelan igual; los que la tienen esperan la respuesta.
    const cancelar = async (r, motivo, anticipoEnVenta = null, soloIds = null) => {
        setOcupada(r.id);
        try {
            const ids = soloIds ?? (r.renglones ?? [r]).map((x) => x.id);
            const conVenta = [];
            for (const id of ids) {
                try {
                    await cambiarEstadoReserva(id, 'cancelada', motivo, anticipoEnVenta);
                } catch (err) {
                    const ventas = ventasDelError(err);
                    if (!ventas) throw err;
                    conVenta.push({ id, ventas });
                }
            }
            setCancelando(null);
            if (conVenta.length) {
                setVentaFacturada({ r, motivo, conVenta });
                cargar();
                return;
            }
            setVentaFacturada(null);
            showToast('Reserva cancelada', anticipoEnVenta
                ? 'El anticipo ya se usó en la factura. No queda saldo a favor.'
                : 'Lo que el cliente ya pagó queda como saldo a favor.', 'success');
            cargar();
        } catch (err) {
            showToast('No se pudo cancelar', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
            cargar();
        } finally {
            setOcupada(null);
        }
    };

    // La venta de la reserva, ya armada en la caja: producto, cliente y quien
    // la envía como vendedor. Un pedido del carrito va en UNA preventa.
    const [porRepetir, setPorRepetir] = useState(null);
    const enviarACaja = async (r, noEstan = []) => {
        setPorRepetir(null);
        const ids = (r.renglones ?? [r]).filter(puedeEnviarPreventa).map((x) => x.id);
        if (!ids.length) return;
        // Sin el traslado completo la caja no puede facturarla: se frena aquí.
        const falta = faltaDelTraslado(r);
        if (falta) { showToast('Todavía no se puede enviar a caja', falta, 'warning'); return; }
        setOcupada(r.id);
        try {
            const res = await enviarPreventa(ids, noEstan);
            if (!res?.ok) {
                const duda = avisoDeDuda(res);
                if (res.preguntarPor) setPorRepetir({ r, ...duda, noEstan: [...noEstan, res.preguntarPor] });
                else if (duda) showToast(duda.titulo, duda.texto, 'warning', 10000);
                else showToast('No se envió a caja', mensajeAmigable(res?.error, 'Intenta de nuevo.'), 'error');
                return;
            }
            appendAuditLog?.('RESERVA_PREVENTA', ids.join(','), { referencia: res.referencia ?? null, sala: r.branch_id ?? miSala })?.catch?.(() => {});
            const notas = [
                res.cliente_generico ? 'Va como cliente frecuente. El código de la reserva va en la nota.' : '',
                ...(res.avisos ?? []),
                cierreAlFacturar(res, r.renglones ?? [r]),
            ].filter(Boolean).join(' ');
            showToast(`Preventa #${res.referencia} en caja`, notas, res.avisos?.length ? 'warning' : 'success');
        } catch (err) {
            showToast('No se envió a caja', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setOcupada(null);
            cargar();
        }
    };

    // Cerrar con la venta que ya se hizo en caja (2026-11-20).
    const amarrar = async ({ r, x }, seDesconto) => {
        setOcupada(r.id);
        try {
            const res = await amarrarReservaAVenta(x.id, x.vendida_aparte.invoice_id, seDesconto);
            setAmarrando(null);
            showToast('Reserva cerrada', res?.saldo_favor
                ? `Quedó entregada con esa venta. ${formatMoney(Number(res.saldo_favor))} quedan a favor del cliente.`
                : res?.por_abonar
                    ? `Quedó entregada con esa venta. Los ${formatMoney(Number(res.por_abonar))} que pagó se abonan solos a la factura en unos minutos.`
                    : 'Quedó entregada con esa venta. No queda saldo a favor.', 'success');
        } catch (err) {
            showToast('No se pudo cerrar', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setOcupada(null);
            cargar();
        }
    };

    // Lo que se puede hacer con una reserva, EN ORDEN de importancia (2026-10-22).
    // La tarjeta muestra las dos primeras con su nombre; todas, también las
    // menores, viven en el detalle. Una sola lista para las dos piezas: si cada
    // una armara la suya, terminarían ofreciendo cosas distintas.
    const accionesDeReserva = (r) => {
        if (!r) return [];
        const filasDe = r.renglones ?? [r];
        const hacer = {
            receta: { icon: FileCheck, onClick: () => setReceta(r) },
            resolver: { icon: Wrench, onClick: (a) => setResolviendo(a.renglon) },
            apartar: { icon: PackageCheck, onClick: () => mover(r, 'lista') },
            retirar: { icon: CheckCircle2, onClick: () => setRetirando(filasDe.filter((x) => x.estado === 'lista')
                .map((x) => ({ id: x.id, sala: x.branch_id ?? r.branch_id ?? miSala }))) },
            dui: { icon: IdCard, onClick: () => setViendoDui(r) },
            caja: { icon: Send, onClick: () => enviarACaja(r) },
            traer: { icon: ArrowLeftRight, onClick: (a) => setResolviendo(a.renglon) },
            whatsapp: { icon: MessageCircle, onClick: () => setWhatsapp({ ...r, mensaje: mensajeDeReservaLista(r, r.sala ?? nombreSala) }) },
            prorrogar: { icon: CalendarPlus, onClick: () => prorrogar(r) },
            pedir_prorroga: { icon: CalendarPlus, onClick: () => setPidiendoProrroga(r) },
            llamada: { icon: PhoneCall, onClick: () => setLlamando(r) },
            amarrar: { icon: Link2, onClick: (a) => setAmarrando({ r, x: a.renglon }) },
            cancelar: { icon: XCircle, onClick: () => setCancelando(r) },
        };
        return accionesDeReservaNucleo(r, { soloLectura, puedeRecetas, puedePreventa, puedeVerDui })
            .filter((a) => hacer[a.k])
            .map((a) => ({ ...a, icon: hacer[a.k].icon, onClick: () => hacer[a.k].onClick(a),
                loading: ocupada === r.id && ['apartar', 'retirar', 'caja', 'prorrogar', 'amarrar', 'cancelar'].includes(a.k) }));
    };

    // Cobra quien puede apartar en SU sala: el efectivo entra a ESE cajón. Se
    // compara con la sala de la ficha y no con `miSala`, que con el filtro de
    // sucursal es la ELEGIDA: un supervisor de Administración mirando La
    // Popular no cobra en el cajón de La Popular (la misma regla que
    // `puedeApartar` de ReservasView).
    const salaPropia = user?.branchId ?? user?.branch_id ?? null;
    // Precio, rechazo y vínculo al catálogo de un encargo los decide Compras o
    // administración (la base lo exige en `encargo_responder` y
    // `encargo_vincular_producto`): a la sala no se le ofrece un botón que falla.
    const filaPropia = (branches || []).find((b) => String(b.id) === String(salaPropia));
    const puedeComprar = !soloLectura && (filaPropia?.type === 'BODEGA' || hasPermission('ofertas_clientes', 'can_edit'));
    const salaDeCobro = !todas && !soloLectura && miSala && !esBodega && String(miSala) === String(salaPropia) ? miSala : null;
    const cobrarEncargo = (e) => { setCobrandoEncargo(e.id); setNueva(true); };
    // Sólo en una sala de ventas (Administración y Bodega no tienen caja) y
    // sólo en la PROPIA: el anticipo entra al cajón de esa sala, la misma
    // regla que `puedeApartar` de ReservasView. Quien elige otra sala desde
    // la baldosa mira sus reservas pero no cobra en su cajón.
    const botonNueva = !onNuevaCerrada && !todas && !soloLectura && miSala && esSalaDeVenta
        && String(miSala) === String(salaPropia) ? (
        <Button variant="secondary" size="xs" icon={Plus} onClick={() => setNueva(true)}>Reservar con anticipo</Button>
    ) : null;
    const modalReceta = receta ? (
        <Suspense fallback={null}>
            <RevisarReceta reserva={receta} onClose={() => setReceta(null)}
                onDecidida={() => { setReceta(null); cargar(); }} />
        </Suspense>
    ) : null;
    const modalRetirar = retirando.length ? (
        <Suspense fallback={null}>
            <DialogoRetirar key={retirando[0].id} sala={retirando[0].sala} referencia={{ reserva_id: retirando[0].id }}
                onClose={() => setRetirando([])}
                onListo={(juntas) => { setRetirando((q) => q.slice(1).filter((x) => !juntas?.includes(x.id))); if (juntas) setRecargaEncargos((n) => n + 1); cargar(); }} />
        </Suspense>
    ) : aplicando ? (
        <Suspense fallback={null}>
            <DialogoRetirar key={`s${aplicando}`} sala={miSala} referencia={{ saldo_uso_id: aplicando }}
                onClose={() => setAplicando(null)}
                onListo={() => { setAplicando(null); cargar(); }} />
        </Suspense>
    ) : null;
    const soltarSaldo = async (u) => {
        setSoltando(u.id);
        try {
            await soltarSaldoAFavor(u.id, 'No se usó');
            showToast('Saldo devuelto', `${formatMoney(Number(u.monto))} vuelven al saldo a favor de ${u.codigo}.`, 'success');
            cargar();
        } catch (e) {
            showToast('No se pudo soltar', mensajeAmigable(e), 'error');
        } finally {
            setSoltando(null);
        }
    };
    const seccionPorAplicar = porAplicar.length > 0 ? (
        <div className="space-y-1.5">
            <Encabezado titulo="Saldo por aplicar" n={porAplicar.length} ayuda="Ya se apartó. Aplícalo a su factura." />
            <ul className="space-y-1.5 min-w-0">
                {porAplicar.map((u) => (
                    <li key={u.id}>
                        <FilaConAcciones icon={Wallet}
                            titulo={`${formatMoney(Number(u.monto))} de ${String(u.cliente ?? '').split(/\s+/).slice(0, 1).join(' ')}`}
                            detalle={`${u.codigo} · ${u.efectivo ? 'salió de efectivo' : 'salió de tarjeta o en línea'}${u.preventa_id
                                ? (u.facturada_at ? ' · la preventa ya se facturó' : ' · su preventa espera en caja') : ''}`}
                            acciones={soloLectura ? null : (
                                <>
                                    <Button variant="ghost" size="xs" icon={XCircle} loading={soltando === u.id}
                                        onClick={() => soltarSaldo(u)}>No se usó</Button>
                                    <Button variant="secondary" size="xs" icon={CheckCircle2} onClick={() => setAplicando(u.id)}>Aplicar</Button>
                                </>
                            )} />
                    </li>
                ))}
            </ul>
        </div>
    ) : null;
    // ── Apartar desde la pantalla de Reservas (2026-11-05) ──────────────────
    // Pedido del usuario: «en comercial - reservas, que se pueda crear una
    // nueva». Antes el botón sólo salía mirando la sala propia, porque el
    // anticipo entra a SU cajón. Ahora se elige la sala donde retira el
    // cliente (`salasParaApartar`, sólo con alcance de toda la red): en la
    // propia se cobra en caja; en otra, por enlace o sin anticipo. Quién
    // puede apartar en qué sala lo vuelve a decidir la base.
    const esDeVenta = (id) => (branches || []).some((b) => String(b.id) === String(id) && (b.type || 'FARMACIA') === 'FARMACIA');
    const salaNuevaInicial = miSala && esSalaDeVenta ? miSala
        : esDeVenta(salaPropia) ? salaPropia : (salasParaApartar?.[0]?.value ?? miSala);
    const [salaNuevaElegida, setSalaNueva] = useState(null);
    const salaNueva = salaNuevaElegida ?? salaNuevaInicial;
    const nombreSalaNueva = (branches || []).find((b) => String(b.id) === String(salaNueva))?.name ?? nombreSala;
    const cobraEnCaja = !!salaNueva && String(salaNueva) === String(salaPropia);
    const modalNueva = nueva ? (
        <Suspense fallback={null}>
            <DialogoApartar abierto ocupado={false} sala={salaNueva} nombreSala={nombreSalaNueva} atiende={user?.name}
                onClose={() => { setSalaNueva(null); cerrarNueva(); }}
                cobraEnCaja={cobraEnCaja} salas={cobrandoEncargo ? null : salasParaApartar}
                onCambiarSala={(v) => setSalaNueva(v)} onApartado={() => { cargar(); setRecargaEncargos((n) => n + 1); }}
                inicial={cobrandoEncargo ? { vista: 'cobrar', clave: `e${cobrandoEncargo}` } : null}
                onCobrar={async ({ clave, monto, apartado, pago, papel }) => {
                    const r = await cobrarAnticipo({ sala: salaNueva, nombreSala: nombreSalaNueva, userId: user?.id, quienAtiende: user?.name,
                        clave, monto, apartado, pago, papel });
                    if (!r.ok) { showToast('No se pudo cobrar', mensajeAmigable(r.error), 'error'); return false; }
                    showToast(r.aviso ? 'Anticipo cobrado, con un pendiente' : 'Anticipo cobrado',
                        r.aviso ?? `${r.apartado.codigo} · saldo ${formatMoney(Number(r.apartado.saldo ?? 0))} al retirar`,
                        r.aviso ? 'warning' : 'success');
                    if (r.papel) showToast('No se imprimió la constancia', mensajeAmigable(r.papel), 'warning');
                    cargar();
                    setRecargaEncargos((n) => n + 1);
                    // La reserva con su id: si viene de otra sala, el traslado se amarra a ella.
                    return r.apartado;
                }} />
        </Suspense>
    ) : null;

    if (cargando) return <SkeletonText lines={3} />;
    if (!miSala && !todas) {
        return <EmptyState icon={ShoppingBag} compact title="Sin sucursal asignada" subtitle="Las reservas son de una sucursal." />;
    }
    if (!filas.length && !saldosDeFuera.length && !porAplicar.length) {
        return (
            <div className={completa ? 'flex flex-col gap-2' : 'flex flex-col h-full min-h-0'}>
                <div className={completa ? 'flex flex-col gap-2' : 'flex-1 min-h-0 overflow-y-auto overscroll-contain p-2 space-y-2'}>
                    {selectorSala}
                    <ProrrogasPorAutorizar soloLectura={soloLectura} />
                    {!esBodega && (errorCarga ? (
                        <EmptyState icon={AlertTriangle} compact title="No se pudieron leer las reservas"
                            subtitle={mensajeAmigable(errorCarga, 'Revisa la conexión e intenta de nuevo.')}
                            action={<Button variant="secondary" size="sm" onClick={() => { setCargando(true); cargar(); }}>Reintentar</Button>} />
                    ) : (
                        <EmptyState icon={CheckCircle2} compact title="Sin reservas" subtitle="Cuando un cliente aparte algo desde la app, aparece aquí." />
                    ))}
                    {/* El saldo a favor de un cliente vale en cualquier sala: su código se busca aunque aquí no haya reservas. */}
                    {!esBodega && codigoDeAfuera === undefined && (
                        <SearchInput value={codigo} onChange={setCodigo} placeholder="¿Saldo a favor? Escanea el código (R-… o P-…)"
                            ariaLabel="Buscar un saldo a favor por su código" />
                    )}
                    {avisoSaldo}
                    {buscandoSaldo && avisoBuscando}
                    {botonNueva && <div className="flex justify-center">{botonNueva}</div>}
                    <WidgetEncargos branchId={salaEncargos} soloLectura={soloLectura} completa={completa}
                        puedeComprar={puedeComprar} salaDeCobro={salaDeCobro} onCobrar={cobrarEncargo} recarga={recargaEncargos} onRetirado={cargar} />
                </div>
                {modalNueva}
            </div>
        );
    }

    // Los saldos a favor van aparte: no son reservas abiertas. Desde el
    // 2026-10-19 nacen también de lo pagado en línea y no entregado, y se
    // aplican en cualquier sala (los de otra aparecen al buscar su código).
    const saldos = [...saldosAFavor(filas), ...saldosDeFuera];
    const porEntregar = devolucionesPorEntregar(filas);
    const abiertas = reservasAbiertas(filas);
    // Usar el saldo (2026-10-21): un diálogo confirma al titular y pide cuánto.
    const usarSaldo = (r) => setUsando(r);

    const pendientes = abiertas.filter((r) => r.estado === 'pendiente').length;
    const recetas = abiertas.filter((r) => r.estado === 'en_revision' && r.receta_estado === 'pendiente').length;
    // El lector escribe el código de las barras sin guion: se compara por letras y dígitos.
    const visibles = codigoLimpio(codigo)
        ? abiertas.filter((r) => coincideCodigo(r, codigo))
        : (todas || completa ? abiertas : abiertas.slice(0, MAX_FILAS));
    const delPedido = renglonesDelPedido(visibles, codigo);
    const buscado = delPedido[0]?.pedido ?? codigo.trim().toUpperCase();
    // Un pedido del carrito es UNA tarjeta con todos sus productos (2026-10-07).
    // Un renglón con receta por revisar va solo: se decide aparte del resto del pedido.
    const grupos = agruparPorPedido(visibles);
    const totalPedido = delPedido.reduce((t, r) => t + Number(r.precio ?? 0) * Number(r.cantidad ?? 1), 0);
    // Lo dejado en caja sobre el pedido (un cobro de caja se reparte entre sus renglones).
    const anticipoPedido = delPedido.reduce((t, r) => t + Number(r.anticipo ?? 0), 0);

    // ── Cómo se reparte el alto de la baldosa ─────────────────────────────
    // `WidgetCard` le da a su cuerpo `flex-1 min-h-0 overflow-hidden`: lo que no
    // entra se CORTA, no se desplaza. Hasta el 2026-10-21 esta raíz era una
    // columna sin desplazamiento, así que en la baldosa de 1×1 que le tocaba
    // (no tenía tamaño registrado) se veía el buscador y media fila. Hoy el
    // encabezado y el buscador quedan fijos arriba y TODO lo demás se desplaza
    // dentro de la tarjeta —es el patrón de `WidgetCortesSala`—. En la pantalla
    // completa (`completa`) no hay alto que repartir: desplaza la página.
    const resumen = [
        recetas > 0 ? `${recetas} ${recetas === 1 ? 'receta por revisar' : 'recetas por revisar'}` : '',
        pendientes > 0 ? `${pendientes} ${pendientes === 1 ? 'reserva espera' : 'reservas esperan'} que alguien las aparte` : '',
    ].filter(Boolean).join(' · ');

    return (
        <div className={completa ? 'flex flex-col gap-2' : 'flex flex-col h-full min-h-0'}>
            <div className={completa ? 'flex flex-col gap-2' : 'shrink-0 flex flex-col gap-2 px-2 pt-2'}>
            {selectorSala}
            {/* Un refresco que falló con la lista a la vista: la lista se
                queda —es la última que se leyó— pero se avisa que puede no
                estar al día. */}
            {errorCarga && (
                <Notice variant="danger" icon={AlertTriangle} compact>
                    No se pudo actualizar: {mensajeAmigable(errorCarga, 'revisa la conexión.')}
                </Notice>
            )}
            {!onConteo && (resumen || botonNueva) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-label text-content-2 min-w-0 break-words">
                    {resumen}
                </p>
                {botonNueva}
            </div>
            )}
            {codigoDeAfuera === undefined && (
                <SearchInput value={codigo} onChange={setCodigo} placeholder="Escanea o escribe el código (R-… o P-…)"
                    ariaLabel="Buscar una reserva por su código" />
            )}
            {avisoSaldo}
            </div>
            <div className={completa ? 'flex flex-col gap-6 mt-2' : 'flex-1 min-h-0 overflow-y-auto overscroll-contain p-2 flex flex-col gap-2'}>
            <ProrrogasPorAutorizar soloLectura={soloLectura} />
            {delPedido.length > 0 && (
                <p className="text-body-sm text-content break-words">
                    <b>Pedido {buscado}</b> · {delPedido.length} {delPedido.length === 1 ? 'producto' : 'productos'} · {String(delPedido[0].cliente ?? '').split(/\s+/)[0]} · total {formatMoney(totalPedido)}
                    {delPedido.some(esPagoDePrueba) ? ' · PAGO DE PRUEBA · cobrar en caja'
                        : delPedido.every((r) => r.pago_estado === 'pagado') ? (delPedido[0].origen === 'sucursal' ? ' · pagado' : ' · pagado en línea')
                        : anticipoPedido > 0.004 ? ` · anticipo ${formatMoney(anticipoPedido)} · falta ${formatMoney(totalPedido - anticipoPedido)} al retirar`
                        : ' · se cobra en caja'}
                    {delPedido.some((r) => r.estado === 'pendiente') && delPedido.some((r) => r.estado === 'lista') ? ' · una parte todavía en camino' : ''}
                </p>
            )}
            {delPedido[0]?.documento === 'credito_fiscal' && delPedido[0]?.datos_fiscales && (
                <div className="rounded-lg border border-border-subtle px-3 py-2 text-caption text-content-2 break-words">
                    <p className="font-semibold text-content">Facturar con crédito fiscal</p>
                    <p>{delPedido[0].datos_fiscales.nombre} · NIT {delPedido[0].datos_fiscales.nit} · NRC {delPedido[0].datos_fiscales.nrc}</p>
                    <p>{delPedido[0].datos_fiscales.giro} · {delPedido[0].datos_fiscales.direccion}</p>
                </div>
            )}
            {buscado && !visibles.length && buscandoSaldo && avisoBuscando}
            {buscado && !visibles.length && !buscandoSaldo && !saldoSinLeer && <p className="text-body-sm text-content-3">No hay una reserva abierta con ese código{todas ? '' : ' en esta sucursal'}.</p>}
            {/* En la pantalla completa la lista se parte en lo que hay que hacer
                y lo que espera al cliente (2026-10-22, «me pierdo»). */}
            {(completa && !buscado
                ? seccionesDeReservas(grupos).map((x) => [x.titulo, x.lista, x.ayuda])
                : [[null, grupos, null]]).filter(([, g]) => g.length).map(([titulo, lista, ayuda]) => (
            <section key={titulo ?? 'todo'} className="space-y-2">
            {titulo && <Encabezado titulo={titulo} n={lista.length} ayuda={ayuda} />}
            <ul className={completa ? 'grid gap-3 md:grid-cols-2 2xl:grid-cols-3 items-stretch min-w-0' : 'space-y-1.5 min-w-0'}>
                {lista.map((r) => {
                    const enRevision = r.estado === 'en_revision';
                    const espera = enRevision ? esperaDeReceta(r.receta_subida_at, ahora) : null;
                    const urgente = enRevision && r.receta_estado === 'pendiente' && espera.horas >= HORAS_RECETA_URGENTE;
                    const filasDe = r.renglones ?? [r];
                    const hayPendiente = filasDe.some((x) => x.estado === 'pendiente');
                    const hayLista = filasDe.some((x) => x.estado === 'lista');
                    const porResolverDe = filasDe.find(reservaPorResolver);
                    const porTraerDe = filasDe.find(reservaPorTraer);
                    const anticipoDe = filasDe.reduce((t, x) => t + Number(x.anticipo ?? 0), 0);
                    const responsableDe = filasDe.find((x) => x.responsable)?.responsable ?? null;
                    const totalDe = filasDe.reduce((t, x) => t + Number(x.precio ?? 0) * Number(x.cantidad ?? 1), 0);
                    const listaDePrecio = listaDePrecioDelGrupo(r);
                    // Las mismas acciones en la tarjeta de la pantalla y en la fila de la baldosa.
                    const acciones = (
                                <>
                                    {!completa && r.estado === 'pendiente' && TRASLADO[r.traslado_estado] && (
                                        <Badge variant={TRASLADO[r.traslado_estado].variant} uppercase={false}
                                            title={r.traslado_sala ? `Viene de ${r.traslado_sala}` : undefined}>{TRASLADO[r.traslado_estado].label}</Badge>
                                    )}
                                    {/* Por renglón (2026-10-22): en un pedido de varios productos
                                        se resuelve el que lo necesita, no el primero. */}
                                    {!soloLectura && porResolverDe && (
                                        <Button variant="primary" size="xs" icon={Wrench} onClick={() => setResolviendo(porResolverDe)}
                                            title={filasDe.length > 1 ? porResolverDe.producto : undefined}>Resolver</Button>
                                    )}
                                    {!soloLectura && !porResolverDe && porTraerDe && (
                                        <Button variant="ghost" size="xs" icon={ArrowLeftRight} onClick={() => setResolviendo(porTraerDe)}
                                            title={`Si esta sucursal no tiene ${porTraerDe.producto}, pídelo a otra sucursal o a Bodega.`}>Traer de otra sucursal</Button>
                                    )}
                                    {enRevision && r.receta_estado === 'otra_foto' && (
                                        <Badge variant="info" uppercase={false}
                                            title={r.receta_motivo ? `Se pidió otra foto: ${r.receta_motivo}` : undefined}>Esperando nueva foto del cliente</Badge>
                                    )}
                                    {enRevision && r.receta_estado === 'pendiente' && (
                                        <Badge variant={urgente ? 'danger' : 'warning'} uppercase={false}
                                            title={urgente ? `Lleva más de ${HORAS_RECETA_URGENTE} h. Ya se avisó a un supervisor o administrador.` : 'Revísala antes de apartar la reserva'}>
                                            Receta por revisar · {espera.texto}
                                        </Badge>
                                    )}
                                    {/* Pagada en línea desde la app (n1co): en caja NO se cobra.
                                        Si el cobro fue de PRUEBA (2026-10-19) no entró dinero: se cobra en caja. */}
                                    {esPagoDePrueba(r) ? (
                                        <Badge variant="danger" uppercase={false}
                                            title="El cobro en línea fue de prueba. No entró dinero.">PAGO DE PRUEBA · cobrar en caja</Badge>
                                    ) : !completa && filasDe.every((x) => x.pago_estado === 'pagado') && (
                                        <Badge variant="success" uppercase={false}>{r.origen === 'sucursal' ? 'Pagada' : 'Pagada en línea'}</Badge>
                                    )}
                                    {!completa && !filasDe.every((x) => x.pago_estado === 'pagado') && anticipoDe > 0.004 && (
                                        <Badge variant="warning" uppercase={false}
                                            title={`Saldo al retirar: ${formatMoney(totalDe - anticipoDe)}`}>Anticipo {formatMoney(anticipoDe)}</Badge>
                                    )}
                                    {/* Sin anticipo (2026-11-05): responde quien la apartó. Foto y
                                        nombre corto: es la persona, no un dato suelto. */}
                                    {responsableDe && anticipoDe <= 0.004 && (
                                        <Badge variant="warning" uppercase={false}
                                            title={`Sin anticipo. Responde ${shortEmployeeName(responsableDe)}. Se cobra ${formatMoney(totalDe)} al retirar.`}>
                                            <span className="inline-flex items-center gap-1">
                                                Sin anticipo · <AvatarConEstado emp={responsableDe} px={20} mostrarChip={false} />{shortEmployeeName(responsableDe)}
                                            </span>
                                        </Badge>
                                    )}
                                    {/* Mayoreo (2026-10-19): se cobró a precio de mayoreo en la app; en caja
                                        se factura con ESA lista para cobrar lo mismo. */}
                                    {listaDePrecio && (
                                        <Badge variant="info" uppercase={false}
                                            title="Factura con esta lista de precio. Es la que se cobró al reservar.">
                                            {listaDePrecio}
                                        </Badge>
                                    )}
                                    {r.documento === 'credito_fiscal' && (
                                        <Badge variant="info" uppercase={false}
                                            title={r.datos_fiscales ? `${r.datos_fiscales.nombre} · NIT ${r.datos_fiscales.nit} · NRC ${r.datos_fiscales.nrc}` : undefined}>CCF</Badge>
                                    )}
                                    {/* La receta la revisa quien tenga el permiso de recetas
                                        de la app para esta sala (2026-10-19). */}
                                    {enRevision ? (
                                        r.receta_ruta && ((r.puede_revisar_receta ?? puedeRecetas) ? (
                                            <Button variant={r.receta_estado === 'pendiente' ? 'primary' : 'ghost'} size="xs" icon={FileCheck}
                                                onClick={() => setReceta(r)}>Ver receta</Button>
                                        ) : (
                                            <Badge variant="neutral" uppercase={false}
                                                title="Revisar recetas de la app necesita su propio permiso.">{quienRevisaLaReceta(r, { puedeRecetas })}</Badge>
                                        ))
                                    ) : soloLectura ? null : (
                                        <>
                                        {puedePreventa && (r.renglones ?? [r]).some(puedeEnviarPreventa) && (
                                            <Button variant="secondary" size="xs" icon={Send} loading={ocupada === r.id}
                                                title="Deja la venta lista en caja con el producto, el cliente y tú como vendedor."
                                                onClick={() => enviarACaja(r)}>Enviar a caja</Button>
                                        )}
                                        {hayPendiente && (
                                            <Button variant="primary" size="xs" icon={PackageCheck} loading={ocupada === r.id}
                                                title={r.traslado_estado ? 'Si ya llegó y no quedó lista sola' : undefined}
                                                onClick={() => mover(r, 'lista')}>{filasDe.some((x) => x.estado === 'pendiente' && x.traslado_estado) ? 'Ya llegó: apartar' : 'Apartar y avisar'}</Button>
                                        )}
                                        {hayLista && (
                                            <>
                                                {!r.tiene_app && (
                                                    <Button variant="ghost" size="xs" iconOnly icon={MessageCircle} title="Avisar por WhatsApp"
                                                        onClick={() => setWhatsapp({ ...r, mensaje: mensajeDeReservaLista(r, r.sala ?? nombreSala) })} />
                                                )}
                                                {(r.renglones ?? [r]).some((x) => modoDeProrroga(x) === 'directa') ? (
                                                    <Button variant="ghost" size="xs" icon={CalendarPlus} loading={ocupada === r.id}
                                                        title="Una sola prórroga de 7 días" onClick={() => prorrogar(r)}>Prorrogar</Button>
                                                ) : (r.renglones ?? [r]).some((x) => modoDeProrroga(x) === 'pedir')
                                                    && !(r.renglones ?? [r]).some((x) => modoDeProrroga(x) === 'pendiente') && (
                                                    <Button variant="ghost" size="xs" icon={CalendarPlus}
                                                        title="La autoriza Talento Humano o el supervisor de ventas." onClick={() => setPidiendoProrroga(r)}>Pedir prórroga</Button>
                                                )}
                                                <Button variant="secondary" size="xs" icon={CheckCircle2} loading={ocupada === r.id}
                                                    onClick={() => setRetirando((r.renglones ?? [r]).filter((x) => x.estado === 'lista')
                                                        .map((x) => ({ id: x.id, sala: x.branch_id ?? r.branch_id ?? miSala })))}>Retirar</Button>
                                            </>
                                        )}
                                        </>
                                    )}
                                    {!soloLectura && filasDe.some((x) => x.registrar_llamada) && (
                                        <Button variant="ghost" size="xs" iconOnly icon={PhoneCall} title="Registrar aviso"
                                            onClick={() => setLlamando(r)} />
                                    )}
                                    {!soloLectura && (
                                        <Button variant="ghost" size="xs" iconOnly icon={XCircle} title="Cancelar reserva"
                                            loading={ocupada === r.id} onClick={() => setCancelando(r)} />
                                    )}
                                </>
                    );
                    return completa ? (
                    <li key={`${r.pedido ?? ''}-${r.id}`} className="min-w-0">
                        <TarjetaDeReserva r={r} todas={todas} acciones={accionesDeReserva(r)} onAbrir={setViendo}
                            aviso={quienRevisaLaReceta(r, { puedeRecetas })} />
                    </li>
                    ) : (
                    <li key={`${r.pedido ?? ''}-${r.id}`}>
                        <FilaConAcciones
                            tone={urgente ? 'danger' : enRevision || r.estado === 'pendiente' ? 'warning' : null}
                            icon={enRevision ? FileCheck : r.entrega === 'domicilio' ? Truck : r.estado === 'lista' ? PackageCheck : ShoppingBag}
                            titulo={r.renglones && r.renglones.length > 1
                                ? `Pedido ${r.pedido} · ${r.renglones.length} productos · ${formatMoney(r.renglones.reduce((t, x) => t + Number(x.precio ?? 0) * Number(x.cantidad ?? 1), 0) + Number(r.costo_envio ?? 0))}`
                                : `${r.cantidad} × ${nombreDelRenglon(r)}${textoDeEntrega(r) ? ` · ${textoDeEntrega(r)}` : ''}`}
                            detalle={`${compraSinCuenta(r) ? `Compró sin cuenta${compraSinCuenta(r).faltaConfirmar ? ` · ${FALTA_CONFIRMAR.toLowerCase()}` : ''} · ` : ''}${r.renglones && r.renglones.length > 1 ? `${r.renglones.map((x) => `${x.cantidad} × ${nombreDelRenglon(x)}${textoDeEntrega(x) ? ` (${textoDeEntrega(x)})` : ''}${x.estado === 'pendiente' && hayLista ? ' (en camino)' : ''}${x.lista_precio && r.renglones.some((y) => !y.lista_precio) ? ' (a mayoreo)' : ''}`).join(' · ')} · ` : ''}${
                                todas && r.sala ? `${r.sala} · ` : ''}${r.pedido && !(r.renglones?.length > 1) ? `${r.pedido} · ` : ''}${r.pedido ? '' : `${codigoDeReserva(r.id)} · `}${String(r.cliente ?? '').split(/\s+/).slice(0, 1).join(' ')}${
                                r.entrega === 'domicilio' ? ` · A DOMICILIO: ${r.direccion_entrega ?? ''}${Number(r.costo_envio) > 0 ? ` (envío ${formatMoney(Number(r.costo_envio))})` : ''}` : ''}${
                                r.estado === 'lista' ? ` · ${plazoDeRetiro(r)}` : ''}${
                                r.estado === 'pendiente' && r.traslado_nota ? ` · ${r.traslado_nota}` : ''}${
                                r.avisado_via === 'whatsapp' ? ' · avisado por WhatsApp' : ''}${
                                textoDeNivel(r.nivel) ? ` · ${textoDeNivel(r.nivel)}` : ''}${
                                textoDePreventa(r) ? ` · ${textoDePreventa(r)}` : ''}`}
                            acciones={acciones}
                        />
                    </li>
                    );
                })}
            </ul>
            </section>
            ))}
            {!todas && !completa && !buscado && abiertas.length > MAX_FILAS && (
                puedeVerPantalla ? (
                    <div>
                        <Button variant="ghost" size="xs" icon={ArrowRight} onClick={() => navigate('/reservas')}>
                            y {abiertas.length - MAX_FILAS} más · ver todas
                        </Button>
                    </div>
                ) : (
                    <span className="text-label text-content-3">y {abiertas.length - MAX_FILAS} más</span>
                )
            )}
            {seccionPorAplicar}
            {saldos.length > 0 && (
                <div className="space-y-1.5">
                    <Encabezado titulo="Saldos a favor" n={saldos.length} ayuda="Se usan en cualquier sucursal" />
                    {completa ? (
                    <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3 items-stretch min-w-0">
                        {saldos.map((r) => {
                            const otraSala = (todas || String(r.branch_id) !== String(miSala)) && r.sala;
                            const vence = `Vale hasta el ${fechaTexto(r.saldo_favor_vence, { weekday: 'short', day: 'numeric', month: 'short' })}`;
                            const acc = soloLectura || r.confirmado === false ? [] : [
                                puedeDevolver && r.devolucion_pedida_at && { k: 'autorizar', label: 'Autorizar devolución', icon: Banknote, onClick: () => setDevolver(r) },
                                { k: 'usar', label: 'Usar en caja', icon: CheckCircle2, onClick: () => usarSaldo(r) },
                                puedeDevolver && r.devolucion_pedida_at && { k: 'negar', label: 'No autorizar', icon: XCircle, onClick: () => setNegando(r) },
                                puedeDevolver && !r.devolucion_pedida_at && { k: 'devolver', label: 'Devolver en dinero', icon: Banknote, onClick: () => setDevolver(r) },
                                devuelveLaSala(r) && { k: 'devolver', label: 'Devolver en dinero', icon: Banknote, onClick: () => setDevolver(r) },
                                !puedeDevolver && !r.devolucion_libre && !r.devolucion_pedida_at && String(r.branch_id) === String(miSala)
                                    && { k: 'pedir', label: 'Pedir en efectivo', icon: Banknote, onClick: () => setPidiendoDevolucion(r) },
                            ].filter(Boolean);
                            return (
                                <li key={r.id} className="min-w-0">
                                    <TarjetaCompacta codigo={r.pedido ?? codigoDeReserva(r.id)} sala={otraSala || null}
                                        estado={r.devolucion_pedida_at ? { label: 'Devolución pedida', variant: 'warning' } : { label: 'Saldo a favor', variant: 'success' }}
                                        cliente={r.confirmado === false ? 'Confirma al cliente para verlo' : r.cliente}
                                        lineas={r.confirmado === false ? [] : [r.producto, origenDelSaldo(r)]}
                                        cifras={r.confirmado === false ? [] : [
                                            { rotulo: 'A favor', valor: Number(r.saldo_favor), tono: 'text-success-text' },
                                            ...(Number(r.saldo_favor_inicial) > Number(r.saldo_favor) ? [{ rotulo: 'De', valor: Number(r.saldo_favor_inicial), tono: 'text-content-3' }] : []),
                                        ]}
                                        aviso={r.devolucion_pedida_at ? `Pide el dinero en efectivo${r.devolucion_pedida_motivo ? `: ${r.devolucion_pedida_motivo}` : ''}`
                                            : r.devolucion_libre ? 'No se consiguió: si pide su dinero, se le devuelve.' : null}
                                        plazo={vence} acciones={acc} />
                                </li>
                            );
                        })}
                    </ul>
                    ) : (
                    <ul className="space-y-1.5 min-w-0">
                        {saldos.map((r) => (
                            <li key={r.id}>
                                <FilaConAcciones icon={Wallet}
                                    titulo={r.confirmado === false
                                        ? 'Saldo a favor · confirma al cliente para verlo'
                                        : `${formatMoney(Number(r.saldo_favor))} a favor de ${String(r.cliente ?? '').split(/\s+/).slice(0, 1).join(' ')}`}
                                    detalle={r.confirmado === false
                                        ? `${r.pedido ?? codigoDeReserva(r.id)} · vale hasta el ${fechaTexto(r.saldo_favor_vence, { day: 'numeric', month: 'short' })}${r.sala ? ` · ${r.sala}` : ''}`
                                        : `${r.pedido ?? codigoDeReserva(r.id)} · ${r.producto} · ${origenDelSaldo(r)}${Number(r.saldo_favor_inicial) > Number(r.saldo_favor) ? ` · de ${formatMoney(Number(r.saldo_favor_inicial))}` : ''} · vale hasta el ${fechaTexto(r.saldo_favor_vence, { day: 'numeric', month: 'short' })}${(todas || String(r.branch_id) !== String(miSala)) && r.sala ? ` · ${r.sala}` : ''}`}
                                    acciones={soloLectura ? null : (
                                        <>
                                            {r.devolucion_pedida_at && (
                                                <Badge variant="warning" uppercase={false} title={r.devolucion_pedida_motivo ?? undefined}>Devolución en efectivo pedida</Badge>
                                            )}
                                            {puedeDevolver && r.confirmado !== false && (
                                                <Button variant={r.devolucion_pedida_at ? 'primary' : 'ghost'} size="xs" icon={Banknote}
                                                    onClick={() => setDevolver(r)}>{r.devolucion_pedida_at ? 'Autorizar devolución' : 'Devolver en dinero'}</Button>
                                            )}
                                            {puedeDevolver && r.devolucion_pedida_at && (
                                                <Button variant="ghost" size="xs" icon={XCircle} onClick={() => setNegando(r)}>No autorizar</Button>
                                            )}
                                            {devuelveLaSala(r) && (
                                                <Button variant="ghost" size="xs" icon={Banknote} onClick={() => setDevolver(r)}>Devolver en dinero</Button>
                                            )}
                                            {!puedeDevolver && !r.devolucion_libre && !r.devolucion_pedida_at && r.confirmado !== false && String(r.branch_id) === String(miSala) && (
                                                <Button variant="ghost" size="xs" icon={Banknote} onClick={() => setPidiendoDevolucion(r)}>Pedir en efectivo</Button>
                                            )}
                                            <Button variant="secondary" size="xs" icon={CheckCircle2} onClick={() => usarSaldo(r)}>Usar en caja</Button>
                                        </>
                                    )} />
                            </li>
                        ))}
                    </ul>
                    )}
                </div>
            )}
            {porEntregar.length > 0 && (
                <div className="space-y-1.5">
                    <Encabezado titulo="Devoluciones por entregar" n={porEntregar.length} ayuda="Ya autorizadas. Se entregan en efectivo." />
                    {completa ? (
                    <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3 items-stretch min-w-0">
                        {porEntregar.map((r) => (
                            <li key={r.id} className="min-w-0">
                                <TarjetaCompacta codigo={r.pedido ?? codigoDeReserva(r.id)} tono="warning"
                                    estado={{ label: 'Por entregar', variant: 'warning' }} cliente={r.cliente}
                                    lineas={[r.producto, r.devolucion_pedida_motivo && `Motivo: ${r.devolucion_pedida_motivo}`]}
                                    cifras={[{ rotulo: 'Entregar', valor: Number(r.saldo_favor_devuelto_monto), tono: 'text-warning-text' }]}
                                    acciones={soloLectura || todas ? [] : [
                                        { k: 'entregar', label: 'Entregar en efectivo', icon: HandCoins, onClick: () => setEntregando(r) },
                                    ]} />
                            </li>
                        ))}
                    </ul>
                    ) : (
                    <ul className="space-y-1.5 min-w-0">
                        {porEntregar.map((r) => (
                            <li key={r.id}>
                                <FilaConAcciones icon={HandCoins} tone="warning"
                                    titulo={`${formatMoney(Number(r.saldo_favor_devuelto_monto))} para ${String(r.cliente ?? '').split(/\s+/)[0]}`}
                                    detalle={`${r.pedido ?? codigoDeReserva(r.id)} · ${r.devolucion_pedida_motivo ?? ''}`}
                                    acciones={soloLectura || todas ? null : (
                                        <Button variant="primary" size="xs" icon={HandCoins} onClick={() => setEntregando(r)}>Entregar en efectivo</Button>
                                    )} />
                            </li>
                        ))}
                    </ul>
                    )}
                </div>
            )}
            <WidgetEncargos branchId={salaEncargos} soloLectura={soloLectura} completa={completa}
                puedeComprar={puedeComprar} salaDeCobro={salaDeCobro} onCobrar={cobrarEncargo} recarga={recargaEncargos} onRetirado={cargar} />
            </div>
            {modalNueva}
            {modalRetirar}
            {viendoDui && (
                <Suspense fallback={null}>
                    <DialogoDuiVisto customerId={cuentaDeReserva(viendoDui)?.customer_id} nombre={viendoDui.cliente}
                        {...lugarDeReserva(viendoDui)} onClose={() => setViendoDui(null)}
                        onListo={() => { setViendoDui(null); cargar(); }} />
                </Suspense>
            )}
            {viendo && (
                <Suspense fallback={null}>
                    <DetalleDeReserva r={viendo} acciones={accionesDeReserva(viendo)} onClose={() => setViendo(null)} />
                </Suspense>
            )}
            {modalReceta}
            {resolviendo && (
                <Suspense fallback={null}>
                    <ResolverReserva reserva={resolviendo} onClose={() => setResolviendo(null)}
                        onListo={() => { setResolviendo(null); cargar(); }} />
                </Suspense>
            )}
            {pidiendoDevolucion && (
                <ConMotivo titulo={`Pedir ${formatMoney(Number(pidiendoDevolucion.saldo_favor))} en efectivo`}
                    texto="Lo autoriza un supervisor o administrador. Cuando lo autorice, aparece aquí para entregarlo con un vale de caja."
                    etiqueta="Por qué lo quiere en efectivo" boton="Pedir autorización" onCerrar={() => setPidiendoDevolucion(null)}
                    onConfirmar={async (motivo) => {
                        await pedirDevolucionEnEfectivo(pidiendoDevolucion.id, motivo);
                        showToast('Devolución pedida', 'Un supervisor o administrador recibe el aviso para autorizarla.', 'success');
                        setPidiendoDevolucion(null); cargar();
                    }} />
            )}
            {pidiendoProrroga && (
                <PedirProrroga tipo="reserva" titulo={pidiendoProrroga.pedido ?? codigoDeReserva(pidiendoProrroga.id)}
                    ids={(pidiendoProrroga.renglones ?? [pidiendoProrroga]).filter((x) => modoDeProrroga(x) === 'pedir').map((x) => x.id)}
                    vence={(pidiendoProrroga.renglones ?? [pidiendoProrroga]).find((x) => modoDeProrroga(x) === 'pedir')?.vence_at}
                    onCerrar={() => setPidiendoProrroga(null)} onListo={() => { setPidiendoProrroga(null); cargar(); }} />
            )}
            {negando && (
                <ConMotivo titulo="No autorizar la devolución" texto="El saldo sigue a favor del cliente para usarlo en caja."
                    etiqueta="Motivo (se le dice a la sucursal)" boton="No autorizar" onCerrar={() => setNegando(null)}
                    onConfirmar={async (motivo) => {
                        await negarDevolucionEnEfectivo(negando.id, motivo);
                        showToast('Devolución no autorizada', 'La sucursal recibe el aviso.', 'success');
                        setNegando(null); cargar();
                    }} />
            )}
            {entregando && (
                <EntregarDevolucion reserva={entregando} sala={miSala} onCerrar={() => setEntregando(null)}
                    onEntregada={() => { setEntregando(null); cargar(); }} />
            )}
            {usando && (
                <UsarSaldoAFavor saldo={usando} onCerrar={() => setUsando(null)}
                    onUsado={(r) => { setSaldosDeFuera([]); setUsando(null); cargar(); if (r?.uso_id) setAplicando(r.uso_id); }} />
            )}
            {devolver && (
                <DevolverSaldo saldo={devolver} onCerrar={() => setDevolver(null)}
                    onDevuelto={() => { setSaldosDeFuera((l) => l.filter((x) => x.id !== devolver.id)); setDevolver(null); cargar(); }}
                    devolverSaldoAFavor={devolverSaldoAFavor} appendAuditLog={appendAuditLog} showToast={showToast} />
            )}
            {cancelando && (
                <ConMotivo titulo={`Cancelar ${cancelando.pedido ?? codigoDeReserva(cancelando.id)}`}
                    texto={`${cancelando.renglones?.length > 1 ? `Se cancela el pedido entero (${cancelando.renglones.length} productos)` : `Se cancela ${cancelando.cantidad} × ${cancelando.producto}`}. No se deshace. Lo que el cliente ya pagó queda como saldo a favor suyo.`}
                    etiqueta="Motivo (queda en la bitácora)" boton="Cancelar reserva" onCerrar={() => setCancelando(null)}
                    onConfirmar={(motivo) => cancelar(cancelando, motivo)} />
            )}
            <ConfirmModal isOpen={Boolean(porRepetir)} onClose={() => setPorRepetir(null)}
                onConfirm={() => enviarACaja(porRepetir.r, porRepetir.noEstan)}
                title={porRepetir?.titulo ?? ''} message={porRepetir?.texto ?? ''}
                confirmText="Enviar otra vez" cancelText="Volver" isDestructive={false} focoEnCancelar />
            {amarrando && (
                <CerrarConVenta caso={amarrando} ocupada={ocupada === amarrando.r.id}
                    onCerrar={() => setAmarrando(null)} onDecidir={(seDesconto) => amarrar(amarrando, seDesconto)} />
            )}
            {ventaFacturada && (
                <VentaYaFacturada caso={ventaFacturada} ocupada={ocupada === ventaFacturada.r.id}
                    onCerrar={() => setVentaFacturada(null)}
                    onDecidir={(seDesconto) => cancelar(ventaFacturada.r, ventaFacturada.motivo, seDesconto, ventaFacturada.conVenta.map((x) => x.id))} />
            )}
            {llamando && (
                <RegistrarLlamada reserva={llamando.id} telefono={llamando.telefono}
                    titulo={`${llamando.pedido ?? codigoDeReserva(llamando.id)} · ${String(llamando.cliente ?? '').split(/\s+/)[0]}`}
                    onClose={() => setLlamando(null)} onListo={() => { setLlamando(null); cargar(); }} />
            )}
            {whatsapp && (
                <AvisoWhatsapp reserva={whatsapp} onCerrar={() => setWhatsapp(null)}
                    onEnviado={async () => {
                        try { await marcarAvisadaPorWhatsapp(whatsapp.id); } catch (err) {
                            console.warn(`WidgetReservas: no se anotó el aviso por WhatsApp de la reserva ${whatsapp.id}`, err);
                        }
                        setWhatsapp(null);
                        cargar();
                    }} />
            )}
        </div>
    );
}

// El cliente no tiene la app: el mensaje ya escrito y un botón que abre
// WhatsApp con su número. El portal anota quién avisó y cuándo.
function AvisoWhatsapp({ reserva, onCerrar, onEnviado }) {
    const [texto, setTexto] = useState(reserva.mensaje);
    const numero = whatsappDe(reserva.telefono);
    const abrir = () => {
        window.open(`https://wa.me/${numero}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
        onEnviado();
    };
    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-md" ariaLabel="Avisar por WhatsApp">
            <LiquidModal.Header titulo="Avisar por WhatsApp" onClose={onCerrar} />
            <LiquidModal.Body>
                <div className="space-y-3">
                    <p className="text-body-sm text-content-2">
                        Este cliente no tiene la app. Envíale el aviso de que su reserva está lista.
                    </p>
                    <PortalTextarea label="Mensaje" name="mensaje" rows={5} value={texto} onChange={(e) => setTexto(e.target.value)} />
                    {numero
                        ? <Badge variant="info" uppercase={false}>Al +{numero}</Badge>
                        : <Badge variant="warning" uppercase={false}>Los datos del cliente no tienen un teléfono válido</Badge>}
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <Button variant="secondary" onClick={onCerrar}>Ahora no</Button>
                <Button icon={MessageCircle} disabled={!numero || !texto.trim()} onClick={abrir}>Abrir WhatsApp</Button>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

// Devolver en dinero un saldo a favor (2026-10-19, decisión 6): sólo
// administración, con el motivo escrito. La devolución se hace afuera (el panel
// del cobro en línea, o caja); acá queda quién la autorizó, cuándo, cuánto y
// por qué —en la fila y en la bitácora—, y el saldo deja de poder usarse.
function DevolverSaldo({ saldo, onCerrar, onDevuelto, devolverSaldoAFavor, appendAuditLog, showToast }) {
    const libre = Boolean(saldo.devolucion_libre) && !saldo.devolucion_pedida_at;
    const [motivo, setMotivo] = useState(libre ? 'No se consiguió el encargo' : '');
    const [enviando, setEnviando] = useState(false);
    const monto = Number(saldo.saldo_favor);
    const confirmar = async () => {
        setEnviando(true);
        try {
            await devolverSaldoAFavor(saldo.id, motivo);
            appendAuditLog?.('RESERVA_SALDO_FAVOR_DEVUELTO', String(saldo.id), { monto, motivo: motivo.trim(), pedido: saldo.pedido ?? null })?.catch?.(() => {});
            showToast(libre ? 'Devolución lista' : 'Devolución autorizada', libre
                ? `Entrega ${formatMoney(monto)} desde Devoluciones por entregar: sale con un vale de tu caja.`
                : `${formatMoney(monto)} · el saldo ya no se puede usar en caja.`, 'success');
            onDevuelto();
        } catch (err) {
            showToast('No se pudo autorizar', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setEnviando(false);
        }
    };
    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-md" ariaLabel="Devolver saldo a favor">
            <LiquidModal.Header titulo={`Devolver ${formatMoney(monto)} en dinero`} onClose={onCerrar} />
            <LiquidModal.Body>
                <div className="space-y-3">
                    <p className="text-body-sm text-content-2">
                        {saldo.pedido ?? codigoDeReserva(saldo.id)} · {saldo.producto} · {origenDelSaldo(saldo)}. {libre
                            ? 'No se consiguió, así que el cliente puede pedir su dinero sin autorización. Después lo entregas desde Devoluciones por entregar, con un vale de tu caja.'
                            : 'Al autorizarla, el saldo ya no se puede usar en caja.'} {libre ? null : saldo.devolucion_pedida_at
                            ? `La sucursal lo pidió («${saldo.devolucion_pedida_motivo ?? ''}») y lo entrega con un vale de su caja.`
                            : 'La devolución del dinero se hace aparte.'}
                    </p>
                    <PortalTextarea label="Motivo" name="motivo" rows={3} maxLength={300} value={motivo}
                        onChange={(e) => setMotivo(e.target.value)} />
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <Button variant="secondary" onClick={onCerrar}>Ahora no</Button>
                <Button variant="destructive" icon={Banknote} loading={enviando} disabled={motivo.trim().length < 3}
                    onClick={confirmar}>{libre ? 'Devolver' : 'Autorizar devolución'}</Button>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

// Cancelar una reserva cuyo producto ya se le facturó al cliente (2026-10-26).
// La base encontró la factura pero no puede saber si en la caja le
// descontaron el anticipo: eso lo sabe quien atendió. Las dos respuestas son
// dinero —un saldo de más se le entrega al cliente dos veces; uno de menos se
// le queda a la farmacia—, por eso no hay respuesta por defecto.
function VentaYaFacturada({ caso, ocupada, onCerrar, onDecidir }) {
    const { r, conVenta } = caso;
    const ids = new Set(conVenta.map((x) => x.id));
    const anticipo = (r.renglones ?? [r]).filter((x) => ids.has(x.id)).reduce((t, x) => t + Number(x.anticipo ?? 0), 0);
    const facturas = [...new Map(conVenta.flatMap((x) => x.ventas).map((v) => [v.invoice_id, v])).values()];
    const codigo = r.pedido ?? codigoDeReserva(r.id);
    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-md" ariaLabel={`Cancelar ${codigo}`}>
            <LiquidModal.Header titulo="Este producto ya se le facturó" onClose={onCerrar} />
            <LiquidModal.Body>
                <div className="space-y-3">
                    <p className="text-body-sm text-content-2">
                        Después de reservar, al mismo cliente se le facturó lo que tenía apartado en {codigo}:
                    </p>
                    <ul className="space-y-1">
                        {facturas.map((v) => (
                            <li key={v.invoice_id} className="text-body-sm text-content">
                                Factura {v.factura} · {fechaTexto(v.fecha, { weekday: 'short', day: 'numeric', month: 'short' })} · {v.sala}
                                <span className="text-content-3"> · {Number(v.cantidad)} u.</span>
                            </li>
                        ))}
                    </ul>
                    <p className="text-body-sm text-content-2">
                        ¿En esa venta se le descontó el anticipo de <b className="text-content">{formatMoney(anticipo)}</b>?
                        Si se descontó, cancelar no deja saldo a favor. Si pagó la factura completa, el anticipo queda a su favor.
                    </p>
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <Button variant="secondary" onClick={onCerrar} disabled={ocupada}>Ahora no</Button>
                <Button variant="secondary" loading={ocupada} onClick={() => onDecidir(false)}>Pagó completo</Button>
                <Button loading={ocupada} onClick={() => onDecidir(true)}>Sí, se descontó</Button>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

// Cerrar una reserva con la venta que la caja ya hizo por fuera (2026-11-20).
function CerrarConVenta({ caso, ocupada, onCerrar, onDecidir }) {
    const { r, x } = caso;
    const v = x.vendida_aparte;
    const codigo = r.pedido ?? codigoDeReserva(r.id);
    // 2026-11-21: tocar una opción ya no cierra. Se elige, se lee qué hace
    // cada una y se confirma aparte (un toque de curiosidad cerró la R-000164).
    // El texto sale del núcleo: cambia si el anticipo ya cubría el precio.
    const { anticipo, pregunta, opciones } = opcionesCerrarConVenta(x);
    const [eleccion, setEleccion] = useState(null);
    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-md" ariaLabel={`Cerrar ${codigo} con esa venta`}>
            <LiquidModal.Header titulo={`Cerrar ${codigo} con esa venta`} onClose={onCerrar} />
            <LiquidModal.Body>
                <div className="space-y-3">
                    <p className="text-body-sm text-content-2">
                        El {fechaHora12(v.at)} se le vendió {x.cantidad} × {x.producto} en caja por <b className="text-content">{formatMoney(Number(v.total ?? 0))}</b>.
                        Al cerrar, la reserva queda entregada con esa venta. No se deshace.
                    </p>
                    {anticipo > 0 ? (
                        <>
                            <p className="text-body-sm text-content-2">{pregunta}</p>
                            <SegmentedControl layout="block" columns={1} label="Qué pasó en caja" value={eleccion} onChange={setEleccion}
                                disabled={ocupada} options={opciones.map((o) => ({ value: o.k, label: o.titulo, description: o.texto }))} />
                        </>
                    ) : null}
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <Button variant="secondary" onClick={onCerrar} disabled={ocupada}>Ahora no</Button>
                {anticipo > 0 ? (
                    <Button loading={ocupada} disabled={eleccion === null} onClick={() => onDecidir(eleccion)}>Cerrar reserva</Button>
                ) : (
                    <Button loading={ocupada} onClick={() => onDecidir(true)}>Cerrar reserva</Button>
                )}
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

// Un motivo y un botón (2026-10-22): pedir la devolución en efectivo y negarla.
function ConMotivo({ titulo, texto, etiqueta, boton, onCerrar, onConfirmar }) {
    const showToast = useToastStore((s) => s.showToast);
    const [motivo, setMotivo] = useState('');
    const [enviando, setEnviando] = useState(false);
    const confirmar = async () => {
        setEnviando(true);
        try { await onConfirmar(motivo.trim()); } catch (err) {
            showToast('No se pudo', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally { setEnviando(false); }
    };
    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-md" ariaLabel={titulo}>
            <LiquidModal.Header titulo={titulo} onClose={onCerrar} />
            <LiquidModal.Body>
                <div className="space-y-3">
                    <p className="text-body-sm text-content-2">{texto}</p>
                    <PortalTextarea label={etiqueta} name="motivo" rows={3} maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <Button variant="secondary" onClick={onCerrar}>Ahora no</Button>
                <Button loading={enviando} disabled={motivo.trim().length < 3} onClick={confirmar}>{boton}</Button>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

// Entregar en efectivo una devolución ya autorizada (2026-10-22): sale de la
// caja de la sala como vale «Devolución a un cliente» y queda amarrado a la
// reserva. Si el vale sale pero el amarre falla, se dice: el dinero ya salió.
function EntregarDevolucion({ reserva: r, sala, onCerrar, onEntregada }) {
    const showToast = useToastStore((s) => s.showToast);
    const [enviando, setEnviando] = useState(false);
    const clave = useRef(null);
    const monto = Number(r.saldo_favor_devuelto_monto);
    const codigo = r.pedido ?? codigoDeReserva(r.id);
    const entregar = async () => {
        setEnviando(true);
        if (!clave.current) clave.current = globalThis.crypto?.randomUUID?.() ?? `dev-${r.id}-${monto}`;
        try {
            const res = await anotarSalida({ sala, monto, tipo: 'DEVOLUCION', concepto: `Devolucion saldo ${codigo}`, recibe: shortEmployeeName(r.cliente ?? ''),
                detalle: `Devolución en efectivo del saldo a favor de ${codigo}`, clave: clave.current });
            if (res?.error) throw res.error;
            try {
                await marcarDevolucionEntregada(r.id, res.movimiento_del_portal);
            } catch (err) {
                showToast('El vale salió, pero no quedó amarrado', `${mensajeAmigable(err)} Avisa a Soporte con este código: ${codigo}.`, 'warning');
                onEntregada();
                return;
            }
            showToast('Devolución entregada', `${formatMoney(monto)} · vale de caja de ${codigo}`, 'success');
            onEntregada();
        } catch (err) {
            showToast('No se pudo entregar', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setEnviando(false);
        }
    };
    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-md" ariaLabel="Entregar devolución">
            <LiquidModal.Header titulo={`Entregar ${formatMoney(monto)} en efectivo`} onClose={onCerrar} />
            <LiquidModal.Body>
                <p className="text-body-sm text-content-2">
                    {codigo} · {String(r.cliente ?? '').split(/\s+/)[0]}. Sale de la caja de esta sucursal como vale «Devolución a un cliente».
                    El corte ya lo descuenta. Entrega el dinero al cliente al confirmar.
                </p>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <Button variant="secondary" onClick={onCerrar}>Ahora no</Button>
                <Button variant="destructive" icon={HandCoins} loading={enviando} onClick={entregar}>Sacar de caja y entregar</Button>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}
